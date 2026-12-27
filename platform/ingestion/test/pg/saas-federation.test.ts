// Snowflake and BigQuery in Foreign Catalog (DAT-248, slice 6) with false credentials, without network: Real PostgreSQL for persistence/RLS, real safe,
// real dispatcher with preparation and authorization of truth; the sandbox is a stuntman that confers what the worker would receive (lot of capabilities)
// `managed` by driver authority, credentials only by the vault id, SELECT translated into the dialect) and responds as the driver would respond (discovered,
// or closed class of failure). Proof: host derived and never typed, credentials that does not appear in response, operation, audit, run or event,
// closed codes (credential_rejected, account_not_found, egress_denied, credential_missing before any run), foreign catalog and SELECT in both dialects.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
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

const root = fileURLToPath(new URL('../../../../', import.meta.url)), key = randomBytes(32), clock = { current: new Date() };
const policyKey = randomBytes(32), policy = { versionKey: policyKey, now: () => clock.current };
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => clock.current });
const ana = identityOf(A, 'ana'), stranger = identityOf(A, 'stranger', { groups: [] });
const ctx = { requestId: 'saas-proof' };
// False credentials with unique marks: none of them can appear outside the vault.
const PEM = `-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC-${randomUUID()}\n-----END PRIVATE KEY-----\n`;
const SA_PRIVATE = `-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQD-${randomUUID()}\n-----END PRIVATE KEY-----\n`;
const SA = { type: 'service_account', project_id: 'my-project', private_key_id: 'k1', private_key: SA_PRIVATE, client_email: 'svc@my-project.iam.gserviceaccount.com', client_id: '1', token_uri: 'https://oauth2.googleapis.com/token' };
const marks = [PEM.split('\n')[1]!, SA_PRIVATE.split('\n')[1]!];
const discovered: Record<string, Array<{ schema: string; name: string; columns: LogicalColumn[] }>> = {
  snowflake: [{ schema: 'PUBLIC', name: 'ORDERS', columns: [{ name: 'ID', type: 'integer', nullable: false }, { name: 'NAME', type: 'string', nullable: true }] }],
  bigquery: [{ schema: 'sales', name: 'orders', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'name', type: 'string', nullable: true }] }],
};
let backend: Awaited<ReturnType<typeof fakeBackend>>, world: Awaited<ReturnType<typeof buildWorld>>, scanner: ReturnType<typeof createWorkScanner>;
let catalog: ReturnType<typeof createCatalogService>, database: ReturnType<typeof createDatabaseService>, foreign: ReturnType<typeof createForeignCatalogService>, queries: ReturnType<typeof createQueriesService>, dispatcher: ReturnType<typeof createDispatcher>;
let authorization: ReturnType<typeof createDatabaseCapabilityAuthorization>;
const events: unknown[] = [], doubleErrors: string[] = [], executed: Array<{ driver: string; sql: string; args: unknown[] }> = [], seenPools: Array<Record<string, string[]>> = [];
/** What the driver would "respond" in the next attempt: null = success; otherwise the name of the closed class that the worker would raise. */
let nextFailure: string | null = null;
const call = <T>(fn: (s: Parameters<Parameters<typeof world.app.withTenant>[1]>[0]) => Promise<T>) => world.app.withTenant(A, fn);

before(async () => {
  backend = await fakeBackend();
  const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
  catalog = createCatalogService({ cursorKey: key, policy, now: () => clock.current, publisher: new PolarisSnapshotPublisher({ s3: backend.s3, polaris: backend.polaris }) });
  const ports = commitPortsOf({ gateway, polaris: backend.polaris }, catalog);
  world = await buildWorld({ clock, policyKey, secrets, outputs: ports.outputs, publisher: createSnapshotCommitPublisher(ports.publication) });
  // No administrative list and no test mode: the SaaS destination comes only from the driver.
  database = createDatabaseService({ catalog, runs: world.runs, policy, now: () => clock.current, destinations: [], enabled: true, secrets });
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
      await publishPolicy(s, admin, { policyId: `saas-proof-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: [...ops], allowedColumns: ['ID', 'NAME', 'id', 'name'] });
    await catalog.ensureDefaultNamespaces(s, WS, { principal: admin.actor, requestId: ctx.requestId });
  });
  scanner = createWorkScanner({ connectionString: world.testDb.systemUrl });
  const opts = { db: world.app, policy, capabilityKey: key, destinations: [], subject: 'svc-dispatcher', now: () => clock.current, secrets };
  authorization = createDatabaseCapabilityAuthorization(opts);
  dispatcher = createDispatcher({ log: e => events.push(e), db: world.app, runs: world.runs, scanner, secrets, profiles: loadProfiles(root, { database: true, libs: 'trust' }), actor: { subjectId: 'svc-dispatcher', workerId: 'saas-proof' }, maxParallel: 1, now: () => clock.current,
    prepareSandbox: createDatabaseSandboxPreparation(opts), outputs: createOutputPreparer({ gateway, stage: backend.stage }),
    results: { accept: (scope, spec, value) => world.app.withTenant(scope.tenantId, s => database.acceptResult(s, scope.workspaceId, scope.runId, scope.attemptId, spec, value)) },
    sandbox: async args => {
      try {
      // What the SaaS worker gets: no loose capacity, a lot by driver authority, the credential only by the vault id, TLS always.
      const config = JSON.parse((args.job.parameters.config as { value: string }).value);
      assert.equal(args.job.secrets.__database_egress, undefined, 'SaaS does not receive single database capacity');
      const pool = JSON.parse(args.job.secrets[DATABASE_CAPABILITY_POOL]!) as Record<string, string[]>;
      seenPools.push(pool);
      const authorities = config.driver === 'snowflake' ? [`${config.host}:443`] : ['bigquery.googleapis.com:443', 'oauth2.googleapis.com:443'];
      assert.deepEqual(Object.keys(pool).sort(), [...authorities].sort());
      for (const authority of authorities) {
        assert.equal(pool[authority]!.length, SAAS_CAPABILITIES_PER_AUTHORITY);
        const first = verifyDatabaseCapability(key, pool[authority]![0]!, clock.current.getTime());
        assert.ok(first && first.kind === 'managed' && first.tls === true && `${first.host}:${first.port}` === authority, authority);
        assert.ok(await authorization(first!), 'each authority of the lot is authorised live');
        assert.equal(new Set(pool[authority]!.map(t => verifyDatabaseCapability(key, t, clock.current.getTime())?.nonce)).size, SAAS_CAPABILITIES_PER_AUTHORITY, 'a nonce per capacity');
        // Outside the driver authorities (internal name, other domain, Google's emitter on a Snowflake connection): the authorization denies it, even with valid signature.
        for (const host of ['evil.internal', 'storage.googleapis.com', config.driver === 'snowflake' ? 'oauth2.googleapis.com' : 'acme.snowflakecomputing.com'])
          assert.equal(await authorization({ ...first!, host, nonce: randomUUID() }), false, host);
        const { kind: _k, tls: _t, ...plain } = first!;
        assert.equal(await authorization(plain), false, 'seat capacity (no type) is not used for SaaS');
      }
      assert.equal(config.tls, true);
      const credential = args.job.secrets[config.passwordId];
      assert.equal(credential, config.driver === 'snowflake' ? PEM : JSON.stringify(SA), 'the worker receives the vault credential by reference to the');
      assert.ok(!JSON.stringify(config).includes(credential), 'configuration never loads the credential');
      if (nextFailure) { const name = nextFailure; nextFailure = null; return { outcome: 'user_error', exitCode: 10, durationMs: 1, error: { errorClass: 'function', message: `The function raised ${name}.` } }; }
      if (config.operation === 'test') return { outcome: 'ok', exitCode: 0, durationMs: 1, value: { tables: discovered[config.driver] }, resultDigest: `sha256:${'0'.repeat(64)}`, files: [] };
      assert.equal(config.operation, 'query');
      executed.push({ driver: config.driver, sql: config.sql, args: config.args });
      const columns = config.columns as LogicalColumn[];
      return { outcome: 'ok', exitCode: 0, durationMs: 1, value: { columns, rows: [['2', 'two']] }, resultDigest: `sha256:${'0'.repeat(64)}`, files: [] };
      } catch (error) {
        // Double assertion: visible test failure (never a stuck run); run ends as function error.
        doubleErrors.push(String((error as Error).stack ?? error));
        return { outcome: 'user_error', exitCode: 10, durationMs: 1, error: { errorClass: 'function', message: 'The function raised SandboxDoubleAssertion.' } };
      }
    } });
});
after(async () => { await scanner?.close(); await world?.close(); await backend?.close(); });
const run = async () => { await dispatcher.tick(); await dispatcher.idle(); };
const neverLeaks = (label: string, text: string) => { for (const mark of marks) assert.ok(!text.includes(mark), `${label} cannot contain the credential`); };
const runQuery = async (identity: typeof ana, sql: string) => {
  const saved = await call(async s => unwrap(await queries.save(s, identity, { queryId: `q-${randomUUID()}`, sql, dialect: 'duckdb', parameters: null, parameterDefaults: {}, datasets: [], context: {} }, `save-${randomUUID()}`, ctx)));
  return call(s => queries.run(s, identity, { query: saved.ref, parameters: {}, budget: { cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 } }, `run-${randomUUID()}`, ctx));
};
const testConnection = async (connection: DatabaseConnection, key: string) => {
  const op = await call(async s => unwrap(await database.submit(s, ana, connection.ref.id, 'test', {}, key, connection.revision, ctx)));
  await run();
  return call(async s => unwrap(await database.getOperation(s, ana, op.ref.id, ctx)));
};
let snowflake: DatabaseConnection, bigquery: DatabaseConnection;

test('Snowflake and BigQuery connection: host derived from conta/projeto and never typed; form of the verified credentials; the answer only brings the reference to the vault', async () => {
  const sf = { name: 'Vendas SF', driver: 'snowflake', account: 'MyOrg-MyAccount', warehouse: 'COMPUTE_WH', role: 'ANALYST', database: 'SALES', username: 'reader', auth: 'key_pair', password: PEM };
  for (const [label, body, status] of [
    ['host digitado', { ...sf, host: 'evil.internal', port: 443 }, 400], ['conta inválida', { ...sf, account: 'my org' }, 400], ['sem conta', { ...sf, account: undefined }, 400],
    ['auth de BigQuery no Snowflake', { ...sf, auth: 'service_account_json' }, 400], ['par de chaves com senha comum', { ...sf, password: 'senha-comum' }, 400], ['chave cifrada', { ...sf, password: '-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----' }, 400],
    ['clássico com conta', { name: 'x', driver: 'postgresql', host: '8.8.8.8', port: 5432, database: 'd', username: 'u', password: 'p', account: 'acme' }, 400],
    ['projeto inválido', { name: 'BQ', driver: 'bigquery', database: 'My Project', auth: 'service_account_json', password: JSON.stringify(SA) }, 400],
    ['service account sem emissor do Google', { name: 'BQ', driver: 'bigquery', database: 'my-project', auth: 'service_account_json', password: JSON.stringify({ ...SA, token_uri: 'https://evil.test/token' }) }, 400],
    ['service account que não é JSON', { name: 'BQ', driver: 'bigquery', database: 'my-project', auth: 'service_account_json', password: 'segredo-solto' }, 400],
  ] as const) {
    await assert.rejects(call(s => database.create(s, ana, body, `bad-${label}`, ctx)), (error: unknown) => { assert.ok(error instanceof Refusal, label); assert.equal(error.status, status, label); neverLeaks(label, JSON.stringify(error)); return true; });
  }
  snowflake = await call(async s => unwrap(await database.create(s, ana, sf, 'create-sf', ctx)));
  assert.deepEqual([snowflake.driver, snowflake.host, snowflake.port, snowflake.account, snowflake.warehouse, snowflake.role, snowflake.auth, snowflake.password.id], ['snowflake', 'myorg-myaccount.snowflakecomputing.com', 443, 'MyOrg-MyAccount', 'COMPUTE_WH', 'ANALYST', 'key_pair', `dbconn-${snowflake.ref.id}`]);
  bigquery = await call(async s => unwrap(await database.create(s, ana, { name: 'Vendas BQ', driver: 'bigquery', database: 'my-project', auth: 'service_account_json', password: JSON.stringify(SA) }, 'create-bq', ctx)));
  assert.deepEqual([bigquery.driver, bigquery.host, bigquery.port, bigquery.username, bigquery.auth], ['bigquery', 'bigquery.googleapis.com', 443, undefined, 'service_account_json']);
  neverLeaks('conexões', JSON.stringify([snowflake, bigquery]));
  assert.ok(!JSON.stringify([snowflake, bigquery]).includes('client_email'));
  const listed = await call(s => database.list(s, ana, {}, ctx));
  assert.equal(listed.items.length, 2);
  neverLeaks('lista', JSON.stringify(listed));
});

test('connection test to the credentials: the driver refuses → credential_rejected; nonexistent account → account_not_found; gateway → egress_denied; nothing from the provider exits', async () => {
  for (const [name, code] of [['CredentialRejected', 'credential_rejected'], ['AccountNotFound', 'account_not_found'], ['EgressDenied', 'egress_denied'], ['ProviderUnreachable', 'provider_unreachable'], ['DriverUnavailable', 'driver_unavailable'], ['ValueError', 'execution_failed']] as const) {
    nextFailure = name;
    const status = await testConnection(snowflake, `test-sf-${name}`);
    assert.deepEqual([status.state, status.failureCode], ['failed', code], JSON.stringify({ name, doubleErrors, events: events.slice(-3) }));
    const failed = await call(s => selectRun(s, WS, status.run.id));
    assert.equal(failed?.failure?.message, `The function raised ${name}.`, 'only the name of the class reaches the run');
    neverLeaks('operação', JSON.stringify(status));
  }
  nextFailure = 'CredentialRejected';
  assert.equal((await testConnection(bigquery, 'test-bq-rejected')).failureCode, 'credential_rejected');
  await assert.rejects(call(s => database.schemas(s, ana, snowflake.ref.id, {}, ctx)).then(unwrap), { status: 409 }, 'sem descoberta confirmada');
  await assert.rejects(call(s => foreign.create(s, ana, { name: 'sales_sf', connection: snowflake.ref.id }, 'fc-early', ctx)).then(unwrap), { status: 409 });
});

test('credential_missing before any run: connection to deleted SecretRef responds 422 and does not create operation', async () => {
  const id = `sf-key-${randomUUID().slice(0, 8)}`;
  const ref = await call(s => secrets.put(s, { actor: ana.principal, requestId: ctx.requestId }, { workspaceId: WS, id, revision: '1', value: PEM }));
  const byRef = await call(async s => unwrap(await database.create(s, ana, { name: 'SF por referência', driver: 'snowflake', account: 'acme', database: 'SALES', username: 'reader', auth: 'key_pair', password: ref }, 'create-sf-ref', ctx)));
  assert.deepEqual(byRef.password, ref);
  await call(s => secrets.revoke(s, { actor: ana.principal, requestId: ctx.requestId }, WS, ref));
  const before = await call(s => s.query('SELECT count(*)::int AS n FROM dados.database_operations'));
  await assert.rejects(call(s => database.submit(s, ana, byRef.ref.id, 'test', {}, 'test-missing', byRef.revision, ctx)).then(unwrap), (error: unknown) => error instanceof Refusal && error.status === 422 && error.code === 'credential_missing');
  const after = await call(s => s.query('SELECT count(*)::int AS n FROM dados.database_operations'));
  assert.equal(after.rows[0]!.n, before.rows[0]!.n, 'no operation was born');
});

test('descoberta confirmada, foreign catalog e SELECT empurrado no dialeto certo (aspas duplas e ? no Snowflake; crase e %s no BigQuery)', async () => {
  for (const [connection, name, sql, expectedSql, expectedArgs] of [
    [snowflake, 'sales_sf', "SELECT id, name FROM sales_sf.public.orders WHERE id > 1 AND name LIKE 't%' ORDER BY id LIMIT 5", `SELECT "ID", "NAME" FROM "PUBLIC"."ORDERS" WHERE ("ID" > 1 AND "NAME" LIKE ?) ORDER BY "ID" ASC LIMIT 5`, ['t%']],
    [bigquery, 'sales_bq', "SELECT id, name FROM sales_bq.sales.orders WHERE name = 'two'", 'SELECT `id`, `name` FROM `sales`.`orders` WHERE `name` = %s LIMIT 100001', ['two']],
  ] as const) {
    const status = await testConnection(connection, `test-ok-${name}`);
    assert.deepEqual([status.state, status.failureCode], ['succeeded', null], JSON.stringify({ name, doubleErrors, events: events.slice(-3) }));
    const fcat = await call(async s => unwrap(await foreign.create(s, ana, { name, connection: connection.ref.id }, `fc-${name}`, ctx)));
    assert.deepEqual([fcat.driver, fcat.schemas, fcat.tables], [connection.driver, 1, 1]);
    const outcome = await runQuery(ana, sql);
    assert.ok(outcome.ok, JSON.stringify(outcome));
    await run();
    const finished = await call(s => selectRun(s, WS, outcome.value.run.ref.id));
    assert.equal(finished?.state, 'succeeded', JSON.stringify({ failure: finished?.failure, events: events.slice(-5) }));
    assert.deepEqual(executed.at(-1), { driver: connection.driver, sql: expectedSql, args: expectedArgs });
    const page = unwrap(await call(s => catalog.readResult(s, ana, outcome.value.run.ref.id, { limit: 10 }, ctx)));
    assert.deepEqual(page.rows.map(r => r.map(c => c.value)), [['2', 'two']]);
    assert.ok(await call(s => catalog.readResult(s, stranger, outcome.value.run.ref.id, { limit: 10 }, ctx)) instanceof Denied);
    // Writing refused; ingestion (outside this slice) refused with closed code, without run.
    const write = await runQuery(ana, `DELETE FROM ${name}.${connection.driver === 'snowflake' ? 'public' : 'sales'}.orders`);
    assert.ok(!write.ok && write.refusal.status === 403, JSON.stringify(write));
  }
  // Query that fails the driver: run fails with the class closed and without result.
  nextFailure = 'ProviderUnreachable';
  const broken = await runQuery(ana, 'SELECT id FROM sales_sf.public.orders');
  assert.ok(broken.ok); await run();
  const failed = await call(s => selectRun(s, WS, broken.value.run.ref.id));
  assert.deepEqual([failed?.state, failed?.failure?.message], ['failed', 'The function raised ProviderUnreachable.']);
  assert.ok(await call(s => catalog.readResult(s, ana, broken.value.run.ref.id, { limit: 10 }, ctx)) instanceof Denied);
});

test('credentials never appears: entire database (operations, audit, runs, attempts, connections, results), dispatcher events, capacity lots and SQL executed', async () => {
  const everything = await call(async s => JSON.stringify({
    operations: (await s.query('SELECT to_jsonb(o) AS row FROM dados.database_operations o')).rows,
    audit: (await s.query('SELECT to_jsonb(a) AS row FROM fundacao.audit a')).rows,
    runs: (await s.query('SELECT to_jsonb(r) AS row FROM fundacao.runs r')).rows,
    attempts: (await s.query('SELECT to_jsonb(r) AS row FROM fundacao.run_attempts r')).rows,
    results: (await s.query('SELECT to_jsonb(r) AS row FROM dados.results r')).rows,
    connections: (await s.query('SELECT to_jsonb(c) AS row FROM dados.database_connections c')).rows,
    foreign: (await s.query('SELECT to_jsonb(f) AS row FROM dados.foreign_catalogs f')).rows,
  }));
  neverLeaks('banco', everything);
  assert.ok(!everything.includes(SA.client_email), 'nor does the e-mail of service account exit the vault');
  neverLeaks('eventos do dispatcher', JSON.stringify(events));
  neverLeaks('lotes de capacidade', JSON.stringify(seenPools));
  neverLeaks('SQL executado', JSON.stringify(executed));
  assert.ok(everything.includes(`dbconn-${snowflake.ref.id}`) && everything.includes(`dbconn-${bigquery.ref.id}`), 'only the safe reference appears');
  assert.ok(seenPools.length >= 4);
  // The trail guard only the payload digest (driver and type of credentials; never the value): three SaaS creations, no secret text.
  const created = await call(s => s.query("SELECT payload_digest FROM fundacao.audit WHERE operation='database.connection.create' AND decision='allowed'"));
  assert.ok(created.rows.length >= 3 && created.rows.every(r => /^sha256:[a-f0-9]{64}$/.test(r.payload_digest)));
  // The signature of a capacity with the internal host never authorizes, even for the right connection.
  const forged = signDatabaseCapability(key, { v: 1, kind: 'managed', tls: true, tenantId: A, workspaceId: WS, connectionId: snowflake.ref.id, runId: 'r', attemptId: 'a', fencingToken: 1, host: 'evil.internal', port: 443, expiresAt: clock.current.getTime() + 10000, nonce: randomUUID() }, clock.current.getTime());
  assert.equal(await authorization(verifyDatabaseCapability(key, forged, clock.current.getTime())!), false);
});
