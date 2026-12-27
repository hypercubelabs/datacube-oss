// Actions on API interfaces, with disposable PostgreSQL and test IdP: real common users (only the `users` group), roles given in the Security
// tab of each type (PUT /v1/permissions/object-type/{id}). "stockItem" interface implemented by Delivery and Order; an Action changes the
// interface property in both types. one proposes, beto approves and applies; vera is Editor only in Delivery and Viewer in Order.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ActionProposal, ObjectTypeRequest, Principal, ResourceRef, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { unwrap } from '@datacube/catalog';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { emitSnapshotCommitted } from '@datacube/ontology/testing';
import { A, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
let face: ResourceRef;
const ctx = { requestId: 'req-interface-action-rules' };
const everyColumn = [...new Set(Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name))), 'priority', 'operationalDate', 'delayDays', 'isLate'];
const identityOf = (subject: string, groups: string[] = [], kind: Principal['subjectKind'] = 'human'): ResolvedIdentity => ({
  principal: { tenantId: A, workspaceId: WS1, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null,
  token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
});
const modeler = identityOf('modeler', ['modelers']);
const str = (value: string): TypedValue => ({ type: 'string', value });
const day = (value: string): TypedValue => ({ type: 'date', value });

before(async () => {
  w = await buildWorld();
  const seed = { actor: installer(A), requestId: 'seed-interface-action-rules' };
  await w.app.withTenant(A, async s => {
    for (const [subject, groups] of [['modeler', ['modelers']], ['uma', []], ['beto', []], ['vera', []]] as const) await grantMembership(s, seed, { workspaceId: WS1, subjectId: subject, subjectKind: 'human', groups: [...groups] });
    const rule = (policyId: string, subject: { kind: 'service' | 'group'; id: string }, resource: { kind: string }, operations: string[], allowedColumns: string[] = []) =>
      publishPolicy(s, seed, { policyId, workspaceId: WS1, subject, resource, operations, allowedColumns });
    await rule('admins-datasets', { kind: 'group', id: 'admins' }, { kind: 'dataset' }, ['create', 'read', 'write', 'delete'], everyColumn);
    await rule('worker-datasets', { kind: 'service', id: 'svc-worker' }, { kind: 'dataset' }, ['read', 'write'], everyColumn);
    await rule('modelers-datasets', { kind: 'group', id: 'modelers' }, { kind: 'dataset' }, ['read'], everyColumn);
    await rule('modelers-types', { kind: 'group', id: 'modelers' }, { kind: 'object-type' }, ['create', 'read', 'write'], everyColumn);
    await rule('modelers-actions', { kind: 'group', id: 'modelers' }, { kind: 'action' }, ['create', 'read']);
    await rule('modelers-interfaces', { kind: 'group', id: 'modelers' }, { kind: 'object-interface' }, ['create']);
  });
  const admin = identityOf('carol', ['admins']), worker = identityOf('svc-worker', [], 'service');
  const ids = {} as Record<FixtureDataset, string>, rows = fixtureRows();
  for (const name of Object.keys(fixtureDatasets) as FixtureDataset[]) {
    ids[name] = (unwrap(await w.app.withTenant(A, s => w.catalog.createAsset(s, admin, { parent: null, kind: 'dataset', name: fixtureDatasets[name], classification: 'internal' }, `k-${name}`, ctx))) as { ref: { id: string } }).ref.id;
    const receipt = unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, worker, {
      commit: { dataset: { tenantId: A, workspaceId: WS1, kind: 'dataset', id: ids[name], version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestRow('1'), runId: `run-${name}`, attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: `commit-${name}`, validatedOutputDigest: digestRow('2') },
      schema: fixtureSchemas[name], format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS1, kind: 'iceberg-binding', id: `binding-${name}`, version: 'v1' },
    }, ctx)));
    w.reader.seed({ tenantId: A, workspaceId: WS1 }, ids[name], 's1', rows[name]);
    await w.app.withTenant(A, s => emitSnapshotCommitted(s, { workspaceId: WS1, receipt, requestId: `commit-${name}` }));
  }
  const types = fixtureTypes({ tenantId: A, workspaceId: WS1 }, ids);
  for (const key of ['customer', 'supplier', 'order', 'delivery'] as const) unwrap(await w.app.withTenant(A, s => w.ontology.createType(s, modeler, types[key], `type-${key}`, ctx)));
  assert.deepEqual((await w.app.withTenant(A, s => w.ontology.projectPending(s, { requestId: 'req-projection' }))).failed, []);
  face = unwrap(await w.app.withTenant(A, s => w.ontology.saveInterface(s, modeler, {
    id: 'stockItem', displayName: 'Item do estoque', links: [], actions: [],
    properties: [{ column: { name: 'code', type: 'string', nullable: false }, required: true }, { column: { name: 'label', type: 'string', nullable: true }, required: true }, { column: { name: 'when', type: 'date', nullable: true }, required: false }],
  }, null, null, 'interface', ctx))).ref;
  const implement = (definition: ObjectTypeRequest, properties: Record<string, string>): ObjectTypeRequest => ({ ...definition, interfaceImplementations: [{ interface: face, properties, links: {}, actions: {} }] });
  unwrap(await w.app.withTenant(A, s => w.ontology.createTypeVersion(s, modeler, 'delivery', implement(types.delivery, { code: 'deliveryId', label: 'carrier', when: 'operationalDate' }), 1, 'delivery-implements', ctx)));
  unwrap(await w.app.withTenant(A, s => w.ontology.createTypeVersion(s, modeler, 'order', implement(types.order, { code: 'orderId', label: 'status' }), 1, 'order-implements', ctx)));
});
after(async () => { assert.deepEqual(w.unexpected, []); await w.close(); });

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }
async function call(method: 'GET' | 'POST' | 'PUT', url: string, who: string, options: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const response = await w.fastify.inject({ method, url, headers: { authorization: `Bearer ${await w.token({ sub: who })}`, ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers }, ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}) });
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, raw: response.body, headers: response.headers as Record<string, any> };
}
let counter = 0;
const key = (name: string) => `${name}-${++counter}`;
async function setRole(typeId: string, principal: string, level: 'view' | 'edit') {
  const current = await call('GET', `/v1/permissions/object-type/${typeId}`, 'modeler');
  const reply = await call('PUT', `/v1/permissions/object-type/${typeId}`, 'modeler', { body: { changes: [{ principal: { kind: 'human', id: principal }, level }] }, headers: { 'if-match': current.headers.etag, 'idempotency-key': key('roles') } });
  assert.equal(reply.status, 200, reply.raw);
}
const object = async (who: string, id: string) => { const r = await call('GET', `/v1/objects/${id}`, who); assert.equal(r.status, 200, r.raw); return r.body; };
async function propose(who: string, actionId: string, parameter: string, ids: string[], values: Record<string, TypedValue>): Promise<Reply> {
  const refs = await Promise.all(ids.map(async id => (await object(who, id)).object));
  return call('POST', '/v1/action-proposals', who, { body: { definition: { tenantId: A, workspaceId: WS1, kind: 'action', id: actionId, version: 'current' }, input: {}, inputs: [{ [parameter]: { objects: refs }, ...values }], readSet: refs }, headers: { 'idempotency-key': key('prop') } });
}
const approve = (who: string, proposal: ActionProposal, etag: string) =>
  call('POST', `/v1/action-proposals/${proposal.ref.id}/approval`, who, { body: { previewDigest: proposal.previewDigest, inputDigest: proposal.inputDigest, decision: 'approve', apply: true }, headers: { 'if-match': etag, 'idempotency-key': key('apv') } });
const proposals = async (actionId: string) => (await w.app.withTenant(A, s => s.query<{ n: number }>('SELECT count(*)::int AS n FROM acoes.proposals WHERE tenant_id=$1 AND action_id=$2', [A, actionId]))).rows[0]!.n;

test('HTTP: an Action on the interface changes objects of two types; one proposes, another approves and applies; role on one type is rejected without effect', async () => {
  const items = { name: 'items', displayName: 'Itens', kind: 'objectList', interfaceId: 'stockItem', interfaceVersion: face.version, required: true };
  const created = await call('POST', '/v1/action-definitions', 'modeler', { body: {
    actionId: 'emprestar-item', displayName: 'Emprestar item', separationOfDuties: true,
    parameters: [items, { name: 'label', kind: 'value', column: { name: 'label', type: 'string', nullable: false }, required: true }],
    rules: [{ kind: 'modifyObject', target: 'items', properties: { label: { parameter: 'label' } } }],
  }, headers: { 'idempotency-key': key('def') } });
  assert.equal(created.status, 201, created.raw);
  assert.ok(isValid('ActionDefinition', created.body), created.raw);
  assert.deepEqual(created.body.affectedTypes.map((t: ResourceRef) => t.id).sort(), ['delivery', 'order']);

  // Security tab roles: one and beto Editor in both types; vera Editor in Delivery and Viewer in Order.
  for (const typeId of ['delivery', 'order']) for (const who of ['uma', 'beto']) await setRole(typeId, who, 'edit');
  await setRole('delivery', 'vera', 'edit');
  await setRole('order', 'vera', 'view');
  assert.ok((await call('GET', '/v1/action-definitions', 'uma')).body.items.some((d: any) => d.ref.id === 'emprestar-item'));

  const proposed = await propose('uma', 'emprestar-item', 'items', ['delivery:ENT-01', 'order:PED-1001'], { label: str('Emprestado') });
  assert.equal(proposed.status, 201, proposed.raw);
  assert.deepEqual(proposed.body.edits.map((e: any) => [e.typeId, e.objectId, Object.keys(e.properties)]), [['delivery', 'delivery:ENT-01', ['carrier']], ['order', 'order:PED-1001', ['status']]]);
  assert.equal((await approve('uma', proposed.body, proposed.headers.etag)).status, 403);
  const queue = await call('GET', '/v1/action-proposals?state=pending', 'beto');
  assert.ok(queue.body.items.some((p: any) => p.ref.id === proposed.body.ref.id), queue.raw);
  const approved = await approve('beto', proposed.body, proposed.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  assert.deepEqual((await object('vera', 'delivery:ENT-01')).properties.carrier, str('Emprestado'));
  assert.deepEqual((await object('vera', 'order:PED-1001')).properties.status, str('Emprestado'));
  const log = await call('GET', '/v1/action-invocations?action=emprestar-item', 'beto');
  assert.equal(log.status, 200, log.raw);
  assert.deepEqual(log.body.items[0].changes.map((c: any) => [c.typeId, c.property, c.after]), [['delivery', 'carrier', str('Emprestado')], ['order', 'status', str('Emprestado')]]);
  assert.equal(log.body.items[0].proposedBy.subjectId, 'uma');
  assert.equal(log.body.items[0].approvedBy.subjectId, 'beto');

  // vera: Editor only at Delivery. With an object from Order the proposal is refused and nothing is recorded; only with Delivery, passes.
  const before = await proposals('emprestar-item'), status = (await object('modeler', 'order:PED-1002')).properties.status;
  const refused = await propose('vera', 'emprestar-item', 'items', ['delivery:ENT-02', 'order:PED-1002'], { label: str('Emprestado') });
  assert.equal(refused.status, 404, refused.raw);
  assert.equal(await proposals('emprestar-item'), before);
  assert.deepEqual((await object('modeler', 'order:PED-1002')).properties.status, status);
  const own = await propose('vera', 'emprestar-item', 'items', ['delivery:ENT-02'], { label: str('Separado') });
  assert.equal(own.status, 201, own.raw);
});

test('HTTP: property of the interface that the type does not connect is refused with message and object', async () => {
  const created = await call('POST', '/v1/action-definitions', 'modeler', { body: {
    actionId: 'marcar-data', parameters: [{ name: 'items', kind: 'objectList', interfaceId: 'stockItem', interfaceVersion: face.version, required: true }, { name: 'date', kind: 'value', column: { name: 'date', type: 'date', nullable: false }, required: true }],
    rules: [{ kind: 'modifyObject', target: 'items', properties: { when: { parameter: 'date' } } }],
  }, headers: { 'idempotency-key': key('def') } });
  assert.equal(created.status, 201, created.raw);
  assert.deepEqual(created.body.writableProperties.map((p: any) => [p.typeId, p.property]), [['delivery', 'operationalDate']]);
  const refused = await propose('uma', 'marcar-data', 'items', ['order:PED-1003'], { date: day('2026-12-01') });
  assert.equal(refused.status, 422, refused.raw);
  assert.ok(isValid('Problem', refused.body), refused.raw);
  assert.match(refused.body.message, /does not map the interface property "when"/);
  assert.deepEqual(refused.body.objects, ['order:PED-1003']);
  assert.equal(await proposals('marcar-data'), 0);
});
