// Public Application port for identity. No verifier leaves this module.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { AccessTokenCreate, AccessTokenCreated, AccessTokenMetadata, AccessTokenScope } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { record, NO_POLICY } from '@datacube/audit';
import type { ResolvedIdentity } from '@datacube/identity';
import { identityEtag } from '@datacube/identity';
import { requireHuman, servicePrincipal } from '../../identity/src/api-principals.ts';
import { apiWrite, requireMatch } from '../../identity/src/api-idempotency.ts';
import { workspaceOption } from '../../settings/src/service.ts';
type Row={credential_id:string;workspace_id:string;subject_id:string;subject_kind:'human'|'service';name:string;created_at:Date;expires_at:Date;revoked_at:Date|null;revision:number;scopes:AccessTokenScope[];autoscope_until:Date|null;autoscope_applied_at:Date|null;last_used_at:Date|null;issuer_kind:'user'|'open-sharing';issuer_ref:string|null};
const columns='credential_id,workspace_id,subject_id,subject_kind,name,created_at,expires_at,revoked_at,revision,scopes,autoscope_until,autoscope_applied_at,last_used_at,issuer_kind,issuer_ref';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const dto=(r:Row):AccessTokenMetadata=>{const v={id:r.credential_id,name:r.name,subjectId:r.subject_id,subjectKind:r.subject_kind,createdAt:r.created_at.toISOString(),expiresAt:r.expires_at.toISOString(),scopes:r.scopes,autoscope:r.autoscope_until?{observationEndsAt:r.autoscope_until.toISOString(),appliedAt:r.autoscope_applied_at?.toISOString()??null}:null,revoked:r.revoked_at!==null,revision:r.revision};
 // Last use (Token report, R5D): outside etag, so that using the token does not invalidate who will revoke it.
 return assertValid('AccessTokenMetadata',{...v,etag:identityEtag(v),lastUsedAt:r.last_used_at?.toISOString()??null});};
/**
 * * Auto-scope tokens (SET-33), as in the reference: for 30 days the token has full access and the server notes each used family (read
 * or write); the scopes become only what was used (written where there was writing), once and audited. Without use, no scope.
 */
export const autoscopeFamilies=['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao'] as const;
export const autoscopeDays=30;
export function inferredScopes(observed:AccessTokenScope[]):AccessTokenScope[]{
 return autoscopeFamilies.flatMap(family=>{const used=observed.filter(o=>o.family===family);return used.length?[{family,access:used.some(o=>o.access==='write')?'write' as const:'read' as const}]:[];});
}
/** Apply the expired reduction of the chosen tokens (an id, or all of a dono/workspace). Impotent: only the first application changes something. */
async function applyAutoscope(s:TenantSession,where:{id?:string;workspaceId?:string;subjectId?:string}):Promise<number>{
 const due=(await s.query<{credential_id:string;workspace_id:string;subject_id:string;subject_kind:'human'|'service';observed_scopes:AccessTokenScope[]}>(
  `SELECT credential_id,workspace_id,subject_id,subject_kind,observed_scopes FROM aplicacoes.credentials WHERE tenant_id=$1 AND autoscope_until<=clock_timestamp() AND autoscope_applied_at IS NULL AND revoked_at IS NULL
    AND ($2::uuid IS NULL OR credential_id=$2::uuid) AND ($3::text IS NULL OR workspace_id=$3) AND ($4::text IS NULL OR subject_id=$4) FOR UPDATE`,[s.tenantId,where.id??null,where.workspaceId??null,where.subjectId??null])).rows;
 let applied=0;
 for(const row of due){
  const scopes=inferredScopes(row.observed_scopes);
  const changed=await s.query(`UPDATE aplicacoes.credentials SET scopes=$3,autoscope_applied_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND credential_id=$2 AND autoscope_applied_at IS NULL`,[s.tenantId,row.credential_id,JSON.stringify(scopes)]);
  if(changed.rowCount){applied+=1;await record(s,{principal:{tenantId:s.tenantId,workspaceId:row.workspace_id,subjectId:row.subject_id,subjectKind:row.subject_kind,groups:[],purpose:'api-token-autoscope',sessionExpiresAt:new Date(Date.now()+60_000).toISOString()},operation:'developer.credential.autoscope',resource:{kind:'api-credential',id:row.credential_id},decision:'allowed',policyVersion:NO_POLICY,requestId:'autoscope-'+row.credential_id,payload:{scopes}});}
 }
 return applied;
}
/** Note the use (family and access) of a token in observation; do not write when the use is already noted. */
export async function observeCredentialUse(s:TenantSession,id:string,used:{family:string;access:'read'|'write'}|null){
 if(!used)return;
 await s.query(`UPDATE aplicacoes.credentials SET observed_scopes=observed_scopes||$3::jsonb WHERE tenant_id=$1 AND credential_id=$2 AND autoscope_until>clock_timestamp() AND autoscope_applied_at IS NULL AND NOT observed_scopes@>$3::jsonb AND jsonb_array_length(observed_scopes)<16`,[s.tenantId,id,JSON.stringify([{family:used.family,access:used.access}])]);
}
export interface CredentialProof { tenantId:string;id:string;secret:string }
export interface CredentialIdentity { id:string;workspaceId:string;subjectId:string;subjectKind:'human'|'service';scopes:AccessTokenScope[];issuedAt:number;expiresAt:number;accessMode?:'open-sharing';issuerRef?:string }
/**
 * * Settings › Workspace admin › Advanced › Personal Access Tokens (DAT-272, SET-13): Off, no workspace token creates or authenticates; on,
 * the person must be an administrator or be in a group of "Permission Settings" (tokenUsers). Service accounts only depend on the general key.
 */
type TokenAccess='ok'|'disabled'|'denied';
async function tokenAccess(s:TenantSession,ws:string,subjectId:string,kind:'human'|'service'):Promise<TokenAccess>{
 if(!await workspaceOption(s,ws,'tokensEnabled'))return 'disabled';
 if(kind==='service')return 'ok';
 const users=await workspaceOption(s,ws,'tokenUsers'),groups=(await s.query<{groups:string[]}>(`SELECT groups FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND state='active'`,[s.tenantId,ws,subjectId])).rows[0]?.groups;
 // Without active membership those who refuse is the resolution of identity, as before (403 in the next request).
 if(!groups)return 'ok';
 return groups.includes('admin')||groups.some(g=>users.includes(g))?'ok':'denied';
}
async function assertTokenAccess(s:TenantSession,ws:string,subjectId:string,kind:'human'|'service'){
 const access=await tokenAccess(s,ws,subjectId,kind);
 if(access==='disabled')throw new Refusal(403,'forbidden',[],{message:'Personal access tokens are turned off for this workspace.'});
 if(access==='denied')throw new Refusal(403,'forbidden',[],{message:'You do not have permission to use personal access tokens in this workspace.'});
}
export async function verifyCredential(s:TenantSession,proof:CredentialProof):Promise<CredentialIdentity|null>{
 const row=(await s.query<Row&{verifier:string}>(`SELECT ${columns},verifier FROM aplicacoes.credentials WHERE tenant_id=$1 AND credential_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,[s.tenantId,proof.id])).rows[0];
 const supplied=Buffer.from(hash(proof.secret),'hex'),expected=Buffer.from(row?.verifier??'0'.repeat(64),'hex');
 if(!timingSafeEqual(supplied,expected)||!row||s.tenantId!==proof.tenantId)return null;
 return currentCredential(s,row);
}
/** Only for file capacity signed by the server after validating finalidade/expiration. Never authenticate an id received without this proof. */
export async function resolveCredentialReference(s:TenantSession,id:string):Promise<CredentialIdentity|null>{
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))return null;
 const row=(await s.query<Row>(`SELECT ${columns} FROM aplicacoes.credentials WHERE tenant_id=$1 AND credential_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,[s.tenantId,id])).rows[0];
 return row?currentCredential(s,row):null;
}
async function currentCredential(s:TenantSession,row:Row):Promise<CredentialIdentity|null>{
 if(await tokenAccess(s,row.workspace_id,row.subject_id,row.subject_kind)!=='ok')return null;
 // Overcoming observation: the reduction is already worth in this request.
 if(row.autoscope_until&&!row.autoscope_applied_at&&await applyAutoscope(s,{id:row.credential_id}))row.scopes=(await s.query<{scopes:AccessTokenScope[]}>('SELECT scopes FROM aplicacoes.credentials WHERE tenant_id=$1 AND credential_id=$2',[s.tenantId,row.credential_id])).rows[0]!.scopes;
 return {id:row.credential_id,workspaceId:row.workspace_id,subjectId:row.subject_id,subjectKind:row.subject_kind,scopes:row.scopes,issuedAt:row.created_at.getTime()/1000,expiresAt:row.expires_at.getTime()/1000,...(row.issuer_kind==='open-sharing'?{accessMode:'open-sharing' as const,issuerRef:row.issuer_ref!}:{})};
}
/** Call in independent transaction; business error never returns quota. */
export async function consumeCredentialRate(s:TenantSession,id:string){
 const row=(await s.query<{rate_count:number}>(`UPDATE aplicacoes.credentials SET rate_count=CASE WHEN rate_window=floor(extract(epoch FROM clock_timestamp())/60)::bigint THEN least(rate_count+1,121) ELSE 1 END,rate_window=floor(extract(epoch FROM clock_timestamp())/60)::bigint,last_used_at=clock_timestamp() WHERE tenant_id=$1 AND credential_id=$2 RETURNING rate_count`,[s.tenantId,id])).rows[0];
 return !!row&&row.rate_count<=120;
}
async function subject(s:TenantSession,i:ResolvedIdentity,serviceId?:string){
 if(serviceId){await requireHuman(s,i,true);const service=await servicePrincipal(s,i.principal.workspaceId,serviceId);return {id:service.id,kind:'service' as const,active:service.active};}
 if(i.delegate||i.principal.delegatedSubjectId||i.principal.subjectKind!=='human')throw new Refusal(404,'not_found');
 return {id:i.principal.subjectId,kind:'human' as const,active:true};
}
async function get(s:TenantSession,i:ResolvedIdentity,id:string,owner:string){
 const r=(await s.query<Row>(`SELECT ${columns} FROM aplicacoes.credentials WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3 AND subject_id=$4`,[s.tenantId,i.principal.workspaceId,id,owner])).rows[0];
 if(!r)throw new Refusal(404,'not_found');return dto(r);
}
async function audit(s:TenantSession,i:ResolvedIdentity,id:string,requestId:string,operation:string){await record(s,{principal:i.principal,operation:'developer.credential.'+operation,resource:{kind:'api-credential',id},decision:'allowed',policyVersion:NO_POLICY,requestId,payload:{id}});}
export async function listCredentials(s:TenantSession,i:ResolvedIdentity,serviceId?:string,cursor=''){
 const owner=await subject(s,i,serviceId);
 await applyAutoscope(s,{workspaceId:i.principal.workspaceId,subjectId:owner.id});
 const rows=(await s.query<Row>(`SELECT ${columns} FROM aplicacoes.credentials WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND ($4::text='' OR credential_id::text>$4) ORDER BY credential_id::text LIMIT 101`,[s.tenantId,i.principal.workspaceId,owner.id,cursor])).rows;
 return assertValid('AccessTokenPage',{items:rows.slice(0,100).map(dto),nextCursor:rows.length>100?rows[99]!.credential_id:null});
}
export async function createCredential(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,requestId:string,serviceId?:string,match?:unknown):Promise<AccessTokenCreated>{
 await requireHuman(s,i,!!serviceId);if(!isValid('AccessTokenCreate',body))throw new Refusal(400,'invalid_schema');const owner=await subject(s,i,serviceId),input=body as AccessTokenCreate,p=i.principal;
 if(!owner.active)throw new Refusal(404,'not_found');
 await assertTokenAccess(s,p.workspaceId,owner.id,owner.kind);
 if(serviceId)requireMatch((await servicePrincipal(s,p.workspaceId,serviceId)).etag,match);
 if(new Set(input.scopes.map(v=>v.family)).size!==input.scopes.length)throw new Refusal(400,'invalid_schema');
 return apiWrite<AccessTokenCreated>(s,i,'credentials.create.'+owner.id,key,{input,...(serviceId?{match}:{})},async()=>{
  const check=(await s.query<{valid:boolean;long:boolean}>(`SELECT $1::timestamptz>clock_timestamp()+interval '1 second' AND $1::timestamptz<=clock_timestamp()+interval '366 days' AS valid,$1::timestamptz>clock_timestamp()+make_interval(days=>$2) AS long`,[input.expiresAt,autoscopeDays])).rows[0];
  if(!check?.valid)throw new Refusal(400,'invalid_schema');
  // Auto-scope: Only for more than 30 days and starting from the total access (all families with writing), such as the all-apis of the reference.
  if(input.autoscope&&!check.long)throw new Refusal(400,'invalid_schema',[{field:'body.autoscope',reason:'invalid'}],{message:'Auto-scope applies only to tokens with a lifetime longer than 30 days.'});
  if(input.autoscope&&!autoscopeFamilies.every(family=>input.scopes.some(v=>v.family===family&&v.access==='write')))throw new Refusal(400,'invalid_schema',[{field:'body.scopes',reason:'invalid'}],{message:'An auto-scoped token starts with access to all APIs.'});
  const id=randomUUID(),secret=randomBytes(32).toString('base64url');
  await s.query(`INSERT INTO aplicacoes.credentials(tenant_id,workspace_id,credential_id,subject_id,subject_kind,name,verifier,expires_at,scopes,autoscope_until,issuer_kind,issuer_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $10 THEN clock_timestamp()+make_interval(days=>$11) END,'user',NULL)`,[s.tenantId,p.workspaceId,id,owner.id,owner.kind,input.name,hash(secret),input.expiresAt,JSON.stringify(input.scopes),input.autoscope===true,autoscopeDays]);
  await audit(s,i,id,requestId,'create');
  return {token:await get(s,i,id,owner.id),secret:`dcpat.${Buffer.from(s.tenantId).toString('base64url')}.${id}.${secret}`,replayed:false};
 },r=>({id:r.token.id}),async r=>({token:await get(s,i,r.id,owner.id),replayed:true}));
}
export async function revokeCredential(s:TenantSession,i:ResolvedIdentity,id:string,match:unknown,key:string,requestId:string,serviceId?:string){
 const owner=await subject(s,i,serviceId);await get(s,i,id,owner.id);
 return apiWrite(s,i,'credentials.revoke.'+id,key,{id,match},async()=>{
  await s.query('SELECT credential_id FROM aplicacoes.credentials WHERE tenant_id=$1 AND credential_id=$2 FOR UPDATE',[s.tenantId,id]);
  const old=await get(s,i,id,owner.id);requireMatch(old.etag,match);
  if(!old.revoked)await s.query('UPDATE aplicacoes.credentials SET revoked_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND credential_id=$2',[s.tenantId,id]);
  await audit(s,i,id,requestId,'revoke');return get(s,i,id,owner.id);
 },r=>({id:r.id}),r=>get(s,i,r.id,owner.id));
}

/**
 * * Settings › Workspace admin › Identity and access › Personal access tokens › Manage (DAT-272, SET-30): the administrator sees the tokens of all people and
 * service accounts of workspace and revokes anyone. Callers have already passed the administrator gate (requireHuman with admin and workspace-identity policy).
 */
export async function listWorkspaceCredentials(s:TenantSession,i:ResolvedIdentity,cursor=''){
 await requireHuman(s,i,true);
 await applyAutoscope(s,{workspaceId:i.principal.workspaceId});
 const rows=(await s.query<Row>(`SELECT ${columns} FROM aplicacoes.credentials WHERE tenant_id=$1 AND workspace_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp() AND ($3::text='' OR credential_id::text>$3) ORDER BY credential_id::text LIMIT 101`,[s.tenantId,i.principal.workspaceId,cursor])).rows;
 return assertValid('AccessTokenPage',{items:rows.slice(0,100).map(dto),nextCursor:rows.length>100?rows[99]!.credential_id:null});
}
export async function revokeWorkspaceCredential(s:TenantSession,i:ResolvedIdentity,id:string,match:unknown,key:string,requestId:string){
 await requireHuman(s,i,true);
 const owner=(await s.query<{subject_id:string}>('SELECT subject_id FROM aplicacoes.credentials WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3',[s.tenantId,i.principal.workspaceId,id])).rows[0]?.subject_id;
 if(!owner)throw new Refusal(404,'not_found');
 return apiWrite(s,i,'credentials.admin-revoke.'+id,key,{id,match},async()=>{
  await s.query('SELECT credential_id FROM aplicacoes.credentials WHERE tenant_id=$1 AND credential_id=$2 FOR UPDATE',[s.tenantId,id]);
  const old=await get(s,i,id,owner);requireMatch(old.etag,match);
  if(!old.revoked)await s.query('UPDATE aplicacoes.credentials SET revoked_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND credential_id=$2',[s.tenantId,id]);
  await record(s,{principal:i.principal,operation:'developer.credential.admin-revoke',resource:{kind:'api-credential',id},decision:'allowed',policyVersion:NO_POLICY,requestId,payload:{id,owner}});
  return get(s,i,id,owner);
 },r=>({id:r.id}),r=>get(s,i,r.id,owner));
}
