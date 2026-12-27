// Lease Reconciliator (by tenant). Lease defeated = the old attempt loses the right (state `expired`) and another is born,
// with fencing token larger, for the next worker to withdraw; the old never renews or confirms, even if the process
// hers is alive and come back (fence_stale). Absolute limit expired = timeout, no retry. Cancellation pending becomes cancelled.
//
// Run with outputs (DAT-36): Before repeating or closing the unsuccessful attempt, the reconciler solves what she may have published, in two questions to
// the publisher, each in a SAVEPOINT:
//   1. `recover` (run in `running`): Has the commit happened (lost response, or drop after physical commit and before COMMIT of database)? If so, do not repeat:
//      concludes the run with the receipt and the attempt is `succeeded`. Refuses DEFINITIVA of the record (policy revoked after the physical commit, basis that
//      changed) does not hold the run: he FALHA with the real motive after step 2.
//   2. `abandon` (any unsuccessful closure: expired lease, limit, cancellation, definitive refusal): the attempt advanced the PHYSICAL pointer without logical record?
//      Then \`main\` returns to the parent of the orphaned snapshot by compare-and-swap, the snapshot is removed and the staging and the try files are discarded. The
//      orphan is never adopted and no new attempt is born on a pointer ahead (it would fail forever at the base).
// Consultation that fails (physical catalog out of the air, pointer that is no longer the orphan, inconsistency) postpones the attempt: nothing is decided in the dark. The
// postponement has a limit (`recoverDeferSeconds` after the end of the lease): expired, the run fails with the \`unverified\` motive, and the trail records abandonment.
// exits at most once per interval (`recoverAuditSeconds`), not every pass.
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { Refusal, uid } from '@datacube/contracts-ts';
import { systemPrincipal } from './deps.ts';
import type { Deps, PublishResult } from './deps.ts';
import { failures, publicationReasonOf } from './failures.ts';
import type { PublicationReason } from './failures.ts';
import { closeAttempt, createAttempt, fencingOf, selectAttempt, selectRun, transitionRun } from './store.ts';
import type { AttemptRow, RunRow } from './store.ts';
import { commitKeyOf } from './publication.ts';
import { commitReceipt } from './worker.ts';

export interface ReconcileReport {
  /** Attempts with lease or expired limit that have been closed. */
  expired: number;
  /** Of these, those who won a new (retry) attempt. */
  retried: number;
  /** Unresolved cancellations confirmed because the worker is missing. */
  canceled: number;
  /** Runs that burst the absolute limit (expire without retry). */
  timedOut: number;
  /** Runs that lost the lease at all attempts. */
  exhausted: number;
  /** Runs whose commit had already happened (lost response or fall after physical commit): completed with receipt, without further attempt. */
  recovered: number;
  /** Attempts that stayed as they are because the commit query failed (physical catalog off-air...): the next round tries again. */
  deferred: number;
  /** Undone orphaned physical snapshots (`main` returned to his parent) before abandoning the attempt. */
  reverted: number;
  /** Runs that failed because the commit record was definitively rejected (repeated policy, basis that changed). */
  refused: number;
  /** Runs that failed because the commit query did not resolve within the deadline (`unverified`). */
  gaveUp: number;
}

export const SYSTEM_RECONCILER = 'system-runs-reconciler';

/** Runs `fn` inside a SAVEPOINT: if you launch, what she wrote on the database is undone and the error goes up. */
async function savepoint<T>(session: TenantSession, name: string, fn: () => Promise<T>): Promise<T> {
  await session.query(`SAVEPOINT ${name}`);
  try {
    const value = await fn();
    await session.query(`RELEASE SAVEPOINT ${name}`);
    return value;
  } catch (error) {
    await session.query(`ROLLBACK TO SAVEPOINT ${name}`);
    await session.query(`RELEASE SAVEPOINT ${name}`);
    throw error;
  }
}

type Settled =
  | { kind: 'recovered' }
  /** Nothing published or already undone: it follows the normal path of attempt. */
  | { kind: 'clean' }
  /** Record definitively refused (and the orphan, if it had, undone): run fails with this reason. */
  | { kind: 'refused'; reason: PublicationReason }
  | { kind: 'deferred' }
  | { kind: 'gave_up'; code: string };

/** He concludes the running (> committing -> succeeded) with what the publisher recovered. */
async function completeRecovered(deps: Deps, session: TenantSession, now: Date, run: RunRow, attempt: AttemptRow, requestId: string, published: PublishResult): Promise<void> {
  if (!published.lineageEventId || published.outputChecksums.length === 0) throw new Error('the publisher did not return the commit lineage and checksums');
  const committing = await transitionRun(session, now, run, 'committing', requestId);
  await closeAttempt(session, now, attempt, 'succeeded', 'succeeded', published.outputChecksums[0]);
  const receipt = commitReceipt({
    runId: run.run_id, attemptId: attempt.attempt_id, fencingToken: fencingOf(attempt), published, lineageEventId: published.lineageEventId, key: commitKeyOf(attempt.attempt_id), now,
  });
  await transitionRun(session, now, committing, 'succeeded', requestId, { receipt });
  await record(session, {
    principal: systemPrincipal(session.tenantId, run.workspace_id, SYSTEM_RECONCILER, now), operation: 'run.commit_recovered', resource: { kind: 'run', id: run.run_id }, decision: 'allowed', policyVersion: NO_POLICY,
    requestId, traceId: run.trace_id, payload: { runId: run.run_id, attemptId: attempt.attempt_id, fencingToken: fencingOf(attempt), outputs: published.outputs.length },
  });
}

/** Passing fault or inconsistency: postpone (with audit at most once per interval) or, after the end of the lease, give up. */
async function defer(deps: Deps, session: TenantSession, now: Date, run: RunRow, attempt: AttemptRow, requestId: string, error: unknown): Promise<Settled> {
  const principal = systemPrincipal(session.tenantId, run.workspace_id, SYSTEM_RECONCILER, now);
  const resource = { kind: 'run', id: run.run_id };
  const reason = error instanceof Refusal ? error.code : error instanceof RangeError ? 'inconsistent' : 'error';
  if (now.getTime() - attempt.expires_at.getTime() > deps.config.recoverDeferSeconds * 1000) return { kind: 'gave_up', code: reason };
  // The range is measured by the database clock (the same as stamping the audit), not by the service's injectable clock.
  const recent = await session.query(
    `SELECT 1 FROM fundacao.audit WHERE tenant_id = $1 AND workspace_id = $2 AND operation = 'run.commit_recover_deferred' AND resource_id = $3
        AND occurred_at > clock_timestamp() - make_interval(secs => $4) LIMIT 1`,
    [session.tenantId, run.workspace_id, run.run_id, deps.config.recoverAuditSeconds]);
  if (recent.rowCount === 0) {
    await record(session, {
      principal, operation: 'run.commit_recover_deferred', resource, decision: 'denied', policyVersion: NO_POLICY, requestId, traceId: run.trace_id,
      payload: { runId: run.run_id, attemptId: attempt.attempt_id, reason },
    });
  }
  return { kind: 'deferred' };
}

/** The two questions to the publisher (recover and abandon) of an attempt to run with exits that will cease to exist. */
async function settleOutputs(deps: Deps, session: TenantSession, now: Date, run: RunRow, attempt: AttemptRow, requestId: string, report: ReconcileReport): Promise<Settled> {
  const principal = systemPrincipal(session.tenantId, run.workspace_id, SYSTEM_RECONCILER, now);
  const resource = { kind: 'run', id: run.run_id };
  let refusal: Refusal | null = null;
  if (run.state === 'running' && attempt.state === 'running' && deps.publisher.recover) {
    try {
      const recovered = await savepoint(session, 'dc_recover', async () => {
        const published = await deps.publisher.recover!(session, { run, attempt, now, requestId });
        if (!published) return false;
        await completeRecovered(deps, session, now, run, attempt, requestId, published);
        return true;
      });
      if (recovered) return { kind: 'recovered' };
    } catch (error) {
      // DEFINITIVA refusal of registration: it would not delay (learn run) or adopt the snapshot (burraria a revocation). The orphan is undone just below.
      if (error instanceof Refusal && error.status < 500) refusal = error;
      else return defer(deps, session, now, run, attempt, requestId, error);
    }
  }
  if (deps.publisher.abandon) {
    try {
      const { reverted } = await savepoint(session, 'dc_abandon', () => deps.publisher.abandon!(session, { run, attempt, now, requestId }));
      if (reverted) {
        report.reverted++;
        await record(session, {
          principal, operation: 'run.commit_reverted', resource, decision: 'allowed', policyVersion: NO_POLICY, requestId, traceId: run.trace_id,
          payload: { runId: run.run_id, attemptId: attempt.attempt_id, snapshotId: reverted.snapshotId, restoredTo: reverted.parentSnapshotId, cause: refusal ? refusal.code : 'attempt_abandoned' },
        });
      }
    } catch (error) {
      return defer(deps, session, now, run, attempt, requestId, error);
    }
  }
  if (refusal) {
    await record(session, {
      principal, operation: 'run.commit_recover_refused', resource, decision: 'denied', policyVersion: NO_POLICY, requestId, traceId: run.trace_id,
      payload: { runId: run.run_id, attemptId: attempt.attempt_id, reason: refusal.code },
    });
    return { kind: 'refused', reason: publicationReasonOf(refusal) };
  }
  return { kind: 'clean' };
}

/** Reconciliate until `limit` unsuccessful attempts of the session tenant. Impotent: rerun does not repeat anything. */
export async function reconcileExpired(deps: Deps, session: TenantSession, options: { requestId: string; limit?: number } ): Promise<ReconcileReport> {
  const now = deps.now();
  const report: ReconcileReport = { expired: 0, retried: 0, canceled: 0, timedOut: 0, exhausted: 0, recovered: 0, deferred: 0, reverted: 0, refused: 0, gaveUp: 0 };
  const { rows } = await session.query<{ run_id: string; workspace_id: string; attempt_id: string }>(
    `SELECT run_id, workspace_id, attempt_id FROM fundacao.run_attempts
      WHERE tenant_id = $1 AND state IN ('preparing', 'running') AND worker_id IS NOT NULL AND (expires_at <= $2 OR deadline_at <= $2)
      ORDER BY expires_at, run_id LIMIT $3`,
    [session.tenantId, now, options.limit ?? 50]);
  for (const stale of rows) {
    // Same lock order of all the rest (run, then try) and conference again: the worker may have renewed now.
    const run = await selectRun(session, stale.workspace_id, stale.run_id, true);
    const attempt = await selectAttempt(session, stale.workspace_id, stale.run_id, stale.attempt_id, true);
    if (!run || !attempt || attempt.worker_id === null || !['preparing', 'running'].includes(attempt.state) || (attempt.expires_at > now && attempt.deadline_at > now)) continue;
    const timedOut = attempt.deadline_at <= now;
    let operation = 'run.lease_expired';
    const principal = systemPrincipal(session.tenantId, run.workspace_id, SYSTEM_RECONCILER, now);
    // Run with exits whose attempt has already passed the first heartbeat: you may have published without the run knowing. Solve before any decision.
    let failWith: PublicationReason | null = null;
    if (run.spec.outputs.length > 0 && attempt.state === 'running') {
      const settled = await settleOutputs(deps, session, now, run, attempt, options.requestId, report);
      if (settled.kind === 'recovered') {
        report.expired++;
        report.recovered++;
        continue;
      }
      if (settled.kind === 'deferred') {
        report.deferred++;
        continue;
      }
      if (settled.kind === 'gave_up') {
        // Cancellation order wins (run ends cancelled); otherwise run fails with clear motive. The physical orphan, if any, could not be undone: stay on the trail.
        const canceled = run.state === 'cancel_requested';
        await closeAttempt(session, now, attempt, canceled ? 'canceled' : 'failed', canceled ? 'canceled' : 'infra');
        await transitionRun(session, now, run, canceled ? 'canceled' : 'failed', options.requestId, canceled ? {} : { failure: failures.publication(run.request_id, 'unverified') });
        await record(session, {
          principal, operation: 'run.commit_recover_abandoned', resource: { kind: 'run', id: run.run_id }, decision: 'denied', policyVersion: NO_POLICY, requestId: options.requestId, traceId: run.trace_id,
          payload: { runId: run.run_id, attemptId: attempt.attempt_id, reason: settled.code, window: deps.config.recoverDeferSeconds },
        });
        report.expired++;
        report.gaveUp++;
        continue;
      }
      if (settled.kind === 'refused') failWith = settled.reason;
    }
    report.expired++;
    if (run.state === 'cancel_requested') {
      await closeAttempt(session, now, attempt, 'canceled', 'canceled');
      await transitionRun(session, now, run, 'canceled', options.requestId);
      report.canceled++;
      operation = 'run.cancel_confirmed';
    } else if (failWith) {
      // The record was definitively rejected: a new attempt would be refused in the same way. Run fails with the true motive.
      await closeAttempt(session, now, attempt, 'failed', 'user_error');
      await transitionRun(session, now, run, 'failed', options.requestId, { failure: failures.publication(run.request_id, failWith) });
      report.refused++;
      operation = 'run.commit_refused';
    } else if (timedOut) {
      await closeAttempt(session, now, attempt, 'expired', 'timeout');
      await transitionRun(session, now, run, 'expired', options.requestId, { failure: failures.timeout(run.request_id) });
      report.timedOut++;
      operation = 'run.timeout';
    } else {
      await closeAttempt(session, now, attempt, 'expired', 'lease_expired');
      if (run.attempt_count < deps.config.maxAttempts) {
        await createAttempt(session, now, run, uid());
        report.retried++;
      } else {
        await transitionRun(session, now, run, 'expired', options.requestId, { failure: failures.leaseLost(run.request_id) });
        report.exhausted++;
      }
    }
    await record(session, {
      principal, operation, resource: { kind: 'run', id: run.run_id }, decision: 'allowed', policyVersion: NO_POLICY,
      requestId: options.requestId, traceId: run.trace_id, payload: { runId: run.run_id, attemptId: attempt.attempt_id, fencingToken: Number(attempt.fencing_token), attemptCount: run.attempt_count },
    });
  }
  return report;
}
