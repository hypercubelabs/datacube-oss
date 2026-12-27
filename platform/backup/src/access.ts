// Revoke access removed since the backup (DAT-324). Restoring a database also restores former users, revoked tokens
// and obsolete permissions. The source installation exports its current access state in ledger.meta.json alongside the
// deletion ledger, outside the backup. Before admitting traffic, remove access that no longer exists at the source.
// Do not replay new grants. The only exception is a newer version of an existing policy, since restrictions on time,
// operations or columns are recorded by appending policy versions. Never grant more access than the source allows.
import { accessSql } from './access-sql.ts';
import type { Queryable } from './restore.ts';

export { accessSql };

type Row = Record<string, unknown>;
export const accessSections = ['memberships', 'policies', 'revocations', 'installationAdmins', 'marketplaceAdmins', 'invitations', 'bootstrapTokens', 'credentials', 'groupNesting', 'markingMembers', 'grantPolicies', 'shareRecipients', 'shareActivations', 'shareAssignments', 'shareGrants', 'shareBindings', 'marketplaceAccess'] as const;
export type AccessSection = typeof accessSections[number];
/** What was worth in the source, per table. `null`: the table did not exist in the exported database, so there is nothing to compare. */
export type AccessState = { version: 1 } & Record<AccessSection, Row[] | null>;
/** How many lines each section changed in the restored database. */
export type AccessResult = Record<AccessSection | 'membershipLimits' | 'sessions', number>;

/** Checks the format: every section needs to be there (list or null). Outside of this returns null, and the restore is not open as if the state were up to date. */
export function parseAccess(value: unknown): AccessState | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const state = value as Record<string, unknown>;
  if (state.version !== 1) return null;
  const ok = accessSections.every(name => {
    const rows = state[name];
    return rows === null || (Array.isArray(rows) && rows.every(row => typeof row === 'object' && row !== null && !Array.isArray(row) && typeof (row as Row).tenant_id === 'string'));
  });
  return ok ? (state as unknown as AccessState) : null;
}

/** Reads the status of a database access, with the same SQL as the backup tool. */
export async function readAccess(db: Queryable): Promise<AccessState> {
  const results = await db.query(accessSql) as unknown as { rows: { access: string }[] }[];
  const state = parseAccess(JSON.parse(results.at(-1)!.rows[0]!.access));
  if (state === null) throw new Error('Access status out of format');
  return state;
}

interface Rule {
  table: string;
  keys: string[];
  /** Which counts as worth in the restored database (about alias `t`). */
  live: string;
  /** As the line ceases to be valid; null erases the line (tables where the withdrawal is DELETE). */
  set: string | null;
}
const scope = ['tenant_id', 'workspace_id'];
const touched = 'revision = t.revision + 1, updated_at = clock_timestamp()';
const inactive = `active = false, ${touched}`;
const rules: Partial<Record<AccessSection, Rule>> = {
  memberships: { table: 'fundacao.memberships', keys: [...scope, 'subject_id'], live: "t.state = 'active'", set: "state = 'revoked', revoked_at = clock_timestamp(), revision = t.revision + 1" },
  installationAdmins: { table: 'fundacao.installation_admins', keys: ['tenant_id', 'subject_id'], live: 't.revoked_at IS NULL', set: 'revoked_at = clock_timestamp()' },
  marketplaceAdmins: { table: 'fundacao.marketplace_admins', keys: ['tenant_id', 'subject_id'], live: 't.revoked_at IS NULL', set: 'revoked_at = clock_timestamp()' },
  invitations: { table: 'fundacao.workspace_invitations', keys: [...scope, 'invitation_id'], live: 't.consumed_at IS NULL AND t.expires_at > clock_timestamp()', set: 'expires_at = clock_timestamp(), revision = t.revision + 1' },
  bootstrapTokens: { table: 'fundacao.bootstrap_tokens', keys: ['tenant_id', 'token_id'], live: 't.used_at IS NULL AND t.expires_at > clock_timestamp()', set: "expires_at = t.created_at + interval '1 microsecond'" },
  credentials: { table: 'aplicacoes.credentials', keys: ['tenant_id', 'credential_id'], live: 't.revoked_at IS NULL', set: 'revoked_at = clock_timestamp(), revision = t.revision + 1' },
  groupNesting: { table: 'dados.group_nesting', keys: [...scope, 'parent_group', 'child_group'], live: 'true', set: null },
  markingMembers: { table: 'dados.marking_members', keys: [...scope, 'marking_id', 'principal_kind', 'principal_id', 'role'], live: 'true', set: null },
  // The tag concession that changed after backup also comes out: the old definition could reach more people or more resources.
  grantPolicies: { table: 'dados.data_policies', keys: [...scope, 'policy_id', 'revision'], live: "t.deleted_at IS NULL AND t.definition->>'type' = 'grant'", set: 'deleted_at = clock_timestamp(), revision = t.revision + 1, updated_at = clock_timestamp()' },
  shareRecipients: { table: 'dados.open_share_recipients', keys: [...scope, 'recipient_id'], live: 't.revoked_at IS NULL', set: `revoked_at = clock_timestamp(), ${touched}` },
  shareActivations: { table: 'dados.open_share_recipient_activations', keys: [...scope, 'activation_id'], live: "t.state = 'unused'", set: "state = 'revoked', revoked_at = clock_timestamp(), revision = t.revision + 1" },
  shareAssignments: { table: 'dados.open_share_assignments', keys: [...scope, 'share_id', 'recipient_id'], live: 't.active', set: inactive },
  shareGrants: { table: 'dados.open_share_grants', keys: ['tenant_id', 'policy_workspace_id', 'policy_id'], live: 't.active', set: inactive },
  shareBindings: { table: 'dados.open_share_catalog_bindings', keys: [...scope, 'share_id', 'recipient_id', 'catalog_id'], live: 't.active', set: inactive },
};

/** Removes from the restored database, in a single transaction, the access that was no longer valid in the source. Idempotent: reruning does not change anything. */
export async function reapplyAccess(db: Queryable, state: AccessState): Promise<AccessResult> {
  const result = Object.fromEntries([...accessSections, 'membershipLimits', 'sessions'].map(name => [name, 0])) as AccessResult;
  const count = async (sql: string, values: unknown[] = []): Promise<number> => (await db.query(sql, values)).rowCount ?? 0;
  await db.query('BEGIN');
  try {
    for (const [name, rule] of Object.entries(rules) as [AccessSection, Rule][]) {
      const rows = state[name];
      if (rows === null) continue;
      const where = `${rule.live} AND (${rule.keys.map(key => `t.${key}::text`).join(', ')}) NOT IN (SELECT ${rule.keys.map(key => `e->>'${key}'`).join(', ')} FROM jsonb_array_elements($1::jsonb) e)`;
      result[name] = await count(rule.set === null ? `DELETE FROM ${rule.table} t WHERE ${where}` : `UPDATE ${rule.table} t SET ${rule.set} WHERE ${where}`, [JSON.stringify(rows)]);
    }
    // Whoever stays in the workspace does not recover the group from which it left nor a longer deadline.
    result.membershipLimits = await count(
      `WITH live AS (SELECT e->>'tenant_id' AS tenant_id, e->>'workspace_id' AS workspace_id, e->>'subject_id' AS subject_id, e->'groups' AS groups, (e->>'expires_at')::timestamptz AS expires_at FROM jsonb_array_elements($1::jsonb) e),
       next AS (SELECT m.tenant_id, m.workspace_id, m.subject_id, least(m.expires_at, l.expires_at) AS expires_at, ARRAY(SELECT g FROM unnest(m.groups) WITH ORDINALITY u(g, n) WHERE l.groups ? g ORDER BY n) AS groups
                  FROM fundacao.memberships m JOIN live l ON l.tenant_id = m.tenant_id AND l.workspace_id = m.workspace_id AND l.subject_id = m.subject_id WHERE m.state = 'active')
       UPDATE fundacao.memberships m SET groups = n.groups, expires_at = n.expires_at, revision = m.revision + 1 FROM next n
        WHERE m.tenant_id = n.tenant_id AND m.workspace_id = n.workspace_id AND m.subject_id = n.subject_id AND (m.groups <> n.groups OR m.expires_at IS DISTINCT FROM n.expires_at)`,
      [JSON.stringify(state.memberships ?? [])],
    );
    result.policies = await count(
      `INSERT INTO fundacao.policies (tenant_id, workspace_id, policy_id, policy_version, subject_kind, subject_id, resource_kind, resource_id, operations, allowed_columns, row_filter_digest, purpose, expires_at)
       SELECT n.tenant_id, n.workspace_id, n.policy_id, n.policy_version, n.subject_kind, n.subject_id, n.resource_kind, n.resource_id, n.operations, n.allowed_columns, n.row_filter_digest, n.purpose, n.expires_at
         FROM jsonb_populate_recordset(NULL::fundacao.policies, $1::jsonb) n JOIN fundacao.effective_policies p ON p.tenant_id = n.tenant_id AND p.workspace_id = n.workspace_id AND p.policy_id = n.policy_id
        WHERE n.policy_version > p.policy_version`,
      [JSON.stringify(state.policies ?? [])],
    );
    result.revocations = await count(
      `INSERT INTO fundacao.revocations (tenant_id, kind, reference_hash, subject_id, reason, revoked_at, expires_at)
       SELECT n.tenant_id, n.kind, n.reference_hash, n.subject_id, n.reason, n.revoked_at, n.expires_at FROM jsonb_populate_recordset(NULL::fundacao.revocations, $1::jsonb) n ON CONFLICT DO NOTHING`,
      [JSON.stringify(state.revocations ?? [])],
    );
    // Marketplace: the product that the person himself removed can still return for it (Removed); what the manager withdrew not (Revoked).
    if (state.marketplaceAccess !== null) {
      result.marketplaceAccess = await count(
        `WITH live AS (SELECT e->>'tenant_id' AS tenant_id, e->>'workspace_id' AS workspace_id, e->>'access_id' AS access_id, e->>'status' AS status FROM jsonb_array_elements($1::jsonb) e),
         next AS (SELECT a.tenant_id, a.workspace_id, a.access_id, coalesce(l.status, 'Revoked') AS status FROM dados.marketplace_access a
                    LEFT JOIN live l ON l.tenant_id = a.tenant_id AND l.workspace_id = a.workspace_id AND l.access_id = a.access_id
                   WHERE a.status = 'Installed' AND l.status IS DISTINCT FROM 'Installed' OR a.status = 'Removed' AND l.status IS NULL)
         UPDATE dados.marketplace_access a SET status = n.status, reviewed_at = CASE WHEN n.status = 'Revoked' THEN clock_timestamp() ELSE a.reviewed_at END, revision = a.revision + 1, updated_at = clock_timestamp()
           FROM next n WHERE a.tenant_id = n.tenant_id AND a.workspace_id = n.workspace_id AND a.access_id = n.access_id`,
        [JSON.stringify(state.marketplaceAccess)],
      );
    }
    // Backup day browser session does not return open: each person enters again.
    result.sessions = await count('DELETE FROM fundacao.browser_sessions');
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
  return result;
}

/** Workspaces that have active people and no human administrator without a deadline: those who manage today may have entered after backup. */
export async function workspacesWithoutAdmin(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ workspace: string }>(
    `SELECT tenant_id || '/' || workspace_id AS workspace FROM fundacao.memberships WHERE subject_kind = 'human' GROUP BY tenant_id, workspace_id
     HAVING NOT bool_or(state = 'active' AND 'admin' = ANY(groups) AND expires_at IS NULL) ORDER BY 1`,
  );
  return rows.map(row => row.workspace);
}
