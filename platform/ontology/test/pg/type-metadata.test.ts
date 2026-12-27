import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A, B, WS, buildWorld, ctx, datasetIdsOf, human, modeler, refusalOf } from './world.ts';
import type { World } from './world.ts';

let w: World;
let group: string;
before(async () => { w = await buildWorld(); await w.seedDatasets(A); });
after(async () => { await w?.close(); });
const request = () => ({ ...fixtureTypes({ tenantId: A, workspaceId: WS }, datasetIdsOf(A)).customer, typeId: 'metadata' });

test('groups: creation autorizada/idempotente, reading and pages restricted to workspace', async () => {
  const body = { name: 'Logística', description: 'Operação' };
  const create = (key: string, who = modeler(), value: unknown = body) => w.run(A, s => w.ontology.createTypeGroup(s, who, value, key, ctx));
  assert.ok(await create('no-create', human('reader')) instanceof Denied);
  const created = unwrap(await create('group'));
  group = created.ref.id;
  assert.deepEqual(unwrap(await create('group')), created);
  assert.equal((await refusalOf(create('group', modeler(), { name: 'Outra' }))).status, 409);
  assert.equal((await refusalOf(create('invalid', modeler(), { name: ' ' }))).status, 400);
  assert.equal((await refusalOf(create('long', modeler(), { name: 'x', description: 'x'.repeat(2001) }))).status, 400);
  assert.deepEqual(unwrap(await w.run(A, s => w.ontology.getTypeGroup(s, human('reader'), group))), created);
  assert.ok(await w.run(B, s => w.ontology.getTypeGroup(s, human('reader', B), group)) instanceof Denied);
  const other = human('reader'); other.principal.workspaceId = 'other-ws';
  assert.ok(await w.run(A, s => w.ontology.getTypeGroup(s, other, group)) instanceof Denied);
  assert.deepEqual((await w.run(A, s => w.ontology.listTypeGroups(s, other, {}))).items, []);
  await create('group2', modeler(), { name: 'Financeiro' });
  const first = await w.run(A, s => w.ontology.listTypeGroups(s, human('reader'), { limit: 1 }));
  assert.equal(first.items.length, 1); assert.ok(first.nextCursor);
  const second = await w.run(A, s => w.ontology.listTypeGroups(s, human('reader'), { limit: 1, cursor: first.nextCursor }));
  assert.equal(second.items.length, 1); assert.equal(second.nextCursor, null);
  assert.notEqual(first.items[0]!.ref.id, second.items[0]!.ref.id);
});

test('type and versions preserve metadata, history and owner grant of a481bc8', async () => {
  // Only create the type without administrative read/colunas; the owner grant gives the reading after creating.
  await w.rule(A, { policyId: 'creator-type', subject: { kind: 'human', id: 'creator' }, resource: { kind: 'object-type' }, operations: ['create'], allowedColumns: [] });
  await w.rule(A, { policyId: 'creator-dataset', subject: { kind: 'human', id: 'creator' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: request().properties.map(p => p.column.name) });
  const creator = human('creator');
  const meta = { displayName: 'Pessoa', pluralName: 'Clientes', description: 'Faturamento', icon: 'users' as const, color: '#ab12CD', groups: [group] };
  const v1 = unwrap(await w.run(A, s => w.ontology.createType(s, creator, { ...request(), ...meta }, 'meta', ctx)));
  for (const [key, value] of Object.entries(meta)) assert.deepEqual(v1[key as keyof typeof v1], value);
  assert.equal((await w.run(A, s => w.ontology.listTypes(s, creator, { q: 'CLIENTES', group }, ctx))).items[0]!.publishedVersion.ref.id, 'metadata');
  assert.equal(unwrap(await w.run(A, s => w.ontology.getType(s, creator, 'metadata', {}, ctx))).publishedVersion.displayName, 'Pessoa');
  // DAT-246: The top search finds the type by the display name (title) and also by the technical name and plural (snippet), with only metadata of the definition.
  const indexed = async () => (await w.testDb.admin.query("SELECT title, snippet FROM fundacao.search_index WHERE tenant_id = $1 AND resource_kind = 'object-type' AND resource_id = 'metadata'", [A])).rows;
  assert.deepEqual(await indexed(), [{ title: 'Pessoa', snippet: 'metadata Clientes' }]);
  for (const [q, mode] of [['Pess', 'prefix'], ['Pessoa', 'fulltext'], ['metadata', 'fulltext'], ['clientes', 'fulltext']] as const) {
    const items = (await w.run(A, s => w.search.query(s, creator, { q, mode }, ctx))).items;
    assert.ok(items.some(item => item.resource.kind === 'object-type' && item.resource.id === 'metadata' && item.name === 'Pessoa'), `${mode} ${q}`);
  }
  // Another modeler publishes v2; the original owner starts reading the new property as well.
  const next = { ...request(), description: 'Nova descrição', properties: [...request().properties, { column: { name: 'note', type: 'string' as const, nullable: true }, owner: 'operational' as const, derivation: null }] };
  const v2 = unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'metadata', next, 1, 'meta-v2', ctx)));
  assert.deepEqual([v2.displayName, v2.pluralName, v2.groups, v2.description], ['Pessoa', 'Clientes', [group], 'Nova descrição']);
  assert.deepEqual(await indexed(), [{ title: 'Pessoa', snippet: 'metadata Clientes' }], 'the new version inherits the name and remains findable by it');
  const detail = unwrap(await w.run(A, s => w.ontology.getType(s, creator, 'metadata', {}, ctx)));
  assert.ok(detail.publishedVersion.properties.some(p => p.column.name === 'note'));
  assert.equal(detail.versions.items.find(v => v.ref.version === 'v1')!.description, 'Faturamento');
  assert.equal((await w.run(A, s => w.ontology.listTypes(s, human('outsider'), { q: 'Nova', group }, ctx))).items.length, 0);
});

test('search filters before pagination and holds q/group on cursor; invalid groups do not create type or version', async () => {
  const meta = { displayName: 'Pessoa', pluralName: 'Clientes', description: 'Nova descrição', groups: [group] };
  await w.createType(A, { ...request(), ...meta, typeId: 'metadata2' });
  for (const q of ['PESSOA', 'LIENTES', 'NOVA DESCRIÇÃO', 'metadata']) {
    const listed = await w.run(A, s => w.ontology.listTypes(s, modeler(), { q, group }, ctx));
    assert.equal(listed.items.length, 2);
  }
  const page = await w.run(A, s => w.ontology.listTypes(s, modeler(), { q: 'Pessoa', group, limit: 1 }, ctx));
  assert.ok(page.nextCursor);
  const next = await w.run(A, s => w.ontology.listTypes(s, modeler(), { q: 'Pessoa', group, limit: 1, cursor: page.nextCursor }, ctx));
  assert.equal(next.items.length, 1); assert.equal(next.nextCursor, null);
  for (const filters of [{ q: 'Clientes', group }, { q: 'Pessoa', group: 'missing' }]) assert.equal((await refusalOf(w.run(A, s => w.ontology.listTypes(s, modeler(), { ...filters, cursor: page.nextCursor }, ctx)))).status, 400);
  assert.deepEqual((await w.run(A, s => w.ontology.listTypes(s, modeler(), { group: 'missing' }, ctx))).items, []);
  const bad = { ...request(), typeId: 'invalid-group', groups: ['missing'] };
  assert.equal((await refusalOf(w.createType(A, bad))).status, 400);
  assert.equal((await refusalOf(w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'metadata', { ...request(), groups: ['missing'] }, 2, 'invalid-v3', ctx)))).status, 400);
  const foreign = unwrap(await w.run(B, s => w.ontology.createTypeGroup(s, modeler(B), { name: 'Outro tenant' }, 'foreign', ctx)));
  assert.equal((await refusalOf(w.createType(A, { ...bad, groups: [foreign.ref.id] }))).status, 400);
});

test('RLS force database including in the owner and refuses direct association to group of other scope', async () => {
  const flags = (await w.testDb.admin.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'ontologia.object_type_groups'::regclass")).rows[0];
  assert.deepEqual(flags, { relrowsecurity: true, relforcerowsecurity: true });
  assert.deepEqual((await w.run(B, s => s.query('SELECT group_id FROM ontologia.object_type_groups WHERE group_id = $1', [group]))).rows, []);
  await assert.rejects(w.run(B, s => s.query("INSERT INTO ontologia.object_type_groups (tenant_id, workspace_id, group_id, name, created_by) VALUES ($1, $2, 'rls-invalid', 'x', 'modeler')", [A, WS])), { code: '42501' });
  const owner = await w.testDb.admin.connect();
  try {
    await owner.query('BEGIN'); await owner.query('SET LOCAL ROLE ontologia_owner');
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [B]);
    assert.deepEqual((await owner.query('SELECT group_id FROM ontologia.object_type_groups WHERE group_id = $1', [group])).rows, []);
    await owner.query('ROLLBACK');
  } finally { owner.release(); }
  await assert.rejects(w.run(A, s => s.query(`INSERT INTO ontologia.object_type_versions
    SELECT tenant_id, workspace_id, 'bad-direct', version_no, jsonb_set(definition, '{groups}', '["missing"]'), definition_digest,
      source_dataset_id, source_snapshot, strategy, policy_version, created_by, created_at
    FROM ontologia.object_type_versions WHERE type_id = 'metadata' AND version_no = 1`)), { code: '23514' });
  await w.run(A, s => s.query("INSERT INTO ontologia.object_type_groups (tenant_id, workspace_id, group_id, name, created_by) VALUES ($1, 'other-ws', 'foreign-workspace', 'x', 'modeler')", [A]));
  assert.equal((await refusalOf(w.createType(A, { ...request(), typeId: 'cross-ws', groups: ['foreign-workspace'] }))).status, 400);
});

test('value formatting (currency) in numerical property: stored in the version and returned in the reading; in text is refused', async () => {
  const base = { ...request(), typeId: 'valor-formatado' };
  const money = { kind: 'currency' as const, currencyCode: 'BRL', notation: 'standard' as const };
  const properties = base.properties.map(p => p.column.name === 'creditLimit' ? { ...p, displayName: 'Limite de crédito', valueFormatting: money } : p);
  await w.createType(A, { ...base, properties });
  const read = unwrap(await w.run(A, s => w.ontology.getType(s, modeler(), 'valor-formatado', {}, ctx))).publishedVersion;
  const limit = read.properties.find(p => p.column.name === 'creditLimit')!;
  assert.deepEqual([limit.displayName, limit.valueFormatting], ['Limite de crédito', money]);
  assert.equal(read.properties.find(p => p.column.name === 'name')!.valueFormatting, undefined);
  const onText = base.properties.map(p => p.column.name === 'name' ? { ...p, valueFormatting: money } : p);
  assert.equal((await refusalOf(w.createType(A, { ...base, typeId: 'valor-em-texto', properties: onText }))).status, 400);
  for (const bad of [{ ...money, currencyCode: 'brl' }, { ...money, notation: 'scientific' }, { kind: 'percent', currencyCode: 'BRL', notation: 'standard' }]) {
    const wrong = base.properties.map(p => p.column.name === 'creditLimit' ? { ...p, valueFormatting: bad } : p);
    assert.equal((await refusalOf(w.createType(A, { ...base, typeId: 'valor-invalido', properties: wrong } as never))).status, 400);
  }
});
