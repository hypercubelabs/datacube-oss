// Objects in search (GET /v1/search): same policy of the type, evaluated against the object VIVO at each query. Prohibited object, tombstone, dataset
// or deleted type, with permission revoked or without line in index does not appear; the delayed index never leaks.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import type { ActionEdit } from '@datacube/contracts-ts';
import { Denied, rebuildSearchIndex } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, everyDeliveryColumn, human, modeler, str } from './world.ts';
import type { World } from './world.ts';
import { seedAccess } from './access.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) {
    await w.seedDatasets(tenant);
    await w.seedTypes(tenant);
    await w.project(tenant);
    await seedAccess(w, tenant);
  }
});
after(async () => { await w.close(); });

const found = async (who: string, q?: string, tenant = A): Promise<string[]> =>
  (await w.run(tenant, s => w.search.query(s, human(who, tenant), q === undefined ? {} : { q }, ctx))).items.map(item => `${item.resource.kind}/${item.resource.id}`);
const typeRef = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'object-type', id, version: 'v1' });
const objectsOf = (items: string[]): string[] => items.filter(item => item.startsWith('object/')).map(item => item.slice(7));
const rows = async (sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;

test('the search shows the objects that the policy of type releases, without line filter, and none of other types of', async () => {
  const bia = objectsOf(await found('bia'));
  assert.deepEqual(bia, ['order:PED-1001', 'order:PED-1002', 'order:PED-1003', 'order:PED-1004', 'order:PED-1005', 'order:PED-1006', 'order:PED-1007', 'order:PED-1008']);
  assert.deepEqual(objectsOf(await found('cid')), ['customer:C-001', 'customer:C-002', 'customer:C-003', 'customer:C-004']);
  // ana and eva have line filter in Order: the type appears, objects do not (the search does not filter by property value, closed failure).
  const ana = await found('ana');
  assert.ok(ana.includes('object-type/order'));
  assert.equal(objectsOf(ana).some(id => id.startsWith('order:')), false);
  assert.deepEqual(objectsOf(await found('eva')), []);
  // No rule: zero. Rule without the identifier property (wil): the type appears, the object key does not.
  assert.deepEqual(await found('zoe'), []);
  assert.deepEqual(await found('wil'), ['object-type/order']);
});

test('search text finds the object by key and type, only within authorized', async () => {
  assert.deepEqual(await found('bia', 'PED-1003'), ['object/order:PED-1003']);
  assert.deepEqual(await found('bia', 'C-001'), []);
  assert.deepEqual(await found('cid', 'C-001'), ['object/customer:C-001']);
  assert.deepEqual(await found('cid', 'PED-1003'), []);
  const item = (await w.run(A, s => w.search.query(s, human('bia'), { q: 'PED-1003' }, ctx))).items[0]!;
  assert.deepEqual([item.title, item.snippet, item.resource.version], ['order PED-1003', 'object order', 'r1']);
  // Property value only finds when it is text and the subject reads the property: bia does not read Customer (nor do Order customerId), cid reads; the order
  // value is decimal and does not enter.
  assert.deepEqual(await found('bia', 'Alfa'), []);
  assert.deepEqual(await found('cid', 'Alfa'), ['object/customer:C-001']);
  assert.deepEqual(await found('bia', '22000'), []);
});

test('search, count and facet of the forbidden object give zero (PED-1006 is AR: ana doesn\'t see it anywhere)', async () => {
  // ana reads the entire ENT-04 delivery, including orderId = PED-1006: finds the delivery by text, never the order.
  assert.deepEqual(await found('ana', 'PED-1006'), ['object/delivery:ENT-04']);
  const page = await w.run(A, s => w.ontology.countObjects(s, human('ana'), { type: typeRef('order'), filters: [{ property: 'orderId', operator: 'eq', value: { type: 'string', value: 'PED-1006' } }] }, ctx));
  assert.deepEqual(page, { count: 0 });
  const facet = await w.run(A, s => w.ontology.facetObjects(s, human('ana'), { type: typeRef('order'), property: 'orderId', filters: [{ property: 'orderId', operator: 'eq', value: { type: 'string', value: 'PED-1006' } }] }, ctx));
  assert.deepEqual(facet, { values: [], partial: false });
});

const prefix = async (who: string, q: string): Promise<string[]> =>
  objectsOf((await w.run(A, s => w.search.query(s, human(who), { q, mode: 'prefix', limit: 50 }, ctx))).items.map(item => `${item.resource.kind}/${item.resource.id}`));

test('text of properties: the index guard only text, and each subject finds only by those who read, without accent and at the beginning of any word', async () => {
  // creditLimit is decimal and stays out; contactEmail is null as well.
  assert.deepEqual(await rows("SELECT resource_id, search_fields FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id IN ('customer:C-001', 'customer:C-002') ORDER BY resource_id", [A]), [
    { resource_id: 'customer:C-001', search_fields: { customerId: 'C-001', name: 'Cliente Alfa', segment: 'varejo', region: 'BR', contactEmail: 'contato001@exemplo.invalid' } },
    { resource_id: 'customer:C-002', search_fields: { customerId: 'C-002', name: 'Cliente Beta', segment: 'industria', region: 'BR' } },
  ]);
  // Ana reads name and segment of Customer, not contactEmail; cid reads everything.
  assert.deepEqual(objectsOf(await found('ana', 'varejo')), ['customer:C-001', 'customer:C-004']);
  assert.deepEqual(objectsOf(await found('ana', 'contato001@exemplo.invalid')), []);
  assert.deepEqual(objectsOf(await found('cid', 'contato001@exemplo.invalid')), ['customer:C-001']);
  assert.deepEqual(await prefix('cid', 'alf'), ['customer:C-001']);
  assert.deepEqual(await prefix('ana', 'contato'), []);
  assert.deepEqual(await prefix('ana', 'transp y'), ['delivery:ENT-02', 'delivery:ENT-04']);
  assert.deepEqual(await prefix('zoe', 'transp'), []);
  // The Action edition reindexes the text on time: the new value finds with or without accent, whole on the page and at the beginning in popup.
  await w.rule(A, { policyId: 'edu-delivery-read', subject: { kind: 'human', id: 'edu' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
  await w.rule(A, { policyId: 'edu-delivery-write', subject: { kind: 'human', id: 'edu' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['carrier'] });
  const edit: ActionEdit[] = [{ kind: 'modifyObject', typeId: 'delivery', objectId: 'delivery:ENT-01', properties: { carrier: str('Usina Corumbataí') }, entry: 0, rule: 0 }];
  assert.ok(!(await w.run(A, s => w.ontology.applyActionEdits(s, human('edu'), edit, false, ctx)) instanceof Denied));
  for (const q of ['corumbatai', 'Corumbataí', 'USINA CORUMBATAI']) assert.deepEqual(objectsOf(await found('edu', q)), ['delivery:ENT-01'], q);
  assert.deepEqual(await prefix('ana', 'corumb'), ['delivery:ENT-01']);
  assert.deepEqual(objectsOf(await found('ana', 'Transportadora X')), ['delivery:ENT-03', 'delivery:ENT-05'], 'the old value has dropped out of the index');
  assert.deepEqual(objectsOf(await found('bia', 'corumbatai')), []);
});

test('update without manual step: migration ontologia/0024 and reconstruction record the same searchable text that writing records', async () => {
  const snapshot = () => rows("SELECT tenant_id, resource_id, resource_version, source_revision, search_fields FROM fundacao.search_index WHERE resource_kind = 'object' ORDER BY tenant_id, resource_id");
  const written = await snapshot();
  assert.equal(written.length, 2 * 19);
  assert.ok(written.every(row => row.search_fields !== null));
  const dir = new URL('../../../db/migrations/ontologia/', import.meta.url);
  const file = (await readdir(dir)).filter(name => name.endsWith('_busca_texto_dos_objetos.sql'));
  assert.equal(file.length, 1);
  // Old installation: objects were in the index without text; migration fills out itself.
  await w.testDb.admin.query("UPDATE fundacao.search_index SET search_fields = NULL WHERE resource_kind = 'object'");
  await w.testDb.admin.query(await readFile(new URL(file[0]!, dir), 'utf8'));
  assert.deepEqual(await snapshot(), written);
  // The explicit reconstruction of the index reaches the same result.
  await w.testDb.admin.query("UPDATE fundacao.search_index SET search_fields = NULL WHERE resource_kind = 'object'");
  for (const tenant of [A, B]) await w.run(tenant, s => rebuildSearchIndex(s, WS));
  assert.deepEqual(await snapshot(), written);
});

test('late index does not leak: repealed rule, object in tombstone, objectless item and ledger missing from search even with the index intact', async () => {
  // (a) No object line: orphan index entry (the object was deleted and the index did not follow).
  await w.run(A, s => s.query("INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision, auth_kind, auth_id, auth_column, auth_unfiltered, live_check) VALUES ($1, $2, 'object', 'order:PED-FANTASMA', 'r1', 'order PED-FANTASMA', 'object order', 1, 'object-type', 'order', 'orderId', true, 'object')", [A, WS]));
  assert.deepEqual(await found('bia', 'FANTASMA'), []);
  // (b) Tombstone straight in the table (the removal of the index "delayed"): disappear from search, query and count; by id turns tombstone record without properties.
  assert.deepEqual(await found('bia', 'PED-1007'), ['object/order:PED-1007']);
  await w.testDb.admin.query("UPDATE ontologia.objects SET lifecycle = 'tombstone', revision = revision + 1 WHERE tenant_id = $1 AND object_id = 'order:PED-1007'", [A]);
  assert.deepEqual(await found('bia', 'PED-1007'), []);
  assert.equal(((await w.run(A, s => w.ontology.countObjects(s, human('bia'), { type: typeRef('order') }, ctx))) as { count: number }).count, 7);
  const record = await w.run(A, s => w.ontology.getObject(s, human('bia'), 'order:PED-1007', ctx));
  assert.ok(!(record instanceof Denied));
  assert.deepEqual([record.state, record.properties], ['tombstone', {}]);
  // (c) Ledger of exclusion of an object (kind object): disappear everything, including id.
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'object', 'order:PED-1008', 'administrative')", [A, WS]);
  assert.deepEqual(await found('bia', 'PED-1008'), []);
  assert.ok((await w.run(A, s => w.ontology.getObject(s, human('bia'), 'order:PED-1008', ctx))) instanceof Denied);
  assert.equal(((await w.run(A, s => w.ontology.countObjects(s, human('bia'), { type: typeRef('order') }, ctx))) as { count: number }).count, 6);
  // (d) Origin DATASET Ledger: All derived objects disappear at once before any projection or tombstone.
  const orderDataset = (await rows("SELECT DISTINCT source_dataset_id FROM ontologia.objects WHERE tenant_id = $1 AND type_id = 'order'", [A]))[0]!.source_dataset_id as string;
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'dataset', $3, 'administrative')", [A, WS, orderDataset]);
  assert.deepEqual(objectsOf(await found('bia')), []);
  assert.deepEqual((await w.run(A, s => w.ontology.countObjects(s, human('bia'), { type: typeRef('order') }, ctx))), { count: 0 });
  assert.ok((await w.run(A, s => w.ontology.getObject(s, human('dan'), 'order:PED-1001', ctx))) instanceof Denied);
  assert.deepEqual(await rows("SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id = $1 AND type_id = 'order' AND lifecycle = 'live'", [A]), [{ n: 7 }], 'the lines continue; the hider is the ledger');
  // Tenant B hasn't been touched.
  assert.equal(objectsOf(await found('bia', undefined, B)).length, 8);
  // (e) Repealed rule: new version of the rule with an end in the past; the search no longer shows, without waiting for the index.
  assert.deepEqual(objectsOf(await found('cid')), ['customer:C-001', 'customer:C-002', 'customer:C-003', 'customer:C-004']);
  await w.rule(A, { policyId: 'cid-customer-read', subject: { kind: 'human', id: 'cid' }, resource: { kind: 'object-type', id: 'customer' }, operations: ['read'], allowedColumns: ['customerId'], expiresAt: new Date(Date.now() - 1000) });
  assert.deepEqual(await found('cid'), []);
  // The modeler, with its own rule, keeps seeing the guy.
  const modelerItems = (await w.run(A, tx => w.search.query(tx, modeler(), {}, ctx))).items.map(item => `${item.resource.kind}/${item.resource.id}`);
  assert.ok(modelerItems.includes('object-type/customer'));
});

test('the search does not read the ontology: without the recorded live conference no object appears (closed failure), and the door of the owner answers only for the living', async () => {
  const { createSearchService } = await import('@datacube/search');
  const bare = createSearchService({ cursorKey: w.cursorKey, policyVersionKey: w.policyKey });
  const items = (await w.run(B, s => bare.query(s, human('bia', B), {}, ctx))).items.map(item => `${item.resource.kind}/${item.resource.id}`);
  assert.deepEqual(items, ['object-type/order'], 'the type appears (resource rule itself); the objects do not');
  assert.deepEqual([...await w.run(B, s => w.ontology.liveObjects(s, WS, []))], []);
  const live = await w.run(B, s => w.ontology.liveObjects(s, WS, ['order:PED-1001', 'order:PED-9999', 'customer:C-001']));
  assert.deepEqual([...live].sort(), ['customer:C-001', 'order:PED-1001']);
});
