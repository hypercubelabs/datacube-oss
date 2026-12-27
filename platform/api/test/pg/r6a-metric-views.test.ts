// DAT-248 (R6A): Metric view editor saves to the server. YAML of the reference is saved as it came and turns the definition that the engine query
// (MEASURE); which the engine does not run returns with motive; the trash is only from owner and Restore returns the same name.
// No metric view rule, no reading of the source table or other owner: 404. The old line (without YAML) shows the generated YAML.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { compileMetricSql } from '@datacube/queries';
import { adminContext } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { dat100World, A, WS } from './dat100-world.ts';

const yaml = `version: 1.1
comment: Pedidos por região
source: mv.data.orders
filter: amount > 0
fields:
  - name: region
    expr: region
    display_name: Região
measures:
  - name: total
    expr: SUM(amount)
  - name: pedidos
    expr: COUNT(id)
`;

test('metric view by YAML: record, publish, query with MEASURE, refuses what the engine does not run and uses the owner\'s trash', async () => {
  const w = await dat100World(), ana = identityOf(A, 'ana', { groups: [] }), ctx = { requestId: 'r6a-metric-views' };
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'mv' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/mv/schemas', { name: 'data' })).statusCode, 201);
    const created = await w.call('POST', '/v1/assets', { kind: 'dataset', name: 'MV orders', parent: null, classification: 'internal' }); assert.equal(created.statusCode, 201, created.body);
    const datasetId = created.json().ref.id;
    const columns = [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }, { name: 'amount', type: 'integer', nullable: false }];
    unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, ana, { commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'mv-orders', metadataDigest: digest('meta'), runId: 'import-mv', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'import-mv', validatedOutputDigest: digest('output') }, schema: { schemaVersion: 'v1', columns }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'binding-mv', version: '1' } }, ctx)));
    await w.app.withTenant(A, async s => {
      await w.catalog.registerTable(s, WS, { catalog: 'mv', schema: 'data', table: 'orders', datasetId, createdBy: 'ana', now: new Date() });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-orders-columns', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id: datasetId }, operations: ['read'], allowedColumns: ['id', 'region', 'amount'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-metric-views', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'metric_view' }, operations: ['create', 'read', 'write'], allowedColumns: [] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-metric-views', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'metric_view' }, operations: ['create', 'read', 'write'], allowedColumns: [] });
    });

    // Create by YAML: the text returns as it was written, with comment, dates and the derived definition.
    const body = { metricId: 'metric_orders', name: 'mv.data.orders_metrics', yaml };
    let r = await w.call('POST', '/v1/metric-views', body); assert.equal(r.statusCode, 201, r.body);
    let view = r.json();
    assert.equal(view.yaml, yaml);
    assert.equal(view.comment, 'Pedidos por região');
    assert.deepEqual(view.definition, { version: '1.1', source: 'mv.data.orders', filter: 'amount > 0', dimensions: [{ name: 'region', expr: 'region' }], measures: [{ name: 'total', expr: 'SUM(amount)' }, { name: 'pedidos', expr: 'COUNT(id)' }] });
    assert.equal(view.state, 'draft');
    assert.ok(Date.parse(view.createdAt) <= Date.parse(view.updatedAt));
    r = await w.call('POST', '/v1/metric-views/metric_orders/publish', undefined, 'ana', { 'if-match': '"1"' }); assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().publishedVersion, 1);
    // Permissions and activity do not reveal methadata without current access to the source.
    const perms = await w.call('GET', '/v1/permissions/metric_view/metric_orders');
    assert.equal(perms.statusCode, 200, perms.body);
    assert.equal(perms.json().kind, 'metric_view');
    assert.equal((await w.call('GET', '/v1/permissions/metric_view/metric_orders', undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', '/v1/permissions/metric_view/metric_orders', {changes:[{principal:{kind:'human',id:'bob'},level:'SELECT'}]}, 'bob', {'if-match':perms.json().etag})).statusCode, 404);
    let shared = await w.call('PUT', '/v1/permissions/metric_view/metric_orders', {changes:[{principal:{kind:'human',id:'bob'},level:'SELECT'}]}, 'ana', {'if-match':perms.json().etag});
    assert.equal(shared.statusCode, 200, shared.body);
    const grant = shared.json().grants.find((g: {policyId:string;principal:{id:string};level:string}) => g.policyId.startsWith('share-') && g.principal.id === 'bob' && g.level === 'SELECT');
    assert.ok(grant);
    assert.equal((await w.call('GET', '/v1/metric-views/metric_orders', undefined, 'bob')).statusCode, 404, 'SELECT na metric view não empresta leitura da fonte');
    shared = await w.call('PUT', '/v1/permissions/metric_view/metric_orders', {changes:[{principal:{kind:'human',id:'bob'},level:null,policyId:grant.policyId}]}, 'ana', {'if-match':shared.json().etag});
    assert.equal(shared.statusCode, 200, shared.body);
    const resource = {tenantId:A,workspaceId:WS,kind:'metric_view',id:'metric_orders',version:'current'};
    r = await w.call('POST', '/v1/recents', {resource}); assert.equal(r.statusCode, 201, r.body);
    r = await w.call('PUT', '/v1/favorites/metric_view/metric_orders'); assert.equal(r.statusCode, 200, r.body);
    r = await w.call('GET', '/v1/recents?kind=metric_view'); assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().items[0].name, 'orders_metrics');
    assert.equal(r.json().items[0].favorite, true);
    assert.equal(r.json().items[0].kind, 'metric_view');
    assert.equal((await w.call('PUT', '/v1/favorites/metric_view/metric_orders', undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', '/v1/favorites', undefined, 'bob')).json().items.length, 0);

    // The published version saves your YAML; the query with MEASURE uses the definition that came from YAML.
    r = await w.call('GET', '/v1/metric-views/metric_orders?version=1'); assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().yaml, yaml);
    const compiled = await w.app.withTenant(A, s => compileMetricSql(s, ana, w.catalog, w.policy, 'SELECT region, MEASURE(total) FROM mv.data.orders_metrics GROUP BY ALL', ctx));
    assert.match(compiled?.sql ?? '', /SUM\("source"\."amount"\) AS "measure\(total\)"/);
    assert.match(compiled?.sql ?? '', /WHERE \("source"\."amount" > 0\)/);

    // What the engine does not run: 422 with motive and nothing recorded; YAML malformed: 400 with line; yaml and definition together: 400.
    for (const [extra, field] of [['materialization:\n  mode: relaxed\n', 'body.yaml.materialization']] as const) {
      r = await w.call('PUT', '/v1/metric-views/metric_orders', { ...body, yaml: yaml + extra }, 'ana', { 'if-match': '"2"' });
      assert.equal(r.statusCode, 422, r.body);
      assert.equal(r.json().details[0].field, field);
      assert.match(r.json().message, /Datacube engine/);
    }
    r = await w.call('POST', '/v1/metric-views', { ...body, metricId: 'metric_bad', yaml: 'version: 1.1\nsource: [a\n' }); assert.equal(r.statusCode, 400, r.body);
    assert.match(r.json().message, /line 2/);
    r = await w.call('POST', '/v1/metric-views', { ...body, metricId: 'metric_both', definition: view.definition }); assert.equal(r.statusCode, 400, r.body);
    // Column that does not exist (or that does not read): 404 with motive, without saying which one.
    r = await w.call('POST', '/v1/metric-views', { ...body, metricId: 'metric_typo', name: 'mv.data.typo', yaml: yaml.replace('SUM(amount)', 'SUM(amout)') }); assert.equal(r.statusCode, 404, r.body);
    assert.match(r.json().message, /does not exist or you cannot read it/);

    // Edit by YAML with If-Match; another person does not edit or view (bob does not read the source table).
    const edited = yaml.replace('comment: Pedidos por região', 'comment: Pedidos e receita');
    r = await w.call('PUT', '/v1/metric-views/metric_orders', { ...body, yaml: edited }, 'ana', { 'if-match': '"2"' }); assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().comment, 'Pedidos e receita');
    assert.equal(r.json().revision, 3);
    // Name already used: 409 with motive in the field name.
    r = await w.call('POST', '/v1/metric-views', { ...body, metricId: 'metric_same' }); assert.equal(r.statusCode, 409, r.body);
    assert.deepEqual([r.json().details[0].field, r.json().message], ['name', 'Another metric view is already named mv.data.orders_metrics. Choose another name.']);
    assert.equal((await w.call('GET', '/v1/metric-views/metric_orders', undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', '/v1/metric-views/metric_orders', { ...body, yaml: edited }, 'bob', { 'if-match': '"3"' })).statusCode, 404);
    assert.equal((await w.call('POST', '/v1/metric-views', { ...body, metricId: 'metric_bob', name: 'mv.data.bob' }, 'bob')).statusCode, 404, 'bob does not read source table');
    assert.equal((await w.call('POST', '/v1/metric-views', { ...body, metricId: 'metric_admin', name: 'mv.data.admin' }, 'admin')).statusCode, 404, 'without metric view rule');

    // Recycle Bin: DELETE takes it from the list and from the query; only the owner sees it (GET and ?trashed=true) and brings it back with Restore.
    r = await w.call('DELETE', '/v1/metric-views/metric_orders', undefined, 'ana', { 'if-match': '"3"' }); assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().state, 'retired');
    assert.deepEqual((await w.call('GET', '/v1/favorites')).json().items, []);
    assert.deepEqual((await w.call('GET', '/v1/recents?kind=metric_view')).json().items, []);
    assert.equal((await w.call('GET', '/v1/permissions/metric_view/metric_orders')).statusCode, 404);
    assert.deepEqual((await w.call('GET', '/v1/metric-views')).json().items, []);
    assert.deepEqual((await w.call('GET', '/v1/metric-views?trashed=true')).json().items.map((item: { ref: { id: string } }) => item.ref.id), ['metric_orders']);
    assert.deepEqual((await w.call('GET', '/v1/metric-views?trashed=true', undefined, 'bob')).json().items, []);
    assert.equal((await w.call('GET', '/v1/metric-views/metric_orders')).json().state, 'retired');
    assert.equal((await w.call('GET', '/v1/metric-views/metric_orders', undefined, 'bob')).statusCode, 404);
    assert.equal(await w.app.withTenant(A, s => compileMetricSql(s, ana, w.catalog, w.policy, 'SELECT MEASURE(total) FROM mv.data.orders_metrics', ctx)), undefined, 'in the trash is not consulted');
    assert.equal((await w.call('POST', '/v1/metric-views/metric_orders/restore', undefined, 'bob', { 'if-match': '"4"' })).statusCode, 404);
    // Another metric view took the name: Restore refuses with motive; released the name, back published.
    r = await w.call('POST', '/v1/metric-views', { ...body, metricId: 'metric_other' }); assert.equal(r.statusCode, 201, r.body);
    r = await w.call('POST', '/v1/metric-views/metric_orders/restore', undefined, 'ana', { 'if-match': '"4"' }); assert.equal(r.statusCode, 409, r.body);
    assert.match(r.json().message, /already named/);
    assert.equal((await w.call('DELETE', '/v1/metric-views/metric_other', undefined, 'ana', { 'if-match': '"1"' })).statusCode, 200);
    assert.equal((await w.call('POST', '/v1/metric-views/metric_orders/restore', undefined, 'ana', { 'if-match': '"3"' })).statusCode, 409, 'If-Match antigo');
    r = await w.call('POST', '/v1/metric-views/metric_orders/restore', undefined, 'ana', { 'if-match': '"4"' }); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual([r.json().state, r.json().revision, r.json().publishedVersion], ['published', 5, 1]);
    assert.ok(await w.app.withTenant(A, s => compileMetricSql(s, ana, w.catalog, w.policy, 'SELECT MEASURE(total) FROM mv.data.orders_metrics', ctx)));
    assert.equal((await w.call('POST', '/v1/metric-views/metric_orders/restore', undefined, 'ana', { 'if-match': '"5"' })).statusCode, 409, 'out of the trash can');

    // The line before R6A (without YAML) shows the YAML generated from the definition.
    await w.app.withTenant(A, s => s.query("UPDATE transformacao.metric_views SET yaml=NULL, comment=NULL WHERE tenant_id=$1 AND metric_id='metric_orders'", [A]));
    view = (await w.call('GET', '/v1/metric-views/metric_orders')).json();
    assert.match(view.yaml, /^version: "1\.1"\nsource: mv\.data\.orders\n/);
    assert.equal(view.comment, null);
  } finally { await w.close(); }
});
