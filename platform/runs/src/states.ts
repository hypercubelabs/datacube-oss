// Run and trial states, transitions and commit rule. Pure functions, no database: the service calls them within
// the transaction and tests confront them with the contract protocol vectors (RunTransition and CommitAttempt
// in contracts/fixtures/protocols.json), the same entry and verdict as the oracle of contracts/src/protocols.mjs.
import { Refusal } from '@datacube/contracts-ts';
import type { Attempt, Lease, Run } from '@datacube/contracts-ts';

export type RunState = Run['state'];
export type AttemptState = Attempt['state'];

/** Contract transitions table v1 (like the oracle). Retry is NOT a run transition: run follows `running` and another Attempt is born. */
export const runTransitions: Readonly<Record<RunState, readonly RunState[]>> = {
  accepted: ['queued', 'cancel_requested', 'failed', 'expired'],
  queued: ['preparing', 'cancel_requested', 'failed', 'expired'],
  preparing: ['running', 'cancel_requested', 'failed', 'expired'],
  running: ['committing', 'cancel_requested', 'failed', 'expired'],
  committing: ['succeeded', 'failed'],
  cancel_requested: ['canceled', 'expired'],
  succeeded: [],
  failed: [],
  canceled: [],
  expired: [],
};

export const terminalRunStates: ReadonlySet<RunState> = new Set<RunState>(['succeeded', 'failed', 'canceled', 'expired']);
export const terminalAttemptStates: ReadonlySet<AttemptState> = new Set<AttemptState>(['succeeded', 'failed', 'canceled', 'expired']);
/** States where the attempt still occupies the run (single index `run_attempts_one_live`). */
export const liveAttemptStates: readonly AttemptState[] = ['preparing', 'running', 'committing'];

export function canTransition(from: RunState, to: RunState): boolean {
  return runTransitions[from]?.includes(to) ?? false;
}

/** Transition out of the table: 409 `invalid_transition`. */
export function assertTransition(from: RunState, to: RunState): void {
  if (!canTransition(from, to)) throw new Refusal(409, 'invalid_transition');
}

export type CommitRefusalCode = 'lease_expired' | 'fence_stale' | 'attempt_mismatch' | 'invalid_transition';
export type CommitVerdict = { accepted: true; code: 'accepted' } | { accepted: false; code: CommitRefusalCode };

export interface CommitCheck {
  /** Lease of the attempt that asks for the commit, as recorded. */
  lease: Pick<Lease, 'runId' | 'attemptId' | 'fencingToken' | 'expiresAt'>;
  /** What the worker says (runId, attemptId and the fencing token he received). */
  receipt: { runId: string; attemptId: string; fencingToken: number };
  /** Fencing token in force from the run (the last attempt created). */
  currentFencingToken: number;
  now: string;
  runState: RunState;
}

/**
 * * Rule of commit, in the order of the oracle: defeated lease; fencing of receipt or leaase different from that in force;
 * another attempt; run out of `committing`. Whoever wins the lease never confirms, and the old worker (minor fencing) does not either.
 */
export function checkCommit(input: CommitCheck): CommitVerdict {
  const { lease, receipt, currentFencingToken, now, runState } = input;
  if (Date.parse(lease.expiresAt) <= Date.parse(now)) return { accepted: false, code: 'lease_expired' };
  if (receipt.fencingToken !== currentFencingToken || lease.fencingToken !== currentFencingToken) return { accepted: false, code: 'fence_stale' };
  if (receipt.runId !== lease.runId || receipt.attemptId !== lease.attemptId) return { accepted: false, code: 'attempt_mismatch' };
  if (runState !== 'committing') return { accepted: false, code: 'invalid_transition' };
  return { accepted: true, code: 'accepted' };
}

/** Code of verdict -> refusal of contract. Attempted swapped is the same family of fencing: 409 `fence_stale`. */
export function refusalFor(code: CommitRefusalCode): Refusal {
  return new Refusal(409, code === 'attempt_mismatch' ? 'fence_stale' : code);
}
