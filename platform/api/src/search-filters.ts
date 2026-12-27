// Composition of S7 filters. Current metadata come from S1; table is solved by
// Catalog. The derivative index is neither source of tags/certification nor SQL capacity.
import { Refusal } from '@datacube/contracts-ts';
import { Denied, domainIdsOfTags, domainsOfTags, liveDomains } from '@datacube/catalog';
import { searchVolume } from '@datacube/volumes';
import { searchModel } from '@datacube/ml';
import type { CatalogService } from '@datacube/catalog';
import { createObjectMetadataService } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { SearchFilterCheck } from '@datacube/search';
import { objectTarget } from './object-target.ts';
import { searchItemKey } from '@datacube/search';
import { resolveCanonicalCatalog } from '@datacube/policy';

export function searchFilters(catalog:CatalogService,policy:DecideOptions):SearchFilterCheck {
 const metadata=createObjectMetadataService(policy,objectTarget);
 return async(s,i,items,filter,ctx)=>{
  const matched=new Set<string>();
  // DAT-248 (GOV-03): Domain is the domain of Manage Discover with that name (tag governed by it or domain=Name tag); without domain saved, it
  // is only the rule of the domain tag (CAT-18). Same source as Discover, Catalogue and Dashboards.
  const names=[...(filter.domain!==undefined?[filter.domain]:[]),...(filter.domains??[])];
  const domains=names.length?await liveDomains(s,i.principal.workspaceId):[];
  const wanted=filter.domain!==undefined?domains.filter(d=>d.name.toLowerCase()===filter.domain!.toLowerCase()):[];
  const wantedAny=domains.filter(d=>(filter.domains??[]).some(name=>name.toLowerCase()===d.name.toLowerCase()));
  for(const item of items){
   let kind=item.kind,id=item.id,tableName:{catalog:string;schema:string}|null=null;
   // Public name of the object in Catalog (catalogue, schema, table, volume) for the Location filter; it comes from id before exchange for canonical ID.
   let place:string[]|null=['catalog','schema','table'].includes(kind)?item.id.split('.'):null;
   const source=item.workspaceId??i.principal.workspaceId,context={...ctx,...(item.workspaceId?{datasetWorkspaceId:source}:{})};
   let resolvedTable=false;
   if(kind==='table'){
    const parts=id.split('.');if(parts.length!==3)continue;
    const scope=await resolveCanonicalCatalog(s,source,parts[0]!);if(!scope||item.workspaceId&&scope.storageWorkspaceId!==source)continue;
    const table=await catalog.getTable(s,i,{catalog:scope.catalogId,schema:parts[1]!,table:parts[2]!},context);
    if(table instanceof Denied)continue;kind='dataset';id=table.dataset.id;resolvedTable=true;tableName={catalog:table.catalog,schema:table.schema};
   }else if(kind==='dashboard')kind='app';
   if(item.workspaceId&&kind==='dataset'&&!resolvedTable){
    const name=await catalog.tableOfDataset(s,source,id);if(!name)continue;
    const scope=await resolveCanonicalCatalog(s,source,name.catalog);if(!scope||scope.storageWorkspaceId!==source)continue;
    const table=await catalog.getTable(s,i,{...name,catalog:scope.catalogId},context);if(table instanceof Denied)continue;
    tableName={catalog:table.catalog,schema:table.schema};
   }
   // DAT-248 (GOV-01): The registered model lives in a Catalog schema and keeps the tags themselves (tess.registered_models), read by the owner.
   let modelTags:Array<{key:string;value?:string}>|null=null;
   if(kind==='model'){if(item.workspaceId)continue;const found=await searchModel({catalog,policy},s,i,id,context);if(!found)continue;place=found.location.split('.');modelTags=found.tags;}
   if(kind==='catalog'||kind==='schema'){
    const parts=id.split('.'),scope=await resolveCanonicalCatalog(s,source,parts[0]!);if(!scope||item.workspaceId&&scope.storageWorkspaceId!==source)continue;
    id=scope.catalogId+(kind==='schema'?'.'+parts[1]:'');
   }
   if(filter.catalog||filter.schema){
    if(kind!=='dataset')continue;
    tableName??=await catalog.tableOfDataset(s,source,id);
    if(!tableName||filter.catalog&&tableName.catalog!==filter.catalog||filter.schema&&filter.schema!==tableName.schema&&filter.schema!==`${tableName.catalog}.${tableName.schema}`)continue;
   }
   if(filter.location!==undefined||filter.locations?.length){
    // Location: The catalog/schema itself and what is inside it (schemes, tables, volumes).
    if(kind==='dataset'&&!place){tableName??=await catalog.tableOfDataset(s,source,id);place=tableName?[tableName.catalog,tableName.schema]:null;}
    if(kind==='volume'&&!item.workspaceId){const found=await searchVolume(s,i,id,context,policy);place=found?[...found.path.split('.'),found.title]:null;}
    const matches=(location:string)=>{const wanted=location.split('.');return place!==null&&wanted.length<=place.length&&wanted.every((part,at)=>place![at]===part);};
    if(filter.location!==undefined&&!matches(filter.location)||filter.locations?.length&&!filter.locations.some(matches))continue;
   }
   if(filter.queryableOnly){
    // Product extension: authorized snapshot with at least one legible column.
    // It's not up to the warehouse to be awake right now.
    if(kind!=='dataset'||await catalog.datasetAccess(s,i,id,context) instanceof Denied)continue;
   }
   if(filter.tags.length||filter.certification||filter.domain!==undefined||filter.certifications?.length||filter.domains?.length||filter.tagAny?.length){
    try{
     const value=modelTags?{tags:modelTags}:await metadata.get(s,i,'tags',kind,id,{tags:[]},ctx,source) as {tags:Array<{key:string;value?:string}>};
     if(filter.certification&&!value.tags.some(t=>t.key==='system.certification_status'&&t.value===filter.certification))continue;
     if(filter.certifications?.length&&!value.tags.some(t=>t.key==='system.certification_status'&&(t.value==='certified'||t.value==='deprecated')&&filter.certifications!.includes(t.value)))continue;
     if(filter.domain!==undefined&&!domainsOfTags(value.tags).includes(filter.domain)&&!domainIdsOfTags(value.tags,wanted).length)continue;
     if(filter.domains?.length&&!filter.domains.some(name=>domainsOfTags(value.tags).includes(name))&&!domainIdsOfTags(value.tags,wantedAny).length)continue;
     if(!filter.tags.every(t=>value.tags.some(stored=>stored.key===t.key&&(t.value===undefined||stored.value===t.value))))continue;
     if(filter.tagAny?.length&&!filter.tagAny.some(t=>value.tags.some(stored=>stored.key===t.key&&(t.value===undefined||stored.value===t.value))))continue;
    }catch(error){if(error instanceof Refusal&&error.status===404)continue;throw error;}
   }
   matched.add(searchItemKey(item));
  }
  return matched;
 };
}
