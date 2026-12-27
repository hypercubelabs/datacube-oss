// Internal door of the data owner: confirms captured snapshot and reset lineage.
// It does not deliver names, references, schema or timestamps of datasets to the consumer.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { assertValid } from '@datacube/contracts-ts';
import type { SnapshotRef,LineagePage,LineageItem } from '@datacube/contracts-ts';
import { loadAsset } from './assets.ts';
import { Denied } from './outcome.ts';
import { authorize, resourceRef,catalogWorkspace } from './runtime.ts';
import { datasetContext } from './catalog-context.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { tableOfDataset } from './tables.ts';
import { hidden } from './outcome.ts';

/** BROWSE grants access to lineage metadata. Reading columns and data requires SELECT separately. */
export async function describeLineageDataset(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<{name:string;path:string|null;title:string}|Denied> {
  const resolved=await datasetContext(s,i,id,ctx);if(resolved instanceof Denied)return resolved;ctx=resolved;
  const ws=catalogWorkspace(i,ctx),asset=await loadAsset(s,ws,id);if(!asset||asset.kind!=='dataset')return hidden();
  const name=await tableOfDataset(s,ws,id);
  const read=await authorize(rt,s,i,resourceRef(s,ws,'dataset',id),'read',ctx);
  if(read instanceof Denied){
    if(!name||await authorize(rt,s,i,resourceRef(s,ws,'catalog',name.catalog),'browse',ctx) instanceof Denied)return hidden();
  }
  const display=ws!==i.principal.workspaceId?ctx.catalogScope?.publicName:name?.catalog;
  return name?{name:name.table,path:`${display}.${name.schema}`,title:`${display}.${name.schema}.${name.table}`}:{name:asset.name,path:null,title:asset.name};
}

export interface DatasetLineageFilter {direction?:'upstream'|'downstream'|'both';type?:string;since?:string;columns?:string[];
  /** Those who only draw the graph do not use column pairs: they do not read or authorize columns (without filter per column). */
  omitColumns?:boolean}

/** Owner's publishing facts Data also cover imports prior to the run record. */
export async function listDatasetLineage(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,q:DatasetLineageFilter,runtimeRecorded:(runId:string,workspaceId?:string)=>Promise<boolean>,ctx:CatalogContext):Promise<LineagePage|Denied> {
  const resolved=await datasetContext(s,i,id,ctx);if(resolved instanceof Denied)return resolved;ctx=resolved;
  const ws=catalogWorkspace(i,ctx),isRoot=(ref:SnapshotRef)=>ref.resource.tenantId===s.tenantId&&ref.resource.workspaceId===ws&&ref.resource.kind==='dataset'&&ref.resource.id===id;
  const primary=await describeLineageDataset(rt,s,i,id,ctx);if(primary instanceof Denied)return primary;
  if(q.type&&q.type!=='dataset'&&q.type!=='table')return {items:[]};
  const rows=(await s.query<{run_id:string;run_workspace_id:string;inputs:SnapshotRef[];outputs:SnapshotRef[];observed_at:Date}>(`SELECT run_id,run_workspace_id,inputs,outputs,observed_at FROM dados.lineage
    WHERE tenant_id=$1 AND ((workspace_id=$2 AND dataset_id=$3) OR EXISTS(SELECT 1 FROM jsonb_array_elements(inputs) x WHERE x->'resource'->>'tenantId'=$1 AND x->'resource'->>'workspaceId'=$2 AND x->'resource'->>'id'=$3))
    ORDER BY observed_at DESC,lineage_id DESC LIMIT 1001`,[s.tenantId,ws,id])).rows;
  const result=new Map<string,LineageItem>(),since=q.since?new Date(q.since):null;
  for(const row of rows.slice(0,1000)){
    // When runtime exists, the clay (not observed_at) is the authority of reading.
    // Even the private run is excluded from this fallback; the projection runtime the mask.
    if(await runtimeRecorded(row.run_id,row.run_workspace_id))continue;
    for(const input of row.inputs)for(const output of row.outputs){
      const direction=isRoot(input)?'downstream':isRoot(output)?'upstream':null;
      if(!direction||input.resource.id===output.resource.id&&input.resource.workspaceId===output.resource.workspaceId||q.direction&&q.direction!=='both'&&q.direction!==direction)continue;
      // Both endpoints and cutoff before aggregation and time filter.
      // Without runtime there is no proof of the instant of reading. After reset of an
      // entry, conservatively deny the edge, instead of using publication as a new reading.
      if(!await lineageActivityRetained(s,i,input,new Date(0))||!await lineageActivityRetained(s,i,output,row.observed_at))continue;
      if(since&&row.observed_at<since)continue;
      const target=direction==='downstream'?output:input;
      const found=await describeLineageDataset(rt,s,i,target.resource.id,{requestId:ctx.requestId,datasetWorkspaceId:target.resource.workspaceId});
      if(found instanceof Denied){result.set('masked:'+direction,{masked:true,direction});continue;}
      const columns=row.inputs.length===1&&!(q.omitColumns&&!q.columns?.length)?await lineageColumnPairs(rt,s,i,row.run_id,input,output,ctx):[];
      if(q.columns?.length&&!columns.some(c=>q.columns!.includes(direction==='downstream'?c.input:c.output)))continue;
      const key=target.resource.workspaceId+':'+target.resource.id+':'+direction;
      if(!result.has(key))result.set(key,{kind:'table',id:target.resource.id,name:found.title,...(found.path?{path:found.path}:{}),...(target.resource.workspaceId!==i.principal.workspaceId?{resource:target.resource}:{}),direction,lastActivityAt:row.observed_at.toISOString(),...(columns.length?{columns}:{})});
    }
  }
  return assertValid<LineagePage>('LineagePage',{items:[...result.values()].slice(0,1000),...(rows.length>1000||result.size>1000?{truncated:true}:{})});
}

export async function lineageActivityRetained(s:TenantSession,i:ResolvedIdentity,ref:SnapshotRef,at:Date):Promise<boolean> {
  const ws=ref.resource.workspaceId;
  if(ref.resource.tenantId!==s.tenantId||ref.resource.kind!=='dataset'||!Number.isFinite(at.getTime()))return false;
  if(!(await loadAsset(s,ws,ref.resource.id)))return false;
  // The instant is outside SQL: the same reading serves all executions that read the same snapshot (the global
  // graph asks this a hundred times). No line = uncaptured snapshot; null reset = never reset.
  const row=(await s.query<{reset_at:Date|null}>(`SELECT max(lineage_reset_at) AS reset_at FROM dados.datasets
    WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 HAVING bool_or(snapshot_id=$4 AND snapshot_digest=$5 AND 'v'||version_no::text=$6)`,
    [s.tenantId,ws,ref.resource.id,ref.snapshotId,ref.digest,ref.resource.version])).rows[0];
  return row!==undefined&&(row.reset_at===null||row.reset_at.getTime()<at.getTime());
}

/** Only captured pairs, for single entry (the legacy does not identify the table by par).
 * Both tips pass through the current policy before leaving the owner, without hidden columns. */
export async function lineageColumnPairs(rt:Runtime,s:TenantSession,i:ResolvedIdentity,runId:string,input:SnapshotRef,output:SnapshotRef,ctx:CatalogContext):Promise<Array<{input:string;output:string}>> {
  const ws=output.resource.workspaceId;
  if([input,output].some(r=>r.resource.tenantId!==s.tenantId||r.resource.kind!=='dataset'))return [];
  const a=await authorize(rt,s,i,input.resource,'read',ctx);
  const b=await authorize(rt,s,i,output.resource,'read',ctx);
  if(a instanceof Denied||b instanceof Denied)return [];
  const rows=(await s.query<{columns:Array<{input:string;output:string}>}>(`SELECT columns FROM dados.lineage
    WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND dataset_id=$4
      AND jsonb_array_length(inputs)=1 AND inputs->0=$5::jsonb
      AND outputs @> $6::jsonb ORDER BY observed_at DESC LIMIT 1000`,
    [s.tenantId,ws,runId,output.resource.id,JSON.stringify(input),JSON.stringify([output])])).rows;
  const allowedIn=new Set(a.allowedColumns),allowedOut=new Set(b.allowedColumns);
  return rows.flatMap(r=>r.columns).filter(p=>allowedIn.has(p.input)&&allowedOut.has(p.output)).slice(0,1000);
}
