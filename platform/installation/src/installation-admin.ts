// Installation administrator role (DAT-179 T7; account design, DAT-166): awarded to those who completed the initial installation, with proof on the track.
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { defaultWorkspaceId } from '@datacube/identity';

export const firstAdminRequestId = 'installation-first-admin';

/** Grant the role (dempotent; non-reactivate who has been revoked). */
export async function recordInstallationAdmin(session: TenantSession, subjectId: string, grantedBy: string, origin: 'bootstrap' | 'grant', requestId: string): Promise<boolean> {
  const { rowCount } = await session.query('INSERT INTO fundacao.installation_admins (tenant_id,subject_id,origin,granted_by) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id,subject_id) DO NOTHING', [session.tenantId, subjectId, origin, grantedBy]);
  if (!rowCount) return false;
  await record(session, { principal: { tenantId: session.tenantId, workspaceId: defaultWorkspaceId, subjectId: grantedBy, subjectKind: grantedBy === 'installation-cli' ? 'service' : 'human', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() }, operation: 'installation.admin.grant', resource: { kind: 'installation', id: 'installation-admin', version: subjectId }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { subjectId, origin } });
  return true;
}

/**
 * * Old installations: the first administrator is who the trail proves (`identity.membership.grant` with the `installation-first-admin` request, subject equal to the target),
 * if it is still active human. Without single proof, or if there is already installation administrator, it promotes no one (no fallback by the `admin` group).
 */
export async function backfillInstallationAdmin(session: TenantSession): Promise<'granted' | 'exists' | 'no_proof'> {
  const existing = await session.query('SELECT 1 FROM fundacao.installation_admins WHERE tenant_id=$1 LIMIT 1', [session.tenantId]);
  if (existing.rows.length) return 'exists';
  const proof = await session.query<{ subject_id: string }>(
    `SELECT DISTINCT a.subject_id FROM fundacao.audit a
       JOIN fundacao.memberships m ON m.tenant_id=a.tenant_id AND m.subject_id=a.subject_id AND m.state='active' AND m.subject_kind='human'
      WHERE a.tenant_id=$1 AND a.operation='identity.membership.grant' AND a.request_id=$2 AND a.decision='allowed' AND a.resource_id=a.subject_id`,
    [session.tenantId, firstAdminRequestId]);
  if (proof.rows.length !== 1) return 'no_proof';
  await recordInstallationAdmin(session, proof.rows[0]!.subject_id, 'installation-cli', 'bootstrap', 'install-installation-admin');
  return 'granted';
}
