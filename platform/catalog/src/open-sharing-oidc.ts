// Open recipients with OIDC federation. Identity provisions the service principal. Catalog stores the issuer,
// Datacube-defined audience, subject claim and value, required claims and JWKS URL. The API verifies the JWT.
// Keep tokens, secrets and keys out of Catalog.
import {randomUUID} from 'node:crypto';
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingOidcPolicy,OpenSharingOidcPolicyRequest,OpenSharingOidcRecipientRequest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {provisionServicePrincipal} from '@datacube/identity';
import type {OpenSharingContext} from './open-sharing.ts';
import {createOpenSharingRegistry,sharingAudit,sharingCanManage,sharingLock} from './open-sharing.ts';
import {isMetastoreAdmin} from './governed-tags.ts';
import {beginIdempotent,finishIdempotent,assertIdempotencyKey} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';

interface PolicyRow {recipient_id:string;workspace_id:string;issuer:string;jwks_uri:string|null;audience:string;subject_claim:string;subject:string;required_claims:Record<string,string>;revision:number;
 recipient_revision:number;owner_subject_id:string;owner_kind:'human'|'service';authentication_type:string;revoked_at:Date|null;subject_id:string}
export interface OpenRecipientOidcBinding {recipientId:string;publisherWorkspaceId:string;serviceId:string;revision:number;policy:{issuer:string;jwksUri:string;audience:string;subjectClaim:string;subject:string;requiredClaims:Record<string,string>;egressHost:string}}
export interface OpenRecipientOidcOptions {
 /** Only tests: accepts emissor/JWKS at http (IdP simulated loopback). In production only https. */
 allowInsecureIssuer?:boolean;
}
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const conflict=()=>new Refusal(409,'revision_conflict');
const registry=createOpenSharingRegistry();
export const recipientAudience=(tenantId:string,recipientId:string)=>'datacube:open-sharing:'+tenantId+':'+recipientId;
/** Emittor and JWKS: absolute URL without credential, query or fragment; https on port 443 (http with port only in test mode); JWKS on the same host as the emitter, which is the only output domain.
 * The emitter is saved EXATAMENTE as registered (OIDC requires exact equality of `iss`, including the final bar); only the descoberta/JWKS URL is mounted without double bar. */
export function oidcEndpoints(issuer:string,jwksUri:string|null|undefined,options:OpenRecipientOidcOptions):{issuer:string;jwksUri:string;egressHost:string}{
 const parse=(raw:string,field:string)=>{
  let url:URL;try{url=new URL(raw);}catch{throw invalid(field);}
  if(url.username||url.password||url.search||url.hash||/[%\\]|\.\./.test(raw)||raw.length>1024)throw invalid(field);
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&options.allowInsecureIssuer===true))throw invalid(field);
  if(!/^[a-z0-9][a-z0-9.-]{0,252}$/.test(url.hostname.replace(/^\[|\]$/g,'')))throw invalid(field);
  // The exit barrier only releases 443 at https: another door would never marry and the recipient would never authenticate.
  if(url.port&&url.protocol==='https:')throw new Refusal(400,'invalid_schema',[{field,reason:'unsupported'}],{message:'O emissor e o JWKS precisam usar https na porta 443: a barreira de saída da instalação só libera essa porta.'});
  return url;
 };
 const iss=parse(issuer,'issuer');
 const jwks=jwksUri?parse(jwksUri,'jwksUri'):new URL(issuer.replace(/\/+$/,'')+'/.well-known/jwks.json');
 if(jwks.host!==iss.host||jwks.protocol!==iss.protocol)throw invalid('jwksUri');
 return {issuer,jwksUri:jwks.href,egressHost:iss.port?iss.hostname+':'+iss.port:iss.hostname};
}
async function settings(c:OpenSharingContext){
 const row=(await c.session.query<{external_sharing_enabled:boolean}>('SELECT external_sharing_enabled FROM dados.metastores WHERE tenant_id=$1 FOR UPDATE',[c.session.tenantId])).rows[0];
 if(!row||!row.external_sharing_enabled)throw new Refusal(409,'invalid_transition');
}
const query=`SELECT o.*,r.revision AS recipient_revision,r.owner_subject_id,r.owner_kind,r.authentication_type,r.revoked_at,r.subject_id
 FROM dados.open_share_recipient_oidc o JOIN dados.open_share_recipients r ON r.tenant_id=o.tenant_id AND r.workspace_id=o.workspace_id AND r.recipient_id=o.recipient_id`;
const project=(r:PolicyRow):OpenSharingOidcPolicy=>({recipientId:r.recipient_id,issuer:r.issuer,jwksUri:r.jwks_uri,audience:r.audience,subjectClaim:r.subject_claim,subject:r.subject,requiredClaims:r.required_claims,revision:r.recipient_revision});
// Same CHECK limit as the database (4096 bytes): refuses here with 400 instead of letting INSERT fail.
const claims=(raw:Record<string,string>|undefined)=>{const value=raw??{};const text=JSON.stringify(value);if(Object.keys(value).length>20||text.includes('\\u0000')||Buffer.byteLength(text,'utf8')>4096)throw invalid('requiredClaims');return value;};
export function createOpenRecipientOidc(options:OpenRecipientOidcOptions={}){return {
 async create(c:OpenSharingContext,raw:unknown,key:string){
  if(!isValid('OpenSharingOidcRecipientRequest',raw)||JSON.stringify(raw).includes('\\u0000'))throw invalid();assertIdempotencyKey(key);
  const body=raw as OpenSharingOidcRecipientRequest,p=c.identity.principal,s=c.session,endpoints=oidcEndpoints(body.issuer,body.jwksUri,options),required=claims(body.requiredClaims);
  await sharingLock(c);
  if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId||!await isMetastoreAdmin(s,c.identity)){await sharingAudit(c,'recipient','oidc.create','new',false);return new Denied(403,'forbidden');}
  await settings(c);
  const op='open-sharing.recipient.oidc.create:'+p.workspaceId,hash=digest(body),prior=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,hash);
  if(prior.replay)return registry.get(c,'recipient',prior.replay.id);
  if(Number((await s.query<{n:string}>('SELECT count(*) AS n FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2',[s.tenantId,p.workspaceId])).rows[0]!.n)>=10000)throw new Refusal(429,'quota_exceeded');
  if((await s.query('SELECT 1 FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3',[s.tenantId,p.workspaceId,body.name])).rows.length)throw conflict();
  const service=await provisionServicePrincipal(s,{actor:p,requestId:c.requestId},'OpenSharing '+body.name),id=randomUUID();
  await s.query(`INSERT INTO dados.open_share_recipients(tenant_id,workspace_id,recipient_id,name,description,owner_subject_id,owner_kind,consumer_workspace_id,subject_id,subject_kind,authentication_type)
   VALUES($1,$2,$3,$4,$5,$6,$7,$2,$8,'service','oidc')`,[s.tenantId,p.workspaceId,id,body.name,body.description,p.subjectId,p.subjectKind,service.id]);
  await s.query(`INSERT INTO dados.open_share_recipient_oidc(tenant_id,workspace_id,recipient_id,issuer,jwks_uri,audience,subject_claim,subject,required_claims) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
   [s.tenantId,p.workspaceId,id,endpoints.issuer,body.jwksUri?endpoints.jwksUri:null,recipientAudience(s.tenantId,id),body.subjectClaim??'sub',body.subject,JSON.stringify(required)]);
  await finishIdempotent(s,p.subjectId,op,key,hash,{id});await sharingAudit(c,'recipient','oidc.create',id,true);
  return registry.get(c,'recipient',id);
 },
 async policy(c:OpenSharingContext,id:string):Promise<OpenSharingOidcPolicy|Denied>{
  const r=(await c.session.query<PolicyRow>(query+' WHERE o.tenant_id=$1 AND o.workspace_id=$2 AND o.recipient_id=$3',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows[0];
  if(!r||r.authentication_type!=='oidc'||!await sharingCanManage(c,r)){await sharingAudit(c,'recipient','oidc.read',id,false);return hidden();}
  await sharingAudit(c,'recipient','oidc.read',id,true);return project(r);
 },
 async savePolicy(c:OpenSharingContext,id:string,raw:unknown,revision:number,key:string):Promise<OpenSharingOidcPolicy|Denied>{
  if(!isValid('OpenSharingOidcPolicyRequest',raw)||JSON.stringify(raw).includes('\\u0000')||!Number.isSafeInteger(revision)||revision<1)throw invalid();assertIdempotencyKey(key);
  const body=raw as OpenSharingOidcPolicyRequest,p=c.identity.principal,s=c.session,endpoints=oidcEndpoints(body.issuer,body.jwksUri,options),required=claims(body.requiredClaims);
  await sharingLock(c);
  const r=(await s.query<PolicyRow>(query+' WHERE o.tenant_id=$1 AND o.workspace_id=$2 AND o.recipient_id=$3 FOR UPDATE OF o,r',[s.tenantId,p.workspaceId,id])).rows[0];
  if(!r||r.authentication_type!=='oidc'||!await sharingCanManage(c,r)){await sharingAudit(c,'recipient','oidc.update',id,false);return hidden();}
  const op='open-sharing.recipient.oidc.update:'+p.workspaceId,hash=digest({id,revision,body}),prior=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,hash);
  if(prior.replay)return this.policy(c,id);
  if(r.recipient_revision!==revision)throw conflict();
  if(r.revoked_at)throw new Refusal(409,'invalid_transition');
  await s.query('UPDATE dados.open_share_recipient_oidc SET issuer=$4,jwks_uri=$5,subject_claim=$6,subject=$7,required_claims=$8::jsonb,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3',
   [s.tenantId,p.workspaceId,id,endpoints.issuer,body.jwksUri?endpoints.jwksUri:null,body.subjectClaim??'sub',body.subject,JSON.stringify(required)]);
  await s.query('UPDATE dados.open_share_recipients SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3',[s.tenantId,p.workspaceId,id]);
  await finishIdempotent(s,p.subjectId,op,key,hash,{id});await sharingAudit(c,'recipient','oidc.update',id,true);
  return this.policy(c,id);
 },
};}
/** OIDC recipient live link for API authenticate JWT: current policy, native service, unrepeated and opt-in connected. No secret return (no). */
export async function openRecipientOidcBinding(s:TenantSession,recipientId:string,options:OpenRecipientOidcOptions={}):Promise<OpenRecipientOidcBinding|null>{
 const r=(await s.query<PolicyRow&{external_sharing_enabled:boolean}>(query+` JOIN dados.metastores m ON m.tenant_id=o.tenant_id
  WHERE o.tenant_id=$1 AND o.recipient_id=$2 AND r.authentication_type='oidc' AND r.revoked_at IS NULL AND r.subject_kind='service' AND r.consumer_workspace_id=r.workspace_id AND m.external_sharing_enabled`,[s.tenantId,recipientId])).rows[0];
 if(!r||r.audience!==recipientAudience(s.tenantId,recipientId))return null;
 const endpoints=oidcEndpoints(r.issuer,r.jwks_uri,options);
 return {recipientId:r.recipient_id,publisherWorkspaceId:r.workspace_id,serviceId:r.subject_id,revision:r.recipient_revision,policy:{issuer:r.issuer,jwksUri:endpoints.jwksUri,audience:r.audience,subjectClaim:r.subject_claim,subject:r.subject,requiredClaims:r.required_claims,egressHost:endpoints.egressHost}};
}
