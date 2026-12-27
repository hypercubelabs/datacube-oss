// DAT-91: the data policy is applied to input before DuckDB aggregates;
// the same result reaches a widget by real Fastify routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createIdentityService } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createDataPoliciesService, unwrap } from '@datacube/catalog';
import { createSearchService } from '@datacube/search';
import { createOntologyService } from '@datacube/ontology';
import { digest } from '@datacube/contracts-ts';
import { adminContext } from '@datacube/runs/testing';
import { buildApp, modules } from '../../../api/src/index.ts';
import { compileMetricSql } from '../../src/metric-compiler.ts';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema, worker } from './world.ts';
import { duck } from './duckdb-real.ts';

const int = (value: number) => ({ type: 'integer' as const, value: String(value) });
const text = (value: string) => ({ type: 'string' as const, value });
const decimal = (value: string) => ({ type: 'decimal' as const, value });

test('widget: line filter and mask feed MEASURE before DuckDB and do not cross identities', { timeout: 60_000 }, async () => {
  const w = await buildWorld(); const idp = await TestIdp.start();
  const ontology = createOntologyService({ cursorKey: randomBytes(32), catalog: w.catalog, policy: { versionKey: w.policyKey } });
  const api = buildApp({ modules, context: { readiness: [], db: w.app, runs: w.runs.runs, security: {
    identity: createIdentityService({ config: idp.config() }), catalog: w.catalog,
    policy: { versionKey: w.policyKey, now: () => w.clock.current }, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: w.policyKey }), ontology,
  } } });
  try {
    await api.ready();
    const admin = adminContext(A, WS), owner = identityOf(A, 'admin', { groups: ['admins'] }), ana = identityOf(A, 'ana'), bia = identityOf(A, 'bia', { groups: [] });
    const dataset = await w.dataset(A, 'PedidosMetricWidget', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, async s => {
      await w.catalog.ensureDefaultNamespaces(s, WS, { principal: admin.actor, requestId: 'metric-widget-ns' });
      await w.catalog.registerTable(s, WS, { catalog: 'workspace', schema: 'default', table: 'pedidos_metric_widget', datasetId: dataset.id, createdBy: 'system-installer', now: w.clock.current });
      await publishPolicy(s, admin, { policyId: 'metrics-widget', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'metric_view' }, operations: ['create', 'read', 'write'], allowedColumns: [] });
      await publishPolicy(s, admin, { policyId: 'apps-widget', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'], allowedColumns: [] });
      const policies = createDataPoliciesService({ policy: { versionKey: w.policyKey } });
      await policies.save(s, owner, null, { name: 'somente-br', type: 'row_filter', securable: `dataset:${dataset.id}`, expression: "region = 'BR'", toPrincipals: ['ana'] }, null, 'metric-widget-row', ctx);
      await policies.save(s, owner, null, { name: 'oculta-valor', type: 'column_mask', securable: `dataset:${dataset.id}`, expression: 'NULL', columns: ['amount'], toPrincipals: ['ana'] }, null, 'metric-widget-mask', ctx);
    });
    const anaToken = await idp.token({ sub: 'ana', tenant: A, workspace: WS, scope: 'datacube.read' });
    const biaToken = await idp.token({ sub: 'bia', tenant: A, workspace: WS, scope: 'datacube.read' });
    const call = (method: string, url: string, token: string, payload?: unknown, headers: Record<string,string> = {}) => api.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
    const metricBody = { metricId: 'sales_widget', name: 'workspace.default.sales_widget', definition: { version: '0.1', source: 'workspace.default.pedidos_metric_widget', dimensions: [], measures: [{ name: 'total_amount', expr: 'SUM(amount)' }, { name: 'orders_count', expr: 'COUNT(id)' }] } };
    const created = await call('POST', '/v1/metric-views', anaToken, metricBody, { 'idempotency-key': 'metric-widget-create' });
    assert.equal(created.statusCode, 201, created.body);
    const published = await call('POST', '/v1/metric-views/sales_widget/publish', anaToken, undefined, { 'idempotency-key': 'metric-widget-publish', 'if-match': '"1"' });
    assert.equal(published.statusCode, 201, published.body);

    // Real physical result in PostgreSQL; Catalog applies RLS/mascara before the worker receives the lines.
    const raw = await w.app.withTenant(A, async s => unwrap(await w.catalog.storeResult(s, owner, { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'metric-widget-source', version: '1' }, snapshot: dataset.snapshot, schema: ordersSchema, rows: [[int(1), text('BR'), decimal('10.00'), text('x')], [int(2), text('AR'), decimal('20.00'), text('y')], [int(3), text('BR'), decimal('30.00'), text('z')]] }, ctx)));
    const secured = await w.app.withTenant(A, async s => unwrap(await w.catalog.readResult(s, ana, raw.resultId, { limit: 10 }, ctx)));
    assert.deepEqual(secured.rows.map(row => row[1]!.value), ['BR', 'BR']);
    assert.ok(secured.rows.every(row => row[2]!.type === 'null'), 'mask reaches the executioner');
    // Since DAT-91 MEASURE(m) without alias turns the column `measure(m)` (parity with reference); the widget maps columns by name, then the query aliases.
    const compiled = await w.app.withTenant(A, s => compileMetricSql(s, ana, w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT MEASURE(total_amount) AS total_amount, MEASURE(orders_count) AS orders_count FROM workspace.default.sales_widget', ctx));
    assert.ok(compiled, 'MEASURE must compile the published definition');
    const job = { v: 1, source: compiled.sql, entrypoint: 'query', parameters: {}, secrets: {}, limits: { cpuSeconds: 5, outputBytes: 1048576, fileBytes: 1048576, memoryBytes: 134217728, threads: 1, maxRows: 100 }, inputs: { [dataset.id]: { schema: secured.schema, rows: secured.rows } } };
    const output = await duck(job) as { ok: boolean; result: { columns: unknown[]; rows: string[][] } };
    assert.equal(output.ok, true); assert.deepEqual(output.result.rows, [[null, '2']], 'SUM sees NULL masked; COUNT sees only BR');
    const biaRead = await w.app.withTenant(A, s => w.catalog.readResult(s, bia, raw.resultId, { limit: 10 }, ctx));
    assert.equal((biaRead as any).refusal?.status, 404, 'other identity does not receive dataset or values');

    // The dashboard uses semantic query; execution is admitted and read by the actual public routes.
    const saved = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'sales-widget-query', sql: 'SELECT MEASURE(total_amount) AS total_amount, MEASURE(orders_count) AS orders_count FROM workspace.default.sales_widget', dialect: 'duckdb', parameters: null }, 'metric-widget-query', ctx)));
    const dashboardBody = { title: 'Métricas protegidas', pages: [{ id: 'overview', title: 'Visão', widgets: [{ id: 'metric', title: 'Total', kind: 'table', query: saved.ref, mapping: { columns: ['total_amount', 'orders_count'] } }] }] };
    const dashboardCreated = await call('POST', '/v1/dashboards', anaToken, dashboardBody, { 'idempotency-key': 'metric-widget-dashboard' }); assert.equal(dashboardCreated.statusCode, 201, dashboardCreated.body);
    const dashboardId = dashboardCreated.json().application.ref.id;
    const dashboardPublished = await call('POST', `/v1/dashboards/${dashboardId}/publish`, anaToken, undefined, { 'idempotency-key': 'metric-widget-dashboard-publish', 'if-match': '"1"' }); assert.equal(dashboardPublished.statusCode, 201, dashboardPublished.body);
    const runBody = { version: 'published', parameters: {}, inputs: [dataset.snapshot], budget: { cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 } };
    const runHeaders = { 'idempotency-key': 'metric-widget-run', 'if-match': '"2"' };
    const run = await call('POST', `/v1/dashboards/${dashboardId}/widgets/metric/runs`, anaToken, runBody, runHeaders); assert.equal(run.statusCode, 201, run.body);
    const claim = (await w.runs.claim(A, worker))!; assert.equal(claim.run.ref.id, run.json().run.ref.id);
    await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
    const attachment = { columns: output.result.columns, rows: output.result.rows };
    const hash = digest(attachment); await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, claim.run.ref.id, { dataset: { ...claim.run.ref, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: hash, runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: 'metric-widget-commit', validatedOutputDigest: hash }, { key: 'metric-widget-commit', requestId: 'metric-widget-commit', attachment }));
    const widgetBody = { version: 'published', resultId: claim.run.ref.id, cursor: null, limit: 10 };
    const widget = await call('POST', `/v1/dashboards/${dashboardId}/widgets/metric:read`, anaToken, widgetBody);
    assert.equal(widget.statusCode, 200, widget.body); assert.deepEqual(widget.json().items.map((row: any[]) => row.map(cell => cell.value)), [[null, '2']]);
    const history = await call('GET', '/v1/query-history', anaToken);
    assert.equal(history.statusCode, 200, history.body);
    const item = history.json().items.find((entry: any) => entry.run.id === claim.run.ref.id);
    assert.ok(item, 'the built-in artifact does not hide the run of the Query History');
    assert.equal(item.query.id, saved.ref.id);
    assert.ok(item.sql.includes('MEASURE('), 'the history keeps the original SQL query');
    const deniedWidget = await call('POST', `/v1/dashboards/${dashboardId}/widgets/metric:read`, biaToken, widgetBody);
    assert.equal(deniedWidget.statusCode, 404);
    await w.app.withTenant(A, s => publishPolicy(s, admin, { policyId: 'metrics-widget', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'metric_view' }, operations: ['read'], allowedColumns: [], expiresAt: new Date(0) }));
    const replayAfterRevocation = await call('POST', `/v1/dashboards/${dashboardId}/widgets/metric/runs`, anaToken, runBody, runHeaders);
    assert.equal(replayAfterRevocation.statusCode, 404, replayAfterRevocation.body);
    const readAfterRevocation = await call('POST', `/v1/dashboards/${dashboardId}/widgets/metric:read`, anaToken, widgetBody);
    assert.equal(readAfterRevocation.statusCode, 404, readAfterRevocation.body);
  } finally { await api.close(); await idp.stop(); await w.close(); }
});
