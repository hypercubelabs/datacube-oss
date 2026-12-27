// CAT-07 registration. Metadata are not concessions: this module does not publish policies,
// does not create catalog links and does not return credentials or storage paths.
import {createHmac,randomUUID} from 'node:crypto';
import {record} from '@datacube/audit';
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingShare,OpenSharingRecipient,OpenSharingShareRequest,OpenSharingRecipientRequest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {findMemberships,identityWorkspaceLock} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {currentPolicyVersion} from '@datacube/policy';
import type {DecideOptions} from '@datacube/policy';
import {signCursor,verifyCursor} from '@datacube/search';
import {isMetastoreAdmin} from './governed-tags.ts';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';

type Kind='share'|'recipient';
type Request=OpenSharingShareRequest|OpenSharingRecipientRequest;
type Item=OpenSharingShare|OpenSharingRecipient;
interface Row {
 workspace_id:string;item_id:string;name:string;description:string;owner_subject_id:string;owner_kind:'human'|'service';
 revision:number;created_at:Date;updated_at:Date;consumer_workspace_id?:string;subject_id?:string;subject_kind?:'human'|'service';
 authentication_type?:'local'|'open';revoked_at?:Date|null;
}
export interface OpenSharingContext {session:TenantSession;identity:ResolvedIdentity;policy:DecideOptions;requestId:string;deadline?:number;recipientBinding?:{recipientId:string;publisherWorkspaceId:string}}
export interface OpenSharingQuery {q?:string;limit?:number;cursor?:string}
const tables={share:{table:'open_shares',id:'share_id',schema:'OpenSharingShareRequest'},recipient:{table:'open_share_recipients',id:'recipient_id',schema:'OpenSharingRecipientRequest'}} as const;
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const conflict=()=>new Refusal(409,'revision_conflict');
const project=(r:Row,kind:Kind):Item=>({id:r.item_id,publisherWorkspaceId:r.workspace_id,name:r.name,description:r.description,
 ownerSubjectId:r.owner_subject_id,ownerKind:r.owner_kind,revision:r.revision,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString(),
 ...(kind==='recipient'?{workspaceId:r.consumer_workspace_id!,subjectId:r.subject_id!,subjectKind:r.subject_kind!,authenticationType:r.authentication_type??'local',revokedAt:r.revoked_at?.toISOString()??null}:{})});
export async function sharingAudit(c:OpenSharingContext,kind:Kind,operation:string,id:string,allowed:boolean){
 await record(c.session,{principal:c.identity.principal,operation:'open-sharing.'+kind+'.'+operation,resource:{kind:'open-sharing-'+kind,id},
 decision:allowed?'allowed':'denied',policyVersion:await currentPolicyVersion(c.session,c.identity.principal.workspaceId,c.policy.versionKey),requestId:c.requestId,payload:{}});
}
function admitted(c:OpenSharingContext){
 const p=c.identity.principal;
 return p.tenantId===c.session.tenantId&&!c.identity.delegate&&!p.delegatedSubjectId;
}
async function row(c:OpenSharingContext,kind:Kind,id:string):Promise<Row|null>{
 const d=tables[kind];return (await c.session.query<Row>(`SELECT *,${d.id} AS item_id FROM dados.${d.table} WHERE tenant_id=$1 AND workspace_id=$2 AND ${d.id}=$3`,
 [c.session.tenantId,c.identity.principal.workspaceId,id])).rows[0]??null;
}
export async function sharingCanManage(c:OpenSharingContext,r:Pick<Row,'owner_subject_id'|'owner_kind'>){
 return admitted(c)&&(r.owner_subject_id===c.identity.principal.subjectId&&r.owner_kind===c.identity.principal.subjectKind||await isMetastoreAdmin(c.session,c.identity));
}
export async function sharingLock(c:OpenSharingContext,extra:string[]=[]){
 await sharingTenantLock(c.session,[c.identity.principal.workspaceId,...extra]);
}
export async function sharingTenantLock(s:TenantSession,workspaces:string[]){
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['account-roles\n'+s.tenantId]);
 for(const ws of [...new Set([process.env.DATACUBE_DEFAULT_WORKSPACE??'default',...workspaces])].sort())await identityWorkspaceLock(s,ws);
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['policies\n'+s.tenantId+'\nmetastore']);
}
async function recipient(c:OpenSharingContext,v:OpenSharingRecipientRequest){
 for(const ws of new Set([c.identity.principal.workspaceId,v.workspaceId])){
  const live=(await findMemberships(c.session,v.subjectId,ws)).some(m=>m.state==='active'&&m.subjectKind===v.subjectKind);
  if(!live)return hidden();
 }
 return null;
}
export function createOpenSharingRegistry(){
 return {
  async get(c:OpenSharingContext,kind:Kind,id:string):Promise<Item|Denied>{
   const r=await row(c,kind,id);if(!r||!await sharingCanManage(c,r)){await sharingAudit(c,kind,'read',id,false);return hidden();}
   await sharingAudit(c,kind,'read',id,true);return project(r,kind);
  },
  async list(c:OpenSharingContext,kind:Kind,q:OpenSharingQuery):Promise<{items:Item[];nextCursor:string|null}|Denied>{
   if(!admitted(c))return hidden();
   const d=tables[kind],limit=q.limit??25,search=q.q??'';
   if(!Number.isSafeInteger(limit)||limit<1||limit>100||search.length>256||search.includes('\u0000'))throw invalid('query');
   const admin=await isMetastoreAdmin(c.session,c.identity),p=c.identity.principal;
   const params=[c.session.tenantId,p.workspaceId,admin,p.subjectId,p.subjectKind,search];
   const where="tenant_id=$1 AND workspace_id=$2 AND ($3 OR owner_subject_id=$4 AND owner_kind=$5) AND strpos(lower(name),lower($6))>0";
   const epoch=(await c.session.query<{epoch:string}>(`SELECT count(*)::text||':'||coalesce(sum(revision),0)::text AS epoch FROM dados.${d.table} WHERE ${where}`,params)).rows[0]!.epoch;
   const scope={tenant:c.session.tenantId,workspace:p.workspaceId,subject:p.subjectId,kind:p.subjectKind,query:digest({kind,search,limit}),epoch,
    policy:await currentPolicyVersion(c.session,p.workspaceId,c.policy.versionKey),admin:String(admin)};
   const key=createHmac('sha256',c.policy.versionKey).update('datacube/open-sharing/cursors/v1').digest();
   const offset=q.cursor?verifyCursor(key,'workspace-cursor',q.cursor,scope,Date.now(),{staleKeys:['epoch','policy','admin']}):0;
   const rows=(await c.session.query<Row>(`SELECT *,${d.id} AS item_id FROM dados.${d.table} WHERE ${where} ORDER BY name,${d.id} OFFSET $7 LIMIT $8`,[...params,offset,limit+1])).rows;
   await sharingAudit(c,kind,'list','collection',true);
   return {items:rows.slice(0,limit).map(r=>project(r,kind)),nextCursor:rows.length>limit?signCursor(key,'workspace-cursor',scope,offset+limit,Date.now()+600000):null};
  },
  async save(c:OpenSharingContext,kind:Kind,id:string|null,body:unknown,revision:number|null,key:string):Promise<Item|Denied>{
   const d=tables[kind];
   if(!isValid(d.schema,body)||JSON.stringify(body).includes('\\u0000'))throw invalid();
   const v=body as Request;assertIdempotencyKey(key);
   if(id&&(!Number.isSafeInteger(revision)||revision!<1))throw invalid('if-match');
   await sharingLock(c,kind==='recipient'?[(v as OpenSharingRecipientRequest).workspaceId]:[]);
   if(!admitted(c))return hidden();
   const before=id?await row(c,kind,id):null;
   if(id?(!before||!await sharingCanManage(c,before)):!await isMetastoreAdmin(c.session,c.identity)){
    await sharingAudit(c,kind,id?'update':'create',id??'new',false);return id?hidden():new Denied(403,'forbidden');
   }
   if(kind==='recipient'){
    const denied=await recipient(c,v as OpenSharingRecipientRequest);if(denied)return denied;
    // The identity of the recipient is immutable; editing it after granting access would change authority.
    const target=v as OpenSharingRecipientRequest;
    if(before&&(before.consumer_workspace_id!==target.workspaceId||before.subject_id!==target.subjectId||before.subject_kind!==target.subjectKind))throw conflict();
   }
   const p=c.identity.principal,op='open-sharing.'+kind+(id?'.update:':'.create:')+p.workspaceId,hash=digest({id,body,revision});
   const prior=await beginIdempotent<{id:string}>(c.session,p.subjectId,op,key,hash);
   if(prior.replay){const found=await row(c,kind,prior.replay.id);return found&&await sharingCanManage(c,found)?project(found,kind):hidden();}
   if(before&&before.revision!==revision)throw conflict();
   if((await c.session.query(`SELECT 1 FROM dados.${d.table} WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3 AND ${d.id}<>$4`,[c.session.tenantId,p.workspaceId,v.name,id??''])).rows.length)throw conflict();
   if(!id&&Number((await c.session.query<{n:string}>(`SELECT count(*) AS n FROM dados.${d.table} WHERE tenant_id=$1 AND workspace_id=$2`,[c.session.tenantId,p.workspaceId])).rows[0]!.n)>=10000)throw new Refusal(429,'quota_exceeded');
   const actual=id??randomUUID();
   if(id)await c.session.query(`UPDATE dados.${d.table} SET name=$4,description=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND ${d.id}=$3`,[c.session.tenantId,p.workspaceId,id,v.name,v.description]);
   else {
    const target=v as OpenSharingRecipientRequest;
    await c.session.query(`INSERT INTO dados.${d.table}(tenant_id,workspace_id,${d.id},name,description,owner_subject_id,owner_kind${kind==='recipient'?',consumer_workspace_id,subject_id,subject_kind':''}) VALUES($1,$2,$3,$4,$5,$6,$7${kind==='recipient'?',$8,$9,$10':''})`,
     [c.session.tenantId,p.workspaceId,actual,v.name,v.description,p.subjectId,p.subjectKind,...(kind==='recipient'?[target.workspaceId,target.subjectId,target.subjectKind]:[])]);
   }
   await finishIdempotent(c.session,p.subjectId,op,key,hash,{id:actual});await sharingAudit(c,kind,id?'update':'create',actual,true);
   return project((await row(c,kind,actual))!,kind);
  },
 };
}
