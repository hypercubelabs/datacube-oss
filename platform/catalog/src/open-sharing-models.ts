// Authorized association of model versions registered to Share (CAT-07). Catalog guard only the link (alias → model), the versions chosen by immutable
// reference to the artifact (id, version, digest) and the provenance; the portable artifact continues in the publisher's record and is delivered
// by the ML owner port, with share, assignment, membership and normal reading of the re-recorded publisher. Nothing performs here.
import {createHmac} from 'node:crypto';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingShare} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {findMemberships} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {signCursor,verifyCursor} from '@datacube/search';
import {openSharingResourceAuthority} from '@datacube/policy';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';
import {sharingAudit,sharingCanManage,sharingLock,sharingTenantLock} from './open-sharing.ts';
import type {OpenSharingContext,OpenSharingQuery} from './open-sharing.ts';

export interface OpenSharingModelVersionMember {number:number;digest:string;createdAt:string}
export interface OpenSharingModelMember {alias:string;modelId:string;catalog:string;schema:string;name:string;versions:OpenSharingModelVersionMember[];createdAt:string;active:boolean}
export interface OpenSharingModelReceived extends OpenSharingModelMember {publisherWorkspaceId:string;shareId:string;shareName:string;share:OpenSharingShare}
export interface OpenSharingModelRequest {modelId:string;alias:string;versions?:number[]}
export interface OpenSharingModelVersionBinding {number:number;artifactId:string;artifactVersion:string;digest:string}
/** What the port returns in the capture: PUBLICADOR workspace template, current owner and readable versions with portable artifact. */
export interface OpenSharingModelCapture {modelId:string;catalog:string;schema:string;name:string;owner:{subjectId:string;kind:'human'|'service'|'group'};versions:OpenSharingModelVersionBinding[]}
export interface OpenSharingModelBinding {workspaceId:string;shareId:string;alias:string;modelId:string;version:OpenSharingModelVersionBinding}
export interface OpenSharingModelArtifact {bytes:Buffer;digest:string}
type Grant={kind:'capture';workspaceId:string;shareId:string;request:OpenSharingModelRequest}|{kind:'read';binding:OpenSharingModelBinding};
declare const modelClaim:unique symbol;
export type OpenSharingModelClaim={readonly [modelClaim]:true};
const claims=new WeakMap<OpenSharingModelClaim,{session:TenantSession;identity:ResolvedIdentity;grant:Grant}>();
const claim=(c:OpenSharingContext,grant:Grant)=>{const proof=Object.freeze({}) as OpenSharingModelClaim;claims.set(proof,{session:c.session,identity:c.identity,grant});return proof;};
/** Only the ML owner consumes the capacity, in the same transaction and with the real identity that originated it. */
export function consumeOpenSharingModelClaim(s:TenantSession,i:ResolvedIdentity,proof:OpenSharingModelClaim):Grant{
 const entry=claims.get(proof);
 if(!entry||entry.session!==s||entry.identity!==i||i.principal.tenantId!==s.tenantId)throw new Refusal(403,'forbidden');
 claims.delete(proof);return entry.grant;
}
export interface OpenSharingModelPort {
 /** Native reading of the model and versions with the actual identity of the publisher; only versions recorded with portable artifact. */
 capture(c:OpenSharingContext,proof:OpenSharingModelClaim):Promise<OpenSharingModelCapture|Denied>;
 /** Model live status in the publisher's workspace: null when removed; otherwise stamp and current owner. */
 state(s:TenantSession,workspaceId:string,modelId:string):Promise<{stamp:string;owner:{subjectId:string;kind:'human'|'service'|'group'}}|null>;
 /** Bytes of the portable artifact of the trapped version (published and digested manifestus equal to those captured), without performing anything. */
 artifact(c:OpenSharingContext,proof:OpenSharingModelClaim):Promise<OpenSharingModelArtifact|Denied>;
}
interface Share {owner_subject_id:string;owner_kind:'human'|'service';revision:number;state:string}
interface VersionRow {workspace_id:string;share_id:string;alias:string;version_no:number;model_id:string;catalog_name:string;schema_name:string;model_name:string;artifact_id:string;artifact_version:string;artifact_digest:string;
 publisher_id:string;publisher_kind:'human'|'service';publisher_purpose:string;active:boolean;revision:number;created_at:Date}
/** One member is the alias with all its versions (lines), in the increasing order of the number. */
interface Member {rows:VersionRow[]}
const conflict=()=>new Refusal(409,'revision_conflict');
const validAlias=(v:string)=>/^[a-z0-9][a-z0-9_-]{0,62}$/.test(v);
const first=(m:Member)=>m.rows[0]!;
const versionOf=(r:VersionRow):OpenSharingModelVersionBinding=>({number:r.version_no,artifactId:r.artifact_id,artifactVersion:r.artifact_version,digest:r.artifact_digest});
const binding=(r:VersionRow):OpenSharingModelBinding=>({workspaceId:r.workspace_id,shareId:r.share_id,alias:r.alias,modelId:r.model_id,version:versionOf(r)});
const project=(m:Member):OpenSharingModelMember=>{const r=first(m);return {alias:r.alias,modelId:r.model_id,catalog:r.catalog_name,schema:r.schema_name,name:r.model_name,versions:m.rows.map(v=>({number:v.version_no,digest:v.artifact_digest,createdAt:v.created_at.toISOString()})),createdAt:m.rows.reduce((a,v)=>v.created_at<a?v.created_at:a,r.created_at).toISOString(),active:m.rows.some(v=>v.active)};};
const memberStamp=(m:Member)=>digest(m.rows.map(r=>({binding:binding(r),publisher:[r.publisher_id,r.publisher_kind,r.publisher_purpose],active:r.active,revision:r.revision})));
const group=(rows:VersionRow[]):Member[]=>{const by=new Map<string,VersionRow[]>();for(const r of rows){const key=r.workspace_id+'\n'+r.share_id+'\n'+r.alias;by.set(key,[...(by.get(key)??[]),r]);}return [...by.values()].map(rows=>({rows}));};
async function share(c:OpenSharingContext,id:string){return (await c.session.query<Share>('SELECT * FROM dados.open_shares WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows[0];}
async function member(c:OpenSharingContext,ws:string,id:string,alias:string):Promise<Member|null>{
 const rows=(await c.session.query<VersionRow>('SELECT * FROM dados.open_share_models WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND alias=$4 ORDER BY version_no',[c.session.tenantId,ws,id,alias])).rows;
 return rows.length?{rows}:null;
}
export interface OpenSharingProtocolModel {name:string;share:string;versions:OpenSharingModelVersionMember[]}
export function createOpenSharingModels(port:OpenSharingModelPort){
 async function authority(s:TenantSession,m:Member){
  const r=first(m),live=await port.state(s,r.workspace_id,r.model_id);if(!live)return null;
  const rules=await openSharingResourceAuthority(s,{workspaceId:r.workspace_id,kind:'registered-model',id:r.model_id,publisherId:r.publisher_id,publisherKind:r.publisher_kind,purpose:r.publisher_purpose,owner:live.owner});
  return rules.allowed?digest({model:live.stamp,rules:rules.stamp}):null;
 }
 async function current(c:OpenSharingContext,m:Member){const r=first(m);const now=await member(c,r.workspace_id,r.share_id,r.alias);return now&&memberStamp(now)===memberStamp(m)&&now.rows.some(v=>v.active)?now:null;}
 async function visible(c:OpenSharingContext,m:Member):Promise<string|null>{
  const s=c.session,p=c.identity.principal,r=first(m);
  if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||c.recipientBinding||!await current(c,m))return null;
  const live=(await s.query<{revision:number;recipient_id:string;recipient_revision:number;assignment_revision:number}>(`SELECT sh.revision,r.recipient_id,r.revision AS recipient_revision,a.revision AS assignment_revision
   FROM dados.open_shares sh JOIN dados.open_share_assignments a ON a.tenant_id=sh.tenant_id AND a.workspace_id=sh.workspace_id AND a.share_id=sh.share_id AND a.active
   JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
   WHERE sh.tenant_id=$1 AND sh.workspace_id=$2 AND sh.share_id=$3 AND sh.state='active'
   AND sh.owner_subject_id=$4 AND sh.owner_kind=$5 AND r.authentication_type='local' AND r.revoked_at IS NULL
   AND r.consumer_workspace_id=$6 AND r.subject_id=$7 AND r.subject_kind=$8 ORDER BY r.recipient_id`,
  [s.tenantId,r.workspace_id,r.share_id,r.publisher_id,r.publisher_kind,p.workspaceId,p.subjectId,p.subjectKind])).rows;
  if(!live.length)return null;
  for(const ws of new Set([r.workspace_id,p.workspaceId]))if(!(await findMemberships(s,p.subjectId,ws)).some(x=>x.state==='active'&&x.subjectKind===p.subjectKind))return null;
  const stamp=await authority(s,m);
  return stamp?digest({live,authority:stamp,member:memberStamp(m)}):null;
 }
 async function visibleOpen(c:OpenSharingContext,m:Member):Promise<string|null>{
  const s=c.session,p=c.identity.principal,b=c.recipientBinding,r=first(m);
  if(!b||p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||b.publisherWorkspaceId!==r.workspace_id||!await current(c,m))return null;
  const live=(await s.query<{revision:number;recipient_revision:number;assignment_revision:number}>(`SELECT sh.revision,r.revision AS recipient_revision,a.revision AS assignment_revision
   FROM dados.open_shares sh JOIN dados.open_share_assignments a ON a.tenant_id=sh.tenant_id AND a.workspace_id=sh.workspace_id AND a.share_id=sh.share_id AND a.active AND a.recipient_id=$6
   JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
   JOIN dados.metastores m ON m.tenant_id=sh.tenant_id AND m.external_sharing_enabled
   WHERE sh.tenant_id=$1 AND sh.workspace_id=$2 AND sh.share_id=$3 AND sh.state='active' AND sh.owner_subject_id=$4 AND sh.owner_kind=$5
   AND r.authentication_type IN ('open','oidc') AND r.revoked_at IS NULL AND r.consumer_workspace_id=$7 AND r.subject_id=$8 AND r.subject_kind=$9`,
  [s.tenantId,r.workspace_id,r.share_id,r.publisher_id,r.publisher_kind,b.recipientId,p.workspaceId,p.subjectId,p.subjectKind])).rows;
  if(!live.length)return null;
  const stamp=await authority(s,m);
  return stamp?digest({live,authority:stamp,member:memberStamp(m),binding:b}):null;
 }
 async function protocolMember(c:OpenSharingContext,publisher:string,shareName:string,alias:string):Promise<Member|null>{
  if(!c.recipientBinding||c.recipientBinding.publisherWorkspaceId!==publisher)return null;
  const rows=(await c.session.query<VersionRow>(`SELECT m.* FROM dados.open_share_models m JOIN dados.open_shares sh ON sh.tenant_id=m.tenant_id AND sh.workspace_id=m.workspace_id AND sh.share_id=m.share_id
   WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND lower(sh.name)=lower($3) AND m.alias=$4 ORDER BY m.version_no`,[c.session.tenantId,publisher,shareName,alias])).rows;
  return rows.length?{rows}:null;
 }
 /** Artifact of the version stuck, with the state reconfirmed after the bytes. */
 async function artifactChecked(c:OpenSharingContext,m:Member,number:number,before:string,check:(c:OpenSharingContext,m:Member)=>Promise<string|null>){
  const row=m.rows.find(v=>v.version_no===number&&v.active);if(!row)return hidden();
  const value=await port.artifact(c,claim(c,{kind:'read',binding:binding(row)}));
  if(before!==await check(c,m))throw new Refusal(404,'not_found');
  return value;
 }
 return {
  async protocolList(c:OpenSharingContext,publisher:string,shareName:string):Promise<OpenSharingProtocolModel[]>{
   if(!c.recipientBinding||c.recipientBinding.publisherWorkspaceId!==publisher)return [];
   const rows=(await c.session.query<VersionRow&{share_name:string}>(`SELECT m.*,sh.name AS share_name FROM dados.open_share_models m JOIN dados.open_shares sh ON sh.tenant_id=m.tenant_id AND sh.workspace_id=m.workspace_id AND sh.share_id=m.share_id
    WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND lower(sh.name)=lower($3) AND m.active ORDER BY m.alias,m.version_no LIMIT 10001`,[c.session.tenantId,publisher,shareName])).rows;
   if(rows.length>10000)throw new Refusal(429,'quota_exceeded');
   const items:OpenSharingProtocolModel[]=[];
   for(const m of group(rows)){if(c.deadline!==undefined&&Date.now()>=c.deadline)throw new Refusal(429,'quota_exceeded');if(await visibleOpen(c,m))items.push({name:first(m).alias,share:(first(m) as VersionRow&{share_name:string}).share_name,versions:project(m).versions});}
   await sharingAudit(c,'share','models.protocol.list',shareName,true);return items;
  },
  async protocolState(c:OpenSharingContext,publisher:string,shareName:string,alias:string):Promise<{shareId:string;stamp:string}|null>{
   const m=await protocolMember(c,publisher,shareName,alias);const stamp=m?await visibleOpen(c,m):null;
   return m&&stamp?{shareId:first(m).share_id,stamp}:null;
  },
  async protocolArtifact(c:OpenSharingContext,publisher:string,shareName:string,alias:string,number:number,expectedStamp?:string):Promise<(OpenSharingModelArtifact&{stamp:string})|Denied>{
   const m=await protocolMember(c,publisher,shareName,alias);
   const before=m?await visibleOpen(c,m):null;if(!m||!before||expectedStamp!==undefined&&expectedStamp!==before){await sharingAudit(c,'share','models.protocol.artifact',alias,false);return hidden();}
   const value=await artifactChecked(c,m,number,before,visibleOpen);
   await sharingAudit(c,'share','models.protocol.artifact',first(m).share_id,!(value instanceof Denied));
   return value instanceof Denied?value:{...value,stamp:before};
  },
  async received(c:OpenSharingContext,q:OpenSharingQuery):Promise<{items:OpenSharingModelReceived[];nextCursor:string|null}|Denied>{
   const p=c.identity.principal,s=c.session,limit=q.limit??25,search=q.q??'',deadline=c.deadline??Date.now()+20000;
   if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||c.recipientBinding)return hidden();
   if(!Number.isSafeInteger(limit)||limit<1||limit>100||search.length>256||/[\u0000-\u001f\u007f]/.test(search))throw new Refusal(400,'invalid_schema');
   type Extra={share_name:string;share_description:string;share_owner_id:string;share_owner_kind:'human'|'service';share_revision:number;share_created_at:Date;share_updated_at:Date};
   const rows=(await s.query<VersionRow&Extra>(`SELECT DISTINCT m.*,sh.name AS share_name,
    sh.description AS share_description,sh.owner_subject_id AS share_owner_id,sh.owner_kind AS share_owner_kind,sh.revision AS share_revision,sh.created_at AS share_created_at,sh.updated_at AS share_updated_at FROM dados.open_share_models m
    JOIN dados.open_shares sh ON sh.tenant_id=m.tenant_id AND sh.workspace_id=m.workspace_id AND sh.share_id=m.share_id AND sh.state='active'
    JOIN dados.open_share_assignments a ON a.tenant_id=m.tenant_id AND a.workspace_id=m.workspace_id AND a.share_id=m.share_id AND a.active
    JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
    WHERE m.tenant_id=$1 AND r.consumer_workspace_id=$2 AND r.subject_id=$3 AND r.subject_kind=$4 AND r.authentication_type='local'
    AND r.revoked_at IS NULL AND m.active AND (strpos(lower(sh.name),lower($5))>0 OR strpos(lower(m.alias),lower($5))>0)
    ORDER BY m.workspace_id,m.share_id,m.alias,m.version_no LIMIT 5001`,[s.tenantId,p.workspaceId,p.subjectId,p.subjectKind,search])).rows;
   if(rows.length>5000)throw new Refusal(429,'quota_exceeded');
   const items:OpenSharingModelReceived[]=[],visibility:unknown[]=[];
   for(const m of group(rows)){
    if(Date.now()>=deadline)throw new Refusal(429,'quota_exceeded');
    const state=await visible(c,m);if(!state)continue;visibility.push(state);
    const row=first(m) as VersionRow&Extra;
    items.push({...project(m),publisherWorkspaceId:row.workspace_id,shareId:row.share_id,shareName:row.share_name,share:{id:row.share_id,publisherWorkspaceId:row.workspace_id,name:row.share_name,description:row.share_description,ownerSubjectId:row.share_owner_id,ownerKind:row.share_owner_kind,revision:row.share_revision,createdAt:row.share_created_at.toISOString(),updatedAt:row.share_updated_at.toISOString()}});
   }
   const scope={tenant:s.tenantId,workspace:p.workspaceId,subject:p.subjectId,kind:p.subjectKind,purpose:p.purpose,query:digest({limit,search}),visibility:digest(visibility)};
   const key=createHmac('sha256',c.policy.versionKey).update('datacube/open-sharing/models-received/v1').digest();
   const offset=q.cursor?verifyCursor(key,'workspace-cursor',q.cursor,scope,Date.now(),{staleKeys:['visibility']}):0;
   await sharingAudit(c,'share','models.received','collection',true);
   return {items:items.slice(offset,offset+limit),nextCursor:items.length>offset+limit?signCursor(key,'workspace-cursor',scope,offset+limit,Date.now()+600000):null};
  },
  async list(c:OpenSharingContext,id:string):Promise<{revision:number;items:OpenSharingModelMember[]}|Denied>{
   const sh=await share(c,id);if(!sh||!await sharingCanManage(c,sh))return hidden();
   const rows=(await c.session.query<VersionRow>('SELECT * FROM dados.open_share_models WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 ORDER BY alias,version_no',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows;
   await sharingAudit(c,'share','models.list',id,true);return {revision:sh.revision,items:group(rows).map(project)};
  },
  /** Selected versions (or all current ones with portable artifact). Already used aliases only accepts the same model and new versions. */
  async add(c:OpenSharingContext,id:string,request:OpenSharingModelRequest,revision:number,key:string):Promise<{revision:number;item:OpenSharingModelMember}|Denied>{
   const wanted=request.versions??null;
   if(!validAlias(request.alias)||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(request.modelId)||wanted!==null&&(!wanted.length||wanted.length>100||wanted.some(v=>!Number.isSafeInteger(v)||v<1)||new Set(wanted).size!==wanted.length))throw new Refusal(400,'invalid_schema');
   assertIdempotencyKey(key);await sharingLock(c);
   const s=c.session,p=c.identity.principal,sh=await share(c,id);
   if(!sh||!await sharingCanManage(c,sh)||sh.owner_subject_id!==p.subjectId||sh.owner_kind!==p.subjectKind)return hidden();
   if(sh.state==='trashed')throw new Refusal(409,'invalid_transition');
   const op='open-sharing.model.add:'+p.workspaceId,hash=digest({id,request,revision});
   const previous=await beginIdempotent<{alias:string}>(s,p.subjectId,op,key,hash);
   if(previous.replay){const found=await member(c,p.workspaceId,id,previous.replay.alias);return found?{revision:sh.revision,item:project(found)}:hidden();}
   if(sh.revision!==revision)throw conflict();
   const existing=await member(c,p.workspaceId,id,request.alias);
   if(existing&&(first(existing).model_id!==request.modelId||!existing.rows.some(v=>v.active)))throw conflict();
   const aliases=Number((await s.query<{n:string}>('SELECT count(DISTINCT alias) AS n FROM dados.open_share_models WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id])).rows[0]!.n);
   if(!existing&&aliases>=100)throw new Refusal(429,'quota_exceeded');
   if(!existing&&(await s.query('SELECT 1 FROM dados.open_share_models WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND model_id=$4 AND active',[s.tenantId,p.workspaceId,id,request.modelId])).rows.length)throw conflict();
   const captured=await port.capture(c,claim(c,{kind:'capture',workspaceId:p.workspaceId,shareId:id,request}));
   if(captured instanceof Denied)return captured;
   const authority=await openSharingResourceAuthority(s,{workspaceId:p.workspaceId,kind:'registered-model',id:captured.modelId,publisherId:p.subjectId,publisherKind:p.subjectKind,purpose:p.purpose,owner:captured.owner});
   if(!authority.allowed)throw new Refusal(404,'not_found');
   const have=new Set(existing?.rows.map(v=>v.version_no)??[]),fresh=captured.versions.filter(v=>!have.has(v.number));
   if(!fresh.length)throw existing?conflict():new Refusal(422,'capability_unsupported',[{field:'versions',reason:'unsupported'}],{message:'No registered version of this model has a portable artifact to share.'});
   if(have.size+fresh.length>100)throw new Refusal(429,'quota_exceeded');
   for(const v of fresh)await s.query(`INSERT INTO dados.open_share_models(tenant_id,workspace_id,share_id,alias,version_no,model_id,catalog_name,schema_name,model_name,artifact_id,artifact_version,artifact_digest,publisher_id,publisher_kind,publisher_purpose)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,[s.tenantId,p.workspaceId,id,request.alias,v.number,captured.modelId,captured.catalog,captured.schema,captured.name,v.artifactId,v.artifactVersion,v.digest,p.subjectId,p.subjectKind,p.purpose]);
   await s.query('UPDATE dados.open_shares SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id]);
   await finishIdempotent(s,p.subjectId,op,key,hash,{alias:request.alias});await sharingAudit(c,'share','models.add',id,true);
   return {revision:sh.revision+1,item:project((await member(c,p.workspaceId,id,request.alias))!)};
  },
  async remove(c:OpenSharingContext,id:string,alias:string,revision:number,key:string):Promise<{revision:number}|Denied>{
   assertIdempotencyKey(key);await sharingLock(c);const s=c.session,p=c.identity.principal,sh=await share(c,id);
   if(!sh||!await sharingCanManage(c,sh)||!await member(c,p.workspaceId,id,alias))return hidden();
   const op='open-sharing.model.remove:'+p.workspaceId,hash=digest({id,alias,revision}),previous=await beginIdempotent<{alias:string}>(s,p.subjectId,op,key,hash);
   if(previous.replay)return {revision:sh.revision};if(sh.revision!==revision)throw conflict();
   await s.query('UPDATE dados.open_share_models SET active=false,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND alias=$4',[s.tenantId,p.workspaceId,id,alias]);
   await s.query('UPDATE dados.open_shares SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[s.tenantId,p.workspaceId,id]);
   await finishIdempotent(s,p.subjectId,op,key,hash,{alias});await sharingAudit(c,'share','models.remove',id,true);return {revision:sh.revision+1};
  },
  /** Local addressee: the model shared with the versions stuck. */
  async get(c:OpenSharingContext,publisher:string,id:string,alias:string):Promise<OpenSharingModelMember|Denied>{
   await sharingTenantLock(c.session,[publisher,c.identity.principal.workspaceId]);const m=await member(c,publisher,id,alias);
   if(!m||!await visible(c,m))return hidden();
   await sharingAudit(c,'share','models.get',id,true);return project(m);
  },
  /** Local addressee: portable artifact of a locked version, with status reconfirmed after bytes. */
  async artifact(c:OpenSharingContext,publisher:string,id:string,alias:string,number:number):Promise<OpenSharingModelArtifact|Denied>{
   await sharingTenantLock(c.session,[publisher,c.identity.principal.workspaceId]);const m=await member(c,publisher,id,alias);
   const before=m?await visible(c,m):null;if(!m||!before)return hidden();
   const value=await artifactChecked(c,m,number,before,visible);
   await sharingAudit(c,'share','models.artifact',id,!(value instanceof Denied));return value;
  },
 };
}
