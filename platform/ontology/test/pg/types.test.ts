// Object types: creation (Idempotency-Key), immutable version (If-Match = current version), validation of the definition against the source dataset,
// owner per property, and policy-respecting reading (properties, relationships and tipo-alvo).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ObjectTypeRequest, ObjectTypeVersion } from '@datacube/contracts-ts';
import { Denied, unwrap } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A, B, WS, buildWorld, ctx, datasetIdsOf, everyCustomerColumn, everyOrderColumn, human, modeler, refusalOf } from './world.ts';
import type { World } from './world.ts';
import { seedAccess } from './access.ts';

let w: World;
let brOnly: string;
before(async () => {
  w = await buildWorld();
  await w.seedDatasets(A);
  await w.seedDatasets(B);
  brOnly = (await seedAccess(w, A)).brOnly;
  // Who creates type without being able to read the dataset in full, or without permission to create.
  const typeRule = (who: string, operations: string[], columns: string[]) => w.rule(A, { policyId: `${who}-types`, subject: { kind: 'human', id: who }, resource: { kind: 'object-type' }, operations, allowedColumns: columns });
  await typeRule('lia', ['create', 'read', 'write'], everyOrderColumn);
  await w.rule(A, { policyId: 'lia-datasets', subject: { kind: 'human', id: 'lia' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['customerId', 'name', 'segment', 'region', 'creditLimit', 'contactEmail'], rowFilterDigest: brOnly });
  await typeRule('noe', ['create', 'read', 'write'], everyCustomerColumn);
  await w.rule(A, { policyId: 'noe-datasets', subject: { kind: 'human', id: 'noe' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['customerId', 'name'] });
  await typeRule('ivo', ['create', 'read'], everyCustomerColumn);
  await typeRule('pat', ['read'], everyCustomerColumn);
  await w.rule(A, { policyId: 'pat-datasets', subject: { kind: 'human', id: 'pat' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['customerId', 'name', 'segment', 'region', 'creditLimit', 'contactEmail'] });
});
after(async () => { await w.close(); });

const scope = { tenantId: A, workspaceId: WS };
const requests = (): ReturnType<typeof fixtureTypes> => fixtureTypes(scope, datasetIdsOf(A));
const create = (who: ReturnType<typeof human>, request: unknown, key = `k-${Math.random()}`, tenant = A) => w.run(tenant, s => w.ontology.createType(s, who, request, key, ctx));
const make = async (request: ObjectTypeRequest, key?: string): Promise<ObjectTypeVersion> => unwrap(await create(modeler(), request, key));
const clone = <T>(value: T): T => structuredClone(value);
const detail = (field: string, reason = 'invalid') => [{ field, reason }];
const rejects = async (request: unknown, status: number, code = 'invalid_schema', details?: unknown[]) => {
  const refusal = await refusalOf(create(modeler(), request));
  assert.deepEqual([refusal.status, refusal.code], [status, code], JSON.stringify(refusal.details));
  if (details) assert.deepEqual(refusal.details, details);
};

test('creates the valid Customer v1: ObjectTypeVersion, owner per property, source in dataset and zero watermark before projection', async () => {
  const version = await make(requests().customer);
  assert.ok(isValid('ObjectTypeVersion', version));
  assert.deepEqual([version.ref.kind, version.ref.id, version.ref.version, version.identifierProperty, version.projection.strategy, version.projection.watermark], ['object-type', 'customer', 'v1', 'customerId', 'materialized', null]);
  assert.deepEqual(version.properties.map(property => [property.column.name, property.owner]), requests().customer.properties.map(property => [property.column.name, 'source']));
  assert.ok(version.properties.every(property => property.source?.kind === 'dataset' && property.source.id === datasetIdsOf(A).customers && property.expressionDigest === null));
  assert.equal(version.projection.source.snapshotId, 's1');
  assert.deepEqual(version.relations, []);
  await make(requests().supplier);
});

test('Order and Delivery: relationships, operational property and derivatives (expression digest, valueless)', async () => {
  const order = await make(requests().order);
  assert.deepEqual(order.relations.map(relation => [relation.name, relation.targetType.id, relation.cardinality, relation.onDelete]), [['customerId', 'customer', 'one', 'restrict'], ['supplierId', 'supplier', 'one', 'unlink']]);
  assert.deepEqual(order.properties.find(property => property.column.name === 'priority'), { column: { name: 'priority', type: 'integer', nullable: true }, owner: 'operational', source: null, expressionDigest: null });
  const delivery = await make(requests().delivery);
  const derived = delivery.properties.filter(property => property.owner === 'derived');
  assert.deepEqual(derived.map(property => property.column.name), ['delayDays', 'isLate']);
  assert.ok(derived.every(property => /^sha256:[a-f0-9]{64}$/.test(property.expressionDigest ?? '')));
  assert.notEqual(derived[0]!.expressionDigest, derived[1]!.expressionDigest);
  assert.ok(!JSON.stringify(delivery).includes('days_between') && !JSON.stringify(delivery).includes('is_after'));
  assert.deepEqual((await w.testDb.admin.query("SELECT resource_id FROM fundacao.search_index WHERE resource_kind = 'object-type' AND tenant_id = $1 ORDER BY 1", [A])).rows.map(row => row.resource_id), ['customer', 'delivery', 'order', 'supplier']);
});

test('Idempotency-Key: the same order returns the same version without creating another one; the same key with another body is 409; type repeated with another key is 409', async () => {
  const request = { ...requests().supplier, typeId: 'supplier2' };
  const first = unwrap(await create(modeler(), request, 'k-idem'));
  const replay = unwrap(await create(modeler(), request, 'k-idem'));
  assert.deepEqual(replay, first);
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM ontologia.object_type_versions WHERE type_id = 'supplier2'")).rows[0].n, 1);
  const conflict = await refusalOf(create(modeler(), { ...request, interfaces: ['x'] }, 'k-idem'));
  assert.deepEqual([conflict.status, conflict.code], [409, 'idempotency_conflict']);
  const again = await refusalOf(create(modeler(), request, 'k-outra'));
  assert.deepEqual([again.status, again.code, again.details], [409, 'revision_conflict', detail('typeId', 'conflict')]);
});

test('new version: If-Match = current version (409 if old), the previous one is immutable and the new one enters the search index', async () => {
  const v1 = await w.run(A, async s => unwrap(await w.ontology.getTypeVersion(s, modeler(), 'supplier', 'v1', ctx)));
  const extended = clone(requests().supplier);
  extended.properties.push({ column: { name: 'note', type: 'string', nullable: true }, owner: 'operational', derivation: null });
  const newVersion = (expected: number, key: string, request: unknown = extended, who = modeler()) => w.run(A, s => w.ontology.createTypeVersion(s, who, 'supplier', request, expected, key, ctx));
  const stale = await refusalOf(newVersion(2, 'k-v2-velho'));
  assert.deepEqual([stale.status, stale.code, stale.details], [409, 'revision_conflict', detail('if-match', 'conflict')]);
  const v2 = unwrap(await newVersion(1, 'k-v2'));
  assert.deepEqual([v2.ref.version, v2.properties.length], ['v2', v1.properties.length + 1]);
  assert.deepEqual(unwrap(await newVersion(1, 'k-v2')), v2, 'repeat completed request returns the same result');
  // Whoever read the v2 and tried again with If-Match 1 has already lost.
  assert.equal((await refusalOf(newVersion(1, 'k-v2-outra'))).status, 409);
  // The v1 has not changed; the current is v2 (`current` solves for it, with the actual number in the reference).
  assert.equal((await w.run(A, async s => unwrap(await w.ontology.getTypeVersion(s, modeler(), 'supplier', 'current', ctx)))).ref.version, 'v2');
  assert.deepEqual(await w.run(A, async s => unwrap(await w.ontology.getTypeVersion(s, modeler(), 'supplier', 'v1', ctx))), v1);
  assert.deepEqual((await w.testDb.admin.query("SELECT version_no FROM ontologia.object_type_versions WHERE type_id = 'supplier' ORDER BY 1")).rows.map(row => row.version_no), [1, 2]);
  assert.deepEqual((await w.testDb.admin.query("SELECT resource_version FROM fundacao.search_index WHERE resource_kind = 'object-type' AND resource_id = 'supplier' AND tenant_id = $1", [A])).rows, [{ resource_version: 'v2' }]);
  // typeId different from path, nonexistent type and invalid If-Match.
  assert.equal((await refusalOf(w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'supplier', { ...extended, typeId: 'outro' }, 2, 'k-x', ctx)))).status, 400);
  assert.equal((await refusalOf(w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'inexistente', { ...extended, typeId: 'inexistente' }, 1, 'k-y', ctx)))).status, 404);
  assert.equal((await refusalOf(newVersion(0, 'k-z'))).status, 400);
  // Without `write` in the type, the version is not born (404, as if the type did not exist for those who cannot write).
  assert.equal((await refusalOf(newVersion(2, 'k-w', extended, human('cid')))).status, 404);
});

test('invalid definition: identifier, dataset columns, nullibility, derivatives, relationships and names are rejected with 400 and the right field', async () => {
  const base = () => ({ ...clone(requests().order), typeId: 'ordernew' });
  const cases: Array<[string, (request: ObjectTypeRequest) => void, string]> = [
    ['identificador que não é propriedade', r => { r.identifierProperty = 'nada'; }, 'identifierProperty'],
    ['identificador operacional', r => { r.identifierProperty = 'priority'; }, 'identifierProperty'],
    ['identificador decimal', r => { r.identifierProperty = 'amount'; }, 'identifierProperty'],
    ['propriedade de origem que o dataset não tem', r => { r.properties[3]!.column.name = 'inexistente'; }, 'properties'],
    ['tipo diferente do da coluna', r => { r.properties[3]!.column.type = 'integer'; }, 'properties'],
    ['propriedade não anulável sobre coluna anulável', r => { r.properties.push({ column: { name: 'extra', type: 'string', nullable: false }, owner: 'operational', derivation: null }); }, 'properties'],
    ['nome repetido', r => { r.properties.push(clone(r.properties[1]!)); }, 'properties'],
    ['nome fora do padrão', r => { r.properties[1]!.column.name = 'nome-com-hifen'; }, 'properties'],
    ['derivada sem derivação', r => { r.properties.push({ column: { name: 'd', type: 'integer', nullable: true }, owner: 'derived', derivation: null }); }, 'properties'],
    ['origem com derivação', r => { r.properties[1]!.derivation = { function: 'is_after', arguments: ['orderedAt', 'promisedDate'] }; }, 'properties'],
    ['derivada de tipo errado para a função', r => { r.properties.push({ column: { name: 'd', type: 'string', nullable: true }, owner: 'derived', derivation: { function: 'is_after', arguments: ['orderedAt', 'promisedDate'] } }); }, 'properties'],
    ['derivada sobre operando que não é data', r => { r.properties.push({ column: { name: 'd', type: 'boolean', nullable: true }, owner: 'derived', derivation: { function: 'is_after', arguments: ['amount', 'promisedDate'] } }); }, 'properties'],
    ['derivada sobre operando inexistente', r => { r.properties.push({ column: { name: 'd', type: 'boolean', nullable: true }, owner: 'derived', derivation: { function: 'is_after', arguments: ['orderedAt', 'nada'] } }); }, 'properties'],
    ['relação repetida', r => { r.relations.push(clone(r.relations[0]!)); }, 'relations'],
    ['relação "many" sobre propriedade-chave', r => { r.relations[0]!.cardinality = 'many'; }, 'relations'],
    ['relação sobre propriedade que não é de origem', r => { r.properties.push({ column: { name: 'link', type: 'string', nullable: true }, owner: 'operational', derivation: null }); r.relations.push({ name: 'link', targetType: r.relations[0]!.targetType, cardinality: 'one', onDelete: 'unlink' }); }, 'relations'],
    ['relação cuja chave (decimal) tem tipo diferente do identificador do alvo (texto)', r => { r.relations[0]!.name = 'amount'; }, 'relations'],
    ['alvo que não é tipo de objeto', r => { r.relations[0]!.targetType.kind = 'dataset'; }, 'relations'],
    ['interfaces repetidas', r => { r.interfaces = ['a', 'a']; }, 'interfaces'],
    ['dataset de origem que não é dataset', r => { r.projection.dataset.kind = 'folder'; }, 'projection'],
  ];
  for (const [name, edit, field] of cases) {
    const request = base();
    edit(request);
    const refusal = await refusalOf(create(modeler(), request));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [400, 'invalid_schema', detail(field)], name);
  }
  // Tipo-alvo that does not exist: 404 pointing the relations. Type with id out of default: 400.
  const target = base();
  target.relations[0]!.targetType.id = 'fantasma';
  await rejects(target, 404, 'not_found', detail('relations'));
  await rejects({ ...base(), typeId: 'Pedido.Novo' }, 400);
  await rejects({ ...base(), typeId: 'x'.repeat(33) }, 400);
  await rejects({ ...base(), extra: true }, 400);
  await rejects({ typeId: 'order' }, 400);
  // Nothing was created by any of these attempts.
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM ontologia.object_type_versions WHERE tenant_id = $1 AND type_id = 'ordernew'", [A])).rows[0].n, 0);
});

test('virtual strategy does not yet exist: 422 capability_unsupported, and dataset of another scope is 403', async () => {
  const virtual = clone(requests().supplier);
  virtual.typeId = 'virtualtype';
  virtual.projection.strategy = 'virtual';
  await rejects(virtual, 422, 'capability_unsupported', [{ field: 'projection', reason: 'unsupported' }]);
  for (const edit of [(r: ObjectTypeRequest) => { r.projection.dataset.tenantId = B; }, (r: ObjectTypeRequest) => { r.projection.dataset.workspaceId = 'outro'; }, (r: ObjectTypeRequest) => { r.relations = [{ name: 'supplierId', targetType: { ...scope, tenantId: B, kind: 'object-type', id: 'order', version: 'current' }, cardinality: 'one', onDelete: 'unlink' }]; }]) {
    const request = clone(requests().order);
    request.typeId = 'escopo';
    edit(request);
    await rejects(request, 403, 'forbidden');
  }
});

test('who defines the type needs to read the dataset whole: line filter is 403, column that does not read is 400, dataset that does not see is 404, without permission to create is 403', async () => {
  const customer = { ...clone(requests().customer), typeId: 'customer3' };
  const attempt = (who: ReturnType<typeof human>, request: unknown = customer) => refusalOf(create(who, request));
  // read only reads the dataset with line filter: create type on it PUBLICARIA hidden lines.
  assert.equal((await attempt(human('lia'))).status, 403);
  // noe reads only two columns of the dataset: the other source properties cannot be mapped.
  const noe = await attempt(human('noe'));
  assert.deepEqual([noe.status, noe.code, noe.details], [400, 'invalid_schema', detail('properties')]);
  // ivo can create type but does not read dataset: the dataset "does not exist" for it.
  assert.equal((await attempt(human('ivo'))).status, 404);
  // pat reads the dataset in full, but only has `read` in object-type: creating is denied (403).
  assert.equal((await attempt(human('pat'))).status, 403);
  // No rule: 403 in creation.
  assert.equal((await attempt(human('zoe'))).status, 403);
  // Noe can map only what she reads.
  const small = { ...customer, typeId: 'customer4', properties: customer.properties.filter(property => ['customerId', 'name'].includes(property.column.name)) };
  assert.equal(unwrap(await create(human('noe'), small)).ref.id, 'customer4');
});

test('version reading: only the properties that policy allows, relation only to the visible key and the readable target; no property is 403; nonexistent is 404', async () => {
  const get = (who: ReturnType<typeof human>, typeId: string, version = 'v1', tenant = A) => w.run(tenant, s => w.ontology.getTypeVersion(s, who, typeId, version, ctx));
  const ana = unwrap(await get(human('ana'), 'order'));
  assert.deepEqual(ana.properties.map(property => property.column.name), everyOrderColumn.filter(name => name !== 'orderedAt'));
  assert.deepEqual(ana.relations.map(relation => relation.name), ['customerId', 'supplierId']);
  const bia = unwrap(await get(human('bia'), 'order'));
  assert.deepEqual(bia.properties.map(property => property.column.name), ['orderId', 'status', 'amount', 'region', 'promisedDate']);
  assert.deepEqual(bia.relations, []);
  // The same type, another reader: immutable ObjectTypeVersion did not change, only the vision.
  assert.equal(unwrap(await get(modeler(), 'order')).properties.length, 9);
  assert.equal(((await get(human('wil'), 'order')) as Denied).refusal.status, 403);
  for (const [who, typeId, version] of [['zoe', 'order', 'v1'], ['cid', 'order', 'v1'], ['ana', 'inexistente', 'v1'], ['ana', 'order', 'v9'], ['ana', 'order', 'x'], ['ana', 'Order!', 'v1']] as const) {
    const denied = await get(human(who), typeId, version);
    assert.ok(denied instanceof Denied && denied.refusal.status === 404, `${who}/${typeId}/${version}`);
  }
  // Tenant B doesn't have the A guys.
  assert.ok((await get(human('ana', B), 'order', 'v1', B)) instanceof Denied);
  const orderRelationTargets = ana.relations.map(relation => relation.targetType.id);
  assert.deepEqual(orderRelationTargets, ['customer', 'supplier']);
});

test('new version does not change the type or owner of property that already exists, neither the identifier nor the source dataset; new or removed property passes', async () => {
  const next = async (edit: (request: ObjectTypeRequest) => void, expected: number, key: string) => {
    const request = clone(requests().supplier);
    edit(request);
    return w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'supplier', request, expected, key, ctx));
  };
  const version = async () => Number((await w.testDb.admin.query("SELECT max(version_no)::int AS n FROM ontologia.object_type_versions WHERE tenant_id = $1 AND type_id = 'supplier'", [A])).rows[0].n);
  const current = await version();
  const withNote = (request: ObjectTypeRequest, type: 'string' | 'integer' = 'string') => { request.properties.push({ column: { name: 'note', type, nullable: true }, owner: 'operational', derivation: null }); };
  unwrap(await next(request => withNote(request), current, 'k-evol-1'));
  const afterNote = await version();
  assert.equal(afterNote, current + 1);
  // note: string -> integer (same name, other type) in current version: DAT-248 (ONT-04) accepts while the operating is empty (end of test).
  // name: from source to operational (even name, other owner).
  const ownerChange = await refusalOf(next(request => {
    withNote(request);
    const name = request.properties.find(property => property.column.name === 'name')!;
    name.owner = 'operational';
    name.column.nullable = true;
  }, afterNote, 'k-evol-3'));
  assert.deepEqual([ownerChange.status, ownerChange.details], [400, detail('properties')]);
  // rating: integer -> boolean does not convert (DAT-248, ONT-04: integer -> string or decimal is accepted conversion; ontology-type-key copper test).
  const columnChange = await refusalOf(next(request => { withNote(request); request.properties.find(property => property.column.name === 'rating')!.column.type = 'boolean'; }, afterNote, 'k-evol-4'));
  assert.equal(columnChange.status, 400);
  // Identifier swapped while current ids are used (DAT-248, ONT-05: 409 telling what depends; the ontology-type-key test covers accepted exchange).
  const identifier = await refusalOf(next(request => { withNote(request); request.identifierProperty = 'name'; }, afterNote, 'k-evol-5'));
  assert.deepEqual([identifier.status, identifier.details], [409, [{ field: 'identifierProperty', reason: 'conflict' }]]);
  assert.match(identifier.extras?.message ?? '', /^The primary key of .+ can't change while \d+ /);
  // Changing the source dataset requires a separate object type.
  const other = await refusalOf(next(request => { withNote(request); request.projection.dataset = { ...request.projection.dataset, id: datasetIdsOf(A).customers }; }, afterNote, 'k-evol-6'));
  assert.deepEqual([other.status, other.code, other.details], [400, 'invalid_schema', detail('projection')]);
  // Nilability of the original property: country (not null) passes the null. The definition against the dataset would accept; evolution would not.
  const nullability = await refusalOf(next(request => { withNote(request); request.properties.find(property => property.column.name === 'country')!.column.nullable = true; }, afterNote, 'k-evol-8'));
  assert.deepEqual([nullability.status, nullability.details], [400, detail('properties')]);
  // Nothing was created by refusals; to exchange new property for another (note missing, memo entering) passes.
  assert.equal(await version(), afterNote);
  unwrap(await next(request => { request.properties.push({ column: { name: 'memo', type: 'integer', nullable: true }, owner: 'operational', derivation: null }); }, afterNote, 'k-evol-7'));
  assert.equal(await version(), afterNote + 1);
  // Evolution is against all versions, not only the previous one: note (string) existed in v(n), disappeared in v(n+1) and return as integer is refused (sequence v2 -> v3 -> v4).
  const readded = await refusalOf(next(request => withNote(request, 'integer'), afterNote + 1, 'k-evol-9'));
  assert.deepEqual([readded.status, readded.code, readded.details], [400, 'invalid_schema', detail('properties')]);
  assert.equal(await version(), afterNote + 1);
  // The same type of before returns without problem (the property that goes missing can reappear equal), and the history continues to be valid for the following versions.
  unwrap(await next(request => withNote(request), afterNote + 1, 'k-evol-10'));
  assert.equal(await version(), afterNote + 2);
  // DAT-248 (ONT-04): note is in the current version, is operational and no object has value in it: the base type change passes.
  unwrap(await next(request => withNote(request, 'integer'), afterNote + 2, 'k-evol-11'));
  assert.equal(await version(), afterNote + 3);
  // memo (integer, v(n+1)) does not change type after it has disappeared: out of the current version the history sends.
  const memoBack = await refusalOf(next(request => { request.properties.push({ column: { name: 'memo', type: 'string', nullable: true }, owner: 'operational', derivation: null }); }, afterNote + 3, 'k-evol-12'));
  assert.deepEqual([memoBack.status, memoBack.details], [400, detail('properties')]);
});

test('declare relationship requires reading tipo-alvo: forbidden target and nonexistent target respond the same 404, restricted or not', async () => {
  // kim creates types and reads the dataset in full, but only reads types by order properties (without customerId or supplierId): does not read Customer or Supplier.
  const orderColumns = ['orderId', 'status', 'amount', 'region', 'promisedDate', 'priority', 'orderedAt'];
  await w.rule(A, { policyId: 'kim-types', subject: { kind: 'human', id: 'kim' }, resource: { kind: 'object-type' }, operations: ['create', 'read', 'write'], allowedColumns: orderColumns });
  await w.rule(A, { policyId: 'kim-datasets', subject: { kind: 'human', id: 'kim' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: [...new Set([...everyOrderColumn, ...everyCustomerColumn])] });
  const kim = human('kim');
  const base = { ...clone(requests().order), typeId: 'order3' };
  assert.equal(base.relations[0]!.onDelete, 'restrict', 'the relationship with restricted bar the removal of objects from the Customer of others');
  const forbidden = await refusalOf(w.run(A, s => w.ontology.createType(s, kim, base, 'k-kim-1', ctx)));
  const missing = clone(base);
  missing.relations[0]!.targetType.id = 'fantasma';
  missing.relations[1]!.targetType.id = 'fantasma';
  const absent = await refusalOf(w.run(A, s => w.ontology.createType(s, kim, missing, 'k-kim-2', ctx)));
  assert.deepEqual([forbidden.status, forbidden.code, forbidden.details], [404, 'not_found', detail('relations')]);
  assert.deepEqual([absent.status, absent.code, absent.details], [forbidden.status, forbidden.code, forbidden.details], 'prohibited and nonexistent are indistinguishable');
  // Without declaring a relationship, the same type is created: what was missing was the reading of the target.
  assert.equal(unwrap(await w.run(A, s => w.ontology.createType(s, kim, { ...base, relations: [] }, 'k-kim-3', ctx))).ref.id, 'order3');
  // And the modeler, who reads the target, declares the relationship normally.
  assert.equal(unwrap(await create(modeler(), { ...base, typeId: 'order4' })).relations.length, 2);
});

test('the creator of the type reads what he created without own property rule (explicit owner grant, as in dataset); another member continues to have no access to the', async () => {
  await w.rule(A, { policyId: 'eva-types', subject: { kind: 'human', id: 'eva' }, resource: { kind: 'object-type' }, operations: ['create'], allowedColumns: [] });
  await w.rule(A, { policyId: 'eva-datasets', subject: { kind: 'human', id: 'eva' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['customerId', 'name', 'segment', 'region', 'creditLimit', 'contactEmail'] });
  const eva = human('eva');
  const request = clone(requests().customer);
  request.typeId = 'eva-customer';
  unwrap(await create(eva, request));
  const listed = await w.run(A, s => w.ontology.listTypes(s, eva, {}, ctx));
  assert.ok(listed.items.some(item => item.publishedVersion.ref.id === 'eva-customer'));
  const read = unwrap(await w.run(A, s => w.ontology.getType(s, eva, 'eva-customer', {}, ctx)));
  assert.deepEqual(read.publishedVersion.properties.map(property => property.column.name), request.properties.map(property => property.column.name));
  assert.ok((await w.run(A, s => w.ontology.getType(s, human('outsider'), 'eva-customer', {}, ctx))) instanceof Denied);
  assert.equal((await w.run(A, s => w.ontology.listTypes(s, human('outsider'), {}, ctx))).items.length, 0);
});
