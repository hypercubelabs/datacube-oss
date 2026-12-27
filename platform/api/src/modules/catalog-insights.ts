// Composition of owners: only aggregates and authorized resources reach DTO.
import { Denied, hidden } from '@datacube/catalog';
import type { CatalogService, CatalogContext } from '@datacube/catalog';
import { analyzeInsightsSql, createQueriesService, isInternalQuery } from '@datacube/queries';
import type { RunsService } from '@datacube/runs';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { DecideOptions } from '@datacube/policy';
import { resolveCanonicalCatalog } from '@datacube/policy';
import { dashboardLineageBindings } from '@datacube/apps';
import { notebookLineageBindings } from '@datacube/notebooks';

export function createDatasetInsightsService(options:{catalog:CatalogService;runs:RunsService;policy:DecideOptions}) {
  const {catalog,runs}=options,queries=createQueriesService({catalog,runs,policy:options.policy});
  return {async get(s:TenantSession,i:ResolvedIdentity,id:string,requestId:string,catalogName?:string){
    const scope=catalogName?await resolveCanonicalCatalog(s,i.principal.workspaceId,catalogName):null;
    if(catalogName&&!scope)return hidden();
    const ctx:CatalogContext={requestId,...(scope?{catalogScope:scope}:{})};
    if(scope){const name=await catalog.tableOfDataset(s,scope.storageWorkspaceId,id);if(name?.catalog!==scope.catalogName)return hidden();}
    const access=await catalog.datasetAccess(s,i,id,ctx);if(access instanceof Denied)return access;
    const root=access.snapshot.resource;
    const result=await runs.datasetInsights(s,i,root,{
      dataset:async ref=>{
        const found=await catalog.datasetAccess(s,i,ref.id,{requestId,datasetWorkspaceId:ref.workspaceId});if(found instanceof Denied)return null;
        if(found.snapshot.resource.workspaceId!==ref.workspaceId||found.snapshot.resource.tenantId!==ref.tenantId)return null;
        const named=await catalog.describeDataset(s,i,ref.id,{requestId,datasetWorkspaceId:ref.workspaceId});return named instanceof Denied?null:{name:named.title};
      },
      query:async ref=>{
        if(ref.tenantId!==s.tenantId||ref.workspaceId!==i.principal.workspaceId)return null;
        const saved=await queries.get(s,i,ref.id,ref.version,{requestId});if(saved instanceof Denied)return null;
        const placed=await catalog.describeWorkspaceEntry(s,i,ref.id,'query',{requestId});
        return {name:placed&&!(placed instanceof Denied)?placed.name:ref.id};
      },
      bindings:async ids=>[...await notebookLineageBindings(s,i,ids,{requestId},catalog),...await dashboardLineageBindings(s,i,ids,{requestId},catalog)],
      internal:isInternalQuery,analyze:analyzeInsightsSql,
    },{requestId});
    return result.ok?result.value:new Denied(result.refusal.status,result.refusal.code,result.refusal.details);
  }};
}
