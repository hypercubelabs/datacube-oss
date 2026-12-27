// DAT-103: Data Quality Monitoring by the actual API: enable by schema (MANAGE), scan that opens a run of reading, batch health,
// overview, catalog batch, refusals and the profile monitor. Real PostgreSQL, IdP test, DuckDB engine only registered (without worker).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createCatalogService, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { ensureOwnerRead, publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { createNotificationsService } from '@datacube/notifications';
import { notificationVault } from '@datacube/notifications/vault';
import { createNotificationTransport } from '@datacube/notifications/transport';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { createQueriesService } from '@datacube/queries';
import { createJobScanner, createJobsScheduler } from '@datacube/jobs';
import { buildApp } from '../../src/index.ts';
import { createQualityService } from '../../src/quality/api.ts';
import type { FastifyInstance } from 'fastify';

const A = 'tenant-q';
const WS = 'ws-1';
let testDb: TestDb;
let app: Database;
let idp: TestIdp;
let fastify: FastifyInstance;
let catalog: CatalogService;
let policyKey: Buffer;
const unexpected: unknown[] = [];

before(async () => {
  testDb = await createTestDb();
  app = testDb.openApp(8);
  idp = await TestIdp.start();
  policyKey = randomBytes(32);
  catalog = createCatalogService({ cursorKey: randomBytes(32), policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher() });
  const runs = createRunsService({ policy: { versionKey: policyKey }, config: { tenantMaxPendingRuns: 50 } });
  fastify = buildApp({
    context: { readiness: [], db: app, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policyKey }), policy: { versionKey: policyKey }, catalog }, runs },
    onError: error => unexpected.push(error),
  });
  await app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    const grant = (subjectId: string, groups: string[] = []) => grantMembership(s, { actor: ctx.actor, requestId: 'seed' }, { workspaceId: WS, subjectId, subjectKind: 'human', groups });
    await grant('admin', ['admins', 'admin']);
    await grant('ana', ['readers']);
    await grant('bob');
    await seedDuckdbEngine(s, ctx, WS);
    const rule = (policyId: string, group: string, kind: string, operations: string[], columns?: string[]) =>
      publishPolicy(s, ctx, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(columns ? { allowedColumns: columns } : {}) });
    for (const kind of ['catalog', 'schema', 'connector', 'query']) await rule(`admins-${kind}`, 'admins', kind, ['create', 'read', 'write', 'execute']);
    await rule('admins-dataset', 'admins', 'dataset', ['create', 'read', 'write'], ['id', 'region']);
    await rule('readers-catalog', 'readers', 'catalog', ['read']);
    await rule('readers-schema', 'readers', 'schema', ['read']);
    await rule('readers-dataset', 'readers', 'dataset', ['read'], ['id']);
    await rule('admins-project', 'admin', 'project', ['read', 'create', 'write', 'delete']);
    await publishPolicy(s, ctx, { policyId: 'svc-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'region'] });
  });
});
after(async () => {
  await fastify.close();
  await idp.stop();
  await testDb.drop();
  assert.deepEqual(unexpected, []);
});

let keys = 0;
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token: string, body?: unknown, ifMatch?: string, key?: string) => {
  const response = await fastify.inject({
    method, url,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'idempotency-key': key ?? `q-${++keys}` } : {}), ...(ifMatch ? { 'if-match': ifMatch } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  let parsed: any;
  try { parsed = JSON.parse(response.body); } catch { parsed = undefined; }
  return { status: response.statusCode, body: parsed, headers: response.headers as Record<string, any> };
};
const user = (sub: string) => idp.token({ sub, tenant: A, workspace: WS, scope: 'datacube.read' });
const principal = () => ({
  principal: { tenantId: A, workspaceId: WS, subjectId: 'svc-writer', subjectKind: 'service', groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
}) as never;
const commit = async (datasetId: string, snapshotId: string, expected: string | null) => app.withTenant(A, async s => unwrap(await catalog.commitSnapshot(s, principal(), {
  commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: expected, newSnapshotId: snapshotId, metadataDigest: `sha256:${'1'.repeat(64)}`, runId: `seed-${snapshotId}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `commit-${snapshotId}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
  schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `b-${snapshotId}`, version: 'v1' },
}, { requestId: 'seed' })));
const config = (extra: Record<string, unknown> = {}) => ({ anomalyDetection: true, slices: ['region'], alertsEnabled: false, recipients: [], excludedTables: [], ...extra });
const profile = (extra: Record<string, unknown> = {}) => ({ profileType: 'snapshot', granularities: [], timestampColumn: null, inference: null, schedule: { mode: 'manual', cron: null, timezone: 'UTC' }, failureEmails: [], metricsSchema: 'lake.bronze', assetsDirectory: null, baselineTable: null, slicingExpressions: [], customMetrics: [], ...extra });

test('quality by schema: enable with MANAGE, scan opens run, batch health, overview, batch of the catalog and delete', async () => {
  const admin = await user('admin'), ana = await user('ana'), bob = await user('bob');
  assert.equal((await call('POST', '/v1/catalogs', admin, { name: 'lake' })).status, 201);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'bronze' })).status, 201);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'prata' })).status, 201);
  const connector = await call('POST', '/v1/connectors', admin, { name: 'Vendas', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', destination: { catalog: 'lake', schema: 'bronze', table: 'vendas' },
    file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }, { column: { name: 'region', type: 'string', nullable: false } }] } });
  assert.equal(connector.status, 201);
  const datasetId = (await app.withTenant(A, s => s.query("SELECT dataset_id FROM dados.table_names WHERE table_name = 'vendas'"))).rows[0]!.dataset_id as string;
  await commit(datasetId, 'snap-1', null);

  // No monitor: disabled, revision 0. Those who do not manage schema receive 404 (equal to nonexistent).
  const none = await call('GET', '/v1/data-quality/schemas/lake.bronze', admin);
  assert.equal(none.status, 200);
  assert.equal(none.body.enabled, false);
  assert.equal(none.headers.etag, '"0"');
  assert.equal((await call('PUT', '/v1/data-quality/schemas/lake.bronze', ana, config(), '"0"')).status, 404);
  assert.equal((await call('GET', '/v1/data-quality/schemas/lake.inexistente', admin)).status, 404);

  // Invalid entries: more than three slices; alerts connected without recipient.
  assert.equal((await call('PUT', '/v1/data-quality/schemas/lake.bronze', admin, config({ slices: ['a', 'b', 'c', 'd'] }), '"0"')).status, 400);
  const noRecipient = await call('PUT', '/v1/data-quality/schemas/lake.bronze', admin, config({ alertsEnabled: true }), '"0"');
  assert.equal(noRecipient.status, 400);
  assert.deepEqual(noRecipient.body.details, [{ field: 'recipients', reason: 'required' }]);

  // Enable: 200, review ETag, equal idempotent repetition, old revision is 409.
  const saved = await call('PUT', '/v1/data-quality/schemas/lake.bronze', admin, config(), '"0"', 'enable-1');
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.enabled, true);
  assert.equal(saved.body.revision, 1);
  assert.equal(saved.headers.etag, '"1"');
  assert.deepEqual((await call('PUT', '/v1/data-quality/schemas/lake.bronze', admin, config(), '"0"', 'enable-1')).body, saved.body);
  assert.equal((await call('PUT', '/v1/data-quality/schemas/lake.bronze', admin, config({ slices: [] }), '"0"')).status, 409);

  // Scan read the table by read path: there is a pending run (without worker in this test) and no invented number.
  const scans = (await app.withTenant(A, s => s.query("SELECT state,status,run_id FROM dados.quality_table_scans WHERE table_name = 'vendas'"))).rows;
  assert.equal(scans.length, 1, JSON.stringify(scans));
  assert.equal(scans[0]!.state, 'pending', JSON.stringify((await app.withTenant(A, s => s.query('SELECT status,error FROM dados.quality_table_scans'))).rows));
  assert.ok(scans[0]!.run_id);

  // Lot health: Those who read the table see Training; those who do not read do not see it.
  const body = { tables: ['lake.bronze.vendas'] };
  const health = await call('POST', '/v1/data-quality/health', admin, body);
  assert.equal(health.status, 200);
  assert.equal(health.body.items[0].status, 'training');
  assert.deepEqual((await call('POST', '/v1/data-quality/health', bob, body)).body.items, []);
  assert.equal((await call('POST', '/v1/data-quality/health', admin, { tables: [] })).status, 400);

  // Details, overview and incidents.
  const detail = await call('GET', '/v1/data-quality/tables/lake.bronze.vendas', admin);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.status, 'training');
  assert.equal(detail.body.monitoredBySchema, true);
  assert.equal(detail.body.canEnable, true);
  assert.equal((await call('GET', '/v1/data-quality/tables/lake.bronze.vendas', bob)).status, 404);
  const overview = await call('GET', '/v1/data-quality/overview?catalog=lake', admin);
  assert.equal(overview.status, 200);
  assert.equal(overview.body.monitoredTables, 1);
  assert.equal(overview.body.trainingTables, 1);
  assert.equal(overview.body.healthyPercent, null);
  assert.deepEqual(overview.body.schemas, ['bronze']);
  assert.deepEqual((await call('GET', '/v1/data-quality/incidents?catalog=lake', admin)).body.items, []);
  assert.deepEqual((await call('GET', '/v1/data-quality/incidents/resolved', admin)).body.items, []);
  assert.equal((await call('POST', '/v1/data-quality/incidents/tbl:nao-existe:assign', admin)).status, 404);

  // Catalogue lot: only manageable schemas; a nonexistent schema knocks down the whole batch.
  const listed = await call('GET', '/v1/data-quality/catalogs/lake/schemas', admin);
  assert.deepEqual(listed.body.items.map((i: any) => [i.schema, i.enabled]), [['bronze', true], ['prata', false]]);
  assert.deepEqual((await call('GET', '/v1/data-quality/catalogs/lake/schemas', ana)).body.items, []);
  assert.equal((await call('PUT', '/v1/data-quality/catalogs/lake/schemas', admin, { schemas: ['prata', 'fantasma'], config: config() })).status, 404);
  assert.equal((await call('GET', '/v1/data-quality/schemas/lake.prata', admin)).body.enabled, false);
  const batch = await call('PUT', '/v1/data-quality/catalogs/lake/schemas', admin, { schemas: ['prata'], config: config({ slices: [] }) });
  assert.equal(batch.status, 200);
  assert.equal(batch.body.items[0].enabled, true);

  // Profile monitor: Create full monitor, GET, manual refresh, metrics (empty until the worker runs) and removal with If-Match.
  assert.equal((await call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor', ana, profile())).status, 404);
  assert.equal((await call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, profile({ profileType: 'time_series', granularities: ['1 day'] }))).status, 400);
  assert.equal((await call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, profile({ schedule: { mode: 'manual', cron: null, timezone: 'Marte/Fobos' } }))).status, 400);
  assert.equal((await call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, profile({ metricsSchema: 'lake.nao_existe' }))).status, 400);
  assert.equal((await app.withTenant(A, s => s.query("SELECT 1 FROM dados.quality_profile_monitors"))).rowCount, 0, 'refusal doesn\'t leave monitor half');
  const created = await call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, profile({ schedule: { mode: 'scheduled', cron: '0 9 * * *', timezone: 'America/Sao_Paulo' }, customMetrics: [{ name: 'regioes', type: 'aggregate', inputColumns: ['region'], outputType: 'double', definition: 'count(distinct `{{input_column}}`)' }] }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.lastRefresh.trigger, 'create');
  assert.equal(created.body.lastRefresh.state, 'pending');
  assert.equal(created.body.cdfWarning, false);
  assert.match(created.body.nextRefreshAt, /T12:00:00.000Z$/, '09:00 in São Paulo (UTC-3) is 12:00 UTC');
  assert.equal(created.body.profileMetricsTable, null, 'still no commit: table is real but only appears published after first commit');
  const metricTables = (await app.withTenant(A, s => s.query("SELECT table_name FROM dados.table_names WHERE table_name LIKE 'vendas%metrics' ORDER BY 1"))).rows.map((r: any) => r.table_name);
  assert.deepEqual(metricTables, ['vendas_drift_metrics', 'vendas_profile_metrics']);
  assert.equal((await call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, profile())).status, 409, 'monitor already exists');
  assert.equal((await call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor/refreshes', admin)).status, 409, 'There\'s a freshness in progress');
  assert.equal((await call('GET', '/v1/data-quality/tables/lake.bronze.vendas/monitor/refreshes', admin)).body.items.length, 1);
  assert.deepEqual((await call('GET', '/v1/data-quality/tables/lake.bronze.vendas/monitor/metrics?kind=drift', admin)).body.items, []);
  assert.equal((await call('GET', '/v1/data-quality/tables/lake.bronze.vendas', admin)).body.profile.tableId, created.body.tableId);
  assert.equal((await call('DELETE', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, undefined, '"9"')).status, 409);
  assert.equal((await call('DELETE', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, undefined, '"1"')).status, 204);

  // Disable deletes the configuration and results.
  assert.equal((await call('DELETE', '/v1/data-quality/schemas/lake.bronze', admin, undefined, '"1"')).status, 204);
  assert.equal((await call('GET', '/v1/data-quality/schemas/lake.bronze', admin)).body.revision, 0);
  assert.equal((await app.withTenant(A, s => s.query("SELECT 1 FROM dados.quality_table_scans WHERE schema_name = 'bronze'"))).rowCount, 0);
  assert.equal((await call('POST', '/v1/data-quality/health', admin, body)).body.items[0].status, 'not_enabled');
});

test('the database refuses quality table without tenant isolation and the application does not see another tenant', async () => {
  const other = await app.withTenant('tenant-outro', s => s.query('SELECT count(*) AS n FROM dados.quality_schema_monitors'));
  assert.equal(other.rows[0]!.n, '0');
  const forced = await app.withTenant(A, s => s.query("SELECT relname FROM pg_class WHERE relname LIKE 'quality\\_%' AND relkind='r' AND NOT relforcerowsecurity"));
  assert.equal(forced.rowCount, 0);
});

test('Refreshing monitor alerts e-mailss by SMTP of a notification destination; the recreated monitor reuses metric tables', async () => {
  const policy = { versionKey: policyKey };
  const runs = createRunsService({ policy, config: { tenantMaxPendingRuns: 50 } });
  const notifications = createNotificationsService({
    policy, vault: notificationVault(createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } })),
    transport: createNotificationTransport({ proxy: 'http://localhost:8080', hosts: ['notify.example.test:443'] }),
    source: { read: async () => ({ name: 'tabela', state: 'x', link: '/' }) },
  });
  const quality = createQualityService({ catalog, runs, queries: createQueriesService({ runs, catalog, policy }), policy, notifications });
  const admin = await user('admin');
  const identity = { principal: { tenantId: A, workspaceId: WS, subjectId: 'admin', subjectKind: 'human', groups: ['admins', 'admin'], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00Z' }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } } as never;
  const ctx = { requestId: 'dq-mail' };
  // Without e-mail destination registered the failure has nowhere to go: stay in audit, do not disappear silently.
  const monitor = (extra: Record<string, unknown> = {}) => call('POST', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, profile({ failureEmails: ['falha@example.com'], ...extra }));
  const first = await monitor();
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal((await call('DELETE', '/v1/data-quality/tables/lake.bronze.vendas/monitor', admin, undefined, '"1"')).status, 204);
  await app.withTenant(A, s => notifications.create(s, identity, { name: 'SMTP', type: 'email', config: { type: 'email', host: 'notify.example.test', port: 443, username: 'u', password: 'p', from: 'dq@example.com', recipients: ['fixo@example.com'] } }, 'dq-smtp', ctx));
  const again = await monitor();
  assert.equal(again.status, 201, 'monitor recriado reaproveita vendas_profile_metrics e vendas_drift_metrics: ' + JSON.stringify(again.body));
  // Whoever creates the monitor gets reading (dataset and columns) of the metric tables that the platform publishes: without this the catalogue refuses abri-las (403).
  const metricsIds = (await app.withTenant(A, s => s.query("SELECT dataset_id FROM dados.table_names WHERE table_name IN ('vendas_profile_metrics','vendas_drift_metrics')"))).rows.map(r => r.dataset_id as string);
  assert.equal(metricsIds.length, 2);
  // Reconceding does not touch the policy version (a run admitted between the concession and the commit would be refused): no version is re-recorded.
  const versions = async () => (await app.withTenant(A, s => s.query("SELECT policy_id,max(policy_version) AS v FROM fundacao.policies WHERE policy_id LIKE 'owner-read-%' GROUP BY 1 ORDER BY 1"))).rows;
  const beforeVersions = await versions();
  for (let n = 0; n < 2; n++) for (const id of metricsIds) assert.equal(await app.withTenant(A, s => ensureOwnerRead(s, { actor: { tenantId: A, workspaceId: WS, subjectId: 'admin', subjectKind: 'human', groups: [], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00Z' }, requestId: 'again' }, { workspaceId: WS, datasetId: id, subject: { kind: 'human', id: 'admin' }, columns: ['refresh_id', 'metric'] })), 'unchanged');
  assert.deepEqual(await versions(), beforeVersions);
  for (const id of metricsIds) assert.equal((await app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.effective_policies WHERE policy_id = $1 AND subject_id = 'admin' AND resource_kind = 'dataset' AND allowed_columns @> ARRAY['metric','value','refresh_id'] AND 'read' = ANY(operations)", ['owner-read-' + id]))).rowCount, 1);
  const refresh = (await app.withTenant(A, s => s.query("SELECT refresh_id,run_id FROM dados.quality_profile_refreshes WHERE state = 'pending'"))).rows[0]!;
  await testDb.admin.query("UPDATE fundacao.runs SET state = 'canceled', finished_at = clock_timestamp() WHERE run_id = $1", [refresh.run_id]);
  await app.withTenant(A, s => quality.tick(s, ctx));
  const failed = (await app.withTenant(A, s => s.query('SELECT state,error FROM dados.quality_profile_refreshes WHERE refresh_id = $1', [refresh.refresh_id]))).rows[0]!;
  assert.deepEqual([failed.state, failed.error], ['failed', 'refresh_failed']);
  const deliveries = (await app.withTenant(A, s => s.query('SELECT source,state FROM acoes.notification_deliveries'))).rows as Array<{ source: { kind: string; id: string; to: string[] }; state: string }>;
  assert.equal(deliveries.length, 1);
  assert.deepEqual([deliveries[0]!.source.kind, deliveries[0]!.source.id, deliveries[0]!.source.to, deliveries[0]!.state], ['data_quality', 'refresh-' + refresh.refresh_id, ['falha@example.com'], 'queued']);
  assert.equal((await app.withTenant(A, s => s.query("SELECT 1 FROM dados.table_names WHERE table_name LIKE 'vendas%metrics'"))).rowCount, 2);
});

test('pending scan ends alone: the scheduler discovers the tenant, calls the service, reads the state of the run and closes with scanned_at', async () => {
  const policy = { versionKey: policyKey };
  const runs = createRunsService({ policy, config: { tenantMaxPendingRuns: 50 } });
  const quality = createQualityService({ catalog, runs, queries: createQueriesService({ runs, catalog, policy }), policy });
  const admin = await user('admin');
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'ouro' })).status, 201);
  const connector = await call('POST', '/v1/connectors', admin, { name: 'Pedidos', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', destination: { catalog: 'lake', schema: 'ouro', table: 'pedidos' },
    file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }, { column: { name: 'region', type: 'string', nullable: false } }] } });
  assert.equal(connector.status, 201);
  const datasetId = (await app.withTenant(A, s => s.query("SELECT dataset_id FROM dados.table_names WHERE table_name = 'pedidos' AND schema_name = 'ouro'"))).rows[0]!.dataset_id as string;
  await commit(datasetId, 'snap-ouro-1', null);
  assert.equal((await call('PUT', '/v1/data-quality/schemas/lake.ouro', admin, config(), '"0"')).status, 200);
  const pending = (await app.withTenant(A, s => s.query("SELECT state,scanned_at,run_id FROM dados.quality_table_scans WHERE schema_name = 'ouro'"))).rows[0]!;
  assert.deepEqual([pending.state, pending.scanned_at], ['pending', null]);

  // No manual action: the scheduler's discoverer sees the tenant just by pending scan.
  const scanner = createJobScanner({ connectionString: testDb.systemUrl });
  const scheduler = createJobsScheduler({ db: app, scanner, schedulables: [{ kind: 'data-quality', tick: (s, c) => quality.tick(s, c) }], onError: error => unexpected.push(error) });
  try {
    assert.ok((await scanner.tenants()).includes(A));
    // The engine finishes the run (here cancelled, without worker); the next tick reads the state back and closes the scan.
    await testDb.admin.query("UPDATE fundacao.runs SET state = 'canceled', finished_at = clock_timestamp() WHERE run_id = $1", [pending.run_id]);
    await scheduler.tick();
    const closed = (await app.withTenant(A, s => s.query("SELECT state,status,error,scanned_at FROM dados.quality_table_scans WHERE schema_name = 'ouro' ORDER BY started_at"))).rows[0]!;
    assert.deepEqual([closed.state, closed.status, closed.error], ['done', 'error', 'scan_failed']);
    assert.ok(closed.scanned_at instanceof Date);
    assert.equal((await call('GET', '/v1/data-quality/tables/lake.ouro.pedidos', admin)).body.status, 'error');
  } finally { await scanner.close(); await scheduler.close(); }
});
