// DAT-196: Workspace policy about which company data can go to the cloud model. Default: all allowed; admin blocks.
// The policy can only RESTRINGIR: what is blocked remains restricted (the hosted provider never leaves). The person's ACL always goes.
import { record, NO_POLICY } from '@datacube/audit';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';

export type HostedBlock={kind:'object-type'|'dataset'|'connector';id:string}|{kind:'memory'};
export interface HostedDataPolicy {version:number;allowHostedData:boolean;blocked:HostedBlock[];updatedBy:string|null;updatedAt:string|null}
export const OPERATION='tess.hosted-data-policy.write';
const EMPTY:HostedDataPolicy={version:0,allowHostedData:true,blocked:[],updatedBy:null,updatedAt:null};
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const keyOf=(b:HostedBlock)=>b.kind==='memory'?'memory':`${b.kind}:${b.id}`;

/** Reading by the person session (RLS of tenant). No line = nothing blocked. */
export async function readHostedPolicy(s:TenantSession,workspaceId:string):Promise<HostedDataPolicy> {
  const {rows}=await s.query<{version:number;allow_hosted_data:boolean;blocked:HostedBlock[];created_by:string;created_at:Date}>('SELECT version, allow_hosted_data, blocked, created_by, created_at FROM tess.hosted_data_policies WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY version DESC LIMIT 1',[s.tenantId,workspaceId]);
  const row=rows[0];if(!row)return {...EMPTY,blocked:[]};
  return {version:row.version,allowHostedData:row.allow_hosted_data,blocked:row.blocked,updatedBy:row.created_by,updatedAt:new Date(row.created_at).toISOString()};
}

/** Block set with direct query; read once by invocation by the source reader. */
/** `connector(id)`: external server (MCP) locked; with the general key turned off, every external server is locked. */
export interface HostedGuard {allowed:boolean;objectType(id:string):boolean;dataset(id:string):boolean;memory():boolean;connector(id:string):boolean}
export function guardOf(policy:HostedDataPolicy):HostedGuard {
  // General key turned off: everything goes back to restricted, as before DAT-196. Connected: worth the lock list.
  const keys=new Set(policy.blocked.map(keyOf)),off=!policy.allowHostedData;
  return {allowed:!off,objectType:id=>off||keys.has(`object-type:${id}`),dataset:id=>!off&&keys.has(`dataset:${id}`),memory:()=>off||keys.has('memory'),connector:id=>off||keys.has(`connector:${id}`)};
}

export function validateBody(body:unknown):{allowHostedData:boolean;blocked:HostedBlock[]} {
  if(!isValid('HostedDataPolicyRequest',body))throw invalid();
  const {allowHostedData,blocked}=body as {allowHostedData:boolean;blocked:HostedBlock[]};
  if(new Set(blocked.map(keyOf)).size!==blocked.length)throw invalid('body.blocked');
  return {allowHostedData,blocked};
}

/** Only admin (not delegate). Who is not: Denied refusal (the trail is confirmed by the caller, before launching the 403). */
export const isAdmin=(i:ResolvedIdentity)=>!i.delegate&&i.principal.groups.includes('admin');
export async function auditDenied(s:TenantSession,i:ResolvedIdentity,operation:string,requestId:string):Promise<void> {
  await record(s,{principal:i.principal,operation,resource:{kind:'project',id:i.principal.workspaceId},decision:'denied',policyVersion:NO_POLICY,requestId,payload:{reason:'admin_required'}});
}

/** Save the next version with If-Match (0 for a new record), idempotency, per-workspace serialization and an audit trail of before and after values. */
export async function writeHostedPolicy(s:TenantSession,i:ResolvedIdentity,body:unknown,expected:number,key:string,requestId:string):Promise<HostedDataPolicy> {
  const {allowHostedData,blocked}=validateBody(body),{principal}=i,ws=principal.workspaceId;
  const payloadDigest=digest({ws,expected,allowHostedData,blocked});
  const started=await beginIdempotent<HostedDataPolicy>(s,principal.subjectId,OPERATION,key,payloadDigest);
  if(started.replay)return started.replay;
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[`hosted-data-policy\n${s.tenantId}\n${ws}`]);
  const before=await readHostedPolicy(s,ws);
  if(before.version!==expected)throw new Refusal(409,'revision_conflict');
  try{await s.query('INSERT INTO tess.hosted_data_policies (tenant_id, workspace_id, version, allow_hosted_data, blocked, created_by) VALUES ($1,$2,$3,$4,$5::jsonb,$6)',[s.tenantId,ws,before.version+1,allowHostedData,JSON.stringify(blocked),principal.subjectId]);}
  catch(error){if((error as {code?:string}).code==='23505')throw new Refusal(409,'revision_conflict');throw error;}
  const after=await readHostedPolicy(s,ws);
  await record(s,{principal,operation:OPERATION,resource:{kind:'project',id:ws,version:`v${after.version}`},decision:'allowed',policyVersion:NO_POLICY,requestId,payload:{before:{allowHostedData:before.allowHostedData,blocked:before.blocked},after:{allowHostedData:after.allowHostedData,blocked:after.blocked},version:after.version}});
  await finishIdempotent(s,principal.subjectId,OPERATION,key,payloadDigest,after);
  return after;
}
