import type { TenantSession } from '@datacube/db';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { AdminContext } from './registry.ts';
import { getComputePool, updateComputePool } from './registry.ts';
import { lockTenant } from './idempotency.ts';
import { NO_POLICY, record } from '@datacube/audit';

// 16 MiB output: the worker's tmpfs limit (adapters/engines/python-sandbox, `tmpfsBytes`), where the intake load records Parquet. With 1 MiB, a
// few hundred KiB CSV no longer fits after conversion; the screen input file goes up to 16 MiB (platform/ingestion, `maxFileBytes`).
export const compactPoolBudget = { cpuMillis:60000, memoryBytes:256*1024**2, timeoutSeconds:120, inputBytes:1048576, outputBytes:16*1024**2, egressHosts:[], maxCalls:0 };
/** Profiles that the installer recorded before and that it can itself climb to the current one (never a profile that the administrator changed). */
export const legacyCompactPoolBudgets = [
  { cpuMillis:60000, memoryBytes:512*1024**2, timeoutSeconds:120, inputBytes:1048576, outputBytes:1048576, egressHosts:[], maxCalls:0 },
  { cpuMillis:60000, memoryBytes:256*1024**2, timeoutSeconds:120, inputBytes:1048576, outputBytes:1048576, egressHosts:[], maxCalls:0 },
];
/** Update only the original installer profile; preserves customizations, status, IDs and runs. */
export async function upgradeCompactPool(s:TenantSession,ctx:AdminContext,workspace:string,id:string):Promise<void>{
 if(!['compact-python','compact-duckdb'].includes(id)||ctx.actor.subjectId!=='installation-cli'||ctx.actor.subjectKind!=='service')throw new Refusal(403,'forbidden');
 await lockTenant(s,'admission');await lockTenant(s,'claim');
 const current=await getComputePool(s,workspace,id);
 if(!current)return;
 const p=current.pool;
 // Original installer profile: Automatic stop 0 (before DAT-101) or 1 minute (registerComputePool since DAT-101).
 if(p.createdBy!==ctx.actor.subjectId||p.maxConcurrentRuns!==1||p.maxQueuedRuns!==10||![0,1].includes(p.autoStopMinutes??0)||!legacyCompactPoolBudgets.some(legacy=>digest(p.budget)===digest(legacy)))return;
 const pending=await s.query("SELECT 1 FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND state NOT IN ('succeeded','failed','canceled','expired') LIMIT 1",[s.tenantId,workspace,id]);
 if(pending.rowCount)throw new Refusal(409,'invalid_transition',[{field:'computePool.runningRuns',reason:'conflict'}]);
 await updateComputePool(s,ctx,workspace,id,{budget:compactPoolBudget});
}

/** Pool that Tess and SQL Editor use (SQL in DuckDB). It is the only one that wins the minimum reserve of compute. */
export const reservePoolId = 'compact-duckdb';
/** The installer pool that no one has set: created by the service and without any update made per person (the guard audit who moved). Prefix `p.` = compute_pools. */
export const installerManagedSql = `p.created_by='installation-cli' AND p.created_by_kind='service' AND NOT EXISTS(SELECT 1 FROM fundacao.audit a WHERE a.tenant_id=p.tenant_id AND a.workspace_id=p.workspace_id AND a.resource_kind='compute_pool' AND a.resource_id=p.pool_id AND a.operation IN ('compute_pool.update','compute_pool.create') AND a.subject_id<>'installation-cli')`;
/** DATACUBE_COMPUTE_MIN_READY: ready-to-maintained executables (0 or 1; default 1; invalid value is worth the default). */
export function computeMinReady(env: NodeJS.ProcessEnv = process.env): 0 | 1 {
 const raw = env.DATACUBE_COMPUTE_MIN_READY;
 if (raw === undefined || raw.trim() === '') return 1;
 const n = Number(raw);
 return Number.isFinite(n) && n <= 0 ? 0 : 1;
}
/** Installer pool created before being on demand (min_processes 1, no stop): stops by yourself. What a person set stays as it is. */
export async function releaseFixedPool(s: TenantSession, workspace: string, poolId: string): Promise<boolean> {
 if (poolId === reservePoolId) return false;
 const { rowCount } = await s.query(`UPDATE fundacao.compute_pools p SET auto_stop_minutes=1, min_processes=0, revision=revision+1
  WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.pool_id=$3 AND p.deleted_at IS NULL AND p.auto_stop_minutes=0 AND p.min_processes=1 AND ${installerManagedSql}`, [s.tenantId, workspace, poolId]);
 return (rowCount ?? 0) > 0;
}
export type ReserveOutcome = 'reserved' | 'released' | 'unchanged' | 'admin_owned' | 'missing';
/** Apply the minimum reserve to the installer pool without overwriting pool adjusted by admin.
 * Reserve on: min_processes 1, no automatic stop (the stop would knock down the pool even with minimal process) and, if stopped and fit, ready for the dispatcher to climb the executable. Reserve
 * off (0): returns to profile without reservation, which stops alone in 1 minute. */
export async function applyComputeReserve(s: TenantSession, workspace: string, poolId: string, minReady: 0 | 1, capacity: { maxConcurrent: number; memoryBytes: number }, now = new Date()): Promise<ReserveOutcome> {
 if (poolId !== reservePoolId) return 'unchanged';
 await lockTenant(s, 'admission'); await lockTenant(s, 'claim');
 const found = await s.query<{ managed: boolean; min_processes: number; auto_stop_minutes: number; state: string; runtime_required: boolean; max_concurrent_runs: number; memory: string }>(
  `SELECT (${installerManagedSql}) AS managed, p.min_processes, p.auto_stop_minutes, p.state, p.runtime_required, p.max_concurrent_runs, (p.budget->>'memoryBytes') AS memory
     FROM fundacao.compute_pools p WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.pool_id=$3 AND p.deleted_at IS NULL`, [s.tenantId, workspace, poolId]);
 const row = found.rows[0];
 if (!row) return 'missing';
 if (!row.managed) return 'admin_owned';
 const actor = { tenantId: s.tenantId, workspaceId: workspace, subjectId: 'installation-cli', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(now.getTime() + 60_000).toISOString() };
 if (minReady === 1) {
  if (row.min_processes !== 0 || ![0, 1].includes(row.auto_stop_minutes) || row.max_concurrent_runs < 1) return 'unchanged';
  // It only goes up now if it fits alongside the other active pools; otherwise it stops and the reservation enters the next on demand match.
  const used = (await s.query<{ memory: string; concurrency: string }>(`SELECT coalesce(sum((budget->>'memoryBytes')::numeric*max_concurrent_runs),0)::text AS memory, coalesce(sum(max_concurrent_runs),0)::text AS concurrency
    FROM fundacao.compute_pools WHERE tenant_id=$1 AND state IN ('ready','draining','starting') AND deleted_at IS NULL AND NOT(workspace_id=$2 AND pool_id=$3)`, [s.tenantId, workspace, poolId])).rows[0]!;
  const fits = Number(used.memory) + Number(row.memory) * row.max_concurrent_runs <= capacity.memoryBytes && Number(used.concurrency) + row.max_concurrent_runs <= capacity.maxConcurrent;
  const start = row.state === 'stopped' && fits;
  await s.query(`UPDATE fundacao.compute_pools SET min_processes=1, auto_stop_minutes=0, revision=revision+1,
    state=CASE WHEN $4 THEN CASE WHEN runtime_required THEN 'starting' ELSE 'ready' END ELSE state END, started_at=CASE WHEN $4 THEN $5::timestamptz ELSE started_at END, stopped_reason=CASE WHEN $4 THEN NULL ELSE stopped_reason END
    WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3`, [s.tenantId, workspace, poolId, start, now.toISOString()]);
  await record(s, { principal: actor, operation: 'compute_pool.reserve', resource: { kind: 'compute_pool', id: poolId }, decision: 'allowed', policyVersion: NO_POLICY, requestId: 'install-runtime', payload: { minProcesses: 1, autoStopMinutes: 0, started: start } });
  return 'reserved';
 }
 if (row.min_processes !== 1 || row.auto_stop_minutes !== 0) return 'unchanged';
 await s.query('UPDATE fundacao.compute_pools SET min_processes=0, auto_stop_minutes=1, revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3', [s.tenantId, workspace, poolId]);
 await record(s, { principal: actor, operation: 'compute_pool.reserve', resource: { kind: 'compute_pool', id: poolId }, decision: 'allowed', policyVersion: NO_POLICY, requestId: 'install-runtime', payload: { minProcesses: 0, autoStopMinutes: 1 } });
 return 'released';
}
