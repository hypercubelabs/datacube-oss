// Rules of protocol of actions, in pure functions. They are the actual implementation (invocation and decision call these functions) and tests confront them with
// ActionSubmission vectors of contracts/fixtures/protocols.json: the same entry must give the same verdict and the same oracle code.
// Deliberate difference in relation to the oracle: `readSet` is compared by object REVIEW (objectId + revision), never by source snapshot, because the source is
// opaque for those who do not read the dataset (DAT-41) and two subjects see different values for the same snapshot.

export interface Verdict<C extends string> {
  accepted: boolean;
  code: C;
}

export type ActionSubmissionCode =
  | 'accepted'
  | 'forbidden'
  | 'proposal_not_submittable'
  | 'approval_required'
  | 'approval_expired_or_subject'
  | 'policy_revoked'
  | 'approval_binding'
  | 'revision_conflict';

interface RefLike {
  tenantId: string;
  workspaceId: string;
  kind: string;
  id: string;
  version: string;
}

export interface ReadRevision {
  objectId: string;
  revision: number;
}

export interface ActionSubmissionInput {
  principal: { tenantId: string; workspaceId: string; subjectId: string };
  proposal: {
    ref: RefLike;
    definition: RefLike;
    state: string;
    previewDigest: string;
    inputDigest: string;
    policyVersion: string;
    expiresAt: string;
    readSet: ReadRevision[];
  };
  approval: null | {
    ref: RefLike;
    proposal: RefLike;
    subjectKind: string;
    subjectId: string;
    state: string;
    previewDigest: string;
    inputDigest: string;
    definitionVersion: string;
    readSetDigest: string;
    policyVersion: string;
    expiresAt: string;
  };
  invocation: { proposal: RefLike; approval: RefLike; expectedPreviewDigest: string; policyVersion: string };
  now: string;
  /** VIGENTE policy version now. */
  policyVersion: string;
  /** `readSet` Digest with VIGENTES revisions now. */
  readSetDigest: string;
  /** The `readSet` objects with the VIGENTES revisions now. */
  currentReadSet: ReadRevision[];
}

const failure = (code: ActionSubmissionCode): Verdict<ActionSubmissionCode> => ({ accepted: false, code });
const ok: Verdict<ActionSubmissionCode> = { accepted: true, code: 'accepted' };
const identity = (r: RefLike): string => [r?.tenantId, r?.workspaceId, r?.kind, r?.id, r?.version].join('/');

/** Every `tenantId`/`workspaceId` found at any level needs to be the Main. */
function inScope(value: unknown, scope: { tenantId: string; workspaceId: string }): boolean {
  if (!value || typeof value !== 'object') return true;
  const record = value as Record<string, unknown>;
  if ('tenantId' in record && record.tenantId !== scope.tenantId) return false;
  if ('workspaceId' in record && record.workspaceId !== scope.workspaceId) return false;
  return Object.values(record).every(item => inScope(item, scope));
}

const revisionsOf = (readSet: readonly ReadRevision[]): string => JSON.stringify([...readSet].map(entry => [entry.objectId, entry.revision]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0)));

/**
 * * Can the invocation follow? Same order of verification of the oracle: scope, status of the proposal, human and current approval, subject and deadlines, version of the
 * policy, links (approval x proposal x invocation x digests) and, lastly, the material revision of the objects read.
 */
export function actionSubmission(input: ActionSubmissionInput): Verdict<ActionSubmissionCode> {
  const { principal, proposal, approval, invocation, now, policyVersion } = input;
  if (!inScope([proposal, approval, invocation], principal)) return failure('forbidden');
  if (proposal.state !== 'approved') return failure('proposal_not_submittable');
  if (!approval || approval.subjectKind !== 'human' || approval.state !== 'approved') return failure('approval_required');
  if (approval.subjectId !== principal.subjectId || Date.parse(approval.expiresAt) <= Date.parse(now) || Date.parse(proposal.expiresAt) <= Date.parse(now)) return failure('approval_expired_or_subject');
  if ([approval, proposal, invocation].some(item => item.policyVersion !== policyVersion)) return failure('policy_revoked');
  if (identity(invocation.approval) !== identity(approval.ref) || identity(invocation.proposal) !== identity(proposal.ref) || identity(approval.proposal) !== identity(proposal.ref)) return failure('approval_binding');
  if (approval.previewDigest !== proposal.previewDigest || invocation.expectedPreviewDigest !== proposal.previewDigest || approval.inputDigest !== proposal.inputDigest || approval.definitionVersion !== proposal.definition.version || approval.readSetDigest !== input.readSetDigest) return failure('approval_binding');
  if (revisionsOf(proposal.readSet) !== revisionsOf(input.currentReadSet)) return failure('revision_conflict');
  return ok;
}

export type ApproverCode = 'accepted' | 'not_human' | 'delegated' | 'separation_of_duties';

/**
 * * Who can approve (and invoke): only person, in their own session (without acting for it) and, when the definition requires four eyes, never who originated the
 * proposal. Service account and Tess do not approve, with or without delegation.
 */
export function approver(input: { subjectKind: string; delegated: boolean; subjectId: string; originSubjectId: string; separationOfDuties: boolean }): Verdict<ApproverCode> {
  if (input.subjectKind !== 'human') return { accepted: false, code: 'not_human' };
  if (input.delegated) return { accepted: false, code: 'delegated' };
  if (input.separationOfDuties && input.subjectId === input.originSubjectId) return { accepted: false, code: 'separation_of_duties' };
  return { accepted: true, code: 'accepted' };
}
