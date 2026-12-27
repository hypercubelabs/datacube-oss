// Actions by API (SEC-08), with actual PostgreSQL and the IdP test in process: the flow propose -> approve -> invoke with Idempotency-Key and If-Match; the Tess (token with `act`) and
// the service account never approves or invokes; session and membership are rechecked on each request; tenant B sees nothing of A; writeback and automation have no route.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { isValid } from '@datacube/contracts-ts';
import type { ActionInvocation, ActionProposal, Approval, ObjectRecord, Principal, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { grantMembership, refsOf, revoke, revokeMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import { deliveryDateAction, deliveryDateActionId } from '@datacube/actions/fixture';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { emitSnapshotCommitted } from '@datacube/ontology/testing';
import { buildApp } from '../../src/index.ts';
import { A, B, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
let datasetIds = {} as Record<FixtureDataset, string>;
const ctx = { requestId: 'req-api-actions' };
const deliveryColumns = ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'];
const everyColumn = [...new Set(Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name))), 'priority', ...deliveryColumns];

const identityOf = (subject: string, groups: string[] = [], kind: Principal['subjectKind'] = 'human'): ResolvedIdentity => ({
  principal: { tenantId: A, workspaceId: WS1, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null,
  token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
});

before(async () => {
  w = await buildWorld();
  const seed = { actor: installer(A), requestId: 'seed-actions' };
  await w.app.withTenant(A, async s => {
    for (const [subject, kind, groups] of [['modeler', 'human', ['modelers']], ['pia', 'human', ['planners']], ['paulo', 'human', ['planners']], ['quinn', 'human', ['planners']], ['lia', 'human', ['readers']], ['svc-tess', 'service', []], ['svc-ops', 'service', []]] as const) {
      await grantMembership(s, seed, { workspaceId: WS1, subjectId: subject, subjectKind: kind, groups: [...groups] });
    }
    const rule = (policyId: string, subject: { kind: 'human' | 'service' | 'group'; id: string }, resource: { kind: string; id?: string }, operations: string[], allowedColumns: string[] = []) =>
      publishPolicy(s, seed, { policyId, workspaceId: WS1, subject, resource, operations, allowedColumns });
    await rule('admins-datasets', { kind: 'group', id: 'admins' }, { kind: 'dataset' }, ['create', 'read', 'write', 'delete'], everyColumn);
    await rule('worker-datasets', { kind: 'service', id: 'svc-worker' }, { kind: 'dataset' }, ['read', 'write'], everyColumn);
    await rule('modelers-datasets', { kind: 'group', id: 'modelers' }, { kind: 'dataset' }, ['read'], everyColumn);
    await rule('modelers-types', { kind: 'group', id: 'modelers' }, { kind: 'object-type' }, ['create', 'read', 'write'], everyColumn);
    await rule('modelers-actions', { kind: 'group', id: 'modelers' }, { kind: 'action' }, ['create', 'read']);
    await rule('planners-read', { kind: 'group', id: 'planners' }, { kind: 'object-type', id: 'delivery' }, ['read'], deliveryColumns);
    await rule('planners-write', { kind: 'group', id: 'planners' }, { kind: 'object-type', id: 'delivery' }, ['write'], ['operationalDate']);
    await rule('planners-actions', { kind: 'group', id: 'planners' }, { kind: 'action' }, ['read', 'propose', 'approve', 'invoke']);
    await rule('readers-read', { kind: 'group', id: 'readers' }, { kind: 'object-type', id: 'delivery' }, ['read'], deliveryColumns);
    await rule('readers-actions', { kind: 'group', id: 'readers' }, { kind: 'action' }, ['read']);
    await rule('tess-read', { kind: 'service', id: 'svc-tess' }, { kind: 'object-type', id: 'delivery' }, ['read'], deliveryColumns);
    await rule('tess-write', { kind: 'service', id: 'svc-tess' }, { kind: 'object-type', id: 'delivery' }, ['write'], ['operationalDate']);
    await rule('tess-actions', { kind: 'service', id: 'svc-tess' }, { kind: 'action' }, ['read', 'propose']);
    // The service alone has all permission on actions and deliveries: it still does not propose, approve or invoke.
    await rule('ops-actions', { kind: 'service', id: 'svc-ops' }, { kind: 'action' }, ['read', 'propose', 'approve', 'invoke']);
    await rule('ops-delivery', { kind: 'service', id: 'svc-ops' }, { kind: 'object-type', id: 'delivery' }, ['read', 'write'], deliveryColumns);
  });
  // Datasets, types and objects of the fixture of ontology, in the tenant A.
  const admin = identityOf('carol', ['admins']);
  const worker = identityOf('svc-worker', [], 'service');
  const ids = {} as Record<FixtureDataset, string>;
  const rows = fixtureRows();
  for (const name of Object.keys(fixtureDatasets) as FixtureDataset[]) {
    ids[name] = (unwrap(await w.app.withTenant(A, s => w.catalog.createAsset(s, admin, { parent: null, kind: 'dataset', name: fixtureDatasets[name], classification: 'internal' }, `k-${name}`, ctx))) as { ref: { id: string } }).ref.id;
    const receipt = unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, worker, {
      commit: { dataset: { tenantId: A, workspaceId: WS1, kind: 'dataset', id: ids[name], version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestRow('1'), runId: `run-${name}`, attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: `commit-${name}`, validatedOutputDigest: digestRow('2') },
      schema: fixtureSchemas[name],
      format: 'iceberg',
      physicalBinding: { tenantId: A, workspaceId: WS1, kind: 'iceberg-binding', id: `binding-${name}`, version: 'v1' },
    }, ctx)));
    w.reader.seed({ tenantId: A, workspaceId: WS1 }, ids[name], 's1', rows[name]);
    await w.app.withTenant(A, s => emitSnapshotCommitted(s, { workspaceId: WS1, receipt, requestId: `commit-${name}` }));
  }
  datasetIds = ids;
  const modeler = identityOf('modeler', ['modelers']);
  const types = fixtureTypes({ tenantId: A, workspaceId: WS1 }, ids);
  for (const key of ['customer', 'supplier', 'order', 'delivery'] as const) unwrap(await w.app.withTenant(A, s => w.ontology.createType(s, modeler, types[key], `type-${key}`, ctx)));
  const summary = await w.app.withTenant(A, s => w.ontology.projectPending(s, { requestId: 'req-projection' }));
  assert.deepEqual(summary.failed, []);
  unwrap(await w.app.withTenant(A, s => w.actions.registerDefinition(s, modeler, deliveryDateAction(), ctx)));
  unwrap(await w.app.withTenant(A, s => w.actions.registerDefinition(s, modeler, deliveryDateAction({ actionId: 'alterar-data-dois-olhos', separationOfDuties: true }), ctx)));
});
after(async () => { assert.deepEqual(w.unexpected, []); await w.close(); });

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, options: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const response = await w.fastify.inject({
    method,
    url,
    headers: { ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, raw: response.body, headers: response.headers as Record<string, any> };
}
const person = (sub: string) => w.token({ sub });
const viaTess = (sub: string) => w.token({ sub, actor: 'svc-tess' });
const serviceAlone = () => w.token({ sub: 'svc-ops' });
const zed = () => w.token({ sub: 'zed', tenant: B });
const idem = (key: string, extra: Record<string, string> = {}) => ({ 'idempotency-key': key, ...extra });
const problem = (reply: Reply, status: number, code: string) => {
  assert.equal(reply.status, status, reply.raw);
  assert.ok(isValid('Problem', reply.body), reply.raw);
  assert.equal(reply.body.code, code);
  return reply.body;
};
const rowsOf = async (sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;
const str = (value: string): TypedValue => ({ type: 'string', value });
const day = (value: string): TypedValue => ({ type: 'date', value });
let counter = 0;
const key = (name: string) => `${name}-${++counter}`;
const definition = (id = deliveryDateActionId) => ({ tenantId: A, workspaceId: WS1, kind: 'action', id, version: 'current' });

async function objectRef(token: string, objectId: string) {
  const read = await call('GET', `/v1/objects/${objectId}`, { token });
  assert.equal(read.status, 200, read.raw);
  return { revision: (read.body as ObjectRecord).object.revision, ref: (read.body as ObjectRecord).object };
}
async function propose(token: string, delivery = 'delivery:ENT-01', options: { date?: string; actionId?: string; reader?: string } = {}): Promise<Reply> {
  const { ref } = await objectRef(await person(options.reader ?? 'pia'), delivery);
  return call('POST', '/v1/action-proposals', { token, body: { definition: definition(options.actionId), input: { delivery: str(delivery), newDate: day(options.date ?? '2026-10-05') }, readSet: [ref] }, headers: idem(key('prop')) });
}
const approve = (token: string, proposal: ActionProposal, etag: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = idem(key('apv'))) =>
  call('POST', `/v1/action-proposals/${proposal.ref.id}/approval`, { token, body: { previewDigest: proposal.previewDigest, inputDigest: proposal.inputDigest, decision: 'approve', ...extra }, headers: { 'if-match': etag, ...headers } });
const invokeBody = (proposal: ActionProposal, approval: Approval) => ({ proposal: proposal.ref, approval: approval.ref, expectedPreviewDigest: proposal.previewDigest });
const invoke = (token: string, proposal: ActionProposal, approval: Approval, headers: Record<string, string> = idem(key('inv'))) => call('POST', '/v1/action-invocations', { token, body: invokeBody(proposal, approval), headers });
const counts = async () => ({
  proposals: (await rowsOf('SELECT count(*)::int AS n FROM acoes.proposals'))[0].n,
  approvals: (await rowsOf('SELECT count(*)::int AS n FROM acoes.approvals'))[0].n,
  invocations: (await rowsOf('SELECT count(*)::int AS n FROM acoes.invocations'))[0].n,
  revisions: await rowsOf("SELECT object_id, revision FROM ontologia.objects WHERE tenant_id = $1 AND type_id = 'delivery' ORDER BY 1", [A]),
});

test('without token, all the actions route is 401 (before reading the body)', async () => {
  for (const [method, url] of [['GET', '/v1/action-definitions'], ['GET', '/v1/action-proposals'], ['GET', '/v1/approvals'], ['GET', '/v1/action-definitions/x'], ['POST', '/v1/action-proposals'], ['GET', '/v1/action-proposals/x'], ['POST', '/v1/action-proposals/x/approval'], ['GET', '/v1/approvals/x'], ['POST', '/v1/action-invocations'], ['GET', '/v1/action-invocations/x']] as const) {
    problem(await call(method, url, method === 'POST' ? { body: {}, headers: idem('k', { 'if-match': '"1"' }) } : {}), 401, 'unauthenticated');
  }
});

test('the end-to-end flow by API: definition, proposed (201), approval (201, If-Match), invocation (202) and repetition with the same key returns the same receipt', async () => {
  const definitionReply = await call('GET', `/v1/action-definitions/${deliveryDateActionId}`, { token: await person('pia') });
  assert.equal(definitionReply.status, 200, definitionReply.raw);
  assert.ok(isValid('ActionDefinition', definitionReply.body));
  assert.deepEqual([definitionReply.headers.etag, definitionReply.body.approval, definitionReply.body.externalEffects], ['"1"', 'human', 'none']);

  const created = await propose(await person('pia'));
  assert.equal(created.status, 201, created.raw);
  const proposal: ActionProposal = created.body;
  assert.ok(isValid('ActionProposal', proposal));
  assert.deepEqual([created.headers.etag, created.headers.location, proposal.state, proposal.proposedBy], ['"1"', `/v1/action-proposals/${proposal.ref.id}`, 'preview', 'human']);
  const read = await call('GET', `/v1/action-proposals/${proposal.ref.id}`, { token: await person('pia') });
  assert.deepEqual([read.status, read.body, read.headers.etag], [200, proposal, '"1"']);

  const approved = await approve(await person('pia'), proposal, created.headers.etag, {}, idem('k-aprova'));
  assert.equal(approved.status, 201, approved.raw);
  const approval: Approval = approved.body;
  assert.ok(isValid('Approval', approval));
  assert.deepEqual([approved.headers.location, approved.headers.etag, approval.state, approval.subjectKind, approval.subjectId], [`/v1/approvals/${approval.ref.id}`, '"1"', 'approved', 'human', 'pia']);
  const replayApproval = await approve(await person('pia'), proposal, created.headers.etag, {}, idem('k-aprova'));
  assert.deepEqual([replayApproval.status, replayApproval.body], [201, approval]);
  assert.deepEqual((await call('GET', `/v1/approvals/${approval.ref.id}`, { token: await person('pia') })).body, approval);
  assert.equal((await call('GET', `/v1/action-proposals/${proposal.ref.id}`, { token: await person('pia') })).body.state, 'approved');

  const before = await objectRef(await person('pia'), 'delivery:ENT-01');
  const invoked = await invoke(await person('pia'), proposal, approval, idem('k-invoca'));
  assert.equal(invoked.status, 202, invoked.raw);
  const invocation: ActionInvocation = invoked.body;
  assert.ok(isValid('ActionInvocation', invocation));
  assert.deepEqual([invocation.state, invocation.externalEffects, invoked.headers.location, invoked.headers.etag], ['committed', [], `/v1/action-invocations/${invocation.ref.id}`, '"1"']);
  const again = await invoke(await person('pia'), proposal, approval, idem('k-invoca'));
  assert.deepEqual([again.status, again.body], [202, invocation]);
  assert.deepEqual((await call('GET', `/v1/action-invocations/${invocation.ref.id}`, { token: await person('pia') })).body, invocation);

  // The object changed once: the operational date, revision +1 and the reputable derivative.
  const object = await call('GET', '/v1/objects/delivery:ENT-01', { token: await person('pia') });
  assert.equal(object.body.object.revision, before.revision + 1);
  assert.deepEqual([object.body.properties.operationalDate, object.body.properties.delayDays, object.body.properties.isLate], [day('2026-10-05'), { type: 'integer', value: '15' }, { type: 'boolean', value: true }]);
  assert.equal((await rowsOf("SELECT count(*)::int AS n FROM fundacao.outbox WHERE event_type = 'action.invocation_committed'"))[0].n, 1);
});

test('headers: Idempotency-Key mandatory in the three written, If-Match quotes in approval (old is 409), body with extra field is 400', async () => {
  const token = await person('pia');
  const { ref } = await objectRef(token, 'delivery:ENT-02');
  const body = { definition: definition(), input: { delivery: str('delivery:ENT-02'), newDate: day('2026-10-05') }, readSet: [ref] };
  const noKey = problem(await call('POST', '/v1/action-proposals', { token, body }), 400, 'invalid_schema');
  assert.deepEqual(noKey.details, [{ field: 'idempotency-key', reason: 'required' }]);
  for (const extra of [{ state: 'approved' }, { approval: { state: 'approved' } }, { proposedBy: 'human' }, { writeback: true }]) {
    problem(await call('POST', '/v1/action-proposals', { token, body: { ...body, ...extra }, headers: idem(key('extra')) }), 400, 'invalid_schema');
  }
  const created = await call('POST', '/v1/action-proposals', { token, body, headers: idem(key('ok')) });
  assert.equal(created.status, 201, created.raw);
  const proposal: ActionProposal = created.body;
  const decision = { previewDigest: proposal.previewDigest, inputDigest: proposal.inputDigest, decision: 'approve' };
  const url = `/v1/action-proposals/${proposal.ref.id}/approval`;
  problem(await call('POST', url, { token, body: decision, headers: idem(key('a')) }), 400, 'invalid_schema');
  problem(await call('POST', url, { token, body: decision, headers: { 'if-match': '1', ...idem(key('a')) } }), 400, 'invalid_schema');
  problem(await call('POST', url, { token, body: decision, headers: { 'if-match': '"0"', ...idem(key('a')) } }), 400, 'invalid_schema');
  problem(await call('POST', url, { token, body: decision, headers: { 'if-match': '"1"' } }), 400, 'invalid_schema');
  problem(await call('POST', url, { token, body: decision, headers: { 'if-match': '"7"', ...idem(key('a')) } }), 409, 'revision_conflict');
  problem(await call('POST', url, { token, body: { ...decision, previewDigest: `sha256:${'a'.repeat(64)}` }, headers: { 'if-match': '"1"', ...idem(key('a')) } }), 409, 'revision_conflict');
  problem(await call('POST', url, { token, body: { ...decision, subjectKind: 'service' }, headers: { 'if-match': '"1"', ...idem(key('a')) } }), 400, 'invalid_schema');
  problem(await call('POST', '/v1/action-invocations', { token, body: { proposal: proposal.ref } }), 400, 'invalid_schema');
  assert.equal((await rowsOf('SELECT count(*)::int AS n FROM acoes.approvals WHERE proposal_id = $1', [proposal.ref.id]))[0].n, 0);
});

test('SEC-08: Tess proposes (token with `act`), but never approves or invokes; service account alone does not propose, approves, does not invoke; the person approves what Tess proposed', async () => {
  const proposed = await propose(await viaTess('pia'), 'delivery:ENT-03', { date: '2026-10-08' });
  assert.equal(proposed.status, 201, proposed.raw);
  const proposal: ActionProposal = proposed.body;
  assert.deepEqual([proposal.proposedBy, proposal.state], ['tess', 'preview']);
  const before = await counts();
  // Tess tries to approve on behalf of the person: 403, nothing recorded, try on the trail.
  problem(await approve(await viaTess('pia'), proposal, proposed.headers.etag), 403, 'forbidden');
  problem(await approve(await serviceAlone(), proposal, proposed.headers.etag), 403, 'forbidden');
  assert.deepEqual(await counts(), before);
  assert.equal((await call('GET', `/v1/action-proposals/${proposal.ref.id}`, { token: await person('pia') })).body.state, 'preview');
  assert.ok((await rowsOf("SELECT 1 FROM fundacao.audit WHERE operation = 'actions.approval.decide' AND decision = 'denied' AND resource_id = $1", [proposal.ref.id])).length >= 2);
  // Service alone doesn't even propose.
  const { ref } = await objectRef(await person('pia'), 'delivery:ENT-03');
  problem(await call('POST', '/v1/action-proposals', { token: await serviceAlone(), body: { definition: definition(), input: { delivery: str('delivery:ENT-03'), newDate: day('2026-10-08') }, readSet: [ref] }, headers: idem(key('svc')) }), 403, 'forbidden');
  assert.equal((await counts()).proposals, before.proposals);
  // The person approves the preview he saw; Tess and the service still cannot invoke with ready approval.
  const approved = await approve(await person('pia'), proposal, proposed.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  const approval: Approval = approved.body;
  const afterApproval = await counts();
  problem(await invoke(await viaTess('pia'), proposal, approval), 403, 'approval_required');
  problem(await invoke(await serviceAlone(), proposal, approval), 403, 'approval_required');
  problem(await invoke(await person('paulo'), proposal, approval), 403, 'approval_required');
  assert.deepEqual(await counts(), afterApproval);
  assert.equal((await invoke(await person('pia'), proposal, approval)).status, 202);
});

test('Authentication at each request: token revoked after approval is 401 and membership repealed is 403, without any effect', async () => {
  const proposed = await propose(await person('pia'), 'delivery:ENT-04');
  const proposal: ActionProposal = proposed.body;
  const approvedByPia = (await approve(await person('pia'), proposal, proposed.headers.etag)).body as Approval;
  const secondProposed = await propose(await person('paulo'), 'delivery:ENT-05', { reader: 'paulo' });
  const second: ActionProposal = secondProposed.body;
  const approvedByPaulo = (await approve(await person('paulo'), second, secondProposed.headers.etag)).body as Approval;
  const before = await counts();
  // Repeats the pia token and the membership of the paulo between approval and invocation.
  const piaToken = await person('pia');
  const verified = await w.identity.verify(`Bearer ${piaToken}`);
  await w.app.withTenant(A, s => revoke(s, { actor: installer(A), requestId: 'rev-actions' }, { subjectId: 'pia', refs: refsOf(verified, 'token'), reason: 'security', expiresAt: new Date(verified.expiresAt * 1000) }));
  problem(await invoke(piaToken, proposal, approvedByPia), 401, 'unauthenticated');
  await w.app.withTenant(A, s => revokeMembership(s, { actor: installer(A), requestId: 'rev-actions-2' }, { workspaceId: WS1, subjectId: 'paulo' }));
  problem(await invoke(await person('paulo'), second, approvedByPaulo), 403, 'forbidden');
  assert.deepEqual(await counts(), before);
  // A new sink token (another session) invokes with the same approval: the approval is from SUJEITO, not from the session.
  assert.equal((await invoke(await w.token({ sub: 'pia', jti: 'outra-sessao' }), proposal, approvedByPia)).status, 202);
});

test('expired approval and policy changed by API: 403 no effect, and the status of the proposal shows the reason', async () => {
  const proposed = await propose(await person('pia'), 'delivery:ENT-02', { date: '2026-10-21' });
  const proposal: ActionProposal = proposed.body;
  const approval = (await approve(await person('pia'), proposal, proposed.headers.etag)).body as Approval;
  const before = await counts();
  const real = w.clock.current;
  w.clock.current = new Date(real.getTime() + 11 * 60_000);
  try {
    const refused = problem(await invoke(await person('pia'), proposal, approval), 403, 'approval_required');
    assert.deepEqual(refused.details, [{ field: 'approval', reason: 'expired' }]);
    assert.equal((await call('GET', `/v1/approvals/${approval.ref.id}`, { token: await person('pia') })).body.state, 'expired');
  } finally {
    w.clock.current = real;
  }
  assert.deepEqual(await counts(), before);
  // Policy has changed: the pending proposal is invalidated.
  const second = await propose(await person('pia'), 'delivery:ENT-02', { date: '2026-10-22' });
  const secondProposal: ActionProposal = second.body;
  const secondApproval = (await approve(await person('pia'), secondProposal, second.headers.etag)).body as Approval;
  await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-regra' }, { policyId: 'qualquer-regra', workspaceId: WS1, subject: { kind: 'human', id: 'ninguem' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['x'] }));
  problem(await invoke(await person('pia'), secondProposal, secondApproval), 403, 'policy_revoked');
  assert.equal((await call('GET', `/v1/action-proposals/${secondProposal.ref.id}`, { token: await person('pia') })).body.state, 'invalidated');
  assert.equal((await rowsOf('SELECT count(*)::int AS n FROM acoes.invocations'))[0].n, before.invocations);
});

test('four eyes by API: who proposed does not approve (403), another person approves and invokes', async () => {
  const proposed = await propose(await person('pia'), 'delivery:ENT-05', { actionId: 'alterar-data-dois-olhos', date: '2026-11-01' });
  assert.equal(proposed.status, 201, proposed.raw);
  const proposal: ActionProposal = proposed.body;
  problem(await approve(await person('pia'), proposal, proposed.headers.etag), 403, 'forbidden');
  // Another person (quinn) approves and invokes; after that, the proposal no longer accepts a decision.
  const approved = await approve(await person('quinn'), proposal, proposed.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  assert.equal(approved.body.subjectId, 'quinn');
  problem(await invoke(await person('pia'), proposal, approved.body), 403, 'approval_required');
  assert.equal((await invoke(await person('quinn'), proposal, approved.body)).status, 202);
});

test('Tenant B does not see or use anything of the tenant A: readings are 404, approve and invoke also; writeback and automation have no route', async () => {
  const proposed = await propose(await person('pia'), 'delivery:ENT-01', { date: '2026-12-01' });
  const proposal: ActionProposal = proposed.body;
  const approval = (await approve(await person('pia'), proposal, proposed.headers.etag)).body as Approval;
  const invocation = (await invoke(await person('pia'), proposal, approval)).body as ActionInvocation;
  const before = await counts();
  const token = await zed();
  for (const url of [`/v1/action-definitions/${deliveryDateActionId}`, `/v1/action-proposals/${proposal.ref.id}`, `/v1/approvals/${approval.ref.id}`, `/v1/action-invocations/${invocation.ref.id}`]) {
    problem(await call('GET', url, { token }), 404, 'not_found');
  }
  problem(await approve(token, proposal, '"1"'), 404, 'not_found');
  problem(await call('POST', '/v1/action-invocations', { token, body: { proposal: { ...proposal.ref, tenantId: B }, approval: { ...approval.ref, tenantId: B }, expectedPreviewDigest: proposal.previewDigest }, headers: idem(key('zed')) }), 404, 'not_found');
  assert.deepEqual(await counts(), before);
  // Closed surfaces: no external effect or automation.
  for (const [method, url] of [['GET', '/v1/writebacks/x'], ['GET', '/v1/automations/x'], ['POST', '/v1/writebacks'], ['POST', '/v1/automations'], ['PUT', '/v1/action-proposals/x'], ['DELETE', '/v1/action-proposals/x'], ['DELETE', '/v1/approvals/x']] as const) {
    problem(await call(method, url, { token: await person('pia'), body: method === 'GET' || method === 'DELETE' ? undefined : {}, headers: idem(key('closed')) }), 404, 'not_found');
  }
  assert.equal((await rowsOf("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'acoes' AND tablename = 'writebacks'"))[0].n, 0);
});

test('without the configuration of the actions, the routes respond 503 (closed failure) to those who are authenticated', async () => {
  const bare = buildApp({
    context: { readiness: [], db: w.app, security: { identity: w.identity, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: randomBytes(32) }), policy: { versionKey: randomBytes(32) } } },
    onError: error => w.unexpected.push(error),
  });
  try {
    const response = await bare.inject({ method: 'GET', url: `/v1/action-definitions/${deliveryDateActionId}`, headers: { authorization: `Bearer ${await person('pia')}` } });
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.parse(response.body).code, 'dependency_unavailable');
  } finally {
    await bare.close();
  }
});

test('POST /v1/action-definitions (DAT-50): creates v1, repeats with the same key, 409 conflict, new version with If-Match and the creator proposes, approves and invokes', async () => {
  const id = 'criada-pela-api';
  const spec = deliveryDateAction({ actionId: id });
  const ownerRules = () => rowsOf("SELECT policy_version, subject_id, operations, expires_at FROM fundacao.policies WHERE tenant_id = $1 AND policy_id = $2 ORDER BY policy_version", [A, `owner-action-${id}`]);
  const modeler = await person('modeler');

  // Delegation (Tess), service account and request without key: nothing is created; refusal is on the trail.
  const viaDelegation = await call('POST', '/v1/action-definitions', { token: await viaTess('modeler'), body: spec, headers: idem(key('def')) });
  problem(viaDelegation, 403, 'forbidden');
  problem(await call('POST', '/v1/action-definitions', { token: await serviceAlone(), body: spec, headers: idem(key('def')) }), 403, 'forbidden');
  problem(await call('POST', '/v1/action-definitions', { token: modeler, body: spec }), 400, 'invalid_schema');
  assert.equal((await rowsOf('SELECT count(*)::int AS n FROM acoes.actions WHERE action_id = $1', [id]))[0].n, 0);
  assert.ok((await rowsOf("SELECT 1 FROM fundacao.audit WHERE operation = 'actions.definition.register' AND decision = 'denied' AND tenant_id = $1", [A])).length >= 2);
  assert.deepEqual(await ownerRules(), []);

  // Those who do not have `create` on the action are refused (403), with or without session itself.
  problem(await call('POST', '/v1/action-definitions', { token: await person('lia'), body: spec, headers: idem(key('def')) }), 403, 'forbidden');

  // v1: 201 with ETag, Location and the contract body; canonical rules are born in the same transaction.
  const first = key('def');
  const created = await call('POST', '/v1/action-definitions', { token: modeler, body: spec, headers: idem(first) });
  assert.equal(created.status, 201, created.raw);
  assert.ok(isValid('ActionDefinition', created.body));
  assert.deepEqual([created.headers.etag, created.headers.location, created.body.ref.id, created.body.ref.version], ['"1"', `/v1/action-definitions/${id}`, id, 'v1']);
  const rules = await ownerRules();
  assert.deepEqual(rules.map(rule => [rule.policy_version, rule.subject_id, rule.operations, rule.expires_at]), [[1, 'modeler', ['approve', 'invoke', 'propose', 'read'], null]]);

  // Replay with the same key: same answer and no new rules.
  const replay = await call('POST', '/v1/action-definitions', { token: modeler, body: spec, headers: idem(first) });
  assert.deepEqual([replay.status, replay.body, replay.headers.etag], [201, created.body, '"1"']);
  assert.equal((await ownerRules()).length, 1);
  assert.equal((await rowsOf('SELECT count(*)::int AS n FROM acoes.actions WHERE action_id = $1', [id]))[0].n, 1);
  // Same key with another body: conflict of idempotence.
  problem(await call('POST', '/v1/action-definitions', { token: modeler, body: { ...spec, approvalTtlSeconds: 90 }, headers: idem(first) }), 409, 'idempotency_conflict');

  // Without If-Match again: the action exists, 409. Wrong If-Match: 409. If-Match "1": creates v2 without republishing rule.
  problem(await call('POST', '/v1/action-definitions', { token: modeler, body: spec, headers: idem(key('def')) }), 409, 'revision_conflict');
  problem(await call('POST', '/v1/action-definitions', { token: modeler, body: spec, headers: idem(key('def'), { 'if-match': '"7"' }) }), 409, 'revision_conflict');
  problem(await call('POST', '/v1/action-definitions', { token: modeler, body: spec, headers: idem(key('def'), { 'if-match': 'x' }) }), 400, 'invalid_schema');
  const second = key('def');
  const v2 = await call('POST', '/v1/action-definitions', { token: modeler, body: { ...spec, approvalTtlSeconds: 90 }, headers: idem(second, { 'if-match': '"1"' }) });
  assert.equal(v2.status, 201, v2.raw);
  assert.deepEqual([v2.headers.etag, v2.body.ref.version], ['"2"', 'v2']);
  problem(await call('POST', '/v1/action-definitions', { token: modeler, body: spec, headers: idem(key('def'), { 'if-match': '"1"' }) }), 409, 'revision_conflict');
  assert.equal((await ownerRules()).length, 1);
  assert.deepEqual((await call('GET', `/v1/action-definitions/${id}`, { token: modeler })).headers.etag, '"2"');
  // Registration with original property remains refused (400) and nothing is recorded.
  problem(await call('POST', '/v1/action-definitions', { token: modeler, body: { ...deliveryDateAction({ actionId: 'so-origem' }), step: { ...spec.step, property: 'carrier', value: { parameter: 'delivery' } } }, headers: idem(key('def')) }), 400, 'invalid_schema');

  // The creator, without any other rule of action, proposes, approves and invokes his own action.
  const proposed = await propose(modeler, 'delivery:ENT-02', { actionId: id });
  assert.equal(proposed.status, 201, proposed.raw);
  const approved = await approve(modeler, proposed.body, proposed.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  const invoked = await invoke(modeler, proposed.body, approved.body);
  assert.equal(invoked.status, 202, invoked.raw);
  assert.equal(invoked.body.state, 'committed');
});

test('DAT-50: Owner of type without any workspace rule reads and writes the operating property that he himself added: type, version, action, proposal, approval and invocation', async () => {
  const seed = { actor: installer(A), requestId: 'seed-dora' };
  await w.app.withTenant(A, async s => {
    await grantMembership(s, seed, { workspaceId: WS1, subjectId: 'dora', subjectKind: 'human', groups: [] });
    // Only what an administrator delivers to the person: create type and action and read the source. No leitura/escrita nor propor/aprovar/invocar rule.
    await publishPolicy(s, seed, { policyId: 'dora-create-type', workspaceId: WS1, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'object-type' }, operations: ['create'], allowedColumns: [] });
    await publishPolicy(s, seed, { policyId: 'dora-create-action', workspaceId: WS1, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'action' }, operations: ['create'] });
    await publishPolicy(s, seed, { policyId: 'dora-source', workspaceId: WS1, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'dataset', id: datasetIds.deliveries }, operations: ['read'], allowedColumns: everyColumn });
  });
  const dora = await person('dora');
  const base = fixtureTypes({ tenantId: A, workspaceId: WS1 }, datasetIds).delivery;
  const sources = base.properties.filter(property => property.owner === 'source');
  const v1 = { ...base, typeId: 'dora-entrega', properties: sources, relations: [] };
  const created = await call('POST', '/v1/object-types', { token: dora, body: v1, headers: idem(key('type')) });
  assert.equal(created.status, 201, created.raw);
  const note = { column: { name: 'note', type: 'string', nullable: true }, owner: 'operational', derivation: null };
  // Who edits the type is the workspace modeler; the writing grant goes to the DONO type (door), author of v1.
  const v2 = await call('POST', '/v1/object-types/dora-entrega/versions', { token: await person('modeler'), body: { ...v1, properties: [...sources, note] }, headers: idem(key('type'), { 'if-match': '"1"' }) });
  assert.equal(v2.status, 201, v2.raw);
  const rule = async (id: string) => (await rowsOf('SELECT operations, allowed_columns FROM fundacao.effective_policies WHERE tenant_id = $1 AND policy_id = $2', [A, id]))[0];
  assert.deepEqual(await rule('owner-write-type-dora-entrega'), { operations: ['write'], allowed_columns: [...sources.map(property => property.column.name), 'note'].sort() });
  assert.ok((await rule('owner-read-type-dora-entrega')).allowed_columns.includes('note'));
  const summary = await w.app.withTenant(A, s => w.ontology.projectPending(s, { requestId: 'req-projection-dora' }));
  assert.deepEqual(summary.failed, []);

  const action = { actionId: 'dora-anotar', input: { schemaVersion: 'v1', columns: [{ name: 'entrega', type: 'string', nullable: false }, { name: 'texto', type: 'string', nullable: true }] }, step: { kind: 'set', target: { parameter: 'entrega', typeId: 'dora-entrega' }, property: 'note', value: { parameter: 'texto' } } };
  const def = await call('POST', '/v1/action-definitions', { token: dora, body: action, headers: idem(key('def')) });
  assert.equal(def.status, 201, def.raw);
  const { ref } = await objectRef(dora, 'dora-entrega:ENT-01');
  const proposed = await call('POST', '/v1/action-proposals', { token: dora, body: { definition: definition('dora-anotar'), input: { entrega: str('dora-entrega:ENT-01'), texto: str('conferido') }, readSet: [ref] }, headers: idem(key('prop')) });
  assert.equal(proposed.status, 201, proposed.raw);
  const approved = await approve(dora, proposed.body, proposed.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  const invoked = await invoke(dora, proposed.body, approved.body);
  assert.equal(invoked.status, 202, invoked.raw);
  assert.equal(invoked.body.state, 'committed');
  // A version of the rule per version of the type that brought new property: v1 (table ones) and v2 (note).
  assert.equal((await rowsOf('SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id = $1 AND policy_id = $2', [A, 'owner-write-type-dora-entrega']))[0].n, 2);
});

test('DAT-245: owner of the type without another rule proposes, sees and approves the Action that changes column coming from the table, his and a Editor', async () => {
  const dora = await person('dora');
  await w.app.withTenant(A, s => grantMembership(s, { actor: installer(A), requestId: 'seed-edite' }, { workspaceId: WS1, subjectId: 'edite', subjectKind: 'human', groups: [] }));
  const edite = await person('edite');
  const access = await call('GET', '/v1/permissions/object-type/dora-entrega', { token: dora });
  assert.equal(access.status, 200, access.raw);
  const shared = await call('PUT', '/v1/permissions/object-type/dora-entrega', { token: dora, body: { changes: [{ principal: { kind: 'human', id: 'edite' }, level: 'edit' }] }, headers: idem(key('roles'), { 'if-match': access.headers.etag }) });
  assert.equal(shared.status, 200, shared.raw);
  const spec = { actionId: 'dora-transportadora', parameters: [{ name: 'entrega', kind: 'object', typeId: 'dora-entrega', required: true }, { name: 'valor', kind: 'value', column: { name: 'valor', type: 'string', nullable: false }, required: true }], rules: [{ kind: 'modifyObject', target: 'entrega', properties: { carrier: { parameter: 'valor' } } }] };
  const def = await call('POST', '/v1/action-definitions', { token: dora, body: spec, headers: idem(key('def')) });
  assert.equal(def.status, 201, def.raw);
  for (const [who, id, value] of [[dora, 'dora-entrega:ENT-02', 'Editada pela dona'], [edite, 'dora-entrega:ENT-03', 'Editada pela Editora']] as const) {
    const { ref } = await objectRef(who, id);
    const proposed = await call('POST', '/v1/action-proposals', { token: who, body: { definition: definition('dora-transportadora'), input: {}, inputs: [{ entrega: { object: ref }, valor: str(value) }], readSet: [ref] }, headers: idem(key('prop')) });
    assert.equal(proposed.status, 201, proposed.raw);
    // A non-relationship rule published while the proposal waits (create a table publishes one) does not take it out of the queue or prevents approval and application.
    await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-regra-245' }, { policyId: 'regra-sem-relacao', workspaceId: WS1, subject: { kind: 'human', id: 'ninguem' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['x'] }));
    const seen = await call('GET', `/v1/action-proposals/${proposed.body.ref.id}`, { token: dora });
    assert.equal(seen.status, 200, seen.raw);
    const queue = await call('GET', '/v1/action-proposals?state=pending', { token: dora });
    assert.ok(queue.body.items.some((item: { ref: { id: string } }) => item.ref.id === proposed.body.ref.id), queue.raw);
    const approved = await call('POST', `/v1/action-proposals/${proposed.body.ref.id}/approval`, { token: dora, body: { previewDigest: proposed.body.previewDigest, inputDigest: proposed.body.inputDigest, decision: 'approve', apply: true }, headers: idem(key('apv'), { 'if-match': seen.headers.etag }) });
    assert.equal(approved.status, 201, approved.raw);
    assert.deepEqual((await call('GET', `/v1/objects/${id}`, { token: dora })).body.properties.carrier, str(value));
  }
});

// DAT-108: Real HTTP over ephemeral port; resolved memberships in the invocation.
test('DAT-108: regras/lote via HTTP, Single Approves, Reevaluated Criterion and Author Message', async () => {
  const seed={actor:installer(A),requestId:'seed-dat108'};
  await w.app.withTenant(A,s=>grantMembership(s,seed,{workspaceId:WS1,subjectId:'modeler',subjectKind:'human',groups:['modelers','eligible']}));
  const token=await person('modeler');
  const address=await w.fastify.listen({host:'127.0.0.1',port:0});
  const http=async(method:string,path:string,body?:unknown,headers:Record<string,string>={})=>{
    const r=await fetch(address+path,{method,headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,body:await r.json() as any,etag:r.headers.get('etag')};
  };
  const spec={actionId:'http-rules-108',parameters:[{name:'delivery',kind:'object',typeId:'delivery',required:true},{name:'date',kind:'value',column:{name:'date',type:'date',nullable:false},required:true}],rules:[{kind:'modifyObject',target:'delivery',properties:{operationalDate:{parameter:'date'}}}],submissionCriteria:[{condition:{left:{user:'groups'},operator:'includes',right:{static:str('eligible')}},failureMessage:'Habilitação do planejador necessária.'}]};
  const created=await http('POST','/v1/action-definitions',spec,idem('http-def-108'));assert.equal(created.status,201,JSON.stringify(created.body));
  const ref=(await objectRef(token,'delivery:ENT-01')).ref;
  const body={definition:created.body.ref,input:{},inputs:[{delivery:{object:ref},date:day('2026-11-21')},{delivery:{object:ref},date:day('2026-11-22')}],readSet:[ref]};
  const missing=await http('POST','/v1/action-proposals',{...body,inputs:[{delivery:{object:ref}}]},idem('http-missing-108'));
  assert.equal(missing.status,400);assert.equal(missing.body.message,'Choose a value for date.');
  const wrong=await http('POST','/v1/action-proposals',{...body,inputs:[{delivery:{object:ref},date:{type:'string',value:'private-input-marker'}}]},idem('http-wrong-108'));
  assert.equal(wrong.status,400);assert.equal(wrong.body.message,'Check date. The value is not valid for this field.');assert.ok(!JSON.stringify(wrong.body).includes('private-input-marker'));
  const proposed=await http('POST','/v1/action-proposals',body,idem('http-proposal-108'));assert.equal(proposed.status,201,JSON.stringify(proposed.body));assert.equal(proposed.body.edits.length,1);assert.equal(proposed.body.edits[0].steps.length,2);
  const approved=await http('POST','/v1/action-proposals/'+proposed.body.ref.id+'/approval',{previewDigest:proposed.body.previewDigest,inputDigest:proposed.body.inputDigest,decision:'approve'},idem('http-approve-108',{'if-match':proposed.etag!}));assert.equal(approved.status,201,JSON.stringify(approved.body));
  await w.app.withTenant(A,s=>grantMembership(s,seed,{workspaceId:WS1,subjectId:'modeler',subjectKind:'human',groups:['modelers']}));
  const invocation={proposal:proposed.body.ref,approval:approved.body.ref,expectedPreviewDigest:proposed.body.previewDigest};
  const denied=await http('POST','/v1/action-invocations',invocation,idem('http-invoke-108'));assert.equal(denied.status,422,JSON.stringify(denied.body));assert.equal(denied.body.message,'Habilitação do planejador necessária.');
  assert.equal((await objectRef(token,ref.objectId)).revision,ref.revision);
  await w.app.withTenant(A,s=>grantMembership(s,seed,{workspaceId:WS1,subjectId:'modeler',subjectKind:'human',groups:['modelers','eligible']}));
  const applied=await http('POST','/v1/action-invocations',invocation,idem('http-invoke-108'));assert.equal(applied.status,202,JSON.stringify(applied.body));
  const replay=await http('POST','/v1/action-invocations',invocation,idem('http-invoke-108'));assert.deepEqual(replay.body,applied.body);
  const read=await http('GET','/v1/objects/'+ref.objectId);assert.deepEqual(read.body.properties.operationalDate,day('2026-11-22'));
});

// DAT-248 ("Chouse location"): Action is in a Workspace folder (the tree is the only source); only publishers change the location, and only to the folder where they write.
test('DAT-248: Workspace Action site by GET/PUT /location, with refusals from those who cannot', async () => {
  const seed = { principal: installer(A), requestId: 'seed-location' };
  await w.app.withTenant(A, async s => { for (const subject of ['modeler', 'pia']) await ensureWorkspaceHome(s, WS1, { subjectId: subject, email: `${subject}@example.invalid` }, seed); });
  const modeler = await person('modeler'), pia = await person('pia'), lia = await person('lia');
  const url = `/v1/action-definitions/${deliveryDateActionId}/location`;
  // Still out of folders.
  const empty = await call('GET', url, { token: modeler });
  assert.equal(empty.status, 200, empty.raw); assert.ok(isValid('ActionLocation', empty.body)); assert.deepEqual(empty.body, { folder: null, path: null });
  const home = (await call('GET', '/v1/workspace', { token: modeler })).body.home.ref;
  const folder = await call('POST', '/v1/folders', { token: modeler, body: { parent: home, name: 'Acervo' }, headers: idem(key('folder')) });
  assert.equal(folder.status, 201, folder.raw);
  const other = await call('POST', '/v1/folders', { token: modeler, body: { parent: home, name: 'Empréstimos' }, headers: idem(key('folder')) });
  // Action Reader (without `create`), who only proposes and Tess does not change the location; another tenant does not see.
  problem(await call('PUT', url, { token: lia, body: { parent: folder.body.ref } }), 403, 'forbidden');
  problem(await call('PUT', url, { token: pia, body: { parent: folder.body.ref } }), 403, 'forbidden');
  problem(await call('PUT', url, { token: await viaTess('modeler'), body: { parent: folder.body.ref } }), 403, 'forbidden');
  problem(await call('GET', url, { token: await zed() }), 404, 'not_found');
  problem(await call('PUT', url, { token: modeler, body: {} }), 400, 'invalid_schema');
  // Other person's folder (without writing) and "paste" which is not folder: 404, no effect.
  const piaHome = (await call('GET', '/v1/workspace', { token: pia })).body.home.ref;
  problem(await call('PUT', url, { token: modeler, body: { parent: piaHome } }), 404, 'not_found');
  problem(await call('PUT', url, { token: modeler, body: { parent: { ...folder.body.ref, kind: 'dataset' } } }), 404, 'not_found');
  assert.deepEqual((await call('GET', url, { token: modeler })).body, { folder: null, path: null });
  // Save and then change folder: `action` item is in a single folder with the Action display name.
  const placed = await call('PUT', url, { token: modeler, body: { parent: folder.body.ref } });
  assert.equal(placed.status, 200, placed.raw); assert.ok(isValid('ActionLocation', placed.body));
  assert.equal(placed.body.folder.id, folder.body.ref.id); assert.match(placed.body.path, /\/Acervo$/);
  const items = (await call('GET', `/v1/folders/${folder.body.ref.id}/items`, { token: modeler })).body.items;
  assert.deepEqual(items.filter((x: any) => x.kind === 'action').map((x: any) => x.ref.id), [deliveryDateActionId]);
  const moved = await call('PUT', url, { token: modeler, body: { parent: other.body.ref } });
  assert.equal(moved.status, 200, moved.raw); assert.match(moved.body.path, /\/Empréstimos$/);
  assert.deepEqual((await call('GET', `/v1/folders/${folder.body.ref.id}/items`, { token: modeler })).body.items.filter((x: any) => x.kind === 'action'), []);
  assert.equal((await rowsOf("SELECT count(*)::int AS n FROM fundacao.assets WHERE kind='action' AND asset_id=$1", [deliveryDateActionId]))[0].n, 1);
  // Anyone who reads Action sees where it is; the path only appears to those who read the folder.
  const seen = await call('GET', url, { token: lia });
  assert.equal(seen.status, 200, seen.raw); assert.equal(seen.body.folder.id, other.body.ref.id); assert.equal(seen.body.path, null);
  // The search continues with the entry of Action itself (the Workspace item does not exchange it).
  assert.equal((await rowsOf("SELECT revalidate_check FROM fundacao.search_index WHERE resource_kind='action' AND resource_id=$1", [deliveryDateActionId]))[0]?.revalidate_check, 'action-definition');
});
