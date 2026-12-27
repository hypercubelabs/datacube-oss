// DAT-48: minimum for any member (`users` group) to use global Tess: create, write and read their own conversations, read their own invocations,
// invoke the reader tools and router template, and invoke the default agent. The sources remain limited by the ACL of each object.
// Runs the first install (provisionFirstAdmin) and bootstrap of each `datacube up`. It publishes by the normal path (immutable version + audit), only
// creates the rule that does not exist: a revoked or expired rule continues to exist in the table and is never reopened.
import type { TenantSession } from '@datacube/db';
import { publishPolicy } from '@datacube/policy';

export const usersTessGrants: ReadonlyArray<{ kind: string; operations: string[] }> = [
  { kind: 'conversation', operations: ['create', 'write', 'read'] },
  { kind: 'agent-invocation', operations: ['read'] },
  { kind: 'model-invocation', operations: ['read'] },
  { kind: 'tool', operations: ['invoke'] },
  { kind: 'model', operations: ['invoke'] },
];

export async function grantUsersTess(session: TenantSession, workspaceId = 'default'): Promise<string[]> {
  await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-users-tess'))");
  const actor = { tenantId: session.tenantId, workspaceId, subjectId: 'system-installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  const wanted: Array<{ policyId: string; resource: { kind: string; id?: string }; operations: string[] }> = usersTessGrants.map(g => ({ policyId: `installation-users-tess-${g.kind}`, resource: { kind: g.kind }, operations: g.operations }));
  // Standard agents already registered (tess, tess-2...): the invocation goes by agent, never by type, not to open other people's agents.
  const agents = await session.query<{ policy_id: string }>("SELECT DISTINCT policy_id FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id LIKE 'tess-default-agent-read-%'", [session.tenantId, workspaceId]);
  for (const row of agents.rows) {
    const id = row.policy_id.slice('tess-default-agent-read-'.length);
    wanted.push({ policyId: `tess-default-agent-invoke-${id}`, resource: { kind: 'agent', id }, operations: ['invoke'] });
  }
  const present = new Set((await session.query<{ policy_id: string }>('SELECT DISTINCT policy_id FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=ANY($3::text[])', [session.tenantId, workspaceId, wanted.map(w => w.policyId)])).rows.map(r => r.policy_id));
  const granted: string[] = [];
  for (const rule of wanted.filter(w => !present.has(w.policyId))) {
    await publishPolicy(session, { actor, requestId: 'installation-users-tess' }, { policyId: rule.policyId, workspaceId, subject: { kind: 'group', id: 'users' }, resource: rule.resource, operations: rule.operations });
    granted.push(rule.policyId);
  }
  return granted;
}

/** Bootstrap of each `datacube up`: only installation that already has someone (without member, the first admin receives the concession on setup). */
export async function upgradeUsersTess(session: TenantSession): Promise<string[]> {
  const { rows } = await session.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id='default' AND subject_kind='human' LIMIT 1", [session.tenantId]);
  return rows.length ? grantUsersTess(session) : [];
}
