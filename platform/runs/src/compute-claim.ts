// Can use is revalidated with current memberships before delivering a lease to the sandbox.
import type { TenantSession } from '@datacube/db';
import { currentPolicyVersion } from '@datacube/policy';
import { record } from '@datacube/audit';
import { problem } from '@datacube/contracts-ts';
import { executionIdentity } from './identity.ts';
import { authorize } from './access.ts';
import { systemPrincipal } from './deps.ts';
import type { Deps, ServiceActor } from './deps.ts';
import { claimNext } from './worker.ts';
import { closeAttempt, selectAttempt, selectRun, transitionRun } from './store.ts';
export async function claimWithComputePolicy(deps: Deps, s: TenantSession, actor: ServiceActor, options: {
    engineId?: string;
    availableMemoryBytes?: number;
    readyPools?:{workspaceId:string;poolId:string}[];
    requestId: string;
}) {
    const claim = await claimNext(deps, s, actor, options);
    if (!claim)
        return null;
    const row = (await selectRun(s, claim.workspaceId, claim.run.ref.id, true))!;
    const pool = (await s.query<{
        revision: number;
    }>('SELECT revision FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND deleted_at IS NULL', [s.tenantId, claim.workspaceId, row.pool_id])).rows[0];
    const identity = await executionIdentity(s, claim.spec.principal, { refreshPrincipal: true });
    const resource = { tenantId: s.tenantId, workspaceId: claim.workspaceId, kind: 'compute_pool', id: row.pool_id, version: String(pool?.revision ?? 1) };
    if (pool && identity && await authorize(deps, s, identity, resource, 'read', options) && await authorize(deps, s, identity, resource, 'execute', options))
        return claim;
    const attempt = (await selectAttempt(s, claim.workspaceId, row.run_id, claim.attempt.id, true))!;
    await closeAttempt(s, deps.now(), attempt, 'failed', 'user_error');
    await transitionRun(s, deps.now(), row, 'failed', options.requestId, { failure: problem(403, 'policy_revoked', row.request_id, [{ field: 'computePool.authorization', reason: 'denied' }]) });
    await record(s, { principal: systemPrincipal(s.tenantId, claim.workspaceId, actor.subjectId, deps.now()), operation: 'compute_pool.claim_denied', resource: { kind: 'compute_pool', id: row.pool_id }, decision: 'denied', policyVersion: await currentPolicyVersion(s, claim.workspaceId, deps.policy.versionKey), requestId: options.requestId, payload: { runId: row.run_id, identityResolved: identity !== null } });
    return null;
}
