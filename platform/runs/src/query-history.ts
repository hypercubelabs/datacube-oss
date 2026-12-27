// Public door of reading runs for the projection Query History (DAT-63).
// You only read the Foundation's schema and use the same authorization as run readings.
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { QueryHistoryItem } from '@datacube/contracts-ts';
import { canAccessRun } from './access.ts';
import type { Deps, RequestContext } from './deps.ts';
import { collectPage, decodeCursor, encodeCursor, pageLimit } from './pagination.ts';
import type { Position } from './pagination.ts';
import { runRef } from './store.ts';
import type { RunRow } from './store.ts';

export interface QueryRunFilter {
  status?: QueryHistoryItem['status'];
  /** DAT-263: various status at once (the Reference Status filter groups states). */
  statuses?: ReadonlyArray<QueryHistoryItem['status']>;
  subjectId?: string;
  from?: string;
  to?: string;
  /** Minimum duration in ms; runes without measured duration are out. */
  durationMin?: number;
  /** Computer pools (SQL warehouses) that ran the run. */
  poolIds?: ReadonlyArray<string>;
  /** Statement ID: the exact run ID. */
  runId?: string;
  /** created: newer first (default); duration: by duration, without last duration, in the requested direction. */
  sort?: 'created' | 'duration';
  direction?: 'desc' | 'asc';
  limit?: number;
  cursor?: string;
}
/** position: opaque cursor that starts again soon after this item, in order requested (the projection uses when stopping in the middle of a block). */
export type QueryRunRecord = Omit<QueryHistoryItem, 'sql'> & { position: string };
type Row = Pick<RunRow, 'run_id' | 'workspace_id' | 'subject_id' | 'state' | 'pool_id' | 'created_at' | 'finished_at' | 'failure' | 'from_result_cache' | 'cache_origin_run_id'> & {
  definition_id: string; definition_version: string; started_at: Date | null; duration_ms: string | null;
};
// Position in order by duration: key (duration or sentinel of "no duration"), start of request and ID.
interface DurationPosition { key: number; createdAt: Date; id: string }
const NO_DURATION = { desc: -1, asc: Number.MAX_SAFE_INTEGER } as const;
const invalidCursor = () => new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
const encodeDuration = (p: DurationPosition) => Buffer.from(JSON.stringify(['d', p.key, p.createdAt.toISOString(), p.id]), 'utf8').toString('base64url');
function decodeDuration(cursor: string): DurationPosition {
  if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalidCursor();
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw invalidCursor(); }
  if (!Array.isArray(parsed) || parsed.length !== 4 || parsed[0] !== 'd' || !Number.isSafeInteger(parsed[1]) || parsed[1] < -1 || typeof parsed[2] !== 'string' || typeof parsed[3] !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(parsed[3])) throw invalidCursor();
  const createdAt = new Date(parsed[2]);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== parsed[2]) throw invalidCursor();
  return { key: parsed[1], createdAt, id: parsed[3] };
}
// Duration as the projection shows: from the first attempt (or request, in cache correctness) to the end of the run, in ms.
const DURATION = `CASE WHEN r.finished_at IS NOT NULL AND (a.started_at IS NOT NULL OR r.from_result_cache)
  THEN greatest(0, floor(extract(epoch FROM r.finished_at - coalesce(a.started_at, r.created_at)) * 1000))::bigint END`;

export async function listQueryRuns(deps: Deps, session: TenantSession, identity: ResolvedIdentity, query: QueryRunFilter, ctx: RequestContext): Promise<{ items: QueryRunRecord[]; nextCursor: string | null }> {
  const workspaceId = identity.principal.workspaceId;
  const byDuration = query.sort === 'duration', direction = query.direction === 'asc' ? 'asc' : 'desc';
  const states = [...new Set([...(query.statuses ?? []), ...(query.status !== undefined ? [query.status] : [])])];
  const sortKey = `coalesce(${DURATION}, ${NO_DURATION[direction]})`;
  // $3 (length key) only applies in order per duration; in the standard order always comes null, but it is typed in the query.
  const after = byDuration ? `(${sortKey}, r.created_at, r.run_id) ${direction === 'asc' ? '>' : '<'} ($3::bigint, $4, $5)` : '($3::bigint IS NULL AND (r.created_at, r.run_id) < ($4, $5))';
  const order = byDuration ? `${sortKey} ${direction}, r.created_at ${direction}, r.run_id ${direction}` : 'r.created_at DESC, r.run_id DESC';
  const fetch = async (position: { key?: number; createdAt: Date; id: string } | null, size: number) => (await session.query<Row>(
      `SELECT r.run_id, r.workspace_id, r.subject_id, r.state, r.pool_id, r.created_at, r.finished_at, r.failure, r.from_result_cache, r.cache_origin_run_id,
              d.definition_id, d.definition_version, a.started_at, ${DURATION} AS duration_ms
         FROM fundacao.runs r
         JOIN LATERAL (
           SELECT min(artifact_id) AS definition_id, min(version) AS definition_version
             FROM fundacao.artifacts
            WHERE tenant_id = r.tenant_id AND workspace_id = r.workspace_id AND kind = 'query'
              AND (manifest ->> 'digest' = r.spec ->> 'definitionDigest'
                OR (r.definition_ref IS NOT NULL AND EXISTS (
                  SELECT 1 FROM fundacao.artifacts executable
                   WHERE executable.tenant_id=r.tenant_id AND executable.workspace_id=r.workspace_id
                     AND executable.kind='query' AND executable.manifest->>'digest'=r.spec->>'definitionDigest'
                )))
              AND (r.definition_ref IS NULL OR (r.definition_ref->>'tenantId'=r.tenant_id AND r.definition_ref->>'workspaceId'=r.workspace_id
                AND r.definition_ref->>'kind'='query' AND r.definition_ref->>'id'=artifact_id AND r.definition_ref->>'version'=version))
           HAVING count(*) = 1 AND (r.definition_ref IS NOT NULL OR (SELECT count(*) FROM fundacao.artifacts a
             WHERE a.tenant_id=r.tenant_id AND a.workspace_id=r.workspace_id AND a.manifest->>'digest'=r.spec->>'definitionDigest')=1)
         ) d ON true
         LEFT JOIN LATERAL (
           SELECT min(started_at) AS started_at FROM fundacao.run_attempts
            WHERE tenant_id = r.tenant_id AND workspace_id = r.workspace_id AND run_id = r.run_id AND worker_id IS NOT NULL
         ) a ON true
        WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND r.spec ->> 'engineCapability' = 'duckdb'
          AND ($4::timestamptz IS NULL OR ${after})
          AND ($7::text[] IS NULL OR r.state = ANY($7)) AND ($8::text IS NULL OR r.subject_id = $8)
          AND ($9::timestamptz IS NULL OR r.created_at >= $9) AND ($10::timestamptz IS NULL OR r.created_at < $10)
          AND ($11::bigint IS NULL OR ${DURATION} >= $11)
          AND ($12::text[] IS NULL OR r.pool_id = ANY($12)) AND ($13::text IS NULL OR r.run_id = $13)
        ORDER BY ${order} LIMIT $6`,
      [session.tenantId, workspaceId, position?.key ?? null, position?.createdAt ?? null, position?.id ?? null, size, states.length ? states : null, query.subjectId ?? null,
        query.from ?? null, query.to ?? null, query.durationMin ?? null, query.poolIds?.length ? [...query.poolIds] : null, query.runId ?? null])).rows;
  const keyOf = (row: Row) => row.duration_ms === null ? NO_DURATION[direction] : Number(row.duration_ms);
  const visible = (row: Row) => canAccessRun(deps, session, identity, row, 'read', ctx);
  const positionText = (row: Row) => byDuration ? encodeDuration({ key: keyOf(row), createdAt: row.created_at, id: row.run_id }) : encodeCursor({ createdAt: row.created_at, id: row.run_id });
  const { accepted, next } = byDuration
    ? await collectPage<Row, DurationPosition>(pageLimit(query.limit), query.cursor === undefined ? null : decodeDuration(query.cursor), fetch,
      row => ({ key: keyOf(row), createdAt: row.created_at, id: row.run_id }), visible, encodeDuration)
    : await collectPage<Row, Position>(pageLimit(query.limit), query.cursor === undefined ? null : decodeCursor(query.cursor), fetch,
      row => ({ createdAt: row.created_at, id: row.run_id }), visible);
  return {
    items: accepted.map(row => ({
      run: runRef(session.tenantId, row),
      query: { tenantId: session.tenantId, workspaceId, kind: 'query', id: row.definition_id, version: row.definition_version },
      subjectId: row.subject_id, status: row.state, createdAt: row.created_at.toISOString(),
      startedAt: row.started_at?.toISOString() ?? null, finishedAt: row.finished_at?.toISOString() ?? null,
      // Cache hit has no attempt or worker: mede-se from the beginning of run itself (created_at) to the end.
      durationMs: row.finished_at && (row.started_at ?? (row.from_result_cache ? row.created_at : null))
        ? Math.max(0, row.finished_at.getTime() - (row.started_at ?? row.created_at).getTime()) : null,
      queueDurationMs: row.started_at ? Math.max(0, row.started_at.getTime() - row.created_at.getTime()) : null,
      compileDurationMs: null, executionDurationMs: null, resultReadDurationMs: null, rowsRead: null, bytesRead: null,
      // Query History reads row counts from the committed result in dados.results only for the requester.
      // Runs stores no separate count. Keep missing counts null and never expose another user's count.
      rowCount: null, error: row.failure,
      from_result_cache: row.from_result_cache,
      cache_origin_statement_id: row.cache_origin_run_id ?? row.run_id,
      computePoolId: row.pool_id ?? null,
      position: positionText(row),
    })),
    nextCursor: next,
  };
}
