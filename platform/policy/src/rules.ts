import type {TenantSession} from '@datacube/db';
import { withAccountScope } from '@datacube/db';
import type {PolicyCheck,PolicyDecision} from '@datacube/contracts-ts';
export interface PolicySubject {
  kind: 'human' | 'service';
  id: string;
  groups: string[];
}

export interface RuleRow {
  /** Which subject of the consultation married the rule: 0 the real subject, 1 the delegated service. */
  who: number | null;
  policy_id: string;
  policy_version: number;
  allowed_columns: string[];
  row_filter_digest: string | null;
  expires_at: Date | null;
  expired: boolean;
  share_derived?: boolean;
}

/** Common clause "the rule is of this subject" (used here and in the search). Parameters: kind, id, groups from `first`. */
export function subjectClause(first: number, nesting?: { tenant: number; workspace: number }): string {
  // Nested groups (DAT-102b): the parents groups of the person groups also apply, in the same SQL instruction.
  const matches = nesting
    ? `subject_id IN (WITH RECURSIVE g(name) AS (SELECT unnest($${first + 2}::text[]) UNION SELECT n.parent_group FROM dados.group_nesting n JOIN g ON n.child_group = g.name WHERE n.tenant_id = $${nesting.tenant} AND n.workspace_id = $${nesting.workspace}) SELECT name FROM g)`
    : `subject_id = ANY($${first + 2}::text[])`;
  return `((subject_kind = $${first} AND subject_id = $${first + 1}) OR (subject_kind = 'group' AND ${matches}))`;
}

export interface Verdict {
  allow: boolean;
  reason: PolicyDecision['reason'];
  rowFilterDigest: string | null;
  allowedColumns: string[];
  /** Less expires_at among the rules they have granted (null = no expires). */
  ruleExpiresAt: Date | null;
}

export const denied = (reason: PolicyDecision['reason']): Verdict => ({ allow: false, reason, rowFilterDigest: null, allowedColumns: [], ruleExpiresAt: null });

/**
 * * Reads, in a SQL statement (one snapshot only), the amount of workspace policy lines and the rules of each subject
 * for recurso/operation/finality. Thus the verdict and the version stamped in the decision leave the same state:
 * a competing publication does not generate an old decision with a new version.
 */
export async function loadRules(session: TenantSession, workspaceId: string, subjects: PolicySubject[], check: PolicyCheck, allowExplicitSnapshotWrite = false, excludeOpenSharing = false): Promise<{ count: number; rules: RuleRow[] }> {
  const params: unknown[] = [session.tenantId, workspaceId, check.operation, check.resource.kind, check.resource.id, check.purpose];
  const branches = subjects.map((subject, who) => {
    const first = params.length + 1;
    params.push(subject.kind, subject.id, subject.groups);
    const share=`EXISTS(SELECT 1 FROM dados.open_share_grants sg WHERE sg.tenant_id=effective_policies.tenant_id AND sg.policy_workspace_id=effective_policies.workspace_id AND sg.policy_id=effective_policies.policy_id)`;
    return `SELECT ${who} AS who, policy_id, policy_version, allowed_columns, row_filter_digest, expires_at, ${share} AS share_derived,
                   (expires_at IS NOT NULL AND expires_at <= clock_timestamp()) AS expired
              FROM fundacao.effective_policies
             WHERE tenant_id = $1 AND (workspace_id = $2 OR workspace_id='metastore' AND resource_kind='governed_tag')
               AND ${subjectClause(first, { tenant: 1, workspace: 2 })}
               AND ${allowExplicitSnapshotWrite && check.operation === 'replace_snapshot' ? "($3 = ANY(operations) OR ('write' = ANY(operations) AND resource_kind = $4 AND resource_id = $5))" : '$3 = ANY(operations)'}
               AND ${allowExplicitSnapshotWrite && check.operation === 'replace_snapshot'
                 ? `EXISTS (SELECT 1 FROM fundacao.item_policy_targets($1,$2,$4,$5,$3) target WHERE resource_kind=target.kind AND (resource_id IS NULL OR resource_id=target.id))`
                 : `EXISTS (SELECT 1 FROM fundacao.item_policy_targets($1, $2, $4, $5, $3) target
                     WHERE resource_kind = target.kind AND (resource_id IS NULL OR resource_id = target.id))`}
               AND (purpose IS NULL OR purpose = $6) ${excludeOpenSharing?`AND NOT ${share}`:''}`;
  });
  // No subjects (resource out of scope) only the count is read.
  const matched = branches.length ? `WITH matched AS (${branches.join(' UNION ALL ')}) ` : '';
  const join = branches.length ? 'LEFT JOIN matched m ON true' : '';
  // Workspace rules requested (which may not be identity: catalogue connected from another workspace) and pseudo-workspace 'metastore': explicit account reading (DAT-248 3b).
  const { rows } = await withAccountScope(session, () => session.query<RuleRow & { n: number }>(
    `${matched}SELECT c.n${branches.length ? ', m.*' : ''} FROM (SELECT ((SELECT count(*) FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=ANY(ARRAY[$2,'metastore']))+coalesce((SELECT sum(revision) FROM fundacao.policy_epochs WHERE tenant_id=$1 AND workspace_id=ANY(ARRAY[$2,'metastore'])),0))::float8 AS n) c ${join}`,
    branches.length ? params : params.slice(0, 2),
  ));
  return { count: rows[0]!.n, rules: rows.filter(row => row.who !== null && row.who !== undefined) };
}

/** Rules in force of a subject -> verdict, without mounting the PolicyDecision. */
export function verdictOf(rows: RuleRow[]): Verdict {
  if (rows.length === 0) return denied('default_deny');
  const active = rows.filter(row => !row.expired);
  if (active.length === 0) return denied('expired');
  // PolicyDecision v1 loads a single line filter. Rules with different filters for the same feature do not have
  // representative union: in this case the decision is to deny (never choose the most loose filter). The search applies the same rule.
  const filters = new Set(active.map(row => row.row_filter_digest));
  if (filters.size > 1) return denied('default_deny');
  const columns = [...new Set(active.flatMap(row => row.allowed_columns))].sort();
  const expiries = active.map(row => row.expires_at).filter((value): value is Date => value !== null);
  return {
    allow: true,
    reason: 'allowed',
    rowFilterDigest: active[0]!.row_filter_digest,
    allowedColumns: columns,
    ruleExpiresAt: expiries.length ? new Date(Math.min(...expiries.map(date => date.getTime()))) : null,
  };
}
