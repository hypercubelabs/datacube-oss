import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorld, A, WS, ctx, human } from './world.ts';
import type { World } from './world.ts';
import { createSearchService } from '@datacube/search';

let w: World;
before(async () => { w = await buildWorld(); });
after(async () => w.close());

test('catalog rebuild restores assets and is idempotent without zooming ACL', async () => {
  const dataset = await w.asset(A, 'dataset', 'Pedidos antigos');
  const admin = human('admin', A, ['admins']);
  const table = { catalog: 'workspace', schema: 'default', table: 'pedidos_antigos' };
  await w.commit(A, dataset.ref.id, { expected: null, next: 'rebuild-snapshot' });
  await w.run(A, async s => {
    await w.catalog.ensureDefaultNamespaces(s, WS, { principal: admin.principal, requestId: ctx.requestId });
    await w.catalog.registerTable(s, WS, { ...table, datasetId: dataset.ref.id, createdBy: 'admin', now: w.clock.current });
  });
  // The new version of the dataset should update the projection of the already named table without moveTable.
  w.clock.current = new Date(w.clock.current.getTime() + 1_000);
  await w.commit(A, dataset.ref.id, { expected: 'rebuild-snapshot', next: 'rebuild-snapshot-2' });
  const tableProjection = await w.run(A, async s => (await s.query<{resource_version:string;source_revision:number;source_updated_at:Date}>(
    'SELECT resource_version,source_revision,source_updated_at FROM fundacao.search_index WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4',
    [A, WS, 'table', 'workspace.default.pedidos_antigos'],
  )).rows[0]);
  assert.deepEqual(tableProjection && { version: tableProjection.resource_version, revision: Number(tableProjection.source_revision), updatedAt: tableProjection.source_updated_at.toISOString() }, {
    version: 'r3', revision: 3, updatedAt: w.clock.current.toISOString(),
  });
  await w.run(A, s => s.query('DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND workspace_id=$2', [A, WS]));
  const first = await w.run(A, s => w.catalog.rebuildSearchIndex(s, WS));
  const indexed = await w.run(A, async s => (await s.query<{resource_kind:string;resource_id:string}>('SELECT resource_kind,resource_id FROM fundacao.search_index WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY resource_kind,resource_id',[A,WS])).rows);
  const second = await w.run(A, s => w.catalog.rebuildSearchIndex(s, WS));
  assert.ok(first >= 4);
  assert.deepEqual(indexed.map(row => `${row.resource_kind}:${row.resource_id}`).sort(), [
    `catalog:workspace`, `dataset:${dataset.ref.id}`, 'schema:workspace.default', 'table:workspace.default.pedidos_antigos',
  ].sort());
  assert.equal(second, first);
  const search = createSearchService({ cursorKey: w.cursorKey, policyVersionKey: w.policyKey, revalidate: { 'catalog-resource': async (s, i, items) => new Set((await Promise.all(items.map(async item => (await w.catalog.getAsset(s, i, item.id, ctx)).constructor.name === 'Denied' ? null : `${item.kind}\u0000${item.id}`))).filter((v): v is string => v !== null)) } });
  const denied = await w.run(A, s => search.query(s, human('nobody'), { q: 'Pedidos' }, ctx));
  assert.deepEqual(denied.items, []);
});

test('catalog and standard scheme enter the search at birth, without reconstruction, and the repeated warranty does not duplicate', async () => {
  const admin = human('admin', A, ['admins']), ws = 'ws-padrao';
  const indexed = () => w.run(A, async s => (await s.query<{ resource_kind: string; resource_id: string; resource_path: string | null; title: string }>(
    "SELECT resource_kind,resource_id,resource_path,title FROM fundacao.search_index WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind IN ('catalog','schema') ORDER BY resource_kind",
    [A, ws])).rows);
  await w.run(A, s => w.catalog.ensureDefaultNamespaces(s, ws, { principal: admin.principal, requestId: ctx.requestId }));
  const expected = [
    { resource_kind: 'catalog', resource_id: 'workspace', resource_path: '/', title: 'workspace' },
    { resource_kind: 'schema', resource_id: 'workspace.default', resource_path: 'workspace', title: 'default' },
  ];
  assert.deepEqual(await indexed(), expected);
  await w.run(A, s => w.catalog.ensureDefaultNamespaces(s, ws, { principal: admin.principal, requestId: ctx.requestId }));
  assert.deepEqual(await indexed(), expected);
});
