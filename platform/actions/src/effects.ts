import {lockActionAdmissions,actionState} from './action-lifecycle-state.ts';
// DAT-126. External effects after Approv: aviso/webhook by notification destinations (DAT-82), the ONLY Outgoing Actions. Upload is queued in the
// same call transaction (only exists after it confirms) and sent by the gateway worker, which respects the closed list of hosts. Failed to queue
// or when sending never undoes the edition: it stays on the receipt, with attempts, and can be resent. The receipt only keeps calls and codes: never URL, secret or body.
import { randomUUID } from 'node:crypto';
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, assertValid } from '@datacube/contracts-ts';
import type { ActionEffectReceipt } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadAction } from './definitions.ts';
import { audit, authorize } from './runtime.ts';
import type { ActionsContext, Runtime } from './runtime.ts';
import { loadInvocationById, loadProposal } from './store.ts';

type QueueError = 'destination_unavailable' | 'not_allowed' | 'rate_limited' | 'unavailable';
interface EffectRow { effect_id: string; invocation_id: string; idx: number; destination_id: string; label: string; deliveries: string[]; queue_error: QueueError | null; created_at: Date; updated_at: Date }
const columns = 'effect_id, invocation_id, idx, destination_id, label, deliveries, queue_error, created_at, updated_at';
const errorOf = (error: unknown): QueueError => error instanceof Refusal ? (error.status === 429 ? 'rate_limited' : error.status === 404 ? 'destination_unavailable' : error.status === 403 ? 'not_allowed' : 'unavailable') : 'unavailable';
const notQueued: Record<QueueError, string> = {
  destination_unavailable: 'The notification destination is not available to the person who applied the Action. Check the destination and resend.',
  not_allowed: 'The person who applied the Action is not allowed to use this destination. Ask an admin for access and resend.',
  rate_limited: 'Too many notifications were sent in the last minute. Resend in a moment.',
  unavailable: 'The notification could not be queued. Resend in a moment.',
};
const sendErrors: Record<string, string> = { destination_denied: 'the destination is not allowed', unavailable: 'the destination is unavailable', network: 'a network problem', rejected: 'the destination rejected it', timeout: 'a timeout', authorization: 'a permission change', interrupted: 'an interruption' };

/** Line up in a subtransaction: failure here only marks the receipt, the edition already made stays. */
async function queue(rt: Runtime, s: TenantSession, who: ResolvedIdentity, destinationId: string, invocationId: string, key: string, ctx: ActionsContext): Promise<{ id: string } | { error: QueueError }> {
  if (!rt.notifications) return { error: 'unavailable' };
  await s.query('SAVEPOINT action_effect');
  try {
    const id = await rt.notifications.enqueue(s, who, destinationId, invocationId, key, ctx);
    await s.query('RELEASE SAVEPOINT action_effect');
    return { id };
  } catch (error) {
    await s.query('ROLLBACK TO SAVEPOINT action_effect');
    await s.query('RELEASE SAVEPOINT action_effect');
    return { error: errorOf(error) };
  }
}

/** Shoots the effects of the definition, called only after the invocation is recorded in the transaction. */
export async function fireEffects(rt: Runtime, s: TenantSession, who: ResolvedIdentity, spec: unknown, invocationId: string, ctx: ActionsContext): Promise<void> {
  const effects = (spec as { effects?: Array<{ destinationId: string; label: string }> }).effects ?? [];
  for (const [idx, effect] of effects.entries()) {
    const sent = await queue(rt, s, who, effect.destinationId, invocationId, `${invocationId}-${idx}-1`, ctx);
    await s.query("INSERT INTO acoes.action_effects (tenant_id, workspace_id, effect_id, invocation_id, idx, kind, destination_id, label, deliveries, queue_error) VALUES ($1,$2,$3,$4,$5,'notification',$6,$7,$8::jsonb,$9)",
      [s.tenantId, who.principal.workspaceId, `eff-${randomUUID()}`, invocationId, idx, effect.destinationId, effect.label, JSON.stringify('id' in sent ? [sent.id] : []), 'error' in sent ? sent.error : null]);
  }
}

async function receipt(rt: Runtime, s: TenantSession, who: ResolvedIdentity, row: EffectRow, ctx: ActionsContext,archived=false): Promise<ActionEffectReceipt> {
  const last = row.deliveries[row.deliveries.length - 1];
  const status = last && rt.notifications ? (await rt.notifications.status(s, who.principal.workspaceId, [last])).get(last) : undefined;
  const state = status?.state ?? 'not_queued';
  const attempts = status?.attempts ?? 0;
  const why = status?.lastError ? sendErrors[status.lastError] ?? 'an error' : null;
  const summary = state === 'delivered' ? `Delivered on attempt ${attempts}.`
    : state === 'sending' ? `Sending (attempt ${attempts}).`
    : state === 'queued' ? (attempts ? `Attempt ${attempts} failed${why ? ` because of ${why}` : ''}. It will retry automatically.` : 'Waiting to be sent.')
    : state === 'failed' ? `Failed after ${attempts} attempts${why ? ` because of ${why}` : ''}. The change to the objects was kept. You can resend.`
    : notQueued[row.queue_error ?? 'unavailable'];
  const destinationType = rt.notifications ? await rt.notifications.destinationType(s, who, row.destination_id, ctx) : null;
  return assertValid<ActionEffectReceipt>('ActionEffectReceipt', {
    id: row.effect_id, invocationId: row.invocation_id, index: row.idx, kind: 'notification', destinationId: row.destination_id, destinationType, label: row.label, state, attempts, sends: row.deliveries.length,
    summary:archived?summary+' Re-sending is unavailable while the proposal or Action is archived.':summary, canResend: !archived&&(state === 'failed' || state === 'not_queued'), createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  });
}

/** Receipts of the effects of a summons (who reads the invocation has already been authorized by the caller). */
export async function effectReceipts(rt: Runtime, s: TenantSession, who: ResolvedIdentity, invocationId: string, ctx: ActionsContext): Promise<ActionEffectReceipt[]> {
  const rows = (await s.query<EffectRow>(`SELECT ${columns} FROM acoes.action_effects WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3 ORDER BY idx`, [s.tenantId, who.principal.workspaceId, invocationId])).rows;
  const invocation=await loadInvocationById(s,who.principal.workspaceId,invocationId),proposal=invocation?await loadProposal(s,who.principal.workspaceId,invocation.proposal_id):null;
  const out: ActionEffectReceipt[] = [];
  for (const row of rows) out.push(await receipt(rt, s, who, row, ctx,!!proposal?.archived_at||!!(proposal&&(await actionState(s,who.principal.workspaceId,proposal.action_id)).archived_at)));
  return out;
}

/** POST /v1/action-effects/{id}/resend: re-submitting an effect that failed or did not even join the queue. */
export async function resendEffect(rt: Runtime, s: TenantSession, who: ResolvedIdentity, effectId: string, ctx: ActionsContext): Promise<ActionEffectReceipt | Denied> {
  const workspaceId = who.principal.workspaceId;
  const peek=(await s.query<EffectRow>(`SELECT ${columns} FROM acoes.action_effects WHERE tenant_id=$1 AND workspace_id=$2 AND effect_id=$3`,[s.tenantId,workspaceId,effectId])).rows[0];if(!peek)return hidden();
  const invocation=await loadInvocationById(s,workspaceId,peek.invocation_id),descriptor=invocation?await loadProposal(s,workspaceId,invocation.proposal_id):null;
  if(!descriptor)return hidden();await lockActionAdmissions(s,workspaceId,[descriptor.action_id]);if((await actionState(s,workspaceId,descriptor.action_id)).archived_at)return hidden();
  const proposal=invocation?await loadProposal(s,workspaceId,invocation.proposal_id,true):null;
  if(!invocation||!proposal||proposal.archived_at)return hidden();
  const row=(await s.query<EffectRow>(`SELECT ${columns} FROM acoes.action_effects WHERE tenant_id=$1 AND workspace_id=$2 AND effect_id=$3 FOR UPDATE`,[s.tenantId,workspaceId,effectId])).rows[0];if(!row||row.invocation_id!==invocation.invocation_id)return hidden();
  const decision = await authorize(rt, s, who, proposal.action_id, 'invoke', ctx);
  if (decision instanceof Denied) return decision;
  const current = await receipt(rt, s, who, row, ctx);
  if (!current.canResend) return new Denied(409, 'invalid_transition', [{ field: 'effect', reason: 'conflict' }]);
  const sent = await queue(rt, s, who, row.destination_id, row.invocation_id, `${effectId}-${row.deliveries.length + 1}`, ctx);
  const updated = (await s.query<EffectRow>(`UPDATE acoes.action_effects SET deliveries=$4::jsonb, queue_error=$5, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND effect_id=$3 RETURNING ${columns}`,
    [s.tenantId, workspaceId, effectId, JSON.stringify('id' in sent ? [...row.deliveries, sent.id] : row.deliveries), 'error' in sent ? sent.error : null])).rows[0]!;
  await audit(s, who, ctx, { operation: 'actions.effect.resend', resource: { kind: 'action-invocation', id: row.invocation_id, version: 'r1' }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { effect: effectId, queued: 'id' in sent } });
  return receipt(rt, s, who, updated, ctx);
}

/** What the gateway of notifications can tell fate about the invocation: only action name and state. Those who do not read the action see nothing. */
export async function invocationEvent(rt: Runtime, s: TenantSession, who: ResolvedIdentity, invocationId: string, ctx: ActionsContext): Promise<{ name: string; state: string; actionId: string } | null> {
  const invocation = await loadInvocationById(s, who.principal.workspaceId, invocationId);
  const proposal = invocation ? await loadProposal(s, who.principal.workspaceId, invocation.proposal_id) : null;
  if (!invocation || !proposal) return null;
  const decision = await authorize(rt, s, who, proposal.action_id, 'read', ctx);
  if (decision instanceof Denied) return null;
  const action = await loadAction(s, who.principal.workspaceId, proposal.action_id, proposal.action_version_no);
  return action ? { name: `Action ${proposal.action_id}`, state: 'applied', actionId: proposal.action_id } : null;
}
