// Authorized Share Volume Association (CAT-07). Catalog guard only link and provenance; the files continue in the volume of the
// publisher and are read live by the door of the owner of Volumes, with share, assignment, membership and normal reading of the publisher
// re-recorded in each order and after the bytes. Never expands native volume reading or saves anything in the recipient's workspace.
import {createHmac} from 'node:crypto';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingShare,VolumeEntryPage} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {findMemberships} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {signCursor,verifyCursor} from '@datacube/search';
import {openSharingResourceAuthority} from '@datacube/policy';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';
import {sharingAudit,sharingCanManage,sharingLock,sharingTenantLock} from './open-sharing.ts';
import type {OpenSharingContext,OpenSharingQuery} from './open-sharing.ts';

export type OpenSharingVolumeType='MANAGED'|'EXTERNAL';
export interface OpenSharingVolumeMember {alias:string;volumeId:string;catalog:string;schema:string;name:string;volumeType:OpenSharingVolumeType;createdAt:string;active:boolean}
export interface OpenSharingVolumeReceived extends OpenSharingVolumeMember {publisherWorkspaceId:string;shareId:string;shareName:string;share:OpenSharingShare}
export interface OpenSharingVolumeRequest {volumeId:string;alias:string}
/** What the port returns in the capture: three-part name and volume owner in the PUBLICADOR workspace (never remotely catalogued). */
export interface OpenSharingVolumeCapture {volumeId:string;catalog:string;schema:string;name:string;volumeType:OpenSharingVolumeType;owner:{subjectId:string;kind:'human'|'service'|'group'}}
export interface OpenSharingVolumeBinding {workspaceId:string;shareId:string;alias:string;volumeId:string;catalog:string;schema:string;name:string;volumeType:OpenSharingVolumeType}
export interface OpenSharingVolumeFile {bytes:Buffer;contentType:string;sha256:string;sizeBytes:number}
export interface OpenSharingVolumeEntriesQuery {path:string;limit?:number;cursor?:string}
type Grant={kind:'capture';workspaceId:string;shareId:string;request:OpenSharingVolumeRequest}|{kind:'read';binding:OpenSharingVolumeBinding};
declare const volumeClaim:unique symbol;
export type OpenSharingVolumeClaim={readonly [volumeClaim]:true};
const claims=new WeakMap<OpenSharingVolumeClaim,{session:TenantSession;identity:ResolvedIdentity;grant:Grant}>();
const claim=(c:OpenSharingContext,grant:Grant)=>{const proof=Object.freeze({}) as OpenSharingVolumeClaim;claims.set(proof,{session:c.session,identity:c.identity,grant});return proof;};
/** Only the owner Volumes consumes the capacity, in the same transaction and with the real identity that originated it. */
export function consumeOpenSharingVolumeClaim(s:TenantSession,i:ResolvedIdentity,proof:OpenSharingVolumeClaim):Grant{
 const entry=claims.get(proof);
 if(!entry||entry.session!==s||entry.identity!==i||i.principal.tenantId!==s.tenantId)throw new Refusal(403,'forbidden');
 claims.delete(proof);return entry.grant;
}
export interface OpenSharingVolumePort {
 /** Native reading of the volume with the actual identity of the publisher (politics, bond and namespace as in the Volumes service). */
 capture(c:OpenSharingContext,proof:OpenSharingVolumeClaim):Promise<OpenSharingVolumeCapture|Denied>;
 /** Live status of the volume in the publisher's workspace: null when removed or (external) without location/credencial; otherwise stamp and current owner. */
 state(s:TenantSession,binding:OpenSharingVolumeBinding):Promise<{stamp:string;owner:{subjectId:string;kind:'human'|'service'|'group'}}|null>;
 entries(c:OpenSharingContext,proof:OpenSharingVolumeClaim,query:OpenSharingVolumeEntriesQuery):Promise<VolumeEntryPage|Denied>;
 read(c:OpenSharingContext,proof:OpenSharingVolumeClaim,path:string,deadline?:number):Promise<OpenSharingVolumeFile|Denied>;
}
interface Share {owner_subject_id:string;owner_kind:'human'|'service';revision:number;state:string}
interface MemberRow {workspace_id:string;share_id:string;alias:string;volume_id:string;catalog_name:string;schema_name:string;volume_name:string;volume_type:OpenSharingVolumeType;
 publisher_id:string;publisher_kind:'human'|'service';publisher_purpose:string;active:boolean;revision:number;created_at:Date}
const conflict=()=>new Refusal(409,'revision_conflict');
const validAlias=(v:string)=>/^[a-z0-9][a-z0-9_-]{0,62}$/.test(v);
const binding=(r:MemberRow):OpenSharingVolumeBinding=>({workspaceId:r.workspace_id,shareId:r.share_id,alias:r.alias,volumeId:r.volume_id,catalog:r.catalog_name,schema:r.schema_name,name:r.volume_name,volumeType:r.volume_type});
const project=(r:MemberRow):OpenSharingVolumeMember=>({alias:r.alias,volumeId:r.volume_id,catalog:r.catalog_name,schema:r.schema_name,name:r.volume_name,volumeType:r.volume_type,createdAt:r.created_at.toISOString(),active:r.active});
const memberStamp=(r:MemberRow)=>digest({binding:binding(r),publisher:[r.publisher_id,r.publisher_kind,r.publisher_purpose],active:r.active,revision:r.revision});
async function share(c:OpenSharingContext,id:string){return (await c.session.query<Share>('SELECT * FROM dados.open_shares WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows[0];}
async function member(c:OpenSharingContext,ws:string,id:string,alias:string){return (await c.session.query<MemberRow>('SELECT * FROM dados.open_share_volumes WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND alias=$4',[c.session.tenantId,ws,id,alias])).rows[0];}
export interface OpenSharingProtocolVolume {name:string;share:string;volumeType:OpenSharingVolumeType}
export function createOpenSharingVolumes(port:OpenSharingVolumePort){
 /** Living publisher authority on volume: existence by the owner (door) and reading by normal rules (policy). */
 async function authority(s:TenantSession,r:MemberRow){
  const live=await port.state(s,binding(r));if(!live)return null;
  const rules=await openSharingResourceAuthority(s,{workspaceId:r.workspace_id,kind:'volume',id:r.volume_id,publisherId:r.publisher_id,publisherKind:r.publisher_kind,purpose:r.publisher_purpose,owner:live.owner});
  return rules.allowed?digest({volume:live.stamp,rules:rules.stamp}):null;
 }
 /** Local addressee: active share of the owner publisher, live assignment to the consumer subject and active membership on both ends. */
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
  const stamp=await authority(s,r);
  return stamp?digest({live,authority:stamp,member:memberStamp(r)}):null;
 }
 /** Recipient Open/OIDC by protocol: credential attached to the recipient (binding), share assigned to it and opt-in connected. */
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
  const stamp=await authority(s,r);
  return stamp?digest({live,authority:stamp,member:memberStamp(r),binding:b}):null;
 }
 async function protocolRow(c:OpenSharingContext,publisher:string,shareName:string,alias:string){
  if(!c.recipientBinding||c.recipientBinding.publisherWorkspaceId!==publisher)return null;
  return (await c.session.query<MemberRow>(`SELECT v.* FROM dados.open_share_volumes v JOIN dados.open_shares sh ON sh.tenant_id=v.tenant_id AND sh.workspace_id=v.workspace_id AND sh.share_id=v.share_id
   WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND lower(sh.name)=lower($3) AND v.alias=$4`,[c.session.tenantId,publisher,shareName,alias])).rows[0]??null;
 }
 /** Reading with the state reconfirmed after the bytes: undone link, revocation or loss of reading in the middle does not deliver anything. */
 async function readChecked(c:OpenSharingContext,r:MemberRow,before:string,path:string,check:(c:OpenSharingContext,r:MemberRow)=>Promise<string|null>){
  const value=await port.read(c,claim(c,{kind:'read',binding:binding(r)}),path,c.deadline);
  if(before!==await check(c,r))throw new Refusal(404,'not_found');
  return value;
 }
 return {
  /** Protocol (Datacube extension): shares visible to the authenticated Open/OIDC recipient. */
  async protocolList(c:OpenSharingContext,publisher:string,shareName:string):Promise<OpenSharingProtocolVolume[]>{
   if(!c.recipientBinding||c.recipientBinding.publisherWorkspaceId!==publisher)return [];
   const rows=(await c.session.query<MemberRow&{share_name:string}>(`SELECT v.*,sh.name AS share_name FROM dados.open_share_volumes v JOIN dados.open_shares sh ON sh.tenant_id=v.tenant_id AND sh.workspace_id=v.workspace_id AND sh.share_id=v.share_id
    WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND lower(sh.name)=lower($3) AND v.active ORDER BY v.alias LIMIT 101`,[c.session.tenantId,publisher,shareName])).rows;
   if(rows.length>100)throw new Refusal(429,'quota_exceeded');
   const items:OpenSharingProtocolVolume[]=[];
   for(const r of rows){if(c.deadline!==undefined&&Date.now()>=c.deadline)throw new Refusal(429,'quota_exceeded');if(await visibleOpen(c,r))items.push({name:r.alias,share:r.share_name,volumeType:r.volume_type});}
   await sharingAudit(c,'share','volumes.protocol.list',shareName,true);return items;
  },
  /** Protocol: the member and the stamp live (for file capacity), or null when invisible. */
  async protocolState(c:OpenSharingContext,publisher:string,shareName:string,alias:string):Promise<{shareId:string;stamp:string}|null>{
   const r=await protocolRow(c,publisher,shareName,alias);const stamp=r?await visibleOpen(c,r):null;
   return r&&stamp?{shareId:r.share_id,stamp}:null;
  },
  async protocolEntries(c:OpenSharingContext,publisher:string,shareName:string,alias:string,query:OpenSharingVolumeEntriesQuery):Promise<VolumeEntryPage|Denied>{
   const r=await protocolRow(c,publisher,shareName,alias);
   const before=r?await visibleOpen(c,r):null;if(!r||!before){await sharingAudit(c,'share','volumes.protocol.entries',alias,false);return hidden();}
   const value=await port.entries(c,claim(c,{kind:'read',binding:binding(r)}),query);
   if(before!==await visibleOpen(c,r))throw new Refusal(404,'not_found');
   await sharingAudit(c,'share','volumes.protocol.entries',r.share_id,!(value instanceof Denied));return value;
  },
  /** Protocol: bytes of the file (whoever calls signs the capacity or delivery by the capacity already conferred). */
  async protocolRead(c:OpenSharingContext,publisher:string,shareName:string,alias:string,path:string,expectedStamp?:string):Promise<(OpenSharingVolumeFile&{stamp:string})|Denied>{
   const r=await protocolRow(c,publisher,shareName,alias);
   const before=r?await visibleOpen(c,r):null;if(!r||!before||expectedStamp!==undefined&&expectedStamp!==before){await sharingAudit(c,'share','volumes.protocol.read',alias,false);return hidden();}
   const value=await readChecked(c,r,before,path,visibleOpen);
   await sharingAudit(c,'share','volumes.protocol.read',r.share_id,!(value instanceof Denied));
   return value instanceof Denied?value:{...value,stamp:before};
  },
  async received(c:OpenSharingContext,q:OpenSharingQuery):Promise<{items:OpenSharingVolumeReceived[];nextCursor:string|null}|Denied>{
   const p=c.identity.principal,s=c.session,limit=q.limit??25,search=q.q??'',deadline=c.deadline??Date.now()+20000;
   if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||c.recipientBinding)return hidden();
   if(!Number.isSafeInteger(limit)||limit<1||limit>100||search.length>256||/[\u0000-\u001f\u007f]/.test(search))throw new Refusal(400,'invalid_schema');
   const rows=(await s.query<MemberRow&{share_name:string;share_description:string;share_owner_id:string;share_owner_kind:'human'|'service';share_revision:number;share_created_at:Date;share_updated_at:Date}>(`SELECT DISTINCT v.*,sh.name AS share_name,
    sh.description AS share_description,sh.owner_subject_id AS share_owner_id,sh.owner_kind AS share_owner_kind,sh.revision AS share_revision,sh.created_at AS share_created_at,sh.updated_at AS share_updated_at FROM dados.open_share_volumes v
    JOIN dados.open_shares sh ON sh.tenant_id=v.tenant_id AND sh.workspace_id=v.workspace_id AND sh.share_id=v.share_id AND sh.state='active'
    JOIN dados.open_share_assignments a ON a.tenant_id=v.tenant_id AND a.workspace_id=v.workspace_id AND a.share_id=v.share_id AND a.active
    JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
    WHERE v.tenant_id=$1 AND r.consumer_workspace_id=$2 AND r.subject_id=$3 AND r.subject_kind=$4 AND r.authentication_type='local'
    AND r.revoked_at IS NULL AND v.active AND (strpos(lower(sh.name),lower($5))>0 OR strpos(lower(v.alias),lower($5))>0)
    ORDER BY v.workspace_id,v.share_id,v.alias LIMIT 501`,[s.tenantId,p.workspaceId,p.subjectId,p.subjectKind,search])).rows;
   if(rows.length>500)throw new Refusal(429,'quota_exceeded');
   const items:OpenSharingVolumeReceived[]=[],visibility:unknown[]=[];
   for(const row of rows){
    if(Date.now()>=deadline)throw new Refusal(429,'quota_exceeded');
    const state=await visible(c,row);if(!state)continue;visibility.push(state);
    items.push({...project(row),publisherWorkspaceId:row.workspace_id,shareId:row.share_id,shareName:row.share_name,share:{id:row.share_id,publisherWorkspaceId:row.workspace_id,name:row.share_name,description:row.share_description,ownerSubjectId:row.share_owner_id,ownerKind:row.share_owner_kind,revision:row.share_revision,createdAt:row.share_created_at.toISOString(),updatedAt:row.share_updated_at.toISOString()}});
   }
   const scope={tenant:s.tenantId,workspace:p.workspaceId,subject:p.subjectId,kind:p.subjectKind,purpose:p.purpose,query:digest({limit,search}),visibility:digest(visibility)};
   const key=createHmac('sha256',c.policy.versionKey).update('datacube/open-sharing/volumes-received/v1').digest();
   const offset=q.cursor?verifyCursor(key,'workspace-cursor',q.cursor,scope,Date.now(),{staleKeys:['visibility']}):0;
   await sharingAudit(c,'share','volumes.received','collection',true);
   return {items:items.slice(offset,offset+limit),nextCursor:items.length>offset+limit?signCursor(key,'workspace-cursor',scope,offset+limit,Date.now()+600000):null};
  },
  async list(c:OpenSharingContext,id:string):Promise<{revision:number;items:OpenSharingVolumeMember[]}|Denied>{
   const sh=await share(c,id);if(!sh||!await sharingCanManage(c,sh))return hidden();
   const rows=(await c.session.query<MemberRow>('SELECT * FROM dados.open_share_volumes WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 ORDER BY alias',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows;
   await sharingAudit(c,'share','volumes.list',id,true);return {revision:sh.revision,items:rows.map(project)};
  },
  async add(c:OpenSharingContext,id:string,request:OpenSharingVolumeRequest,revision:number,key:string):Promise<{revision:number;item:OpenSharingVolumeMember}|Denied>{
   if(!validAlias(request.alias)||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(request.volumeId))throw new Refusal(400,'invalid_schema');
   assertIdempotencyKey(key);await sharingLock(c);
   const s=c.session,p=c.identity.principal,sh=await share(c,id);
   // Same order of notebook addition: the actual Share owner, with native volume reading in the workspace itself.
   if(!sh||!await sharingCanManage(c,sh)||sh.owner_subject_id!==p.subjectId||sh.owner_kind!==p.subjectKind)return hidden();
   if(sh.state==='trashed')throw new Refusal(409,'invalid_transition');
   const op='open-sharing.volume.add:'+p.workspaceId,hash=digest({id,request,revision});
   const previous=await beginIdempotent<{alias:string}>(s,p.subjectId,op,key,hash);
   if(previous.replay){const found=await member(c,p.workspaceId,id,previous.replay.alias);return found?{revision:sh.revision,item:project(found)}:hidden();}
   if(sh.revision!==revision)throw conflict();
   const count=Number((await s.query<{n:string}>('SELECT count(*) AS n FROM dados.open_share_volumes WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id])).rows[0]!.n);
   if(count>=100)throw new Refusal(429,'quota_exceeded');
   if(await member(c,p.workspaceId,id,request.alias))throw conflict();
   if((await s.query('SELECT 1 FROM dados.open_share_volumes WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND volume_id=$4 AND active',[s.tenantId,p.workspaceId,id,request.volumeId])).rows.length)throw conflict();
   const captured=await port.capture(c,claim(c,{kind:'capture',workspaceId:p.workspaceId,shareId:id,request}));
   if(captured instanceof Denied)return captured;
   const authority=await openSharingResourceAuthority(s,{workspaceId:p.workspaceId,kind:'volume',id:captured.volumeId,publisherId:p.subjectId,publisherKind:p.subjectKind,purpose:p.purpose,owner:captured.owner});
   if(!authority.allowed)throw new Refusal(404,'not_found');
   await s.query(`INSERT INTO dados.open_share_volumes(tenant_id,workspace_id,share_id,alias,volume_id,catalog_name,schema_name,volume_name,volume_type,publisher_id,publisher_kind,publisher_purpose)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[s.tenantId,p.workspaceId,id,request.alias,captured.volumeId,captured.catalog,captured.schema,captured.name,captured.volumeType,p.subjectId,p.subjectKind,p.purpose]);
   await s.query('UPDATE dados.open_shares SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id]);
   await finishIdempotent(s,p.subjectId,op,key,hash,{alias:request.alias});await sharingAudit(c,'share','volumes.add',id,true);
   return {revision:sh.revision+1,item:project((await member(c,p.workspaceId,id,request.alias))!)};
  },
  async remove(c:OpenSharingContext,id:string,alias:string,revision:number,key:string):Promise<{revision:number}|Denied>{
   assertIdempotencyKey(key);await sharingLock(c);const s=c.session,p=c.identity.principal,sh=await share(c,id);
   if(!sh||!await sharingCanManage(c,sh)||!await member(c,p.workspaceId,id,alias))return hidden();
   const op='open-sharing.volume.remove:'+p.workspaceId,hash=digest({id,alias,revision}),previous=await beginIdempotent<{alias:string}>(s,p.subjectId,op,key,hash);
   if(previous.replay)return {revision:sh.revision};if(sh.revision!==revision)throw conflict();
   await s.query('UPDATE dados.open_share_volumes SET active=false,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND alias=$4',[s.tenantId,p.workspaceId,id,alias]);
   await s.query('UPDATE dados.open_shares SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id]);
   await finishIdempotent(s,p.subjectId,op,key,hash,{alias});await sharingAudit(c,'share','volumes.remove',id,true);return {revision:sh.revision+1};
  },
  /** Local addressee: entries of a shared volume path. */
  async entries(c:OpenSharingContext,publisher:string,id:string,alias:string,query:OpenSharingVolumeEntriesQuery):Promise<VolumeEntryPage|Denied>{
   await sharingTenantLock(c.session,[publisher,c.identity.principal.workspaceId]);const r=await member(c,publisher,id,alias);
   const before=r?await visible(c,r):null;if(!r||!before)return hidden();
   const value=await port.entries(c,claim(c,{kind:'read',binding:binding(r)}),query);
   if(before!==await visible(c,r))throw new Refusal(404,'not_found');
   await sharingAudit(c,'share','volumes.entries',id,!(value instanceof Denied));return value;
  },
  /** Local addressee: bytes of a shared volume file, with the status reconfirmed after reading. */
  async read(c:OpenSharingContext,publisher:string,id:string,alias:string,path:string):Promise<OpenSharingVolumeFile|Denied>{
   await sharingTenantLock(c.session,[publisher,c.identity.principal.workspaceId]);const r=await member(c,publisher,id,alias);
   const before=r?await visible(c,r):null;if(!r||!before)return hidden();
   const value=await readChecked(c,r,before,path,visible);
   await sharingAudit(c,'share','volumes.read',id,!(value instanceof Denied));return value;
  },
 };
}
