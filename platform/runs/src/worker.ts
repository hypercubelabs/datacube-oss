// Lifecycle of the trial on the side of the performer (dispatcher): remove from the queue, renew the lease, report the end
// and confirm (commit). Each function is a short transaction of the tenant. Authority is always the database:
//   - fencing token grows with each run attempt; only the attempt with the current token renews or confirms;
//   - the lease has a term (renewed by heartbeat) and an absolute limit (timeout of budget + slack);
//   - only the service account that removed the attempt messes with it (claimed_by).
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { assertValid, digest, Refusal, uid } from '@datacube/contracts-ts';
import type { Attempt, CommitReceipt, ExecutionSpec, Lease, Run, SnapshotCommit } from '@datacube/contracts-ts';
import { failures } from './failures.ts';
import type { PublicationReason, UserErrorDetail } from './failures.ts';
import { systemPrincipal } from './deps.ts';
import { readmit } from './readmit.ts';
import type { CommitPublisher, Deps, PublishResult, RequestContext, ServiceActor } from './deps.ts';
import { lockTenant, replayOrConflict, storeReceipt } from './idempotency.ts';
import { checkCommit, liveAttemptStates, refusalFor, terminalRunStates } from './states.ts';
import { attemptColumns, closeAttempt, createAttempt, fencingOf, safeInt, selectAttempt, selectAttempts, selectRun, toAttempt, toLease, toRun, transitionRun } from './store.ts';
import type { AttemptRow, RunRow } from './store.ts';
import { storeQueryProfile } from './query-profile.ts';

const actorPrincipal = (deps: Deps, session: TenantSession, workspaceId: string, actor: ServiceActor) => systemPrincipal(session.tenantId, workspaceId, actor.subjectId, deps.now(), 'execution');

export interface Claim {
  poolId?: string;
  workspaceId: string;
  run: Run;
  attempt: Attempt;
  /** The ExecutionSpec of the run: the dispatcher mounts the job only from him and the published body of the definition. */
  spec: ExecutionSpec;
}

/**
 * * Takes off the next job of the tenant: first attempt to retry without worker, then the oldest run in line,
 * respecting the limit of pool and tenant executions. Returns null when there is nothing to do. Dispatcher competition
 * is solved by tenant lock + SKIP LOCKED; fairness between tenants is called (one tenant withdrawal per round).
 */
export async function claimNext(deps: Deps, session: TenantSession, actor: ServiceActor, options: { engineId?: string; requestId: string; availableMemoryBytes?: number; readyPools?:{workspaceId:string;poolId:string}[] }): Promise<Claim | null> {
  if(options.availableMemoryBytes!==undefined&&(!Number.isSafeInteger(options.availableMemoryBytes)||options.availableMemoryBytes<0))throw new RangeError('invalid available memory');
  const now = deps.now();
  await lockTenant(session, 'claim');
  const { rows: running } = await session.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM fundacao.run_attempts WHERE tenant_id = $1 AND state IN ('preparing', 'running', 'committing') AND worker_id IS NOT NULL", [session.tenantId]);
  if (running[0]!.n >= deps.config.tenantMaxActiveRuns) return null;
  const { rows: candidates } = await session.query<{ run_id: string; workspace_id: string }>(
    `SELECT r.run_id, r.workspace_id
       FROM fundacao.runs r
       JOIN fundacao.compute_pools p ON p.tenant_id = r.tenant_id AND p.workspace_id = r.workspace_id AND p.pool_id = r.pool_id
      WHERE r.tenant_id = $1 AND p.state = 'ready' AND ($2::text IS NULL OR r.engine_id = $2)
        AND ($3::bigint IS NULL OR (r.spec->'budget'->>'memoryBytes')::bigint <= $3)
        AND ($4::jsonb IS NULL OR EXISTS(SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS allowed("workspaceId" text,"poolId" text) WHERE allowed."workspaceId"=r.workspace_id AND allowed."poolId"=r.pool_id))
        AND (r.state = 'queued'
             OR (r.state IN ('preparing', 'running') AND EXISTS (
                   SELECT 1 FROM fundacao.run_attempts a
                    WHERE a.tenant_id = r.tenant_id AND a.workspace_id = r.workspace_id AND a.run_id = r.run_id AND a.state = 'preparing' AND a.worker_id IS NULL)))
        AND (SELECT count(*) FROM fundacao.run_attempts a2 JOIN fundacao.runs r2 ON r2.tenant_id = a2.tenant_id AND r2.workspace_id = a2.workspace_id AND r2.run_id = a2.run_id
              WHERE a2.tenant_id = r.tenant_id AND r2.workspace_id = r.workspace_id AND r2.pool_id = r.pool_id
                AND a2.state IN ('preparing', 'running', 'committing') AND a2.worker_id IS NOT NULL) < p.max_concurrent_runs
      ORDER BY (r.state = 'queued'), coalesce(r.queued_at, r.created_at), r.run_id
      LIMIT 1
      FOR UPDATE OF r SKIP LOCKED`,
    [session.tenantId, options.engineId ?? null, options.availableMemoryBytes ?? null,options.readyPools?JSON.stringify(options.readyPools):null]);
  const candidate = candidates[0];
  if (!candidate) return null;

  let row = (await selectRun(session, candidate.workspace_id, candidate.run_id))!;
  let attempt: AttemptRow;
  if (row.state === 'queued') {
    row = await transitionRun(session, now, row, 'preparing', options.requestId);
    ({ run: row, attempt } = await createAttempt(session, now, row, uid()));
  } else {
    attempt = (await selectAttempts(session, row.workspace_id, row.run_id)).find(item => item.state === 'preparing' && item.worker_id === null)!;
  }
  const deadline = new Date(now.getTime() + (row.spec.budget.timeoutSeconds + deps.config.deadlineGraceSeconds) * 1000);
  const expires = new Date(Math.min(now.getTime() + deps.config.leaseSeconds * 1000, deadline.getTime()));
  const { rows } = await session.query<AttemptRow>(
    `UPDATE fundacao.run_attempts SET worker_id = $5, claimed_by = $6, issued_at = $7, heartbeat_at = $7, expires_at = $8, deadline_at = $9
      WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3 AND attempt_id = $4 AND worker_id IS NULL RETURNING ${attemptColumns}`,
    [session.tenantId, row.workspace_id, row.run_id, attempt.attempt_id, actor.workerId, actor.subjectId, now, expires, deadline]);
  const claimed = rows[0]!;
  await record(session, {
    principal: actorPrincipal(deps, session, row.workspace_id, actor), operation: 'run.claim', resource: { kind: 'run', id: row.run_id }, decision: 'allowed', policyVersion: NO_POLICY,
    requestId: options.requestId, traceId: row.trace_id, payload: { runId: row.run_id, attemptId: claimed.attempt_id, fencingToken: fencingOf(claimed), workerId: actor.workerId },
  });
  return { poolId:row.pool_id, workspaceId: row.workspace_id, run: toRun(session.tenantId, row, await selectAttempts(session, row.workspace_id, row.run_id)), attempt: toAttempt(claimed), spec: row.spec };
}

/**
 * Check whether the caller presents the current run attempt. Return 409 `fence_stale`
 * if a higher token exists or the attempt has finished, or 409 `lease_expired`
 */
function assertHolder(row: RunRow, attempt: AttemptRow, actor: ServiceActor, presented: { workerId?: string; fencingToken: number }, now: Date, checkLease: boolean): void {
  if (attempt.claimed_by !== actor.subjectId || (presented.workerId !== undefined && attempt.worker_id !== presented.workerId)) throw new Refusal(403, 'forbidden');
  if (presented.fencingToken !== fencingOf(attempt) || fencingOf(attempt) !== safeInt(row.fencing_counter)) throw new Refusal(409, 'fence_stale');
  if (!liveAttemptStates.includes(attempt.state)) throw new Refusal(409, attempt.state === 'expired' ? 'lease_expired' : 'fence_stale');
  if (checkLease && (attempt.expires_at <= now || attempt.deadline_at <= now)) throw new Refusal(409, 'lease_expired');
}

export type HeartbeatResult = { status: 'renewed'; lease: Lease; run: Run } | { status: 'cancel_requested'; run: Run };

/**
 * * Renew the lease (up to the absolute limit). The first renewal leads to the attempt and run to `running`. Run with cancellation
 * order DO NOT renew: returns `cancel_requested` and the dispatcher to the process and confirms the cancellation.
 */
export async function heartbeat(deps: Deps, session: TenantSession, actor: ServiceActor, workspaceId: string, runId: string, presented: Lease, ifMatch?: number): Promise<HeartbeatResult> {
  const now = deps.now();
  const row = await selectRun(session, workspaceId, runId, true);
  if (!row) throw new Refusal(404, 'not_found');
  if (ifMatch !== undefined && ifMatch !== row.revision) throw new Refusal(409, 'revision_conflict');
  const attempt = await selectAttempt(session, workspaceId, runId, presented.attemptId, true);
  if (!attempt) throw new Refusal(404, 'not_found');
  assertHolder(row, attempt, actor, presented, now, true);
  if (row.state === 'cancel_requested') return { status: 'cancel_requested', run: toRun(session.tenantId, row, await selectAttempts(session, workspaceId, runId)) };
  if (row.state !== 'preparing' && row.state !== 'running') throw new Refusal(409, 'invalid_transition');
  const expires = new Date(Math.min(now.getTime() + deps.config.leaseSeconds * 1000, attempt.deadline_at.getTime()));
  const { rows } = await session.query<AttemptRow>(
    `UPDATE fundacao.run_attempts SET heartbeat_at = $5, expires_at = $6, state = CASE WHEN state = 'preparing' THEN 'running' ELSE state END
      WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3 AND attempt_id = $4 RETURNING ${attemptColumns}`,
    [session.tenantId, workspaceId, runId, attempt.attempt_id, now, expires]);
  const next = row.state === 'preparing' ? await transitionRun(session, now, row, 'running', 'heartbeat') : row;
  return { status: 'renewed', lease: toLease(rows[0]!), run: toRun(session.tenantId, next, await selectAttempts(session, workspaceId, runId)) };
}

/** How the attempt ended, from the point of view of the executor. */
export type FinishOutcome = 'user_error' | 'oom' | 'cpu' | 'output_limit' | 'timeout' | 'infra' | 'canceled';

export interface FinishReport {
  attemptId: string;
  fencingToken: number;
  outcome: FinishOutcome;
  /** Only with `user_error`: why tables could not be read or published. Run problem takes the code and the true reason (not "function error"). */
  reason?: PublicationReason;
  /** Only with `user_error` SQL query: the class and short message of the engine (DAT-55). Go to Run Problem (`errorClass`, `message`) and Query History. */
  error?: UserErrorDetail;
  /** Only with `infra`: the container left with 137 without OOM (dead from outside, or by the function itself killing the supervisor).The second occurrence in the run is function failure. */
  cause?: 'worker_killed';
}

/** How many attempts this run has already ended with the dead container from outside (137 without OOM). */
export async function workerKills(session: TenantSession, workspaceId: string, runId: string): Promise<number> {
  const { rows } = await session.query<{ n: number }>("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id = $1 AND workspace_id = $2 AND operation = 'run.worker_killed' AND resource_id = $3", [session.tenantId, workspaceId, runId]);
  return rows[0]!.n;
}

/**
 * * Unsuccessful end report. User error, timeout and limit close run (deterministic: repeat would be the same).
 * Infrastructure failure opens a new attempt (pronged punching) as long as there are attempts. With cancellation order,
 * any end confirms `canceled`. None of this generates receipt.
 */
export async function finishAttempt(deps: Deps, session: TenantSession, actor: ServiceActor, workspaceId: string, runId: string, report: FinishReport, ctx: RequestContext): Promise<Run> {
  const now = deps.now();
  const row = await selectRun(session, workspaceId, runId, true);
  if (!row) throw new Refusal(404, 'not_found');
  const attempt = await selectAttempt(session, workspaceId, runId, report.attemptId, true);
  if (!attempt) throw new Refusal(404, 'not_found');
  // Failure reported by those who have the current token is true even with the lease at the limit (published nothing); no, it is not.
  assertHolder(row, attempt, actor, { fencingToken: report.fencingToken }, now, false);
  if (terminalRunStates.has(row.state) || row.state === 'committing') throw new Refusal(409, 'invalid_transition');
  const { outcome } = report;
  const cause = ctx.requestId;
  let next = row;
  if (row.state === 'cancel_requested') {
    await closeAttempt(session, now, attempt, 'canceled', 'canceled');
    next = await transitionRun(session, now, row, 'canceled', cause);
  } else if (outcome === 'canceled') {
    // The worker says he cancelled without a cancellation request: it is not a valid transition from the contract.
    throw new Refusal(409, 'invalid_transition');
  } else if (outcome === 'timeout') {
    await closeAttempt(session, now, attempt, 'expired', 'timeout');
    next = await transitionRun(session, now, row, 'expired', cause, { failure: failures.timeout(row.request_id) });
  } else if (outcome === 'infra') {
    await closeAttempt(session, now, attempt, 'failed', 'infra');
    if (report.cause === 'worker_killed') {
      await record(session, {
        principal: actorPrincipal(deps, session, workspaceId, actor), operation: 'run.worker_killed', resource: { kind: 'run', id: runId }, decision: 'allowed', policyVersion: NO_POLICY,
        requestId: ctx.requestId, traceId: row.trace_id, payload: { runId, attemptId: report.attemptId, fencingToken: report.fencingToken },
      });
    }
    if (row.attempt_count < deps.config.maxAttempts) next = (await createAttempt(session, now, row, uid())).run;
    else next = await transitionRun(session, now, row, 'failed', cause, { failure: failures.infra(row.request_id) });
  } else {
    await closeAttempt(session, now, attempt, 'failed', outcome);
    const failure = outcome !== 'user_error' ? failures.quota(row.request_id, report.error) : report.reason ? failures.publication(row.request_id, report.reason) : failures.userError(row.request_id, report.error);
    next = await transitionRun(session, now, row, 'failed', cause, { failure });
  }
  await record(session, {
    principal: actorPrincipal(deps, session, workspaceId, actor), operation: 'run.finish', resource: { kind: 'run', id: runId }, decision: 'allowed', policyVersion: NO_POLICY,
    requestId: ctx.requestId, traceId: row.trace_id, payload: { runId, attemptId: report.attemptId, fencingToken: report.fencingToken, outcome, state: next.state },
  });
  return toRun(session.tenantId, next, await selectAttempts(session, workspaceId, runId));
}

/**
 * * Standard publisher: does not publish anything. Only accepts run without table outputs and commit "without publication", in which
 * `dataset` is run itself (kind `run`) and `expectedSnapshotId` is null. Any request to publish a snapshot is 422 (the real publisher is createSnapshotCommitPublisher, in publication.ts).
 */
export const noPublication: CommitPublisher = {
  async publish(session, { run, commit }) {
    const own = commit.dataset.kind === 'run' && commit.dataset.id === run.run_id && commit.dataset.tenantId === session.tenantId && commit.dataset.workspaceId === run.workspace_id;
    if (run.spec.outputs.length > 0 || !own || commit.expectedSnapshotId !== null) throw new Refusal(422, 'capability_unsupported', [{ field: 'body.dataset', reason: 'unsupported' }]);
    return { outputs: [], outputChecksums: [] };
  },
};

export interface CommitContext extends RequestContext {
  key: string;
  ifMatch?: number;
  /** Engine attachment (SQL query result) for the publisher in the same commit transaction. See `PublishInput.attachment`. */
  attachment?: unknown;
  /** Query profile (DAT-275, SQL-24) that the worker DuckDB measured: recorded with run in the same transaction if following the contract QueryProfile. */
  profile?: unknown;
}

/**
 * * Confirms the attempt. Valid in this order and with the same verdict of the contract oracle (checkCommit): lease, fencing,
 * trial and state. Then you call CommitPublisher (publication.ts, when configured) and then you only mark `succeeded` with the
 * receipt, all in the same transaction: if any step fails, nothing persists (without partial receipt).
 */
export async function commitAttempt(deps: Deps, session: TenantSession, actor: ServiceActor, workspaceId: string, runId: string, body: SnapshotCommit, ctx: CommitContext): Promise<{ receipt: CommitReceipt; run: Run; replay: boolean }> {
  const now = deps.now();
  // The key goes in the header and body (contract v1): they need to be the same.
  if (body.idempotencyKey !== ctx.key) throw new Refusal(400, 'invalid_schema', [{ field: 'body.idempotencyKey', reason: 'conflict' }]);
  const row = await selectRun(session, workspaceId, runId, true);
  if (!row) throw new Refusal(404, 'not_found');
  const payloadDigest = digest({ runId, body });
  const previous = await replayOrConflict(session, actor.subjectId, 'run.commit', ctx.key, payloadDigest, now);
  if (previous && row.receipt) return { receipt: row.receipt, run: toRun(session.tenantId, row, await selectAttempts(session, workspaceId, runId)), replay: true };
  if (ctx.ifMatch !== undefined && ctx.ifMatch !== row.revision) throw new Refusal(409, 'revision_conflict');
  const attempt = await selectAttempt(session, workspaceId, runId, body.attemptId, true);
  if (!attempt) throw new Refusal(404, 'not_found');
  if (attempt.claimed_by !== actor.subjectId) throw new Refusal(403, 'forbidden');

  // `running` -> `committing` is the step that the contract requires before accepting the commit; the verdict uses the already advanced state.
  const verdict = checkCommit({
    lease: toLease(attempt),
    receipt: { runId: body.runId, attemptId: body.attemptId, fencingToken: body.fencingToken },
    currentFencingToken: safeInt(row.fencing_counter),
    now: now.toISOString(),
    runState: row.state === 'running' && attempt.state === 'running' ? 'committing' : row.state,
  });
  if (!verdict.accepted) throw refusalFor(verdict.code);

  const committing = await transitionRun(session, now, row, 'committing', ctx.requestId);
  await session.query(
    `UPDATE fundacao.run_attempts SET state = 'committing' WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = $3 AND attempt_id = $4`,
    [session.tenantId, workspaceId, runId, attempt.attempt_id]);
  const published = await deps.publisher.publish(session, { run: committing, attempt, commit: body, now, requestId: ctx.requestId, readmit: (identity, readsInFull) => readmit(deps, session, identity, row.spec, ctx, readsInFull), ...(ctx.attachment !== undefined ? { attachment: ctx.attachment } : {}) });
  const lineageEventId = published.lineageEventId ?? await committedEvent(session, committing, body.validatedOutputDigest, ctx.requestId);
  const receipt = commitReceipt({ runId, attemptId: attempt.attempt_id, fencingToken: body.fencingToken, published, lineageEventId, key: ctx.key, now });
  await closeAttempt(session, now, attempt, 'succeeded', 'succeeded', body.validatedOutputDigest);
  const done = await transitionRun(session, now, committing, 'succeeded', ctx.requestId, { receipt });
  if (ctx.profile !== undefined) await storeQueryProfile(session, workspaceId, runId, attempt.attempt_id, ctx.profile, now);
  await storeReceipt(session, actor.subjectId, 'run.commit', ctx.key, payloadDigest, { runId, receiptId: receipt.id }, now, deps.config.idempotencyHours);
  await record(session, {
    principal: actorPrincipal(deps, session, workspaceId, actor), operation: 'run.commit', resource: { kind: 'run', id: runId }, decision: 'allowed', policyVersion: NO_POLICY,
    requestId: ctx.requestId, traceId: row.trace_id, payload: { runId, attemptId: attempt.attempt_id, fencingToken: body.fencingToken, outputDigest: body.validatedOutputDigest, outputs: published.outputs.length },
  });
  return { receipt, run: toRun(session.tenantId, done, await selectAttempts(session, workspaceId, runId)), replay: false };
}

/** CommitReceipt of the v1 contract from what the publisher returned (the same in the live commit and in the reconciler recovery). */
export function commitReceipt(input: { runId: string; attemptId: string; fencingToken: number; published: PublishResult; lineageEventId: string; key: string; now: Date }): CommitReceipt {
  return assertValid<CommitReceipt>('CommitReceipt', {
    id: uid(), runId: input.runId, attemptId: input.attemptId, fencingToken: input.fencingToken, outputs: input.published.outputs, outputChecksums: input.published.outputChecksums,
    committedAt: input.now.toISOString(), lineageEventId: input.lineageEventId, idempotencyKey: input.key,
  });
}

/** Event `run.committed` in the outbox: your id is the `lineageEventId` of the receipt when the publisher is the default (no tables); with tables the id is the one of the line recorded by the catalog. */
async function committedEvent(session: TenantSession, row: RunRow, outputDigest: string, cause: string): Promise<string> {
  const { rows } = await session.query<{ event_id: string }>(
    `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
     VALUES ($1, $2, $3, $4, 'run.committed', $5, $6, $7::jsonb) RETURNING event_id`,
    [session.tenantId, row.workspace_id, row.run_id, row.revision, cause, row.trace_id, JSON.stringify({ resource: { tenantId: session.tenantId, workspaceId: row.workspace_id, kind: 'run', id: row.run_id, version: '1' }, change: 'state_changed', digest: outputDigest })]);
  return rows[0]!.event_id;
}
