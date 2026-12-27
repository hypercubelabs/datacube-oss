import {lockActionAdmissions,actionState} from './action-lifecycle-state.ts';
// Human approval (Approval). Only one session of person approves or rejects: service account, Tess (which always acts by delegation) and any delegated caller are refused
// here, in the service, and not only on the route. The decision ties the subject, preview, input, version of the definition, read revisions, version of the
// The Commission has not yet adopted a proposal for a directive on the protection of the environment.
import { proposalMediaReadable } from './media-access.ts';
import { rulesProposalAccess } from './rules.ts';
import { NO_POLICY } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { Approval, ApprovalRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { randomUUID } from 'node:crypto';
import { loadAction } from './definitions.ts';
import { approvalColumns, inputDigestOf, previewDigestOf, readSetDigestOf, requiresSeparation } from './model.ts';
import type { ApprovalRow, InvalidReason, ProposalRow, Versioned } from './model.ts';
import { approver } from './protocols.ts';
import { audit, authorize, trail } from './runtime.ts';
import type { ActionsContext, Runtime } from './runtime.ts';
import { loadApprovalById, loadInvocationOf, loadProposal, setApprovalState, setProposalState } from './store.ts';
import { approvalView, effectiveProposalState, proposalView } from './views.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const conflict = (field: string, code: 'invalid_transition' | 'revision_conflict' = 'invalid_transition'): Denied => new Denied(409, code, [{ field, reason: 'conflict' }]);

/** The person who asked for approval is not a person in his own session: he refuses, with the attempt on the trail. */
async function refuseNonHuman(session: TenantSession, identity: ResolvedIdentity, context: ActionsContext, operation: string, resource: { kind: string; id: string }, reason: string): Promise<Denied> {
  await audit(session, identity, context, { operation, resource, decision: 'denied', policyVersion: NO_POLICY, payload: { reason } });
  return new Denied(403, 'forbidden', [{ field: 'subject', reason: 'denied' }]);
}

/** It registers in the status of the proposal that it is no longer valid. Caller returns the refusal afterwards: the transaction confirms the state and track. */
async function invalidate(rt: Runtime, session: TenantSession, workspaceId: string, row: ProposalRow, reason: InvalidReason): Promise<void> {
  await setProposalState(session, workspaceId, row.proposal_id, 'invalidated', reason, rt.now());
}

/**
 * * POST /v1/action-proposals/{id}/applicable. `ifMatch` is the revision of the proposal that the person saw (the ETag of the proposal). Approving or rejecting requires the
 * exact preview and entry (digests) that the person saw; any difference is 409 and nothing is recorded beyond the track (and the state `expired`/`invalidated` of the proposal).
 */
export async function decideProposal(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, proposalId: string, request: unknown, ifMatch: number, idempotencyKey: string, context: ActionsContext): Promise<Versioned<Approval> | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (!isValid('ApprovalRequest', request)) throw invalid('body');
  if (!Number.isSafeInteger(ifMatch) || ifMatch < 1) throw invalid('if-match');
  const body = request as ApprovalRequest;
  const resource = { kind: 'action-proposal', id: proposalId };
  const who = approver({ subjectKind: principal.subjectKind, delegated: identity.delegate !== null, subjectId: principal.subjectId, originSubjectId: '', separationOfDuties: false });
  if (!who.accepted) return refuseNonHuman(session, identity, context, 'actions.approval.decide', resource, who.code);

  const descriptor=await loadProposal(session,workspaceId,proposalId);if(!descriptor)return hidden();
  await lockActionAdmissions(session,workspaceId,[descriptor.action_id]);if((await actionState(session,workspaceId,descriptor.action_id)).archived_at)return hidden();
  const peek = await loadProposal(session, workspaceId, proposalId,true);
  if (!peek||peek.archived_at) return hidden();
  const decision = await authorize(rt, session, identity, peek.action_id, 'approve', context);
  if (decision instanceof Denied) return decision;
  const payloadDigest = digest({ workspaceId, proposalId, ifMatch, previewDigest: body.previewDigest, inputDigest: body.inputDigest, decision: body.decision });
  const started = await beginIdempotent<Versioned<Approval>>(session, principal.subjectId, 'action.approve', idempotencyKey, payloadDigest);
  if (started.replay) return await proposalMediaReadable(rt, session, identity, peek, context) ? started.replay : hidden();

  // From here on, the proposal is stuck: two decisions, or a decision and an invocation, never go together.
  const row = (await loadProposal(session, workspaceId, proposalId, true))!;
  if (!await proposalMediaReadable(rt, session, identity, row, context)) return hidden();
  const now = rt.now();
  const deny = async (reason: string, denied: Denied): Promise<Denied> => {
    await audit(session, identity, context, { operation: 'actions.approval.decide', resource: { kind: 'action-proposal', id: proposalId, version: `r${row.revision}` }, decision: 'denied', policyVersion: decision.policyVersion, payload: { reason, decision: body.decision } });
    return denied;
  };
  if (effectiveProposalState(row, now) === 'expired' && (row.state === 'preview' || row.state === 'approved')) {
    await setProposalState(session, workspaceId, proposalId, 'expired', null, now);
    return deny('proposal_expired', new Denied(409, 'invalid_transition', [{ field: 'proposal', reason: 'expired' }]));
  }
  if (row.state !== 'preview') return deny('proposal_not_open', conflict('proposal'));
  if (ifMatch !== row.revision) return deny('stale_revision', conflict('if-match', 'revision_conflict'));
  if (body.previewDigest !== row.preview_digest) return deny('preview_changed', conflict('previewDigest', 'revision_conflict'));
  if (body.inputDigest !== row.input_digest) return deny('input_changed', conflict('inputDigest', 'revision_conflict'));

  const head = await loadAction(session, workspaceId, row.action_id);
  if (!head || head.version_no !== row.action_version_no) {
    await invalidate(rt, session, workspaceId, row, 'definition_changed');
    return deny('definition_changed', conflict('definition'));
  }
  if (inputDigestOf(row.input, row.rules_input) !== row.input_digest || readSetDigestOf(row.read_set) !== row.read_set_digest
    || previewDigestOf({ actionId: row.action_id, versionNo: row.action_version_no, inputDigest: row.input_digest, readSet: row.read_set, effects: row.effects, edits: row.edits }) !== row.preview_digest) {
    await invalidate(rt, session, workspaceId, row, 'digest_mismatch');
    return deny('digest_mismatch', conflict('proposal'));
  }
  // Rule published after the proposal does not invalidate it (ADR-23, item 6): everything that decides access is redone here with the AGORA policy (approve above; reading
  // and writing of each object below) and approval records this version. From approval onward, the invocation requires the same version.
  const separation = approver({ subjectKind: principal.subjectKind, delegated: false, subjectId: principal.subjectId, originSubjectId: row.origin_subject_id, separationOfDuties: requiresSeparation(head.spec) });
  if (!separation.accepted) return deny(separation.code, new Denied(403, 'forbidden', [{ field: 'subject', reason: 'denied' }]));

  // Approving is seeing what is approved: the person reads each object and they continue in the reviews read.
  for (const entry of row.read_set) {
    const read = await rt.ontology.getObject(session, identity, entry.objectId, trail(context));
    if (read instanceof Denied) return deny('read_denied', read);
    if (read.state === 'tombstone') {
      await invalidate(rt, session, workspaceId, row, 'object_removed');
      return deny('object_removed', conflict('readSet', 'revision_conflict'));
    }
    if (read.object.revision !== entry.revision) {
      await invalidate(rt, session, workspaceId, row, 'revision_changed');
      return deny('revision_changed', conflict('readSet', 'revision_conflict'));
    }
    // Removed and revised come before (409 and the proposal is invalidated). The preview shows the proposed value: who approves reads the property that the action writes, or does not approve.
    if (row.effects.some(effect => effect.objectId === entry.objectId && !(effect.property in read.properties))) return deny('read_denied', hidden());
  }

  if (!row.rules_input) {
    for (const effect of row.effects) {
      const access=await rt.ontology.actionObject(session,identity,effect.objectId,[effect.property],false,trail(context));
      if(access instanceof Denied)return deny('write_denied',hidden());
    }
  }
  if (row.rules_input) {
    const access = await rulesProposalAccess(rt,session,identity,row,context);
    if (access instanceof Denied) return deny('edit_denied', hidden());
  }
  const approving = body.decision === 'approve';
  const approvalId = `apv-${randomUUID()}`;
  const expiresAt = approving ? new Date(Math.min(now.getTime() + head.spec.approvalTtlSeconds * 1000, row.expires_at.getTime())) : now;
  const inserted = await session.query<ApprovalRow>(
    `INSERT INTO acoes.approvals (tenant_id, workspace_id, approval_id, proposal_id, preview_digest, input_digest, definition_version, read_set_digest, subject_id, subject_kind, state, policy_version, decided_at, expires_at, revision, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'human', $10, $11, $12, $13, 1, $14) RETURNING ${approvalColumns}`,
    [session.tenantId, workspaceId, approvalId, proposalId, row.preview_digest, row.input_digest, `v${row.action_version_no}`, row.read_set_digest, principal.subjectId, approving ? 'approved' : 'rejected', decision.policyVersion, now, expiresAt, body.reason ?? null],
  );
  const proposalRevision = await setProposalState(session, workspaceId, proposalId, approving ? 'approved' : 'rejected', null, now);
  await audit(session, identity, context, { operation: 'actions.approval.decide', resource: { kind: 'approval', id: approvalId, version: 'r1' }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { proposal: proposalId, decision: body.decision, preview: row.preview_digest, expiresAt: expiresAt.toISOString(), ...(body.reason ? { reason: body.reason } : {}) } });
  const view = approvalView(rt, { tenantId: session.tenantId, workspaceId }, inserted.rows[0]!, proposalRevision);
  await finishIdempotent(session, principal.subjectId, 'action.approve', idempotencyKey, payloadDigest, view);
  return view;
}

/**
 * Revoke approval before invocation. Only the approver can revoke it, using their own session.
 * Revocation is permanent. To try again, create a new proposal.
 * This is an internal service because the v1 contract has no revocation route.
 */
export async function revokeApproval(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, approvalId: string, context: ActionsContext): Promise<Versioned<Approval> | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const resource = { kind: 'approval', id: approvalId };
  const who = approver({ subjectKind: principal.subjectKind, delegated: identity.delegate !== null, subjectId: principal.subjectId, originSubjectId: '', separationOfDuties: false });
  if (!who.accepted) return refuseNonHuman(session, identity, context, 'actions.approval.revoke', resource, who.code);
  const peek = await loadApprovalById(session, workspaceId, approvalId);
  if (!peek) return hidden();
  const proposalPeek = (await loadProposal(session, workspaceId, peek.proposal_id))!;
  if (!await proposalMediaReadable(rt, session, identity, proposalPeek, context)) return hidden();
  const decision = await authorize(rt, session, identity, proposalPeek.action_id, 'approve', context);
  if (decision instanceof Denied) return decision;
  // Same order of invocation lock: proposal, then approval.
  const proposal = (await loadProposal(session, workspaceId, peek.proposal_id, true))!;
  const approval = (await loadApprovalById(session, workspaceId, approvalId, true))!;
  const deny = async (reason: string, denied: Denied): Promise<Denied> => {
    await audit(session, identity, context, { operation: 'actions.approval.revoke', resource: { kind: 'approval', id: approvalId, version: `r${approval.revision}` }, decision: 'denied', policyVersion: decision.policyVersion, payload: { reason } });
    return denied;
  };
  if (approval.subject_id !== principal.subjectId) return deny('not_approver', new Denied(403, 'forbidden', [{ field: 'subject', reason: 'denied' }]));
  if (approval.state !== 'approved' || (await loadInvocationOf(session, workspaceId, proposal.proposal_id))) return deny('not_revocable', conflict('approval'));
  const revision = await setApprovalState(session, workspaceId, approvalId, 'revoked', rt.now());
  await audit(session, identity, context, { operation: 'actions.approval.revoke', resource: { kind: 'approval', id: approvalId, version: `r${revision}` }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { proposal: proposal.proposal_id } });
  const fresh = (await loadApprovalById(session, workspaceId, approvalId))!;
  return approvalView(rt, { tenantId: session.tenantId, workspaceId }, fresh, proposal.revision);
}

/** GET /v1/approvals/{id}. The decision is only visible to those who also read the proposal preview (objects and columns); otherwise 404. */
export async function getApproval(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, approvalId: string, context: ActionsContext): Promise<Versioned<Approval> | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await loadApprovalById(session, workspaceId, approvalId);
  if (!row) return hidden();
  const proposal = (await loadProposal(session, workspaceId, row.proposal_id))!;
  const decision = await authorize(rt, session, identity, proposal.action_id, 'read', context);
  if (decision instanceof Denied) return decision;
  const preview = await proposalView(rt, session, identity, proposal, context);
  if (preview instanceof Denied) return preview;
  await audit(session, identity, context, { operation: 'actions.approval.read', resource: { kind: 'approval', id: approvalId, version: `r${row.revision}` }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { proposal: row.proposal_id } });
  return approvalView(rt, { tenantId: session.tenantId, workspaceId }, row, proposal.revision);
}

