// Open Activation: proof authorizes a single emission, never provides manufactured identidade/sesson.
import {createHmac,timingSafeEqual} from 'node:crypto';
import {Refusal} from '@datacube/contracts-ts';
import type {OpenSharingActivation} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {Principal} from '@datacube/contracts-ts';
import {idPattern} from '@datacube/db';
import {sharingCanManage,sharingAudit,sharingTenantLock} from './open-sharing.ts';
import type {OpenSharingContext} from './open-sharing.ts';

interface Ticket {v:1;purpose:'open-recipient-profile';tenantId:string;workspaceId:string;recipientId:string;activationId:string;serviceId:string;expiresAt:number}
interface ActivationRow {tenant_id:string;workspace_id:string;recipient_id:string;activation_id:string;service_id:string;state:'unused'|'consumed'|'revoked';expires_at:Date;token_expires_at:Date;created_at:Date;revision:number;metastore_revision:number;token_lifetime_seconds:number;credential_id:string|null;mail_delivery_id:string|null;email:string|null;
 name:string;subject_id:string;subject_kind:'human'|'service';consumer_workspace_id:string;authentication_type:'local'|'open';recipient_revoked_at:Date|null;owner_subject_id:string;owner_kind:'human'|'service';external_sharing_enabled:boolean}
declare const credentialClaimBrand:unique symbol;
export type OpenRecipientCredentialClaim={readonly [credentialClaimBrand]:true};
export interface OpenRecipientCredentialGrant {readonly tenantId:string;readonly workspaceId:string;readonly recipientId:string;readonly serviceId:string;readonly activationId:string;readonly name:string;readonly expiresAt:string;readonly activationExpiresAt:number;readonly requestId:string;readonly purpose:'open-recipient-profile'}
const claims=new WeakMap<OpenRecipientCredentialClaim,{session:TenantSession;grant:OpenRecipientCredentialGrant;used:boolean}>();
/** Application port: only accepts live object created after FOR UPDATE in the same session. No public builder or JSON. */
export function consumeOpenRecipientCredentialClaim(s:TenantSession,claim:OpenRecipientCredentialClaim):OpenRecipientCredentialGrant{
 const entry=claims.get(claim);if(!entry||entry.used||entry.session!==s||entry.grant.tenantId!==s.tenantId||Date.now()>=entry.grant.activationExpiresAt)throw new Refusal(403,'forbidden');
 entry.used=true;return entry.grant;
}
declare const revocationClaimBrand:unique symbol;
export type OpenRecipientRevocationClaim={readonly [revocationClaimBrand]:true};
interface RevocationGrant {tenantId:string;workspaceId:string;serviceId:string;recipientId:string;actor:Principal;requestId:string;credentials:ReadonlyArray<{credentialId:string;activationId:string}>}
const revocations=new WeakMap<OpenRecipientRevocationClaim,{session:TenantSession;grant:RevocationGrant}>();
export function consumeOpenRecipientRevocationClaim(s:TenantSession,claim:OpenRecipientRevocationClaim):RevocationGrant{
 const e=revocations.get(claim);if(!e||e.session!==s||e.grant.tenantId!==s.tenantId)throw new Refusal(403,'forbidden');revocations.delete(claim);return e.grant;
}
/** Call only after you authorize dono/admin and lock the recipient. It is not a public route. */
export async function revokeOpenRecipientCredentials(c:OpenSharingContext,recipientId:string,serviceId:string,port:OpenRecipientCredentialsPort){
 const s=c.session,ws=c.identity.principal.workspaceId;
 await sharingTenantLock(s,[ws]);
 const recipient=(await s.query<{owner_subject_id:string;owner_kind:'human'|'service'}>("SELECT owner_subject_id,owner_kind FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3 AND subject_id=$4 AND subject_kind='service' AND authentication_type='open' FOR UPDATE",[s.tenantId,ws,recipientId,serviceId])).rows[0];
 if(!recipient||!await sharingCanManage(c,recipient))throw new Refusal(404,'not_found');
 const rows=(await s.query<{credential_id:string|null;activation_id:string}>("SELECT credential_id,activation_id FROM dados.open_share_recipient_activations WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3 AND state<>'revoked' ORDER BY activation_id FOR UPDATE",[s.tenantId,ws,recipientId])).rows;
 const claim=Object.freeze({}) as OpenRecipientRevocationClaim;
 revocations.set(claim,{session:s,grant:{tenantId:s.tenantId,workspaceId:ws,serviceId,recipientId,actor:c.identity.principal,requestId:c.requestId,credentials:rows.filter(r=>r.credential_id!==null).map(r=>({credentialId:r.credential_id!,activationId:r.activation_id}))}});
 await port.revoke(s,claim);if(revocations.has(claim))throw new Refusal(503,'dependency_unavailable');
 await s.query("UPDATE dados.open_share_recipient_activations SET state='revoked',revoked_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3 AND state<>'revoked'",[s.tenantId,ws,recipientId]);
}
export interface OpenRecipientCredentialsPort {issue(s:TenantSession,claim:OpenRecipientCredentialClaim):Promise<{credentialId:string;secret:string}>;revoke(s:TenantSession,claim:OpenRecipientRevocationClaim):Promise<void>}
const denied=()=>new Refusal(404,'not_found');
/** The PAT Open is attached to the recipient himself, not to another recipient created later for the same service. */
export async function openRecipientCredentialBinding(s:TenantSession,i:ResolvedIdentity,input:{credentialId:string;activationId:string}){
 const p=i.principal;if(p.tenantId!==s.tenantId||p.subjectKind!=='service'||i.delegate||p.delegatedSubjectId)throw denied();
 const r=(await s.query<{recipient_id:string;workspace_id:string}>(`SELECT r.recipient_id,r.workspace_id FROM dados.open_share_recipient_activations a
  JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
  JOIN dados.metastores m ON m.tenant_id=r.tenant_id AND m.external_sharing_enabled
  WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.activation_id=$3 AND a.credential_id=$4::uuid AND a.state='consumed'
  AND a.service_id=$5 AND r.subject_id=a.service_id AND r.subject_kind='service' AND r.authentication_type='open'
  AND r.consumer_workspace_id=$2 AND r.revoked_at IS NULL`,[s.tenantId,p.workspaceId,input.activationId,input.credentialId,p.subjectId])).rows[0];
 if(!r)throw denied();return {recipientId:r.recipient_id,publisherWorkspaceId:r.workspace_id};
}
const signingKey=(key:Uint8Array)=>createHmac('sha256',key).update('datacube/open-sharing/recipient-activation/v1').digest();
function signed(key:Uint8Array,value:Ticket){const body=Buffer.from(JSON.stringify(value)).toString('base64url');return 'dcsra1.'+body+'.'+createHmac('sha256',signingKey(key)).update(body).digest('base64url');}
export function verifyRecipientActivationTicket(key:Uint8Array,raw:string):Readonly<Ticket>{
 const m=/^dcsra1\.([A-Za-z0-9_-]{1,3500})\.([A-Za-z0-9_-]{43})$/.exec(raw);if(!m)throw new Refusal(401,'unauthenticated');
 const expected=createHmac('sha256',signingKey(key)).update(m[1]!).digest(),actual=Buffer.from(m[2]!,'base64url');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw new Refusal(401,'unauthenticated');
 let v:Ticket;try{v=JSON.parse(Buffer.from(m[1]!,'base64url').toString());}catch{throw new Refusal(401,'unauthenticated');}
 if(!v||Object.keys(v).length!==8||v.v!==1||v.purpose!=='open-recipient-profile'||!Number.isSafeInteger(v.expiresAt)||v.expiresAt<=Date.now()||![v.tenantId,v.workspaceId,v.recipientId,v.activationId,v.serviceId].every(id=>typeof id==='string'&&idPattern.test(id)))throw new Refusal(401,'unauthenticated');
 return Object.freeze(v);
}
const query=`SELECT a.*,r.name,r.email,r.subject_id,r.subject_kind,r.consumer_workspace_id,r.authentication_type,r.revoked_at AS recipient_revoked_at,r.owner_subject_id,r.owner_kind,m.external_sharing_enabled
 FROM dados.open_share_recipient_activations a JOIN dados.open_share_recipients r ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id
 JOIN dados.metastores m ON m.tenant_id=a.tenant_id`;
function current(r:ActivationRow){return r.state==='unused'&&r.authentication_type==='open'&&r.subject_kind==='service'&&r.service_id===r.subject_id&&r.consumer_workspace_id===r.workspace_id&&!r.recipient_revoked_at&&r.external_sharing_enabled&&r.expires_at.getTime()>Date.now()&&r.token_expires_at.getTime()>Date.now();}
function matches(r:ActivationRow,t:Ticket){return r.tenant_id===t.tenantId&&r.workspace_id===t.workspaceId&&r.recipient_id===t.recipientId&&r.activation_id===t.activationId&&r.service_id===t.serviceId&&r.expires_at.getTime()===t.expiresAt;}
export function createOpenRecipientActivationService(options:{key:Uint8Array;origin:string;credentials:OpenRecipientCredentialsPort}){
 if(options.key.length<32)throw new RangeError('insufficient activation key');
 const origin=new URL(options.origin);if(origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/'||(origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(origin.hostname))))throw new RangeError('invalid activation origin');
 const link=(r:ActivationRow)=>origin.origin+'/v1/open-sharing/activations/'+encodeURIComponent(r.activation_id)+'?ticket='+encodeURIComponent(signed(options.key,{v:1,purpose:'open-recipient-profile',tenantId:r.tenant_id,workspaceId:r.workspace_id,recipientId:r.recipient_id,activationId:r.activation_id,serviceId:r.service_id,expiresAt:r.expires_at.getTime()}));
 return {
  async describe(c:OpenSharingContext,recipientId:string):Promise<OpenSharingActivation&{activationId:string}>{
   const r=(await c.session.query<ActivationRow>(query+' WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.recipient_id=$3 ORDER BY a.created_at DESC,a.activation_id DESC LIMIT 1',[c.session.tenantId,c.identity.principal.workspaceId,recipientId])).rows[0];
   if(!r||!await sharingCanManage(c,r)){await sharingAudit(c,'recipient','activation.read',recipientId,false);throw denied();}
   await sharingAudit(c,'recipient','activation.read',recipientId,true);return {recipientId,activationLink:current(r)?link(r):null,expiresAt:r.expires_at.toISOString(),tokenExpiresAt:r.token_expires_at.toISOString(),state:r.state,revision:r.revision,delivery:r.mail_delivery_id?'email':'link',email:r.email,activationId:r.activation_id};
  },
  async preview(s:TenantSession,raw:string){
   const t=verifyRecipientActivationTicket(options.key,raw);if(t.tenantId!==s.tenantId)throw denied();
   const r=(await s.query<ActivationRow>(query+' WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.activation_id=$3',[s.tenantId,t.workspaceId,t.activationId])).rows[0];
   if(!r||!matches(r,t)||!current(r))throw denied();return {name:r.name,expiresAt:r.expires_at.toISOString()};
  },
  async consume(s:TenantSession,raw:string,requestId:string){
   const t=verifyRecipientActivationTicket(options.key,raw);if(t.tenantId!==s.tenantId)throw denied();
   await sharingTenantLock(s,[t.workspaceId]);
   // Lock and the Apps port share the external transaction. Do not confirm or capture emission error here.
   const r=(await s.query<ActivationRow>(query+' WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.activation_id=$3 FOR UPDATE OF a,r,m',[s.tenantId,t.workspaceId,t.activationId])).rows[0];
   if(!r||!matches(r,t)||!current(r))throw denied();
   const claim=Object.freeze({}) as OpenRecipientCredentialClaim;
   claims.set(claim,{session:s,used:false,grant:Object.freeze({tenantId:s.tenantId,workspaceId:r.workspace_id,recipientId:r.recipient_id,serviceId:r.service_id,activationId:r.activation_id,name:r.name,expiresAt:r.token_expires_at.toISOString(),activationExpiresAt:r.expires_at.getTime(),requestId,purpose:'open-recipient-profile'})});
   const issued=await options.credentials.issue(s,claim);
   if(!claims.get(claim)?.used)throw new Refusal(503,'dependency_unavailable');
   if(Date.now()>=r.expires_at.getTime()||Date.now()>=r.token_expires_at.getTime())throw denied();
   const changed=await s.query("UPDATE dados.open_share_recipient_activations SET state='consumed',credential_id=$4,consumed_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND activation_id=$3 AND state='unused'",[s.tenantId,r.workspace_id,r.activation_id,issued.credentialId]);
   if(changed.rowCount!==1)throw denied();
   return {filename:r.name+'.share',profile:{shareCredentialsVersion:1,endpoint:origin.origin+'/v1/open-sharing/protocol/'+encodeURIComponent(r.workspace_id),bearerToken:issued.secret,expirationTime:r.token_expires_at.toISOString()}};
  },
 };
}
