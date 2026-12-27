import { randomUUID } from 'node:crypto';
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { ServicePrincipal, ServicePrincipalCreate } from '@datacube/contracts-ts';
import { record, NO_POLICY } from '@datacube/audit';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from './service.ts';
import { identityEtag, identityWorkspaceLock } from './management.ts';
import { findMemberships, grantMembership, revokeMembership } from './memberships.ts';
import type { AdminContext } from './memberships.ts';
import { workspacePrincipalExists } from './principals.ts';
import { apiWrite, requireMatch } from './api-idempotency.ts';

export async function apiPrincipalExists(s:TenantSession,ws:string,kind:'human'|'group'|'service',id:string){
 if(kind!=='service')return workspacePrincipalExists(s,ws,kind,id);
 return (await findMemberships(s,id,ws)).some(m=>m.subjectKind==='service'&&m.state==='active');
}
export async function requireHuman(s:TenantSession,i:ResolvedIdentity,admin=false){
 const p=i.principal;
 await identityWorkspaceLock(s,p.workspaceId);
 const m=(await findMemberships(s,p.subjectId,p.workspaceId))[0];
 if(p.tenantId!==s.tenantId||i.delegate||p.delegatedSubjectId||p.subjectKind!=='human'||!m||m.state!=='active'||m.subjectKind!=='human'||admin&&!m.groups.includes('admin'))throw new Refusal(404,'not_found');
}
type Row={subject_id:string;service_name:string|null;state:string;revision:number};
const dto=(r:Row):ServicePrincipal=>{const value={id:r.subject_id,name:r.service_name??r.subject_id,active:r.state==='active',revision:r.revision};return assertValid('ServicePrincipal',{...value,etag:identityEtag(value)});};
export async function servicePrincipal(s:TenantSession,ws:string,id:string){
 const r=(await s.query<Row>(`SELECT subject_id,service_name,state,revision FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND subject_kind='service'`,[s.tenantId,ws,id])).rows[0];
 if(!r)throw new Refusal(404,'not_found');return dto(r);
}
export async function listServicePrincipals(s:TenantSession,i:ResolvedIdentity,cursor=''){
 await requireHuman(s,i,true);
 const rows=(await s.query<Row>(`SELECT subject_id,service_name,state,revision FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='service' AND subject_id>$3 ORDER BY subject_id LIMIT 101`,[s.tenantId,i.principal.workspaceId,cursor])).rows;
 return assertValid('ServicePrincipalPage',{items:rows.slice(0,100).map(dto),nextCursor:rows.length>100?rows[99]!.subject_id:null});
}
export async function createServicePrincipal(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,requestId:string){
 await requireHuman(s,i,true);if(!isValid('ServicePrincipalCreate',body))throw new Refusal(400,'invalid_schema');const input=body as ServicePrincipalCreate,p=i.principal;
 return apiWrite(s,i,'services.create',key,input,async()=>{
  return provisionServicePrincipal(s,{actor:p,requestId},input.name);
 },r=>({id:r.id}),r=>servicePrincipal(s,p.workspaceId,r.id));
}
/** Internal administrative door. The caller authorizes the use case; Identity creates the minimum service and audits the real actor. */
export async function provisionServicePrincipal(s:TenantSession,c:AdminContext,name:string){
 if(c.actor.tenantId!==s.tenantId||c.actor.delegatedSubjectId||!name||name.length>256)throw new Refusal(403,'forbidden');
 const id='svc-'+randomUUID(),ws=c.actor.workspaceId;
 await grantMembership(s,c,{workspaceId:ws,subjectId:id,subjectKind:'service',groups:[]});
 await s.query('UPDATE fundacao.memberships SET service_name=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[s.tenantId,ws,id,name]);
 return servicePrincipal(s,ws,id);
}
export async function deleteServicePrincipal(s:TenantSession,i:ResolvedIdentity,id:string,match:unknown,key:string,requestId:string){
 await requireHuman(s,i,true);const p=i.principal;
 await servicePrincipal(s,p.workspaceId,id);
 return apiWrite(s,i,'services.delete.'+id,key,{id,match},async()=>{
  const current=await servicePrincipal(s,p.workspaceId,id);requireMatch(current.etag,match);
  await revokeMembership(s,{actor:p,requestId},{workspaceId:p.workspaceId,subjectId:id});
  await record(s,{principal:p,operation:'developer.service.revoke',resource:{kind:'membership',id},decision:'allowed',policyVersion:NO_POLICY,requestId,payload:{id}});
  return servicePrincipal(s,p.workspaceId,id);
 },r=>({id:r.id}),r=>servicePrincipal(s,p.workspaceId,r.id));
}

/** Target of concession of use; creating the account does not grant impersonation. */
export async function servicePrincipalPermissionTarget(s:TenantSession,ws:string,id:string){
 const m=(await findMemberships(s,id,ws)).find(m=>m.subjectKind==='service'&&m.state==='active');
 return m?{ownerSubjectId:null,ownerKind:null,resourceKind:'service_principal',revision:String(m.revision),columns:[]}:null;
}
