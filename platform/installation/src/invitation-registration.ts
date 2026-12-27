import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
// Invitations use exactly BrowserStore local/Dex account; they do not create parallel session or IdP.
import { randomUUID, createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Database,TenantSession } from '@datacube/db';
import { grantMembership, identityWorkspace, identityWorkspaceLock } from '@datacube/identity';
import { record,NO_POLICY } from '@datacube/audit';
import type { DexAdmin } from './dex-admin.ts';
import { localSubject } from './dex-admin.ts';
import { AuthError } from './browser-store.ts';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const tenant='installation',ws='default';
type Invite={invitation_id:string;email:string;workspace_admin:boolean;created_by:string;created_purpose:string;account_subject_id:string|null;consumed_at:Date|null;live:boolean};
type Account={user_id:string;subject_id:string;provision_pending:boolean;pending_admin:boolean;migration_digest:string|null;resetting:boolean};
export function createInvitationRegistration(db:Database,dex:DexAdmin,policy?:DecideOptions){
 const tx=<T>(fn:(s:TenantSession)=>Promise<T>)=>db.withTenant(tenant,async s=>{await identityWorkspaceLock(s,ws);return fn(s);});
 const bound=async(s:TenantSession,browser:string)=>(await s.query<Invite>(`SELECT *,expires_at>clock_timestamp() AS live FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND browser_hash=$3 ORDER BY expires_at DESC LIMIT 1 FOR UPDATE`,[tenant,ws,hash(browser)])).rows[0];
 const issuer=async(s:TenantSession,r:Invite)=>{
  if(!policy)throw new AuthError(503,'unavailable');
  const m=(await s.query<{groups:string[]}>("SELECT groups FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND subject_kind='human' AND state='active' AND 'admin'=ANY(groups)",[tenant,ws,r.created_by])).rows[0];
  if(!m)throw new AuthError(403,'forbidden');
  // Same lock as the publisher: concurrent revocation happens before or after this entire concession.
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${tenant}\nmetastore`]);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${tenant}\n${ws}`]);
  for(const operation of ['read','write']){
   const identity={principal:{...actor(r),groups:m.groups},delegate:null,token:{jti:null,sid:null,fingerprint:'invitation-capability',expiresAt:Date.now()/1000+60}};
   const {decision}=await decideAndAudit(s,identity,{resource:{tenantId:tenant,workspaceId:ws,kind:'workspace-identity',id:ws,version:'1'},operation,purpose:r.created_purpose},{requestId:'invitation-registration'},policy);
   if(!decision.allow||decision.rowFilterDigest!==null)throw new AuthError(403,'forbidden');
  }
 };
 const actor=(r:Invite)=>({tenantId:tenant,workspaceId:ws,subjectId:r.created_by,subjectKind:'human' as const,groups:['admin'],purpose:r.created_purpose,sessionExpiresAt:new Date(Date.now()+60000).toISOString()});
 return {
  /** E-mail of the invitation still valid linked to this browser: the registration screen says it is an invitation and already brings e-mail. */
  async invitedEmail(browser:string):Promise<string|null>{return db.withTenant(tenant,async s=>{await identityWorkspace(s,ws);return (await s.query<{email:string}>('SELECT email FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND browser_hash=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp() ORDER BY expires_at DESC LIMIT 1',[tenant,ws,hash(browser)])).rows[0]?.email??null;});},
  async required(browser:string){return db.withTenant(tenant,async s=>{await identityWorkspace(s,ws);return !!(await s.query('SELECT 1 FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND browser_hash=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp()',[tenant,ws,hash(browser)])).rows.length;});},
  async bind(supplied:string,browser:string):Promise<boolean>{return tx(async s=>{
   const r=(await s.query<Invite & {browser_hash:string|null}>(`SELECT *,expires_at>clock_timestamp() AS live FROM fundacao.workspace_invitations WHERE tenant_id=$1 AND workspace_id=$2 AND token_hash=$3 FOR UPDATE`,[tenant,ws,hash(supplied)])).rows[0];
   if(!r)return false;
   if(!r.live||r.consumed_at)throw new AuthError(403,'forbidden');
   await issuer(s,r);
   const other=await bound(s,browser);if(other&&other.invitation_id!==r.invitation_id&&!other.consumed_at&&other.live)throw new AuthError(409,'already_configured');
   await s.query('UPDATE fundacao.workspace_invitations SET browser_hash=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND invitation_id=$3',[tenant,ws,r.invitation_id,hash(browser)]);
   return true;
  });},
  async setup(email:string,password:string,browser:string):Promise<boolean>{
   // Intent confirmed before creating in Dex: Lost response only reconciles our own ID.
   const invitation=await tx(async s=>{
    const r=await bound(s,browser);if(!r)return null;
    if(r.email!==email||(!r.consumed_at&&!r.live))throw new AuthError(403,'forbidden');
    await issuer(s,r);
    const a=(await s.query<Account>('SELECT * FROM fundacao.local_accounts WHERE tenant_id=$1 AND email=$2 FOR UPDATE',[tenant,email])).rows[0];
    if(a){if(!r.account_subject_id||r.account_subject_id!==a.subject_id||a.pending_admin||a.migration_digest||a.resetting||(!r.consumed_at&&!a.provision_pending))throw new AuthError(409,'already_configured');return r.invitation_id;}
    if(r.consumed_at||r.account_subject_id)throw new AuthError(409,'already_configured');
    if((await dex.list()).some(v=>v.email.toLowerCase()===email))throw new AuthError(409,'already_configured');
    const userId=randomUUID(),subject=localSubject(userId);
    await s.query('INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id,provision_pending) VALUES($1,$2,$3,$4,true)',[tenant,email,userId,subject]);
    await s.query('UPDATE fundacao.workspace_invitations SET account_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND invitation_id=$3',[tenant,ws,r.invitation_id,subject]);
    return r.invitation_id;
   });
   if(!invitation)return false;
   await tx(async s=>{
    const r=await bound(s,browser);if(!r||r.invitation_id!==invitation||r.email!==email||(!r.consumed_at&&!r.live))throw new AuthError(403,'forbidden');
    await issuer(s,r);
    const a=(await s.query<Account>('SELECT * FROM fundacao.local_accounts WHERE tenant_id=$1 AND email=$2 FOR UPDATE',[tenant,email])).rows[0];
    if(!a||a.subject_id!==r.account_subject_id||a.pending_admin||a.resetting||a.migration_digest)throw new AuthError(403,'forbidden');
    const found=(await dex.list()).find(v=>v.email.toLowerCase()===email);
    if(found&&found.userId!==a.user_id)throw new AuthError(409,'already_configured');
    if(r.consumed_at){if(a.provision_pending||!found||!await dex.verify(email,password))throw new AuthError(403,'forbidden');return;}
    if(!a.provision_pending)throw new AuthError(409,'already_configured');
    if(!found&&!await dex.create({email,username:email,userId:a.user_id,hash:Buffer.from(await bcrypt.hash(password,12))}))throw new AuthError(409,'already_configured');
    const confirmed=(await dex.list()).find(v=>v.email.toLowerCase()===email);
    if(!confirmed||confirmed.userId!==a.user_id||!await dex.verify(email,password))throw new AuthError(403,'forbidden');
    // Even if RPC is slow, it only grants if the capacity is still alive in the database.
    const consumed=await s.query(`UPDATE fundacao.workspace_invitations SET consumed_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND invitation_id=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING invitation_id`,[tenant,ws,invitation]);
    if(!consumed.rows.length)throw new AuthError(403,'forbidden');
    // SET-12: Temporary support invitation only goes with open concession; membership is born with the same deadline as it.
    const support=(await s.query<{grant_id:string;open:boolean;expires_at:Date}>('SELECT grant_id,ended_at IS NULL AND expires_at>clock_timestamp() AS open,expires_at FROM fundacao.workspace_support_access WHERE tenant_id=$1 AND workspace_id=$2 AND invitation_id=$3 FOR UPDATE',[tenant,ws,invitation])).rows[0];
    if(support&&!support.open)throw new AuthError(403,'forbidden');
    await grantMembership(s,{actor:actor(r),requestId:'invitation-registration'},{workspaceId:ws,subjectId:a.subject_id,subjectKind:'human',groups:r.workspace_admin?['admin','users']:['users'],expiresAt:support?.expires_at??null});
    if(support){
     await s.query('UPDATE fundacao.workspace_support_access SET subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND grant_id=$3',[tenant,ws,support.grant_id,a.subject_id]);
     await record(s,{principal:actor(r),operation:'identity.support-access.register',resource:{kind:'workspace-identity',id:support.grant_id},decision:'allowed',policyVersion:NO_POLICY,requestId:'invitation-registration',payload:{subjectId:a.subject_id,expiresAt:support.expires_at.toISOString()}});
    }
    await s.query('UPDATE fundacao.workspace_groups SET revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=ANY($3)',[tenant,ws,r.workspace_admin?['admin','users']:['users']]);
    await s.query('UPDATE fundacao.local_accounts SET provision_pending=false WHERE tenant_id=$1 AND email=$2',[tenant,email]);
    await record(s,{principal:actor(r),operation:'identity.invitation.consume',resource:{kind:'workspace-identity',id:invitation},decision:'allowed',policyVersion:NO_POLICY,requestId:'invitation-registration',payload:{subjectId:a.subject_id,workspaceAdmin:r.workspace_admin}});
   });
   return true;
  },
 };
}
