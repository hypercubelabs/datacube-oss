// Problem that run loads when it ends unsuccessfully (Run.failure). The v1 contract only has these codes: no free
// text leaves the server, so the detailed cause (OOM, CPU, large output) is in the attempt (run_attempts.outcome).
import { problem } from '@datacube/contracts-ts';
import type { Problem, ProblemExtras } from '@datacube/contracts-ts';

/** Short reason for an SQL query that didn't run (the engine message, no longer with paths or internal names). Only those who can read the run see. */
export type UserErrorDetail = { errorClass: NonNullable<ProblemExtras['errorClass']>; message: string };

/**
 * * Why a run with tables ended without publishing (DAT-36). Goes in the end of the trial account and turns the Run Problem with the code and the
 * real motive instead of the generic "function error".
 */
export type PublicationReason =
  | 'base_changed' // another writer advanced the output dataset: the base of spec is no longer the current
  | 'commit_denied' // the writing policy is no longer valid (repealed) or the commit has been refused
  | 'out_of_scope' // file or dataset out of what spec allows you to write
  | 'schema_mismatch' // the output does not match with the declared schema
  | 'missing_output' // function did not deliver declared dataset
  | 'output_too_large' // the exit is too large for preparation
  | 'input_denied' // policy does not allow (more) to read entry
  | 'input_unavailable' // the entry does not exist, changed or invalid
  | 'input_too_large' // the entry does not fit in the job of the worker
  | 'unverified'; // commit could not be verified within the time limit

const publication: Record<PublicationReason, (requestId: string) => Problem> = {
  base_changed: requestId => problem(409, 'snapshot_conflict', requestId, [{ field: 'run.outputs.expectedSnapshot', reason: 'conflict' }]),
  commit_denied: requestId => problem(403, 'policy_revoked', requestId, [{ field: 'run.outputs', reason: 'denied' }]),
  out_of_scope: requestId => problem(403, 'forbidden', requestId, [{ field: 'run.outputs', reason: 'denied' }]),
  schema_mismatch: requestId => problem(422, 'invalid_schema', requestId, [{ field: 'run.outputs.schema', reason: 'invalid' }]),
  missing_output: requestId => problem(422, 'invalid_schema', requestId, [{ field: 'run.outputs', reason: 'required' }]),
  output_too_large: requestId => problem(429, 'quota_exceeded', requestId, [{ field: 'run.outputs', reason: 'denied' }]),
  input_denied: requestId => problem(403, 'policy_revoked', requestId, [{ field: 'run.inputs', reason: 'denied' }]),
  input_unavailable: requestId => problem(422, 'invalid_schema', requestId, [{ field: 'run.inputs', reason: 'invalid' }]),
  input_too_large: requestId => problem(429, 'quota_exceeded', requestId, [{ field: 'run.inputs', reason: 'denied' }]),
  unverified: requestId => problem(503, 'dependency_unavailable', requestId, [{ field: 'run.outputs', reason: 'expired' }]),
};

export const failures = {
  /** The time of the budget has gone up (run turns `expired`). */
  timeout: (requestId: string): Problem => problem(409, 'lease_expired', requestId),
  /** Memory, CPU or output above budget. */
  quota: (requestId: string, detail?: UserErrorDetail): Problem => problem(429, 'quota_exceeded', requestId, [], detail),
  /** The user function has caused error. */
  userError: (requestId: string, detail?: UserErrorDetail): Problem => problem(422, detail?.errorClass === 'function' ? 'function_error' : 'invalid_schema', requestId, [{ field: 'run.function', reason: 'invalid' }], detail),
  /** Infrastructure failure without any remaining attempts. */
  infra: (requestId: string): Problem => problem(503, 'dependency_unavailable', requestId),
  /** Lease lost in all attempts. */
  leaseLost: (requestId: string): Problem => problem(409, 'lease_expired', requestId),
  /** Input or output in table that could not be read or published (DAT-36): true code and motive. */
  publication: (requestId: string, reason: PublicationReason): Problem => publication[reason](requestId),
};

/**
 * * The true reason for a refusal of the commit. The refusal of content of the publisher (spec or staging scope) is 403 with the `body.*` or `staging` field; snapshot
 * conflict is the basis that changed; schema that does not confer is 422; the rest (policy that denies, dataset that "does not exist" to those who asked) is commit denied.
 */
export function publicationReasonOf(refusal: { status: number; code: string; details: ReadonlyArray<{ field: string }> }): PublicationReason {
  if (refusal.status === 409 && refusal.code === 'snapshot_conflict') return 'base_changed';
  if (refusal.status === 422) return 'schema_mismatch';
  if (refusal.status === 403 && refusal.details.some(detail => detail.field.startsWith('body.') || detail.field === 'staging')) return 'out_of_scope';
  return 'commit_denied';
}
