// Manual external addresser. Identity creates the service; emite/revoga applications only the credentials of this stream.
import {randomUUID} from 'node:crypto';
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingOpenRecipientRequest,OpenSharingRecipientRotateRequest} from '@datacube/contracts-ts';
import {provisionServicePrincipal} from '@datacube/identity';
import type {OpenSharingContext} from './open-sharing.ts';
import {createOpenSharingRegistry,sharingAudit,sharingCanManage,sharingLock} from './open-sharing.ts';
import {isMetastoreAdmin} from './governed-tags.ts';
import {beginIdempotent,finishIdempotent,assertIdempotencyKey} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';
import {revokeOpenRecipientCredentials} from './open-sharing-activation.ts';
import type {OpenRecipientCredentialsPort} from './open-sharing-activation.ts';

interface Recipient {recipient_id:string;subject_id:string;owner_subject_id:string;owner_kind:'human'|'service';authentication_type:'local'|'open'|'oidc';revoked_at:Date|null;revision:number;email:string|null}
/** e-mail port (API/Notifications): queue the activation link to the installation SMTP and return the delivery id, or null when there is no e-mail destination. */
export type OpenRecipientMailPort=(c:OpenSharingContext,recipientId:string,activationId:string,email:string)=>Promise<string|null>;
interface Settings {external_sharing_enabled:boolean;recipient_token_lifetime_seconds:number;revision:number}
const conflict=()=>new Refusal(409,'revision_conflict');
const invalid=()=>new Refusal(400,'invalid_schema');
const registry=createOpenSharingRegistry();
async function settings(c:OpenSharingContext):Promise<Settings>{
 const row=(await c.session.query<Settings>('SELECT external_sharing_enabled,recipient_token_lifetime_seconds,revision FROM dados.metastores WHERE tenant_id=$1 FOR UPDATE',[c.session.tenantId])).rows[0];
 if(!row||!row.external_sharing_enabled)throw new Refusal(409,'invalid_transition');return row;
}
async function activation(c:OpenSharingContext,recipientId:string,serviceId:string,m:Settings,override:number|undefined,email:string|null,mail:OpenRecipientMailPort|undefined){
 const lifetime=override??m.recipient_token_lifetime_seconds,now=Date.now(),tokenExpiry=new Date(now+lifetime*1000),expiry=new Date(now+Math.min(lifetime,7*86400)*1000),id=randomUUID();
 await c.session.query(`INSERT INTO dados.open_share_recipient_activations(tenant_id,workspace_id,recipient_id,activation_id,service_id,metastore_revision,token_lifetime_seconds,token_expires_at,expires_at,created_by)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[c.session.tenantId,c.identity.principal.workspaceId,recipientId,id,serviceId,m.revision,lifetime,tokenExpiry,expiry,c.identity.principal.subjectId]);
 // With e-mail and SMTP available, the link goes through the notification queue (mounted on upload); without SMTP the screen shows the link to copy.
 const delivery=email&&mail?await mail(c,recipientId,id,email):null;
 if(delivery)await c.session.query('UPDATE dados.open_share_recipient_activations SET mail_delivery_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND activation_id=$3',[c.session.tenantId,c.identity.principal.workspaceId,id,delivery]);
 return id;
}
export function createOpenRecipientLifecycle(credentials:OpenRecipientCredentialsPort,mail?:OpenRecipientMailPort){return {
 async create(c:OpenSharingContext,raw:unknown,key:string){
  if(!isValid('OpenSharingOpenRecipientRequest',raw)||JSON.stringify(raw).includes('\\u0000'))throw invalid();assertIdempotencyKey(key);
  const body=raw as OpenSharingOpenRecipientRequest,p=c.identity.principal,s=c.session;
  await sharingLock(c);
  if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||!await isMetastoreAdmin(s,c.identity)){await sharingAudit(c,'recipient','open.create','new',false);return new Denied(403,'forbidden');}
  // The configuration lock prevents opt-out or time-change in the middle of creation.
  const m=await settings(c);
  if(!await isMetastoreAdmin(s,c.identity))return new Denied(403,'forbidden');
  const op='open-sharing.recipient.open.create:'+p.workspaceId,hash=digest(body),prior=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,hash);
  if(prior.replay)return registry.get(c,'recipient',prior.replay.id);
  const count=(await s.query<{n:string}>('SELECT count(*) AS n FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2',[s.tenantId,p.workspaceId])).rows[0]!.n;
  if(Number(count)>=10000)throw new Refusal(429,'quota_exceeded');
  if((await s.query('SELECT 1 FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3',[s.tenantId,p.workspaceId,body.name])).rows.length)throw conflict();
  const service=await provisionServicePrincipal(s,{actor:p,requestId:c.requestId},'OpenSharing '+body.name),id=randomUUID();
  await s.query(`INSERT INTO dados.open_share_recipients(tenant_id,workspace_id,recipient_id,name,description,owner_subject_id,owner_kind,consumer_workspace_id,subject_id,subject_kind,authentication_type,email)
   VALUES($1,$2,$3,$4,$5,$6,$7,$2,$8,'service','open',$9)`,[s.tenantId,p.workspaceId,id,body.name,body.description,p.subjectId,p.subjectKind,service.id,body.email??null]);
  await activation(c,id,service.id,m,body.tokenLifetimeSeconds,body.email??null,mail);
  await finishIdempotent(s,p.subjectId,op,key,hash,{id});await sharingAudit(c,'recipient','open.create',id,true);
  return registry.get(c,'recipient',id);
 },
 async change(c:OpenSharingContext,id:string,operation:'rotate'|'revoke',raw:unknown,revision:number,key:string){
  if(!isValid('OpenSharingRecipientRotateRequest',raw)||!Number.isSafeInteger(revision)||revision<1)throw invalid();assertIdempotencyKey(key);
  const body=raw as OpenSharingRecipientRotateRequest;if(operation==='revoke'&&body.tokenLifetimeSeconds!==undefined)throw invalid();
  const p=c.identity.principal,s=c.session;await sharingLock(c);
  // Configuration first, even lock order of activation/rotating; revoking is allowed with opt-in off.
  const m=(await s.query<Settings>('SELECT external_sharing_enabled,recipient_token_lifetime_seconds,revision FROM dados.metastores WHERE tenant_id=$1 FOR UPDATE',[s.tenantId])).rows[0];
  const r=(await s.query<Recipient>('SELECT * FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3 FOR UPDATE',[s.tenantId,p.workspaceId,id])).rows[0];
  if(!r||r.authentication_type==='local'||!await sharingCanManage(c,r)){await sharingAudit(c,'recipient',operation,id,false);return hidden();}
  const op='open-sharing.recipient.'+operation+':'+p.workspaceId,hash=digest({id,revision,body}),prior=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,hash);
  if(prior.replay)return registry.get(c,'recipient',id);
  if(r.revision!==revision)throw conflict();
  if(operation==='rotate'&&(!m?.external_sharing_enabled||r.revoked_at||r.authentication_type!=='open'))throw new Refusal(409,'invalid_transition');
  // OIDC has no credentials issued by Datacube: revoking the recipient is enough (living bond ceases to exist for protocol).
  if(r.authentication_type==='open')await revokeOpenRecipientCredentials(c,id,r.subject_id,credentials);
  if(operation==='rotate')await activation(c,id,r.subject_id,m!,body.tokenLifetimeSeconds,r.email,mail);
  await s.query('UPDATE dados.open_share_recipients SET revoked_at=CASE WHEN $4 THEN coalesce(revoked_at,clock_timestamp()) ELSE revoked_at END,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3',[s.tenantId,p.workspaceId,id,operation==='revoke']);
  await finishIdempotent(s,p.subjectId,op,key,hash,{id});await sharingAudit(c,'recipient',operation,id,true);
  return registry.get(c,'recipient',id);
 },
};}
