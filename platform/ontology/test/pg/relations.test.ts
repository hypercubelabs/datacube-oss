// Relationships: the designed instance (propriedade-chave) and the hand-connected ones (linkObjects/unlinkObjects) with guaranteed cardinality;
// reading requires both ends. Restricted removal, unlink and tombstone are in projection.test.ts.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { Denied, relationIdOf, unwrap } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A, WS, buildWorld, ctx, datasetIdsOf, everyCustomerColumn, everySupplierColumn, human, modeler, refusalOf } from './world.ts';
import type { World } from './world.ts';
import { seedAccess } from './access.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  await w.seedDatasets(A);
  await w.seedTypes(A);
  await w.project(A);
  await seedAccess(w, A);
  // Customer v2 with two relationships without propriedade-chave: `preferred` (one) and `suppliers` (many), both for Supplier.
  const scope = { tenantId: A, workspaceId: WS };
  const base = fixtureTypes(scope, datasetIdsOf(A)).customer;
  const target = { ...scope, kind: 'object-type', id: 'supplier', version: 'current' };
  const v2 = { ...base, relations: [{ name: 'preferred', targetType: target, cardinality: 'one' as const, onDelete: 'unlink' as const }, { name: 'suppliers', targetType: target, cardinality: 'many' as const, onDelete: 'tombstone' as const }] };
  unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'customer', v2, 1, 'k-customer-v2', ctx)));
  // gus writes in Customer but doesn't read Supplier.
  await w.rule(A, { policyId: 'gus-customer-write', subject: { kind: 'human', id: 'gus' }, resource: { kind: 'object-type', id: 'customer' }, operations: ['write', 'read'], allowedColumns: everyCustomerColumn });
  await w.rule(A, { policyId: 'hal-supplier', subject: { kind: 'human', id: 'hal' }, resource: { kind: 'object-type', id: 'supplier' }, operations: ['write', 'read'], allowedColumns: everySupplierColumn });
});
after(async () => { await w.close(); });

const link = (who: ReturnType<typeof human>, relation: string, source: string, target: string) => w.run(A, s => w.ontology.linkObjects(s, who, { relation, source, target }, ctx));
const unlink = (who: ReturnType<typeof human>, relation: string, source: string, target: string) => w.run(A, s => w.ontology.unlinkObjects(s, who, { relation, source, target }, ctx));
const rows = async (sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;

test('projected relationship: Valid relationship with the two ObjectRef, type, declared removal and revision; id is deterministic', async () => {
  const id = relationIdOf('customerId', 'order:PED-1003', 'customer:C-002');
  const relation = unwrap(await w.run(A, s => w.ontology.getRelation(s, modeler(), id, ctx)));
  assert.ok(isValid('Relation', relation));
  assert.deepEqual([relation.relationType, relation.onDelete, relation.tombstone, relation.revision, relation.ref.kind, relation.ref.id, relation.ref.version], ['customerId', 'restrict', false, 1, 'relation', id, 'r1']);
  assert.deepEqual([relation.source.objectId, relation.target.objectId, relation.source.typeId, relation.target.typeId], ['order:PED-1003', 'customer:C-002', 'order', 'customer']);
  // The id is the same in any installation and depends on the three components.
  assert.equal(id, relationIdOf('customerId', 'order:PED-1003', 'customer:C-002'));
  assert.notEqual(id, relationIdOf('customerId', 'order:PED-1003', 'customer:C-001'));
  assert.notEqual(id, relationIdOf('supplierId', 'order:PED-1003', 'customer:C-002'));
  assert.equal((await rows('SELECT count(*)::int AS n FROM ontologia.relations WHERE relation_id = $1', [id]))[0]!.n, 1);
  // The id calculated by the SQL of the projection is the same as TypeScript (the hand connection and projection are located).
  assert.equal((await rows("SELECT 'rel-' || substr(encode(sha256(convert_to('customerId' || E'\\n' || 'order:PED-1003' || E'\\n' || 'customer:C-002', 'UTF8')), 'hex'), 1, 40) AS id"))[0]!.id, id);
  for (const missing of ['rel-inexistente', 'x']) assert.ok((await w.run(A, s => w.ontology.getRelation(s, modeler(), missing, ctx))) instanceof Denied);
});

test('hand-connecting: cardinality "one" accepts a single live link by origin; the same pair is harmless; "many" accepts several', async () => {
  const first = unwrap(await link(modeler(), 'preferred', 'customer:C-001', 'supplier:S-01'));
  assert.ok(isValid('Relation', first));
  assert.deepEqual([first.relationType, first.onDelete, first.revision, first.tombstone], ['preferred', 'unlink', 1, false]);
  assert.deepEqual(unwrap(await link(modeler(), 'preferred', 'customer:C-001', 'supplier:S-01')), first, 'reconnecting the same pair returns the same relationship');
  const second = await refusalOf(link(modeler(), 'preferred', 'customer:C-001', 'supplier:S-02'));
  assert.deepEqual([second.status, second.code, second.details], [409, 'revision_conflict', [{ field: 'relation', reason: 'conflict' }]]);
  // Another client may have another favorite; "many" accepts both.
  unwrap(await link(modeler(), 'preferred', 'customer:C-002', 'supplier:S-02'));
  unwrap(await link(modeler(), 'suppliers', 'customer:C-001', 'supplier:S-01'));
  unwrap(await link(modeler(), 'suppliers', 'customer:C-001', 'supplier:S-02'));
  assert.equal((await rows("SELECT count(*)::int AS n FROM ontologia.relations WHERE source_object_id = 'customer:C-001' AND NOT tombstone"))[0]!.n, 3);
  // Shutting off removes only that one; hanging up again says there was nothing.
  assert.deepEqual(unwrap(await unlink(modeler(), 'preferred', 'customer:C-001', 'supplier:S-01')), { removed: true });
  assert.deepEqual(unwrap(await unlink(modeler(), 'preferred', 'customer:C-001', 'supplier:S-01')), { removed: false });
  // Free of cardinality, the other call passes.
  assert.equal(unwrap(await link(modeler(), 'preferred', 'customer:C-001', 'supplier:S-02')).target.objectId, 'supplier:S-02');
});

test('connecting requires writing in the source and reading of the target; projected relationship and unknown relationship do not connect by hand', async () => {
  // gus writes in Customer but does not read Supplier: the target "does not exist" for him.
  const blind = await link(human('gus'), 'suppliers', 'customer:C-003', 'supplier:S-01');
  assert.ok(blind instanceof Denied && blind.refusal.status === 404);
  // hal reads and writes Supplier, but does not write Customer: the origin "does not exist" for those who do not write in it.
  const readonly = await link(human('hal'), 'suppliers', 'customer:C-003', 'supplier:S-01');
  assert.ok(readonly instanceof Denied && readonly.refusal.status === 404);
  // Anna just reads.
  assert.ok((await link(human('ana'), 'suppliers', 'customer:C-003', 'supplier:S-01')) instanceof Denied);
  assert.ok((await unlink(human('ana'), 'suppliers', 'customer:C-001', 'supplier:S-01')) instanceof Denied);
  // Designed relation (Order customerId) and nonexistent ratio: 400 equal; target of another type: 400.
  for (const [relation, source, target] of [['customerId', 'order:PED-1001', 'customer:C-001'], ['inexistente', 'customer:C-001', 'supplier:S-01'], ['suppliers', 'customer:C-001', 'customer:C-002']] as const) {
    const refusal = await refusalOf(link(modeler(), relation, source, target));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [400, 'invalid_schema', [{ field: 'relation', reason: 'invalid' }]], relation);
  }
  for (const body of [null, {}, { relation: 'x' }, { relation: 1, source: 'a', target: 'b' }]) assert.equal((await refusalOf(w.run(A, s => w.ontology.linkObjects(s, modeler(), body as never, ctx)))).status, 400);
  // Object that does not exist or removed.
  assert.ok((await link(modeler(), 'suppliers', 'customer:C-999', 'supplier:S-01')) instanceof Denied);
  assert.ok((await link(modeler(), 'suppliers', 'customer:C-003', 'supplier:S-99')) instanceof Denied);
});

test('the hand-connected relationship is readable only by those who read both ends (and does not require propriedade-chave, which it does not have)', async () => {
  const id = relationIdOf('suppliers', 'customer:C-001', 'supplier:S-01');
  assert.ok(isValid('Relation', unwrap(await w.run(A, s => w.ontology.getRelation(s, modeler(), id, ctx)))));
  // hal reads Supplier and not Customer; gus reads Customer and not Supplier: neither sees the relationship.
  for (const who of ['hal', 'gus', 'zoe']) assert.ok((await w.run(A, s => w.ontology.getRelation(s, human(who), id, ctx))) instanceof Denied, who);
  // Ana reads Customer and Supplier (no filter in these two): see.
  assert.ok(isValid('Relation', unwrap(await w.run(A, s => w.ontology.getRelation(s, human('ana'), id, ctx)))));
});

test('hanging up requires reading the target and connecting the same pair with hidden target does not return the existing relation: the answer is the same 404 with or without connection, without "removed" as oracle', async () => {
  const id = relationIdOf('suppliers', 'customer:C-001', 'supplier:S-01');
  assert.ok(isValid('Relation', unwrap(await w.run(A, s => w.ontology.getRelation(s, modeler(), id, ctx)))), 'link exists');
  // gus writes in Customer but does not read the Supplier: the target does not exist for him.
  const withLink = await unlink(human('gus'), 'suppliers', 'customer:C-001', 'supplier:S-01');
  const withoutLink = await unlink(human('gus'), 'suppliers', 'customer:C-001', 'supplier:S-03');
  assert.ok(withLink instanceof Denied && withoutLink instanceof Denied);
  assert.deepEqual([withLink.refusal.status, withLink.refusal.code, withLink.refusal.details], [withoutLink.refusal.status, withoutLink.refusal.code, withoutLink.refusal.details]);
  assert.equal(withLink.refusal.status, 404);
  // Connecting the existing pair with the hidden target is also 404 (never existing Relationship).
  const again = await link(human('gus'), 'suppliers', 'customer:C-001', 'supplier:S-01');
  assert.ok(again instanceof Denied && again.refusal.status === 404);
  // Nothing was turned off by these attempts; those who read both ends turn off and know the result.
  assert.ok(isValid('Relation', unwrap(await w.run(A, s => w.ontology.getRelation(s, modeler(), id, ctx)))));
  assert.deepEqual(unwrap(await unlink(modeler(), 'suppliers', 'customer:C-001', 'supplier:S-01')), { removed: true });
  assert.deepEqual(unwrap(await unlink(modeler(), 'suppliers', 'customer:C-001', 'supplier:S-01')), { removed: false });
});
