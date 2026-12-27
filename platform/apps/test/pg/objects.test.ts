import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { AppDraftRequest } from '@datacube/contracts-ts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { createAppsService } from '../../src/index.ts';
import type { AppsService } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, human, modeler, datasetIdsOf } from '../../../ontology/test/pg/world.ts';
import type { World } from '../../../ontology/test/pg/world.ts';
import { REGIONS, seedAccess } from '../../../ontology/test/pg/access.ts';
import { fixtureRows, fixtureSchemas } from '@datacube/ontology/fixture';
import { migrationTables } from '../../../db/test/pg/helpers.ts';

let w: World;
let apps: AppsService;
const draft = (title = 'Triagem'): AppDraftRequest => ({ kind: 'operational', title, widgets: [
  { id: 'queue', title: 'Fila', kind: 'object_list', query: { type: { tenantId: A, workspaceId: WS, kind: 'object-type', id: 'order', version: 'current' }, filters: [], select: ['orderId', 'status'], orderBy: [{ property: 'orderId', direction: 'asc' }], cursor: null, limit: 20 } },
  { id: 'freshness', title: 'Atualização', kind: 'freshness', query: { type: { tenantId: A, workspaceId: WS, kind: 'object-type', id: 'order', version: 'current' }, filters: [], select: ['orderId'], orderBy: [{ property: 'orderId', direction: 'asc' }], cursor: null, limit: 20 } },
] });
before(async () => {
  w = await buildWorld();
  await w.seedDatasets(A); await w.seedTypes(A); await w.project(A); await seedAccess(w, A);
  await w.rule(A, { policyId: 'modelers-apps', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] });
  for (const subject of ['ana', 'bia']) await w.rule(A, { policyId: `${subject}-apps`, subject: { kind: 'human', id: subject }, resource: { kind: 'app' }, operations: ['read'] });
  const policy = { versionKey: w.policyKey };
  apps = createAppsService({ catalog: w.catalog, ontology: w.ontology, policy, queries: createQueriesService({ catalog: w.catalog, policy, runs: createRunsService({ policy }) }) });
});
after(async () => { await w?.close(); });
const create = (key: string, title?: string) => w.run(A, async s => unwrap(await apps.create(s, modeler(), draft(title), key, ctx)));
const read = (id: string, who: string, widget = 'queue', cursor: string | null = null, limit = 2) => w.run(A, async s => unwrap(await apps.readWidget(s, human(who), id, widget, { version: 'published', cursor, limit, resultId: null }, ctx)));

test('queue, count and freshness use only authorized objects and current revision; preserved publication when editing', async () => {
  const app = await create('triage'); const id = app.application.ref.id;
  const published = await w.run(A, async s => unwrap(await apps.publish(s, modeler(), id, 1, 'publish', ctx)));
  let page = await read(id, 'ana');
  assert.ok(page.kind === 'object_list');
  assert.equal(page.count, REGIONS.BR.length); assert.equal(page.items.length, 2); assert.ok(page.nextCursor);
  const ids: string[] = [];
  while (true) {
    assert.ok(page.kind === 'object_list');
    ids.push(...page.items.map(item => item.object.objectId.replace(/^order:/, '')));
    assert.ok(page.items.every(item => !('amount' in item.properties)));
    if (!page.nextCursor) break;
    page = await read(id, 'ana', 'queue', page.nextCursor);
  }
  assert.deepEqual(ids, REGIONS.BR);
  const full = await read(id, 'bia', 'queue', null, 100); assert.ok(full.kind === 'object_list');
  assert.equal(full.count, REGIONS.BR.length + REGIONS.AR.length + REGIONS.CL.length);
  const first = await read(id, 'ana', 'freshness', null, 100); assert.ok(first.kind === 'freshness');
  assert.ok(first.items.every(item => item.state === 'fresh'));
  const before = first.items[0]!.object.revision;
  const revisedRows = fixtureRows().orders;
  revisedRows[0]![fixtureSchemas.orders.columns.findIndex(column => column.name === 'status')] = { type: 'string', value: 'reviewed' };
  await w.commit(A, datasetIdsOf(A).orders, { expected: 's1', next: 's2', rows: revisedRows, schema: fixtureSchemas.orders });
  const stale = await read(id, 'ana', 'freshness', null, 100); assert.ok(stale.kind === 'freshness');
  assert.ok(stale.items.every(item => item.state === 'stale'));
  await w.project(A);
  const fresh = await read(id, 'ana', 'freshness', null, 100); assert.ok(fresh.kind === 'freshness');
  assert.ok(fresh.items.every(item => item.state === 'fresh')); assert.ok(fresh.items[0]!.object.revision > before);
  await w.run(A, s => apps.edit(s, modeler(), id, draft('Rascunho alterado'), 2, 'edit', ctx));
  assert.equal((await w.run(A, async s => unwrap(await w.catalog.getAsset(s, modeler(), id, ctx)))).name, 'Rascunho alterado');
  const search = await w.run(A, s => w.search.query(s, human('ana'), { q: 'Rascunho alterado' }, ctx));
  assert.ok(search.items.some(item => item.resource.id === id));
  assert.deepEqual(await w.run(A, async s => unwrap(await apps.get(s, modeler(), id, 'v1', ctx))), published);
  assert.equal((await w.run(A, async s => unwrap(await apps.get(s, modeler(), id, 'draft', ctx)))).application.title, 'Rascunho alterado');
  await assert.rejects(w.run(A, s => apps.edit(s, modeler(), id, draft(), 1, 'stale-edit', ctx)), (e: unknown) => e instanceof Refusal && e.code === 'revision_conflict');
});

test('Flat list authorizes before page; cursor of someone else and deleted app are refused', async () => {
  const a = await create('page-a'); const b = await create('page-b');
  const page = await w.run(A, s => apps.list(s, human('ana'), { limit: 1 }, ctx));
  assert.deepEqual(Object.keys(page).sort(), ['items', 'nextCursor']); assert.equal(page.items.length, 1); assert.ok(page.nextCursor);
  await assert.rejects(w.run(A, s => apps.list(s, human('bia'), { limit: 1, cursor: page.nextCursor! }, ctx)), Refusal);
  assert.deepEqual(await w.run(A, s => apps.list(s, human('nobody'), {}, ctx)), { items: [], nextCursor: null });
  assert.ok(await w.run(B, s => apps.get(s, human('ana', B), a.application.ref.id, 'draft', ctx)) instanceof Denied);
  assert.equal((await w.run(B, s => s.query('SELECT * FROM aplicacoes.applications'))).rowCount, 0);
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES ($1,$2,'app',$3,'user_request')", [A, WS, b.application.ref.id]);
  assert.ok(await w.run(A, s => apps.get(s, human('ana'), b.application.ref.id, 'draft', ctx)) instanceof Denied);
  assert.ok(await w.run(A, s => apps.create(s, modeler(), draft(), 'page-b', ctx)) instanceof Denied);
  const restored = await w.run(A, s => apps.list(s, human('ana'), {}, ctx));
  assert.ok(!restored.items.some(item => item.ref.id === b.application.ref.id));
});

test('internal binding and reference of other tenant refused; FORCE RLS and immutability in database', async () => {
  const internal = draft(); (internal.widgets[0] as unknown as { query: { type: { kind: string } } }).query.type.kind = 'table';
  await assert.rejects(w.run(A, s => apps.create(s, modeler(), internal, 'bad-table', ctx)), Refusal);
  const foreign = draft(); (foreign.widgets[0] as unknown as { query: { type: { tenantId: string } } }).query.type.tenantId = B;
  await assert.rejects(w.run(A, s => apps.create(s, modeler(), foreign, 'bad-tenant', ctx)), Refusal);
  const flags = await w.testDb.admin.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='aplicacoes' AND c.relkind='r'");
  // All schema tables declared in migrations (credentials, maps and layouts entered later), always with FORCE RLS.
  assert.deepEqual(flags.rows.map(row => row.relname).sort(), migrationTables('aplicacoes')); assert.ok(flags.rows.every(row => row.relrowsecurity && row.relforcerowsecurity));
  const { rows } = await w.testDb.admin.query("SELECT app_id FROM aplicacoes.application_versions LIMIT 1");
  await assert.rejects(w.testDb.admin.query("UPDATE aplicacoes.application_versions SET document='{}' WHERE app_id=$1", [rows[0]!.app_id]), (e: any) => e.code === '23514');
  const revoked = await create('revoked-replay');
  await w.rule(A, { policyId: 'modelers-apps', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'app' }, operations: ['create'] });
  await w.rule(A, { policyId: `owner-read-app-${revoked.application.ref.id}`, subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'app', id: revoked.application.ref.id }, operations: ['read'], expiresAt: new Date(0) });
  assert.ok(await w.run(A, s => apps.create(s, modeler(), draft(), 'revoked-replay', ctx)) instanceof Denied);
});
