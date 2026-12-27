import {Refusal} from '@datacube/contracts-ts';
import type {ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {CatalogService,CatalogContext} from './index.ts';
import {Denied} from './outcome.ts';
export interface DiscoverAsset {id:string;name:string;type:'Table';namespace:string;domains:string[];ownerSubjectId:string;owned:boolean;certified:boolean;deprecated:boolean;description:string;updatedAt:string;tags:string[]}
export interface DiscoverDomain {id:string;name:string;tag:string;namespace:string;assetCount:number;source:'domain'}
export interface DiscoverOverview {assets:DiscoverAsset[];domains:DiscoverDomain[]}
/** Domains of an object by tags (DAT-248, CAT-18): domain tag with value, or domain:X / domain=X key. The search filters by the same rule. */
export function domainsOfTags(tags:ReadonlyArray<{key:string;value?:string}>):string[]{
 return [...new Set(tags.map(tag=>tag.key.toLowerCase()==='domain'?tag.value?.trim():/^domain[:=](.+)$/i.exec(tag.key)?.[1]?.trim()).filter((v):v is string=>!!v))];
}
/** Domain metadata from dados.discover_domains used to determine membership in Manage Discover. */
export interface StoredDomain {id:string;name:string;tagKey:string}
/** Live workspace domains, in order of name. Discover's unique source, search domain filter, Catalogue and Dashboards. */
export async function liveDomains(s:TenantSession,ws:string):Promise<StoredDomain[]>{
 return (await s.query<StoredDomain>('SELECT domain_id AS id,name,tag_key AS "tagKey" FROM dados.discover_domains WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY lower(name),domain_id LIMIT 1000',[s.tenantId,ws])).rows;
}
/** DAT-248 (GOV-03): The asset is in the domain when it has its governed tag (the key) or its domain tag (CAT-18 rule). */
export function domainIdsOfTags(tags:ReadonlyArray<{key:string;value?:string}>,domains:ReadonlyArray<StoredDomain>):string[]{
 const keys=new Set(tags.map(tag=>tag.key)),named=new Set(domainsOfTags(tags).map(name=>name.toLowerCase()));
 return domains.filter(d=>keys.has(d.tagKey)||named.has(d.name.toLowerCase())).map(d=>d.id);
}
/** Projection of authorized metadata. No lines, fixed suggestions or concurrent index. */
export async function discoverOverview(catalog:CatalogService,s:TenantSession,i:ResolvedIdentity,c:CatalogContext,readTags?:(resource:ResourceRef,legacy:string[])=>Promise<Array<{key:string;value?:string}>>):Promise<DiscoverOverview>{
 const assets:DiscoverAsset[]=[],stored=await liveDomains(s,i.principal.workspaceId);let visited=0;
 const domains=new Map<string,DiscoverDomain>(stored.map(d=>[d.id,{id:d.id,name:d.name,tag:d.tagKey,namespace:'',assetCount:0,source:'domain'}]));
 const tick=()=>{if(++visited>10000)throw new Refusal(429,'quota_exceeded');};
 async function pages<T>(read:(cursor?:string)=>Promise<{items:T[];nextCursor:string|null}|Denied>):Promise<T[]>{const items:T[]=[];let cursor:string|undefined;do{tick();const page=await read(cursor);if(page instanceof Denied)return [];items.push(...page.items);cursor=page.nextCursor??undefined;}while(cursor);return items;}
 const catalogs=await pages(cursor=>catalog.listCatalogs(s,i,{limit:100,...(cursor?{cursor}:{})},c));
 for(const ca of catalogs){const schemas=await pages(cursor=>catalog.listSchemas(s,i,ca.name,{limit:100,...(cursor?{cursor}:{})},c));
  for(const sc of schemas){const tables=await pages(cursor=>catalog.listTables(s,i,ca.name,sc.name,{limit:100,...(cursor?{cursor}:{})},c));
   for(const summary of tables){tick();const detail=await catalog.getTable(s,i,{catalog:ca.name,schema:sc.name,table:summary.name},{...c,includeStorageDetails:false});if(detail instanceof Denied)continue;
    let assigned:Array<{key:string;value?:string}>;try{assigned=readTags?await readTags(detail.dataset,detail.tags??[]):(detail.tags??[]).map(key=>({key}));}catch(error){if(error instanceof Refusal&&(error.status===403||error.status===404))continue;throw error;}
    if(assets.length>=2000)throw new Refusal(429,'quota_exceeded');
    const namespace=`${ca.name}.${sc.name}`,tags=detail.tags??[],groups=domainIdsOfTags(assigned,stored);
    for(const id of groups)domains.get(id)!.assetCount++;
    assets.push({id:`${namespace}.${summary.name}`,name:summary.name,type:'Table',namespace,domains:groups,ownerSubjectId:detail.ownerSubjectId,owned:detail.ownerSubjectId===i.principal.subjectId,certified:summary.certification==='certified',deprecated:summary.certification==='deprecated',description:detail.description??'',updatedAt:detail.updatedAt,tags});
   }
  }
 }
 assets.sort((a,b)=>Number(b.certified)-Number(a.certified)||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
 return {assets,domains:[...domains.values()]};
}
