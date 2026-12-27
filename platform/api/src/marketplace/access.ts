import {randomUUID} from 'node:crypto';
import {Denied,hidden} from '@datacube/catalog';
import {digest} from '@datacube/contracts-ts';
import type {MarketplaceAccess,MarketplaceAccessRequest,Principal} from '@datacube/contracts-ts';
import {issueGrants,recipientAllowed,revokeGrants} from './grants.ts';
import {listingRow} from './listings.ts';
import type {ListingRow} from './listings.ts';
import {publicationAllowed,publicationStale} from './sources.ts';
import {audit,conflict,expected,human,input,invalid,lock,manager,page,replay,stamp} from './shared.ts';
import type {Context,PageQuery} from './shared.ts';

interface Row {access_id:string;listing_id:string;listing_name:string;provider_name:string;access_mode:'instant'|'request';subject_id:string;requester:Principal;status:MarketplaceAccess['status'];catalog_name:string;terms_digest:string;terms_accepted_at:Date;reviewed_at:Date|null;installed_at:Date|null;listing_revision:number;publication_digest:string;company:string;intended_use:string;additional_comments:string;revision:number;created_at:Date;updated_at:Date}
const project=(r:Row):MarketplaceAccess=>({id:r.access_id,listingId:r.listing_id,listingName:r.listing_name,providerName:r.provider_name,accessMode:r.access_mode,subjectId:r.subject_id,status:r.status,catalogName:r.catalog_name,termsDigest:r.terms_digest,termsAcceptedAt:r.terms_accepted_at.toISOString(),reviewedAt:r.reviewed_at?.toISOString()??null,installedAt:r.installed_at?.toISOString()??null,company:r.company,intendedUse:r.intended_use,additionalComments:r.additional_comments,...stamp(r)});
const terms=(r:ListingRow)=>digest({terms:r.definition.terms,licenseUrl:r.definition.licenseUrl});
async function row(c:Context,id:string){return (await c.s.query<Row>("SELECT a.*,p.name AS provider_name,l.definition->>'access' AS access_mode FROM dados.marketplace_access a JOIN dados.marketplace_listings l ON l.tenant_id=a.tenant_id AND l.workspace_id=a.workspace_id AND l.listing_id=a.listing_id JOIN dados.marketplace_providers p ON p.tenant_id=l.tenant_id AND p.workspace_id=l.workspace_id AND p.provider_id=l.provider_id WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.access_id=$3",[c.s.tenantId,c.i.principal.workspaceId,id])).rows[0]??null;}
export interface AccessQuery extends PageQuery {q?:string;status?:string;mode?:string;listingId?:string}
export async function listAccess(c:Context,q:AccessQuery){
 const denied=q.manage?await manager(c):await human(c);if(denied)return denied;
 if(q.status&&!['Pending','Installed','Removed','Rejected','Cancelled','Revoked'].includes(q.status)||q.mode&&!['instant','request'].includes(q.mode))throw invalid();
 const values:unknown[]=q.manage?[]:[c.i.principal.subjectId],next=values.length+3;
 const where=`${q.manage?'true':'subject_id=$3'} AND ($${next}='' OR strpos(lower(listing_name),lower($${next}))>0)
  AND ($${next+1}='' OR status=$${next+1}) AND ($${next+2}='' OR EXISTS(SELECT 1 FROM dados.marketplace_listings l WHERE l.tenant_id=marketplace_access.tenant_id AND l.workspace_id=marketplace_access.workspace_id AND l.listing_id=marketplace_access.listing_id AND (l.definition->>'access'=$${next+2} OR $${next+2}='request' AND marketplace_access.status IN('Pending','Rejected','Cancelled','Revoked')))) AND ($${next+3}='' OR listing_id=$${next+3})`;
 const binding={manage:!!q.manage,q:q.q??'',status:q.status??'',mode:q.mode??'',listingId:q.listingId??''};values.push(binding.q,binding.status,binding.mode,binding.listingId);
 const found=await page<Row>(c,'marketplace_access','access_id',q,where,values,binding,'created_at DESC,access_id');
 const listings=(await c.s.query<{listing_id:string;provider_name:string;access_mode:'instant'|'request'}>("SELECT l.listing_id,p.name AS provider_name,l.definition->>'access' AS access_mode FROM dados.marketplace_listings l JOIN dados.marketplace_providers p ON p.tenant_id=l.tenant_id AND p.workspace_id=l.workspace_id AND p.provider_id=l.provider_id WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.listing_id=ANY($3::text[])",[c.s.tenantId,c.i.principal.workspaceId,[...new Set(found.rows.map(r=>r.listing_id))]])).rows;
 const metadata=new Map(listings.map(l=>[l.listing_id,l]));
 return {items:found.rows.map(r=>project({...r,provider_name:metadata.get(r.listing_id)!.provider_name,access_mode:metadata.get(r.listing_id)!.access_mode})),nextCursor:found.nextCursor};
}
async function own(c:Context,id:string,manage=false){const found=await row(c,id);return found&&(manage||found.subject_id===c.i.principal.subjectId)?project(found):hidden();}
/**
 * * DAT-324: The manager has withdrawn this person's access to this product and no one has approved it again later. For the time being, neither the instant
 * installation nor the rest of an old installation returns access: only a new request, approved by those who manage Marketplace.
 */
async function withdrawn(c:Context,listingId:string,subjectId:string){
 return (await c.s.query(`SELECT 1 FROM dados.marketplace_access r WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND r.listing_id=$3 AND r.subject_id=$4 AND r.status='Revoked'
  AND NOT EXISTS(SELECT 1 FROM dados.marketplace_access ok WHERE ok.tenant_id=r.tenant_id AND ok.workspace_id=r.workspace_id AND ok.listing_id=r.listing_id AND ok.subject_id=r.subject_id
   AND ok.status IN('Installed','Removed') AND ok.reviewed_at>r.reviewed_at) LIMIT 1`,[c.s.tenantId,c.i.principal.workspaceId,listingId,subjectId])).rows.length>0;
}
// Those who ask and approve read the same reason; nothing here says which object or rule has prevented.
const accessRefusal={
 publisher:'The person who published this data product can no longer share its data. The provider needs to publish it again.',
 recipient:'The person asking for access cannot receive this data. They need to be an active member of the workspace that holds the data, and no access rule there can block them.',
};
export async function requestAccess(c:Context,listingId:string,body:unknown,key:string){
 const value=input<MarketplaceAccessRequest>('MarketplaceAccessRequest',body),observed=await listingRow(c,listingId);
 await lock(c,observed?.publication?.targets.map(t=>t.workspaceId)??[]);
 const denied=await human(c);if(denied)return denied;
 const prior=await replay(c,'access.request',key,{listingId,body:value});if(prior.id)return own(c,prior.id);
 const listing=await listingRow(c,listingId);if(!listing||listing.state!=='published'||!listing.publication)return hidden();
 expected(listing.revision,value.listingRevision);
 if(await publicationStale(c,listing.publication))return new Denied(409,'revision_conflict',[],{message:'The provider needs to republish this data product before new access can be granted.'});
 if(!await publicationAllowed(c,listing.publication)){await audit(c,'access.authority',listingId,false);return new Denied(403,'forbidden',[],{message:accessRefusal.publisher});}
 if(listing.definition.access==='request'&&(!value.company.trim()||!value.intendedUse.trim()))throw invalid();
 if((await c.s.query("SELECT 1 FROM dados.marketplace_access WHERE tenant_id=$1 AND workspace_id=$2 AND listing_id=$3 AND subject_id=$4 AND status IN('Pending','Installed')",[c.s.tenantId,c.i.principal.workspaceId,listingId,c.i.principal.subjectId])).rows.length)throw conflict();
 const id=randomUUID(),status=listing.definition.access==='instant'&&!await withdrawn(c,listingId,c.i.principal.subjectId)?'Installed':'Pending';
 if(status==='Installed'&&!await recipientAllowed(c,listing.publication,c.i.principal)){await audit(c,'access.recipient',listingId,false);return new Denied(403,'forbidden',[],{message:accessRefusal.recipient});}
 await c.s.query(`INSERT INTO dados.marketplace_access(tenant_id,workspace_id,access_id,listing_id,subject_id,listing_name,catalog_name,status,terms_digest,listing_revision,publication_digest,company,intended_use,additional_comments,reviewed_at,installed_at,requester)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULL,CASE WHEN $8='Installed' THEN clock_timestamp() ELSE NULL END,$15)`,[c.s.tenantId,c.i.principal.workspaceId,id,listingId,c.i.principal.subjectId,listing.name,listing.definition.source.catalog,status,terms(listing),listing.revision,digest(listing.publication),value.company,value.intendedUse,value.additionalComments,JSON.stringify(c.i.principal)]);
 if(status==='Installed')await issueGrants(c,listing.publication,id,c.i.principal.subjectId);
 await prior.finish(id);await audit(c,'access.request',id,true,{listingId,listingRevision:listing.revision,termsDigest:terms(listing),status});return own(c,id);
}
export async function transitionAccess(c:Context,id:string,action:'approve'|'reject'|'cancel'|'uninstall'|'restore'|'revoke',revision:number,key:string){
 const observed=await row(c,id),listing=observed?await listingRow(c,observed.listing_id):null;
 const issued=(await c.s.query<{policy_workspace_id:string}>('SELECT DISTINCT policy_workspace_id FROM dados.marketplace_grants WHERE tenant_id=$1 AND workspace_id=$2 AND access_id=$3',[c.s.tenantId,c.i.principal.workspaceId,id])).rows;
 await lock(c,[...(listing?.publication?.targets.map(t=>t.workspaceId)??[]),...issued.map(t=>t.policy_workspace_id)]);
 const manage=action==='approve'||action==='reject'||action==='revoke',denied=manage?await manager(c):await human(c);if(denied)return denied;
 const prior=await replay(c,'access.'+action,key,{id,revision});if(prior.id)return own(c,prior.id,manage);
 const current=await row(c,id);if(!current||!manage&&current.subject_id!==c.i.principal.subjectId)return hidden();expected(current.revision,revision);
 const needed=action==='approve'||action==='reject'||action==='cancel'?'Pending':action==='restore'?'Removed':'Installed';if(current.status!==needed)throw conflict();
 // DAT-324: The person administering Marketplace does not approve the request itself; another person decides.
 if(action==='approve'&&current.subject_id===c.i.principal.subjectId){await audit(c,'access.approve',id,false);return new Denied(403,'forbidden',[],{message:'You cannot approve your own request. Ask another Marketplace admin.'});}
 let status:MarketplaceAccess['status'];
 if(action==='approve'||action==='restore'){
  if((await c.s.query("SELECT 1 FROM dados.marketplace_access WHERE tenant_id=$1 AND workspace_id=$2 AND listing_id=$3 AND subject_id=$4 AND access_id<>$5 AND status IN('Pending','Installed')",[c.s.tenantId,c.i.principal.workspaceId,current.listing_id,current.subject_id,id])).rows.length)throw conflict();
  const live=await listingRow(c,current.listing_id);
  if(!live||live.state!=='published'||!live.publication)throw conflict();
  // DAT-324: Post-approval publication begins again; those who have lost access to the product withdrawal ask again instead of restoring.
  if(action==='restore'&&live.definition.access==='request'&&!(current.installed_at&&live.published_at&&current.installed_at>=live.published_at))return new Denied(409,'revision_conflict',[],{message:'This data product was published again after your access ended. Send a new request.'});
  if(action==='restore'&&await withdrawn(c,current.listing_id,current.subject_id))return new Denied(409,'revision_conflict',[],{message:'A Marketplace admin ended your access to this data product. Send a new request.'});
  if(digest(live.publication)!==current.publication_digest||terms(live)!==current.terms_digest)throw conflict();
  if(await publicationStale(c,live.publication))return new Denied(409,'revision_conflict',[],{message:'The provider needs to republish this data product before new access can be granted.'});
  if(!await recipientAllowed(c,live.publication,current.requester)){await audit(c,'access.recipient',id,false);return new Denied(403,'forbidden',[],{message:accessRefusal.recipient});}
  if(!await publicationAllowed(c,live.publication)){await audit(c,'access.authority',id,false);return new Denied(403,'forbidden',[],{message:accessRefusal.publisher});}
  await issueGrants(c,live.publication,id,current.subject_id);status='Installed';
 }else if(action==='uninstall'){await revokeGrants(c,{accessId:id});status='Removed';}
 // DAT-324: removed by the manager. 'Revoked' does not accept restore: to return, the person sends a new request.
 else if(action==='revoke'){await revokeGrants(c,{accessId:id});status='Revoked';}
 else status=action==='reject'?'Rejected':'Cancelled';
 await c.s.query("UPDATE dados.marketplace_access SET status=$4,reviewed_at=CASE WHEN $5 IN('approve','reject','revoke') THEN clock_timestamp() ELSE reviewed_at END,installed_at=CASE WHEN $4='Installed' THEN clock_timestamp() ELSE installed_at END,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND access_id=$3",[c.s.tenantId,c.i.principal.workspaceId,id,status,action]);
 await prior.finish(id);await audit(c,'access.'+action,id,true,{listingId:current.listing_id,status});return own(c,id,manage);
}
