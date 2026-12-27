import { Refusal } from '@datacube/contracts-ts';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { createQueriesService } from '@datacube/queries';
import { createQueryHistoryService } from '@datacube/queryhistory';
import { createRunsService } from '@datacube/runs';
import type { DecideOptions } from '@datacube/policy';
import type { SearchServiceOptions } from '@datacube/search';
import type { FeaturePopularity } from '@datacube/ml';
import { searchItemKey } from '@datacube/search';
import { resolveCanonicalCatalog } from '@datacube/policy';

/** Same source of use of insights: successively readable queries from the last 30 days. Do
 * not use crude count of runs, which would reveal activity without access to the query. */
export function searchPopularity(catalog:CatalogService,policy:DecideOptions,cursorKey:Uint8Array):NonNullable<SearchServiceOptions['popularity']> {
 const runs=createRunsService({policy}),queries=createQueriesService({runs,catalog,policy});
 const history=createQueryHistoryService({runs,queries,cursorKey});
 return async(s,i,ctx)=>{
  const until=(policy.now??(()=>new Date()))(),since=new Date(until.getTime()-30*86400000),counts=new Map<string,number>();
  let cursor:string|undefined;
  // Up to 20 thousand authorized queries; explicitly refuse above budget,
  // without quietly ordering by a sample. Empty pages with cursor continue.
  for(let pageNumber=0;;pageNumber++){
   if(pageNumber===100)throw new Refusal(429,'quota_exceeded',[{field:'sort',reason:'unsupported'}]);
   const page=await history.listWithDatasets(s,i,{status:'succeeded',user:'all',from:since.toISOString(),to:until.toISOString(),limit:200,...(cursor?{cursor}:{})},ctx);
   for(const item of page.items)for(const key of new Set(item.datasets.filter(d=>d.kind==='dataset'&&d.tenantId===s.tenantId).map(d=>JSON.stringify([d.workspaceId,d.id]))))counts.set(key,(counts.get(key)??0)+1);
   if(!page.nextCursor)break;cursor=page.nextCursor;
  }
  const scores=new Map<string,number>();
  for(const [key,count]of counts){
   const [ws,id]=JSON.parse(key) as [string,string],context={...ctx,datasetWorkspaceId:ws};
   if(await catalog.datasetAccess(s,i,id,context) instanceof Denied)continue;
   // Revalidate the table before using its name for the index key.
   const name=await catalog.tableOfDataset(s,ws,id),scope=name?await resolveCanonicalCatalog(s,ws,name.catalog):null;
   const origin=ws===i.principal.workspaceId?{}:{workspaceId:ws};
   if(name&&scope){const current=await catalog.tableDataset(s,i,{...name,catalog:scope.catalogId},'read',context);if('datasetId' in current&&current.datasetId===id)scores.set(searchItemKey({kind:'table',id:`${name.catalog}.${name.schema}.${name.table}`,...origin}),count);}
   scores.set(searchItemKey({kind:'dataset',id,...origin}),count);
  }
  return scores;
 };
}

/** DAT-248 (MLX-07): Popularity of the Features screen. Same source of search usage (queries succeeded readable from the last 30 days), by dataset of the
 * workspace itself; the feature service only commands the definitions that the person can already read. */
export function featurePopularity(catalog:CatalogService,policy:DecideOptions):FeaturePopularity {
 const usage=searchPopularity(catalog,policy,policy.versionKey);
 return async(s,i,ctx)=>{
  const byDataset=new Map<string,number>(),prefix='dataset\u0000';
  for(const [key,count] of await usage(s,i,ctx))if(key.startsWith(prefix))byDataset.set(key.slice(prefix.length),count);
  return byDataset;
 };
}
