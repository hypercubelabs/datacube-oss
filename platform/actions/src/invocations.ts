import {lockActionAdmissions,actionState} from './action-lifecycle-state.ts';
// Action call: the only operation of actions that changes an object. Reauthentics (the route solves the Main again, at each request), revaliates everything that the approval assumed
// (see ADR-23, decision 6) and only then records in the same TRANSATION: the change in the object (operational writing with compare-and-swap by the review, which already records the index
// search, the event of the outbox and the writing track), the invocation with the local receipt, the event `action.invocation_committed`, the invocation trail and the receipt
// of idempotence. Refusal returns `Denied` (the transaction only confirms the track and state `expired`/`invalidated` of the proposal) and no effect on the object.
// External effect does not exist: `externalEffects` is always empty. Two submissions = one application: the proposal is locked and there is at most one invocation per proposal.
import { mediaReadable, proposalMediaReadable } from './media-access.ts';
import { isRulesSpec } from './rules-model.ts';
import { planRules, rulesProposalAccess } from './rules.ts';
import type { ObjectRef } from '@datacube/contracts-ts';
import { randomUUID } from 'node:crypto';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { ActionInvocation, ActionInvocationRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { NO_POLICY } from '@datacube/audit';
import { loadAction } from './definitions.ts';
import { inputDigestOf, invocationColumns, previewDigestOf, readSetDigestOf, ref, revisionLabel } from './model.ts';
import type { ApprovalRow, InvalidReason, InvocationRow, ProposalRow, ReadEntry, StoredChange, StoredReceipt, Versioned } from './model.ts';
import type { ActionEdit, TypedValue } from '@datacube/contracts-ts';
import { actionSubmission, approver } from './protocols.ts';
import type { ActionSubmissionInput, ReadRevision } from './protocols.ts';
import { armTransactionTimeout, audit, authorize, trail } from './runtime.ts';
import type { ActionsContext, Runtime } from './runtime.ts';
import { loadApprovalById, loadInvocationById, loadInvocationOf, loadProposal, setApprovalState, setProposalState } from './store.ts';
import { invocationView } from './views.ts';
import { fireEffects } from './effects.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const conflict = (field: string, code: 'invalid_transition' | 'revision_conflict' = 'invalid_transition'): Denied => new Denied(409, code, [{ field, reason: 'conflict' }]);

/**
 * * DAT-187. Approving applies (as in Foundry, where accepting the proposal already records the change): the route calls this right after an approval, with the same
 * person and the same lock of `invoke`. The idempotence key is derived from approval, so repeating does not apply twice.
 */
export async function applyApproval(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, approvalId: string, context: ActionsContext): Promise<Versioned<ActionInvocation> | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const approval = await loadApprovalById(session, workspaceId, approvalId);
  if (!approval) return hidden();
  const proposal = await loadProposal(session, workspaceId, approval.proposal_id);
  if (!proposal) return hidden();
  const scope = { tenantId: session.tenantId, workspaceId };
  const request: ActionInvocationRequest = { proposal: ref(scope, 'action-proposal', proposal.proposal_id, revisionLabel(proposal.revision)), approval: ref(scope, 'approval', approval.approval_id, revisionLabel(approval.revision)), expectedPreviewDigest: approval.preview_digest };
  return invoke(rt, session, identity, request, `apply-${approvalId}`.slice(0, 128), context);
}

/** DAT-187. Keeps the short reason for the application refused in approval (only the approveer, only until there is invocation). */
export async function recordApplyFailure(session: TenantSession, identity: ResolvedIdentity, approvalId: string, reason: string): Promise<void> {
  const workspaceId = identity.principal.workspaceId;
  await session.query(
    `UPDATE acoes.approvals a SET apply_failure = $5 WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.approval_id = $3 AND a.subject_id = $4 AND a.state = 'approved'
       AND NOT EXISTS (SELECT 1 FROM acoes.invocations i WHERE i.tenant_id = a.tenant_id AND i.workspace_id = a.workspace_id AND i.proposal_id = a.proposal_id)`,
    [session.tenantId, workspaceId, approvalId, identity.principal.subjectId, reason.slice(0, 300) || 'failed']);
}

/** POST /v1/action-invocations. */
export async function invoke(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: ActionsContext): Promise<Versioned<ActionInvocation> | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (!isValid('ActionInvocationRequest', request)) throw invalid('body');
  const body = request as ActionInvocationRequest;
  for (const [field, item, kind] of [['proposal', body.proposal, 'action-proposal'], ['approval', body.approval, 'approval']] as const) {
    if (item.tenantId !== session.tenantId || item.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
    if (item.kind !== kind) throw invalid(field);
  }
  const scope = { tenantId: session.tenantId, workspaceId };
  // 30-s limit for the entire transaction, from BEGIN, before any service consultation.
  await armTransactionTimeout(session, 30);

  // Humanless act: only the person who approved, in his own session, invokes. Service and delegation (the Tess) are refused, with the attempt on the trail.
  const who = approver({ subjectKind: principal.subjectKind, delegated: identity.delegate !== null, subjectId: principal.subjectId, originSubjectId: '', separationOfDuties: false });
  if (!who.accepted) {
    await audit(session, identity, context, { operation: 'actions.invoke', resource: { kind: 'action-proposal', id: body.proposal.id }, decision: 'denied', policyVersion: NO_POLICY, payload: { reason: who.code } });
    return new Denied(403, 'approval_required', [{ field: 'subject', reason: 'denied' }]);
  }

  const descriptor=await loadProposal(session,workspaceId,body.proposal.id);if(!descriptor)return hidden();
  await lockActionAdmissions(session,workspaceId,[descriptor.action_id]);if((await actionState(session,workspaceId,descriptor.action_id)).archived_at)return hidden();
  const peek = await loadProposal(session, workspaceId, body.proposal.id,true);
  if (!peek||peek.archived_at) return hidden();
  const peekApproval = await loadApprovalById(session, workspaceId, body.approval.id);
  // Whoever is not the approveer finds nothing by refusal (404); the approveer who has lost permission knows why (403).
  const decision = await authorize(rt, session, identity, peek.action_id, 'invoke', context, () => (peekApproval?.subject_id === principal.subjectId ? new Denied(403, 'policy_revoked') : hidden()));
  if (decision instanceof Denied) return decision;
  const payloadDigest = digest({ workspaceId, proposal: body.proposal.id, approval: body.approval.id, expectedPreviewDigest: body.expectedPreviewDigest });
  const started = await beginIdempotent<Versioned<ActionInvocation>>(session, principal.subjectId, 'action.invoke', idempotencyKey, payloadDigest);
  if (started.replay) {
    const original = await loadAction(session, workspaceId, peek.action_id, peek.action_version_no);
    return original && await mediaReadable(rt, session, identity, [original.spec, peek.input, peek.rules_input, peek.effects, peek.edits], context) ? started.replay : hidden();
  }

  // Locks in the proposed order -> approval (revocation uses the same). From here nothing competitor changes what was read.
  const row = (await loadProposal(session, workspaceId, body.proposal.id, true))!;
  const approval = await loadApprovalById(session, workspaceId, body.approval.id, true);
  const now = rt.now();
  const deny = async (reason: string, denied: Denied): Promise<Denied> => {
    await audit(session, identity, context, { operation: 'actions.invoke', resource: { kind: 'action-proposal', id: row.proposal_id, version: revisionLabel(row.revision) }, decision: 'denied', policyVersion: decision.policyVersion, payload: { reason, approval: body.approval.id } });
    return denied;
  };
  const invalidate = (reason: InvalidReason): Promise<number> => setProposalState(session, workspaceId, row.proposal_id, 'invalidated', reason, now);
  if (!approval) return hidden();
  if (approval.subject_id !== principal.subjectId) return deny('other_subject', new Denied(403, 'approval_required', [{ field: 'approval', reason: 'denied' }]));
  if (approval.proposal_id !== row.proposal_id) return deny('other_proposal', conflict('approval'));
  if (await loadInvocationOf(session, workspaceId, row.proposal_id)) return deny('already_applied', conflict('proposal'));

  const head = await loadAction(session, workspaceId, row.action_id);
  const definition = head && head.version_no === row.action_version_no ? head : null;
  if (!await proposalMediaReadable(rt, session, identity, row, context)) return hidden();
  const timeout = (definition ?? head)?.spec.timeoutSeconds ?? 30;
  // The definition time (which is now known only) replaces the 30 s limit armed at the beginning; the two count from BEGIN.
  if (timeout < 30) await armTransactionTimeout(session, timeout);

  // The entry, readSet and preview are remade from what is in the database: change after approval does not match with the approval digests.
  const effect = row.effects[0];
  if (!row.rules_input && (row.effects.length !== 1 || !effect || row.read_set.length !== 1 || row.read_set[0]!.objectId !== effect.objectId)) return deny('effects', conflict('proposal'));
  const recomputed = inputDigestOf(row.input, row.rules_input) === row.input_digest && readSetDigestOf(row.read_set) === row.read_set_digest
    && previewDigestOf({ actionId: row.action_id, versionNo: row.action_version_no, inputDigest: row.input_digest, readSet: row.read_set, effects: row.effects, edits: row.edits }) === row.preview_digest;

  const submission = (current: ReadRevision[]): ReturnType<typeof actionSubmission> => actionSubmission(submissionInput(scope, principal.subjectId, row, approval, body, decision.policyVersion, now, current));
  const stored: ReadRevision[] = row.read_set.map(entry => ({ objectId: entry.objectId, revision: entry.revision }));
  const first = submission(stored);
  if (!first.accepted) {
    switch (first.code) {
      case 'approval_expired_or_subject':
        // The subject has already been checked: what remains is time.Winned proposal and approval are recorded as expired.
        if (approval.state === 'approved') await setApprovalState(session, workspaceId, approval.approval_id, 'expired', now);
        if (row.state === 'preview' || row.state === 'approved') await setProposalState(session, workspaceId, row.proposal_id, 'expired', null, now);
        return deny('expired', new Denied(403, 'approval_required', [{ field: 'approval', reason: 'expired' }]));
      case 'approval_required':
        return deny(`approval_${approval.state}`, new Denied(403, 'approval_required', [{ field: 'approval', reason: approval.state === 'approved' ? 'invalid' : 'denied' }]));
      case 'policy_revoked':
        await invalidate('policy_changed');
        return deny('policy_changed', new Denied(403, 'policy_revoked'));
      case 'approval_binding':
        return deny('binding', conflict(body.expectedPreviewDigest !== row.preview_digest ? 'expectedPreviewDigest' : 'approval'));
      case 'forbidden':
        return deny('scope', new Denied(403, 'forbidden'));
      default:
        return deny(first.code, conflict('proposal'));
    }
  }
  if (!definition) {
    await invalidate('definition_changed');
    return deny('definition_changed', conflict('definition'));
  }
  const spec = definition.spec;
  if (!recomputed || (isRulesSpec(spec) ? !row.rules_input || !row.edits : !effect || effect.typeId !== spec.step.target.typeId || effect.property !== spec.step.property || effect.owner !== 'operational' || effect.mode !== 'local')) {
    await invalidate('digest_mismatch');
    return deny('digest_mismatch', conflict('proposal'));
  }

  // Reading revalidated with AGORA policy: the person still reads each object and it follows in the review read.
  if(row.rules_input)await rt.ontology.lockActionReadSet(session,identity.principal.workspaceId,row.read_set.map(entry=>entry.objectId),row.edits ?? []);
  const live: ReadRevision[] = [];
  // Values read before applying: they saw the "before" of the object history and log of the action.
  const before = new Map<string, Record<string, TypedValue>>();
  for (const entry of [...row.read_set].sort((a,b)=>a.objectId<b.objectId?-1:a.objectId>b.objectId?1:0)) {
    const read = row.rules_input ? await rt.ontology.actionObject(session,identity,entry.objectId,null,true,trail(context)) : await rt.ontology.getObject(session, identity, entry.objectId, trail(context));
    if (read instanceof Denied) return deny('read_denied', row.rules_input ? hidden() : new Denied(403, 'policy_revoked'));
    if (read.state === 'tombstone') {
      await invalidate('object_removed');
      return deny('object_removed', conflict('readSet', 'revision_conflict'));
    }
    live.push({ objectId: entry.objectId, revision: read.object.revision });
    before.set(entry.objectId, read.properties);
  }
  if (!submission(live).accepted) {
    await invalidate('revision_changed');
    return deny('revision_changed', conflict('readSet', 'revision_conflict'));
  }

  // Writing: the type of writing policy, ownership and compare-and-swap by the read review are of ontology. All of her refusals come before any recording
  // (the transaction does not get half written) and losing the race by revision invalidates the proposal.
  let written: {refs:ObjectRef[]; eventIds:string[]; changed:string[]; changes:StoredChange[]};
  if (isRulesSpec(spec)) {
    const access=await rulesProposalAccess(rt,session,identity,row,context);
    if(access instanceof Denied)return deny('edit_denied',hidden());
    const refs:ObjectRef[]=[];
    for(const entry of row.read_set){const r=await rt.ontology.getObject(session,identity,entry.objectId,trail(context));if(r instanceof Denied)return deny('read_denied',hidden());refs.push(r.object);}
    let plan;
    try { plan=await planRules(rt,session,identity,spec,row.rules_input!,refs,context,false,row.function_runs??{}); }
    catch(error){if(error instanceof Refusal && (error.status===400||error.status===409)){await invalidate('revision_changed');return deny('dependencies_changed',conflict('readSet','revision_conflict'));}throw error;}
    if(plan instanceof Denied)return deny('criteria_or_access',plan);
    if (!await mediaReadable(rt, session, identity, [plan.inputs, plan.edits], context)) return hidden();
    if(digest(plan.edits)!==digest(row.edits)){await invalidate('revision_changed');return deny('edits_changed',conflict('readSet','revision_conflict'));}
    for(const e of plan.edits)if((e.kind==='modifyObject'||e.kind==='deleteObject')&&!before.has(e.objectId)){const r=await rt.ontology.getObject(session,identity,e.objectId,trail(context));if(!(r instanceof Denied))before.set(e.objectId,r.properties);}
    const applied=await rt.ontology.applyActionEdits(session,identity,plan.edits,false,trail(context));
    if(applied instanceof Denied)return deny('edit_refused',applied);
    written={refs:applied.refs,eventIds:applied.eventIds,changed:plan.edits.map(e=>e.kind),changes:changesOf(plan.edits,before)};
  } else {
    const target=row.read_set.find(e=>e.objectId===effect!.objectId)!;
    try {
      const applied=await rt.ontology.writeOperational(session,identity,effect!.objectId,{[effect!.property]:effect!.proposedValue},target.revision,trail(context));
      if(applied instanceof Denied)return deny('write_denied',new Denied(403,'policy_revoked'));
      const was=before.get(effect!.objectId)?.[effect!.property]??null;
      written={refs:applied.changed.length?[applied.object]:[],eventIds:applied.eventId?[applied.eventId]:[],changed:applied.changed,
        changes:applied.changed.length?[{kind:'modifyObject',typeId:effect!.typeId,objectId:effect!.objectId,property:effect!.property,relation:null,targetId:null,before:was,after:effect!.proposedValue}]:[]};
    } catch(error) {
      if(!(error instanceof Refusal))throw error;
      if(error.status===409&&error.code==='revision_conflict'){await invalidate('revision_changed');return deny('revision_changed',conflict('readSet','revision_conflict'));}
      return deny('write_refused',new Denied(error.status,error.code,error.details,error.extras));
    }
  }

  const invocationId = `inv-${randomUUID()}`;
  const invocationRef = ref(scope, 'action-invocation', invocationId, 'r1');
  const changed: ReadEntry[] = written.refs.map(r=>({typeId:r.typeId,objectId:r.objectId,revision:r.revision}));
  const auditEvent = await audit(session, identity, context, {
    operation: 'actions.invoke',
    resource: { kind: 'action-invocation', id: invocationId, version: 'r1' },
    decision: 'allowed',
    policyVersion: decision.policyVersion,
    payload: { proposal: row.proposal_id, approval: approval.approval_id, preview: row.preview_digest, changed: written.changed, objects: written.refs.length },
  });
  const event = await session.query<{ event_id: string }>(
    `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
     VALUES ($1, $2, $3, 1, 'action.invocation_committed', $4, $5, $6::jsonb) RETURNING event_id`,
    [session.tenantId, workspaceId, invocationId, context.requestId, context.traceId ?? context.requestId,
      JSON.stringify({ resource: invocationRef, change: 'created', proposal: ref(scope, 'action-proposal', row.proposal_id, revisionLabel(row.revision)), objects: changed.map(entry => ({ objectId: entry.objectId, revision: entry.revision })), digest: row.preview_digest })],
  );
  const transaction = (await session.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id')).rows[0]!.id;
  const receipt: StoredReceipt = {
    id: `rcp-${randomUUID()}`,
    transactionId: transaction,
    committedAt: now.toISOString(),
    auditEventId: auditEvent.id,
    outboxEventIds: [...written.eventIds, event.rows[0]!.event_id],
    idempotencyKey,
    changed,
    ...(changed.length ? { refs: written.refs } : {}),
    changes: written.changes,
  };
  const inserted = await session.query<InvocationRow>(
    `INSERT INTO acoes.invocations (tenant_id, workspace_id, invocation_id, proposal_id, approval_id, subject_id, idempotency_key, expected_preview_digest, policy_version, state, receipt, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'committed', $10, $11) RETURNING ${invocationColumns}`,
    [session.tenantId, workspaceId, invocationId, row.proposal_id, approval.approval_id, principal.subjectId, idempotencyKey, body.expectedPreviewDigest, decision.policyVersion, JSON.stringify(receipt), now],
  );
  // Avisos/webhooks only here, with the invocation already recorded; sending failure stays on receipt and does not undo the edition.
  if (isRulesSpec(spec) && spec.effects?.length) await fireEffects(rt, session, identity, spec, invocationId, context);
  // The receipt comes out of the writing itself: `written.object` has already been authorized by the writing policy, and ObjectRef does not carry column. Reread the object as the person would fail if the writing took
  // it from reading it (line filter) and the effect would be applied without receipt.
  const view = await invocationView(rt, session, identity, inserted.rows[0]!, row.revision, approval.revision, context, new Map(written.refs.map(r=>[r.objectId,r])));
  if (view instanceof Denied) return view;
  await finishIdempotent(session, principal.subjectId, 'action.invoke', idempotencyKey, payloadDigest, view);
  return view;
}

/** The lines of an Action history with rules: each modified property (before and after), created or deleted object and link. */
function changesOf(edits: readonly ActionEdit[], before: ReadonlyMap<string, Record<string, TypedValue>>): StoredChange[] {
  const out: StoredChange[] = [];
  for (const e of edits) {
    const base = { kind: e.kind, typeId: e.typeId, objectId: e.objectId, relation: null, targetId: null } as const;
    if (e.kind === 'modifyObject' || e.kind === 'createObject') {
      for (const [property, after] of Object.entries(e.properties)) out.push({ ...base, property, before: e.kind === 'modifyObject' ? before.get(e.objectId)?.[property] ?? null : null, after });
    } else if (e.kind === 'deleteObject') out.push({ ...base, property: null, before: null, after: null });
    else if (!e.implicit) out.push({ ...base, property: null, relation: e.relation ?? null, targetId: e.targetId ?? null, before: null, after: null });
  }
  return out;
}

/** What the oracle ActionSubmission consumes, mounted from the lines. The proposed and approval references only differ by id and scope (the version is line). */
function submissionInput(scope: { tenantId: string; workspaceId: string }, subjectId: string, row: ProposalRow, approval: ApprovalRow, body: ActionInvocationRequest, policyVersion: string, now: Date, current: ReadRevision[]): ActionSubmissionInput {
  const proposalRef = ref(scope, 'action-proposal', row.proposal_id, revisionLabel(row.revision));
  const approvalRef = ref(scope, 'approval', approval.approval_id, revisionLabel(approval.revision));
  return {
    principal: { tenantId: scope.tenantId, workspaceId: scope.workspaceId, subjectId },
    proposal: {
      ref: proposalRef,
      definition: ref(scope, 'action', row.action_id, `v${row.action_version_no}`),
      state: row.state,
      previewDigest: row.preview_digest,
      inputDigest: row.input_digest,
      // Approval has revalidated the proposal with the policy of that moment: this is the version that needs to continue to be valid.
      policyVersion: approval.policy_version,
      expiresAt: row.expires_at.toISOString(),
      readSet: row.read_set.map(entry => ({ objectId: entry.objectId, revision: entry.revision })),
    },
    approval: {
      ref: approvalRef,
      proposal: ref(scope, 'action-proposal', approval.proposal_id, revisionLabel(row.revision)),
      subjectKind: approval.subject_kind,
      subjectId: approval.subject_id,
      state: approval.state,
      previewDigest: approval.preview_digest,
      inputDigest: approval.input_digest,
      definitionVersion: approval.definition_version,
      readSetDigest: approval.read_set_digest,
      policyVersion: approval.policy_version,
      expiresAt: approval.expires_at.toISOString(),
    },
    invocation: {
      proposal: ref(scope, 'action-proposal', body.proposal.id, revisionLabel(row.revision)),
      approval: ref(scope, 'approval', body.approval.id, revisionLabel(approval.revision)),
      expectedPreviewDigest: body.expectedPreviewDigest,
      policyVersion,
    },
    now: now.toISOString(),
    policyVersion,
    // The digest of what has been proposed: approval needs to have it. VIGENTE revision of objects enters by `currentReadSet`.
    readSetDigest: row.read_set_digest,
    currentReadSet: current,
  };
}

/** GET /v1/action-invocations/{id}. Requires reading the action and objects that the proposal read; if not, 404. */
export async function getInvocation(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, invocationId: string, context: ActionsContext): Promise<Versioned<ActionInvocation> | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await loadInvocationById(session, workspaceId, invocationId);
  if (!row) return hidden();
  const proposal = (await loadProposal(session, workspaceId, row.proposal_id))!;
  const approval = (await loadApprovalById(session, workspaceId, row.approval_id))!;
  const decision = await authorize(rt, session, identity, proposal.action_id, 'read', context);
  if (decision instanceof Denied) return decision;
  if (!await proposalMediaReadable(rt, session, identity, proposal, context)) return hidden();
  let view = await invocationView(rt, session, identity, row, proposal.revision, approval.revision, context);
  // Whoever applied the action can always read the receipt itself, even if the writing took the object from reading it (line filter).
  if (view instanceof Denied && row.subject_id === identity.principal.subjectId && row.receipt.refs) {
    view = await invocationView(rt, session, identity, row, proposal.revision, approval.revision, context, new Map(row.receipt.refs.map(item => [item.objectId, item])));
  }
  if (view instanceof Denied) return view;
  await audit(session, identity, context, { operation: 'actions.invocation.read', resource: { kind: 'action-invocation', id: invocationId, version: 'r1' }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { proposal: row.proposal_id } });
  return view;
}
