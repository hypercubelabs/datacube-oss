// Update the grants of the admin group of installations created before a fix (wheel in bootstrap of each `datacube up`).
// Only adds missing operations, publishing new version by the normal path (publishPolicy: immutable version + audit).
// It does not create admin or membership, does not play colunas/filtros/finalidade, and does nothing if it is already complete or without admin.
import type { TenantSession } from '@datacube/db';
import { publishPolicy } from '@datacube/policy';
import { adminKinds, adminOperations } from './first-admin.ts';

interface Row { policy_id: string; resource_kind: string; operations: string[]; allowed_columns: string[]; row_filter_digest: string | null; purpose: string | null }

export async function upgradeAdminPolicies(session: TenantSession): Promise<string[]> {
  await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-first-admin'))");
  const ids = adminKinds.map(kind => `installation-admin-${kind}`);
  const { rows } = await session.query<Row>(
    `SELECT policy_id, resource_kind, operations, allowed_columns, row_filter_digest, purpose
       FROM fundacao.effective_policies
      WHERE tenant_id = 'installation' AND workspace_id = 'default' AND policy_id = ANY($1::text[])
        AND subject_kind = 'group' AND subject_id = 'admin' AND resource_id IS NULL AND expires_at IS NULL`, [ids]);
  const actor = { tenantId: 'installation', workspaceId: 'default', subjectId: 'system-installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  const updated: string[] = [];
  // Installation with admin and new type (catalog and schema, DAT-55): publishes the missing rule, by the same way.
  if (rows.length) {
    // Revogada/expirada exists: the absence of active set does not allow re-create.
    const existing = await session.query<{ resource_kind: string }>(
      `SELECT resource_kind FROM fundacao.effective_policies WHERE tenant_id='installation' AND workspace_id='default'
        AND policy_id=ANY($1::text[])`, [ids]);
    const present = new Set(existing.rows.map(row => row.resource_kind));
    for (const kind of adminKinds.filter(candidate => !present.has(candidate))) {
      await publishPolicy(session, { actor, requestId: 'installation-admin-policy-upgrade' }, { policyId: `installation-admin-${kind}`, workspaceId: 'default', subject: { kind: 'group', id: 'admin' }, resource: { kind }, operations: adminOperations(kind) });
      updated.push(`installation-admin-${kind}`);
    }
  }
  for (const row of rows) {
    if (row.policy_id !== `installation-admin-${row.resource_kind}`) continue;
    const missing = adminOperations(row.resource_kind).filter(op => !row.operations.includes(op));
    if (!missing.length) continue;
    await publishPolicy(session, { actor, requestId: 'installation-admin-policy-upgrade' }, {
      policyId: row.policy_id, workspaceId: 'default', subject: { kind: 'group', id: 'admin' }, resource: { kind: row.resource_kind },
      operations: [...row.operations, ...missing], allowedColumns: row.allowed_columns, rowFilterDigest: row.row_filter_digest, purpose: row.purpose,
    });
    updated.push(row.policy_id);
  }
  return updated;
}
