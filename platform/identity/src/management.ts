import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import { idPattern } from '@datacube/db';
import { record, NO_POLICY } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Principal, WorkspaceSupportAccess, WorkspaceSupportAccessGrant, WorkspaceSupportAccessEnable, WorkspaceUser, WorkspaceGroup, WorkspaceInvitation, WorkspaceInvitationSummary, WorkspaceUserChange, WorkspaceInvitationCreate, WorkspaceGroupCreate } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from './service.ts';
import { findMemberships, grantMembership, revokeMembership } from './memberships.ts';

export async function identityWorkspace(s: TenantSession, workspace: string) {
 if (!idPattern.test(workspace)) throw new Refusal(400,'invalid_schema');
 await s.query("SELECT set_config('app.identity_workspace',$1,true)",[workspace]);
}
export async function identityWorkspaceLock(s: TenantSession, workspace: string) {
 await identityWorkspace(s,workspace);
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`identity\n${s.tenantId}\n${workspace}`]);
 await sweepExpiredMemberships(s,workspace);
}
/** SET-12: members with expired deadline (temporary access to support) have been revoked and audited. Reading already treats them as revoked; this aligns direct queries. */
async function sweepExpiredMemberships(s: TenantSession, workspace: string) {
 const rows=(await s.query<{subject_id:string;revision:number}>("UPDATE fundacao.memberships SET state='revoked',revoked_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND state='active' AND expires_at IS NOT NULL AND expires_at<=clock_timestamp() RETURNING subject_id,revision",[s.tenantId,workspace])).rows;
 for(const r of rows){
  await s.query('UPDATE fundacao.local_accounts SET last_workspace=NULL WHERE tenant_id=$1 AND subject_id=$2 AND last_workspace=$3',[s.tenantId,r.subject_id,workspace]);
  await record(s,{principal:systemActor(s,workspace),operation:'identity.membership.expire',resource:{kind:'membership',id:r.subject_id},decision:'allowed',policyVersion:NO_POLICY,requestId:'support-access-expiry',payload:{workspaceId:workspace,revision:r.revision}});
 }
}
const systemActor=(s:TenantSession,workspace:string):Principal=>({tenantId:s.tenantId,workspaceId:workspace,subjectId:'system-expiry',subjectKind:'service',groups:[],purpose:'bootstrap',sessionExpiresAt:new Date(Date.now()+60_000).toISOString()});
export const identityEtag = (value: unknown) => `"${digest(value).slice(7)}"`;
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const fail = () => new Refusal(404,'not_found');
const reserved = (id: string) => ['admin','users'].includes(id);
const checkId = (id: string) => { if (!idPattern.test(id)) throw new Refusal(400,'invalid_schema'); };
export interface IdentityManagementOptions {
 signingKey: string | Buffer | Uint8Array;
 origin?: string;
 authorize: (session: TenantSession, identity: ResolvedIdentity, operation: 'read'|'write', requestId: string) => Promise<string | null>;
}
type Context = {requestId:string};
type Page = {q?:string;limit?:number;cursor?:string};
type GroupRow = {group_id:string;name:string;created_by:string;revision:number;deleted:boolean;member_count:string};
type InviteRow = {invitation_id:string;email:string;workspace_admin:boolean;created_by:string;expires_at:Date;revision:number;token_hash:string;consumed_at:Date|null};
export function createIdentityManagement(options: IdentityManagementOptions) {
 const mac = (v: unknown) => createHmac('sha256',options.signingKey).update('datacube/identity-management/v1\n').update(JSON.stringify(v)).digest('base64url');
 const token = (s:TenantSession,ws:string,r:InviteRow) => mac(['invite',s.tenantId,ws,r.invitation_id,r.email,r.created_by]);
 async function fresh(s:TenantSession,i:ResolvedIdentity,ctx:Context,write:boolean,owner?:string) {
  const p=i.principal; if(p.tenantId!==s.tenantId||i.delegate||p.delegatedSubjectId||p.subjectKind!=='human') throw fail();
  await identityWorkspaceLock(s,p.workspaceId);
  const m=(await findMemberships(s,p.subjectId,p.workspaceId))[0];
  if(!m||m.state!=='active'||m.subjectKind!=='human') throw fail();
  const current={...i,principal:{...p,groups:m.groups}};
  const admin=m.groups.includes('admin');
  const readable=admin?await options.authorize(s,current,'read',ctx.requestId):null;
  if(!readable){
   // Owner retains only group metadata. This never authorizes member directory.
   if(!write&&owner===p.subjectId)return {identity:current,policy:'owner',revision:m.revision,admin:false};
   throw fail();
  }
  const policy=write?await options.authorize(s,current,'write',ctx.requestId):readable;
  if(!policy)throw fail();
  return {identity:current,policy,revision:m.revision,admin};
 }
 async function audit(s:TenantSession,i:ResolvedIdentity,ctx:Context,operation:string,id:string,payload:unknown) {
  await record(s,{principal:i.principal,operation:`identity.${operation}`,resource:{kind:'workspace-identity',id},decision:'allowed',policyVersion:NO_POLICY,requestId:ctx.requestId,payload});
 }
 async function users(s:TenantSession,ws:string,id?:string):Promise<WorkspaceUser[]> {
  // DAT-272: mfaEnabled is the second factor of the local account (active fundacao.local_mfa); null when the person does not have local account.
  const rows=(await s.query<{subject_id:string;email:string|null;state:string;groups:string[];revision:number;mfa:boolean|null}>(`SELECT m.subject_id,a.email,m.state,m.groups,m.revision,
    CASE WHEN a.subject_id IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM fundacao.local_mfa f WHERE f.tenant_id=a.tenant_id AND f.subject_id=a.subject_id AND f.state='active') END AS mfa
    FROM fundacao.memberships m LEFT JOIN fundacao.local_accounts a ON a.tenant_id=m.tenant_id AND a.subject_id=m.subject_id WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.subject_kind='human' AND ($3::text IS NULL OR m.subject_id=$3) ORDER BY m.subject_id`,[s.tenantId,ws,id??null])).rows;
  return rows.map(r=>{const v={id:r.subject_id,email:r.email,displayName:r.email??r.subject_id,active:r.state==='active',workspaceAdmin:r.groups.includes('admin'),groups:r.groups,revision:r.revision,mfaEnabled:r.mfa};return assertValid('WorkspaceUser',{...v,etag:identityEtag(v)});});
 }
 async function groups(s:TenantSession,ws:string,id?:string):Promise<WorkspaceGroup[]> {
  const rows=(await s.query<GroupRow>(`SELECT g.*,(SELECT count(*) FROM fundacao.memberships m WHERE m.tenant_id=g.tenant_id AND m.workspace_id=g.workspace_id AND m.subject_kind='human' AND g.group_id=ANY(m.groups)) AS member_count FROM fundacao.workspace_groups g WHERE g.tenant_id=$1 AND g.workspace_id=$2 AND ($3::text IS NULL OR g.group_id=$3) ORDER BY g.group_id`,[s.tenantId,ws,id??null])).rows;
  return rows.map(r=>{const v={id:r.group_id,name:r.name,reserved:reserved(r.group_id),createdBy:r.created_by,revision:r.revision,memberCount:Number(r.member_count),deleted:r.deleted};return assertValid('WorkspaceGroup',{...v,etag:identityEtag(v)});});
 }
 function page<T extends {id:string}>(items:T[],query:Page,binding:unknown) {
  const q=query.q??'',limit=query.limit??100;
  if(q.length>128||/[\u0000-\u001f\u007f]/.test(q)||!Number.isInteger(limit)||limit<1||limit>100) throw new Refusal(400,'invalid_schema');
  items.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const bind=hash(JSON.stringify([binding,q,limit,digest(items)])); let after='';
  if(query.cursor){try{const [encoded,sig]=query.cursor.split('.');const expected=mac(['cursor',encoded]);if(!sig||sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))throw Error();const data=JSON.parse(Buffer.from(encoded!,'base64url').toString());if(data.bind!==bind||data.exp<Date.now()||typeof data.after!=='string')throw Error();after=data.after;}catch{throw new Refusal(400,'invalid_schema');}}
  const found=items.filter(v=>v.id>after),slice=found.slice(0,limit);
  const encoded=Buffer.from(JSON.stringify({bind,after:slice.at(-1)?.id,exp:Date.now()+900000})).toString('base64url');
  return {items:slice,nextCursor:found.length>limit?`${encoded}.${mac(['cursor',encoded])}`:null};
 }
 async function command<T>(s:TenantSession,i:ResolvedIdentity,ctx:Context,op:string,key:string,body:unknown,run:()=>Promise<T>):Promise<T> {
  if(!key||key.length>128||/[\u0000-\u001f\u007f]/.test(key))throw new Refusal(400,'invalid_schema');
  await fresh(s,i,ctx,true); const p=i.principal,operation=`identity.${hash(`${p.workspaceId}\n${op}`)}`,pd=digest(body);
  const receipt=(await s.query<{payload_digest:string;receipt:{result:T};fresh:boolean}>(`SELECT payload_digest,receipt,expires_at>clock_timestamp() AS fresh FROM fundacao.idempotency WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4`,[s.tenantId,p.subjectId,operation,key])).rows[0];
  if(receipt?.fresh){if(receipt.payload_digest!==pd)throw new Refusal(409,'idempotency_conflict');return receipt.receipt.result;}
  const result=await run();
  // The role app can only SELECT/INSERT/DELETE (0001_fundacao.sql:183), like permissions.ts.
  // Live receipt returned above. Renew only expired, in the same transaction/lock of writing;
  // If INSERT/auditoria/COMMIT fails, the previous receipt and operation are restored together.
  if(receipt) await s.query('DELETE FROM fundacao.idempotency WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4 AND expires_at<=clock_timestamp()',[s.tenantId,p.subjectId,operation,key]);
  await s.query(`INSERT INTO fundacao.idempotency(tenant_id,subject_id,operation,key,payload_digest,receipt,expires_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '24 hours')`,[s.tenantId,p.subjectId,operation,key,pd,JSON.stringify({result})]);
  return result;
 }
 function match(g:{etag:string},expected:string){if(!/^"[a-f0-9]{64}"$/.test(expected??''))throw new Refusal(400,'invalid_schema');if(g.etag!==expected)throw new Refusal(409,'revision_conflict');}
 async function changeUser(s:TenantSession,i:ResolvedIdentity,ctx:Context,id:string,body:WorkspaceUserChange) {
  const ws=i.principal.workspaceId,u=(await users(s,ws,id))[0];if(!u)throw fail();
  const active=body.active??u.active,admin=body.workspaceAdmin??u.workspaceAdmin;
  if(u.active&&u.workspaceAdmin&&(!active||!admin)){
   const count=(await s.query<{n:string}>(`SELECT count(*) AS n FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='human' AND state='active' AND 'admin'=ANY(groups) AND expires_at IS NULL`,[s.tenantId,ws])).rows[0]!;
   if(Number(count.n)<=1)throw new Refusal(409,'invalid_transition');
  }
  // SET-12: membership of the (with deadline) offline or expired support does not return by reactivation; only a new (grantMembership) concession returns access.
  if(active&&!u.active&&(await s.query('SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND expires_at IS NOT NULL',[s.tenantId,ws,id])).rows.length)throw new Refusal(409,'invalid_transition');
  const next=[...new Set([...u.groups.filter(g=>g!=='admin'),'users',...(admin?['admin']:[])])].sort();
  await s.query(`UPDATE fundacao.memberships SET groups=$4,state=$5,revoked_at=CASE WHEN $5='revoked' THEN clock_timestamp() ELSE NULL END,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3`,[s.tenantId,ws,id,next,active?'active':'revoked']);
  if(admin!==u.workspaceAdmin)await s.query("UPDATE fundacao.workspace_groups SET revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND group_id='admin'",[s.tenantId,ws]);
  await audit(s,i,ctx,'user.change',id,{active,workspaceAdmin:admin});return (await users(s,ws,id))[0]!;
 }

 // SET-12: Temporary access to Hypercube Labs support. A workspace open concession; expired deadline ends itself.
 type GrantRow={grant_id:string;email:string;workspace_admin:boolean;invitation_id:string|null;subject_id:string|null;granted_by:string;granted_at:Date;expires_at:Date};
 const supportOff={enabled:false,email:null,workspaceAdmin:false,registered:false,grantedBy:null,grantedAt:null,expiresAt:null};
 const supportView=(r:GrantRow|undefined):WorkspaceSupportAccess=>assertValid<WorkspaceSupportAccess>('WorkspaceSupportAccess',r?{enabled:true,email:r.email,workspaceAdmin:r.workspace_admin,registered:r.subject_id!==null,grantedBy:r.granted_by,grantedAt:r.granted_at.toISOString(),expiresAt:r.expires_at.toISOString()}:supportOff);
 async function closeExpiredGrants(s:TenantSession,ws:string){
  const rows=(await s.query<{grant_id:string}>("UPDATE fundacao.workspace_support_access SET ended_at=expires_at,end_reason='expired' WHERE tenant_id=$1 AND workspace_id=$2 AND ended_at IS NULL AND expires_at<=clock_timestamp() RETURNING grant_id",[s.tenantId,ws])).rows;
  for(const r of rows)await record(s,{principal:systemActor(s,ws),operation:'identity.support-access.expire',resource:{kind:'workspace-identity',id:r.grant_id},decision:'allowed',policyVersion:NO_POLICY,requestId:'support-access-expiry',payload:{grantId:r.grant_id}});
 }
 const openGrant=async(s:TenantSession,ws:string)=>(await s.query<GrantRow>('SELECT * FROM fundacao.workspace_support_access WHERE tenant_id=$1 AND workspace_id=$2 AND ended_at IS NULL FOR UPDATE',[s.tenantId,ws])).rows[0];
 return {
  async listUsers(s:TenantSession,i:ResolvedIdentity,query:Page,ctx:Context){const auth=await fresh(s,i,ctx,false);const q=(query.q??'').toLowerCase();return page((await users(s,i.principal.workspaceId)).filter(u=>u.displayName.toLowerCase().includes(q)||u.id.toLowerCase().includes(q)),query,[i.principal,'users',auth.policy,auth.revision]);},
  async patchUser(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:string,key:string,ctx:Context){checkId(id);if(!isValid('WorkspaceUserChange',body))throw new Refusal(400,'invalid_schema');return command(s,i,ctx,`user:${id}`,key,{body,expected},async()=>{const u=(await users(s,i.principal.workspaceId,id))[0];if(!u)throw fail();match(u,expected);return changeUser(s,i,ctx,id,body as WorkspaceUserChange);});},
  /**
   * * DAT-272: The workspace administrator resets another person's MFA (lost cell phone and recovery codes), as the exception of MFA that the
   * administrator grants in the reference. In the local account this deletes the factor, recovery codes and tokens marked as checked: the person
   * enters only with the password and re-registers the application in Manage MFA. The account itself does not pass through here (disconnect asks
   * for a code), and the result stays in audit (identity.user.mfa.reset), with nothing of the secret.
   */
  async resetMfa(s:TenantSession,i:ResolvedIdentity,id:string,expected:string,key:string,ctx:Context){checkId(id);return command(s,i,ctx,`user.mfa.reset:${id}`,key,{expected},async()=>{
   const ws=i.principal.workspaceId,u=(await users(s,ws,id))[0];if(!u)throw fail();match(u,expected);
   if(id===i.principal.subjectId)throw new Refusal(403,'forbidden');
   if(u.mfaEnabled!==true)throw new Refusal(409,'invalid_transition');
   await s.query('DELETE FROM fundacao.local_mfa WHERE tenant_id=$1 AND subject_id=$2',[s.tenantId,id]);
   await s.query('DELETE FROM fundacao.mfa_verified_tokens WHERE tenant_id=$1 AND subject_id=$2',[s.tenantId,id]);
   await audit(s,i,ctx,'user.mfa.reset',id,{factor:'totp'});
   return (await users(s,ws,id))[0]!;
  });},
  async listGroups(s:TenantSession,i:ResolvedIdentity,query:Page,ctx:Context){const auth=await fresh(s,i,ctx,false,i.principal.subjectId);const q=(query.q??'').toLowerCase();return page((await groups(s,i.principal.workspaceId)).filter(g=>!g.deleted&&(auth.admin||!g.reserved&&g.createdBy===i.principal.subjectId)&&g.name.toLowerCase().includes(q)),query,[i.principal,'groups',auth.policy,auth.revision]);},
  async getGroup(s:TenantSession,i:ResolvedIdentity,id:string,query:Page,ctx:Context){checkId(id);await identityWorkspaceLock(s,i.principal.workspaceId);const g=(await groups(s,i.principal.workspaceId,id))[0];const auth=await fresh(s,i,ctx,false,g&&!g.reserved?g.createdBy:undefined);if(!g||g.deleted)throw fail();if(auth.policy==='owner')return {group:g,members:[],nextCursor:null};const p=page((await users(s,i.principal.workspaceId)).filter(u=>u.groups.includes(id)&&u.displayName.toLowerCase().includes((query.q??'').toLowerCase())),query,[i.principal,id,g.revision,auth.policy,auth.revision]);return {group:g,members:p.items,nextCursor:p.nextCursor};},
  async createGroup(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,ctx:Context){if(!isValid('WorkspaceGroupCreate',body))throw new Refusal(400,'invalid_schema');const name=(body as WorkspaceGroupCreate).name.trim();if(!name||reserved(name.toLowerCase()))throw new Refusal(400,'invalid_schema');return command(s,i,ctx,'group.create',key,{name},async()=>{const ws=i.principal.workspaceId;if((await s.query('SELECT 1 FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND lower(name)=lower($3) AND NOT deleted',[s.tenantId,ws,name])).rows.length)throw new Refusal(409,'revision_conflict');const id=randomUUID();await s.query('INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES($1,$2,$3,$4,$5)',[s.tenantId,ws,id,name,i.principal.subjectId]);await audit(s,i,ctx,'group.create',id,{name});return (await groups(s,ws,id))[0]!;});},
  async deleteGroup(s:TenantSession,i:ResolvedIdentity,id:string,expected:string,key:string,ctx:Context){checkId(id);return command(s,i,ctx,`group.delete:${id}`,key,{expected},async()=>{const ws=i.principal.workspaceId,g=(await groups(s,ws,id))[0];if(!g||g.deleted)throw fail();match(g,expected);if(reserved(id))throw new Refusal(403,'forbidden');await s.query('UPDATE fundacao.memberships SET groups=array_remove(groups,$3),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND $3=ANY(groups)',[s.tenantId,ws,id]);await s.query('UPDATE fundacao.workspace_groups SET deleted=true,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=$3',[s.tenantId,ws,id]);await audit(s,i,ctx,'group.delete',id,{});return (await groups(s,ws,id))[0]!;});},
  async member(s:TenantSession,i:ResolvedIdentity,id:string,subjectId:string,add:boolean,expected:string,key:string,ctx:Context){checkId(id);checkId(subjectId);return command(s,i,ctx,`group.member:${id}:${subjectId}:${add}`,key,{expected},async()=>{const ws=i.principal.workspaceId,g=(await groups(s,ws,id))[0],u=(await users(s,ws,subjectId))[0];if(!g||g.deleted||!u)throw fail();match(g,expected);if(id==='users'&&!add)throw new Refusal(403,'forbidden');if(id==='admin'){await changeUser(s,i,ctx,subjectId,{workspaceAdmin:add});}else if(u.groups.includes(id)!==add){await s.query(`UPDATE fundacao.memberships SET groups=$4,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3`,[s.tenantId,ws,subjectId,add?[...u.groups,id].sort():u.groups.filter(v=>v!==id)]);await s.query('UPDATE fundacao.workspace_groups SET revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=$3',[s.tenantId,ws,id]);await audit(s,i,ctx,'group.member',id,{subjectId,add});}return (await groups(s,ws,id))[0]!;});},
  // Invitations not yet accepted and within the deadline, for the user list (the guest user appears in the list as soon as it is added, as in the reference).
  // Same read of the user list (human admin and workspace-identity policy). The invitation link does not come out here.
  async listInvitations(s:TenantSession,i:ResolvedIdentity,query:Page,ctx:Context){
   const auth=await fresh(s,i,ctx,false);const ws=i.principal.workspaceId,q=(query.q??'').toLowerCase();
   const rows=(await s.query<InviteRow>('SELECT * FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND consumed_at IS NULL AND expires_at>clock_timestamp() ORDER BY invitation_id',[s.tenantId,ws])).rows;
   const items=rows.filter(r=>r.email.toLowerCase().includes(q)).map(r=>{const v={id:r.invitation_id,email:r.email,workspaceAdmin:r.workspace_admin,createdBy:r.created_by,expiresAt:r.expires_at.toISOString(),revision:r.revision};return assertValid<WorkspaceInvitationSummary>('WorkspaceInvitationSummary',{...v,etag:identityEtag(v)});});
   return page(items,query,[i.principal,'invitations',auth.policy,auth.revision]);
  },
  async invite(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,ctx:Context):Promise<WorkspaceInvitation>{
   if(!isValid('WorkspaceInvitationCreate',body))throw new Refusal(400,'invalid_schema');const b=body as WorkspaceInvitationCreate,ws=i.principal.workspaceId,email=b.email.toLowerCase();
   if(s.tenantId!=='installation'||ws!=='default'||!options.origin)throw new Refusal(422,'capability_unsupported');
   const origin=new URL(options.origin);if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||origin.pathname!=='/'||origin.search||origin.hash)throw new Refusal(503,'dependency_unavailable');
   const id=await command(s,i,ctx,'invitation.create',key,{...b,email},async()=>{
    if((await s.query('SELECT 1 FROM fundacao.local_accounts WHERE tenant_id=$1 AND email=$2',[s.tenantId,email])).rows.length||(await s.query('SELECT 1 FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND email=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp()',[s.tenantId,ws,email])).rows.length)throw new Refusal(409,'invalid_transition');
    const id=randomUUID(),r={invitation_id:id,email,created_by:i.principal.subjectId} as InviteRow;
    await s.query(`INSERT INTO fundacao.workspace_invitations(tenant_id,workspace_id,invitation_id,email,token_hash,workspace_admin,created_by,created_purpose,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$9,clock_timestamp()+$8*interval '1 hour')`,[s.tenantId,ws,id,email,hash(token(s,ws,r)),b.workspaceAdmin??false,i.principal.subjectId,b.expiresInHours??24,i.principal.purpose]);
    await audit(s,i,ctx,'invitation.create',id,{workspaceAdmin:b.workspaceAdmin??false});return id;
   });
   const r=(await s.query<InviteRow>('SELECT * FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND invitation_id=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp()',[s.tenantId,ws,id])).rows[0];if(!r)throw new Refusal(409,'invalid_transition');const secret=token(s,ws,r);if(hash(secret)!==r.token_hash)throw new Refusal(409,'invalid_transition');
   const v={id:r.invitation_id,email:r.email,workspaceAdmin:r.workspace_admin,createdBy:r.created_by,expiresAt:r.expires_at.toISOString(),revision:r.revision};return assertValid('WorkspaceInvitation',{...v,etag:identityEtag(v),registrationUrl:`${origin.origin}/#setup=${secret}`});
  },

  async supportAccess(s:TenantSession,i:ResolvedIdentity,ctx:Context):Promise<WorkspaceSupportAccess>{
   await fresh(s,i,ctx,false);const ws=i.principal.workspaceId;await closeExpiredGrants(s,ws);return supportView(await openGrant(s,ws));
  },
  async enableSupportAccess(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,ctx:Context):Promise<WorkspaceSupportAccessGrant>{
   if(!isValid('WorkspaceSupportAccessEnable',body))throw new Refusal(400,'invalid_schema');const b=body as WorkspaceSupportAccessEnable,ws=i.principal.workspaceId,email=b.email.toLowerCase(),admin=b.workspaceAdmin??false;
   if(s.tenantId!=='installation'||ws!=='default'||!options.origin)throw new Refusal(422,'capability_unsupported');
   const origin=new URL(options.origin);if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||origin.pathname!=='/'||origin.search||origin.hash)throw new Refusal(503,'dependency_unavailable');
   const grantId=await command(s,i,ctx,'support.enable',key,{...b,email,workspaceAdmin:admin},async()=>{
    await closeExpiredGrants(s,ws);
    if(await openGrant(s,ws))throw new Refusal(409,'invalid_transition');
    const id=randomUUID(),expires=(await s.query<{e:Date}>("SELECT clock_timestamp()+$1*interval '1 hour' AS e",[b.durationDays*24])).rows[0]!.e;
    const groupsOf=admin?['admin','users']:['users'];let invitationId:string|null=null,subject:string|null=null;
    const account=(await s.query<{subject_id:string}>('SELECT subject_id FROM fundacao.local_accounts WHERE tenant_id=$1 AND email=$2',[s.tenantId,email])).rows[0];
    if(account){
     // Only those who have been a supportive person return without new registration; someone else's account is not taken.
     if(!(await s.query('SELECT 1 FROM fundacao.workspace_support_access WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[s.tenantId,ws,account.subject_id])).rows.length)throw new Refusal(409,'invalid_transition');
     if((await s.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND state='active' AND expires_at IS NULL",[s.tenantId,ws,account.subject_id])).rows.length)throw new Refusal(409,'invalid_transition');
     subject=account.subject_id;
     await grantMembership(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:ws,subjectId:subject,subjectKind:'human',groups:groupsOf,expiresAt:expires});
     await s.query('UPDATE fundacao.workspace_groups SET revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=ANY($3)',[s.tenantId,ws,groupsOf]);
    }else{
     if((await s.query('SELECT 1 FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND email=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp()',[s.tenantId,ws,email])).rows.length)throw new Refusal(409,'invalid_transition');
     invitationId=randomUUID();
     await s.query('INSERT INTO fundacao.workspace_invitations(tenant_id,workspace_id,invitation_id,email,token_hash,workspace_admin,created_by,created_purpose,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[s.tenantId,ws,invitationId,email,hash(token(s,ws,{invitation_id:invitationId,email,created_by:i.principal.subjectId} as InviteRow)),admin,i.principal.subjectId,i.principal.purpose,expires]);
    }
    await s.query('INSERT INTO fundacao.workspace_support_access(tenant_id,workspace_id,grant_id,email,workspace_admin,invitation_id,subject_id,granted_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[s.tenantId,ws,id,email,admin,invitationId,subject,i.principal.subjectId,expires]);
    await audit(s,i,ctx,'support-access.enable',id,{email,workspaceAdmin:admin,expiresAt:expires.toISOString(),durationDays:b.durationDays});
    return id;
   });
   const r=(await s.query<GrantRow>('SELECT * FROM fundacao.workspace_support_access WHERE tenant_id=$1 AND workspace_id=$2 AND grant_id=$3',[s.tenantId,ws,grantId])).rows[0];if(!r)throw new Refusal(409,'invalid_transition');
   let registrationUrl:string|null=null;
   if(r.invitation_id&&!r.subject_id){
    const inv=(await s.query<InviteRow>('SELECT * FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND invitation_id=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp()',[s.tenantId,ws,r.invitation_id])).rows[0];
    if(inv){const secret=token(s,ws,inv);if(hash(secret)!==inv.token_hash)throw new Refusal(409,'invalid_transition');registrationUrl=`${origin.origin}/#setup=${secret}`;}
   }
   return assertValid<WorkspaceSupportAccessGrant>('WorkspaceSupportAccessGrant',{...supportView(r),registrationUrl});
  },
  async disableSupportAccess(s:TenantSession,i:ResolvedIdentity,key:string,ctx:Context):Promise<WorkspaceSupportAccess>{
   const ws=i.principal.workspaceId;
   return command(s,i,ctx,'support.disable',key,{},async()=>{
    await closeExpiredGrants(s,ws);const g=await openGrant(s,ws);if(!g)return supportView(undefined);
    if(g.invitation_id)await s.query('UPDATE fundacao.workspace_invitations SET expires_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND invitation_id=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp()',[s.tenantId,ws,g.invitation_id]);
    if(g.subject_id)await revokeMembership(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:ws,subjectId:g.subject_id});
    if(g.subject_id)await s.query('UPDATE fundacao.memberships SET expires_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND expires_at IS NOT NULL',[s.tenantId,ws,g.subject_id]);
    await s.query("UPDATE fundacao.workspace_support_access SET ended_at=clock_timestamp(),ended_by=$4,end_reason='disabled' WHERE tenant_id=$1 AND workspace_id=$2 AND grant_id=$3",[s.tenantId,ws,g.grant_id,i.principal.subjectId]);
    await audit(s,i,ctx,'support-access.disable',g.grant_id,{email:g.email});
    return supportView(undefined);
   });
  },
 };
}
