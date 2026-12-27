import type { TenantSession } from '@datacube/db';
import { problem } from '@datacube/contracts-ts';
import { runColumns, transitionRun, closeAttempt, selectAttempts } from './store.ts';
import type { RunRow } from './store.ts';
import { NO_POLICY, record } from '@datacube/audit';
import { systemPrincipal } from './deps.ts';
import { lockTenant } from './idempotency.ts';
/** Clock persisted in runs/start; no volatile timer. Order of locks is also used by management. */
export async function reconcileComputePools(s: TenantSession, workspace: string, now = new Date()): Promise<void> {
    await lockTenant(s, 'admission');
    await lockTenant(s, 'claim');
    // Starting is persistent on admission, only a later passage admits leases.
    const starting=(await s.query<{pool_id:string}>(`UPDATE fundacao.compute_pools p SET state='ready',revision=revision+1
      WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.state='starting' AND p.deleted_at IS NULL
        AND NOT p.runtime_required
        AND EXISTS(SELECT 1 FROM fundacao.engines e WHERE e.tenant_id=p.tenant_id AND e.workspace_id=p.workspace_id AND e.engine_id=p.engine_id AND e.state='enabled')
      RETURNING pool_id`,[s.tenantId,workspace])).rows;
    for(const row of starting)await record(s,{principal:systemPrincipal(s.tenantId,workspace,'compute-reconciler',now),operation:'compute_pool.ready',resource:{kind:'compute_pool',id:row.pool_id},decision:'allowed',policyVersion:NO_POLICY,requestId:'compute-reconcile',payload:{state:'ready'}});
    // Auto stop starts drainage. Only physical removal confirmation allows you to publish stopped.
    await s.query(`UPDATE fundacao.compute_pools p SET state='draining',stopped_reason='auto_stop',revision=revision+1
      WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.deleted_at IS NULL AND p.state='ready' AND p.auto_stop_minutes>0
        AND NOT EXISTS(SELECT 1 FROM fundacao.runs r WHERE r.tenant_id=p.tenant_id AND r.workspace_id=p.workspace_id AND r.pool_id=p.pool_id AND r.state NOT IN ('succeeded','failed','canceled','expired'))
        AND greatest(coalesce(p.started_at,p.created_at),(SELECT max(r.finished_at) FROM fundacao.runs r WHERE r.tenant_id=p.tenant_id AND r.workspace_id=p.workspace_id AND r.pool_id=p.pool_id)) + p.auto_stop_minutes*interval '1 minute' <= $3`,[s.tenantId,workspace,now]);
    const pending = (await s.query<RunRow>(`SELECT ${runColumns.split(', ').map(c => 'r.' + c).join(', ')} FROM fundacao.runs r JOIN fundacao.compute_pools p
    ON p.tenant_id=r.tenant_id AND p.workspace_id=r.workspace_id AND p.pool_id=r.pool_id
    WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND p.state='draining' AND (r.state IN ('accepted','queued') OR
      (r.state IN ('preparing','running') AND EXISTS (SELECT 1 FROM fundacao.run_attempts a WHERE a.tenant_id=r.tenant_id AND a.workspace_id=r.workspace_id AND a.run_id=r.run_id AND a.fencing_token=r.fencing_counter AND a.state='preparing' AND a.worker_id IS NULL))) FOR UPDATE OF r`, [s.tenantId, workspace])).rows;
    for (const run of pending) {
        for (const attempt of await selectAttempts(s, workspace, run.run_id))
            if (attempt.state === 'preparing' && attempt.worker_id === null)
                await closeAttempt(s, now, attempt, 'failed', 'infra');
        await transitionRun(s, now, run, 'failed', 'compute-stop', { failure: problem(409, 'invalid_transition', run.request_id, [{ field: 'computePool.state', reason: 'denied' }]) });
    }
    const rows = (await s.query<{
        pool_id: string;
        state: string;
        stopped_reason: string | null;
    }>(`UPDATE fundacao.compute_pools p
    SET state='stopped', revision=revision+1, stopped_reason=CASE WHEN p.state='ready' THEN 'auto_stop' ELSE p.stopped_reason END
    WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM fundacao.runs r WHERE r.tenant_id=p.tenant_id AND r.workspace_id=p.workspace_id AND r.pool_id=p.pool_id
        AND r.state NOT IN ('succeeded','failed','canceled','expired'))
      AND NOT EXISTS (SELECT 1 FROM fundacao.compute_processes x WHERE x.tenant_id=p.tenant_id AND x.workspace_id=p.workspace_id AND x.pool_id=p.pool_id AND x.state<>'removed')
      AND (p.state='draining' OR (p.state='ready' AND p.auto_stop_minutes>0 AND
        greatest(coalesce(p.started_at,p.created_at), (SELECT max(r.finished_at) FROM fundacao.runs r WHERE r.tenant_id=p.tenant_id AND r.workspace_id=p.workspace_id AND r.pool_id=p.pool_id))
        + p.auto_stop_minutes*interval '1 minute' <= $3)) RETURNING pool_id,state,stopped_reason`, [s.tenantId, workspace, now])).rows;
    for (const row of rows)
        await record(s, { principal: systemPrincipal(s.tenantId, workspace, 'compute-reconciler', now), operation: 'compute_pool.reconcile', resource: { kind: 'compute_pool', id: row.pool_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: 'compute-reconcile', payload: row });
}
