// Captured SQL aggregates. SELECT releases aggregate table usage in metastore,
// non-identities, SQL or runs from other workspaces. These data do not leave this port.
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { DatasetInsights, ResourceRef, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { accept,refuse } from './deps.ts';
import type { Deps, RequestContext,Outcome } from './deps.ts';
import { runRef } from './store.ts';
import type { LineageBinding } from './lineage.ts';
import { canAccessRun } from './access.ts';
import { parseSqlQuery } from './profiles.ts';
import { contentDigest } from './registry.ts';

export interface DatasetInsightsPorts {
  dataset(ref:ResourceRef):Promise<{name:string}|null>;
  query(ref:ResourceRef):Promise<{name:string}|null>;
  bindings(ids:string[]):Promise<LineageBinding[]>;
  internal(id:string):boolean;
  analyze(sql:string,rootId?:string):{references:string[];joinPairs:Array<[string,string]>;joinsComplete:boolean};
}
type Row={run_id:string;workspace_id:string;subject_id:string;created_at:Date;input_bytes:number;definition_ref:ResourceRef|null;definition_digest:string;definition_id:string;definition_version:string};
const key=(r:ResourceRef)=>JSON.stringify([r.tenantId,r.workspaceId,r.kind,r.id]);
const maxFacts=10000;

export async function datasetInsights(deps:Deps,s:TenantSession,i:ResolvedIdentity,root:ResourceRef,ports:DatasetInsightsPorts,ctx:RequestContext):Promise<Outcome<DatasetInsights>> {
  if(root.tenantId!==s.tenantId||root.kind!=='dataset'||!await ports.dataset(root))return refuse(404,'not_found');
  const until=deps.now(),today=new Date(Date.UTC(until.getUTCFullYear(),until.getUTCMonth(),until.getUTCDate())),since=new Date(today.getTime()-29*86400000);
  const rows=(await s.query<Row>(`SELECT r.run_id,r.workspace_id,r.subject_id,r.created_at,octet_length((r.spec->'inputs')::text) AS input_bytes,r.definition_ref,
    r.spec->>'definitionDigest' AS definition_digest,d.definition_id,d.definition_version
    FROM fundacao.runs r JOIN LATERAL (
      SELECT min(a.artifact_id) AS definition_id,min(a.version) AS definition_version FROM fundacao.artifacts a
      WHERE a.tenant_id=r.tenant_id AND a.workspace_id=r.workspace_id AND a.kind='query' AND a.manifest->>'digest'=r.spec->>'definitionDigest'
        AND (r.definition_ref IS NULL OR (r.definition_ref->>'tenantId'=a.tenant_id AND r.definition_ref->>'workspaceId'=a.workspace_id
          AND r.definition_ref->>'kind'='query' AND r.definition_ref->>'id'=a.artifact_id AND r.definition_ref->>'version'=a.version))
      HAVING count(*)=1 AND (r.definition_ref IS NOT NULL OR (SELECT count(*) FROM fundacao.artifacts z WHERE z.tenant_id=r.tenant_id AND z.workspace_id=r.workspace_id AND z.manifest->>'digest'=r.spec->>'definitionDigest')=1)
    ) d ON true
    WHERE r.tenant_id=$1 AND r.state='succeeded' AND r.spec->>'engineCapability'='duckdb' AND r.created_at >= $4 AND r.created_at < $5
      AND EXISTS(SELECT 1 FROM fundacao.run_attempts a WHERE a.tenant_id=r.tenant_id AND a.workspace_id=r.workspace_id AND a.run_id=r.run_id AND a.worker_id IS NOT NULL AND a.claimed_by IS NOT NULL)
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(r.spec->'inputs','[]')) x WHERE x->'resource'->>'tenantId'=$1 AND x->'resource'->>'workspaceId'=$2 AND x->'resource'->>'kind'='dataset' AND x->'resource'->>'id'=$3)
    ORDER BY r.created_at DESC,r.workspace_id,r.run_id DESC LIMIT $6`,[s.tenantId,root.workspaceId,root.id,since,until,maxFacts+1])).rows;
  if(rows.length>maxFacts)throw new Refusal(429,'quota_exceeded');
  if(rows.reduce((n,r)=>n+Number(r.input_bytes),0)>8*1024*1024)throw new Refusal(429,'quota_exceeded');
  const captured=rows.length?(await s.query<{workspace_id:string;run_id:string;inputs:unknown}>(`SELECT r.workspace_id,r.run_id,r.spec->'inputs' AS inputs FROM fundacao.runs r
    JOIN jsonb_to_recordset($2::jsonb) AS wanted(workspace_id text,run_id text) ON wanted.workspace_id=r.workspace_id AND wanted.run_id=r.run_id WHERE r.tenant_id=$1`,[s.tenantId,JSON.stringify(rows.map(r=>({workspace_id:r.workspace_id,run_id:r.run_id})))])).rows:[];
  const inputsByRun=new Map(captured.map(r=>[JSON.stringify([r.workspace_id,r.run_id]),r.inputs]));
  const definitions=new Map<string,{definition:NonNullable<ReturnType<typeof parseSqlQuery>>;analysis:ReturnType<DatasetInsightsPorts['analyze']>}|null>();let definitionBytes=0;
  const local=rows.filter(r=>r.workspace_id===i.principal.workspaceId),bindings=await ports.bindings(local.map(r=>r.run_id));
  const perRun=new Map<string,LineageBinding['node'][]>();
  for(const b of bindings){const a=perRun.get(b.runId)??[];a.push(b.node);perRun.set(b.runId,a);}
  type Count={resource:ResourceRef;name:string;queries:number};
  const users=new Map<string,number>(),days=new Map<string,number>(),localDays=new Map<string,number>();
  const joins=new Map<string,Count>(),queries=new Map<string,Count>(),notebooks=new Map<string,Count>(),dashboards=new Map<string,Count>();
  const recentQueries:DatasetInsights['recentQueries']=[];
  const contributingRuns:Row[]=[];
  const datasetNames=new Map<string,{name:string}|null>(),queryNames=new Map<string,{name:string}|null>();let work=0;
  const describe=async(cache:Map<string,{name:string}|null>,ref:ResourceRef,load:DatasetInsightsPorts['dataset'])=>{
    const k=key(ref)+(ref.kind==='query'?':'+ref.version:'');
    if(!cache.has(k)){if(cache.size>=2000)throw new Refusal(429,'quota_exceeded');cache.set(k,await load(ref));}return cache.get(k)!;
  };
  let joinsComplete=true;
  const add=(map:Map<string,Count>,resource:ResourceRef,name:string)=>{const k=key(resource),old=map.get(k);map.set(k,{resource,name,queries:(old?.queries??0)+1});};
  for(const row of rows){
    if(ports.internal(row.definition_id)&&!row.definition_id.startsWith('sample-notebook-'))continue;
    const dk=JSON.stringify([row.workspace_id,row.definition_id,row.definition_version,row.definition_digest]);
    if(!definitions.has(dk)){
      const content=(await s.query<{content:string|null}>("SELECT content FROM fundacao.artifacts WHERE tenant_id=$1 AND workspace_id=$2 AND kind='query' AND artifact_id=$3 AND version=$4 AND manifest->>'digest'=$5",[s.tenantId,row.workspace_id,row.definition_id,row.definition_version,row.definition_digest])).rows[0]?.content;
      definitionBytes+=content?Buffer.byteLength(content):0;if(definitionBytes>4*1024*1024)throw new Refusal(429,'quota_exceeded');
      const definition=content&&contentDigest(content)===row.definition_digest?parseSqlQuery(content):null;
      definitions.set(dk,definition?{definition,analysis:ports.analyze(definition.source,root.id)}:null);
    }
    const parsed=definitions.get(dk);if(!parsed)continue;const {definition,analysis}=parsed;
    const capturedInputs=inputsByRun.get(JSON.stringify([row.workspace_id,row.run_id]));
    const inputs=(Array.isArray(capturedInputs)?capturedInputs:[]).filter((r):r is SnapshotRef=>isValid('SnapshotRef',r)&&r.resource.tenantId===s.tenantId&&r.resource.kind==='dataset');
    const refs=definition.datasetRefs??definition.datasets.map(id=>({tenantId:s.tenantId,workspaceId:row.workspace_id,kind:'dataset',id,version:'current'}));
    work+=refs.length+inputs.length;if(work>200000)throw new Refusal(429,'quota_exceeded');
    const mentioned=new Set(analysis.references),capturedKeys=new Set(inputs.map(x=>key(x.resource)));
    const used=refs.filter(r=>mentioned.has(r.id)&&capturedKeys.has(key(r)));
    if(!used.some(r=>key(r)===key(root)))continue;
    joinsComplete&&=analysis.joinsComplete;
    const day=row.created_at.toISOString().slice(0,10);days.set(day,(days.get(day)??0)+1);
    const partners=new Map<string,ResourceRef>();
    for(const [a,b] of analysis.joinPairs){const other=a===root.id?b:b===root.id?a:null;if(other)for(const r of used)if(r.id===other&&key(r)!==key(root))partners.set(key(r),r);}
    for(const r of partners.values()){const found=await describe(datasetNames,r,ports.dataset);if(found)add(joins,r,found.name);}
    if(row.workspace_id!==i.principal.workspaceId||!await canAccessRun(deps,s,i,row,'read',ctx))continue;
    const query:ResourceRef={tenantId:s.tenantId,workspaceId:row.workspace_id,kind:'query',id:row.definition_id,version:row.definition_version};
    const actors=(perRun.get(row.run_id)??[]).filter(n=>!('masked' in n)&&(n.kind==='notebook'||n.kind==='dashboard'));
    const described=ports.internal(query.id)?null:await describe(queryNames,query,ports.query);
    // Internal consultation only gains local statistics when your notebook/dashboard owner has been authorized.
    if(!described&&!actors.length)continue;
    contributingRuns.push(row);
    users.set(row.subject_id,(users.get(row.subject_id)??0)+1);localDays.set(day,(localDays.get(day)??0)+1);
    if(described){add(queries,query,described.name);if(recentQueries.length<200)recentQueries.push({run:runRef(s.tenantId,row),query,subjectId:row.subject_id,createdAt:row.created_at.toISOString()});}
    const seen=new Set<string>();
    for(const actor of actors){if('masked' in actor)continue;const r={...query,kind:actor.kind,id:actor.id,version:'current'};if(seen.has(key(r)))continue;seen.add(key(r));add(actor.kind==='notebook'?notebooks:dashboards,r,actor.name);}
  }
  // Revalidation at the end: withdrawals during collection do not expose root counts or related names.
  if(!await ports.dataset(root))return refuse(404,'not_found');
  for(const [k,v] of joins)if(!await ports.dataset(v.resource))joins.delete(k);
  for(const v of queries.values())if(!await ports.query(v.resource))return refuse(404,'not_found');
  for(const row of contributingRuns)if(!await canAccessRun(deps,s,i,row,'read',ctx))return refuse(404,'not_found');
  const finalBindings=await ports.bindings(local.map(r=>r.run_id)),visible=new Set(finalBindings.flatMap(b=>'masked' in b.node?[]:[`${b.node.kind}:${b.node.id}`]));
  for(const map of [notebooks,dashboards])for(const [k,v] of map)if(!visible.has(`${v.resource.kind}:${v.resource.id}`))return refuse(404,'not_found');
  const ranked=(m:Map<string,Count>)=>[...m.values()].sort((a,b)=>b.queries-a.queries||key(a.resource).localeCompare(key(b.resource))).slice(0,200);
  const dailyReads=Array.from({length:30},(_,n)=>{const date=new Date(since.getTime()+n*86400000).toISOString().slice(0,10);return {date,reads:localDays.get(date)??0};});
  const topUsers=[...users].map(([subjectId,queries])=>({subjectId,queries})).sort((a,b)=>b.queries-a.queries||a.subjectId.localeCompare(b.subjectId)).slice(0,200);
  return accept(assertValid<DatasetInsights>('DatasetInsights',{recentQueries,frequentUsers:topUsers.map(u=>({subjectId:u.subjectId,reads:u.queries})),dailyReads,popularity:Math.min(100,dailyReads.reduce((n,d)=>n+d.reads,0)),
    windowDays:30,from:since.toISOString(),to:until.toISOString(),topUsers,usage:dailyReads.map(d=>({date:d.date,queries:days.get(d.date)??0})),frequentQueries:ranked(queries),frequentJoins:ranked(joins),notebooks:ranked(notebooks),dashboards:ranked(dashboards),coverage:{source:'captured_sql',joinsComplete}}));
}
