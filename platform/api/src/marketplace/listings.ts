import {randomUUID} from 'node:crypto';
import {Denied,hidden} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {MarketplaceListing,MarketplaceListingRequest} from '@datacube/contracts-ts';
import {revokeGrants} from './grants.ts';
import {providerRow} from './providers.ts';
import {capturePublication,sourceWorkspaces} from './sources.ts';
import type {Publication} from './sources.ts';
import {audit,conflict,expected,input,invalid,lock,manager,page,publicUrl,replay,stamp} from './shared.ts';
import type {Context,PageQuery} from './shared.ts';

export interface ListingRow {listing_id:string;provider_id:string;provider_name:string;name:string;definition:MarketplaceListingRequest;state:MarketplaceListing['state'];publication:Publication|null;published_at:Date|null;revision:number;created_at:Date;updated_at:Date}
export const listingProject=(r:ListingRow):MarketplaceListing=>({id:r.listing_id,...r.definition,providerName:r.provider_name,dataAssets:r.publication?.assets??[],state:r.state,publishedAt:r.published_at?.toISOString()??null,...stamp(r)});
export async function listingRow(c:Context,id:string){return (await c.s.query<ListingRow>('SELECT l.*,p.name AS provider_name FROM dados.marketplace_listings l JOIN dados.marketplace_providers p ON p.tenant_id=l.tenant_id AND p.workspace_id=l.workspace_id AND p.provider_id=l.provider_id WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.listing_id=$3',[c.s.tenantId,c.i.principal.workspaceId,id])).rows[0]??null;}
export async function getListing(c:Context,id:string,manage=false){
 if(manage){const denied=await manager(c);if(denied)return denied;}
 const row=await listingRow(c,id);return row&&(manage||row.state==='published')?listingProject(row):hidden();
}
export interface ListingQuery extends PageQuery {q?:string;providerId?:string;category?:string;access?:string;sort?:string;providers?:string[];categories?:string[]}
export async function listListings(c:Context,q:ListingQuery){
 if(q.manage){const denied=await manager(c);if(denied)return denied;}
 if(q.access&&!['instant','request'].includes(q.access)||q.sort&&!['Relevance','Newest','Name (A-Z)','Popularity'].includes(q.sort))throw invalid();
 const order=q.sort==='Newest'?'updated_at DESC,listing_id':q.sort==='Popularity'?"(SELECT count(*) FROM dados.marketplace_access a WHERE a.tenant_id=marketplace_listings.tenant_id AND a.workspace_id=marketplace_listings.workspace_id AND a.listing_id=marketplace_listings.listing_id AND a.status='Installed') DESC,lower(name),listing_id":undefined;
 const where=`${q.manage?"state<>'archived'":"state='published'"} AND ($3='' OR strpos(lower(name||' '||(definition->>'description')),lower($3))>0)
  AND ($4='' OR provider_id=$4) AND ($5='' OR definition->>'category'=$5) AND ($6='' OR definition->>'access'=$6)
  AND (cardinality($7::text[])=0 OR provider_id IN(SELECT p.provider_id FROM dados.marketplace_providers p WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.name=ANY($7)))
  AND (cardinality($8::text[])=0 OR definition->>'category'=ANY($8))`;
 const binding={q:q.q??'',providerId:q.providerId??'',category:q.category??'',access:q.access??'',sort:q.sort??'Relevance',manage:!!q.manage,providers:q.providers??[],categories:q.categories??[]};
 const found=await page<ListingRow>(c,'marketplace_listings','listing_id',q,where,[binding.q,binding.providerId,binding.category,binding.access,binding.providers,binding.categories],binding,order);
 const providers=(await c.s.query<{provider_id:string;name:string}>('SELECT provider_id,name FROM dados.marketplace_providers WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=ANY($3::text[])',[c.s.tenantId,c.i.principal.workspaceId,[...new Set(found.rows.map(r=>r.provider_id))]])).rows;
 const names=new Map(providers.map(p=>[p.provider_id,p.name]));
 return {items:found.rows.map(r=>listingProject({...r,provider_name:names.get(r.provider_id)!})),nextCursor:found.nextCursor,total:found.total};
}
export async function saveListing(c:Context,id:string|null,body:unknown,revision:number|null,key:string){
 const value=input<MarketplaceListingRequest>('MarketplaceListingRequest',body);
 publicUrl(value.licenseUrl);
 if(value.name!==value.name.trim()||!value.name.trim()||value.source.table!==null&&value.source.schema===null)throw invalid();
 await lock(c);const denied=await manager(c);if(denied)return denied;
 const prior=await replay(c,id?'listing.update':'listing.create',key,{id,body:value,revision});if(prior.id)return getListing(c,prior.id,true);
 const row=id?await listingRow(c,id):null;if(id&&!row)return hidden();
 if(row){expected(row.revision,revision!);if(row.state==='published'||row.state==='archived'||row.definition.access!==value.access)throw conflict();}
 if(!await providerRow(c,value.providerId))return hidden();
 if((await c.s.query("SELECT 1 FROM dados.marketplace_listings WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=$3 AND lower(name)=lower($4) AND listing_id<>$5 AND state<>'archived'",[c.s.tenantId,c.i.principal.workspaceId,value.providerId,value.name,id??''])).rows.length)throw conflict();
 if(!id&&Number((await c.s.query<{n:string}>('SELECT count(*) AS n FROM dados.marketplace_listings WHERE tenant_id=$1 AND workspace_id=$2',[c.s.tenantId,c.i.principal.workspaceId])).rows[0]!.n)>=10000)throw new Refusal(429,'quota_exceeded');
 const actual=id??randomUUID();
 if(id)await c.s.query('UPDATE dados.marketplace_listings SET provider_id=$4,name=$5,definition=$6,publication=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND listing_id=$3',[c.s.tenantId,c.i.principal.workspaceId,id,value.providerId,value.name,JSON.stringify(value)]);
 else await c.s.query('INSERT INTO dados.marketplace_listings(tenant_id,workspace_id,listing_id,provider_id,name,definition) VALUES($1,$2,$3,$4,$5,$6)',[c.s.tenantId,c.i.principal.workspaceId,actual,value.providerId,value.name,JSON.stringify(value)]);
 await prior.finish(actual);await audit(c,id?'listing.update':'listing.create',actual,true);return getListing(c,actual,true);
}
export async function transitionListing(c:Context,id:string,action:'publish'|'unpublish'|'archive',revision:number,key:string){
 const observed=await listingRow(c,id);
 const workspaces=observed?[...new Set([...(observed.publication?.targets.map(t=>t.workspaceId)??[]),...await sourceWorkspaces(c,observed.definition.source)])]:[];
 await lock(c,workspaces);const denied=await manager(c);if(denied)return denied;
 const prior=await replay(c,'listing.'+action,key,{id,revision});if(prior.id)return getListing(c,prior.id,true);
 const row=await listingRow(c,id);if(!row)return hidden();expected(row.revision,revision);
 if(action==='publish'){
  if(!['draft','unpublished'].includes(row.state))throw conflict();
  if(!row.definition.category.trim()||!row.definition.terms.trim()||!row.definition.source.catalog.trim())throw invalid();
  const publication=await capturePublication(c,row.definition.source,workspaces);
  if(publication instanceof Denied)return publication;
  await c.s.query("UPDATE dados.marketplace_listings SET state='published',publication=$4,published_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND listing_id=$3",[c.s.tenantId,c.i.principal.workspaceId,id,JSON.stringify(publication)]);
 }else{
  if(action==='unpublish'&&row.state!=='published'||action==='archive'&&!['draft','unpublished'].includes(row.state))throw conflict();
  await revokeGrants(c,{listingId:id});
  await c.s.query("UPDATE dados.marketplace_access SET status=CASE WHEN status='Installed' THEN 'Removed' ELSE 'Cancelled' END,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND listing_id=$3 AND status IN('Installed','Pending')",[c.s.tenantId,c.i.principal.workspaceId,id]);
  await c.s.query('UPDATE dados.marketplace_listings SET state=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND listing_id=$3',[c.s.tenantId,c.i.principal.workspaceId,id,action==='archive'?'archived':'unpublished']);
 }
 await prior.finish(id);await audit(c,'listing.'+action,id,true);return getListing(c,id,true);
}
