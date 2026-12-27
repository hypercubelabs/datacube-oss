// Authorized association of notebook snapshots. Never expands getAsset/getVersion nor grants execution at source.
import {randomUUID} from 'node:crypto';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {NotebookCell,NotebookDocument,OpenSharingShare} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {findMemberships} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {signCursor,verifyCursor} from '@datacube/search';
import {createHmac} from 'node:crypto';
import {openSharingNotebookAuthority} from '@datacube/policy';
import type {OpenSharingNotebookSource} from '@datacube/policy';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';
import {lockWorkspace} from './workspace.ts';
import {sharingAudit,sharingCanManage,sharingLock,sharingTenantLock} from './open-sharing.ts';
import type {OpenSharingContext,OpenSharingQuery} from './open-sharing.ts';

export interface OpenSharingNotebookContent {language:NotebookDocument['language'];cells:NotebookCell[]}
export interface OpenSharingNotebookMember {alias:string;version:string;contentDigest:string;createdAt:string;active:boolean}
export interface OpenSharingNotebookPreview extends OpenSharingNotebookContent {alias:string;version:string;contentDigest:string}
export interface OpenSharingNotebookReceived extends OpenSharingNotebookMember {publisherWorkspaceId:string;shareId:string;shareName:string;share:OpenSharingShare}
export interface OpenSharingNotebookCapture {notebookId:string;version:string;alias:string}
interface SnapshotBinding {workspaceId:string;shareId:string;alias:string;snapshotId:string;notebookId:string;version:string;sourceDigest:string;contentDigest:string}
type Grant={kind:'capture';workspaceId:string;shareId:string;snapshotId:string;request:OpenSharingNotebookCapture}|{kind:'read';binding:SnapshotBinding};
declare const notebookClaim:unique symbol;
export type OpenSharingNotebookClaim={readonly [notebookClaim]:true};
const claims=new WeakMap<OpenSharingNotebookClaim,{session:TenantSession;identity:ResolvedIdentity;grant:Grant}>();
const claim=(c:OpenSharingContext,grant:Grant)=>{const proof=Object.freeze({}) as OpenSharingNotebookClaim;claims.set(proof,{session:c.session,identity:c.identity,grant});return proof;};
/** Only the Owner Notebooks consumes the capacity, in the same transaction and with the real identity that originated it. */
export function consumeOpenSharingNotebookClaim(s:TenantSession,i:ResolvedIdentity,proof:OpenSharingNotebookClaim):Grant{
 const entry=claims.get(proof);
 if(!entry||entry.session!==s||entry.identity!==i||i.principal.tenantId!==s.tenantId)throw new Refusal(403,'forbidden');
 claims.delete(proof);return entry.grant;
}
export interface OpenSharingNotebookSnapshotPort {
 capture(c:OpenSharingContext,proof:OpenSharingNotebookClaim):Promise<{sourceDigest:string;contentDigest:string}|Denied>;
 preview(c:OpenSharingContext,proof:OpenSharingNotebookClaim):Promise<OpenSharingNotebookPreview|Denied>;
 clone(c:OpenSharingContext,proof:OpenSharingNotebookClaim,request:{name:string;parentId:string},key:string):Promise<NotebookDocument|Denied>;
}
interface Share {owner_subject_id:string;owner_kind:'human'|'service';revision:number;state:string}
interface MemberRow {workspace_id:string;share_id:string;alias:string;snapshot_id:string;notebook_id:string;source_version:string;source_digest:string;content_digest:string;
 publisher_id:string;publisher_kind:'human'|'service';publisher_purpose:string;active:boolean;revision:number;created_at:Date}
const conflict=()=>new Refusal(409,'revision_conflict');
const validAlias=(v:string)=>/^[a-z0-9][a-z0-9_-]{0,62}$/.test(v);
const source=(r:MemberRow):OpenSharingNotebookSource=>({workspaceId:r.workspace_id,notebookId:r.notebook_id,version:r.source_version,digest:r.source_digest,publisherId:r.publisher_id,publisherKind:r.publisher_kind,purpose:r.publisher_purpose});
const binding=(r:MemberRow):SnapshotBinding=>({workspaceId:r.workspace_id,shareId:r.share_id,alias:r.alias,snapshotId:r.snapshot_id,notebookId:r.notebook_id,version:r.source_version,sourceDigest:r.source_digest,contentDigest:r.content_digest});
const project=(r:MemberRow):OpenSharingNotebookMember=>({alias:r.alias,version:r.source_version,contentDigest:r.content_digest,createdAt:r.created_at.toISOString(),active:r.active});
const memberStamp=(r:MemberRow)=>digest({binding:binding(r),source:source(r),active:r.active,revision:r.revision});
async function share(c:OpenSharingContext,id:string){return (await c.session.query<Share>('SELECT * FROM dados.open_shares WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows[0];}
async function member(c:OpenSharingContext,ws:string,id:string,alias:string){return (await c.session.query<MemberRow>('SELECT * FROM dados.open_share_notebooks WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND alias=$4',[c.session.tenantId,ws,id,alias])).rows[0];}
async function visible(c:OpenSharingContext,r:MemberRow):Promise<string|null>{
 const s=c.session,p=c.identity.principal;
 if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||c.recipientBinding||!r.active)return null;
 const current=await member(c,r.workspace_id,r.share_id,r.alias);if(!current||memberStamp(current)!==memberStamp(r))return null;
 const live=(await s.query<{revision:number;recipient_id:string;recipient_revision:number;assignment_revision:number}>(`SELECT sh.revision,r.recipient_id,r.revision AS recipient_revision,a.revision AS assignment_revision
  FROM dados.open_shares sh JOIN dados.open_share_assignments a ON a.tenant_id=sh.tenant_id AND a.workspace_id=sh.workspace_id AND a.share_id=sh.share_id AND a.active
  JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
  WHERE sh.tenant_id=$1 AND sh.workspace_id=$2 AND sh.share_id=$3 AND sh.state='active'
  AND sh.owner_subject_id=$4 AND sh.owner_kind=$5 AND r.authentication_type='local' AND r.revoked_at IS NULL
  AND r.consumer_workspace_id=$6 AND r.subject_id=$7 AND r.subject_kind=$8 ORDER BY r.recipient_id`,
 [s.tenantId,r.workspace_id,r.share_id,r.publisher_id,r.publisher_kind,p.workspaceId,p.subjectId,p.subjectKind])).rows;
 if(!live.length)return null;
 for(const ws of new Set([r.workspace_id,p.workspaceId]))if(!(await findMemberships(s,p.subjectId,ws)).some(m=>m.state==='active'&&m.subjectKind===p.subjectKind))return null;
 const authority=await openSharingNotebookAuthority(s,source(r));
 return authority.allowed?digest({live,authority:authority.stamp,member:memberStamp(r)}):null;
}
/** Recipient Open/OIDC by protocol: the credentials are attached to the recipe (binding), the share needs to be assigned to it and the opt-in connected. */
async function visibleOpen(c:OpenSharingContext,r:MemberRow):Promise<string|null>{
 const s=c.session,p=c.identity.principal,b=c.recipientBinding;
 if(!b||p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||!r.active||b.publisherWorkspaceId!==r.workspace_id)return null;
 const current=await member(c,r.workspace_id,r.share_id,r.alias);if(!current||memberStamp(current)!==memberStamp(r))return null;
 const live=(await s.query<{revision:number;recipient_revision:number;assignment_revision:number}>(`SELECT sh.revision,r.revision AS recipient_revision,a.revision AS assignment_revision
  FROM dados.open_shares sh JOIN dados.open_share_assignments a ON a.tenant_id=sh.tenant_id AND a.workspace_id=sh.workspace_id AND a.share_id=sh.share_id AND a.active AND a.recipient_id=$6
  JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
  JOIN dados.metastores m ON m.tenant_id=sh.tenant_id AND m.external_sharing_enabled
  WHERE sh.tenant_id=$1 AND sh.workspace_id=$2 AND sh.share_id=$3 AND sh.state='active' AND sh.owner_subject_id=$4 AND sh.owner_kind=$5
  AND r.authentication_type IN ('open','oidc') AND r.revoked_at IS NULL AND r.consumer_workspace_id=$7 AND r.subject_id=$8 AND r.subject_kind=$9`,
 [s.tenantId,r.workspace_id,r.share_id,r.publisher_id,r.publisher_kind,b.recipientId,p.workspaceId,p.subjectId,p.subjectKind])).rows;
 if(!live.length)return null;
 const authority=await openSharingNotebookAuthority(s,source(r));
 return authority.allowed?digest({live,authority:authority.stamp,member:memberStamp(r),binding:b}):null;
}
export interface OpenSharingProtocolNotebook {name:string;share:string;version:string;contentDigest:string}
export function createOpenSharingNotebooks(port:OpenSharingNotebookSnapshotPort){return {
 /** Protocol (Datacube extension): Lists the share notebooks visible to the authenticated Open/OIDC recipient. Never returns content here. */
 async protocolList(c:OpenSharingContext,publisher:string,shareName:string):Promise<OpenSharingProtocolNotebook[]>{
  if(!c.recipientBinding||c.recipientBinding.publisherWorkspaceId!==publisher)return [];
  const rows=(await c.session.query<MemberRow&{share_name:string}>(`SELECT n.*,sh.name AS share_name FROM dados.open_share_notebooks n JOIN dados.open_shares sh ON sh.tenant_id=n.tenant_id AND sh.workspace_id=n.workspace_id AND sh.share_id=n.share_id
   WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND lower(sh.name)=lower($3) AND n.active ORDER BY n.alias LIMIT 101`,[c.session.tenantId,publisher,shareName])).rows;
  if(rows.length>100)throw new Refusal(429,'quota_exceeded');
  const items:OpenSharingProtocolNotebook[]=[];
  for(const r of rows){if(c.deadline!==undefined&&Date.now()>=c.deadline)throw new Refusal(429,'quota_exceeded');if(await visibleOpen(c,r))items.push({name:r.alias,share:r.share_name,version:r.source_version,contentDigest:r.content_digest});}
  await sharingAudit(c,'share','notebooks.protocol.list',shareName,true);return items;
 },
 /** Protocol: static content of a share notebook; reconfered visibility after reading, as in the previous local. */
 async protocolRead(c:OpenSharingContext,publisher:string,shareName:string,alias:string):Promise<OpenSharingNotebookPreview|Denied>{
  if(!c.recipientBinding||c.recipientBinding.publisherWorkspaceId!==publisher)return hidden();
  const r=(await c.session.query<MemberRow>(`SELECT n.* FROM dados.open_share_notebooks n JOIN dados.open_shares sh ON sh.tenant_id=n.tenant_id AND sh.workspace_id=n.workspace_id AND sh.share_id=n.share_id
   WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND lower(sh.name)=lower($3) AND n.alias=$4`,[c.session.tenantId,publisher,shareName,alias])).rows[0];
  const before=r?await visibleOpen(c,r):null;if(!r||!before){await sharingAudit(c,'share','notebooks.protocol.read',alias,false);return hidden();}
  const value=await port.preview(c,claim(c,{kind:'read',binding:binding(r)}));
  if(before!==await visibleOpen(c,r))throw new Refusal(404,'not_found');
  await sharingAudit(c,'share','notebooks.protocol.read',r.share_id,!(value instanceof Denied));return value;
 },
 async received(c:OpenSharingContext,q:OpenSharingQuery):Promise<{items:OpenSharingNotebookReceived[];nextCursor:string|null}|Denied>{
  const p=c.identity.principal,s=c.session,limit=q.limit??25,search=q.q??'',deadline=c.deadline??Date.now()+20000;
  if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||c.recipientBinding)return hidden();
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||search.length>256||/[\u0000-\u001f\u007f]/.test(search))throw new Refusal(400,'invalid_schema');
  const rows=(await s.query<MemberRow&{share_name:string;share_description:string;share_owner_id:string;share_owner_kind:'human'|'service';share_revision:number;share_created_at:Date;share_updated_at:Date}>(`SELECT DISTINCT n.*,sh.name AS share_name,
   sh.description AS share_description,sh.owner_subject_id AS share_owner_id,sh.owner_kind AS share_owner_kind,sh.revision AS share_revision,sh.created_at AS share_created_at,sh.updated_at AS share_updated_at FROM dados.open_share_notebooks n
   JOIN dados.open_shares sh ON sh.tenant_id=n.tenant_id AND sh.workspace_id=n.workspace_id AND sh.share_id=n.share_id AND sh.state='active'
   JOIN dados.open_share_assignments a ON a.tenant_id=n.tenant_id AND a.workspace_id=n.workspace_id AND a.share_id=n.share_id AND a.active
   JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
   WHERE n.tenant_id=$1 AND r.consumer_workspace_id=$2 AND r.subject_id=$3 AND r.subject_kind=$4 AND r.authentication_type='local'
   AND r.revoked_at IS NULL AND n.active AND (strpos(lower(sh.name),lower($5))>0 OR strpos(lower(n.alias),lower($5))>0)
   ORDER BY n.workspace_id,n.share_id,n.alias LIMIT 501`,[s.tenantId,p.workspaceId,p.subjectId,p.subjectKind,search])).rows;
  if(rows.length>500)throw new Refusal(429,'quota_exceeded');
  const items:OpenSharingNotebookReceived[]=[],visibility:unknown[]=[];
  for(const row of rows){
   if(Date.now()>=deadline)throw new Refusal(429,'quota_exceeded');
   const state=await visible(c,row);if(!state)continue;visibility.push(state);
   items.push({...project(row),publisherWorkspaceId:row.workspace_id,shareId:row.share_id,shareName:row.share_name,share:{id:row.share_id,publisherWorkspaceId:row.workspace_id,name:row.share_name,description:row.share_description,ownerSubjectId:row.share_owner_id,ownerKind:row.share_owner_kind,revision:row.share_revision,createdAt:row.share_created_at.toISOString(),updatedAt:row.share_updated_at.toISOString()}});
  }
  const scope={tenant:s.tenantId,workspace:p.workspaceId,subject:p.subjectId,kind:p.subjectKind,purpose:p.purpose,query:digest({limit,search}),visibility:digest(visibility)};
  const key=createHmac('sha256',c.policy.versionKey).update('datacube/open-sharing/notebooks-received/v1').digest();
  const offset=q.cursor?verifyCursor(key,'workspace-cursor',q.cursor,scope,Date.now(),{staleKeys:['visibility']}):0;
  await sharingAudit(c,'share','notebooks.received','collection',true);
  return {items:items.slice(offset,offset+limit),nextCursor:items.length>offset+limit?signCursor(key,'workspace-cursor',scope,offset+limit,Date.now()+600000):null};
 },
 async list(c:OpenSharingContext,id:string):Promise<{revision:number;items:OpenSharingNotebookMember[]}|Denied>{
  const sh=await share(c,id);if(!sh||!await sharingCanManage(c,sh))return hidden();
  const rows=(await c.session.query<MemberRow>('SELECT * FROM dados.open_share_notebooks WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 ORDER BY alias',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows;
  await sharingAudit(c,'share','notebooks.list',id,true);return {revision:sh.revision,items:rows.map(project)};
 },
 async add(c:OpenSharingContext,id:string,request:OpenSharingNotebookCapture,revision:number,key:string):Promise<{revision:number;item:OpenSharingNotebookMember}|Denied>{
  if(!validAlias(request.alias)||!/^v[1-9][0-9]{0,8}$/.test(request.version))throw new Refusal(400,'invalid_schema');
  assertIdempotencyKey(key);await sharingLock(c);
  const s=c.session,p=c.identity.principal,sh=await share(c,id);
  // The capture requires the actual Share owner, even when another administrator can suspend it.
  if(!sh||!await sharingCanManage(c,sh)||sh.owner_subject_id!==p.subjectId||sh.owner_kind!==p.subjectKind)return hidden();
  if(sh.state==='trashed')throw new Refusal(409,'invalid_transition');
  const op='open-sharing.notebook.add:'+p.workspaceId,hash=digest({id,request,revision});
  const previous=await beginIdempotent<{alias:string}>(s,p.subjectId,op,key,hash);
  if(previous.replay){const found=await member(c,p.workspaceId,id,previous.replay.alias);return found?{revision:sh.revision,item:project(found)}:hidden();}
  if(sh.revision!==revision)throw conflict();
  const count=Number((await s.query<{n:string}>('SELECT count(*) AS n FROM dados.open_share_notebooks WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id])).rows[0]!.n);
  if(count>=100)throw new Refusal(429,'quota_exceeded');
  if(await member(c,p.workspaceId,id,request.alias))throw conflict();
  const snapshotId=randomUUID(),captured=await port.capture(c,claim(c,{kind:'capture',workspaceId:p.workspaceId,shareId:id,snapshotId,request}));
  if(captured instanceof Denied)return captured;
  // The port persisted; any subsequent refusal must abort the entire transaction.
  const authority=await openSharingNotebookAuthority(s,{workspaceId:p.workspaceId,notebookId:request.notebookId,version:request.version,digest:captured.sourceDigest,publisherId:p.subjectId,publisherKind:p.subjectKind,purpose:p.purpose});
  if(!authority.allowed)throw new Refusal(404,'not_found');
  await s.query(`INSERT INTO dados.open_share_notebooks(tenant_id,workspace_id,share_id,alias,snapshot_id,notebook_id,source_version,source_digest,content_digest,publisher_id,publisher_kind,publisher_purpose)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[s.tenantId,p.workspaceId,id,request.alias,snapshotId,request.notebookId,request.version,captured.sourceDigest,captured.contentDigest,p.subjectId,p.subjectKind,p.purpose]);
  await s.query('UPDATE dados.open_shares SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id]);
  await finishIdempotent(s,p.subjectId,op,key,hash,{alias:request.alias});await sharingAudit(c,'share','notebooks.add',id,true);
  return {revision:sh.revision+1,item:project((await member(c,p.workspaceId,id,request.alias))!)};
 },
 async remove(c:OpenSharingContext,id:string,alias:string,revision:number,key:string):Promise<{revision:number}|Denied>{
  assertIdempotencyKey(key);await sharingLock(c);const s=c.session,p=c.identity.principal,sh=await share(c,id);
  if(!sh||!await sharingCanManage(c,sh)||!await member(c,p.workspaceId,id,alias))return hidden();
  const op='open-sharing.notebook.remove:'+p.workspaceId,hash=digest({id,alias,revision}),previous=await beginIdempotent<{alias:string}>(s,p.subjectId,op,key,hash);
  if(previous.replay)return {revision:sh.revision};if(sh.revision!==revision)throw conflict();
  await s.query('UPDATE dados.open_share_notebooks SET active=false,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND alias=$4',[s.tenantId,p.workspaceId,id,alias]);
  await s.query('UPDATE dados.open_shares SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id]);
  await finishIdempotent(s,p.subjectId,op,key,hash,{alias});await sharingAudit(c,'share','notebooks.remove',id,true);return {revision:sh.revision+1};
 },
 async preview(c:OpenSharingContext,publisher:string,id:string,alias:string):Promise<OpenSharingNotebookPreview|Denied>{
  await sharingTenantLock(c.session,[publisher,c.identity.principal.workspaceId]);const r=await member(c,publisher,id,alias);
  const before=r?await visible(c,r):null;if(!r||!before)return hidden();
  const value=await port.preview(c,claim(c,{kind:'read',binding:binding(r)}));
  if(before!==await visible(c,r))throw new Refusal(404,'not_found');
  await sharingAudit(c,'share','notebooks.preview',id,!(value instanceof Denied));return value;
 },
 async clone(c:OpenSharingContext,publisher:string,id:string,alias:string,request:{name:string;parentId:string},key:string):Promise<NotebookDocument|Denied>{
  assertIdempotencyKey(key);
  // Same order of native creation: destination tree before Policy. The reverse order locks two competing creations.
  await lockWorkspace(c.session,c.identity.principal.workspaceId);
  await sharingTenantLock(c.session,[publisher,c.identity.principal.workspaceId]);const r=await member(c,publisher,id,alias);
  const before=r?await visible(c,r):null;if(!r||!before)return hidden();
  const op='open-sharing.notebook.clone:'+c.identity.principal.workspaceId,hash=digest({publisher,id,alias,snapshot:r.snapshot_id,request,kind:c.identity.principal.subjectKind,purpose:c.identity.principal.purpose});
  const previous=await beginIdempotent<{id:string}>(c.session,c.identity.principal.subjectId,op,key,hash);
  // The native create key is also linked to Share, alias and snapshot, without copying the publisher's runtime.
  const nativeKey='sharing-clone-'+digest({key,op,hash}).slice(7);
  const value=await port.clone(c,claim(c,{kind:'read',binding:binding(r)}),request,nativeKey);
  if(before!==await visible(c,r))throw new Refusal(404,'not_found');
  if(!(value instanceof Denied)&&!previous.replay)await finishIdempotent(c.session,c.identity.principal.subjectId,op,key,hash,{id:value.ref.id});
  await sharingAudit(c,'share','notebooks.clone',id,!(value instanceof Denied));return value;
 },
};}
