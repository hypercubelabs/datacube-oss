// DAT-65: availability observed in the royal leases, separated from the administrative register.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { assertValid } from '@datacube/contracts-ts';
import type { ComputePool, ComputePoolPage, EnginePage, EngineRegistration } from '@datacube/contracts-ts';
import { reconcileComputePools } from './compute-lifecycle.ts';
import { authorize } from './access.ts';
import { accept, refuse } from './deps.ts';
import type { Deps, Outcome, RequestContext } from './deps.ts';
import { collectPage, decodeCursor, pageLimit } from './pagination.ts';
import { getEngine, poolColumns, toPool } from './registry.ts';
import type { PoolRecord, PoolRow } from './registry.ts';
import { listRuns } from './read.ts';
import { computeCursor } from './compute-cursor.ts';
import { computePermissionTarget } from './compute-management.ts';

export interface ComputePageQuery { limit?: number; cursor?: string }
interface PoolReadRow extends PoolRow {
  created_at: Date;
  engine_revision: number;
  engine_state: 'enabled' | 'disabled';
}
interface EngineRow { engine_id: string; revision: number; created_at: Date }
interface PoolLoad {
  ready_processes?:number;
  active_processes?:number;
  pool_id: string;
  running: number;
  queued: number;
  alive: boolean;
  last_heartbeat_at: Date | null;
}

const poolSelect = `SELECT ${poolColumns.split(', ').map(column => `p.${column}`).join(', ')}, p.created_at,
  e.revision AS engine_revision, e.state AS engine_state
  FROM fundacao.compute_pools p JOIN fundacao.engines e
    ON e.tenant_id = p.tenant_id AND e.workspace_id = p.workspace_id AND e.engine_id = p.engine_id`;
const resource = (session: TenantSession, identity: ResolvedIdentity, kind: string, id: string, revision: number) =>
  ({ tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, kind, id, version: String(revision) });

/** An aggregate read to the entire page, always after the pool authorization. */
async function loads(deps: Deps, session: TenantSession, workspaceId: string, ids: string[], now: Date): Promise<Map<string, PoolLoad>> {
  if (ids.length === 0) return new Map();
  const { rows } = await session.query<PoolLoad>(
    `WITH observations AS (
       SELECT r.pool_id, r.state AS run_state, a.state AS attempt_state, a.worker_id, a.heartbeat_at,
         (a.worker_id IS NOT NULL AND a.claimed_by IS NOT NULL
          AND a.heartbeat_at <= $4 AND a.heartbeat_at > $4 - ($5::int * interval '1 second')
          AND a.expires_at > $4 AND a.deadline_at > $4) AS valid_lease,
         a.outcome
       FROM fundacao.runs r LEFT JOIN fundacao.run_attempts a
         ON a.tenant_id = r.tenant_id AND a.workspace_id = r.workspace_id AND a.run_id = r.run_id
           AND a.fencing_token = r.fencing_counter
       WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND r.pool_id = ANY($3::text[])
     ) SELECT pool_id,
       count(*) FILTER (WHERE run_state IN ('preparing','running','committing','cancel_requested')
         AND attempt_state IN ('preparing','running','committing') AND valid_lease)::int AS running,
       count(*) FILTER (WHERE run_state IN ('accepted','queued') OR
         (run_state IN ('preparing','running') AND attempt_state = 'preparing' AND worker_id IS NULL))::int AS queued,
       coalesce(bool_or(valid_lease AND attempt_state <> 'expired'
         AND (outcome IS NULL OR outcome NOT IN ('infra','lease_expired'))), false) AS alive,
       max(heartbeat_at) FILTER (WHERE worker_id IS NOT NULL AND heartbeat_at <= $4) AS last_heartbeat_at
       FROM observations GROUP BY pool_id`,
    [session.tenantId, workspaceId, ids, now, deps.config.leaseSeconds]);
  const result=new Map(rows.map(row => [row.pool_id, row]));
  const physical=await session.query<{pool_id:string;last_heartbeat_at:Date;ready_processes:number;active_processes:number}>(`SELECT pool_id,max(heartbeat_at) last_heartbeat_at,
    count(*) FILTER(WHERE state='ready')::int ready_processes,count(*) FILTER(WHERE state='bound')::int active_processes FROM fundacao.compute_processes
    WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=ANY($3::text[]) AND state IN ('ready','bound')
      AND heartbeat_at<= $4 AND heartbeat_at > $4 - interval '15 seconds' GROUP BY pool_id`,[session.tenantId,workspaceId,ids,now]);
  for(const row of physical.rows){
    const previous=result.get(row.pool_id)??{pool_id:row.pool_id,running:0,queued:0,alive:false,last_heartbeat_at:null};
    result.set(row.pool_id,{...previous,ready_processes:row.ready_processes,active_processes:row.active_processes,alive:true,last_heartbeat_at:!previous.last_heartbeat_at||row.last_heartbeat_at>previous.last_heartbeat_at?row.last_heartbeat_at:previous.last_heartbeat_at});
  }
  return result;
}

function project(session: TenantSession, workspaceId: string, row: PoolReadRow, load: PoolLoad | undefined, now: Date): PoolRecord {
  const record = toPool(session.tenantId, workspaceId, row);
  const runningRuns = load?.running ?? 0;
  const queuedRuns = load?.queued ?? 0;
  const ready=load?.ready_processes??0,active=load?.active_processes??0;
  const alive = row.state === 'ready' && row.engine_state === 'enabled' && (row.runtime_required?ready+active>0:load?.alive===true);
  return {
    revision: record.revision,
    pool: assertValid<ComputePool>('ComputePool', {
      ...record.pool, engine: { ...record.pool.engine, version: String(row.engine_revision) },
      profile: { memoryBytes: row.budget.memoryBytes, cpuMillis: row.budget.cpuMillis, timeoutSeconds: row.budget.timeoutSeconds },
      liveState: !alive ? 'unavailable' : runningRuns > 0 || queuedRuns > 0 ? 'busy' : 'ready',
      runningRuns, queuedRuns, lastHeartbeatAt: load?.last_heartbeat_at?.toISOString() ?? null, observedAt: now.toISOString(),
      readyProcesses:ready,activeProcesses:active,
      runtimeState:row.state==='draining'?'stopping':row.state==='stopped'?'idle':active>0?'busy':ready>0?'ready':row.state==='starting'?'starting':row.min_processes===0&&queuedRuns===0?'idle':'unavailable',
    }),
  };
}

export async function listComputePools(deps: Deps, session: TenantSession, identity: ResolvedIdentity, query: ComputePageQuery, ctx: RequestContext): Promise<ComputePoolPage> {
  const workspaceId = identity.principal.workspaceId;
  await reconcileComputePools(session,workspaceId,deps.now());
  const codec = computeCursor(deps, identity, 'pools');
  const cursor = codec.open(query.cursor);
  const { accepted, next } = await collectPage<PoolReadRow>(
    pageLimit(query.limit), cursor === undefined ? null : decodeCursor(cursor),
    async (after, size) => (await session.query<PoolReadRow>(`${poolSelect}
      WHERE p.tenant_id = $1 AND p.workspace_id = $2 AND p.deleted_at IS NULL
        AND ($3::timestamptz IS NULL OR (date_trunc('milliseconds', p.created_at), p.pool_id) < ($3, $4))
      ORDER BY date_trunc('milliseconds', p.created_at) DESC, p.pool_id DESC LIMIT $5`,
    [session.tenantId, workspaceId, after?.createdAt ?? null, after?.id ?? null, size])).rows,
    row => ({ createdAt: row.created_at, id: row.pool_id }),
    row => authorize(deps, session, identity, resource(session, identity, 'compute_pool', row.pool_id, row.revision), 'read', ctx),
  );
  const now = deps.now();
  const load = await loads(deps, session, workspaceId, accepted.map(row => row.pool_id), now);
  return assertValid<ComputePoolPage>('ComputePoolPage', { items: accepted.map(row => project(session, workspaceId, row, load.get(row.pool_id), now).pool), nextCursor: codec.seal(next) });
}

export async function getComputePoolDetail(deps: Deps, session: TenantSession, identity: ResolvedIdentity, id: string, query: ComputePageQuery, ctx: RequestContext): Promise<Outcome<PoolRecord>> {
  const workspaceId = identity.principal.workspaceId;
  // The shared dialogue reloads details after saving Serverless permissions.
  // Use the same unequivocal alias, always authorizing and returning the canonical pool.
  const target=await computePermissionTarget(session,workspaceId,id);
  if(!target)return refuse(404,'not_found');
  id=target.id??id;
  await reconcileComputePools(session,workspaceId,deps.now());
  const { rows } = await session.query<PoolReadRow>(`${poolSelect} WHERE p.tenant_id = $1 AND p.workspace_id = $2 AND p.pool_id = $3 AND p.deleted_at IS NULL`, [session.tenantId, workspaceId, id]);
  const row = rows[0];
  if (!row || !await authorize(deps, session, identity, resource(session, identity, 'compute_pool', id, row.revision), 'read', ctx)) return refuse(404, 'not_found');
  const now = deps.now();
  const load = await loads(deps, session, workspaceId, [id], now);
  const record = project(session, workspaceId, row, load.get(id), now);
  // The run owner API applies the reading of each run; read the pool does not grant it.
  const codec = computeCursor(deps, identity, `pool-runs:${id}`);
  const recentRuns = await listRuns(deps, session, identity, { ...query, cursor: codec.open(query.cursor), computePoolId: id }, ctx);
  recentRuns.nextCursor = codec.seal(recentRuns.nextCursor);
  return accept({ ...record, pool: assertValid<ComputePool>('ComputePool', { ...record.pool, recentRuns }) });
}

export async function listEngines(deps: Deps, session: TenantSession, identity: ResolvedIdentity, query: ComputePageQuery, ctx: RequestContext): Promise<EnginePage> {
  const workspaceId = identity.principal.workspaceId;
  const codec = computeCursor(deps, identity, 'engines');
  const cursor = codec.open(query.cursor);
  const { accepted, next } = await collectPage<EngineRow>(
    pageLimit(query.limit), cursor === undefined ? null : decodeCursor(cursor),
    async (after, size) => (await session.query<EngineRow>(
      `SELECT engine_id, revision, created_at FROM fundacao.engines WHERE tenant_id = $1 AND workspace_id = $2
        AND ($3::timestamptz IS NULL OR (date_trunc('milliseconds', created_at), engine_id) < ($3, $4))
        ORDER BY date_trunc('milliseconds', created_at) DESC, engine_id DESC LIMIT $5`,
      [session.tenantId, workspaceId, after?.createdAt ?? null, after?.id ?? null, size])).rows,
    row => ({ createdAt: row.created_at, id: row.engine_id }),
    row => authorize(deps, session, identity, resource(session, identity, 'engine', row.engine_id, row.revision), 'read', ctx),
  );
  const items: EngineRegistration[] = [];
  for (const row of accepted) {
    const record = await getEngine(session, workspaceId, row.engine_id);
    if (record) items.push(assertValid<EngineRegistration>('EngineRegistration', { ...record, engine: { ...record.engine, ref: { ...record.engine.ref, version: String(record.revision) } } }));
  }
  return assertValid<EnginePage>('EnginePage', { items, nextCursor: codec.seal(next) });
}
