// Workspace Scopes are collections with own ACL. UC namespace secrets continue
// in the CatalogSecrets service, with their previous references and permissions.
import {createHmac,randomUUID} from 'node:crypto';
import {record} from '@datacube/audit';
import {assertValid,digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {SecretRef,SecretScope,SecretScopeCreateRequest,SecretScopeKey,SecretScopeKeyRequest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {findMemberships,workspaceAdminIdentity} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {currentPolicyVersion,decideAndAudit,operationsFor,publishPolicy} from '@datacube/policy';
import type {PermissionTarget} from '@datacube/policy';
import type {CredentialVault} from './external-data.ts';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {lockNamespace} from './namespace-lock.ts';

type Context={requestId:string};
interface ScopeRow{scope_id:string;name:string;revision:number;created_at:Date;updated_at:Date}
interface KeyRow{key_id:string;name:string;revision:number;secret_ref:SecretRef;updated_at:Date}
interface SecretScopesOptions{policy:{versionKey:Uint8Array};vault?:CredentialVault|undefined}
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY=/^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,128}$/;
const hidden=()=>new Refusal(404,'not_found');
interface ScopeKeyCapture{scopeId:string;keyId:string}
function expectedRevision(value:unknown){
 const match=typeof value==='string'?/^"([1-9][0-9]{0,9})"$/.exec(value):null;
 if(!match)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:value===undefined?'required':'invalid'}]);
 return Number(match[1]);
}
const keyView=(r:KeyRow):SecretScopeKey=>({id:r.key_id,name:r.name,revision:r.revision,updatedAt:r.updated_at.toISOString()});

/** Direct target of Permissions. Owner is a revocable policy, as in Hosted Apps. */
export async function secretScopePermissionTarget(s:TenantSession,ws:string,id:string):Promise<PermissionTarget|null>{
 if(!ID.test(id))return null;
 const row=(await s.query<{revision:number}>('SELECT revision FROM dados.secret_scopes WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3 AND deleted_at IS NULL',[s.tenantId,ws,id])).rows[0];
 return row?{id,workspaceId:ws,ownerSubjectId:null,ownerKind:null,resourceKind:'secret_scope',revision:String(row.revision),columns:[]}:null;
}

async function scopeKeyById(s:TenantSession,ws:string,capture:ScopeKeyCapture){
 if(!ID.test(capture.scopeId)||!ID.test(capture.keyId))return null;
 return (await s.query<{secret_ref:SecretRef}>(`SELECT k.secret_ref
   FROM dados.secret_scope_keys k JOIN dados.secret_scopes a USING(tenant_id,workspace_id,scope_id)
   WHERE k.tenant_id=$1 AND k.workspace_id=$2 AND k.scope_id=$3 AND k.key_id=$4 AND k.deleted_at IS NULL AND a.deleted_at IS NULL`,
 [s.tenantId,ws,capture.scopeId,capture.keyId])).rows[0]??null;
}

/** Apps control checks the destination before applying the canonical grant. */
export async function hasSecretScopeKey(s:TenantSession,ws:string,capture:ScopeKeyCapture){
 return Boolean(await scopeKeyById(s,ws,capture));
}

export function createSecretScopesService(o:SecretScopesOptions){
 const ws=(i:ResolvedIdentity)=>i.principal.workspaceId;
 async function identity(s:TenantSession,i:ResolvedIdentity){
  if(i.delegate||i.principal.tenantId!==s.tenantId)throw new Refusal(403,'forbidden');
  const membership=(await findMemberships(s,i.principal.subjectId,ws(i))).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  if(!membership)throw new Refusal(403,'forbidden');
  return {...i,principal:{...i.principal,groups:membership.groups}};
 }
 async function writeIdentity(s:TenantSession,i:ResolvedIdentity){
  await lockNamespace(s,ws(i));
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`secret-scopes\n${s.tenantId}\n${ws(i)}`]);
  // The association can change while the request awaits the locks.
  return identity(s,i);
 }
 async function scope(s:TenantSession,i:ResolvedIdentity,id:string){
  if(!ID.test(id))throw hidden();
  const row=(await s.query<ScopeRow>('SELECT * FROM dados.secret_scopes WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3 AND deleted_at IS NULL',[s.tenantId,ws(i),id])).rows[0];
  if(!row)throw hidden();return row;
 }
 async function allowed(s:TenantSession,i:ResolvedIdentity,id:string,operation:string,ctx:Context){
  if(await workspaceAdminIdentity(s,i,ws(i)))return true;
  const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws(i),kind:'secret_scope',id,version:'current'},operation,purpose:i.principal.purpose},ctx,o.policy);
  return decision.allow&&decision.rowFilterDigest===null;
 }
 async function requireAccess(s:TenantSession,i:ResolvedIdentity,id:string,operation:string,ctx:Context){
  const r=await scope(s,i,id);
  if(!await allowed(s,i,id,'read',ctx))throw hidden();
  if(operation!=='read'&&!await allowed(s,i,id,operation,ctx))throw new Refusal(403,'forbidden');
  return r;
 }
 async function view(s:TenantSession,i:ResolvedIdentity,r:ScopeRow,ctx:Context):Promise<SecretScope>{
  const canWrite=await allowed(s,i,r.scope_id,'write',ctx);
  return assertValid('SecretScope',{id:r.scope_id,name:r.name,revision:r.revision,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString(),access:{canRead:true,canWrite,canManage:canWrite&&await allowed(s,i,r.scope_id,'grant',ctx)&&await allowed(s,i,r.scope_id,'delete',ctx)}});
 }
 async function key(s:TenantSession,i:ResolvedIdentity,id:string,name:string){
  if(!KEY.test(name))throw new Refusal(400,'invalid_schema',[{field:'key',reason:'invalid'}]);
  return (await s.query<KeyRow>('SELECT * FROM dados.secret_scope_keys WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3 AND lower(name)=lower($4) AND deleted_at IS NULL',[s.tenantId,ws(i),id,name])).rows[0]??null;
 }
 async function bump(s:TenantSession,i:ResolvedIdentity,id:string){
  return (await s.query<ScopeRow>('UPDATE dados.secret_scopes SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3 RETURNING *',[s.tenantId,ws(i),id])).rows[0]!;
 }
 async function begin(s:TenantSession,i:ResolvedIdentity,operation:string,key:unknown,input:unknown){
  const value=assertIdempotencyKey(key),hash=digest({workspace:ws(i),kind:i.principal.subjectKind,input});
  const started=await beginIdempotent<{scopeId:string;keyId?:string}>(s,i.principal.subjectId,operation,value,hash);
  return {replay:started.replay,finish:(result:{scopeId:string;keyId?:string})=>finishIdempotent(s,i.principal.subjectId,operation,value,hash,result)};
 }
 async function audit(s:TenantSession,i:ResolvedIdentity,operation:string,id:string,ctx:Context,payload:Record<string,unknown>={}){
  await record(s,{principal:i.principal,operation,resource:{kind:'secret_scope',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws(i),o.policy.versionKey),requestId:ctx.requestId,payload});
 }
 function vault(){if(!o.vault)throw new Refusal(503,'dependency_unavailable');return o.vault;}
 async function retireKeys(s:TenantSession,i:ResolvedIdentity,rows:KeyRow[],ctx:Context){
  for(const r of rows){
   await vault().revoke(s,{actor:i.principal,requestId:ctx.requestId},ws(i),r.secret_ref);
   await s.query('UPDATE dados.secret_scope_keys SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND key_id=$3',[s.tenantId,ws(i),r.key_id]);
  }
 }
 return {
  /** Runtime brings the SP of the living instance, with generation and deployment already conferred by the Apps owner. */
  async hostedKey(s:TenantSession,original:ResolvedIdentity,capture:ScopeKeyCapture,ctx:Context):Promise<SecretRef|null>{
   const p=original.principal;
   if(original.delegate||p.subjectKind!=='service'||!p.subjectId.startsWith('app-')||!ID.test(p.subjectId.slice(4)))return null;
   await lockNamespace(s,ws(original));
   const i=await identity(s,original),row=await scopeKeyById(s,ws(i),capture);
   return row&&await allowed(s,i,capture.scopeId,'read',ctx)?row.secret_ref:null;
  },
  async list(s:TenantSession,original:ResolvedIdentity){
   const i=await identity(s,original);
   const rows=(await s.query<ScopeRow>('SELECT scope_id,name FROM dados.secret_scopes WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY lower(name) LIMIT 1000',[s.tenantId,ws(i)])).rows;
   return assertValid('SecretScopePage',{items:rows.map(r=>({id:r.scope_id,name:r.name}))});
  },
  async get(s:TenantSession,original:ResolvedIdentity,id:string,ctx:Context){
   const i=await identity(s,original);return view(s,i,await requireAccess(s,i,id,'read',ctx),ctx);
  },
  async create(s:TenantSession,original:ResolvedIdentity,body:unknown,idempotency:unknown,ctx:Context){
   if(!isValid('SecretScopeCreateRequest',body))throw new Refusal(400,'invalid_schema');
   const i=await writeIdentity(s,original);
   if(i.principal.subjectKind!=='human'&&!await allowed(s,i,ws(i),'create',ctx))throw new Refusal(403,'forbidden');
   const input=body as SecretScopeCreateRequest,started=await begin(s,i,'secret-scope.create',idempotency,input);
   if(started.replay)return view(s,i,await requireAccess(s,i,started.replay.scopeId,'read',ctx),ctx);
   const rows=(await s.query<{name:string}>('SELECT name FROM dados.secret_scopes WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL',[s.tenantId,ws(i)])).rows;
   if(rows.some(r=>r.name.toLowerCase()===input.name.toLowerCase()))throw new Refusal(409,'revision_conflict',[{field:'name',reason:'conflict'}]);
   if(rows.length>=1000)throw new Refusal(422,'quota_exceeded');
   const id=randomUUID();
   await s.query('INSERT INTO dados.secret_scopes(tenant_id,workspace_id,scope_id,name,created_by) VALUES($1,$2,$3,$4,$5)',[s.tenantId,ws(i),id,input.name,i.principal.subjectId]);
   await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:'owner-secret-scope-'+id,workspaceId:ws(i),subject:{kind:i.principal.subjectKind,id:i.principal.subjectId},resource:{kind:'secret_scope',id},operations:operationsFor('secret_scope','manage')});
   await audit(s,i,'secret-scope.create',id,ctx);await started.finish({scopeId:id});
   return view(s,i,await scope(s,i,id),ctx);
  },
  async keys(s:TenantSession,original:ResolvedIdentity,id:string,query:{limit?:number;cursor?:string},ctx:Context){
   // The authorization, revision and page keys belong to the same state.
   await lockNamespace(s,ws(original));
   const i=await identity(s,original),r=await requireAccess(s,i,id,'read',ctx),limit=query.limit??100;
   if(!Number.isInteger(limit)||limit<1||limit>200)throw new Refusal(400,'invalid_schema');
   let after='';
   if(query.cursor!==undefined){
    const parts=/^[A-Za-z0-9_-]{1,512}$/.test(query.cursor)?Buffer.from(query.cursor,'base64url').toString('utf8').split('\n'):[];
    if(parts.length!==3||parts[0]!==id||!KEY.test(parts[2]!))throw new Refusal(400,'invalid_schema',[{field:'cursor',reason:'invalid'}]);
    if(parts[1]!==String(r.revision))throw new Refusal(409,'revision_conflict',[{field:'cursor',reason:'conflict'}]);
    after=parts[2]!;
   }
   const rows=(await s.query<KeyRow>('SELECT * FROM dados.secret_scope_keys WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3 AND deleted_at IS NULL AND lower(name)>$4 ORDER BY lower(name) LIMIT $5',[s.tenantId,ws(i),id,after,limit+1])).rows;
   const items=rows.slice(0,limit).map(keyView);
   return assertValid('SecretScopeKeyPage',{items,revision:r.revision,nextCursor:rows.length>limit?Buffer.from([id,r.revision,items.at(-1)!.name.toLowerCase()].join('\n')).toString('base64url'):null});
  },
  async putKey(s:TenantSession,original:ResolvedIdentity,id:string,name:string,body:unknown,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match);
   if(!KEY.test(name)||!isValid('SecretScopeKeyRequest',body))throw new Refusal(400,'invalid_schema');
   const input=body as SecretScopeKeyRequest;
   if(/[\uD800-\uDFFF]/u.test(input.value)||Buffer.byteLength(input.value,'utf8')>65536)throw new Refusal(400,'invalid_schema',[{field:'value',reason:'invalid'}]);
   const i=await writeIdentity(s,original),r=await requireAccess(s,i,id,'write',ctx);
   const fingerprint=createHmac('sha256',o.policy.versionKey).update(input.value,'utf8').digest('hex');
   const started=await begin(s,i,'secret-scope.key.put',idempotency,{id,name:name.toLowerCase(),expected,value:fingerprint});
   if(started.replay){const current=await key(s,i,id,name);if(!current||current.key_id!==started.replay.keyId)throw hidden();return {key:keyView(current),revision:r.revision};}
   if(r.revision!==expected)throw new Refusal(409,'revision_conflict');
   const store=vault();if(!store.isOpen)throw new Refusal(503,'dependency_unavailable');
   const previous=await key(s,i,id,name),keyId=previous?.key_id??randomUUID(),revision=(previous?.revision??0)+1;
   if(!previous&&(await s.query<{n:number}>('SELECT count(*)::int AS n FROM dados.secret_scope_keys WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3 AND deleted_at IS NULL',[s.tenantId,ws(i),id])).rows[0]!.n>=1000)throw new Refusal(422,'quota_exceeded');
   const ref=await store.put(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:ws(i),id:keyId,revision:String(revision),value:input.value});
   if(ref.provider!=='workspace-secret'||ref.id!==keyId||ref.revision!==String(revision))throw new Refusal(503,'dependency_unavailable');
   if(previous){
    await store.revoke(s,{actor:i.principal,requestId:ctx.requestId},ws(i),previous.secret_ref);
    await s.query('UPDATE dados.secret_scope_keys SET secret_ref=$4::jsonb,revision=$5,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND key_id=$3',[s.tenantId,ws(i),keyId,JSON.stringify(ref),revision]);
   }else await s.query('INSERT INTO dados.secret_scope_keys(tenant_id,workspace_id,scope_id,key_id,name,secret_ref) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[s.tenantId,ws(i),id,keyId,name,JSON.stringify(ref)]);
   const next=await bump(s,i,id),current=await key(s,i,id,name);
   await audit(s,i,'secret-scope.key.put',id,ctx,{keyId,revision});await started.finish({scopeId:id,keyId});
   return assertValid('SecretScopeKeyResult',{key:keyView(current!),revision:next.revision});
  },
  async removeKey(s:TenantSession,original:ResolvedIdentity,id:string,name:string,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match),i=await writeIdentity(s,original),r=await requireAccess(s,i,id,'write',ctx);
   const started=await begin(s,i,'secret-scope.key.delete',idempotency,{id,name:name.toLowerCase(),expected});if(started.replay)return;
   if(r.revision!==expected)throw new Refusal(409,'revision_conflict');
   const current=await key(s,i,id,name);if(!current)throw hidden();
   await retireKeys(s,i,[current],ctx);await bump(s,i,id);
   await audit(s,i,'secret-scope.key.delete',id,ctx,{keyId:current.key_id});await started.finish({scopeId:id,keyId:current.key_id});
  },
  async remove(s:TenantSession,original:ResolvedIdentity,id:string,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match),i=await writeIdentity(s,original);
   const started=await begin(s,i,'secret-scope.delete',idempotency,{id,expected});if(started.replay)return;
   const r=await requireAccess(s,i,id,'delete',ctx);if(r.revision!==expected)throw new Refusal(409,'revision_conflict');
   const keys=(await s.query<KeyRow>('SELECT * FROM dados.secret_scope_keys WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3 AND deleted_at IS NULL ORDER BY key_id',[s.tenantId,ws(i),id])).rows;
   await retireKeys(s,i,keys,ctx);
   await s.query('UPDATE dados.secret_scopes SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND scope_id=$3',[s.tenantId,ws(i),id]);
   const policies=(await s.query<{policy_id:string;subject_kind:'human'|'service'|'group';subject_id:string;operations:string[]}>('SELECT policy_id,subject_kind,subject_id,operations FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4 AND (expires_at IS NULL OR expires_at>clock_timestamp())',[s.tenantId,ws(i),'secret_scope',id])).rows;
   for(const p of policies)await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:p.policy_id,workspaceId:ws(i),subject:{kind:p.subject_kind,id:p.subject_id},resource:{kind:'secret_scope',id},operations:p.operations,expiresAt:new Date(0)});
   await audit(s,i,'secret-scope.delete',id,ctx);await started.finish({scopeId:id});
  },
 };
}
export type SecretScopesService=ReturnType<typeof createSecretScopesService>;
