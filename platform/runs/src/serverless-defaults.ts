// DAT-217: Default Interactive Computer and Default Automated Computer, as in Databricks. They are not pools: they are the two objects that say who can
// run on serverless when the load did not choose a computer. Interactive: notebooks and files run by the person. Automated: jobs and pipelines.
// All workspace starts with Can use; the administrator manages. Nothing is saved until someone opens permissions: without any rule, it's worth the open pattern,
// so the update doesn't change what already runs. The pool chosen at admission continues to be assigned to the part (USE in the computer pool).
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Refusal } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import type { PermissionTarget } from '@datacube/policy';
import { authorize } from './access.ts';
import type { Deps, RequestContext } from './deps.ts';

export type ServerlessWorkload = 'interactive' | 'automated';
export const serverlessDefaults = {
  interactive: { id: 'default-interactive-compute', name: 'Default Interactive Compute' },
  automated: { id: 'default-automated-compute', name: 'Default Automated Compute' },
} as const;
const policyOf = (id: string): string => `serverless-default-${id}`;

/** `seeded`: The default rule has already been recorded one day (even if deleted later). `open`: All workspace can now use. */
async function stateOf(s: TenantSession, ws: string, id: string): Promise<{ seeded: boolean; open: boolean }> {
  return (await s.query<{ seeded: boolean; open: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3) AS seeded,
    EXISTS(SELECT 1 FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='group' AND subject_id='users'
      AND resource_kind='compute_pool' AND resource_id=$4 AND 'execute'=ANY(operations) AND row_filter_digest IS NULL AND purpose IS NULL
      AND (expires_at IS NULL OR expires_at>clock_timestamp())) AS open`, [s.tenantId, ws, policyOf(id), id])).rows[0]!;
}

/** Target of the permissions dialog. Save the default rule (All users, Can use) at first opening; rule revoked by someone is not reopened. */
export async function serverlessPermissionTarget(s: TenantSession, ws: string, id: string): Promise<PermissionTarget | null> {
  if (!Object.values(serverlessDefaults).some(d => d.id === id)) return null;
  if (!(await stateOf(s, ws, id)).seeded) {
    // Same order of publishPolicy locks; the second reading, already with the lock, sees the rule (or the repeal) of who arrived before.
    for (const scope of ['metastore', ws]) await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${s.tenantId}\n${scope}`]);
    if (!(await stateOf(s, ws, id)).seeded) {
      const actor: Principal = { tenantId: s.tenantId, workspaceId: ws, subjectId: 'system-compute', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
      await publishPolicy(s, { actor, requestId: 'serverless-default' }, { policyId: policyOf(id), workspaceId: ws, subject: { kind: 'group', id: 'users' }, resource: { kind: 'compute_pool', id }, operations: ['read', 'execute'] });
    }
  }
  return { id, ownerSubjectId: null, ownerKind: null, resourceKind: 'compute_pool', revision: '1', columns: [] };
}

/** Refuses (403) who lost Can use of the default object. Load that chose a computer does not pass through here. */
export async function requireServerless(deps: Deps, s: TenantSession, identity: ResolvedIdentity, workload: ServerlessWorkload, ctx: RequestContext): Promise<void> {
  const { id, name } = serverlessDefaults[workload], ws = identity.principal.workspaceId;
  const state = await stateOf(s, ws, id);
  if (!state.seeded || state.open) return;
  // The person (or the account running the job) is not worth access, not the service acting on its behalf: the service is already provided in the pool.
  const own: ResolvedIdentity = { ...identity, delegate: null };
  if (await authorize(deps, s, own, { tenantId: s.tenantId, workspaceId: ws, kind: 'compute_pool', id, version: '1' }, 'execute', ctx)) return;
  throw new Refusal(403, 'forbidden', [{ field: 'compute', reason: 'denied' }], { message: `You do not have access to ${name}. Ask a workspace admin for Can use on it.` });
}
