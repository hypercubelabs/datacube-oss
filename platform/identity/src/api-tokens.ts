// Identity adapter for the public application credentials port.
import { createHash } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import { record, NO_POLICY } from '@datacube/audit';
import type { Database, TenantSession } from '@datacube/db';
import { idPattern } from '@datacube/db';
import type { IdentityService, Requirement, ResolvedIdentity } from './service.ts';
import type { VerifiedToken } from './token.ts';

export interface ApiProof { tenantId:string;id:string;secret:string }
export interface ApiCredential { id:string;workspaceId:string;subjectId:string;subjectKind:'human'|'service';scopes:{family:string;access:'read'|'write'}[];issuedAt:number;expiresAt:number;accessMode?:'open-sharing'|'app-user';issuerRef?:string;userScopes?:string[] }
export interface CredentialPort { verify(s:TenantSession,p:ApiProof):Promise<ApiCredential|null>; consume(s:TenantSession,id:string):Promise<boolean> }
export function parseApiToken(authorization:string|undefined):ApiProof|null{
 const match=/^Bearer dcpat\.([A-Za-z0-9_-]{2,171})\.([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/i.exec(authorization??'');
 if(!match)return null;
 const tenantId=Buffer.from(match[1]!,'base64url').toString('utf8'),secret=match[3]!;
 if(!idPattern.test(tenantId)||Buffer.from(tenantId).toString('base64url')!==match[1]||Buffer.from(secret,'base64url').toString('base64url')!==secret)return null;
 return {tenantId,id:match[2]!.toLowerCase(),secret};
}
export const isApiToken=(authorization:string|undefined)=>/^Bearer dcpat\./i.test(authorization??'');
export function credentialToken(c:ApiCredential,tenantId:string,identity:IdentityService):VerifiedToken{
 return {tenantId,workspaceId:c.workspaceId,subject:c.subjectId,actor:null,scopes:identity.config.scopes.read?[identity.config.scopes.read]:[],jti:null,sid:null,issuedAt:c.issuedAt,authenticatedAt:c.issuedAt,expiresAt:c.expiresAt,fingerprint:createHash('sha256').update('api-credential:'+c.id).digest('hex')};
}
export async function auditApi(s:TenantSession,requestId:string,decision:'allowed'|'denied',principal?:Principal,id='unknown'){
 await record(s,{principal:principal??{tenantId:s.tenantId,workspaceId:'api-auth',subjectId:'anonymous',subjectKind:'service',groups:[],purpose:'api-authentication',sessionExpiresAt:new Date(Date.now()+60_000).toISOString()},operation:'identity.api-token.authenticate',resource:{kind:'api-credential',id},decision,policyVersion:NO_POLICY,requestId,payload:{decision}});
}
/** One of the 64 constant keys; arbitrary prefixo/tenant never enlarges storage. */
export async function consumeAnonymousRate(db:Database,ip:string){
 return db.withTenant('api-auth',async s=>{
  const bucket=createHash('sha256').update(ip).digest()[0]!%64;
  const row=(await s.query<{attempts:number}>(`INSERT INTO fundacao.api_rate_limits(tenant_id,bucket,window_no,attempts) VALUES($1,$2,floor(extract(epoch FROM clock_timestamp())/60)::bigint,1) ON CONFLICT(tenant_id,bucket) DO UPDATE SET attempts=CASE WHEN api_rate_limits.window_no=EXCLUDED.window_no THEN least(api_rate_limits.attempts+1,601) ELSE 1 END,window_no=EXCLUDED.window_no RETURNING attempts`,[s.tenantId,bucket])).rows[0]!;
  return row.attempts<=600;
 });
}
export async function resolveApi(s:TenantSession,proof:ApiProof,port:CredentialPort,identity:IdentityService,requirement:Requirement):Promise<{identity:ResolvedIdentity;credential:ApiCredential}> {
 const c=await port.verify(s,proof);if(!c)throw new Refusal(401,'unauthenticated');
 if(requirement.scope==='internal')throw new Refusal(403,'forbidden');
 const resolved=await identity.resolve(s,credentialToken(c,proof.tenantId,identity),{...requirement,secondFactor:'credential'});
 if(resolved.delegate||resolved.principal.subjectKind!==c.subjectKind)throw new Refusal(403,'forbidden');
 return {identity:resolved,credential:c};
}
