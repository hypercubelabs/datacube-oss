// Refuses NOT to undo the transaction. When the policy denies (or the "does not exist" resource for those asking), the
// path of decision recorded by decideAndAudit must survive: launch the refusal within the transaction would undo it.
// the catalog operations return `Denied` in these cases; whoever calls (the route) launches `refusal` after COMMIT,
// with `unwrap`. Refusals of validation, conflict (409) and dependency (503) remain exceptions: nothing was recorded
// that need to survive.
import { Refusal } from '@datacube/contracts-ts';
import type { ProblemCode, ProblemDetail, ProblemExtras, ProblemStatus } from '@datacube/contracts-ts';

export class Denied {
  readonly refusal: Refusal;
  constructor(status: ProblemStatus, code: ProblemCode, details: ProblemDetail[] = [], extras?: ProblemExtras) {
    this.refusal = new Refusal(status, code, details, extras);
  }
}

/** By id, "not allowed" and "does not exist" respond equal (404): no confirmation of existence outside access. */
export const hidden = (): Denied => new Denied(404, 'not_found');

/** Returns the value or throws the saved refusal (call out the transaction that recorded the track). */
export function unwrap<T>(value: T | Denied): T {
  if (value instanceof Denied) throw value.refusal;
  return value;
}
