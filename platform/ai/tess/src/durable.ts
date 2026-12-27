// DAT-173 T1: durable core Tess parts: states, transactional events and no-effect stops (lost release, cancellation, uncertain effect).
import type { TenantSession } from '@datacube/db';
import type { TessInvocationReceipt } from '@datacube/contracts-ts';

export type InvocationState = TessInvocationReceipt['state'];
export type EventKind = 'queued' | 'started' | 'step_started' | 'step_completed' | 'model_completed' | 'awaiting_approval' | 'approved' | 'rejected' | 'cancel_requested' | 'finish_requested' | 'cancelled' | 'effect_uncertain' | 'succeeded' | 'failed' | 'lease_expired';
/** States that occupy the conversation (one for conversation). */
export const activeStates: readonly InvocationState[] = ['queued', 'running', 'awaiting_approval', 'cancel_requested', 'effect_uncertain'];
/** States where there is still work on the server; those who expect response continue to wait. */
export const inFlightStates: ReadonlySet<string> = new Set(['queued', 'running', 'cancel_requested']);
export const finalStates: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled']);

/** The lease has passed to another worker (attempt major) or the line has changed status: this worker has moved to without recording anything. */
export class LeaseLost extends Error { constructor() { super('lease_lost'); this.name = 'LeaseLost'; } }
/** The person asked to stop: the worker closes the invocation as `cancelled`. */
export class CancelledRun extends Error { constructor() { super('cancelled'); this.name = 'CancelledRun'; } }
/** The tool may have already rotated and the destination does not let it confirm: nothing is repeated blindly. */
export class EffectUncertain extends Error { readonly tool: string; constructor(tool: string) { super('effect_uncertain'); this.name = 'EffectUncertain'; this.tool = tool; } }
/** Just for tests: simulates the fall of the process at that point. The worker stops without recording anything. */
export class InjectedCrash extends Error { readonly point: string; constructor(point: string) { super(`crash:${point}`); this.name = 'InjectedCrash'; this.point = point; } }

export type EventPayload = Record<string, string | number | null>;
const clean = (payload: EventPayload): EventPayload => {
  const out: EventPayload = {};
  for (const [key, value] of Object.entries(payload).slice(0, 8)) out[key.slice(0, 32)] = typeof value === 'string' ? value.slice(0, 128) : value;
  return out;
};
/**
 * * Saves the event in the same transaction as the change of status. The line of the call has already changed (and is locked) by caller,
 * which serializes max(seq)+1 by invocation: no gap and no repetition. NOTIFY only wakes up; the reader uses the table.
 */
export async function emit(s: TenantSession, workspaceId: string, invocationId: string, attempt: number, kind: EventKind, payload: EventPayload = {}): Promise<number> {
  // Seq is max+1: two competing emitters (the worker and cancellation, for example) chose the same number and one failed with key breach, turning 503.
  // Each emitter first locks its invocation row using FOR NO KEY UPDATE, compatible with the KEY SHARE lock acquired by the event INSERT.
  await s.query('SELECT 1 FROM tess.agent_invocations WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3 FOR NO KEY UPDATE', [s.tenantId, workspaceId, invocationId]);
  const next = await s.query<{ n: string }>('SELECT coalesce(max(seq),0)+1 AS n FROM tess.invocation_events WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3', [s.tenantId, workspaceId, invocationId]);
  const seq = Number(next.rows[0]!.n);
  await s.query('INSERT INTO tess.invocation_events(tenant_id,workspace_id,invocation_id,seq,kind,attempt,payload) VALUES($1,$2,$3,$4,$5,$6,$7)', [s.tenantId, workspaceId, invocationId, seq, kind, attempt, clean(payload)]);
  await s.query('SELECT pg_notify($1,$2)', ['tess_invocation', `${s.tenantId}:${workspaceId}:${invocationId}:${seq}`]);
  return seq;
}
