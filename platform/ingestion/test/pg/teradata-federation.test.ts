// Teradata no Foreign Catalog (DAT-248, CON-03) to the credentials, without real Teradata: Real PostgreSQL for persistence/RLS, real safe, real dispatcher with the
// preparation and authorization of truth; the sandbox is a stunt that confers what the worker would receive (load of database capabilities for host:porta, the SHA-256 of each
// administrator driver file, credentials only by the vault id) and responds as the driver would respond (discovered or closed class of failure).
// Proof: without the driver installed the card/consultation is refused with motive (no operation, no run); TLS and administrative list are valid; denied credentials,
// refused connection and missing driver exit with closed code; no secret in response, operation, audit, run, event, batch or SQL.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildWorld, A, WS, identityOf } from '../../../runs/test/pg/world.ts';
import { adminContext, manifestFor, refOf, poolCeiling } from '../../../runs/src/testing.ts';
import { createSnapshotCommitPublisher, createWorkScanner, registerArtifact, registerEngine, registerComputePool, selectRun } from '../../../runs/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../secrets/src/index.ts';
import { createCatalogService, unwrap, Denied } from '../../../catalog/src/index.ts';
import { grantMembership } from '../../../identity/src/index.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { StorageGateway, PolarisSnapshotPublisher, commitPortsOf } from '../../../storage/src/index.ts';
import { createQueriesService } from '../../../queries/src/index.ts';
import { Refusal } from '../../../contracts-ts/src/index.ts';
import type { DatabaseConnection, LogicalColumn } from '../../../contracts-ts/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDatabaseSandboxPreparation, createDatabaseCapabilityAuthorization } from '../../../../workers/dispatcher/src/database.ts';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDatabaseService } from '../../src/database-service.ts';
import { createForeignCatalogService } from '../../src/foreign-catalog-service.ts';
import { DATABASE_CAPABILITY_POOL, SAAS_CAPABILITIES_PER_AUTHORITY, signDatabaseCapability, verifyDatabaseCapability } from '../../src/database-egress.ts';
import { overrideVendorPins, pinnedVendorDriver, vendorWorkerConfig, VENDOR_MARKER } from '../../src/database-vendor-drivers.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url)), key = randomBytes(32), clock = { current: new Date() };
const policyKey = randomBytes(32), policy = { versionKey: policyKey, now: () => clock.current };
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => clock.current });
const ana = identityOf(A, 'ana'), stranger = identityOf(A, 'stranger', { groups: [] });
const ctx = { requestId: 'teradata-proof' };
const PASSWORD = `senha-sintetica-td-${randomUUID()}`;
const destinations = [{ host: 'td.example.com', port: 443, addresses: ['8.8.8.8'], tls: true }, { host: 'td.internal', port: 443, addresses: ['10.0.0.5'], tls: false }];
const discovered = [{ schema: 'sales', name: 'orders', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'name', type: 'string', nullable: true }] as LogicalColumn[] }];
// The actual driver does not enter the repository (license): the administrator folder is synthetic, with a synthetic fixed list.
const vendorFiles = { 'teradatasql/__init__.py': '# sintetico', 'teradatasql/teradatasql.so': 'ELF-sintetico' };
const vendorDir = mkdtempSync(join(tmpdir(), 'tera-vendor-pg-')), marker = join(vendorDir, VENDOR_MARKER.teradata);
const installDriver = () => { writeFileSync(marker, JSON.stringify({ version: '9.9.9' })); };
const uninstallDriver = () => { rmSync(marker, { force: true }); };
let backend: Awaited<ReturnType<typeof fakeBackend>>, world: Awaited<ReturnType<typeof buildWorld>>, scanner: ReturnType<typeof createWorkScanner>;
let catalog: ReturnType<typeof createCatalogService>, database: ReturnType<typeof createDatabaseService>, foreign: ReturnType<typeof createForeignCatalogService>, queries: ReturnType<typeof createQueriesService>, dispatcher: ReturnType<typeof createDispatcher>;
let authorization: ReturnType<typeof createDatabaseCapabilityAuthorization>;
const events: unknown[] = [], doubleErrors: string[] = [], executed: Array<{ sql: string; args: unknown[] }> = [], seenPools: Array<Record<string, string[]>> = [];
let nextFailure: string | null = null;
const call = <T>(fn: (s: Parameters<Parameters<typeof world.app.withTenant>[1]>[0]) => Promise<T>) => world.app.withTenant(A, fn);

before(async () => {
  const real = pinnedVendorDriver('teradata');
  overrideVendorPins({ teradata: { ...real, wheels: [{ ...real.wheels[0]!, version: '9.9.9', files: Object.entries(vendorFiles).map(([to, data]) => ({ from: to, to, sha256: createHash('sha256').update(data).digest('hex') })) }] } });
  mkdirSync(join(vendorDir, 'teradatasql'), { recursive: true });
  for (const [to, data] of Object.entries(vendorFiles)) writeFileSync(join(vendorDir, to), data);
  backend = await fakeBackend();
  const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
  catalog = createCatalogService({ cursorKey: key, policy, now: () => clock.current, publisher: new PolarisSnapshotPublisher({ s3: backend.s3, polaris: backend.polaris }) });
  const ports = commitPortsOf({ gateway, polaris: backend.polaris }, catalog);
  world = await buildWorld({ clock, policyKey, secrets, outputs: ports.outputs, publisher: createSnapshotCommitPublisher(ports.publication) });
  database = createDatabaseService({ catalog, runs: world.runs, policy, now: () => clock.current, destinations, enabled: true, secrets, vendorDriversDir: vendorDir });
  foreign = createForeignCatalogService({ catalog, runs: world.runs, policy, database, now: () => clock.current });
  queries = createQueriesService({ runs: world.runs, catalog, policy, now: () => clock.current, federated: foreign });
  const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
  await call(async s => {
    const admin = adminContext(A, WS);
    await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
    await grantMembership(s, admin, { workspaceId: WS, subjectId: 'stranger', subjectKind: 'human', groups: [] });
    await registerEngine(s, admin, WS, adapter.engine);
    await registerComputePool(s, admin, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: poolCeiling });
    await registerArtifact(s, admin, { manifest: manifestFor(refOf(A, WS, 'runtime', 'database-python'), 'runtime', adapter.engine.runtimeDigest) });
    for (const [kind, ops] of [['connector', ['create']], ['pipeline', ['execute']], ['dataset', ['create', 'read', 'write']], ['schema', ['create', 'read', 'use_schema']], ['catalog', ['create', 'read', 'use_catalog']], ['secret', ['use']], ['query', ['create', 'read', 'write', 'execute']], ['compute_pool', ['read', 'execute']]] as const)
      await publishPolicy(s, admin, { policyId: `tera-proof-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: [...ops], allowedColumns: ['id', 'name'] });
    await catalog.ensureDefaultNamespaces(s, WS, { principal: admin.actor, requestId: ctx.requestId });
  });
  scanner = createWorkScanner({ connectionString: world.testDb.systemUrl });
  const opts = { db: world.app, policy, capabilityKey: key, destinations, subject: 'svc-dispatcher', now: () => clock.current, secrets };
  authorization = createDatabaseCapabilityAuthorization(opts);
  dispatcher = createDispatcher({ log: e => events.push(e), db: world.app, runs: world.runs, scanner, secrets, profiles: loadProfiles(root, { database: true, libs: 'trust' }), actor: { subjectId: 'svc-dispatcher', workerId: 'tera-proof' }, maxParallel: 1, now: () => clock.current,
    prepareSandbox: createDatabaseSandboxPreparation(opts), outputs: createOutputPreparer({ gateway, stage: backend.stage }),
    results: { accept: (scope, spec, value) => world.app.withTenant(scope.tenantId, s => database.acceptResult(s, scope.workspaceId, scope.runId, scope.attemptId, spec, value)) },
    sandbox: async args => {
      try {
        const config = JSON.parse((args.job.parameters.config as { value: string }).value);
        // The Teradata worker receives only the batch (no loose capacity), for the connection authority, with the driver's list of files and the credentials by the vault id.
        assert.equal(args.job.secrets.__database_egress, undefined);
        const pool = JSON.parse(args.job.secrets[DATABASE_CAPABILITY_POOL]!) as Record<string, string[]>;
        seenPools.push(pool);
        assert.deepEqual(Object.keys(pool), ['td.example.com:443']);
        assert.equal(pool['td.example.com:443']!.length, SAAS_CAPABILITIES_PER_AUTHORITY);
        const first = verifyDatabaseCapability(key, pool['td.example.com:443']![0]!, clock.current.getTime());
        assert.ok(first && first.kind === undefined && first.host === 'td.example.com' && first.port === 443, 'seat capacity for host:porta');
        assert.ok(await authorization(first!), 'autorizada ao vivo');
        assert.equal(await authorization({ ...first!, host: 'evil.internal', nonce: randomUUID() }), false);
        assert.equal(await authorization({ ...first!, port: 1025, nonce: randomUUID() }), false);
        assert.equal(await authorization({ ...first!, kind: 'managed', tls: true, nonce: randomUUID() }), false, 'managed does not serve the Teradata');
        assert.equal(new Set(pool['td.example.com:443']!.map(t => verifyDatabaseCapability(key, t, clock.current.getTime())?.nonce)).size, SAAS_CAPABILITIES_PER_AUTHORITY);
        assert.equal(config.driver, 'teradata'); assert.equal(config.tls, true);
        assert.deepEqual(config.vendor, vendorWorkerConfig('teradata', '9.9.9'));
        assert.equal(args.job.secrets[config.passwordId], PASSWORD);
        assert.ok(!JSON.stringify(config).includes(PASSWORD));
        if (nextFailure) { const name = nextFailure; nextFailure = null; return { outcome: 'user_error', exitCode: 10, durationMs: 1, error: { errorClass: 'function', message: `The function raised ${name}.` } }; }
        if (config.operation === 'test') return { outcome: 'ok', exitCode: 0, durationMs: 1, value: { tables: discovered }, resultDigest: `sha256:${'0'.repeat(64)}`, files: [] };
        assert.equal(config.operation, 'query');
        executed.push({ sql: config.sql, args: config.args });
        return { outcome: 'ok', exitCode: 0, durationMs: 1, value: { columns: config.columns, rows: [['2', 'dois']] }, resultDigest: `sha256:${'0'.repeat(64)}`, files: [] };
      } catch (error) {
        doubleErrors.push(String((error as Error).stack ?? error));
        return { outcome: 'user_error', exitCode: 10, durationMs: 1, error: { errorClass: 'function', message: 'The function raised SandboxDoubleAssertion.' } };
      }
    } });
});
after(async () => { overrideVendorPins(undefined); rmSync(vendorDir, { recursive: true, force: true }); await scanner?.close(); await world?.close(); await backend?.close(); });
const run = async () => { await dispatcher.tick(); await dispatcher.idle(); };
const neverLeaks = (label: string, text: string) => assert.ok(!text.includes(PASSWORD), `${label} cannot contain the credential`);
const runQuery = async (identity: typeof ana, sql: string) => {
  const saved = await call(async s => unwrap(await queries.save(s, identity, { queryId: `q-${randomUUID()}`, sql, dialect: 'duckdb', parameters: null, parameterDefaults: {}, datasets: [], context: {} }, `save-${randomUUID()}`, ctx)));
  return call(s => queries.run(s, identity, { query: saved.ref, parameters: {}, budget: { cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 } }, `run-${randomUUID()}`, ctx));
};
const submitTest = (connection: DatabaseConnection, key: string) => call(async s => unwrap(await database.submit(s, ana, connection.ref.id, 'test', {}, key, connection.revision, ctx)));
const testConnection = async (connection: DatabaseConnection, key: string) => {
  const op = await submitTest(connection, key);
  await run();
  return call(async s => unwrap(await database.getOperation(s, ana, op.ref.id, ctx)));
};
const operationCount = async () => (await call(s => s.query('SELECT count(*)::int AS n FROM dados.database_operations'))).rows[0]!.n as number;
let teradata: DatabaseConnection;

test('Teradata connection: host, port and user typed; target list with TLS or public IP; without TLS, name outside the list and internal network refused; the answer only brings the reference of the vault', async () => {
  const body = { name: 'Vendas TD', driver: 'teradata', host: 'td.example.com', port: 443, database: 'sales', username: 'reader', password: PASSWORD };
  for (const [label, bad, status] of [
    ['sem TLS (lista, rede interna)', { ...body, host: 'td.internal' }, 403], ['nome fora da lista', { ...body, host: 'td.other.com' }, 403], ['IP privado', { ...body, host: '10.0.0.9' }, 403],
    ['loopback', { ...body, host: '127.0.0.1' }, 403], ['metadados da nuvem', { ...body, host: '169.254.169.254' }, 403], ['sem host', { ...body, host: undefined }, 400], ['com conta Snowflake', { ...body, account: 'acme' }, 400],
  ] as const) {
    await assert.rejects(call(s => database.create(s, ana, bad, `bad-${label}`, ctx)), (error: unknown) => { assert.ok(error instanceof Refusal, label); assert.equal(error.status, status, label); neverLeaks(label, JSON.stringify(error)); return true; });
  }
  teradata = await call(async s => unwrap(await database.create(s, ana, body, 'create-td', ctx)));
  assert.deepEqual([teradata.driver, teradata.host, teradata.port, teradata.username, teradata.password.id], ['teradata', 'td.example.com', 443, 'reader', `dbconn-${teradata.ref.id}`]);
  neverLeaks('conexão', JSON.stringify(teradata));
  const ip = await call(async s => unwrap(await database.create(s, ana, { ...body, name: 'TD por IP', host: '8.8.4.4' }, 'create-td-ip', ctx)));
  assert.equal(ip.host, '8.8.4.4');
});

test('without the driver installed the card is unavailable with the reason: 422 DRIVER_NOT_INSTALLED, no operation or run, no path or secret', async () => {
  uninstallDriver();
  const before = await operationCount();
  await assert.rejects(submitTest(teradata, 'test-no-driver'), (error: unknown) => {
    assert.ok(error instanceof Refusal); assert.equal(error.status, 422); assert.equal(error.code, 'capability_unsupported');
    const text = JSON.stringify(error);
    assert.match(text, /DRIVER_NOT_INSTALLED/); assert.ok(!text.includes(vendorDir)); neverLeaks('recusa', text);
    return true;
  });
  assert.equal(await operationCount(), before);
  installDriver();
});

test('test to the credentials: refused credentials, refused connection, gateway and driver missing in the worker exit with closed code; nothing from the database exits', async () => {
  for (const [name, code] of [['CredentialRejected', 'credential_rejected'], ['AccountNotFound', 'account_not_found'], ['EgressDenied', 'egress_denied'], ['ProviderUnreachable', 'provider_unreachable'], ['DriverUnavailable', 'driver_unavailable'], ['ValueError', 'execution_failed']] as const) {
    nextFailure = name;
    const status = await testConnection(teradata, `test-td-${name}`);
    assert.deepEqual([status.state, status.failureCode], ['failed', code], JSON.stringify({ name, doubleErrors, events: events.slice(-3) }));
    const failed = await call(s => selectRun(s, WS, status.run.id));
    assert.equal(failed?.failure?.message, `The function raised ${name}.`);
    neverLeaks('operação', JSON.stringify(status));
  }
  await assert.rejects(call(s => database.schemas(s, ana, teradata.ref.id, {}, ctx)).then(unwrap), { status: 409 }, 'sem descoberta confirmada');
});

test('confirmed discovery, foreign catalog and SELECT pushed in the Teradata dialect (TOP, double quotes, bind ?); rejected writing; without the driver the query is refused with the reason', async () => {
  const status = await testConnection(teradata, 'test-td-ok');
  assert.deepEqual([status.state, status.failureCode], ['succeeded', null], JSON.stringify({ doubleErrors, events: events.slice(-3) }));
  const fcat = await call(async s => unwrap(await foreign.create(s, ana, { name: 'sales_td', connection: teradata.ref.id }, 'fc-td', ctx)));
  assert.deepEqual([fcat.driver, fcat.schemas, fcat.tables], ['teradata', 1, 1]);
  const outcome = await runQuery(ana, "SELECT id, name FROM sales_td.sales.orders WHERE id > 1 AND name LIKE 'd%' ORDER BY id LIMIT 5");
  assert.ok(outcome.ok, JSON.stringify(outcome)); await run();
  const finished = await call(s => selectRun(s, WS, outcome.value.run.ref.id));
  assert.equal(finished?.state, 'succeeded', JSON.stringify({ failure: finished?.failure, doubleErrors, events: events.slice(-5) }));
  assert.deepEqual(executed.at(-1), { sql: 'SELECT TOP 5 "id", "name" FROM "sales"."orders" WHERE ("id" > 1 AND "name" LIKE ?) ORDER BY "id" ASC', args: ['d%'] });
  const page = unwrap(await call(s => catalog.readResult(s, ana, outcome.value.run.ref.id, { limit: 10 }, ctx)));
  assert.deepEqual(page.rows.map(r => r.map(c => c.value)), [['2', 'dois']]);
  assert.ok(await call(s => catalog.readResult(s, stranger, outcome.value.run.ref.id, { limit: 10 }, ctx)) instanceof Denied);
  const write = await runQuery(ana, 'DELETE FROM sales_td.sales.orders');
  assert.ok(!write.ok && write.refusal.status === 403, JSON.stringify(write));
  // Driver uninstalled afterwards: query is refused with motive before any run.
  uninstallDriver();
  const runsBefore = (await call(s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n;
  const refused = await runQuery(ana, 'SELECT id FROM sales_td.sales.orders');
  assert.ok(!refused.ok && refused.refusal.status === 422 && /DRIVER_NOT_INSTALLED/.test(JSON.stringify(refused.refusal)), JSON.stringify(refused));
  assert.equal((await call(s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n, runsBefore, 'No run was born');
  installDriver();
});

test('the credentials never appear: entire database, events, lots of capacity and SQL executed', async () => {
  const everything = await call(async s => JSON.stringify({
    operations: (await s.query('SELECT to_jsonb(o) AS row FROM dados.database_operations o')).rows, audit: (await s.query('SELECT to_jsonb(a) AS row FROM fundacao.audit a')).rows,
    runs: (await s.query('SELECT to_jsonb(r) AS row FROM fundacao.runs r')).rows, attempts: (await s.query('SELECT to_jsonb(r) AS row FROM fundacao.run_attempts r')).rows,
    results: (await s.query('SELECT to_jsonb(r) AS row FROM dados.results r')).rows, connections: (await s.query('SELECT to_jsonb(c) AS row FROM dados.database_connections c')).rows,
    foreign: (await s.query('SELECT to_jsonb(f) AS row FROM dados.foreign_catalogs f')).rows,
  }));
  neverLeaks('banco', everything); neverLeaks('eventos', JSON.stringify(events)); neverLeaks('lotes', JSON.stringify(seenPools)); neverLeaks('SQL', JSON.stringify(executed));
  assert.ok(everything.includes(`dbconn-${teradata.ref.id}`));
  assert.deepEqual(doubleErrors, []);
  const forged = signDatabaseCapability(key, { v: 1, tenantId: A, workspaceId: WS, connectionId: teradata.ref.id, runId: 'r', attemptId: 'a', fencingToken: 1, host: 'evil.internal', port: 443, expiresAt: clock.current.getTime() + 10000, nonce: randomUUID() }, clock.current.getTime());
  assert.equal(await authorization(verifyDatabaseCapability(key, forged, clock.current.getTime())!), false);
});
