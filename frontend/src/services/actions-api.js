// Actions through the real API: published definitions, proposals (with preview and read set), human approvals and
// invocations. Approval is human only; the server decides who may approve or invoke (separation of duties) and the
// screens show those reasons instead of hiding errors.
import {phrase} from '../core/i18n.js';
import {request, mutate, pagePath, segment} from '../real/api.js';
import {activeBranch, branchApi} from './ontology-branches-api.js';
import {approvalBody, invocationBody, definitionVersionNumber} from './actions-bodies.js';

const cell = value => value && typeof value === 'object' && 'type' in value && 'value' in value ? (value.type === 'null' ? null : value.value) : value;
const objectRef = ref => ({typeId: ref.typeId, id: ref.objectId, revision: ref.revision});
const page = (body, map) => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items.map(map), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
};
export const definitionRow = d => ({
  id: d.ref.id, ref: d.ref, displayName: d.displayName ?? '',archived:d.archived===true,lifecycleRevision:d.lifecycleRevision||1,canArchive:d.canArchive===true, version: d.ref.version, approval: d.approval, externalEffects: d.externalEffects, timeoutSeconds: d.timeoutSeconds, separationOfDuties: d.separationOfDuties, proposalTtlSeconds: d.proposalTtlSeconds, approvalTtlSeconds: d.approvalTtlSeconds, policyVersion: d.policyVersion, effects: d.effects ?? [],
  affectedTypes: (d.affectedTypes ?? []).map(t => t.id), writable: (d.writableProperties ?? []).map(w => ({typeId: w.typeId, property: w.property, owner: w.owner, effect: w.effect})),
  inputs: (d.input?.schema?.columns ?? []).map(c => ({...c})),
  parameters: d.input?.parameters ?? null, rules: d.rules ?? null, submissionCriteria: d.submissionCriteria ?? [], maxBatchItems: d.maxBatchItems ?? 1,
  sections: d.sections ?? [], writeback: d.writeback === true, inlineEdits: d.inlineEdits === true,
});
// Where Action is in Workspace (GET/PUT /v1/action-definitions/{id}/location): folder and path; without folder, the two null.
export const locationRow = l => ({folder: l?.folder ?? null, path: l?.path ?? null});
export const proposalRow = (p, etag = null) => ({
  id: p.ref.id, ref: p.ref, etag,archived:p.archived===true,archiveRevision:p.archiveRevision||1,canArchive:p.canArchive===true, definition: p.definition?.id ?? '', definitionRef: p.definition, state: p.state, proposedBy: p.proposedBy, proposerSubjectId: p.proposerSubjectId ?? null, createdAt: p.createdAt ?? null, expiresAt: p.expiresAt,
  previewDigest: p.previewDigest, inputDigest: p.inputDigest,
  input: Object.fromEntries(Object.entries(p.input ?? {}).map(([k, v]) => [k, cell(v)])),
  readSet: (p.readSet ?? []).map(objectRef),
  effects: (p.effects ?? []).map(e => ({target: objectRef(e.target), property: e.property, owner: e.owner, mode: e.mode, value: cell(e.proposedValue)})),
  inputs: p.inputs ?? null, edits: p.edits ?? null, functionRuns: p.functionRuns ?? [],
});
export const approvalRow = a => ({id: a.ref.id, ref: a.ref, proposal: a.proposal?.id ?? '', proposalRef: a.proposal, state: a.state, subjectId: a.subjectId, decidedAt: a.decidedAt, expiresAt: a.expiresAt, previewDigest: a.previewDigest});
// An applied execution (GET /v1/action-invocations): who proposed, who approved, when and what changed, before and after.
export const executionRow = e => ({
  id: e.invocation.id, proposal: e.proposal.id, definition: e.definition.id, definitionVersion: e.definition.version,
  proposedBy: e.proposedBy.kind, proposerSubjectId: e.proposedBy.subjectId, proposedAt: e.proposedAt,
  approverSubjectId: e.approvedBy.subjectId, approvedAt: e.approvedBy.decidedAt, reason: e.approvedBy.reason ?? null,
  appliedBy: e.appliedBy, appliedAt: e.appliedAt,
  changes: (e.changes ?? []).map(c => ({kind: c.kind, typeId: c.typeId, objectId: c.objectId, property: c.property ?? null, relation: c.relation ?? null, targetId: c.targetId ?? null, before: c.beforeRecorded ? cell(c.before) : undefined, after: cell(c.after), beforeRecorded: c.beforeRecorded === true})),
});
// Filters from the execution list: action (Act type log), object (Object history), type (Usage of type), proposal, since (installer UTC).
export const executionsPath = ({action, object, type, proposal, since, cursor, limit = 100} = {}) => {
  let path = pagePath('/v1/action-invocations', cursor, limit);
  for (const [key, value] of Object.entries({action, object, type, proposal, since})) if (value) path += `&${key}=${encodeURIComponent(value)}`;
  return path;
};
// Actions process on objects of a type (Vertex Process tab): GET /v1/action-process?type=&since=.
export const processPath = ({type, since} = {}) => `/v1/action-process?type=${encodeURIComponent(type ?? '')}${since ? `&since=${encodeURIComponent(since)}` : ''}`;
export const invocationRow = i => ({id: i.ref.id, ref: i.ref, state: i.state, proposal: i.proposal?.id ?? '', receipt: i.localReceipt ?? null, effects: i.effects ?? []});

// Consume only server-authorized pages. A cursor never implies a hidden item count.
export async function allActionPages(read, signal) {
  const items = [], seen = new Set(); let cursor;
  do {
    const page = await read({cursor, signal}); items.push(...page.items);
    cursor = page.nextCursor || undefined;
    if (cursor && seen.has(cursor)) throw new Error(phrase('The server repeated a page cursor. Reload the list.'));
    if (cursor) seen.add(cursor);
    if (signal?.aborted) return [];
  } while (cursor);
  return items;
}

export const actionsApi = {
  async location(id, signal) { return locationRow((await request(`/v1/action-definitions/${segment(id)}/location`, {signal})).body); },
  async setLocation(id, parent) { return locationRow((await request(`/v1/action-definitions/${segment(id)}/location`, {method: 'PUT', body: {parent}})).body); },
  async definition(id, signal) { return definitionRow((await request(`/v1/action-definitions/${segment(id)}`, {signal})).body); },
  async definitions({cursor, signal,archived=false} = {}) { return page((await request(pagePath('/v1/action-definitions', cursor, 100)+(archived?'&archived=true':''), {signal})).body, definitionRow); },
  async archivedDefinition(id,signal){return definitionRow((await request(`/v1/action-definitions/${segment(id)}?archived=true`,{signal})).body);},
  async definitionLifecycle(definition,archived){return definitionRow((await mutate(`/v1/action-definitions/${segment(definition.id)}/lifecycle`,{archived,expectedDefinitionVersion:Number(definition.version.replace(/^v/,''))},{etag:`"${definition.lifecycleRevision}"`})).body);},
  // state: pending|preview|approved|rejected|expired|invalidated. Pending without mine = what this human session may approve now.
  // A new action type has no If-Match; an edit senses the version it replaces and the server stores the next one.
  // Inside a branch the definition becomes a draft of the branch (only action types made of rules can be drafted).
  async create(body) { if (activeBranch()) { await branchApi.put(activeBranch(), 'action-type', body.actionId, body); return {id: body.actionId, version: 'branch draft'}; } return definitionRow((await mutate('/v1/action-definitions', body)).body); },
  async update(body, version) { if (activeBranch()) { await branchApi.put(activeBranch(), 'action-type', body.actionId, body); return {id: body.actionId, version: 'branch draft'}; } return definitionRow((await mutate('/v1/action-definitions', body, {etag: `"${definitionVersionNumber(version)}"`})).body); },
  // body: {definition, input, readSet} (proposalBody). The server answers with the preview of what would change.
  async propose(body) { const result = await mutate('/v1/action-proposals', body); return proposalRow(result.body, result.etag); },
  async proposals({state = '', mine = false,archived=false, cursor, signal} = {}) {
    let path = pagePath('/v1/action-proposals', cursor, 100);
    if (state) path += '&state=' + encodeURIComponent(state);
    if (mine) path += '&mine=true';
    if(archived)path+='&archived=true';
    return page((await request(path, {signal})).body, p => proposalRow(p));
  },
  async proposal(id, signal) { const found = await request(`/v1/action-proposals/${segment(id)}`, {signal}); return proposalRow(found.body, found.etag); },
  async proposalLifecycle(proposal,archived){return proposalRow((await mutate(`/v1/action-proposals/${segment(proposal.id)}/lifecycle`,{archived,expectedProposalRevision:Number(proposal.ref.version.replace(/^r/,''))},{etag:`"${proposal.archiveRevision}"`})).body);},
  async approvals({cursor, signal} = {}) { return page((await request(pagePath('/v1/approvals', cursor, 100), {signal})).body, approvalRow); },
  // decision: 'approve' | 'reject'. The digests pin what the person saw; If-Match pins the revision.
  async decide(proposal, decision) {
    if (!proposal.etag) throw new Error(phrase('Reload the proposal to obtain its revision.'));
    const result = await mutate(`/v1/action-proposals/${segment(proposal.id)}/approval`, approvalBody(proposal, decision), {etag: proposal.etag});
    return approvalRow(result.body);
  },
  async invoke(proposal, approval) {
    const result = await mutate('/v1/action-invocations', invocationBody(proposal, approval));
    return invocationRow(result.body);
  },
  async resendEffect(id) { return (await mutate(`/v1/action-effects/${segment(id)}/resend`, {})).body; },
  async executions({signal, ...filters} = {}) { return page((await request(executionsPath(filters), {signal})).body, executionRow); },
  async invocation(id, signal) { return invocationRow((await request(`/v1/action-invocations/${segment(id)}`, {signal})).body); },
  async process({signal, ...query} = {}) { return (await request(processPath(query), {signal})).body; },
};
