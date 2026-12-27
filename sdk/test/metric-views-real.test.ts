// DAT-91: SDK proof against real disposable Fastify API and PostgreSQL.
// The seat is supplied by DATACUBE_TEST_PG_ADMIN_URL (dc-dat91-pg, port 55520).
// It does not create containers, does not touch the installation in 8470 and does not simulate HTTP.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Conflict, InvalidArgument, NotFound, WorkspaceClient } from '../src/index.ts';
import type { MetricViewDefinition } from '../src/index.ts';

const platform = (path: string) => pathToFileURL(fileURLToPath(new URL(`../../platform/${path}`, import.meta.url))).href;
const freePort = () => new Promise<number>((resolve, reject) => {
  const listener = createServer();
  listener.once('error', reject);
  listener.listen(0, '127.0.0.1', () => { const { port } = listener.address() as { port: number }; listener.close(() => resolve(port)); });
});

const cli = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
  const launcher = fileURLToPath(new URL('../../cli/bin/datacube.mjs', import.meta.url));
  const child = execFile(process.execPath, [launcher, ...args], {
    env: { ...process.env, DATACUBE_HOST: baseUrl, DATACUBE_TOKEN: token }, windowsHide: true,
  }, (error, stdout, stderr) => {
    if (error && !('code' in error)) reject(error);
    else resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
  });
  child.stdin?.end();
});

let world: any;
let app: any;
let idp: any;
let client: WorkspaceClient;
let sourceName = '';
let sourceDatasetId = '';
let baseUrl = '';
let token = '';

const definition = (): MetricViewDefinition => ({
  version: '0.1', source: sourceName,
  dimensions: [{ name: 'region', expr: 'region' }],
  measures: [{ name: 'total_amount', expr: 'SUM(amount)' }],
});

before(async () => {
  assert.ok(process.env.DATACUBE_TEST_PG_ADMIN_URL, 'set DATACUBE_TEST_PG_ADMIN_URL for the Disposable PostgreSQL');
  const { buildWorld, A, WS, ordersSchema } = await import(platform('queries/test/pg/world.ts'));
  const { adminContext } = await import(platform('runs/src/testing.ts'));
  const { publishPolicy } = await import(platform('policy/src/index.ts'));
  const { grantMembership, createIdentityService } = await import(platform('identity/src/index.ts'));
  const { TestIdp } = await import(platform('identity/src/testing.ts'));
  const { createSearchService } = await import(platform('search/src/index.ts'));
  const { buildApp, modules } = await import(platform('api/src/index.ts'));

  world = await buildWorld();
  const policy = { versionKey: world.policyKey, now: () => world.clock.current };
  const dataset = await world.dataset(A, 'PedidosMetricasSdk', ordersSchema);
  sourceDatasetId = dataset.id;
  sourceName = 'workspace.default.pedidos_metricas_sdk';
  await world.app.withTenant(A, async (session: any) => {
    const admin = adminContext(A, WS);
    await grantMembership(session, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
    await world.catalog.ensureDefaultNamespaces(session, WS, { principal: admin.actor, requestId: 'metric-sdk-namespaces' });
    await world.catalog.registerTable(session, WS, { catalog: 'workspace', schema: 'default', table: 'pedidos_metricas_sdk', datasetId: dataset.id, createdBy: 'admin', now: world.clock.current });
    await publishPolicy(session, admin, { policyId: 'analysts-metric-views', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'metric_view' }, operations: ['create', 'read', 'write'], allowedColumns: [] });
  });
  await world.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);

  idp = await TestIdp.start();
  app = buildApp({
    modules,
    context: {
      readiness: [], db: world.app,
      security: {
        identity: createIdentityService({ config: idp.config() }),
        search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: world.policyKey }),
        policy, catalog: world.catalog,
      },
    },
  });
  await app.ready();
  const port = await freePort();
  await app.listen({ port, host: '127.0.0.1' });
  token = await idp.token({ sub: 'ana', tenant: A, workspace: WS, scope: 'datacube.read' });
  baseUrl = `http://127.0.0.1:${port}`;
  client = new WorkspaceClient({ host: baseUrl, token, env: {} });
});

after(async () => {
  try { if (app) await app.close(); }
  finally {
    if (idp) await idp.stop();
    if (world) await world.close();
  }
});

test('SDK/CLI: creates, repeats by Idempotency-Key, edits with CAS, publishes version, list and removes metric view', async () => {
  const scalar = definition();
  scalar.measures = [{ name: 'raw_amount', expr: 'amount' }];
  await assert.rejects(() => client.metricViews.create({ metricId: 'invalid_scalar', name: 'workspace.default.invalid_scalar', definition: scalar }), InvalidArgument);
  const created = await client.metricViews.create({ metricId: 'sales_sdk', name: 'workspace.default.sales_sdk', definition: definition() }, { idempotencyKey: 'metric-sdk-create-1' });
  assert.deepEqual([created.ref.kind, created.ref.id, created.state, created.revision, created.publishedVersion], ['metric_view', 'sales_sdk', 'draft', 1, null]);
  const replay = await client.metricViews.create({ metricId: 'sales_sdk', name: 'workspace.default.sales_sdk', definition: definition() }, { idempotencyKey: 'metric-sdk-create-1' });
  assert.deepEqual(replay, created, 'repetition does not duplicate the resource');
  assert.ok((await (async () => { const rows = []; for await (const row of client.metricViews.list()) rows.push(row); return rows; })()).some(row => row.ref.id === 'sales_sdk'));
  assert.equal((await client.metricViews.get('sales_sdk')).definition.measures[0]!.name, 'total_amount');
  const cliGet = await cli(['metric-views', 'get', 'sales_sdk', '-o', 'json']);
  assert.equal(cliGet.code, 0, cliGet.stderr);
  assert.equal(JSON.parse(cliGet.stdout).ref.id, 'sales_sdk');

  const changed = definition();
  changed.measures = [{ name: 'orders_count', expr: 'COUNT(id)' }];
  const updated = await client.metricViews.update('sales_sdk', { name: 'workspace.default.sales_sdk', definition: changed });
  assert.deepEqual([updated.revision, updated.definition.measures[0]!.name], [2, 'orders_count']);
  await assert.rejects(() => client.metricViews.publish('sales_sdk', { etag: '"1"', idempotencyKey: 'metric-sdk-stale-publish' }), Conflict);

  const published = await client.metricViews.publish('sales_sdk', { idempotencyKey: 'metric-sdk-publish-1' });
  assert.deepEqual([published.state, published.publishedVersion, published.revision], ['published', 1, 3]);
  const immutable = await client.metricViews.get('sales_sdk', { version: 1 });
  assert.deepEqual([immutable.ref.version, immutable.definition.measures[0]!.name], ['1', 'orders_count']);
  const retired = await client.metricViews.delete('sales_sdk', { idempotencyKey: 'metric-sdk-delete-1' });
  assert.deepEqual([retired.state, retired.revision], ['retired', 4]);
  assert.deepEqual(await client.metricViews.delete('sales_sdk', { etag: '"3"', idempotencyKey: 'metric-sdk-delete-1' }), retired);
  await assert.rejects(() => client.metricViews.get('sales_sdk'), NotFound);
});

test('SDK/API: Two competing changes have one winner and pages do not lose authorized items', async () => {
  for (const metricId of ['sales_concurrent', 'sales_page']) {
    await client.metricViews.create({ metricId, name: `workspace.default.${metricId}`, definition: definition() });
  }
  const results = await Promise.allSettled(['first', 'second'].map(suffix =>
    client.metricViews.update('sales_concurrent', { name: `workspace.default.sales_${suffix}`, definition: definition() }, { etag: '"1"', idempotencyKey: `metric-cas-${suffix}` })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const denied = results.find(result => result.status === 'rejected');
  assert.ok(denied?.status === 'rejected' && denied.reason instanceof Conflict);
  assert.equal((await client.metricViews.get('sales_concurrent')).revision, 2);
  const items = [];
  for await (const metric of client.metricViews.list({ limit: 1 })) items.push(metric);
  assert.deepEqual(items.map(metric => metric.ref.id), ['sales_concurrent', 'sales_page']);
});

test('SDK/API: person without grant does not see names and revocation of column hides definition in the following reading', async () => {
  const { A, WS } = await import(platform('queries/test/pg/world.ts'));
  const { adminContext } = await import(platform('runs/src/testing.ts'));
  const { grantMembership } = await import(platform('identity/src/index.ts'));
  const { publishPolicy } = await import(platform('policy/src/index.ts'));
  await world.app.withTenant(A, (session: any) => grantMembership(session, adminContext(A, WS), { workspaceId: WS, subjectId: 'bia', subjectKind: 'human', groups: ['outsiders'] }));
  const token = await idp.token({ sub: 'bia', tenant: A, workspace: WS, scope: 'datacube.read' });
  const outsider = new WorkspaceClient({ host: client.config.host, token, env: {} });
  await assert.rejects(() => outsider.metricViews.get('sales_page'), NotFound);
  const hiddenList = [];
  for await (const item of outsider.metricViews.list()) hiddenList.push(item);
  assert.deepEqual(hiddenList, []);
  await world.app.withTenant(A, (session: any) => publishPolicy(session, adminContext(A, WS), {
    policyId: `analysts-read-${sourceDatasetId}`, workspaceId: WS, subject: { kind: 'group', id: 'analysts' },
    resource: { kind: 'dataset', id: sourceDatasetId }, operations: ['read'], allowedColumns: ['id', 'region'],
  }));
  await assert.rejects(() => client.metricViews.get('sales_page'), NotFound);
  const list = [];
  for await (const item of client.metricViews.list()) list.push(item);
  assert.deepEqual(list, [], 'the name of the measure using mount is not returned after the column is revoked');
});
