// Lists of Actions/Approve (DAT-61). Authorization before limit and lookahead: hidden lines do not generate page or count.
import { proposalMediaReadable } from './media-access.ts';
import { rulesProposalAccess } from './rules.ts';
import { createHmac } from 'node:crypto';
import { Denied } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { ActionDefinition, ActionDefinitionPage, ActionExecution, ActionExecutionPage, ActionProposal, ActionProposalPage, Approval, ApprovalPage } from '@datacube/contracts-ts';
import { hidden } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { invalidCursor, signCursor, verifyCursor } from '@datacube/search';
import { getApproval } from './approvals.ts';
import { getDefinition, loadAction } from './definitions.ts';
import { actionColumns, actionIdPattern, approvalColumns, inputDigestOf, invocationColumns, previewDigestOf, proposalColumns, readSetDigestOf, ref, requiresSeparation } from './model.ts';
import type { ActionRow, ApprovalRow, InvocationRow, ProposalRow, ProposalState, StoredChange } from './model.ts';
import { loadApprovalById, loadProposal } from './store.ts';
import { proposalView } from './views.ts';
import { getProposal } from './proposals.ts';
import { authorize, isHumanSession, trail } from './runtime.ts';
import type { ActionsContext, Runtime } from './runtime.ts';
import { effectiveProposalState } from './views.ts';

export interface ActionListQuery { limit?: number; cursor?: string }
export interface ProposalListQuery extends ActionListQuery { state?: ProposalState | 'pending'; mine?: boolean;archived?:boolean }
type ListKind = 'definitions' | 'proposals' | 'approvals' | 'invocations';
interface Position { id: string; at: string | null }
interface Candidate<T> { row: T; position: Position }
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const states = new Set(['pending', 'preview', 'approved', 'rejected', 'expired', 'invalidated']);
const batchSize = 50;

/** Own key derived from the installation key; uses the common signer without changing the protocol of other modules. */
const cursorKey = (rt: Runtime) => createHmac('sha256', rt.policy.versionKey).update('datacube/actions/list-cursor/v1').digest();

/** The cursor only loads the key of the last VISIBLE item; it does not carry offset, amount or ids of lines refused. */
async function page<T, R>(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, kind: ListKind, query: ActionListQuery, filters: unknown,
  load: (after: Position | null) => Promise<Candidate<R>[]>, view: (row: R) => Promise<T | null>): Promise<{ items: T[]; nextCursor: string | null }> {
  const limit = query.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
  if (query.cursor !== undefined && (typeof query.cursor !== 'string' || query.cursor.length < 1 || query.cursor.length > 2048)) throw invalidCursor('invalid');
  const p = identity.principal;
  const policy = await currentPolicyVersion(session, p.workspaceId, rt.policy.versionKey);
  const binding = { t: session.tenantId, w: p.workspaceId, s: p.subjectId, k: p.subjectKind, d: identity.delegate?.subjectId ?? null,
    g: digest({ principal: [...p.groups].sort(), delegate: [...(identity.delegate?.groups ?? [])].sort() }), u: p.purpose, p: policy,
    list: kind, f: digest(filters), o: kind === 'definitions' ? 'id:asc' : 'created:desc,id:desc' };
  const key = cursorKey(rt);
  let after: Position | null = null;
  if (query.cursor !== undefined) {
    // The extracted values only enter SQL after the signature check and all connections.
    let body: Record<string, unknown>;
    try { body = JSON.parse(Buffer.from(query.cursor.split('.')[0]!, 'base64url').toString('utf8')); }
    catch { throw invalidCursor('invalid'); }
    if (!body || typeof body.i !== 'string' || !actionIdPattern.test(body.i) || (kind === 'definitions' ? body.a !== null : typeof body.a !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(body.a) || !Number.isFinite(Date.parse(body.a)))) throw invalidCursor('invalid');
    verifyCursor(key, 'workspace-cursor', query.cursor, { ...binding, i: body.i, a: body.a as string | null }, rt.now().getTime(), { staleKeys: ['p'] });
    after = { id: body.i, at: body.a as string | null };
  }
  const items: T[] = [];
  let lastVisible: Position | null = null;
  for (;;) {
    const candidates = await load(after);
    for (const candidate of candidates) {
      after = candidate.position;
      const item = await view(candidate.row);
      if (item === null) continue;
      if (items.length === limit) {
        const expires = Math.min(rt.now().getTime() + 300_000, Date.parse(p.sessionExpiresAt));
        return { items, nextCursor: signCursor(key, 'workspace-cursor', { ...binding, i: lastVisible!.id, a: lastVisible!.at }, 0, expires) };
      }
      items.push(item);
      lastVisible = candidate.position;
    }
    if (candidates.length < batchSize) return { items, nextCursor: null };
  }
}

/** Only the current version of each published and readable definition, sorted by id. */
export async function listDefinitions(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: ActionListQuery&{archived?:boolean}, context: ActionsContext): Promise<ActionDefinitionPage> {
  return assertValid<ActionDefinitionPage>('ActionDefinitionPage', await page<ActionDefinition, ActionRow>(rt, session, identity, 'definitions', query, {archived:query.archived===true}, async after => {
    const rows = (await session.query<ActionRow>(`SELECT ${actionColumns} FROM acoes.actions a WHERE tenant_id=$1 AND workspace_id=$2 AND COALESCE((SELECT archived_at IS NOT NULL FROM acoes.action_lifecycle l WHERE l.tenant_id=a.tenant_id AND l.workspace_id=a.workspace_id AND l.action_id=a.action_id),false)=$5
      AND ($3::text IS NULL OR action_id COLLATE "C" > $3 COLLATE "C")
      AND NOT EXISTS (SELECT 1 FROM acoes.actions newer WHERE newer.tenant_id=a.tenant_id AND newer.workspace_id=a.workspace_id AND newer.action_id=a.action_id AND newer.version_no>a.version_no)
      ORDER BY action_id COLLATE "C" LIMIT $4`, [session.tenantId, identity.principal.workspaceId, after?.id ?? null, batchSize,query.archived===true])).rows;
    return rows.map(row => ({ row, position: { id: row.action_id, at: null } }));
  }, async row => {
    const read = await getDefinition(rt, session, identity, row.action_id, undefined, context,query.archived===true);
    return read instanceof Denied||!!read.value.archived!==(query.archived===true) ? null : read.value;
  }));
}

/** Same refusals of approval, no state transition or business writing during GET. */
async function approvable(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: ProposalRow, context: ActionsContext): Promise<boolean> {
  if (!isHumanSession(identity)) return false;
  if (!await proposalMediaReadable(rt, session, identity, row, context)) return false;
  const head = await loadAction(session, identity.principal.workspaceId, row.action_id);
  if (!head || head.version_no !== row.action_version_no || (requiresSeparation(head.spec) && row.origin_subject_id === identity.principal.subjectId)) return false;
  const decision = await authorize(rt, session, identity, row.action_id, 'approve', context);
  if (decision instanceof Denied) return false;
  if (inputDigestOf(row.input, row.rules_input) !== row.input_digest || readSetDigestOf(row.read_set) !== row.read_set_digest
    || previewDigestOf({ actionId: row.action_id, versionNo: row.action_version_no, inputDigest: row.input_digest, readSet: row.read_set, effects: row.effects, edits: row.edits }) !== row.preview_digest) return false;
  for (const entry of row.read_set) {
    const read = await rt.ontology.getObject(session, identity, entry.objectId, trail(context));
    if (read instanceof Denied || read.state === 'tombstone' || read.object.revision !== entry.revision) return false;
  }
  if (!row.rules_input) for (const effect of row.effects) if(await rt.ontology.actionObject(session,identity,effect.objectId,[effect.property],false,trail(context)) instanceof Denied)return false;
  if (row.rules_input && await rulesProposalAccess(rt,session,identity,row,context) instanceof Denied) return false;
  return true;
}

export async function listProposals(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: ProposalListQuery, context: ActionsContext): Promise<ActionProposalPage> {
  if (query.state !== undefined && !states.has(query.state)) throw invalid('state');
  if (query.mine !== undefined && typeof query.mine !== 'boolean') throw invalid('mine');
  if(query.archived!==undefined&&typeof query.archived!=='boolean')throw invalid('archived');
  const state = query.state === 'pending' ? 'preview' : query.state;
  const mine = query.mine ?? false;
  return assertValid<ActionProposalPage>('ActionProposalPage', await page<ActionProposal, ProposalRow>(rt, session, identity, 'proposals', query, { state: state ?? null, mine,archived:query.archived===true }, async after => {
    const rows = (await session.query<ProposalRow>(`SELECT ${proposalColumns} FROM acoes.proposals WHERE tenant_id=$1 AND workspace_id=$2 AND (archived_at IS NOT NULL)=$7
      AND ($3::text IS NULL OR origin_subject_id=$3) AND ($4::timestamptz IS NULL OR (created_at, proposal_id COLLATE "C") < ($4::timestamptz, $5::text COLLATE "C"))
      ORDER BY created_at DESC, proposal_id COLLATE "C" DESC LIMIT $6`, [session.tenantId, identity.principal.workspaceId, mine ? identity.principal.subjectId : null, after?.at ?? null, after?.id ?? null, batchSize,query.archived===true])).rows;
    return rows.map(row => ({ row, position: { id: row.proposal_id, at: row.created_at.toISOString() } }));
  }, async row => {
    if (state !== undefined && effectiveProposalState(row, rt.now()) !== state) return null;
    const read = await getProposal(rt, session, identity, row.proposal_id, context);
    if (read instanceof Denied) return null;
    // READ COMMITTED: a competing decision may have changed the bid after batch selection.
    // Never presents the new revision as if it were still the old to-do.
    if (!!read.value.archived!==(query.archived===true)||read.revision !== row.revision || (state !== undefined && read.value.state !== state)) return null;
    if (state === 'preview' && !mine && !await approvable(rt, session, identity, row, context)) return null;
    return read.value;
  }));
}

export async function listApprovals(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: ActionListQuery, context: ActionsContext): Promise<ApprovalPage> {
  return assertValid<ApprovalPage>('ApprovalPage', await page<Approval, ApprovalRow>(rt, session, identity, 'approvals', query, {}, async after => {
    const rows = (await session.query<ApprovalRow>(`SELECT ${approvalColumns} FROM acoes.approvals WHERE tenant_id=$1 AND workspace_id=$2
      AND ($3::timestamptz IS NULL OR (decided_at, approval_id COLLATE "C") < ($3::timestamptz, $4::text COLLATE "C"))
      ORDER BY decided_at DESC, approval_id COLLATE "C" DESC LIMIT $5`, [session.tenantId, identity.principal.workspaceId, after?.at ?? null, after?.id ?? null, batchSize])).rows;
    return rows.map(row => ({ row, position: { id: row.approval_id, at: row.decided_at.toISOString() } }));
  }, async row => {
    const read = await getApproval(rt, session, identity, row.approval_id, context);
    return read instanceof Denied ? null : read.value;
  }));
}

/** Filters from the execution list: type of action (Log), object (issue history), object type (Usage), proposal and start. */
export interface ExecutionListQuery extends ActionListQuery { action?: string; object?: string; type?: string; proposal?: string; since?: string }
const objectIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const typeIdPattern = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const instant = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/;

/**
 * GET /v1/action-invocations returns applied executions newest first from acoes.invocations with their proposals and approvals.
 * Check the same permissions as for reading the proposal (action, objects and preview properties), plus current access
 * to each changed object. Return before and after values only for properties the caller can currently read.
 * Filtering by an inaccessible action or object returns 404, just like reading it directly.
 */
export async function listExecutions(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: ExecutionListQuery, context: ActionsContext): Promise<ActionExecutionPage | Denied> {
  if (query.action !== undefined && !actionIdPattern.test(query.action)) throw invalid('action');
  if (query.object !== undefined && !objectIdPattern.test(query.object)) throw invalid('object');
  if (query.type !== undefined && !typeIdPattern.test(query.type)) throw invalid('type');
  if (query.proposal !== undefined && !objectIdPattern.test(query.proposal)) throw invalid('proposal');
  if (query.since !== undefined && (!instant.test(query.since) || !Number.isFinite(Date.parse(query.since)))) throw invalid('since');
  if (query.action !== undefined && (await authorize(rt, session, identity, query.action, 'read', context) instanceof Denied || !await loadAction(session, identity.principal.workspaceId, query.action))) return hidden();
  if (query.object !== undefined && await rt.ontology.getObject(session, identity, query.object, trail(context)) instanceof Denied) return hidden();
  const ws = identity.principal.workspaceId;
  const filters = { action: query.action ?? null, object: query.object ?? null, type: query.type ?? null, proposal: query.proposal ?? null, since: query.since ?? null };
  const columns = invocationColumns.split(', ').map(c => 'i.' + c).join(', ');
  return assertValid<ActionExecutionPage>('ActionExecutionPage', await page<ActionExecution, InvocationRow>(rt, session, identity, 'invocations', query, filters, async after => {
    const rows = (await session.query<InvocationRow>(`SELECT ${columns} FROM acoes.invocations i JOIN acoes.proposals p ON p.tenant_id = i.tenant_id AND p.workspace_id = i.workspace_id AND p.proposal_id = i.proposal_id
      WHERE i.tenant_id = $1 AND i.workspace_id = $2 AND ($3::text IS NULL OR p.action_id = $3)
        AND ($4::text IS NULL OR i.receipt -> 'changed' @> jsonb_build_array(jsonb_build_object('objectId', $4::text)))
        AND ($5::text IS NULL OR i.receipt -> 'changed' @> jsonb_build_array(jsonb_build_object('typeId', $5::text)))
        AND ($6::text IS NULL OR i.proposal_id = $6) AND ($7::timestamptz IS NULL OR i.created_at >= $7::timestamptz)
        AND ($8::timestamptz IS NULL OR (i.created_at, i.invocation_id COLLATE "C") < ($8::timestamptz, $9::text COLLATE "C"))
      ORDER BY i.created_at DESC, i.invocation_id COLLATE "C" DESC LIMIT $10`,
    [session.tenantId, ws, filters.action, filters.object, filters.type, filters.proposal, filters.since, after?.at ?? null, after?.id ?? null, batchSize])).rows;
    return rows.map(row => ({ row, position: { id: row.invocation_id, at: row.created_at.toISOString() } }));
  }, row => executionView(rt, session, identity, row, context)));
}

async function executionView(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: InvocationRow, context: ActionsContext): Promise<ActionExecution | null> {
  const ws = identity.principal.workspaceId, scope = { tenantId: session.tenantId, workspaceId: ws };
  const proposal = await loadProposal(session, ws, row.proposal_id);
  const approval = await loadApprovalById(session, ws, row.approval_id);
  if (!proposal || !approval) return null;
  // The same reading of the detail of the proposal: those who do not read it do not know about the execution.
  if (await authorize(rt, session, identity, proposal.action_id, 'read', context) instanceof Denied) return null;
  const read = await proposalView(rt, session, identity, proposal, context);
  if (read instanceof Denied) return null;
  const visible = new Map<string, ReadonlySet<string>>();
  for (const entry of row.receipt.changed) {
    const object = await rt.ontology.getObject(session, identity, entry.objectId, trail(context));
    if (object instanceof Denied) return null;
    visible.set(entry.objectId, new Set(Object.keys(object.properties)));
  }
  const recorded = row.receipt.changes !== undefined;
  const changes = (row.receipt.changes ?? legacyChanges(proposal))
    .filter(change => change.property === null || visible.get(change.objectId)?.has(change.property))
    .map(change => ({ ...change, beforeRecorded: recorded && change.kind === 'modifyObject' }));
  const reason = (await session.query<{ reason: string | null }>('SELECT reason FROM acoes.approvals WHERE tenant_id = $1 AND workspace_id = $2 AND approval_id = $3', [session.tenantId, ws, row.approval_id])).rows[0]?.reason ?? null;
  return {
    invocation: ref(scope, 'action-invocation', row.invocation_id, 'r1'),
    proposal: ref(scope, 'action-proposal', row.proposal_id, `r${proposal.revision}`),
    definition: ref(scope, 'action', proposal.action_id, `v${proposal.action_version_no}`),
    proposedBy: { kind: proposal.proposed_by === 'human' ? 'person' : proposal.proposed_by, subjectId: proposal.origin_subject_id },
    proposedAt: proposal.created_at.toISOString(),
    approvedBy: { subjectId: approval.subject_id, decidedAt: approval.decided_at.toISOString(), reason },
    appliedBy: row.subject_id,
    appliedAt: row.created_at.toISOString(),
    changes,
  };
}

/** For executions saved before change tracking, use the proposed value as the new value and leave the previous value unknown. */
function legacyChanges(proposal: ProposalRow): StoredChange[] {
  if (proposal.edits) return proposal.edits.flatMap((e): StoredChange[] => e.kind === 'modifyObject' || e.kind === 'createObject'
    ? Object.entries(e.properties).map(([property, after]) => ({ kind: e.kind, typeId: e.typeId, objectId: e.objectId, property, relation: null, targetId: null, before: null, after }))
    : e.implicit ? [] : [{ kind: e.kind, typeId: e.typeId, objectId: e.objectId, property: null, relation: e.relation ?? null, targetId: e.targetId ?? null, before: null, after: null }]);
  return proposal.effects.map(e => ({ kind: 'modifyObject' as const, typeId: e.typeId, objectId: e.objectId, property: e.property, relation: null, targetId: null, before: null, after: e.proposedValue }));
}
