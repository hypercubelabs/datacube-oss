import {lockActionAdmissions,actionState} from './action-lifecycle-state.ts';
import {ownsProposal,proposalResponse} from './proposal-lifecycle.ts';
// Proposals for action (ActionProposal). A proposal is the exact PREVIEW of what the action would do: validated input, objects read with the read revision (readSet) and the expected
// effect with the proposed value, plus the deadline. The person who proposes is a person, or a service acting on behalf of a person (the Tess); service alone does not propose
// (closed automation in F2). Proposing never changes any object: only saves the proposal in `preview`. Approving is another act, of another operation (approvals.ts).
import { mediaReadable } from './media-access.ts';
import { isRulesSpec } from './rules-model.ts';
import { createRulesProposal } from './rules-proposals.ts';
import { randomUUID } from 'node:crypto';
import { NO_POLICY } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { ActionProposal, ActionProposalRequest, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { capabilityOff, editsAllowed, actionsAllowed, typeOfObjectId } from '@datacube/ontology';
import { decideAndAudit } from '@datacube/policy';
import { loadAction } from './definitions.ts';
import { actionIdPattern, inputDigestOf, limits, parseVersionLabel, previewDigestOf, proposalColumns, readSetDigestOf, requiresSeparation } from './model.ts';
import type { Effect, ProposalRow, ReadEntry, Versioned } from './model.ts';
import { audit, authorize, trail } from './runtime.ts';
import type { ActionsContext, Runtime } from './runtime.ts';
import { loadProposal } from './store.ts';
import { validateInput } from './values.ts';
import type { ReadObject } from './views.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const nullValue: TypedValue = { type: 'null', value: null };

/** POST /v1/action-proposals. */
export async function createProposal(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: ActionsContext): Promise<Versioned<ActionProposal> | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (!isValid('ActionProposalRequest', request)) throw invalid('body');
  const body = request as ActionProposalRequest;
  const definition = body.definition;
  if (definition.tenantId !== session.tenantId || definition.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  if (definition.kind !== 'action' || !actionIdPattern.test(definition.id)) throw invalid('definition');
  await lockActionAdmissions(session,workspaceId,[definition.id]);
  if((await actionState(session,workspaceId,definition.id)).archived_at)return hidden();
  const requestedVersion = definition.version === 'current' ? undefined : parseVersionLabel(definition.version);
  if (requestedVersion === null) throw invalid('definition');

  // Person proposes; service proposes only on behalf of one person. Service alone is automation: closed.
  if (principal.subjectKind !== 'human') {
    await audit(session, identity, context, { operation: 'actions.proposal.create', resource: { kind: 'action', id: definition.id }, decision: 'denied', policyVersion: NO_POLICY, payload: { reason: 'no_person' } });
    return new Denied(403, 'forbidden', [{ field: 'subject', reason: 'denied' }]);
  }
  const proposedBy = identity.delegate ? 'tess' : 'human';

  const decision = await authorize(rt, session, identity, definition.id, 'propose', context);
  if (decision instanceof Denied) return decision;
  const action = await loadAction(session, workspaceId, definition.id);
  if (!action) return hidden();
  // Proposal is always about the younger version of the action: an old or nonexistent version is conflict (the definition has changed since the person read it).
  if (requestedVersion !== undefined && requestedVersion !== action.version_no) throw new Refusal(409, 'revision_conflict', [{ field: 'definition', reason: 'conflict' }]);
  const spec = action.spec;
  if (isRulesSpec(spec)) return createRulesProposal(rt,session,identity,action,spec,body,idempotencyKey,context);
  if (body.inputs) throw invalid('inputs');

  const readSetKey = body.readSet.map(entry => ({ objectId: entry.objectId, revision: entry.revision })).sort((a, b) => (a.objectId < b.objectId ? -1 : a.objectId > b.objectId ? 1 : 0));
  const payloadDigest = digest({ workspaceId, action: [action.action_id, action.version_no], input: body.input, readSet: readSetKey });
  const started = await beginIdempotent<Versioned<ActionProposal>>(session, principal.subjectId, 'action.propose', idempotencyKey, payloadDigest);
  if (started.replay) {
    const replay = await loadProposal(session, workspaceId, started.replay.value.ref.id);
    return replay&&!replay.archived_at ? proposalResponse(rt, session, identity, replay, context) : hidden();
  }

  const input = validateInput(spec.input, body.input);
  if (!await mediaReadable(rt, session, identity, [spec, input], context)) return hidden();
  const targetId = input[spec.step.target.parameter]!;
  if (targetId.type !== 'string' || typeOfObjectId(targetId.value) !== spec.step.target.typeId) throw invalid(`input.${spec.step.target.parameter}`);

  // readSet: in F2 is the target (invariant `single-object`): it is the only object with compare-and-swap in the invocation, so a read and unwritten object would not be checked.
  // The object must be readable by the person, in the review that he read (404 if he does not read; 409 if the revision has changed) and the property that the action writes also (the proposal shows the value).
  if (body.readSet.length !== limits.readSet) throw invalid('readSet');
  const entry = body.readSet[0]!;
  if (entry.resource.tenantId !== session.tenantId || entry.resource.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  if (entry.resource.kind !== 'object' || entry.resource.id !== entry.objectId || typeOfObjectId(entry.objectId) !== entry.typeId || entry.objectId !== targetId.value) throw invalid('readSet');
  const readSet: ReadEntry[] = [{ typeId: entry.typeId, objectId: entry.objectId, revision: entry.revision }];
  const read = await rt.ontology.getObject(session, identity, entry.objectId, trail(context));
  if (read instanceof Denied) return read;
  if (read.state === 'tombstone' || read.object.revision !== entry.revision) throw new Refusal(409, 'revision_conflict', [{ field: 'readSet', reason: 'conflict' }]);
  if (!(spec.step.property in read.properties)) return new Denied(403, 'forbidden', [{ field: 'input', reason: 'denied' }]);
  const objects = new Map<string, ReadObject>([[entry.objectId, { ref: read.object, columns: new Set(Object.keys(read.properties)) }]]);

  // Those who propose must be able to write the property (Tess, by the intersection with whom they ask). The line filter is only checked when writing.
  const { decision: write } = await decideAndAudit(
    session,
    identity,
    { resource: { tenantId: session.tenantId, workspaceId, kind: 'object-type', id: spec.step.target.typeId, version: 'current' }, operation: 'write', purpose: principal.purpose },
    trail(context),
    { ...rt.policy, now: rt.now },
  );
  if (!write.allow || !write.allowedColumns.includes(spec.step.property)) return new Denied(403, 'forbidden', [{ field: 'input', reason: 'denied' }]);
  // Capabilities tab of type: with "User edits" (or "Actions") disabled no Action changes the object; the application checks again.
  const type = await rt.ontology.getTypeVersion(session, identity, spec.step.target.typeId, 'current', trail(context));
  if (type instanceof Denied) return hidden();
  if (!editsAllowed(type)) throw capabilityOff(type.displayName ?? spec.step.target.typeId, actionsAllowed(type) ? 'edits' : 'actions', 'input');

  const effect: Effect = { typeId: spec.step.target.typeId, objectId: targetId.value, property: spec.step.property, owner: 'operational', mode: 'local', proposedValue: input[spec.step.value.parameter] ?? nullValue };
  const inputDigest = inputDigestOf(input);
  const previewDigest = previewDigestOf({ actionId: action.action_id, versionNo: action.version_no, inputDigest, readSet, effects: [effect] });
  const now = rt.now();
  const expiresAt = new Date(now.getTime() + spec.proposalTtlSeconds * 1000);
  const proposalId = `prop-${randomUUID()}`;
  const inserted = await session.query<ProposalRow>(
    `INSERT INTO acoes.proposals (tenant_id, workspace_id, proposal_id, action_id, action_version_no, input, input_digest, read_set, read_set_digest, effects, preview_digest,
        proposed_by, origin_subject_id, delegate_subject_id, state, policy_version, expires_at, revision, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'preview', $15, $16, 1, $17, $17)
     RETURNING ${proposalColumns}`,
    [session.tenantId, workspaceId, proposalId, action.action_id, action.version_no, JSON.stringify(input), inputDigest, JSON.stringify(readSet), readSetDigestOf(readSet), JSON.stringify([effect]), previewDigest,
      proposedBy, principal.subjectId, identity.delegate?.subjectId ?? null, decision.policyVersion, expiresAt, now],
  );
  const row = inserted.rows[0]!;
  await audit(session, identity, context, { operation: 'actions.proposal.create', resource: { kind: 'action-proposal', id: proposalId, version: 'r1' }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { action: action.action_id, version: action.version_no, preview: previewDigest, input: inputDigest, proposedBy, delegate: row.delegate_subject_id, separation: requiresSeparation(spec) } });
  const view = await proposalResponse(rt, session, identity, row, context, objects);
  if (view instanceof Denied) return view;
  await finishIdempotent(session, principal.subjectId, 'action.propose', idempotencyKey, payloadDigest, view);
  return view;
}

/** GET /v1/action-proposals/{id}. Requires reading the action and all objects of readSet; otherwise 404 (equal to not exist). */
export async function getProposal(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, proposalId: string, context: ActionsContext): Promise<Versioned<ActionProposal> | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await loadProposal(session, workspaceId, proposalId);
  if (!row||row.archived_at&&!await ownsProposal(session,identity,row)) return hidden();
  const decision = await authorize(rt, session, identity, row.action_id, 'read', context);
  if (decision instanceof Denied) return decision;
  const view = await proposalResponse(rt, session, identity, row, context);
  if (view instanceof Denied) return view;
  await audit(session, identity, context, { operation: 'actions.proposal.read', resource: { kind: 'action-proposal', id: proposalId, version: `r${row.revision}` }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { preview: row.preview_digest, state: view.value.state } });
  return view;
}

