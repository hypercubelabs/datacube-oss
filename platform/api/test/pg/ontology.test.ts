// Ontology by API, with actual PostgreSQL and IdP of test in process: create type and version (Idempotency-Key and If-Match), read type, object and relation under
// the type policy, consult with cursor connected to the filter and validate grafo/mapa. Server identity all over the route; nothing leaks between tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { isValid } from '@datacube/contracts-ts';
import type { ObjectPage, ObjectRecord, ObjectTypeRequest, ObjectTypeVersion, Principal, Relation, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { registerRowFilter, unwrap } from '@datacube/catalog';
import { relationIdOf } from '@datacube/ontology';
import { emitSnapshotCommitted } from '@datacube/ontology/testing';
import { buildApp } from '../../src/index.ts';
import { A, B, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
let datasetOrders = '';
let datasetCustomers = '';

const ctx = { requestId: 'req-api-ontology' };
const identityOf = (subject: string, groups: string[] = [], kind: Principal['subjectKind'] = 'human'): ResolvedIdentity => ({
  principal: { tenantId: A, workspaceId: WS1, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null,
  token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
});
const str = (value: string): TypedValue => ({ type: 'string', value });
const dec = (value: string): TypedValue => ({ type: 'decimal', value });
const col = (name: string, type: 'string' | 'decimal', nullable = false, extra: Record<string, unknown> = {}) => ({ name, type, nullable, ...extra });
const ordersSchema = { schemaVersion: 'v1', columns: [col('orderId', 'string'), col('customerId', 'string'), col('status', 'string'), col('amount', 'decimal', false, { precision: 12, scale: 2 })] };
const customersSchema = { schemaVersion: 'v1', columns: [col('customerId', 'string'), col('name', 'string')] };
const orderRows = [['PED-1', 'C-1', 'open', '10.00'], ['PED-2', 'C-1', 'delayed', '20.00'], ['PED-3', 'C-2', 'delayed', '30.00'], ['PED-4', 'C-2', 'open', '40.00']].map(([id, customer, status, amount]) => [str(id!), str(customer!), str(status!), dec(amount!)]);
const customerRows = [[str('C-1'), str('Cliente Um')], [str('C-2'), str('Cliente Dois')]];

const ref = (kind: string, id: string, version = 'current', tenant = A) => ({ tenantId: tenant, workspaceId: WS1, kind, id, version });
const customerType = (): ObjectTypeRequest => ({
  typeId: 'customer', identifierProperty: 'customerId', interfaces: [], relations: [], projection: { dataset: ref('dataset', datasetCustomers), strategy: 'materialized' },
  properties: customersSchema.columns.map(column => ({ column: column as ObjectTypeRequest['properties'][number]['column'], owner: 'source' as const, derivation: null })),
});
const orderType = (): ObjectTypeRequest => ({
  typeId: 'order', identifierProperty: 'orderId', interfaces: [], projection: { dataset: ref('dataset', datasetOrders), strategy: 'materialized' },
  relations: [{ name: 'customerId', targetType: ref('object-type', 'customer'), cardinality: 'one', onDelete: 'restrict' }],
  properties: [...ordersSchema.columns.map(column => ({ column: column as ObjectTypeRequest['properties'][number]['column'], owner: 'source' as const, derivation: null })), { column: { name: 'priority', type: 'integer', nullable: true }, owner: 'operational' as const, derivation: null }],
});

before(async () => {
  w = await buildWorld();
  const seed = { actor: installer(A), requestId: 'seed-ontology' };
  await w.app.withTenant(A, async s => {
    for (const subject of ['modeler']) await grantMembership(s, seed, { workspaceId: WS1, subjectId: subject, subjectKind: 'human', groups: ['modelers'] });
    const rule = (policyId: string, subject: { kind: 'human' | 'service' | 'group'; id: string }, resource: { kind: string; id?: string }, operations: string[], allowedColumns: string[] = []) =>
      publishPolicy(s, seed, { policyId, workspaceId: WS1, subject, resource, operations, allowedColumns });
    await rule('admins-datasets', { kind: 'group', id: 'admins' }, { kind: 'dataset' }, ['create', 'read', 'write', 'delete'], ['orderId', 'customerId', 'status', 'amount', 'name']);
    await rule('worker-datasets', { kind: 'service', id: 'svc-worker' }, { kind: 'dataset' }, ['read', 'write'], ['orderId', 'customerId', 'status', 'amount', 'name']);
    await rule('modelers-datasets', { kind: 'group', id: 'modelers' }, { kind: 'dataset' }, ['read'], ['orderId', 'customerId', 'status', 'amount', 'name']);
    await rule('modelers-types', { kind: 'group', id: 'modelers' }, { kind: 'object-type' }, ['create', 'read', 'write'], ['orderId', 'customerId', 'status', 'amount', 'priority', 'note', 'name']);
    // Ana reads Order without customerId and has no rule on Customer.
    await rule('ana-order', { kind: 'human', id: 'ana' }, { kind: 'object-type', id: 'order' }, ['read'], ['orderId', 'status', 'amount']);
  });
  const admin = identityOf('carol', ['admins']);
  const create = async (name: string) => (unwrap(await w.app.withTenant(A, s => w.catalog.createAsset(s, admin, { parent: null, kind: 'dataset', name, classification: 'internal' }, `k-${name}`, ctx))) as { ref: { id: string } }).ref.id;
  datasetOrders = await create('Pedidos');
  datasetCustomers = await create('Clientes');
  const worker = identityOf('svc-worker', [], 'service');
  for (const [datasetId, schema, rows] of [[datasetOrders, ordersSchema, orderRows], [datasetCustomers, customersSchema, customerRows]] as const) {
    const receipt = unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, worker, {
      commit: { dataset: ref('dataset', datasetId, 'r1'), expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestRow('1'), runId: `run-${datasetId}`, attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: `commit-${datasetId}`, validatedOutputDigest: digestRow('2') },
      schema,
      format: 'iceberg',
      physicalBinding: { tenantId: A, workspaceId: WS1, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
    }, ctx)));
    w.reader.seed({ tenantId: A, workspaceId: WS1 }, datasetId, 's1', rows);
    await w.app.withTenant(A, s => emitSnapshotCommitted(s, { workspaceId: WS1, receipt, requestId: `commit-${datasetId}` }));
  }
});
after(async () => { try { if (w) assert.deepEqual(w.unexpected, []); } finally { await w?.close(); } });

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }
async function call(method: 'GET' | 'POST', url: string, options: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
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
const modeler = () => w.token({ sub: 'modeler', workspace: WS1 });
const ana = () => w.token({ sub: 'ana' });
const bob = () => w.token({ sub: 'bob' });
const zed = () => w.token({ sub: 'zed', tenant: B });
const idem = (key: string) => ({ 'idempotency-key': key });
const problem = (reply: Reply, status: number, code: string) => {
  assert.equal(reply.status, status, reply.raw);
  assert.ok(isValid('Problem', reply.body), reply.raw);
  assert.equal(reply.body.code, code);
  return reply.body;
};
const queryBody = (typeId: string, extra: Record<string, unknown> = {}) => ({ type: ref('object-type', typeId, 'v1'), filters: [], select: ['orderId', 'status'], orderBy: [{ property: 'orderId', direction: 'asc' }], cursor: null, limit: 100, ...extra });

test('without token, the entire ontology route is 401 (before reading the body)', async () => {
  for (const url of ['/v1/object-types', '/v1/object-types/order', '/v1/objects?type=order', '/v1/objects/order:PED-1/relations']) problem(await call('GET', url), 401, 'unauthenticated');
  for (const [method, url] of [['POST', '/v1/object-types'], ['POST', '/v1/object-types/order/versions'], ['GET', '/v1/object-types/order/versions/v1'], ['GET', '/v1/objects/order:PED-1'], ['POST', '/v1/objects:query'], ['POST', '/v1/objects:graph'], ['POST', '/v1/objects:geo'], ['GET', '/v1/relations/rel-x']] as const) {
    const reply = await call(method, url, method === 'POST' ? { body: {}, headers: idem('k') } : {});
    problem(reply, 401, 'unauthenticated');
  }
});

test('POST /v1/object-types: 201 with Location and ETag, repeat returns the same, without Idempotency-Key is 400, without permission is 403', async () => {
  const noKey = await call('POST', '/v1/object-types', { token: await modeler(), body: customerType() });
  problem(noKey, 400, 'invalid_schema');
  assert.deepEqual(noKey.body.details, [{ field: 'idempotency-key', reason: 'required' }]);
  const created = await call('POST', '/v1/object-types', { token: await modeler(), body: customerType(), headers: idem('k-customer') });
  assert.equal(created.status, 201, created.raw);
  const version: ObjectTypeVersion = created.body;
  assert.ok(isValid('ObjectTypeVersion', version));
  assert.deepEqual([created.headers.etag, created.headers.location, version.ref.version, version.projection.watermark], ['"1"', '/v1/object-types/customer/versions/v1', 'v1', null]);
  const replay = await call('POST', '/v1/object-types', { token: await modeler(), body: customerType(), headers: idem('k-customer') });
  assert.deepEqual([replay.status, replay.body], [201, version]);
  problem(await call('POST', '/v1/object-types', { token: await modeler(), body: { ...customerType(), interfaces: ['x'] }, headers: idem('k-customer') }), 409, 'idempotency_conflict');
  problem(await call('POST', '/v1/object-types', { token: await modeler(), body: customerType(), headers: idem('k-outra') }), 409, 'revision_conflict');
  // ana reads types but does not create; bob has no rule; zed is from another tenant and has no rule: 403 at all.
  for (const token of [await ana(), await bob(), await zed()]) problem(await call('POST', '/v1/object-types', { token, body: { ...customerType(), typeId: 'outro' }, headers: idem('k-x') }), 403, 'forbidden');
  // Invalid body: 400 pointing the field; extra field as well.
  const invalid = await call('POST', '/v1/object-types', { token: await modeler(), body: { ...customerType(), typeId: 'novo', extra: 1 }, headers: idem('k-inv') });
  problem(invalid, 400, 'invalid_schema');
  problem(await call('POST', '/v1/object-types', { token: await modeler(), body: { typeId: 'novo' }, headers: idem('k-inv2') }), 400, 'invalid_schema');
  // Order, with the relationship to the Customer that already exists.
  const order = await call('POST', '/v1/object-types', { token: await modeler(), body: orderType(), headers: idem('k-order') });
  assert.equal(order.status, 201, order.raw);
  assert.equal(order.body.relations[0].targetType.id, 'customer');
});

test('POST /v1/object-types/{id}/versions: If-Match is the current version number (required, in quotes); old version is 409; v1 does not change', async () => {
  const extended = { ...orderType(), properties: [...orderType().properties, { column: { name: 'note', type: 'string', nullable: true }, owner: 'operational', derivation: null }] };
  const url = '/v1/object-types/order/versions';
  problem(await call('POST', url, { token: await modeler(), body: extended, headers: idem('k-v2') }), 400, 'invalid_schema');
  for (const bad of ['1', '"0"', '"x"', 'W/"1"', '"01"']) problem(await call('POST', url, { token: await modeler(), body: extended, headers: { ...idem('k-v2'), 'if-match': bad } }), 400, 'invalid_schema');
  problem(await call('POST', url, { token: await modeler(), body: extended, headers: { ...idem('k-v2-velho'), 'if-match': '"2"' } }), 409, 'revision_conflict');
  const v1 = await call('GET', '/v1/object-types/order/versions/v1', { token: await modeler() });
  const created = await call('POST', url, { token: await modeler(), body: extended, headers: { ...idem('k-v2'), 'if-match': '"1"' } });
  assert.equal(created.status, 201, created.raw);
  assert.deepEqual([created.headers.etag, created.headers.location, created.body.ref.version, created.body.properties.length], ['"2"', '/v1/object-types/order/versions/v2', 'v2', 6]);
  assert.deepEqual((await call('GET', '/v1/object-types/order/versions/v1', { token: await modeler() })).body, v1.body);
  // `current` solves for the current version (the most numerous), with the actual number in the reference.
  const current = await call('GET', '/v1/object-types/order/versions/current', { token: await modeler() });
  assert.deepEqual([current.status, current.body.ref.version, current.headers.etag], [200, 'v2', '"2"']);
  problem(await call('POST', url, { token: await modeler(), body: extended, headers: { ...idem('k-v2-de-novo'), 'if-match': '"1"' } }), 409, 'revision_conflict');
  // ana does not write in type: 404 (as if it did not exist); path with invalid id: 400.
  problem(await call('POST', url, { token: await ana(), body: extended, headers: { ...idem('k-ana'), 'if-match': '"2"' } }), 404, 'not_found');
  problem(await call('POST', '/v1/object-types/Order!/versions', { token: await modeler(), body: extended, headers: { ...idem('k-id'), 'if-match': '"2"' } }), 400, 'invalid_schema');
});

test('GET /v1/object-types/{id}/versions/{version}: only the properties that policy allows; ETag is version number; nonexistent is 404', async () => {
  const modelerView = await call('GET', '/v1/object-types/order/versions/v2', { token: await modeler() });
  assert.equal(modelerView.status, 200, modelerView.raw);
  assert.equal(modelerView.headers.etag, '"2"');
  assert.deepEqual(modelerView.body.properties.map((property: any) => property.column.name), ['orderId', 'customerId', 'status', 'amount', 'priority', 'note']);
  const anaView = await call('GET', '/v1/object-types/order/versions/v1', { token: await ana() });
  assert.equal(anaView.status, 200, anaView.raw);
  assert.deepEqual(anaView.body.properties.map((property: any) => property.column.name), ['orderId', 'status', 'amount']);
  assert.deepEqual(anaView.body.relations, [], 'without the customerId key and without the Customer read, the ratio does not appear');
  for (const [token, url] of [[await bob(), '/v1/object-types/order/versions/v1'], [await ana(), '/v1/object-types/customer/versions/v1'], [await modeler(), '/v1/object-types/order/versions/v9'], [await modeler(), '/v1/object-types/nada/versions/v1'], [await zed(), '/v1/object-types/order/versions/v1']] as const) problem(await call('GET', url, { token }), 404, 'not_found');
});

test('after projection: GET /v1/objects/{id} with review ETag; properties according to policy; prohibited and nonexistent are the same 404', async () => {
  const summary = await w.app.withTenant(A, s => w.ontology.projectPending(s, { requestId: 'req-project' }));
  assert.deepEqual(summary.failed, []);
  // Two snapshots and the v2 publication event; the last one does not reproject the same vector.
  assert.deepEqual(summary.processed.map(({ typeId, outcome }) => ({ typeId, outcome }))
    .sort((a, b) => `${a.typeId}:${a.outcome}`.localeCompare(`${b.typeId}:${b.outcome}`)), [
      { typeId: 'customer', outcome: 'projected' },
      { typeId: 'order', outcome: 'projected' },
      { typeId: 'order', outcome: 'unchanged' },
    ]);
  const full = await call('GET', '/v1/objects/order:PED-2', { token: await modeler() });
  assert.equal(full.status, 200, full.raw);
  const record: ObjectRecord = full.body;
  assert.ok(isValid('ObjectRecord', record));
  assert.deepEqual([full.headers.etag, record.object.revision, record.state, Object.keys(record.properties).sort()], ['"1"', 1, 'fresh', ['amount', 'customerId', 'note', 'orderId', 'priority', 'status']]);
  assert.equal(full.headers['cache-control'], 'no-store');
  // ana: without customerId; bob and other tenant: 404, identical to the object that does not exist.
  const limited = await call('GET', '/v1/objects/order:PED-2', { token: await ana() });
  assert.deepEqual(Object.keys(limited.body.properties).sort(), ['amount', 'orderId', 'status']);
  const hidden = await call('GET', '/v1/objects/order:PED-2', { token: await bob() });
  const missing = await call('GET', '/v1/objects/order:PED-99', { token: await modeler() });
  problem(hidden, 404, 'not_found');
  problem(missing, 404, 'not_found');
  assert.deepEqual({ ...hidden.body, requestId: '' }, { ...missing.body, requestId: '' });
  problem(await call('GET', '/v1/objects/order:PED-2', { token: await zed() }), 404, 'not_found');
  problem(await call('GET', '/v1/objects/customer:C-1', { token: await ana() }), 404, 'not_found');
  problem(await call('GET', '/v1/objects/order::0123456789abcdef0123456789abcdef01234567', { token: await modeler() }), 404, 'not_found');
});

test('POST /v1/objects:query: page and cursor linked to filter, subject and policy; adulterated cursor, other query or other tenant is 400', async () => {
  const first = await call('POST', '/v1/objects:query', { token: await modeler(), body: queryBody('order', { limit: 3 }) });
  assert.equal(first.status, 200, first.raw);
  const page: ObjectPage = first.body;
  assert.ok(isValid('ObjectPage', page));
  assert.deepEqual(page.items.map(item => item.object.objectId), ['order:PED-1', 'order:PED-2', 'order:PED-3']);
  assert.ok(page.page.nextCursor);
  const second = await call('POST', '/v1/objects:query', { token: await modeler(), body: queryBody('order', { limit: 3, cursor: page.page.nextCursor }) });
  assert.deepEqual((second.body as ObjectPage).items.map(item => item.object.objectId), ['order:PED-4']);
  assert.equal((second.body as ObjectPage).page.nextCursor, null);
  // Filter: The page only has what goes on, and the cursor gets stuck to it.
  const delayed = await call('POST', '/v1/objects:query', { token: await modeler(), body: queryBody('order', { limit: 1, filters: [{ property: 'status', operator: 'eq', value: str('delayed') }] }) });
  assert.deepEqual((delayed.body as ObjectPage).items.map(item => item.object.objectId), ['order:PED-2']);
  const cursor = (delayed.body as ObjectPage).page.nextCursor!;
  // First character of the changed signature (the latter load fill bits); other filter; other subject; other tenant.
  const [payload, signature] = cursor.split('.') as [string, string];
  const flipped = `${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
  const withCursor = async (token: string, extra: Record<string, unknown>) => call('POST', '/v1/objects:query', { token, body: queryBody('order', { limit: 1, ...extra }) });
  const delayedFilter = [{ property: 'status', operator: 'eq', value: str('delayed') }];
  for (const [token, extra] of [
    [await modeler(), { filters: delayedFilter, cursor: flipped }],
    [await modeler(), { filters: [{ property: 'status', operator: 'eq', value: str('open') }], cursor }],
    [await modeler(), { filters: delayedFilter, orderBy: [{ property: 'amount', direction: 'desc' }], cursor }],
    [await ana(), { filters: delayedFilter, cursor }],
  ] as const) {
    const reply = await withCursor(token, extra);
    problem(reply, 400, 'invalid_schema');
    assert.deepEqual(reply.body.details, [{ field: 'cursor', reason: 'invalid' }]);
  }
  // The request type is from Tenant A: the tenant B session receives 403 before any cursor.
  problem(await withCursor(await zed(), { filters: delayedFilter, cursor }), 403, 'forbidden');
  const ok = await withCursor(await modeler(), { filters: delayedFilter, cursor });
  assert.equal(ok.status, 200, ok.raw);
  assert.deepEqual((ok.body as ObjectPage).items.map(item => item.object.objectId), ['order:PED-3']);
  // Property prohibited in the query: 400; type not seen: 404; invalid body: 400.
  problem(await call('POST', '/v1/objects:query', { token: await ana(), body: queryBody('order', { select: ['customerId'] }) }), 400, 'invalid_schema');
  problem(await call('POST', '/v1/objects:query', { token: await ana(), body: queryBody('customer', { select: ['name'] }) }), 404, 'not_found');
  problem(await call('POST', '/v1/objects:query', { token: await modeler(), body: { ...queryBody('order'), limit: 5000 } }), 400, 'invalid_schema');
  problem(await call('POST', '/v1/objects:query', { token: await modeler(), body: { type: 'order' } }), 400, 'invalid_schema');
  // ana sees the four lines with the three properties; tenant B sees no object of A (the type does not even exist there).
  assert.equal(((await call('POST', '/v1/objects:query', { token: await ana(), body: queryBody('order') })).body as ObjectPage).items.length, 4);
  problem(await call('POST', '/v1/objects:query', { token: await zed(), body: queryBody('order') }), 403, 'forbidden');
});

test('GET /v1/relations/{id}: requires both tips and propriedade-chave; ETag is the revision of the ratio', async () => {
  const id = relationIdOf('customerId', 'order:PED-3', 'customer:C-2');
  const full = await call('GET', `/v1/relations/${id}`, { token: await modeler() });
  assert.equal(full.status, 200, full.raw);
  const relation: Relation = full.body;
  assert.ok(isValid('Relation', relation));
  assert.deepEqual([full.headers.etag, relation.source.objectId, relation.target.objectId, relation.onDelete, relation.tombstone], ['"1"', 'order:PED-3', 'customer:C-2', 'restrict', false]);
  problem(await call('GET', `/v1/relations/${id}`, { token: await ana() }), 404, 'not_found');
  problem(await call('GET', `/v1/relations/${id}`, { token: await bob() }), 404, 'not_found');
  problem(await call('GET', `/v1/relations/${id}`, { token: await zed() }), 404, 'not_found');
  problem(await call('GET', '/v1/relations/rel-inexistente', { token: await modeler() }), 404, 'not_found');
});

test('graph and map validate the body: 400 invalid_schema for empty body, 403 for those not of the tenant', async () => {
  for (const path of ['/v1/objects:graph', '/v1/objects:geo']) {
    const reply = await call('POST', path, { token: await bob(), body: {} });
    problem(reply, 400, 'invalid_schema');
    assert.deepEqual(reply.body.details, [{ field: 'body', reason: 'invalid' }]);
    problem(await call('POST', path, { token: await w.token({ sub: 'intruso' }), body: {} }), 403, 'forbidden');
  }
});

test('without the ontology service in the configuration, all route answers 503 (closed failure)', async () => {
  const bare = buildApp({ context: { readiness: [], db: w.app, security: { identity: w.identity, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: randomBytes(32) }), policy: { versionKey: randomBytes(32) }, catalog: w.catalog } } });
  try {
    const token = await modeler();
    for (const url of ['/v1/object-types', '/v1/object-types/order', '/v1/objects?type=order', '/v1/objects/order:PED-1/relations']) {
      const response = await bare.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.statusCode, 503, url);
    }
    for (const [method, url, payload] of [['GET', '/v1/objects/order:PED-1', undefined], ['GET', '/v1/object-types/order/versions/v1', undefined], ['POST', '/v1/objects:query', queryBody('order')], ['GET', '/v1/relations/rel-x', undefined]] as const) {
      const response = await bare.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(payload ? { 'content-type': 'application/json' } : {}) }, ...(payload ? { payload: JSON.stringify(payload) } : {}) });
      assert.equal(response.statusCode, 503, url);
      assert.equal(JSON.parse(response.body).code, 'dependency_unavailable');
    }
  } finally {
    await bare.close();
  }
});

test('GET lists: contracts, versions, search, freshness and pagination without breaking previous readings', async () => {
  const token = await modeler();
  const get = async (url: string) => {
    const reply = await call('GET', url, { token });
    assert.equal(reply.status, 200, reply.raw);
    assert.equal(reply.headers['cache-control'], 'no-store');
    return reply.body;
  };
  const types = await get('/v1/object-types?limit=1');
  assert.ok(isValid('ObjectTypeList', types));
  assert.deepEqual(types.items.map((i: any) => [i.publishedVersion.ref.id, i.objectCount]), [['customer', 2]]);
  assert.ok(types.nextCursor);
  const next = await get(`/v1/object-types?limit=1&cursor=${types.nextCursor}`);
  assert.deepEqual(next.items.map((i: any) => [i.publishedVersion.ref.id, i.objectCount]), [['order', 4]]);
  assert.equal(next.nextCursor, null);
  const detail = await get('/v1/object-types/order?limit=1');
  assert.ok(isValid('ObjectTypeDetail', detail));
  assert.equal(detail.publishedVersion.ref.version, 'v2');
  assert.equal(detail.objectCount, 4);
  assert.deepEqual(detail.versions.items.map((v: any) => v.ref.version), ['v2']);
  const old = await get(`/v1/object-types/order?limit=1&cursor=${detail.versions.nextCursor}`);
  assert.deepEqual(old.versions.items.map((v: any) => v.ref.version), ['v1']);
  assert.equal(old.versions.nextCursor, null);
  const first = await get('/v1/objects?type=order&q=DELAYED&limit=1');
  assert.ok(isValid('ObjectList', first));
  assert.deepEqual(first.items.map((i: any) => [i.object.objectId, i.state]), [['order:PED-2', 'fresh']]);
  const second = await get(`/v1/objects?type=order&q=DELAYED&limit=1&cursor=${first.nextCursor}`);
  assert.deepEqual(second.items.map((i: any) => i.object.objectId), ['order:PED-3']);
  assert.equal(second.nextCursor, null);
  for (const cursor of [first.nextCursor + 'x', first.nextCursor]) {
    problem(await call('GET', `/v1/objects?type=order&q=open&cursor=${cursor}`, { token }), 400, 'invalid_schema');
  }
  assert.deepEqual((await get('/v1/objects?type=order&q=%25')).items, [], '% is literal, not wildcard SQL');
  assert.equal((await get(`/v1/objects?type=order&q=${encodeURIComponent('DÉLÂYED')}&limit=1`)).items[0].object.objectId, first.items[0].object.objectId, 'search does not care for accent');
  const relations = await get('/v1/objects/customer:C-1/relations?limit=1');
  assert.ok(isValid('ObjectRelationList', relations));
  assert.equal(relations.items.length, 1);
  assert.ok(relations.nextCursor);
  const rest = await get(`/v1/objects/customer:C-1/relations?limit=1&cursor=${relations.nextCursor}`);
  assert.equal(rest.items.length, 1);
  assert.notEqual(rest.items[0].ref.id, relations.items[0].ref.id);
  assert.equal(rest.nextCursor, null);
  for (const url of ['/v1/objects', '/v1/objects?type=order&limit=101', '/v1/object-types?limit=0', '/v1/objects/order:PED-1/relations?cursor=']) problem(await call('GET', url, { token }), 400, 'invalid_schema');
  // New published version not yet designed: reading recalculates freshness.
  const request = { ...orderType(), properties: [...orderType().properties, { column: { name: 'note', type: 'string', nullable: true }, owner: 'operational', derivation: null }], interfaces: ['updated'] };
  const created = await call('POST', '/v1/object-types/order/versions', { token, body: request, headers: { ...idem('k-list-v3'), 'if-match': '"2"' } });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await get('/v1/objects?type=order')).items[0].state, 'stale');
  problem(await call('GET', `/v1/objects?type=order&q=DELAYED&limit=1&cursor=${first.nextCursor}`, { token }), 400, 'invalid_schema');
});

test('GET lists: those who do not read do not see or account; row, column, tips, tenant and revocation', async () => {
  const seed = { actor: installer(A), requestId: 'list-policy' };
  const rule = async (policyId: string, who: string, type: string, columns: string[], filter: string | null = null) => w.app.withTenant(A, s => publishPolicy(s, seed, { policyId, workspaceId: WS1, subject: { kind: 'human', id: who }, resource: { kind: 'object-type', id: type }, operations: ['read'], allowedColumns: columns, rowFilterDigest: filter }));
  const delayed = await w.app.withTenant(A, s => registerRowFilter(s, seed, { column: 'status', operator: 'in', values: [str('delayed')] }));
  const c1 = await w.app.withTenant(A, s => registerRowFilter(s, seed, { column: 'customerId', operator: 'in', values: [str('C-1')] }));
  // Missing identifier and unregistered line filter fail closed in the list without counting.
  for (const columns of [[], ['status']]) {
    await rule('bob-order', 'bob', 'order', columns);
    const empty = await call('GET', '/v1/object-types', { token: await bob() });
    assert.deepEqual(empty.body, { items: [], nextCursor: null });
    problem(await call('GET', '/v1/object-types/order', { token: await bob() }), 404, 'not_found');
  }
  await rule('bob-order', 'bob', 'order', ['orderId'], `sha256:${'f'.repeat(64)}`);
  assert.deepEqual((await call('GET', '/v1/object-types', { token: await bob() })).body, { items: [], nextCursor: null }, 'missing line filter closed failure');
  await rule('ana-order', 'ana', 'order', ['orderId', 'status', 'amount', 'customerId'], delayed.digest);
  await rule('ana-customer', 'ana', 'customer', ['customerId', 'name'], c1.digest);
  const token = await ana();
  const types = await call('GET', '/v1/object-types', { token });
  assert.equal(types.status, 200, types.raw);
  assert.deepEqual(types.body.items.map((i: any) => [i.publishedVersion.ref.id, i.objectCount]), [['customer', 1], ['order', 2]]);
  const first = await call('GET', '/v1/objects?type=order&limit=1', { token });
  assert.deepEqual(first.body.items.map((i: any) => i.object.objectId), ['order:PED-2']);
  const last = await call('GET', `/v1/objects?type=order&limit=1&cursor=${first.body.nextCursor}`, { token });
  assert.deepEqual(last.body.items.map((i: any) => i.object.objectId), ['order:PED-3']);
  assert.equal(last.body.nextCursor, null, 'PED-4 is hidden and does not create next page');
  assert.notEqual(first.body.items[0].object.sourceSnapshot.resource.id, datasetOrders, 'origem continua opaca');
  assert.deepEqual((await call('GET', '/v1/objects?type=order&q=open', { token })).body, { items: [], nextCursor: null });
  const incoming = await call('GET', '/v1/objects/customer:C-1/relations?limit=1', { token });
  assert.equal(incoming.status, 200, incoming.raw);
  assert.deepEqual(incoming.body.items.map((r: any) => r.source.objectId), ['order:PED-2']);
  assert.equal(incoming.body.nextCursor, null, 'PED-1 source hidden before limit');
  assert.deepEqual((await call('GET', '/v1/objects/order:PED-3/relations', { token })).body, { items: [], nextCursor: null }, 'alvo C-2 oculto');
  problem(await call('GET', '/v1/objects/order:PED-1/relations', { token }), 404, 'not_found');
  await rule('ana-customer', 'ana', 'customer', ['customerId', 'name'], `sha256:${'f'.repeat(64)}`);
  const filteredType = await call('GET', '/v1/object-types/order', { token });
  assert.deepEqual(filteredType.body.publishedVersion.relations, [], 'metadata also hide tipo-alvo without valid access');
  await rule('ana-customer', 'ana', 'customer', ['customerId', 'name'], c1.digest);
  await rule('bob-order', 'bob', 'order', ['orderId', 'status']);
  await rule('bob-customer', 'bob', 'customer', ['customerId', 'name']);
  const bobToken = await bob();
  assert.deepEqual((await call('GET', '/v1/objects/order:PED-2/relations', { token: bobToken })).body, { items: [], nextCursor: null }, 'hidden key even reading both ends');
  assert.deepEqual((await call('GET', '/v1/objects?type=order&q=C-1', { token: bobToken })).body, { items: [], nextCursor: null }, 'hidden column does not participate in the search');
  problem(await call('GET', `/v1/objects?type=order&limit=1&cursor=${first.body.nextCursor}`, { token: bobToken }), 400, 'invalid_schema');
  assert.deepEqual((await call('GET', '/v1/object-types', { token: await zed() })).body, { items: [], nextCursor: null });
  for (const url of ['/v1/object-types/order', '/v1/objects?type=order', '/v1/objects/order:PED-2/relations']) problem(await call('GET', url, { token: await zed() }), 404, 'not_found');
  // Change of policy invalidates cursor; loss of identifier removes type, history and count.
  await rule('ana-order', 'ana', 'order', ['orderId', 'status'], delayed.digest);
  problem(await call('GET', `/v1/objects?type=order&limit=1&cursor=${first.body.nextCursor}`, { token }), 400, 'invalid_schema');
  await rule('ana-order', 'ana', 'order', ['status'], delayed.digest);
  const remaining = await call('GET', '/v1/object-types', { token });
  assert.deepEqual(remaining.body.items.map((i: any) => i.publishedVersion.ref.id), ['customer']);
  problem(await call('GET', '/v1/object-types/order', { token }), 404, 'not_found');
  // Exclusion does not become a countable object or a navigable relationship, even for those who have complete reading.
  await w.testDb.admin.query("UPDATE ontologia.objects SET lifecycle = 'tombstone' WHERE tenant_id = $1 AND workspace_id = $2 AND object_id = 'customer:C-1'", [A, WS1]);
  const full = await modeler();
  assert.deepEqual((await call('GET', '/v1/objects/order:PED-2/relations', { token: full })).body, { items: [], nextCursor: null });
  const customer = await call('GET', '/v1/object-types/customer', { token: full });
  assert.equal(customer.body.objectCount, 1);
  await w.app.withTenant(A, s => s.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'dataset', $3, 'user_request')", [A, WS1, datasetOrders]));
  const order = await call('GET', '/v1/object-types/order', { token: full });
  assert.equal(order.body.objectCount, 0);
  assert.deepEqual((await call('GET', '/v1/objects?type=order', { token: full })).body, { items: [], nextCursor: null });
  assert.deepEqual((await call('GET', '/v1/objects/customer:C-2/relations', { token: full })).body, { items: [], nextCursor: null });
});
