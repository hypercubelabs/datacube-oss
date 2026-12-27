// DAT-61: authorized lists of Actions/Approve, with disposable PostgreSQL and IdP test in process.
// Seal proofs of permission, four eyes, cursors and insulation; it is not product installation seed.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ActionProposal, Approval, ObjectRecord, Principal, TypedValue } from '@datacube/contracts-ts';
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
const invoke = (token: string, proposal: ActionProposal, approval: Approval, headers: Record<string, string> = idem(key('inv'))) => call('POST', '/v1/action-invocations', { token, body: invokeBody(proposal, approval), headers });

test('DAT-61 queue: current, acceptable, own and historical definitions respect human session and four eyes', async () => {
  const pia = await person('pia'), quinn = await person('quinn');
  const page = async (url: string, token = pia) => {
    const response = await call('GET', url, { token });
    assert.equal(response.status, 200, response.raw);
    assert.deepEqual(Object.keys(response.body).sort(), ['items', 'nextCursor']);
    return response.body;
  };
  await w.app.withTenant(A, s => w.actions.registerDefinition(s, identityOf('modeler', ['modelers']), deliveryDateAction(), ctx));
  const definitions = await page('/v1/action-definitions');
  assert.ok(isValid('ActionDefinitionPage', definitions));
  assert.equal(definitions.items.filter((item: any) => item.ref.id === deliveryDateActionId).length, 1);
  assert.equal(definitions.items.find((item: any) => item.ref.id === deliveryDateActionId).ref.version, 'v2');
  const d1 = await page('/v1/action-definitions?limit=1');
  const d2 = await page(`/v1/action-definitions?limit=1&cursor=${encodeURIComponent(d1.nextCursor)}`);
  assert.notEqual(d1.items[0].ref.id, d2.items[0].ref.id);
  assert.equal(d2.nextCursor, null);
  const ordinary = await propose(pia);
  const separated = await propose(pia, 'delivery:ENT-02', { actionId: 'alterar-data-dois-olhos' });
  const delegated = await propose(await viaTess('pia'), 'delivery:ENT-03', { actionId: 'alterar-data-dois-olhos' });
  for (const created of [ordinary, separated, delegated]) assert.equal(created.status, 201, created.raw);
  const own = await page('/v1/action-proposals?state=pending&mine=true');
  assert.ok(isValid('ActionProposalPage', own));
  const ids = (value: any) => value.items.map((item: any) => item.ref.id);
  for (const created of [ordinary, separated, delegated]) assert.ok(ids(own).includes(created.body.ref.id));
  assert.deepEqual(ids(await page('/v1/action-proposals?state=pending')), [ordinary.body.ref.id]);
  assert.deepEqual(await page('/v1/action-proposals?state=pending'), await page('/v1/action-proposals?state=preview&mine=false'));
  assert.deepEqual(new Set(ids(await page('/v1/action-proposals?state=pending', quinn))), new Set(ids(own)));
  for (const token of [await person('lia'), await serviceAlone(), await viaTess('pia')]) assert.deepEqual(await page('/v1/action-proposals?state=pending', token), { items: [], nextCursor: null });
  problem(await approve(pia, separated.body, separated.headers.etag), 403, 'forbidden');
  problem(await approve(await viaTess('pia'), ordinary.body, ordinary.headers.etag), 403, 'forbidden');
  problem(await approve(await serviceAlone(), ordinary.body, ordinary.headers.etag), 403, 'forbidden');
  const approved = await approve(quinn, separated.body, separated.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  const history = await page('/v1/action-proposals?state=approved&mine=true');
  assert.deepEqual(ids(history), [separated.body.ref.id]);
  const detail = await call('GET', `/v1/action-proposals/${separated.body.ref.id}`, { token: pia });
  assert.deepEqual(history.items[0], detail.body);
  assert.ok(detail.headers.etag && detail.body.readSet.length && detail.body.previewDigest);
  const approvals = await page('/v1/approvals');
  assert.ok(isValid('ApprovalPage', approvals));
  assert.ok(ids(approvals).includes(approved.body.ref.id));
  for (const path of ['/v1/action-definitions', '/v1/action-proposals', '/v1/approvals']) assert.deepEqual(await page(path, await zed()), { items: [], nextCursor: null });
});

test('DAT-61 queue: pagination ignores invisible actions, objects and columns, without ghost page cursor; linked cursors and revocation', async () => {
  const pia = await person('pia');
  await w.app.withTenant(A, async s => {
    const actor = { actor: installer(A), requestId: 'fila-restrita' };
    await grantMembership(s, actor, { workspaceId: WS1, subjectId: 'fila', subjectKind: 'human', groups: [] });
    await publishPolicy(s, actor, { policyId: 'fila-action', workspaceId: WS1, subject: { kind: 'human', id: 'fila' }, resource: { kind: 'action', id: deliveryDateActionId }, operations: ['read', 'approve'] });
    const { digest: rowFilterDigest } = await registerRowFilter(s, actor, { column: 'deliveryId', operator: 'in', values: [str('ENT-01')] });
    await publishPolicy(s, actor, { policyId: 'fila-objects', workspaceId: WS1, subject: { kind: 'human', id: 'fila' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: deliveryColumns, rowFilterDigest });
    // DAT-108: The acceptable queue also requires writing of the column and line.
    await publishPolicy(s, actor, { policyId: 'fila-write', workspaceId: WS1, subject: { kind: 'human', id: 'fila' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'], rowFilterDigest });
  });
  // Filter rules themselves are validated by policy owner; preview is only visible if the object and property are also.
  const token = await person('fila');
  const definitions = await call('GET', '/v1/action-definitions?limit=1', { token });
  assert.equal(definitions.status, 200, definitions.raw);
  assert.deepEqual(definitions.body.items.map((item: any) => item.ref.id), [deliveryDateActionId]);
  assert.equal(definitions.body.nextCursor, null, 'invisible definition does not create next page');
  const first = await propose(pia);
  const second = await propose(pia);
  const hiddenObject = await propose(pia, 'delivery:ENT-02');
  const hiddenAction = await propose(pia, 'delivery:ENT-01', { actionId: 'alterar-data-dois-olhos' });
  for (const response of [first, second, hiddenObject, hiddenAction]) assert.equal(response.status, 201, response.raw);
  const visible = await call('GET', '/v1/action-proposals?state=pending&limit=1', { token });
  assert.equal(visible.status, 200, visible.raw);
  assert.equal(visible.body.items.length, 1);
  assert.ok(visible.body.nextCursor);
  const cursor = visible.body.nextCursor as string;
  const payload = JSON.parse(Buffer.from(cursor.split('.')[0]!, 'base64url').toString('utf8'));
  assert.equal(payload.n, 0, 'cursor does not expose hidden line count');
  assert.equal(payload.i, visible.body.items[0].ref.id);
  for (const url of [`/v1/action-proposals?mine=true&state=pending&cursor=${cursor}`, `/v1/action-proposals?state=approved&cursor=${cursor}`, `/v1/approvals?cursor=${cursor}`, `/v1/action-proposals?state=pending&cursor=${cursor.slice(0, -2)}AA`]) problem(await call('GET', url, { token }), 400, 'invalid_schema');
  problem(await call('GET', `/v1/action-proposals?state=pending&cursor=${cursor}`, { token: pia }), 400, 'invalid_schema');
  problem(await call('GET', `/v1/action-proposals?state=pending&cursor=${cursor}`, { token: await zed() }), 400, 'invalid_schema');
  problem(await call('GET', `/v1/action-proposals?state=pending&cursor=${cursor}`, { token: await viaTess('fila') }), 400, 'invalid_schema');
  const beforeExpiry = w.clock.current;
  try {
    w.clock.current = new Date(beforeExpiry.getTime() + 301_000);
    const expired = await call('GET', `/v1/action-proposals?state=pending&cursor=${cursor}`, { token });
    problem(expired, 400, 'invalid_schema');
    assert.equal(expired.body.details[0].reason, 'expired');
  } finally { w.clock.current = beforeExpiry; }
  // After the first page there is no duplication and every final page has null cursor.
  const all = [...visible.body.items];
  let next = cursor;
  for (let round = 0; next && round < 10; round++) {
    const response = await call('GET', `/v1/action-proposals?state=pending&limit=1&cursor=${next}`, { token });
    assert.equal(response.status, 200, response.raw);
    assert.equal(response.body.items.length, 1, 'no empty page caused by hidden line');
    all.push(...response.body.items);
    next = response.body.nextCursor;
  }
  assert.equal(next, null);
  assert.equal(new Set(all.map(item => item.ref.id)).size, all.length);
  assert.ok(all.some(item => item.ref.id === first.body.ref.id) && all.some(item => item.ref.id === second.body.ref.id));
  assert.ok(!all.some(item => [hiddenObject.body.ref.id, hiddenAction.body.ref.id].includes(item.ref.id)));
  problem(await call('GET', `/v1/action-proposals/${hiddenObject.body.ref.id}`, { token }), 404, 'not_found');
  problem(await call('GET', `/v1/action-proposals/${hiddenAction.body.ref.id}`, { token }), 404, 'not_found');
  const approvals = [] as Reply[];
  for (const proposed of [first, second, hiddenObject, hiddenAction]) {
    const response = await approve(await person('quinn'), proposed.body, proposed.headers.etag);
    assert.equal(response.status, 201, response.raw);
    approvals.push(response);
  }
  const a1 = await call('GET', '/v1/approvals?limit=1', { token });
  assert.equal(a1.status, 200, a1.raw);
  assert.equal(a1.body.items.length, 1);
  const a2 = await call('GET', `/v1/approvals?limit=1&cursor=${a1.body.nextCursor}`, { token });
  assert.equal(a2.status, 200, a2.raw);
  assert.equal(a2.body.items.length, 1);
  assert.equal(a2.body.nextCursor, null, 'Invisible proposal approvals also do not generate ghost page');
  assert.deepEqual(new Set([a1.body.items[0].ref.id, a2.body.items[0].ref.id]), new Set(approvals.slice(0, 2).map(item => item.body.ref.id)));
  // Taking the column from the preview also takes the list item, even while keeping the identifier readable.
  await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'fila-coluna' }, { policyId: 'fila-objects', workspaceId: WS1, subject: { kind: 'human', id: 'fila' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: ['deliveryId'] }));
  const revoked = await call('GET', `/v1/action-proposals?state=pending&cursor=${cursor}`, { token });
  problem(revoked, 400, 'invalid_schema');
  assert.equal(revoked.body.details[0].reason, 'expired');
  assert.deepEqual((await call('GET', '/v1/action-proposals', { token })).body, { items: [], nextCursor: null });
  assert.deepEqual((await call('GET', '/v1/approvals', { token })).body, { items: [], nextCursor: null });
  problem(await call('GET', `/v1/approvals/${approvals[0]!.body.ref.id}`, { token }), 404, 'not_found');
  problem(await call('GET', `/v1/action-proposals/${first.body.ref.id}`, { token }), 404, 'not_found');
});

test('DAT-61 queue: strict filters, effective deadlines and obsolete pendings do not fall in line', async () => {
  const token = await person('pia');
  for (const path of ['/v1/action-definitions', '/v1/action-proposals', '/v1/approvals']) {
    for (const query of ['limit=0', 'limit=101', 'limit=abc', 'cursor=', 'cursor=nao-assinado', 'tenantId=outro', 'limit=1&limit=2']) problem(await call('GET', `${path}?${query}`, { token }), 400, 'invalid_schema');
  }
  for (const query of ['state=unknown', 'mine=1', 'mine=pia', 'state=pending&state=approved']) problem(await call('GET', `/v1/action-proposals?${query}`, { token }), 400, 'invalid_schema');
  const created = await propose(token, 'delivery:ENT-04');
  assert.equal(created.status, 201, created.raw);
  const stale = await propose(token, 'delivery:ENT-05');
  assert.equal(stale.status, 201, stale.raw);
  // A new operational review makes the previous proposal inapproachable, even though it is still under preview.
  const current = await propose(token, 'delivery:ENT-05', { date: '2026-11-02' });
  const approved = await approve(token, current.body, current.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  assert.equal((await invoke(token, current.body, approved.body)).status, 202);
  assert.ok(!(await call('GET', '/v1/action-proposals?state=pending', { token })).body.items.some((item: any) => item.ref.id === stale.body.ref.id));
  await w.app.withTenant(A, s => w.actions.registerDefinition(s, identityOf('modeler', ['modelers']), deliveryDateAction(), ctx));
  assert.ok(!(await call('GET', '/v1/action-proposals?state=pending', { token })).body.items.some((item: any) => item.ref.id === created.body.ref.id), 'Replaced definition exits the acceptable queue');
  assert.ok((await call('GET', '/v1/action-proposals?state=pending&mine=true', { token })).body.items.some((item: any) => item.ref.id === created.body.ref.id), 'the proposal itself remains visible to the author');
  const real = w.clock.current;
  try {
    // Standard validity of the proposal: 7 days (ADR-23).
    w.clock.current = new Date(real.getTime() + (7 * 24 * 60 + 1) * 60_000);
    const pending = await call('GET', '/v1/action-proposals?state=pending', { token });
    assert.deepEqual(pending.body, { items: [], nextCursor: null });
    const expired = await call('GET', '/v1/action-proposals?state=expired&mine=true', { token });
    assert.equal(expired.status, 200, expired.raw);
    assert.ok(expired.body.items.some((item: any) => item.ref.id === created.body.ref.id));
    assert.equal((await call('GET', `/v1/action-proposals/${created.body.ref.id}`, { token })).body.state, 'expired');
    assert.ok((await call('GET', '/v1/approvals', { token })).body.items.every((item: any) => item.state !== 'approved'));
  } finally { w.clock.current = real; }
});


test('DAT-245: GET /v1/action-invocations lists the implementation applied when approving, with whom it proposed, who approved and antes/depois', async () => {
  const pia = await person('pia'), quinn = await person('quinn'), lia = await person('lia');
  const proposed = await propose(pia, 'delivery:ENT-03', { actionId: 'alterar-data-dois-olhos', date: '2026-12-03' });
  assert.equal(proposed.status, 201, proposed.raw);
  assert.equal(proposed.body.proposerSubjectId, 'pia');
  // Apply Approving applies on time, how to accept the proposal in Foundry.
  const approved = await approve(quinn, proposed.body, proposed.headers.etag, { apply: true });
  assert.equal(approved.status, 201, approved.raw);
  const listed = await call('GET', `/v1/action-invocations?proposal=${proposed.body.ref.id}`, { token: lia });
  assert.equal(listed.status, 200, listed.raw);
  assert.ok(isValid('ActionExecutionPage', listed.body), listed.raw);
  assert.equal(listed.body.items.length, 1);
  const item = listed.body.items[0];
  assert.deepEqual([item.proposedBy, item.approvedBy.subjectId, item.appliedBy, item.definition.id], [{ kind: 'person', subjectId: 'pia' }, 'quinn', 'quinn', 'alterar-data-dois-olhos']);
  assert.deepEqual(item.changes.map((c: any) => [c.property, c.after, c.beforeRecorded]), [['operationalDate', day('2026-12-03'), true]]);
  const byObject = await call('GET', '/v1/action-invocations?object=delivery:ENT-03&limit=5', { token: pia });
  assert.ok(byObject.body.items.some((i: any) => i.proposal.id === proposed.body.ref.id), byObject.raw);
  const byAction = await call('GET', '/v1/action-invocations?action=alterar-data-dois-olhos', { token: pia });
  assert.ok(byAction.body.items.some((i: any) => i.proposal.id === proposed.body.ref.id), byAction.raw);
  problem(await call('GET', '/v1/action-invocations?action=nao-existe', { token: pia }), 404, 'not_found');
  for (const query of ['since=ontem', 'object=a%20b', 'limit=0', 'tenantId=outro']) problem(await call('GET', `/v1/action-invocations?${query}`, { token: pia }), 400, 'invalid_schema');
  assert.equal((await call('GET', '/v1/action-invocations')).status, 401);
  assert.deepEqual((await call('GET', '/v1/action-invocations', { token: await zed() })).body, { items: [], nextCursor: null });
});

test('DAT-270 (ANL-03): GET /v1/action-process mounts the execution process on the type; without reading the type is 404', async () => {
  const lia = await person('lia');
  const read = await call('GET', '/v1/action-process?type=delivery', { token: lia });
  assert.equal(read.status, 200, read.raw);
  assert.ok(isValid('ActionProcess', read.body), read.raw);
  assert.equal(read.headers['cache-control'], 'no-store');
  assert.equal(read.body.type, 'delivery');
  assert.ok(read.body.cases >= 1 && read.body.events >= read.body.cases, read.raw);
  assert.ok(read.body.steps.some((s: any) => s.action === 'alterar-data-dois-olhos' && s.cases >= 1), read.raw);
  const later = await call('GET', `/v1/action-process?type=delivery&since=${new Date(Date.now() + 3_600_000).toISOString()}`, { token: lia });
  assert.deepEqual([later.status, later.body.executions, later.body.steps], [200, 0, []]);
  // Workspace member without reading type: 404, how to open type; type of other tenant as well.
  await w.app.withTenant(A, s => grantMembership(s, { actor: installer(A), requestId: 'seed-process' }, { workspaceId: WS1, subjectId: 'nina', subjectKind: 'human', groups: [] }));
  problem(await call('GET', '/v1/action-process?type=delivery', { token: await person('nina') }), 404, 'not_found');
  problem(await call('GET', '/v1/action-process?type=delivery', { token: await zed() }), 404, 'not_found');
  problem(await call('GET', '/v1/action-process?type=nao-existe', { token: lia }), 404, 'not_found');
  for (const query of ['', 'type=9x', 'type=delivery&since=ontem', 'type=delivery&limit=5']) problem(await call('GET', `/v1/action-process?${query}`, { token: lia }), 400, 'invalid_schema');
  assert.equal((await call('GET', '/v1/action-process?type=delivery')).status, 401);
});
