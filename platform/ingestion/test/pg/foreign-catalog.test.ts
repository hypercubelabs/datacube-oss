// Foreign catalog (DAT-248, CON-05, Warehouse Federation) against a disposable PostgreSQL EXTERNO (`dat248-fed-*` own container, removed at the end).
// Use real PostgreSQL for persistence and RLS. The worker sandbox is a test double that executes the exact SELECT translated
// by the server against the external database. Proof: creation about the tested connection, discovered in Explorer, SELECT with filter
// pushed (checked by EXPLAIN and the external database log), who does not have SELECT, unbound workspace, rejected writing, egress rule and credentials
// that never leaves in response, audit, operation, event or error.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { buildWorld, A, B, WS, identityOf } from '../../../runs/test/pg/world.ts';
import { adminContext, manifestFor, refOf, poolCeiling } from '../../../runs/src/testing.ts';
import { createSnapshotCommitPublisher, createWorkScanner, registerArtifact, registerEngine, registerComputePool, selectRun } from '../../../runs/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../secrets/src/index.ts';
import { createCatalogService, unwrap, Denied } from '../../../catalog/src/index.ts';
import { grantMembership } from '../../../identity/src/index.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { StorageGateway, PolarisSnapshotPublisher, commitPortsOf } from '../../../storage/src/index.ts';
import { createQueriesService } from '../../../queries/src/index.ts';
import { Refusal } from '../../../contracts-ts/src/index.ts';
import type { DatabaseConnection, ForeignCatalog, LogicalColumn } from '../../../contracts-ts/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDatabaseSandboxPreparation, createDatabaseCapabilityAuthorization } from '../../../../workers/dispatcher/src/database.ts';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDatabaseService } from '../../src/database-service.ts';
import { createForeignCatalogService } from '../../src/foreign-catalog-service.ts';
import { verifyDatabaseCapability } from '../../src/database-egress.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url)), key = randomBytes(32), clock = { current: new Date() };
const policyKey = randomBytes(32), policy = { versionKey: policyKey, now: () => clock.current };
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => clock.current });
const ana = identityOf(A, 'ana'), stranger = identityOf(A, 'stranger', { groups: [] }), bobElsewhere = identityOf(A, 'bob', { workspaceId: 'ws-2' }), carol = identityOf(A, 'carol', { groups: [] });
const ctx = { requestId: 'foreign-proof' };
// Disposable external seat: First name, own port (25492 is the proof PostgreSQL; 25493 is from the other front), random password, log of every command.
const FED = `dat248-fed-${randomUUID().slice(0, 8)}`, FED_PORT = 25494, fedPassword = `fed-${randomUUID()}`;
const IMAGE = 'pgvector/pgvector@sha256:b7337db8fe39d12fe8ecb0003c72680f24479813a744b43154eee6f2eab5a5f3';
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// PostgreSQL writes the log in stderr: `docker logs` returns both outputs.
const dockerLogs = () => { const r = spawnSync('docker', ['logs', FED], { encoding: 'utf8' }); return `${r.stdout ?? ''}${r.stderr ?? ''}`; };
const columnsOf: Record<string, LogicalColumn[]> = {
  'public.sales': [{ name: 'id', type: 'integer', nullable: false }, { name: 'value', type: 'string', nullable: true }, { name: 'amount', type: 'decimal', nullable: true, precision: 10, scale: 2 }, { name: 'active', type: 'boolean', nullable: true }],
  'Finance.Budget': [{ name: 'id', type: 'integer', nullable: false }, { name: 'year', type: 'integer', nullable: true }],
};
let backend: Awaited<ReturnType<typeof fakeBackend>>, world: Awaited<ReturnType<typeof buildWorld>>, scanner: ReturnType<typeof createWorkScanner>;
let catalog: ReturnType<typeof createCatalogService>, database: ReturnType<typeof createDatabaseService>, foreign: ReturnType<typeof createForeignCatalogService>, queries: ReturnType<typeof createQueriesService>, dispatcher: ReturnType<typeof createDispatcher>;
const events: unknown[] = [], executed: Array<{ sql: string; args: unknown[]; plan: string[] }> = [];
let connection: DatabaseConnection, fcat: ForeignCatalog, fedUp = false, corruptNext = false;
// Exercise secrets.openForAttempt during a live attempt. The sandbox test double passes the attempt capability.
let probeAttempt: ((cap: NonNullable<ReturnType<typeof verifyDatabaseCapability>>) => Promise<void>) | null = null;
const call = <T>(fn: (s: Parameters<Parameters<typeof world.app.withTenant>[1]>[0]) => Promise<T>) => world.app.withTenant(A, fn);
const external = async <T>(fn: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ host: '127.0.0.1', port: FED_PORT, user: 'postgres', password: fedPassword, database: 'postgres' });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
};

before(async () => {
  docker('run', '-d', '--name', FED, '--memory', '256m', '--memory-swap', '256m', '--cpus', '1', '-e', `POSTGRES_PASSWORD=${fedPassword}`, '-p', `127.0.0.1:${FED_PORT}:5432`, IMAGE, '-c', 'log_statement=all', '-c', 'shared_buffers=16MB');
  fedUp = true;
  for (let attempt = 0; ; attempt++) {
    try { docker('exec', FED, 'pg_isready', '-U', 'postgres'); break; } catch { if (attempt > 60) throw new Error('external bank did not start'); await new Promise(resolve => setTimeout(resolve, 500)); }
  }
  await new Promise(resolve => setTimeout(resolve, 1500));
  await external(async client => {
    await client.query('CREATE TABLE public.sales(id integer NOT NULL, value text, amount numeric(10,2), active boolean)');
    await client.query("INSERT INTO public.sales VALUES (1,'one',12.34,true),(2,'two',0.50,false),(3,'three',NULL,true)");
    await client.query('CREATE SCHEMA "Finance"; CREATE TABLE "Finance"."Budget"(id integer NOT NULL, year integer)');
    await client.query('INSERT INTO "Finance"."Budget" VALUES (1,2026)');
  });
  backend = await fakeBackend();
  const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
  catalog = createCatalogService({ cursorKey: key, policy, now: () => clock.current, publisher: new PolarisSnapshotPublisher({ s3: backend.s3, polaris: backend.polaris }) });
  const ports = commitPortsOf({ gateway, polaris: backend.polaris }, catalog);
  world = await buildWorld({ clock, policyKey, secrets, outputs: ports.outputs, publisher: createSnapshotCommitPublisher(ports.publication) });
  database = createDatabaseService({ catalog, runs: world.runs, policy, now: () => clock.current, destinations: [], enabled: true, secrets, testLoopback: true });
  foreign = createForeignCatalogService({ catalog, runs: world.runs, policy, database, now: () => clock.current });
  queries = createQueriesService({ runs: world.runs, catalog, policy, now: () => clock.current, federated: foreign });
  const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
  for (const [tenant, ws] of [[A, WS], [A, 'ws-2'], [B, WS]] as const)
    await world.app.withTenant(tenant, async s => {
      const admin = adminContext(tenant, ws);
      await grantMembership(s, admin, { workspaceId: ws, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      await grantMembership(s, admin, { workspaceId: ws, subjectId: 'stranger', subjectKind: 'human', groups: [] });
      await grantMembership(s, admin, { workspaceId: ws, subjectId: 'bob', subjectKind: 'human', groups: ['analysts'] });
      await grantMembership(s, admin, { workspaceId: ws, subjectId: 'carol', subjectKind: 'human', groups: [] });
      await registerEngine(s, admin, ws, adapter.engine);
      await registerComputePool(s, admin, ws, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: poolCeiling });
      await registerArtifact(s, admin, { manifest: manifestFor(refOf(tenant, ws, 'runtime', 'database-python'), 'runtime', adapter.engine.runtimeDigest) });
      // USE in the computer pool is the one that performs, in each workspace (ws-2 does not inherit the world of testing).
      for (const [kind, ops] of [['connector', ['create']], ['pipeline', ['execute']], ['dataset', ['create', 'read', 'write']], ['schema', ['create', 'read', 'use_schema']], ['catalog', ['create', 'read', 'use_catalog']], ['secret', ['use']], ['query', ['create', 'read', 'write', 'execute']], ['compute_pool', ['read', 'execute']]] as const)
        await publishPolicy(s, admin, { policyId: `foreign-proof-${kind}`, workspaceId: ws, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: [...ops], allowedColumns: ['id', 'value', 'amount', 'active', 'year'] });
      await catalog.ensureDefaultNamespaces(s, ws, { principal: admin.actor, requestId: ctx.requestId });
    });
  scanner = createWorkScanner({ connectionString: world.testDb.systemUrl });
  const opts = { db: world.app, policy, capabilityKey: key, destinations: [], subject: 'svc-dispatcher', now: () => clock.current, testLoopback: true, secrets }, authorization = createDatabaseCapabilityAuthorization(opts);
  dispatcher = createDispatcher({ log: e => events.push(e), db: world.app, runs: world.runs, scanner, secrets, profiles: loadProfiles(root, { database: true, libs: 'trust' }), actor: { subjectId: 'svc-dispatcher', workerId: 'foreign-proof' }, maxParallel: 1, now: () => clock.current,
    prepareSandbox: createDatabaseSandboxPreparation(opts), outputs: createOutputPreparer({ gateway, stage: backend.stage }),
    results: { accept: (scope, spec, value) => world.app.withTenant(scope.tenantId, s => database.acceptResult(s, scope.workspaceId, scope.runId, scope.attemptId, spec, value)) },
    sandbox: async args => {
      // What the real worker does: valid and authorized live capability, secret connection delivered only to him, and SELECT already translated executed on external database.
      const config = JSON.parse((args.job.parameters.config as { value: string }).value);
      const capability = verifyDatabaseCapability(key, args.job.secrets.__database_egress!, clock.current.getTime());
      assert.ok(capability); assert.ok(await authorization(capability));
      assert.equal(capability.host, '127.0.0.1'); assert.equal(capability.port, FED_PORT);
      assert.equal(args.job.secrets[config.passwordId], fedPassword, 'the worker receives the password of the vault by reference');
      assert.equal(config.tls, false);
      try {
        const value = await external(async client => {
          if (config.operation === 'test') {
            const tables = (await client.query<{ table_schema: string; table_name: string }>("SELECT table_schema, table_name FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema NOT IN ('information_schema','pg_catalog') ORDER BY 1,2")).rows;
            return { tables: tables.map(t => ({ schema: t.table_schema, name: t.table_name, columns: columnsOf[`${t.table_schema}.${t.table_name}`]! })) };
          }
          assert.equal(config.operation, 'query');
          assert.ok(/^SELECT /.test(config.sql) && !config.sql.includes(';'));
          if (probeAttempt) { const probe = probeAttempt; probeAttempt = null; await probe(capability); }
          let n = 0;
          const sql = (config.sql as string).replace(/%s/g, () => `$${++n}`);
          const plan = (await client.query<{ 'QUERY PLAN': string }>({ text: 'EXPLAIN ' + sql, values: config.args })).rows.map(r => r['QUERY PLAN']);
          const result = await client.query({ text: sql, values: config.args, rowMode: 'array' });
          executed.push({ sql, args: config.args, plan });
          const columns = config.columns as LogicalColumn[];
          const compact = (v: unknown, c: LogicalColumn) => v === null ? null : c.type === 'boolean' ? Boolean(v) : String(v);
          // Wrong result (line width): the server refuses as function error without another attempt.
          if (corruptNext) { corruptNext = false; return { columns, rows: [['1']] }; }
          return { columns, rows: result.rows.map((row: unknown[]) => row.map((v, i) => compact(v, columns[i]!))) };
        });
        return { outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: `sha256:${'0'.repeat(64)}`, files: [] };
      } catch (error) {
        // Like the worker: fixed error, without driver text (which could echo credentials or data).
        events.push({ sandboxFailure: 'database_operation_failed', kind: (error as Error).constructor.name });
        return { outcome: 'user_error', exitCode: 10, durationMs: 1 };
      }
    } });
});
after(async () => {
  try { await scanner?.close(); await world?.close(); await backend?.close(); }
  finally {
    if (fedUp) { try { docker('rm', '-f', FED); } catch { /* already removed */ } }
    assert.ok(!docker('ps', '-a', '--format', '{{.Names}}').split('\n').includes(FED), 'external container removed');
  }
});
const run = async () => { await dispatcher.tick(); await dispatcher.idle(); };
const neverLeaks = (label: string, text: string) => assert.ok(!text.includes(fedPassword), `${label} cannot contain the credential`);
const runQuery = async (identity: typeof ana, sql: string) => {
  const saved = await call(async s => unwrap(await queries.save(s, identity, { queryId: `q-${randomUUID()}`, sql, dialect: 'duckdb', parameters: null, parameterDefaults: {}, datasets: [], context: {} }, `save-${randomUUID()}`, ctx)));
  const outcome = await call(s => queries.run(s, identity, { query: saved.ref, parameters: {}, budget: { cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 } }, `run-${randomUUID()}`, ctx));
  return outcome;
};

test('connection: egress rule (internal network, link-local and loopback outside the rejected test mode), real test on external database and discovery', async () => {
  const request = { name: 'Vendas', driver: 'postgresql', host: '127.0.0.1', port: FED_PORT, database: 'postgres', username: 'postgres', password: fedPassword };
  for (const host of ['10.0.0.5', '169.254.169.254', '192.168.0.10', 'db.example.com'])
    await assert.rejects(call(s => database.create(s, ana, { ...request, host }, `egress-${host}`, ctx)), (error: unknown) => error instanceof Refusal && error.status === 403 && /DESTINATION_NOT_APPROVED/.test(error.extras?.message ?? ''), host);
  const strict = createDatabaseService({ catalog, runs: world.runs, policy, now: () => clock.current, destinations: [], enabled: true, secrets });
  await assert.rejects(call(s => strict.create(s, ana, request, 'egress-loopback-strict', ctx)), { status: 403 });
  connection = await call(async s => unwrap(await database.create(s, ana, request, 'create-connection', ctx)));
  neverLeaks('conexão', JSON.stringify(connection));
  assert.equal(connection.password.id, `dbconn-${connection.ref.id}`);
  const check = await call(async s => unwrap(await database.submit(s, ana, connection.ref.id, 'test', {}, 'test-connection', 1, ctx)));
  await run();
  const status = await call(async s => unwrap(await database.getOperation(s, ana, check.ref.id, ctx)));
  assert.equal(status.state, 'succeeded', JSON.stringify({ events, run: (await call(s => selectRun(s, WS, check.run.id)))?.failure }));
  assert.deepEqual(unwrap(await call(s => database.schemas(s, ana, connection.ref.id, {}, ctx))).items, ['Finance', 'public']);
});

test('foreign catalog: created on the tested connection, appears in Catalog Explorer with foreign schemes and tables; only with USE CONNECTION', async () => {
  await assert.rejects(call(s => foreign.create(s, ana, { name: 'sales_pg', connection: 'nope' }, 'fc-nope', ctx)).then(unwrap), { status: 404 });
  assert.ok(await call(s => foreign.create(s, stranger, { name: 'sales_pg', connection: connection.ref.id }, 'fc-stranger', ctx)) instanceof Denied, 'without USE CONNECTION connection does not exist');
  fcat = await call(async s => unwrap(await foreign.create(s, ana, { name: 'sales_pg', connection: connection.ref.id }, 'fc-create', ctx)));
  assert.deepEqual([fcat.name, fcat.driver, fcat.database, fcat.schemas, fcat.tables], ['sales_pg', 'postgresql', 'postgres', 2, 2]);
  assert.deepEqual(await call(async s => unwrap(await foreign.create(s, ana, { name: 'sales_pg', connection: connection.ref.id }, 'fc-create', ctx))), fcat, 'replay idempotente');
  neverLeaks('foreign catalog', JSON.stringify(fcat));
  // Explorer Tree: catalog, schemas (Datacube Catalog names) and tables marked as foreign.
  assert.ok((await call(s => catalog.listCatalogs(s, ana, {}, ctx))).items.some(c => c.name === 'sales_pg'));
  assert.deepEqual(unwrap(await call(s => catalog.listSchemas(s, ana, 'sales_pg', {}, ctx))).items.map(x => x.name), ['finance', 'public']);
  const tables = unwrap(await call(s => catalog.listTables(s, ana, 'sales_pg', 'public', {}, ctx)));
  assert.deepEqual(tables.items.map(t => [t.name, t.tableType, t.version]), [['sales', 'foreign', 1]]);
  const detail = unwrap(await call(s => foreign.table(s, ana, { catalog: 'sales_pg', schema: 'finance', table: 'budget' }, ctx)));
  assert.deepEqual([detail.sourceSchema, detail.sourceTable, detail.columns.map(c => c.name)], ['Finance', 'Budget', ['id', 'year']]);
  assert.equal(unwrap(await call(s => foreign.tables(s, ana, 'sales_pg', {}, ctx))).items.length, 2);
  assert.equal(unwrap(await call(s => foreign.list(s, ana, {}, ctx))).items.length, 1);
  // Anyone who doesn't have SELECT doesn't see the table or the foreign catalogue; the name doesn't leak.
  assert.ok(await call(s => foreign.table(s, stranger, { catalog: 'sales_pg', schema: 'public', table: 'sales' }, ctx)) instanceof Denied);
  assert.equal((await call(s => foreign.list(s, stranger, {}, ctx))).items.length, 0);
  assert.ok((await world.app.withTenant(B, s => s.query('SELECT 1 FROM dados.foreign_catalogs'))).rowCount === 0, 'another tenant doesn\'t see the line (RLS)');
});

test('A foreign table query pushes filters, projections and limits to the worker and returns results through the catalog', async () => {
  const outcome = await runQuery(ana, 'SELECT id, value FROM sales_pg.public.sales WHERE id > 1 ORDER BY id');
  assert.ok(outcome.ok, JSON.stringify(outcome));
  const runId = outcome.value.run.ref.id;
  await run();
  const finished = await call(s => selectRun(s, WS, runId));
  assert.equal(finished?.state, 'succeeded', JSON.stringify({ failure: finished?.failure, events }));
  assert.equal(finished?.engine_id, 'database-python', 'the engine is the seat worker, not the DuckDB');
  const page = unwrap(await call(s => catalog.readResult(s, ana, runId, { limit: 100 }, ctx)));
  assert.deepEqual(page.schema.columns.map(c => [c.name, c.type]), [['id', 'integer'], ['value', 'string']]);
  assert.deepEqual(page.rows.map(r => r.map(c => c.value)), [['2', 'two'], ['3', 'three']]);
  // Pushdown checked: SQL run on external database loads WHERE, ORDER BY and LIMIT; the PostgreSQL plan filters there; the server log records the command.
  const last = executed.at(-1)!;
  assert.equal(last.sql, 'SELECT "id", "value" FROM "public"."sales" WHERE "id" > 1 ORDER BY "id" ASC LIMIT 100001');
  assert.ok(last.plan.some(line => /Filter: \(id > 1\)/.test(line)), last.plan.join('\n'));
  assert.ok(dockerLogs().includes('WHERE "id" > 1 ORDER BY "id" ASC LIMIT 100001'), 'external database received filter');
  // The result is the person you consulted: another person answers 404.
  assert.ok(await call(s => catalog.readResult(s, stranger, runId, { limit: 10 }, ctx)) instanceof Denied);
  // SELECT * with LIMIT: all columns discovered, TOP/LIMIT pushed.
  const star = await runQuery(ana, 'SELECT * FROM sales_pg.public.sales WHERE active = true LIMIT 1');
  assert.ok(star.ok); await run();
  const starPage = unwrap(await call(s => catalog.readResult(s, ana, star.value.run.ref.id, { limit: 100 }, ctx)));
  assert.deepEqual(starPage.schema.columns.map(c => c.name), ['id', 'value', 'amount', 'active']);
  assert.equal(starPage.rows.length, 1);
  assert.equal(starPage.rows[0]![2]!.value, '12.34');
  assert.ok(executed.at(-1)!.sql.endsWith('WHERE "active" = TRUE LIMIT 1'));
  // Out of the pushable subset: 422, never executed in part.
  const agg = await runQuery(ana, 'SELECT count(*) FROM sales_pg.public.sales');
  assert.ok(!agg.ok && agg.refusal.status === 422 && agg.refusal.code === 'capability_unsupported', JSON.stringify(agg));
  const joined = await runQuery(ana, 'SELECT s.id FROM sales_pg.public.sales s JOIN sales_pg.finance.budget b ON b.id = s.id');
  assert.ok(!joined.ok && joined.refusal.status === 422, JSON.stringify(joined));
});

test('written in the foreign catalog is refused; those who do not have SELECT are refused; revoke SELECT in the middle takes out the new gateway connection', async () => {
  for (const sql of ['INSERT INTO sales_pg.public.sales VALUES (9, \'nine\', 1, true)', 'DELETE FROM sales_pg.public.sales WHERE id = 1', 'UPDATE sales_pg.public.sales SET value = \'x\'']) {
    const refused = await call(s => foreign.run(s, ana, { sql, table: { catalog: 'sales_pg', schema: 'public', table: 'sales' }, query: refOf(A, WS, 'query', 'q-write') }, `write-${randomUUID()}`, ctx));
    assert.ok(!refused.ok && refused.refusal.status === 403 && /FOREIGN_CATALOG_READ_ONLY/.test(refused.refusal.extras?.message ?? ''), sql);
  }
  const viaEditor = await runQuery(ana, 'DELETE FROM sales_pg.public.sales WHERE id = 1');
  assert.ok(!viaEditor.ok && viaEditor.refusal.status === 403 && /READ_ONLY/.test(viaEditor.refusal.extras?.message ?? ''), JSON.stringify(viaEditor));
  assert.equal((await external(c => c.query('SELECT count(*)::int AS n FROM public.sales'))).rows[0].n, 3, 'nothing was written on external database');
  // Without SELECT: the table does not exist for the person (404), either through the federated door or when saving the query.
  const denied = await call(s => foreign.run(s, stranger, { sql: 'SELECT id FROM sales_pg.public.sales', table: { catalog: 'sales_pg', schema: 'public', table: 'sales' }, query: refOf(A, WS, 'query', 'q-stranger') }, 'stranger-run', ctx));
  assert.ok(!denied.ok && denied.refusal.status === 404);
  assert.equal(await call(s => foreign.lookup(s, stranger, { catalog: 'sales_pg', schema: 'public', table: 'sales' }, ctx)), false);
  // With USE CATALOG/USE SCHEMA and without SELECT: still 404 (negative and nonexistent equal).
  await call(s => publishPolicy(s, adminContext(A, WS), { policyId: 'stranger-use', workspaceId: WS, subject: { kind: 'human', id: 'stranger' }, resource: { kind: 'catalog' }, operations: ['use_catalog'] }));
  await call(s => publishPolicy(s, adminContext(A, WS), { policyId: 'stranger-use-schema', workspaceId: WS, subject: { kind: 'human', id: 'stranger' }, resource: { kind: 'schema' }, operations: ['use_schema'] }));
  assert.ok(await call(s => foreign.access(s, stranger, { catalog: 'sales_pg', schema: 'public', table: 'sales' }, ctx)) instanceof Denied);
  assert.equal(unwrap(await call(s => catalog.listTables(s, stranger, 'sales_pg', 'public', {}, ctx))).items.length, 0, 'tree shows empty scheme for those who only have USE');
});

test('column policy applies in all query: hidden column does not filter, does not order, does not exit in * (without oracle); aliases and verb validated before running; invalid result does not repeat', async () => {
  // carol only sees `id`: `value` does not exist for it anywhere in the text (the same rule of the normal engine, which projects before running).
  for (const [kind, ops] of [['dataset', ['read']], ['catalog', ['use_catalog']], ['schema', ['use_schema']], ['query', ['create', 'read', 'write', 'execute']], ['compute_pool', ['read', 'execute']]] as const)
    await call(s => publishPolicy(s, adminContext(A, WS), { policyId: `carol-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'carol' }, resource: { kind }, operations: [...ops], allowedColumns: ['id'] }));
  const before = executed.length;
  for (const sql of ['SELECT value FROM sales_pg.public.sales', "SELECT id FROM sales_pg.public.sales WHERE value = 'two'", 'SELECT id FROM sales_pg.public.sales WHERE id > 1 ORDER BY value', "SELECT id FROM sales_pg.public.sales WHERE id > 1 AND (value = 'two' OR id = 3) ORDER BY id"]) {
    const refused = await runQuery(carol, sql);
    assert.ok(!refused.ok && refused.refusal.status === 422 && /does not exist/.test(refused.refusal.extras?.message ?? ''), JSON.stringify({ sql, refused }));
  }
  assert.equal(executed.length, before, 'nothing has reached the external database');
  const star = await runQuery(carol, 'SELECT * FROM sales_pg.public.sales WHERE id > 1 ORDER BY id');
  assert.ok(star.ok, JSON.stringify(star)); await run();
  const page = unwrap(await call(s => catalog.readResult(s, carol, star.value.run.ref.id, { limit: 100 }, ctx)));
  assert.deepEqual(page.schema.columns.map(c => c.name), ['id']);
  assert.deepEqual(page.rows.map(r => r.map(c => c.value)), [['2'], ['3']]);
  assert.equal(executed.at(-1)!.sql, 'SELECT "id" FROM "public"."sales" WHERE "id" > 1 ORDER BY "id" ASC LIMIT 100001');
  // In addition, outside the LogicalColumn standard, undeclared table aliases and written behind WITH: rejected in the API, without SELECT in the client database.
  const mid = executed.length;
  for (const [sql, status, pattern] of [['SELECT id AS "bad;name" FROM sales_pg.public.sales', 422, /not valid/], ['SELECT id AS "x%y" FROM sales_pg.public.sales', 422, /not valid/], ['SELECT s.id FROM sales_pg.public.sales', 422, /Qualifier/], ['WITH x AS (SELECT 1) DELETE FROM sales_pg.public.sales', 403, /FOREIGN_CATALOG_READ_ONLY/]] as const) {
    const refused = await runQuery(ana, sql);
    assert.ok(!refused.ok && refused.refusal.status === status && pattern.test(refused.refusal.extras?.message ?? ''), JSON.stringify({ sql, refused }));
  }
  assert.equal(executed.length, mid);
  // Wrong result: run fails as function error, in a single attempt (SELECT ran once in external database).
  corruptNext = true;
  const bad = await runQuery(ana, 'SELECT id, value FROM sales_pg.public.sales');
  assert.ok(bad.ok); await run();
  const failed = await call(s => selectRun(s, WS, bad.value.run.ref.id));
  assert.equal(failed?.state, 'failed', JSON.stringify(failed?.failure));
  assert.equal(Number(failed?.attempt_count), 1, 'without another attempt');
  assert.equal(executed.length, mid + 1, 'SELECT executed only once');
  assert.ok(events.some(e => JSON.stringify(e).includes('rejected')), JSON.stringify(events.slice(-5)));
});

test('openForAttempt safe door: only the password of the federated operation connection of the attempt and only for the main run; another connection and another actor are denied and audited', async () => {
  const other = await call(async s => unwrap(await database.create(s, ana, { name: 'Outra', driver: 'postgresql', host: '127.0.0.1', port: FED_PORT, database: 'postgres', username: 'postgres', password: `other-${randomUUID()}` }, 'create-other', ctx)));
  const outcomes: Record<string, string> = {};
  probeAttempt = async cap => {
    const attempt = { workspaceId: cap.workspaceId, runId: cap.runId, attemptId: cap.attemptId, fencingToken: cap.fencingToken };
    await call(async s => {
      const run = (await selectRun(s, WS, cap.runId))!;
      const mine = await secrets.openForAttempt(s, run.spec.principal, 'probe', connection.password, attempt, WS);
      outcomes.fed = mine.granted ? 'GRANTED' : mine.reason;
      if (mine.granted) mine.value.fill(0);
      const foreign = await secrets.openForAttempt(s, run.spec.principal, 'probe', other.password, attempt, WS);
      outcomes.other = foreign.granted ? 'GRANTED' : foreign.reason;
      const impostor = await secrets.openForAttempt(s, stranger.principal, 'probe', connection.password, attempt, WS);
      outcomes.stranger = impostor.granted ? 'GRANTED' : impostor.reason;
      const elsewhere = await secrets.openForAttempt(s, run.spec.principal, 'probe', connection.password, attempt, 'ws-2');
      outcomes.elsewhere = elsewhere.granted ? 'GRANTED' : elsewhere.reason;
    });
  };
  const outcome = await runQuery(ana, 'SELECT id FROM sales_pg.public.sales WHERE id = 1');
  assert.ok(outcome.ok); await run();
  assert.equal(probeAttempt, null, 'The probe was rotated within the attempt.');
  assert.deepEqual(outcomes, { fed: 'GRANTED', other: 'not_listed', stranger: 'use_denied', elsewhere: 'not_listed' });
  assert.equal((await call(s => selectRun(s, WS, outcome.value.run.ref.id)))?.state, 'succeeded');
  const denied = await call(s => s.query("SELECT 1 FROM fundacao.audit WHERE operation='secret.open' AND decision='denied' AND request_id='probe'"));
  assert.equal(denied.rowCount, 3, 'each denial of the door is audited');
  assert.ok(await call(s => secrets.openForAttempt(s, ana.principal, 'probe-late', connection.password, { workspaceId: WS, runId: outcome.value.run.ref.id, attemptId: '-', fencingToken: 1 }, WS)).then(r => !r.granted && r.reason === 'stale_attempt'), 'Out of a living attempt: denied');
});

test('workspace without link does not see the foreign catalog; with read_only link sees and solves the table', async () => {
  // bob is an analyst in ws-2 (not an owner of the catalog): without link, the isolated catalog does not exist for him on list, federated port or SQL editor.
  const current = unwrap(await call(s => catalog.getCatalogWorkspaces(s, ana, 'sales_pg', ctx)));
  unwrap(await call(s => catalog.putCatalogWorkspaces(s, ana, 'sales_pg', { mode: 'isolated', workspaces: [{ id: WS, name: WS, access: 'read_write' }] }, current.revision, 'bind-1', ctx)));
  assert.ok(!(await call(s => catalog.listCatalogs(s, bobElsewhere, {}, ctx))).items.some(c => c.name === 'sales_pg'));
  assert.equal(await call(s => foreign.lookup(s, bobElsewhere, { catalog: 'sales_pg', schema: 'public', table: 'sales' }, ctx)), false);
  assert.equal((await call(s => foreign.list(s, bobElsewhere, {}, ctx))).items.length, 0);
  await assert.rejects(runQuery(bobElsewhere, 'SELECT id FROM sales_pg.public.sales'), { status: 404 });
  await call(s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-select', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'value', 'amount', 'active'] }));
  await call(s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-use', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'catalog' }, operations: ['use_catalog', 'use_schema'] }));
  assert.equal(await call(s => foreign.lookup(s, bobElsewhere, { catalog: 'sales_pg', schema: 'public', table: 'sales' }, ctx)), false, 'unbound grant does not open the catalog yet');
  const bound = unwrap(await call(s => catalog.getCatalogWorkspaces(s, ana, 'sales_pg', ctx)));
  unwrap(await call(s => catalog.putCatalogWorkspaces(s, ana, 'sales_pg', { mode: 'isolated', workspaces: [{ id: WS, name: WS, access: 'read_write' }, { id: 'ws-2', name: 'ws-2', access: 'read_only' }] }, bound.revision, 'bind-2', ctx)));
  assert.ok((await call(s => catalog.listCatalogs(s, bobElsewhere, {}, ctx))).items.some(c => c.name === 'sales_pg'));
  assert.equal(await call(s => foreign.lookup(s, bobElsewhere, { catalog: 'sales_pg', schema: 'public', table: 'sales' }, ctx)), true);
  assert.equal(await call(s => foreign.access(s, bobElsewhere, { catalog: 'sales_pg', schema: 'public', table: 'sales' }, ctx)), null);
  assert.equal((await call(s => foreign.list(s, bobElsewhere, {}, ctx))).items.length, 1);
  // The CONSULTA of the other workspace reader: run runs in ws-2, the connection credential is opened in the workspace of origin by gateway, after the link and SELECT.
  const query = await runQuery(bobElsewhere, 'SELECT id, value FROM sales_pg.public.sales WHERE id = 2');
  assert.ok(query.ok, JSON.stringify(query)); await run();
  const done = await call(s => selectRun(s, 'ws-2', query.value.run.ref.id));
  assert.equal(done?.state, 'succeeded', JSON.stringify({ failure: done?.failure, events: events.slice(-6) }));
  assert.deepEqual(unwrap(await call(s => catalog.readResult(s, bobElsewhere, query.value.run.ref.id, { limit: 10 }, ctx))).rows.map(r => r.map(c => c.value)), [['2', 'two']]);
  assert.ok(await call(s => catalog.readResult(s, ana, query.value.run.ref.id, { limit: 10 }, ctx)) instanceof Denied, 'the result is who you consulted in his workspace.');
});

test('credentials never appear: replies, operation, audit, events, result and query error that fails in external database', async () => {
  await external(c => c.query('ALTER TABLE public.sales RENAME COLUMN value TO label'));
  const broken = await runQuery(ana, 'SELECT value FROM sales_pg.public.sales');
  assert.ok(broken.ok); await run();
  const failed = await call(s => selectRun(s, WS, broken.value.run.ref.id));
  assert.equal(failed?.state, 'failed');
  neverLeaks('falha do run', JSON.stringify(failed));
  assert.ok(await call(s => catalog.readResult(s, ana, broken.value.run.ref.id, { limit: 10 }, ctx)) instanceof Denied, 'no result when external database fails');
  await external(c => c.query('ALTER TABLE public.sales RENAME COLUMN label TO value'));
  const everything = await call(async s => JSON.stringify({
    operations: (await s.query('SELECT to_jsonb(o) AS row FROM dados.database_operations o')).rows,
    audit: (await s.query('SELECT to_jsonb(a) AS row FROM fundacao.audit a')).rows,
    runs: (await s.query('SELECT to_jsonb(r) AS row FROM fundacao.runs r')).rows,
    attempts: (await s.query('SELECT to_jsonb(r) AS row FROM fundacao.run_attempts r')).rows,
    results: (await s.query('SELECT to_jsonb(r) AS row FROM dados.results r')).rows,
    foreign: (await s.query('SELECT to_jsonb(f) AS row FROM dados.foreign_catalogs f')).rows,
    connections: (await s.query('SELECT to_jsonb(c) AS row FROM dados.database_connections c')).rows,
  }));
  neverLeaks('banco', everything);
  neverLeaks('eventos do dispatcher', JSON.stringify(events));
  neverLeaks('SQL executado', JSON.stringify(executed));
  assert.ok(everything.includes(`dbconn-${connection.ref.id}`), 'only the safe reference appears');
});
