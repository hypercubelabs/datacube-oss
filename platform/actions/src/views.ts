// The DTOs of the contract v1 (ActionProposal, Approval, ActionInvocation) mounted from the lines. `ObjectRef` are reassembled to QUEM LEE: the reader needs
// to read each object of `readSet` (type policy, line filter, identifier property) and receives the opaque snapshot if he does not read the dataset (DAT-41);
// the review is recorded (the one read by the proposal), not now. Those who do not read one of the objects do not see the proposal (404).
import { proposalMediaReadable } from './media-access.ts';
import { rulesProposalView } from './rules-proposals.ts';
import { Denied } from '@datacube/catalog';
import { assertValid } from '@datacube/contracts-ts';
import type { ActionInvocation, ActionProposal, Approval, ObjectRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { hidden } from '@datacube/catalog';
import { ref, revisionLabel, versionLabel } from './model.ts';
import type { ApprovalRow, ApprovalState, InvocationRow, ProposalRow, ProposalState, ReadEntry, Versioned } from './model.ts';
import { trail } from './runtime.ts';
import { effectReceipts } from './effects.ts';
import type { ActionsContext, Runtime } from './runtime.ts';

/** The status of the proposal as the reader sees it now: expired is `expired` even if the line still says `preview` or `approved`. */
export function effectiveProposalState(row: Pick<ProposalRow, 'state' | 'expires_at'>, now: Date): ProposalState {
  return (row.state === 'preview' || row.state === 'approved') && row.expires_at.getTime() <= now.getTime() ? 'expired' : row.state;
}

export function effectiveApprovalState(row: Pick<ApprovalRow, 'state' | 'expires_at'>, now: Date): ApprovalState {
  return row.state === 'approved' && row.expires_at.getTime() <= now.getTime() ? 'expired' : row.state;
}

/** An object read by those who consult: the ObjectRef in the recorded review and the properties that the reading policy of this person lets see. */
export interface ReadObject {
  ref: ObjectRef;
  columns: ReadonlySet<string>;
}

/** Read each object as the reader and return ObjectRef in the saved revision. Object that the reader does not read: `Denied` (404). */
export async function readObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, entries: readonly ReadEntry[], context: ActionsContext): Promise<Map<string, ReadObject> | Denied> {
  const objects = new Map<string, ReadObject>();
  for (const entry of entries) {
    if (objects.has(entry.objectId)) continue;
    const read = await rt.ontology.getObject(session, identity, entry.objectId, trail(context));
    if (read instanceof Denied) return hidden();
    const base = read.object;
    objects.set(entry.objectId, { ref: { ...base, revision: entry.revision, resource: { ...base.resource, version: revisionLabel(entry.revision) } }, columns: new Set(Object.keys(read.properties)) });
  }
  return objects;
}

/** Only the ObjectRef (for those who do not need to know which properties the reader sees). */
export async function objectRefs(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, entries: readonly ReadEntry[], context: ActionsContext): Promise<Map<string, ObjectRef> | Denied> {
  const objects = await readObjects(rt, session, identity, entries, context);
  return objects instanceof Denied ? objects : new Map([...objects].map(([id, object]) => [id, object.ref]));
}

/**
 * * The proposal as the person who consults sees it. It shows the input and the value proposed, then requires the person to read the object and the property that the effect writes; otherwise it is 404
 * (like not existing): anyone who does not read the column does not find it through someone else's preview.
 */
export async function proposalView(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: ProposalRow, context: ActionsContext, known?: Map<string, ReadObject>): Promise<Versioned<ActionProposal> | Denied> {
  if (row.rules_input) return rulesProposalView(rt,session,identity,row,context);
  if (!(await proposalMediaReadable(rt, session, identity, row, context))) return hidden();
  const scope = { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId };
  const objects = known ?? await readObjects(rt, session, identity, row.read_set, context);
  if (objects instanceof Denied) return objects;
  if (row.effects.some(effect => !objects.get(effect.objectId)?.columns.has(effect.property))) return hidden();
  const value = assertValid<ActionProposal>('ActionProposal', {
    ref: ref(scope, 'action-proposal', row.proposal_id, revisionLabel(row.revision)),
    definition: ref(scope, 'action', row.action_id, versionLabel(row.action_version_no)),
    input: row.input,
    inputDigest: row.input_digest,
    readSet: row.read_set.map(entry => objects.get(entry.objectId)!.ref),
    effects: row.effects.map(effect => ({ target: objects.get(effect.objectId)!.ref, property: effect.property, owner: effect.owner, mode: effect.mode, proposedValue: effect.proposedValue })),
    proposedBy: row.proposed_by,
    proposerSubjectId: row.origin_subject_id,
    createdAt: row.created_at.toISOString(),
    state: effectiveProposalState(row, rt.now()),
    policyVersion: row.policy_version,
    expiresAt: row.expires_at.toISOString(),
    previewDigest: row.preview_digest,
  });
  return { value, revision: row.revision };
}

export function approvalView(rt: Runtime, scope: { tenantId: string; workspaceId: string }, row: ApprovalRow, proposalRevision: number): Versioned<Approval> {
  const value = assertValid<Approval>('Approval', {
    ref: ref(scope, 'approval', row.approval_id, revisionLabel(row.revision)),
    proposal: ref(scope, 'action-proposal', row.proposal_id, revisionLabel(proposalRevision)),
    previewDigest: row.preview_digest,
    inputDigest: row.input_digest,
    definitionVersion: row.definition_version,
    readSetDigest: row.read_set_digest,
    subjectId: row.subject_id,
    subjectKind: row.subject_kind,
    state: effectiveApprovalState(row, rt.now()),
    policyVersion: row.policy_version,
    decidedAt: row.decided_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  });
  return { value, revision: row.revision };
}

/**
 * * Invocation as the person you consult sees it. `ObjectRef` of the receipt are reassembled for the reader (you need to read the objects), unless the caller already has them: who has just applied
 * the action receives the receipt even if the writing has taken the object from the reading itself (line filter): the writing has already been authorized and the ObjectRef does not carry column.
 */
export async function invocationView(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: InvocationRow, proposalRevision: number, approvalRevision: number, context: ActionsContext, known?: Map<string, ObjectRef>): Promise<Versioned<ActionInvocation> | Denied> {
  const scope = { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId };
  const refs = known ?? await objectRefs(rt, session, identity, row.receipt.changed, context);
  if (refs instanceof Denied) return refs;
  const invocationRef = ref(scope, 'action-invocation', row.invocation_id, 'r1');
  const effects = await effectReceipts(rt, session, identity, row.invocation_id, context);
  const value = assertValid<ActionInvocation>('ActionInvocation', {
    ref: invocationRef,
    proposal: ref(scope, 'action-proposal', row.proposal_id, revisionLabel(proposalRevision)),
    approval: ref(scope, 'approval', row.approval_id, revisionLabel(approvalRevision)),
    expectedPreviewDigest: row.expected_preview_digest,
    idempotencyKey: row.idempotency_key,
    policyVersion: row.policy_version,
    state: row.state,
    localReceipt: {
      id: row.receipt.id,
      invocation: invocationRef,
      transactionId: row.receipt.transactionId,
      committedAt: row.receipt.committedAt,
      changedObjects: row.receipt.changed.map(entry => refs.get(entry.objectId)!),
      auditEventId: row.receipt.auditEventId,
      outboxEventIds: row.receipt.outboxEventIds,
      idempotencyKey: row.receipt.idempotencyKey,
    },
    externalEffects: [],
    ...(effects.length ? { effects } : {}),
  });
  return { value, revision: 1 };
}
