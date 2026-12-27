// Baselines <-> contracts v1, and state writings that all the way uses (transition + event in the same transaction).
// Tenant always comes from the session; workspace is parameter of all SQL. You never read or write outside withTenant.
import type { TenantSession } from '@datacube/db';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { Attempt, CommitReceipt, ExecutionSpec, Lease, Problem, ResourceRef, Run } from '@datacube/contracts-ts';
import { assertTransition, liveAttemptStates, terminalRunStates } from './states.ts';
import type { AttemptState, RunState } from './states.ts';

export interface RunRow {
  run_id: string;
  workspace_id: string;
  state: RunState;
  revision: number;
  engine_id: string;
  pool_id: string;
  subject_id: string;
  spec: ExecutionSpec;
  spec_digest: string;
  request_id: string;
  trace_id: string;
  attempt_count: number;
  /** bigint: o driver devolve texto. */
  fencing_counter: string;
  cancel_reason: string | null;
  failure: Problem | null;
  receipt: CommitReceipt | null;
  from_result_cache: boolean;
  cache_origin_run_id: string | null;
  cache_expires_at: Date | null;
  created_at: Date;
  queued_at: Date | null;
  updated_at: Date;
  finished_at: Date | null;
}

export type AttemptOutcome = 'succeeded' | 'user_error' | 'oom' | 'cpu' | 'output_limit' | 'timeout' | 'infra' | 'canceled' | 'lease_expired';

export interface AttemptRow {
  run_id: string;
  workspace_id: string;
  attempt_id: string;
  number: number;
  fencing_token: string;
  state: AttemptState;
  worker_id: string | null;
  claimed_by: string | null;
  issued_at: Date;
  heartbeat_at: Date;
  expires_at: Date;
  deadline_at: Date;
  started_at: Date;
  finished_at: Date | null;
  outcome: AttemptOutcome | null;
  result_digest: string | null;
}

export const runColumns = 'run_id, workspace_id, state, revision, engine_id, pool_id, subject_id, spec, spec_digest, request_id, trace_id, attempt_count, fencing_counter, cancel_reason, failure, receipt, from_result_cache, cache_origin_run_id, cache_expires_at, created_at, queued_at, updated_at, finished_at';
export const attemptColumns = 'run_id, workspace_id, attempt_id, number, fencing_token, state, worker_id, claimed_by, issued_at, heartbeat_at, expires_at, deadline_at, started_at, finished_at, outcome, result_digest';

/** driver bigint (text) -> whole secure. Value outside the contract range is bug or tampering: high failure. */
export function safeInt(value: string | number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError('whole out of the secure lane');
  return n;
}

export const fencingOf = (row: AttemptRow): number => safeInt(row.fencing_token);
export const etag = (revision: number): string => `"${revision}"`;

export function runRef(tenantId: string, row: Pick<RunRow, 'workspace_id' | 'run_id'>): ResourceRef {
  return { tenantId, workspaceId: row.workspace_id, kind: 'run', id: row.run_id, version: '1' };
}

export async function selectRun(session: TenantSession, workspaceId: string, runId: string, lock = false): Promise<RunRow | null> {
  const { rows } = await session.query<RunRow>(`SELECT ${runColumns} FROM fundacao.runs WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, runId]);
  return rows[0] ?? null;
}

export async function selectAttempts(session: TenantSession, workspaceId: string, runId: string): Promise<AttemptRow[]> {
  const { rows } = await session.query<AttemptRow>(`SELECT ${attemptColumns} FROM fundacao.run_attempts WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3 ORDER BY number`, [session.tenantId, workspaceId, runId]);
  return rows;
}

export async function selectAttempt(session: TenantSession, workspaceId: string, runId: string, attemptId: string, lock = false): Promise<AttemptRow | null> {
  const { rows } = await session.query<AttemptRow>(`SELECT ${attemptColumns} FROM fundacao.run_attempts WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3 AND attempt_id = $4${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, runId, attemptId]);
  return rows[0] ?? null;
}

export function liveAttempt(attempts: AttemptRow[]): AttemptRow | undefined {
  return attempts.find(attempt => liveAttemptStates.includes(attempt.state));
}

export function toRun(tenantId: string, row: RunRow, attempts: AttemptRow[]): Run {
  const live = liveAttempt(attempts);
  return assertValid<Run>('Run', {
    ref: runRef(tenantId, row),
    state: row.state,
    specDigest: row.spec_digest,
    attemptIds: attempts.map(attempt => attempt.attempt_id),
    activeAttemptId: live?.attempt_id ?? null,
    correlation: { requestId: row.request_id, traceId: row.trace_id, runId: row.run_id, ...(live ? { attemptId: live.attempt_id } : {}) },
    createdAt: row.created_at.toISOString(),
    revision: row.revision,
    ...(row.receipt ? { receipt: row.receipt } : {}),
    from_result_cache: row.from_result_cache,
    cache_origin_statement_id: row.cache_origin_run_id ?? row.run_id,
    ...(row.failure ? { failure: row.failure } : {}),
  });
}

/** Attempted yet without worker shows workerId `unassigned` and already defeated leaase: no one holds it. */
export function toLease(row: AttemptRow): Lease {
  return assertValid<Lease>('Lease', {
    runId: row.run_id,
    attemptId: row.attempt_id,
    workerId: row.worker_id ?? 'unassigned',
    fencingToken: fencingOf(row),
    issuedAt: row.issued_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    heartbeatAt: row.heartbeat_at.toISOString(),
  });
}

export function toAttempt(row: AttemptRow): Attempt {
  return assertValid<Attempt>('Attempt', {
    id: row.attempt_id,
    runId: row.run_id,
    number: row.number,
    state: row.state,
    lease: toLease(row),
    startedAt: row.started_at.toISOString(),
    // Nothing partial is published: what the attempt writes stays in the worker's tmpfs and goes away with it.
    partialArtifacts: [],
  });
}

/** Loads run, or 404 (the same answer to "does not exist" and "is not yours"). */
export async function loadRun(session: TenantSession, workspaceId: string, runId: string, lock = false): Promise<{ row: RunRow; attempts: AttemptRow[] }> {
  const row = await selectRun(session, workspaceId, runId, lock);
  if (!row) throw new Refusal(404, 'not_found');
  return { row, attempts: await selectAttempts(session, workspaceId, runId) };
}

/** Domain event in the same transaction (outbox). Delivery at least once is from relay. */
export async function emit(session: TenantSession, row: RunRow, cause: string): Promise<string> {
  const { rows } = await session.query<{ event_id: string }>(
    `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING event_id`,
    [
      session.tenantId, row.workspace_id, row.run_id, row.revision, `run.${row.state}`, cause, row.trace_id,
      JSON.stringify({ resource: runRef(session.tenantId, row), change: row.revision === 1 ? 'created' : 'state_changed', digest: digest({ runId: row.run_id, state: row.state, revision: row.revision }) }),
    ],
  );
  return rows[0]!.event_id;
}

export interface TransitionPatch {
  failure?: Problem;
  receipt?: CommitReceipt;
  cancelReason?: string;
  queuedAt?: Date;
}

/** Run transition through contract table, with revision, event and (if terminal) finished_at. */
export async function transitionRun(session: TenantSession, now: Date, row: RunRow, to: RunState, cause: string, patch: TransitionPatch = {}): Promise<RunRow> {
  assertTransition(row.state, to);
  const { rows } = await session.query<RunRow>(
    `UPDATE fundacao.runs
        SET state = $4, revision = revision + 1, updated_at = $5,
            finished_at = CASE WHEN $6::boolean THEN $5::timestamptz ELSE finished_at END,
            failure = coalesce($7::jsonb, failure), receipt = coalesce($8::jsonb, receipt),
            cancel_reason = coalesce($9::text, cancel_reason), queued_at = coalesce($10::timestamptz, queued_at)
      WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3
      RETURNING ${runColumns}`,
    [
      session.tenantId, row.workspace_id, row.run_id, to, now, terminalRunStates.has(to),
      patch.failure ? JSON.stringify(patch.failure) : null, patch.receipt ? JSON.stringify(patch.receipt) : null, patch.cancelReason ?? null, patch.queuedAt ?? null,
    ],
  );
  const next = rows[0]!;
  await emit(session, next, cause);
  return next;
}

/** Closes the attempt (terminal state) with the outcome. */
export async function closeAttempt(session: TenantSession, now: Date, attempt: AttemptRow, state: 'succeeded' | 'failed' | 'canceled' | 'expired', outcome: AttemptOutcome, resultDigest?: string): Promise<AttemptRow> {
  const { rows } = await session.query<AttemptRow>(
    `UPDATE fundacao.run_attempts SET state = $5, outcome = $6, finished_at = $7, result_digest = coalesce($8::text, result_digest)
      WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3 AND attempt_id = $4 RETURNING ${attemptColumns}`,
    [session.tenantId, attempt.workspace_id, attempt.run_id, attempt.attempt_id, state, outcome, now, resultDigest ?? null],
  );
  return rows[0]!;
}

/** Creates the next attempt (fencing = last + 1) still without worker; the clay delivers it to one. */
export async function createAttempt(session: TenantSession, now: Date, row: RunRow, attemptId: string): Promise<{ run: RunRow; attempt: AttemptRow }> {
  const { rows: bumped } = await session.query<RunRow>(
    `UPDATE fundacao.runs SET attempt_count = attempt_count + 1, fencing_counter = fencing_counter + 1, revision = revision + 1, updated_at = $4
      WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3 RETURNING ${runColumns}`,
    [session.tenantId, row.workspace_id, row.run_id, now],
  );
  const run = bumped[0]!;
  const { rows } = await session.query<AttemptRow>(
    `INSERT INTO fundacao.run_attempts (tenant_id, workspace_id, run_id, attempt_id, number, fencing_token, state, issued_at, heartbeat_at, expires_at, deadline_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'preparing', $7, $7, $7, $7) RETURNING ${attemptColumns}`,
    [session.tenantId, run.workspace_id, run.run_id, attemptId, run.attempt_count, run.fencing_counter, now],
  );
  return { run, attempt: rows[0]! };
}
