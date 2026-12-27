// DAT-248 (GOV-01): types that exist in Datacube and were not in the search index. Git folders (the folder linked to a repository, marked by the owner at the
// time of the search) and Metric views (indexed when creating, changing and removing; the owner port gives the rule of metric view and reading of the
// source tables, like GET). Anyone who does not read does not find; another tenant does not find; index reconstruction returns live metric views.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { rebuildSearchWorkspace } from '../../src/search-rebuild.ts';
import { dat100World, A, B, WS } from './dat100-world.ts';

const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

type Found = { kind: string; title: string; resource: { id: string; kind: string } };

test('search: Git folders and Metric views with their own type, only for those who read, and out of the index when removing', async () => {
  const w = await dat100World(), ana = identityOf(A, 'ana', { groups: [] }), ctx = { requestId: 'r3a-types' };
  const search = async (query: string, who = 'ana', tenant = A) => {
    const r = await w.call('GET', '/v1/search?' + query, undefined, who, {}, tenant);
    assert.equal(r.statusCode, 200, r.body);
    return r.json().items as Found[];
  };
  try {
    // Git folder: a Ana Home folder linked to a repository; another common folder with similar name.
    const make = async (name: string) => { const r = await w.call('POST', '/v1/folders', { parent: { tenantId: A, workspaceId: WS, kind: 'folder', id: w.home, version: 'r1' }, name }); assert.equal(r.statusCode, 201, r.body); return r.json().ref.id as string; };
    const repo = await make('Orbita repo'), plain = await make('Orbita notas');
    await w.app.withTenant(A, s => s.query("INSERT INTO fundacao.git_folders (tenant_id,workspace_id,folder_id,url,provider,branch,created_by) VALUES ($1,$2,$3,'https://github.com/example/orbita','gitHub','main','ana')", [A, WS, repo]));
    const all = await search('q=Orbita&mode=prefix');
    assert.deepEqual(all.filter(i => [repo, plain].includes(i.resource.id)).map(i => [i.resource.id, i.kind, i.resource.kind]).sort(), [[repo, 'git-folder', 'folder'], [plain, 'folder', 'folder']].sort());
    assert.deepEqual((await search('q=Orbita&mode=prefix&types=git-folder')).map(i => i.resource.id), [repo], 'Git folders only brings the folder linked to the repository');
    assert.ok(!(await search('q=Orbita&mode=prefix&types=folder')).some(i => i.resource.id === repo), 'Folders does not bring Git folder');
    assert.ok((await search('q=Orbita&mode=prefix&types=folder')).some(i => i.resource.id === plain));
    assert.deepEqual(await search('q=Orbita&mode=prefix&types=git-folder', 'bob'), [], 'without folder reading, Git folder does not appear');
    assert.deepEqual(await search('q=Orbita&mode=prefix&types=git-folder', 'ana', B), [], 'another tenant doesn\'t think');

    // Metric view over mv.data.orders (the table reads only the id column; see dat100-world).
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'mv' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/mv/schemas', { name: 'data' })).statusCode, 201);
    const created = await w.call('POST', '/v1/assets', { kind: 'dataset', name: 'MV orders', parent: null, classification: 'internal' }); assert.equal(created.statusCode, 201, created.body);
    const datasetId = created.json().ref.id;
    unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, ana, { commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'mv-orders', metadataDigest: digest('meta'), runId: 'import-mv', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'import-mv', validatedOutputDigest: digest('output') }, schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'binding-mv', version: '1' } }, ctx)));
    await w.app.withTenant(A, async s => {
      await w.catalog.registerTable(s, WS, { catalog: 'mv', schema: 'data', table: 'orders', datasetId, createdBy: 'ana', now: new Date() });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-metric-views', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'metric_view' }, operations: ['create', 'read', 'write'], allowedColumns: [] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-metric-views', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'metric_view' }, operations: ['read'], allowedColumns: [] });
    });
    const body = { metricId: 'orbita_orders', name: 'Orbita orders', definition: { version: '0.1', source: 'mv.data.orders', dimensions: [], measures: [{ name: 'orders_count', expr: 'COUNT(id)' }] } };
    let r = await w.call('POST', '/v1/metric-views', body); assert.equal(r.statusCode, 201, r.body);
    let found = await search('q=Orbita&mode=prefix&types=metric_view');
    assert.deepEqual(found.map(i => [i.kind, i.title, i.resource.id]), [['metric_view', 'Orbita orders', 'orbita_orders']]);
    assert.ok(!(await search('q=Orbita&mode=prefix&types=folder')).some(i => i.resource.kind === 'metric_view'), 'other filter does not bring the metric view');
    // bob has the rule of metric view, but does not read the source table: GET answers 404 and the search does not show it.
    assert.equal((await w.call('GET', '/v1/metric-views/orbita_orders', undefined, 'bob')).statusCode, 404);
    assert.deepEqual(await search('q=Orbita&mode=prefix&types=metric_view', 'bob'), []);
    assert.deepEqual(await search('q=Orbita&mode=prefix&types=metric_view', 'admin'), [], 'admin without metric view rule does not think');
    assert.deepEqual(await search('q=Orbita&mode=prefix&types=metric_view', 'ana', B), [], 'another tenant doesn\'t think');

    // Rename updates the index; remove strip from the index.
    r = await w.call('PUT', '/v1/metric-views/orbita_orders', { ...body, name: 'Orbita pedidos' }, 'ana', { 'if-match': '"1"' }); assert.equal(r.statusCode, 200, r.body);
    found = await search('q=pedidos&mode=prefix&types=metric_view');
    assert.deepEqual(found.map(i => i.title), ['Orbita pedidos']);
    assert.deepEqual(await search('q=orders&mode=prefix&types=metric_view'), []);

    // The index reconstruction returns the live metric view (which existed before DAT-248 enters like this).
    await w.app.withTenant(A, async s => {
      assert.equal((await s.query("DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind='metric_view'", [A])).rowCount, 1);
      assert.equal((await rebuildSearchWorkspace(s, WS, w.catalog)).metricViews, 1);
    });
    assert.deepEqual((await search('q=pedidos&mode=prefix&types=metric_view')).map(i => i.resource.id), ['orbita_orders']);

    r = await w.call('DELETE', '/v1/metric-views/orbita_orders', undefined, 'ana', { 'if-match': '"2"' }); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(await search('q=Orbita&mode=prefix&types=metric_view'), []);
    assert.equal((await w.app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind='metric_view'", [A]))).rowCount, 0, 'withdrawal exits the index');
  } finally { await w.close(); }
});
