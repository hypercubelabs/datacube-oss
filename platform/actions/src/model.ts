// Lines of the Actions group tables, specification of an action (which the immutable definition guard), digests that link proposal, approval and invocation and
// mappings to the DTOs of the v1 contract. All here is pure: no function touches the database.
import { isRulesSpec, rulesDefinitionView } from './rules-model.ts';
import type { RulesSpec, RulesInput } from './rules-model.ts';
import type { ActionEdit } from '@datacube/contracts-ts';
import { digest } from '@datacube/contracts-ts';
import type { ActionDefinition, LogicalSchema, ObjectRef, ResourceRef, TypedValue } from '@datacube/contracts-ts';

/** Action ID: starts by letter and fits the contract identifier (and `resource_id` of policy and audit). */
export const actionIdPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/**
 * * The only step an action does in F2: to write an object OPERACIONAL property, with the value coming from an input parameter. objeto-alvo also
 * comes from a parameter (the object id). List of steps and steps calculated are from F3; External effect is never a step.
 */
export interface SetStep {
  kind: 'set';
  target: { parameter: string; typeId: string };
  property: string;
  value: { parameter: string };
}

/** Fixed conferences that code implements. The list is closed: the digest covers what the server actually confers. */
export type Precondition = 'target-in-read-set' | 'target-is-live';
export type Invariant = 'operational-only' | 'no-external-effects' | 'single-object' | 'separation-of-duties';

/** What the definition (immutable per version) guard. ActionDefinition of the contract is derived from here. */
export interface ActionSpec {
  /** Entry contract: the parameters (name and type) that the proposal brings. */
  input: LogicalSchema;
  step: SetStep;
  /** tipo-alvo version at the time of registration (`v3`): turns the reference of `affectedTypes`. */
  typeVersion: string;
  preconditions: Precondition[];
  invariants: string[];
  /** Validity of the proposal, starting from creation (60 to 30 days; standard 7 days). */
  proposalTtlSeconds: number;
  /** Validity of approval, from the decision and never beyond the proposal (30 s to 7 days; standard 10 min). */
  approvalTtlSeconds: number;
  /** Maximum time of the call transaction (1 to 30 s). */
  timeoutSeconds: number;
}

export const limits = {
  // Pilot validation: a request (e.g. a collection loan) waits days for someone else. Foundry does not win bids alone;
  // here the deadline remains mandatory (ADR-23), but it goes up to 30 days, with a standard of 7. The approval, which already applies (DAT-245), goes up to 7 days.
  proposalTtl: { min: 60, max: 2_592_000, default: 604_800 },
  approvalTtl: { min: 30, max: 604_800, default: 600 },
  timeout: { min: 1, max: 30, default: 30 },
  /** Objects read by proposal: in F2 only one, the target itself (invariant `single-object`). */
  readSet: 1,
  inputColumns: 50,
} as const;

export interface ActionRow {
  action_id: string;
  version_no: number;
  spec: ActionSpec | RulesSpec;
  spec_digest: string;
  policy_version: string;
  created_by: string;
  created_at: Date;
}
export const actionColumns = 'action_id, version_no, spec, spec_digest, policy_version, created_by, created_at';

/** An object read by the proposal: read id and REVIEW (never the source snapshot, which is opaque for those who do not read the dataset). */
export interface ReadEntry {
  typeId: string;
  objectId: string;
  revision: number;
}

/** The proposed effect, which has already been resolved against definition and entry. */
export interface Effect {
  typeId: string;
  objectId: string;
  property: string;
  owner: 'operational';
  mode: 'local';
  proposedValue: TypedValue;
}

/** Result of a Function that calculated a rule of the proposal: saved for the preview and to redo the same plan in the invocation, without running code again. */
export interface StoredFunctionRun { executionId: string; functionId: string; version: string; edits: import('./runtime.ts').FunctionEdit[] }

export type ProposalState = 'preview' | 'approved' | 'rejected' | 'expired' | 'invalidated';
export type InvalidReason = 'policy_changed' | 'revision_changed' | 'object_removed' | 'read_denied' | 'definition_changed' | 'digest_mismatch';

export interface ProposalRow {
  archived_at:Date|null;
  archived_by:string|null;
  archive_revision:number;
  proposal_id: string;
  action_id: string;
  action_version_no: number;
  input: Record<string, TypedValue>;
  input_digest: string;
  read_set: ReadEntry[];
  read_set_digest: string;
  effects: Effect[];
  rules_input: RulesInput | null;
  edits: ActionEdit[] | null;
  read_properties: Record<string, string[]> | null;
  function_runs: Record<string, StoredFunctionRun> | null;
  preview_digest: string;
  proposed_by: 'human' | 'tess' | 'automation';
  origin_subject_id: string;
  delegate_subject_id: string | null;
  state: ProposalState;
  invalid_reason: InvalidReason | null;
  policy_version: string;
  expires_at: Date;
  revision: number;
  created_at: Date;
  updated_at: Date;
}
export const proposalColumns = 'rules_input, edits, read_properties, function_runs, proposal_id, action_id, action_version_no, input, input_digest, read_set, read_set_digest, effects, preview_digest, proposed_by, origin_subject_id, delegate_subject_id, state, invalid_reason, policy_version, expires_at, revision, created_at, updated_at, archived_at, archived_by, archive_revision';

export type ApprovalState = 'approved' | 'rejected' | 'revoked' | 'expired';

export interface ApprovalRow {
  approval_id: string;
  proposal_id: string;
  preview_digest: string;
  input_digest: string;
  definition_version: string;
  read_set_digest: string;
  subject_id: string;
  subject_kind: 'human';
  state: ApprovalState;
  policy_version: string;
  decided_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revision: number;
}
export const approvalColumns = 'approval_id, proposal_id, preview_digest, input_digest, definition_version, read_set_digest, subject_id, subject_kind, state, policy_version, decided_at, expires_at, revoked_at, revision';

/** What the invocation records from the receipt. ObjectRefs of the contract are reassembled for those who read (the dataset source is opaque for those who do not read it). */
export interface StoredReceipt {
  id: string;
  transactionId: string;
  committedAt: string;
  auditEventId: string;
  outboxEventIds: string[];
  idempotencyKey: string;
  changed: ReadEntry[];
  /** The ObjectRef as the one who summoned them: it is his receipt even if the writing took the object from reading it (line filter). Only he gets them back. */
  refs?: ObjectRef[];
  /** What changed, with the value read at the time of applying and the new (object history and log of action). Previous calls do not. */
  changes?: StoredChange[];
}

/** A history line: property (before and after), creation, deletion or link. Reading filters through the columns that you can see. */
export interface StoredChange {
  kind: 'modifyObject' | 'createObject' | 'deleteObject' | 'createLink' | 'deleteLink';
  typeId: string;
  objectId: string;
  property: string | null;
  relation: string | null;
  targetId: string | null;
  before: TypedValue | null;
  after: TypedValue | null;
}

export interface InvocationRow {
  invocation_id: string;
  proposal_id: string;
  approval_id: string;
  subject_id: string;
  idempotency_key: string;
  expected_preview_digest: string;
  policy_version: string;
  state: 'committed';
  receipt: StoredReceipt;
  created_at: Date;
}
export const invocationColumns = 'invocation_id, proposal_id, approval_id, subject_id, idempotency_key, expected_preview_digest, policy_version, state, receipt, created_at';

/** Value with the revision that turns ETag/If-Match (the contract v1 has no revision field in proposal or in approval). */
export interface Versioned<T> {
  value: T;
  revision: number;
}

// --- labels and references ---

export const revisionLabel = (revision: number): string => `r${revision}`;
export const versionLabel = (versionNo: number): string => `v${versionNo}`;
export function parseVersionLabel(label: string): number | null {
  const match = /^v([1-9][0-9]{0,8})$/.exec(label);
  return match ? Number(match[1]) : null;
}

export interface Scope {
  tenantId: string;
  workspaceId: string;
}
export const ref = (scope: Scope, kind: string, id: string, version: string): ResourceRef => ({ tenantId: scope.tenantId, workspaceId: scope.workspaceId, kind, id, version });

// --- digests ---

const byObject = (a: ReadEntry, b: ReadEntry): number => (a.objectId < b.objectId ? -1 : a.objectId > b.objectId ? 1 : 0);
const plain = (entry: ReadEntry): ReadEntry => ({ typeId: entry.typeId, objectId: entry.objectId, revision: entry.revision });

/** Digest of the list of read objects and their revisions, in canonical order. It is the `readSetDigest` of approval. */
export const readSetDigestOf = (readSet: readonly ReadEntry[]): string => digest([...readSet].map(plain).sort(byObject));

/** References bind an object and its revision. Source metadata is redacted separately for each reader and never forms part of the binding. */
export const inputDigestOf = (input: Record<string, TypedValue>, inputs?: RulesInput | null): string => {
  const stable=(ref:ObjectRef)=>({tenantId:ref.resource.tenantId,workspaceId:ref.resource.workspaceId,typeId:ref.typeId,objectId:ref.objectId,revision:ref.revision});
  return digest(inputs ? {input,inputs:inputs.map(values=>Object.fromEntries(Object.entries(values).map(([name,value])=>[name,'object' in value?{object:stable(value.object)}:'objects' in value?{objects:value.objects.map(stable)}:value])))} : input);
};

/**
 * * Preview digest: the action (id and version), the input digest, what was read (object and revision) and the expected effects with the proposed value. It does not take the
 * snapshot of origin (opaco, different from person to person) or the deadline, so it is the same for those who propose and for those who approve.
 */
export function previewDigestOf(input: { actionId: string; versionNo: number; inputDigest: string; readSet: readonly ReadEntry[]; effects: readonly Effect[]; edits?: ActionEdit[] | null }): string {
  return digest({ action: { id: input.actionId, version: versionLabel(input.versionNo) }, inputDigest: input.inputDigest, readSet: [...input.readSet].map(plain).sort(byObject), effects: input.effects, ...(input.edits ? { edits: input.edits } : {}) });
}

export const specDigestOf = (spec: ActionSpec | RulesSpec): string => digest(spec);

/** The ActionDefinition of the contract, derived from the recorded specification. */
export function definitionView(scope: Scope, row: ActionRow): ActionDefinition {
  const { spec } = row;
  if (isRulesSpec(spec)) return rulesDefinitionView(scope, { ...row, spec });
  return {
    ref: ref(scope, 'action', row.action_id, versionLabel(row.version_no)),
    input: { schema: spec.input, schemaDigest: digest(spec.input) },
    affectedTypes: [ref(scope, 'object-type', spec.step.target.typeId, spec.typeVersion)],
    writableProperties: [{ typeId: spec.step.target.typeId, property: spec.step.property, owner: 'operational', effect: 'local' }],
    preconditionsDigest: digest(spec.preconditions),
    policyVersion: row.policy_version,
    approval: 'human',
    functionDigest: digest(spec.step),
    invariantsDigest: digest(spec.invariants),
    externalEffects: 'none',
    compensation: null,
    timeoutSeconds: spec.timeoutSeconds,
    separationOfDuties: requiresSeparation(spec),
    proposalTtlSeconds: spec.proposalTtlSeconds,
    approvalTtlSeconds: spec.approvalTtlSeconds,
  };
}

export const requiresSeparation = <T extends { invariants: readonly string[] }>(spec: T): boolean => spec.invariants.includes('separation-of-duties');
