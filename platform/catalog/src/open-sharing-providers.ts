// CON-06 (consumer): external OpenSharing provider imported by profile file (Delta Sharing open), as "Shared with me › Providers".
// The profile bearer token goes straight to the vault (close door `sharing.`) and here is only the reference: no response, track, receipt
// or error loads it. Import, change profile and remove require administrator of the metastore; reading tables (slice 2) checks SELECT
// and USE CATALOG/USE SCHEMA in the catalog created about the provider and opens the token in the provider's ORIGEM workspace.
import {randomUUID} from 'node:crypto';
import {isIP} from 'node:net';
import {record} from '@datacube/audit';
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingProvider,OpenSharingProviderImportRequest,OpenSharingProviderPage,OpenSharingProviderProfileRequest,Principal,SecretRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {currentPolicyVersion} from '@datacube/policy';
import type {OpenSharingContext} from './open-sharing.ts';
import {sharingLock} from './open-sharing.ts';
import {isMetastoreAdmin} from './governed-tags.ts';
import {beginIdempotent,finishIdempotent,assertIdempotencyKey} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';

export interface SharingProviderRow {workspace_id:string;provider_id:string;name:string;description:string;endpoint:string;endpoint_host:string;token_secret:SecretRef;token_expires_at:Date|null;owner_subject_id:string;revision:number;created_at:Date;updated_at:Date}
/** The vault door used by the service (SharingProviderVault of @datacube/secrets): never the whole instance. */
export interface SharingProviderVaultPort {
 readonly isOpen:boolean;
 put(session:TenantSession,ctx:{actor:Principal;requestId:string},input:{workspaceId:string;id:string;revision:string;value:string}):Promise<SecretRef>;
 open(session:TenantSession,actor:Principal,requestId:string,ref:SecretRef,secretWorkspaceId:string,use:{providerId:string;purpose:string}):Promise<{granted:true;value:Buffer}|{granted:false;reason:string}>;
 revoke(session:TenantSession,ctx:{actor:Principal;requestId:string},workspaceId:string,ref:SecretRef):Promise<boolean>;
}
export interface SharingProviderOptions {
 /** Only tests: accepts http endpoint in literal loopback (Datacube itself publishes and consumes on the same installation). In production only public https. */
 allowInsecureLoopback?:boolean;
 now?:()=>Date;
}
/** Living provider credentials for a call: endpoint and memory token (zero after use). */
export interface SharingProviderCredential {providerId:string;workspaceId:string;endpoint:string;host:string;token:Buffer;revision:number}

const invalid=(field='body',reason:'invalid'|'expired'|'unsupported'='invalid')=>new Refusal(400,'invalid_schema',[{field,reason}]);
const conflict=()=>new Refusal(409,'revision_conflict');
const loopbackHost=(hostname:string)=>hostname==='localhost'||hostname==='127.0.0.1'||hostname==='::1';
/**
 * * Profile endpoint: absolute URL https (port 443), host by NOME (literal IP refused), no credentials, query or fragment, simple
 * path. Saved without end bar. In test mode, http in literal loopback with any port.
 */
export function sharingProviderEndpoint(raw:unknown,options:SharingProviderOptions={}):{endpoint:string;host:string}{
 if(typeof raw!=='string'||raw.length<8||raw.length>2048||/[%\\\s]|\.\./.test(raw))throw invalid('profile.endpoint');
 let url:URL;try{url=new URL(raw);}catch{throw invalid('profile.endpoint');}
 if(url.username||url.password||url.search||url.hash||!url.hostname)throw invalid('profile.endpoint');
 const hostname=url.hostname.replace(/^\[|\]$/g,'').toLowerCase();
 const insecure=options.allowInsecureLoopback===true&&url.protocol==='http:'&&loopbackHost(hostname);
 if(!insecure){
  if(url.protocol!=='https:')throw invalid('profile.endpoint','unsupported');
  if(isIP(hostname)!==0||loopbackHost(hostname)||!/^[a-z0-9]([a-z0-9-]{0,62}\.)+[a-z][a-z0-9-]{0,62}$/.test(hostname))throw invalid('profile.endpoint');
  if(url.port&&url.port!=='443')throw new Refusal(400,'invalid_schema',[{field:'profile.endpoint',reason:'unsupported'}],{message:'The provider endpoint must use https on port 443: the installation egress barrier only opens that port.'});
 }
 if(!/^(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(url.pathname))throw invalid('profile.endpoint');
 const endpoint=url.origin+url.pathname.replace(/\/+$/,'');
 return {endpoint,host:url.port?hostname+':'+url.port:hostname};
}
function profileOf(raw:unknown,options:SharingProviderOptions):{endpoint:string;host:string;token:string;expiresAt:Date|null}{
 const p=raw as {shareCredentialsVersion?:unknown;endpoint?:unknown;bearerToken?:unknown;expirationTime?:unknown};
 if(!p||typeof p!=='object'||p.shareCredentialsVersion!==1)throw invalid('profile.shareCredentialsVersion','unsupported');
 if(typeof p.bearerToken!=='string'||p.bearerToken.length<1||p.bearerToken.length>4096||/[\u0000-\u001f\u007f\s]/.test(p.bearerToken))throw invalid('profile.bearerToken');
 const {endpoint,host}=sharingProviderEndpoint(p.endpoint,options);
 let expiresAt:Date|null=null;
 // Untimely profile (the reference product issues `expirationTime` absent or null for token without maturity): accepted without date.
 if(p.expirationTime!==undefined&&p.expirationTime!==null){
  if(typeof p.expirationTime!=='string')throw invalid('profile.expirationTime');
  expiresAt=new Date(p.expirationTime);if(!Number.isFinite(expiresAt.getTime()))throw invalid('profile.expirationTime');
  if(expiresAt.getTime()<=(options.now?.()??new Date()).getTime())throw new Refusal(400,'invalid_schema',[{field:'profile.expirationTime',reason:'expired'}],{message:'This profile has already expired. Ask the provider for a new activation link.'});
 }
 return {endpoint,host,token:p.bearerToken,expiresAt};
}
const secretId=(providerId:string)=>'sharing.provider.'+providerId;
const project=(r:SharingProviderRow,now:Date):OpenSharingProvider=>({id:r.provider_id,name:r.name,description:r.description,endpoint:r.endpoint,endpointHost:r.endpoint_host,workspaceId:r.workspace_id,ownerSubjectId:r.owner_subject_id,
 tokenExpiresAt:r.token_expires_at?.toISOString()??null,credentialState:r.token_expires_at&&r.token_expires_at.getTime()<=now.getTime()?'expired':'valid',revision:r.revision,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString()});
async function audit(c:OpenSharingContext,operation:string,id:string,allowed:boolean,payload:Record<string,unknown>={}){
 await record(c.session,{principal:c.identity.principal,operation:'open-sharing.provider.'+operation,resource:{kind:'open-sharing-provider',id},decision:allowed?'allowed':'denied',
  policyVersion:await currentPolicyVersion(c.session,c.identity.principal.workspaceId,c.policy.versionKey),requestId:c.requestId,payload});
}
const admitted=(c:OpenSharingContext)=>{const p=c.identity.principal;return p.tenantId===c.session.tenantId&&!c.identity.delegate&&!p.delegatedSubjectId;};
/** Provider line by id (metastore object: read in the requested workspace). No policy. */
export async function sharingProviderRow(s:TenantSession,workspaceId:string,providerId:string,lock=false):Promise<SharingProviderRow|null>{
 return (await s.query<SharingProviderRow>('SELECT * FROM dados.open_sharing_providers WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=$3'+(lock?' FOR UPDATE':''),[s.tenantId,workspaceId,providerId])).rows[0]??null;
}
export function createOpenSharingProviders(vault:SharingProviderVaultPort,options:SharingProviderOptions={}){
 const now=()=>options.now?.()??new Date();
 async function manager(c:OpenSharingContext,operation:string,id:string):Promise<Denied|null>{
  if(!admitted(c)||!await isMetastoreAdmin(c.session,c.identity)){await audit(c,operation,id,false);return new Denied(403,'forbidden');}
  return null;
 }
 async function visible(c:OpenSharingContext,id:string,lock=false):Promise<SharingProviderRow|Denied>{
  const r=await sharingProviderRow(c.session,c.identity.principal.workspaceId,id,lock);
  if(!r||!admitted(c)||!await isMetastoreAdmin(c.session,c.identity))return hidden();
  return r;
 }
 return {
  /** Import profile: valid, guard the token in the vault and record line. 201 + revision. */
  async import(c:OpenSharingContext,raw:unknown,key:string):Promise<OpenSharingProvider|Denied>{
   if(!isValid('OpenSharingProviderImportRequest',raw)||JSON.stringify(raw).includes('\\u0000'))throw invalid();assertIdempotencyKey(key);
   const body=raw as OpenSharingProviderImportRequest,p=c.identity.principal,s=c.session,profile=profileOf(body.profile,options);
   if(!vault.isOpen)throw new Refusal(503,'dependency_unavailable',[],{message:'The installation secret vault is closed: the provider credential cannot be stored.'});
   await sharingLock(c);
   const denied=await manager(c,'import','new');if(denied)return denied;
   // The idempotence receipt never takes the token: the fingerprint is from the profile without it.
   const op='open-sharing.provider.import:'+p.workspaceId,hash=digest({name:body.name,description:body.description??'',endpoint:profile.endpoint,expiresAt:profile.expiresAt?.toISOString()??null}),prior=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,hash);
   if(prior.replay){const r=await visible(c,prior.replay.id);return r instanceof Denied?r:project(r,now());}
   if(Number((await s.query<{n:string}>('SELECT count(*) AS n FROM dados.open_sharing_providers WHERE tenant_id=$1',[s.tenantId])).rows[0]!.n)>=1000)throw new Refusal(429,'quota_exceeded');
   if((await s.query('SELECT 1 FROM dados.open_sharing_providers WHERE tenant_id=$1 AND name=$2',[s.tenantId,body.name])).rows.length)throw conflict();
   const id=randomUUID(),ref=await vault.put(s,{actor:p,requestId:c.requestId},{workspaceId:p.workspaceId,id:secretId(id),revision:'1',value:profile.token});
   await s.query(`INSERT INTO dados.open_sharing_providers(tenant_id,workspace_id,provider_id,name,description,endpoint,endpoint_host,token_secret,token_expires_at,owner_subject_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$11)`,[s.tenantId,p.workspaceId,id,body.name,body.description??'',profile.endpoint,profile.host,JSON.stringify(ref),profile.expiresAt,p.subjectId,now()]);
   await finishIdempotent(s,p.subjectId,op,key,hash,{id});await audit(c,'import',id,true,{endpointHost:profile.host,tokenStored:true,expiresAt:profile.expiresAt?.toISOString()??null});
   return project((await sharingProviderRow(s,p.workspaceId,id))!,now());
  },
  async list(c:OpenSharingContext,q:{q?:string;limit?:number;cursor?:string}):Promise<OpenSharingProviderPage>{
   const limit=q.limit??25,search=q.q??'';
   if(!Number.isSafeInteger(limit)||limit<1||limit>100||search.length>256||/[\u0000-\u001f\u007f]/.test(search))throw invalid('query');
   if(!admitted(c)||!await isMetastoreAdmin(c.session,c.identity)){await audit(c,'list','collection',false);return {items:[],nextCursor:null};}
   const after=q.cursor?Buffer.from(q.cursor,'base64url').toString('utf8'):'';
   const rows=(await c.session.query<SharingProviderRow>('SELECT * FROM dados.open_sharing_providers WHERE tenant_id=$1 AND workspace_id=$2 AND strpos(lower(name),lower($3))>0 AND name>$4 ORDER BY name LIMIT $5',[c.session.tenantId,c.identity.principal.workspaceId,search,after,limit+1])).rows;
   await audit(c,'list','collection',true);
   const items=rows.slice(0,limit).map(r=>project(r,now()));
   return {items,nextCursor:rows.length>limit?Buffer.from(items.at(-1)!.name,'utf8').toString('base64url'):null};
  },
  async get(c:OpenSharingContext,id:string):Promise<OpenSharingProvider|Denied>{
   const r=await visible(c,id);if(r instanceof Denied){await audit(c,'read',id,false);return r;}
   await audit(c,'read',id,true);return project(r,now());
  },
  /** Switch profile (referred to provider rotation): new token in new safe revision, the previous revoked; endpoint can change. CAS by revision. */
  async replaceProfile(c:OpenSharingContext,id:string,raw:unknown,revision:number,key:string):Promise<OpenSharingProvider|Denied>{
   if(!isValid('OpenSharingProviderProfileRequest',raw)||JSON.stringify(raw).includes('\\u0000')||!Number.isSafeInteger(revision)||revision<1)throw invalid();assertIdempotencyKey(key);
   const body=raw as OpenSharingProviderProfileRequest,p=c.identity.principal,s=c.session,profile=profileOf(body.profile,options);
   if(!vault.isOpen)throw new Refusal(503,'dependency_unavailable');
   await sharingLock(c);
   const r=await visible(c,id,true);if(r instanceof Denied){await audit(c,'profile.replace',id,false);return r;}
   const op='open-sharing.provider.profile:'+p.workspaceId,hash=digest({id,revision,endpoint:profile.endpoint,expiresAt:profile.expiresAt?.toISOString()??null}),prior=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,hash);
   if(prior.replay)return this.get(c,id);
   if(r.revision!==revision)throw conflict();
   const ref=await vault.put(s,{actor:p,requestId:c.requestId},{workspaceId:r.workspace_id,id:secretId(id),revision:String(r.revision+1),value:profile.token});
   await s.query('UPDATE dados.open_sharing_providers SET endpoint=$4,endpoint_host=$5,token_secret=$6::jsonb,token_expires_at=$7,revision=revision+1,updated_at=$8 WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=$3',
    [s.tenantId,r.workspace_id,id,profile.endpoint,profile.host,JSON.stringify(ref),profile.expiresAt,now()]);
   await vault.revoke(s,{actor:p,requestId:c.requestId},r.workspace_id,r.token_secret);
   await finishIdempotent(s,p.subjectId,op,key,hash,{id});await audit(c,'profile.replace',id,true,{endpointHost:profile.host,tokenStored:true});
   return project((await sharingProviderRow(s,r.workspace_id,id))!,now());
  },
  /** Remove the provider: revokes the token and deletes the line; the catalogs created on it (slice 2) lose source and stop reading. */
  async remove(c:OpenSharingContext,id:string,revision:number,key:string):Promise<OpenSharingProvider|Denied>{
   if(!Number.isSafeInteger(revision)||revision<1)throw invalid();assertIdempotencyKey(key);
   const p=c.identity.principal,s=c.session;
   await sharingLock(c);
   const r=await visible(c,id,true);if(r instanceof Denied){await audit(c,'remove',id,false);return r;}
   const op='open-sharing.provider.remove:'+p.workspaceId,hash=digest({id,revision}),prior=await beginIdempotent<{item:OpenSharingProvider}>(s,p.subjectId,op,key,hash);
   if(prior.replay)return prior.replay.item;
   if(r.revision!==revision)throw conflict();
   await vault.revoke(s,{actor:p,requestId:c.requestId},r.workspace_id,r.token_secret);
   await s.query('DELETE FROM dados.open_sharing_providers WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=$3',[s.tenantId,r.workspace_id,id]);
   const item={...project(r,now()),revision:r.revision+1};
   await finishIdempotent(s,p.subjectId,op,key,hash,{item});await audit(c,'remove',id,true);
   return item;
  },
  /**
   * * Living credentials for a call to the provider, already checked by the caller who can (admin in management; SELECT + USE in catalog in reading).
   * Surpassed profile refuses before going to the network, with clear reason; absent or revoked token in safe idem.
   */
  async credential(s:TenantSession,actor:Principal,requestId:string,row:SharingProviderRow,purpose:string):Promise<SharingProviderCredential>{
   if(row.token_expires_at&&row.token_expires_at.getTime()<=now().getTime())throw new Refusal(403,'credential_missing',[{field:'profile.expirationTime',reason:'expired'}],{message:'The provider profile has expired. Import a new profile from the provider to restore access.'});
   const opened=await vault.open(s,actor,requestId,row.token_secret,row.workspace_id,{providerId:row.provider_id,purpose});
   if(!opened.granted)throw new Refusal(403,'credential_missing',[{field:'profile.bearerToken',reason:'denied'}],{message:'The provider credential is not available ('+opened.reason+'). Import a new profile from the provider.'});
   return {providerId:row.provider_id,workspaceId:row.workspace_id,endpoint:row.endpoint,host:row.endpoint_host,token:opened.value,revision:row.revision};
  },
 };
}
export type OpenSharingProviders=ReturnType<typeof createOpenSharingProviders>;
