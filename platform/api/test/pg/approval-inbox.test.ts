// DAT-136: Single box of approvals in Disposable PostgreSQL. Proof: only shows what the person can decide (each owner filters), decide by the box calls the owner,
// automation as origin, page, memory and isolation between tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ActionProposal, Approval, ApprovalInboxPage, ObjectRecord, Principal, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { registerRowFilter, unwrap } from '@datacube/catalog';
import { deliveryDateAction, deliveryDateActionId } from '@datacube/actions/fixture';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { emitSnapshotCommitted } from '@datacube/ontology/testing';
import { A, B, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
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

const inbox = async (token: string, query = '') => {
  const reply = await call('GET', `/v1/approval-inbox${query}`, { token });
  assert.equal(reply.status, 200, reply.raw);
  assert.ok(isValid('ApprovalInboxPage', reply.body), reply.raw);
  return reply.body as ApprovalInboxPage;
};
const memoryRequest = (text: string, scope = 'workspace') => ({ scope, binding: null, text, reason: 'Requested during the delivery review', kind: 'decision', sources: [{ tenantId: A, workspaceId: WS1, kind: 'workspace', id: WS1, version: 'r1' }], explicitRequest: true });
const remember = (token: string, text: string, scope = 'workspace') => call('POST', '/v1/memories', { token, body: memoryRequest(text, scope), headers: idem(key('mem')) });

test('DAT-136 box: aggregates proposals and memories only for those who can decide, with origin, who asked, foresaw and objects', async () => {
  const pia = await person('pia'), quinn = await person('quinn'), ana = await w.token({ sub: 'ana' }), carol = await w.token({ sub: 'carol' });
  const proposal = await propose(pia, 'delivery:ENT-01', { date: '2026-10-06' });
  assert.equal(proposal.status, 201, proposal.raw);
  const memory = await remember(ana, 'Always confirm the carrier before changing the date');
  assert.equal(memory.status, 201, memory.raw);
  const seen = await inbox(quinn);
  const item = seen.items.find(x => x.ref.id === proposal.body.ref.id)!;
  assert.ok(item, 'quinn can approve the pia proposal');
  assert.equal(item.origin, 'action');
  assert.equal(item.requestedBy.subjectId, 'pia');
  assert.equal(item.requestedBy.kind, 'person');
  assert.equal(item.title, deliveryDateActionId);
  assert.ok(item.changes[0]!.property && item.changes[0]!.proposed && item.objects.some(o => o.objectId === 'delivery:ENT-01'));
  assert.equal(item.state, 'pending');
  assert.equal(item.canDecide, true);
  assert.equal(item.previewDigest, proposal.body.previewDigest);
  // Workspace memory: only admin decides. quinn (planner) not a ve; carol (admin) ve.
  assert.ok(!seen.items.some(x => x.origin === 'memory'));
  const admin = await inbox(carol);
  const mem = admin.items.find(x => x.origin === 'memory')!;
  assert.ok(mem, 'o admin ve a memoria pendente');
  assert.equal(mem.requestedBy.subjectId, 'ana');
  assert.equal(mem.changes[0]!.text, 'Always confirm the carrier before changing the date');
  assert.ok(admin.counts.memory >= 1);
  assert.equal(admin.counts.total, admin.counts.action + admin.counts.memory);
  // Filters by source; counters do not depend on the filter.
  const onlyMemory = await inbox(carol, '?origin=memory');
  assert.ok(onlyMemory.items.every(x => x.origin === 'memory'));
  assert.deepEqual(onlyMemory.counts, admin.counts);
  assert.ok((await inbox(quinn, '?origin=action')).items.every(x => x.origin === 'action'));
  // Those who cannot approve (reader, service alone, Tess in someone's name) see nothing and the counter and zero.
  for (const token of [await person('lia'), await serviceAlone(), await viaTess('pia')]) {
    const empty = await inbox(token);
    assert.deepEqual([empty.items.length, empty.counts.total], [0, 0]);
  }
  const other = await inbox(await zed());
  assert.deepEqual([other.items.length, other.counts.total], [0, 0], 'another tenant doesn\'t see anything');
  problem(await call('GET', '/v1/approval-inbox?origin=invoice', { token: quinn }), 400, 'invalid_schema');
  problem(await call('GET', '/v1/approval-inbox?tenant=x', { token: quinn }), 400, 'invalid_schema');
  assert.equal((await call('GET', '/v1/approval-inbox', { token: null })).status, 401);
});

test('DAT-136 box: approve and refuse by the box calls the owner (Actions and memory), changes the state and save the reason', async () => {
  const pia = await person('pia'), quinn = await person('quinn'), ana = await w.token({ sub: 'ana' }), carol = await w.token({ sub: 'carol' });
  const toApprove = await propose(pia, 'delivery:ENT-02', { date: '2026-10-07' });
  const toReject = await propose(pia, 'delivery:ENT-03', { date: '2026-10-08' });
  const mem = (await remember(ana, 'Tell the customer when the date changes')).body;
  const memReject = (await remember(ana, 'Never record the promised date')).body;
  const before = await inbox(quinn);
  const approvedItem = before.items.find(x => x.ref.id === toApprove.body.ref.id)!;
  // The decision uses the item data (review, preview, input); the reason is optional and it is saved.
  const decide = (item: ApprovalInboxPage['items'][number], decision: string, reason: string) => call('POST', `/v1/action-proposals/${item.ref.id}/approval`,
    { token: quinn, body: { previewDigest: item.previewDigest, inputDigest: item.inputDigest, decision, reason }, headers: { 'if-match': `"${item.revision}"`, ...idem(key('inbox')) } });
  const approved = await decide(approvedItem, 'approve', 'Checked with the carrier');
  assert.equal(approved.status, 201, approved.raw);
  const rejectItem = before.items.find(x => x.ref.id === toReject.body.ref.id)!;
  assert.equal((await decide(rejectItem, 'reject', 'Date is not possible')).status, 201);
  const afterActions = await inbox(quinn);
  assert.ok(!afterActions.items.some(x => [approvedItem.ref.id, rejectItem.ref.id].includes(x.ref.id)), 'the decision is made by the pendants');
  assert.equal(afterActions.counts.action, before.counts.action - 2);
  const approvedList = await inbox(quinn, '?state=approved');
  const done = approvedList.items.find(x => x.ref.id === approvedItem.ref.id)!;
  assert.ok(done && done.state === 'approved' && !done.canDecide);
  assert.deepEqual([done.decision?.subjectId, done.decision?.reason], ['quinn', 'Checked with the carrier']);
  const rejectedList = await inbox(quinn, '?state=rejected&origin=action');
  const refused = rejectedList.items.find(x => x.ref.id === rejectItem.ref.id)!;
  assert.deepEqual([refused.state, refused.decision?.reason], ['rejected', 'Date is not possible']);
  assert.ok(!rejectedList.items.some(x => x.ref.id === approvedItem.ref.id));
  // Memory: the owner (Tess) decides; the motive is accepted in the body.
  const adminBefore = await inbox(carol, '?origin=memory');
  const item = adminBefore.items.find(x => x.ref.id === mem.ref.id)!;
  const memApproved = await call('POST', `/v1/memories/${item.ref.id}/approve`, { token: carol, body: { reason: 'Useful rule' }, headers: { 'if-match': `"${item.revision}"`, ...idem(key('mem')) } });
  assert.equal(memApproved.status, 201, memApproved.raw);
  assert.equal(memApproved.body.state, 'active');
  const rItem = adminBefore.items.find(x => x.ref.id === memReject.ref.id)!;
  const memRejected = await call('POST', `/v1/memories/${rItem.ref.id}/reject`, { token: carol, body: { reason: 'Not a company rule' }, headers: { 'if-match': `"${rItem.revision}"`, ...idem(key('mem')) } });
  assert.equal(memRejected.status, 201, memRejected.raw);
  const adminAfter = await inbox(carol, '?origin=memory');
  assert.ok(!adminAfter.items.some(x => [item.ref.id, rItem.ref.id].includes(x.ref.id)));
  const okMem = (await inbox(carol, '?origin=memory&state=approved')).items.find(x => x.ref.id === item.ref.id)!;
  assert.deepEqual([okMem.state, okMem.decision?.reason, okMem.decision?.subjectId], ['approved', 'Useful rule', 'carol']);
  const noMem = (await inbox(carol, '?origin=memory&state=rejected')).items.find(x => x.ref.id === rItem.ref.id)!;
  assert.deepEqual([noMem.state, noMem.decision?.reason], ['rejected', 'Not a company rule']);
  // The owner keeps sending: who can not decide the memory gets 403 from it, not from the box.
  const another = (await remember(ana, 'Review late deliveries every Monday')).body;
  problem(await call('POST', `/v1/memories/${another.ref.id}/approve`, { token: ana, body: {}, headers: { 'if-match': '"1"', ...idem(key('mem')) } }), 403, 'forbidden');
});

test('DAT-187 box: Apply saves the change and shows "applied"; without applying the proposal gets "not_applied"', async () => {
  const pia = await person('pia'), quinn = await person('quinn');
  const delivery = 'delivery:ENT-03';
  const read = async () => ((await call('GET', `/v1/objects/${delivery}`, { token: quinn })).body as ObjectRecord);
  const before = await read();
  const proposal = await propose(pia, delivery, { date: '2026-12-24' });
  assert.equal(proposal.status, 201, proposal.raw);
  const item = (await inbox(quinn)).items.find(x => x.ref.id === proposal.body.ref.id)!;
  assert.equal(item.application ?? null, null, 'There\'s no outcome pending.');
  const decided = await call('POST', `/v1/action-proposals/${item.ref.id}/approval`,
    { token: quinn, body: { previewDigest: item.previewDigest, inputDigest: item.inputDigest, decision: 'approve', apply: true }, headers: { 'if-match': `"${item.revision}"`, ...idem(key('apply')) } });
  assert.equal(decided.status, 201, decided.raw);
  const after = await read();
  assert.equal(after.properties.operationalDate?.value, '2026-12-24');
  assert.notEqual(after.object.revision, before.object.revision);
  const done = (await inbox(quinn, '?state=approved')).items.find(x => x.ref.id === item.ref.id)!;
  assert.equal(done.application?.state, 'applied');
  assert.ok(done.application?.invocationId);
  // Without apply, the two-step flow continues: approved, not yet applied, and manual invocation works.
  const second = await propose(pia, 'delivery:ENT-02', { date: '2026-12-30' });
  const item2 = (await inbox(quinn)).items.find(x => x.ref.id === second.body.ref.id)!;
  const approval = await call('POST', `/v1/action-proposals/${item2.ref.id}/approval`,
    { token: quinn, body: { previewDigest: item2.previewDigest, inputDigest: item2.inputDigest, decision: 'approve' }, headers: { 'if-match': `"${item2.revision}"`, ...idem(key('noapply')) } });
  assert.equal(approval.status, 201, approval.raw);
  const waiting = (await inbox(quinn, '?state=approved')).items.find(x => x.ref.id === item2.ref.id)!;
  assert.equal(waiting.application?.state, 'not_applied');
  const proposalNow = (await call('GET', `/v1/action-proposals/${item2.ref.id}`, { token: quinn })).body as ActionProposal;
  const invoked = await call('POST', '/v1/action-invocations', { token: quinn, body: invokeBody(proposalNow, approval.body as Approval), headers: idem(key('inv')) });
  assert.equal(invoked.status, 202, invoked.raw);
  assert.equal((await inbox(quinn, '?state=approved')).items.find(x => x.ref.id === item2.ref.id)!.application?.state, 'applied');
});

test('DAT-136 box: the automation appears as the origin of the proposal and the page does not lose or repeat items', async () => {
  const pia = await person('pia'), quinn = await person('quinn');
  const made: string[] = [];
  for (const [entry, date] of [['delivery:ENT-01', '2026-10-09'], ['delivery:ENT-02', '2026-10-10'], ['delivery:ENT-03', '2026-10-11']] as const) {
    const created = await propose(pia, entry, { date });
    assert.equal(created.status, 201, created.raw);
    made.push(created.body.ref.id);
  }
  // An automation execution that proposes the first (the complete flow of Automate is proven in DAT-132; here only the source reading).
  await w.app.withTenant(A, async s => {
    await s.query(`INSERT INTO acoes.automate_automations (tenant_id,workspace_id,automation_id,owner_subject_id,owner_kind,owner_purpose,spec,state,next_at) VALUES ($1,$2,'auto-humidity','pia','human','interactive',$3::jsonb,'enabled',now())`,
      [A, WS1, JSON.stringify({ name: 'High humidity: propose inspection', condition: { kind: 'time', schedule: { intervalSeconds: 3600, startAt: '2026-10-30T12:00:00Z' } }, effects: [], maxExecutionsPerDay: 10 })]);
    await s.query(`INSERT INTO acoes.automate_runs (tenant_id,workspace_id,automation_id,run_id,event_key,scheduled_at,started_at,trigger,status,effects) VALUES ($1,$2,'auto-humidity','run-humidity-1','evt-1',now(),now(),'{"kind":"time","object":null}'::jsonb,'succeeded',$3::jsonb)`,
      [A, WS1, JSON.stringify([{ index: 0, kind: 'action', state: 'proposed', summary: 'Proposed', proposalId: made[0], executionId: null, deliveryId: null }])]);
  });
  const all = await inbox(quinn);
  const viaAutomation = all.items.find(x => x.ref.id === made[0])!;
  assert.equal(viaAutomation.requestedBy.kind, 'automation');
  assert.equal(viaAutomation.requestedBy.automation?.id, 'auto-humidity');
  assert.equal(all.items.find(x => x.ref.id === made[1])!.requestedBy.kind, 'person');
  // Page: once at a time, without repeating or losing, and the cursor only goes for the same filter.
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < 50; n++) {
    const page: ApprovalInboxPage = await inbox(quinn, `?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.ok(page.items.length <= 1);
    seen.push(...page.items.map(x => x.ref.id));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  assert.equal(new Set(seen).size, seen.length, 'no repetition');
  assert.deepEqual([...seen].sort(), all.items.map(x => x.ref.id).sort(), 'no loss');
  const first = await inbox(quinn, '?limit=1');
  problem(await call('GET', `/v1/approval-inbox?limit=1&origin=memory&cursor=${encodeURIComponent(first.nextCursor!)}`, { token: quinn }), 400, 'invalid_schema');
  problem(await call('GET', '/v1/approval-inbox?cursor=lixo', { token: quinn }), 400, 'invalid_schema');
});

test('box: Action by rules shows the display name and changes of the previous; criterion refusal brings the failed objects (pea proposes, quinn decides)', async () => {
  const modeler = identityOf('modeler', ['modelers']);
  const spec = {
    actionId: 'remarcar-entregas', displayName: 'Remarcar entregas', separationOfDuties: true,
    parameters: [{ name: 'deliveries', displayName: 'Entregas', kind: 'objectList', typeId: 'delivery', required: true }, { name: 'date', displayName: 'Nova data', kind: 'value', column: { name: 'date', type: 'date', nullable: false }, required: true }],
    rules: [{ kind: 'modifyObject', target: 'deliveries', properties: { operationalDate: { parameter: 'date' } } }],
    submissionCriteria: [{ condition: { left: { parameter: 'deliveries', property: 'carrier' }, operator: 'each is', right: { static: str('Transportadora X') } }, failureMessage: 'Só entregas da Transportadora X.' }],
  };
  const created = unwrap(await w.app.withTenant(A, s => w.actions.registerDefinition(s, modeler, spec, ctx)));
  assert.equal(created.value.displayName, 'Remarcar entregas');
  const pia = await person('pia'), quinn = await person('quinn');
  const refs = [(await objectRef(pia, 'delivery:ENT-01')).ref, (await objectRef(pia, 'delivery:ENT-02')).ref];
  const body = (objects: typeof refs) => ({ definition: definition('remarcar-entregas'), input: {}, inputs: [{ deliveries: { objects }, date: day('2026-11-20') }], readSet: objects });
  const refused = problem(await call('POST', '/v1/action-proposals', { token: pia, body: body(refs), headers: idem(key('rules-refused')) }), 422, 'invalid_schema');
  assert.equal(refused.message, 'Só entregas da Transportadora X.');
  assert.deepEqual(refused.objects, ['delivery:ENT-02']);
  const proposed = await call('POST', '/v1/action-proposals', { token: pia, body: body([refs[0]!]), headers: idem(key('rules-ok')) });
  assert.equal(proposed.status, 201, proposed.raw);
  const item = (await inbox(quinn)).items.find(x => x.ref.id === proposed.body.ref.id)!;
  assert.ok(item, 'quinn sees the proposal of sink');
  assert.equal(item.title, 'Remarcar entregas');
  assert.deepEqual(item.changes.map(c => [c.objectId, c.property, c.proposed]), [['delivery:ENT-01', 'operationalDate', day('2026-11-20')]]);
  assert.match(item.summary, /operationalDate/);
  // Four eyes: whoever proposed does not decide; quinn approves.
  assert.equal((await approve(pia, proposed.body, proposed.headers.etag)).status, 403);
  assert.equal((await approve(quinn, proposed.body, proposed.headers.etag)).status, 201);
});
