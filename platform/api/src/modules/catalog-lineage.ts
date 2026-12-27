// Owner port composition. Reading only returns DTO of lineage, never documentos/SQL/recibos.
import { Denied, hidden,catalogPermissionTarget } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { createQueriesService, isInternalQuery, isTableSampleQuery } from '@datacube/queries';
import { createRunsService, reservedArtifactPrefixes } from '@datacube/runs';
import type { LineageFilter, LineageKind, LineageNode, RunsService } from '@datacube/runs';
import type { ResourceRef } from '@datacube/contracts-ts';
import { assertValid } from '@datacube/contracts-ts';
import type { LineageItem,LineagePage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { searchAppKind, dashboardLineageBindings, dashboardLineageRunIds } from '@datacube/apps';
import { searchJob, jobLineageBindings, jobLineageRunIds } from '@datacube/jobs';
import { describePipeline, pipelineLineageBindings, runsInPipelineExecution, pipelineLineageRunIds, jobPipelineRunIds } from '@datacube/pipelines';
import { notebookLineageBindings, notebookLineageRunIds } from '@datacube/notebooks';
import type { DecideOptions } from '@datacube/policy';
import { resolveCanonicalCatalog } from '@datacube/policy';

/** Reserved prefix of the definitions of ingestion in the record of artifacts (only the intake records them). */
const isIngestionDefinition=(id:string)=>Object.entries(reservedArtifactPrefixes).some(([prefix,owner])=>owner==='ingestion'&&id.startsWith(prefix));
export type LineageQuery=LineageFilter&{rootKind?:LineageKind;catalog?:string};
export const lineageQuerySchema={type:'object',properties:{
  direction:{type:'string',enum:['upstream','downstream','both']},type:{type:'string',enum:['table','dataset','query','run','notebook','job','pipeline','dashboard']},
  since:{type:'string',format:'date-time',pattern:'Z$'},
  columns:{anyOf:[{type:'string',minLength:1,maxLength:256},{type:'array',minItems:1,maxItems:256,items:{type:'string',minLength:1,maxLength:256}}]},
  rootKind:{type:'string',enum:['dataset','query','run','notebook','job','pipeline','dashboard']},
  catalog:{type:'string',minLength:1,maxLength:120},
},additionalProperties:false} as const;

export async function readLineage(options:{catalog:CatalogService;runs?:RunsService;policy:DecideOptions;root?:ResourceRef;
  /** Names already read for the same reader in the same request (the global graph reads the lineage of many datasets). */
  describeCache?:Map<string,Exclude<LineageNode,{masked:true}>|null|undefined>;
  /** The global graph draws only the edges: the column pairs are neither read nor authorized (only without a column filter). */
  omitColumns?:boolean},s:TenantSession,i:ResolvedIdentity,id:string,q:LineageQuery,ctx:{requestId:string}) {
  const {catalog}=options,runs=options.runs??createRunsService({policy:options.policy}),omitColumns=options.omitColumns===true&&!q.columns?.length;
  // Compatibility: Event ID without filters continues to return the legacy contract.
  if(Object.keys(q).length===0){const legacy=await catalog.getLineage(s,i,id,ctx);if(!(legacy instanceof Denied))return legacy;}
  const queries=createQueriesService({runs,catalog,policy:options.policy});
  const ref=(kind:string,id:string):ResourceRef=>({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id,version:'current'});
  const cache=options.describeCache??new Map<string,Exclude<LineageNode,{masked:true}>|null|undefined>();
  const describe=async(r:ResourceRef):Promise<Exclude<LineageNode,{masked:true}>|null|undefined>=>{
    if(r.tenantId!==s.tenantId||r.workspaceId!==i.principal.workspaceId&&r.kind!=='dataset')return null;
    const k=JSON.stringify([r.workspaceId,r.kind,r.id]);if(cache.has(k))return cache.get(k);
    let node:Exclude<LineageNode,{masked:true}>|null|undefined=null;
    if(r.kind==='dataset'){
      const found=await catalog.describeLineageDataset(s,i,r.id,{...ctx,datasetWorkspaceId:r.workspaceId});
      if(!(found instanceof Denied))node={kind:'dataset',id:r.id,name:found.title,...(found.path?{path:found.path}:{}),...(r.workspaceId!==i.principal.workspaceId?{resource:r}:{})};
    }else if(r.kind==='run'){
      const found=await runs.getRun(s,i,r.id,ctx);if(found.ok)node={kind:'run',id:r.id,name:`Run · ${found.value.createdAt}`};
    }else if(r.kind==='query'){
      if(isInternalQuery(r.id))node=undefined;
      else if(!(await queries.get(s,i,r.id,null,ctx) instanceof Denied)){
        const placed=await catalog.describeWorkspaceEntry(s,i,r.id,'query',ctx);
        node={kind:'query',id:r.id,name:placed&&!(placed instanceof Denied)?placed.name:r.id,...(placed&&!(placed instanceof Denied)&&placed.path?{path:placed.path}:{})};
      }
    }else if(r.kind==='job'){
      const found=await searchJob(s,i,r.id,options.policy);if(found)node={kind:'job',id:r.id,name:found.title};
    }else if(r.kind==='pipeline'&&isIngestionDefinition(r.id)){
      // Internal definition of ingestion (validate and load the sent file): it is not an asset of anyone. It is left out instead of becoming "Hidden asset";
      // the load continues in the lineage as the execution that wrote the table, and the file appears as source in the graph (GET /v1/lineage-graph).
      node=undefined;
    }else if(r.kind==='pipeline'){
      const found=await describePipeline(s,i,r.id,ctx,catalog);if(found)node={kind:'pipeline',id:r.id,name:found.name,...(found.path?{path:found.path}:{})};
    }else if(r.kind==='notebook'||r.kind==='dashboard'||r.kind==='app'){
      const kind=r.kind==='notebook'?'notebook':'app',asset=await catalog.getAsset(s,i,r.id,ctx);
      const valid=!(asset instanceof Denied)&&asset.kind===kind&&(kind==='notebook'||await searchAppKind(s,i,r.id,ctx,catalog)==='dashboard');
      if(valid){const placed=await catalog.describeWorkspaceEntry(s,i,r.id,kind,ctx);if(placed&&!(placed instanceof Denied))node={kind:kind==='app'?'dashboard':'notebook',id:r.id,name:placed.name,...(placed.path?{path:placed.path}:{})};}
    }
    cache.set(k,node);return node;
  };
  let root:ResourceRef|undefined=options.root;
  if(root&&!await describe(root))return hidden();
  if(!root)for(const kind of q.rootKind?[q.rootKind]:['dataset','job','pipeline','notebook','dashboard','query','run']){
    let candidate=ref(kind,id);
    if(kind==='dataset'){
      const scope=q.catalog?await resolveCanonicalCatalog(s,i.principal.workspaceId,q.catalog):null;if(q.catalog&&!scope)return hidden();
      const target=await catalogPermissionTarget(s,scope?.storageWorkspaceId??i.principal.workspaceId,'dataset',id);if(!target)continue;
      candidate={...candidate,workspaceId:target.workspaceId??candidate.workspaceId};
      if(scope){const name=await catalog.tableOfDataset(s,scope.storageWorkspaceId,id);if(candidate.workspaceId!==scope.storageWorkspaceId||name?.catalog!==scope.catalogName)return hidden();}
    }else if(q.catalog)continue;
    if(await describe(candidate)){root=candidate;break;}
  }
  if(!root)return hidden();
  const result=await runs.listLineage(s,i,root,q,{
    describe,
    rootRunIds:r=>r.kind==='job'?jobLineageRunIds(s,i,r.id,(ids,readable)=>jobPipelineRunIds(s,i,ids,readable),options.policy)
      :r.kind==='notebook'?notebookLineageRunIds(s,i,r.id,ctx,catalog):r.kind==='pipeline'?pipelineLineageRunIds(s,i,r.id,ctx,catalog)
      :r.kind==='dashboard'?dashboardLineageRunIds(s,i,r.id,ctx,catalog):Promise.resolve(null),
    bindings:async ids=>[
      ...await notebookLineageBindings(s,i,ids,ctx,catalog),
      ...await pipelineLineageBindings(s,i,ids,ctx,catalog),
      ...await dashboardLineageBindings(s,i,ids,ctx,catalog),
      ...await jobLineageBindings(s,i,ids,(executionId,runIds)=>runsInPipelineExecution(s,i,executionId,runIds),options.policy),
    ],
    retained:(snapshot,at)=>catalog.lineageActivityRetained(s,i,snapshot,at),
    columns:async(runId,input,output)=>omitColumns?[]:catalog.lineageColumnPairs(s,i,runId,input,output,ctx),
    // Open Sample Data runs an internal query on the table: it is reading from those who look, not a Downstream run.
    preview:definition=>definition.kind==='query'&&isTableSampleQuery(definition.id),
  },ctx);
  if(!result.ok)return hidden();
  if(root.kind!=='dataset')return result.value;
  const published=await catalog.listDatasetLineage(s,i,id,omitColumns?{...q,omitColumns:true}:q,(runId,workspaceId)=>runs.hasLineageRun(s,i,root!,runId,describe,workspaceId),{...ctx,datasetWorkspaceId:root.workspaceId});if(published instanceof Denied)return published;
  const items=new Map<string,LineageItem>();
  for(const item of [...published.items,...result.value.items]){
    const key=('masked' in item?'masked':`${item.resource?.workspaceId??''}:${item.kind}:${item.id}`)+':'+item.direction,old=items.get(key);
    if(!old||'masked' in item||'masked' in old||item.lastActivityAt>old.lastActivityAt)items.set(key,item);
  }
  return assertValid<LineagePage>('LineagePage',{items:[...items.values()].slice(0,1000),...(published.truncated||result.value.truncated||items.size>1000?{truncated:true}:{})});
}
