// Account roles (R5D, ACC-05), as in the reference (Account console › User management › Roles).
// In a local installation the account is the installation: "Account admin" is the installation administrator, stored only in
// fundacao.installation_admins (0063), the same source that releases Platform configuration. Nothing is copied.
// Marketplace admin is explicit in fundacao.marketplace_admins. Billing admin is unavailable until there are budget policies.
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { Refusal, assertValid } from '@datacube/contracts-ts';
import type { AccountRoleAssignment, AccountRoleList, AccountSummary, Principal } from '@datacube/contracts-ts';
import { hasInstallationAdminRole } from './platform-config.ts';

export const accountRoleNames = ['account_admin', 'marketplace_admin', 'billing_admin'] as const;
export type AccountRole = typeof accountRoleNames[number];
const unavailable: Record<'billing_admin', string> = {
  billing_admin: 'This installation has no budget policies. Budgets are managed in Usage › Budgets by workspace admins.',
};
const lastAdmin = 'An account needs at least one account admin. Make someone else an account admin first.';

/** Only the person, with her session: token, delegation and service account do not manage the account. */
function human(actor: Principal): void {
  if (actor.subjectKind !== 'human' || actor.delegatedSubjectId) throw new Refusal(403, 'forbidden');
}
async function guard(s: TenantSession, actor: Principal): Promise<void> {
  human(actor);
  if (!(await hasInstallationAdminRole(s, actor))) throw new Refusal(403, 'forbidden', [], { message: 'Only an account admin can manage account roles.' });
}
const lock = (s: TenantSession) => s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`account-roles\n${s.tenantId}`]);
type AdminRow = { subject_id: string; granted_by: string; granted_at: Date };
async function admins(s: TenantSession): Promise<AdminRow[]> {
  return (await s.query<AdminRow>('SELECT subject_id,granted_by,granted_at FROM fundacao.installation_admins WHERE tenant_id=$1 AND revoked_at IS NULL ORDER BY subject_id', [s.tenantId])).rows;
}
const assignment = (r: AdminRow): AccountRoleAssignment => assertValid<AccountRoleAssignment>('AccountRoleAssignment', { subjectId: r.subject_id, role: 'account_admin', grantedBy: r.granted_by, grantedAt: r.granted_at.toISOString() });
async function marketplaceAdmins(s: TenantSession): Promise<AdminRow[]> {
  return (await s.query<AdminRow>('SELECT subject_id,granted_by,granted_at FROM fundacao.marketplace_admins WHERE tenant_id=$1 AND revoked_at IS NULL ORDER BY subject_id', [s.tenantId])).rows;
}
const marketplaceAssignment = (r: AdminRow): AccountRoleAssignment => assertValid<AccountRoleAssignment>('AccountRoleAssignment', {subjectId:r.subject_id,role:'marketplace_admin',grantedBy:r.granted_by,grantedAt:r.granted_at.toISOString()});
/** Explicit role; delegated session, service account and Account admin without concession do not inherit it. */
export async function hasMarketplaceAdminRole(s: TenantSession, actor: Principal): Promise<boolean> {
  if(actor.subjectKind!=='human'||actor.delegatedSubjectId)return false;
  return (await s.query('SELECT 1 FROM fundacao.marketplace_admins WHERE tenant_id=$1 AND subject_id=$2 AND revoked_at IS NULL',[s.tenantId,actor.subjectId])).rows.length>0;
}
function check(role: string, subjectId: string): AccountRole {
  if (!(accountRoleNames as readonly string[]).includes(role)) throw new Refusal(404, 'not_found');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(subjectId)) throw new Refusal(404, 'not_found');
  if (role === 'billing_admin') throw new Refusal(422, 'capability_unsupported', [{ field: 'role', reason: 'unsupported' }], { message: unavailable.billing_admin });
  return role as AccountRole;
}

/** Who opens the console: the account and the account roles of the person himself (for the screen to know what to offer). */
export async function accountSummary(s: TenantSession, actor: Principal): Promise<AccountSummary> {
  human(actor);
  const roles:AccountRole[]=[];
  if(await hasInstallationAdminRole(s,actor))roles.push('account_admin');
  if(await hasMarketplaceAdminRole(s,actor))roles.push('marketplace_admin');
  return assertValid<AccountSummary>('AccountSummary', { accountId: s.tenantId, roles });
}

export async function listAccountRoles(s: TenantSession, actor: Principal): Promise<AccountRoleList> {
  await guard(s, actor);
  return roleList(s);
}
async function roleList(s: TenantSession): Promise<AccountRoleList> {
  return assertValid<AccountRoleList>('AccountRoleList', {
    roles: accountRoleNames.map(role => ({ role, assignable: role !== 'billing_admin', reason: role === 'billing_admin' ? unavailable.billing_admin : null })),
    items: [...(await admins(s)).map(assignment),...(await marketplaceAdmins(s)).map(marketplaceAssignment)],
  });
}

/** Grants the role to an active person of this installation. Repeating does not change anything (nor the date of the concession). */
export async function grantAccountRole(s: TenantSession, actor: Principal, requestId: string, role: string, subjectId: string): Promise<AccountRoleAssignment> {
  await guard(s, actor);
  check(role, subjectId);
  await lock(s);
  const member = await s.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND subject_id=$2 AND subject_kind='human' AND state='active' LIMIT 1", [s.tenantId, subjectId]);
  if (!member.rows.length) throw new Refusal(404, 'not_found');
  if(role==='marketplace_admin'){
    const changed=await s.query(`INSERT INTO fundacao.marketplace_admins(tenant_id,subject_id,granted_by) VALUES($1,$2,$3)
      ON CONFLICT(tenant_id,subject_id) DO UPDATE SET granted_by=EXCLUDED.granted_by,granted_at=clock_timestamp(),revoked_at=NULL WHERE fundacao.marketplace_admins.revoked_at IS NOT NULL`,[s.tenantId,subjectId,actor.subjectId]);
    if(changed.rowCount)await record(s,{principal:actor,operation:'fundacao.account-role.grant',resource:{kind:'installation',id:'account-roles',version:subjectId},decision:'allowed',policyVersion:NO_POLICY,requestId,payload:{role,subjectId}});
    return marketplaceAssignment((await marketplaceAdmins(s)).find(r=>r.subject_id===subjectId)!);
  }
  const changed = await s.query(`INSERT INTO fundacao.installation_admins (tenant_id,subject_id,origin,granted_by) VALUES ($1,$2,'grant',$3)
    ON CONFLICT (tenant_id,subject_id) DO UPDATE SET origin='grant',granted_by=EXCLUDED.granted_by,granted_at=clock_timestamp(),revoked_at=NULL WHERE fundacao.installation_admins.revoked_at IS NOT NULL`, [s.tenantId, subjectId, actor.subjectId]);
  if (changed.rowCount) await record(s, { principal: actor, operation: 'fundacao.account-role.grant', resource: { kind: 'installation', id: 'account-roles', version: subjectId }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { role, subjectId } });
  return assignment((await admins(s)).find(r => r.subject_id === subjectId)!);
}

/** Take the role. The last active administrator stays: the account never gets without the one managing it. */
export async function revokeAccountRole(s: TenantSession, actor: Principal, requestId: string, role: string, subjectId: string): Promise<AccountRoleList> {
  await guard(s, actor);
  check(role, subjectId);
  await lock(s);
  if(role==='marketplace_admin'){
    const changed=await s.query('UPDATE fundacao.marketplace_admins SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND subject_id=$2 AND revoked_at IS NULL',[s.tenantId,subjectId]);
    if(!changed.rowCount)throw new Refusal(404,'not_found');
    await record(s,{principal:actor,operation:'fundacao.account-role.revoke',resource:{kind:'installation',id:'account-roles',version:subjectId},decision:'allowed',policyVersion:NO_POLICY,requestId,payload:{role,subjectId}});
    return roleList(s);
  }
  const current = await admins(s);
  if (!current.some(r => r.subject_id === subjectId)) throw new Refusal(404, 'not_found');
  if (current.length <= 1) throw new Refusal(409, 'invalid_transition', [{ field: 'subjectId', reason: 'conflict' }], { message: lastAdmin });
  await s.query('UPDATE fundacao.installation_admins SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND subject_id=$2 AND revoked_at IS NULL', [s.tenantId, subjectId]);
  await record(s, { principal: actor, operation: 'fundacao.account-role.revoke', resource: { kind: 'installation', id: 'account-roles', version: subjectId }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { role, subjectId } });
  // Whoever took their own role no longer reads the list through the gate; the answer is the list right after the change.
  return roleList(s);
}
