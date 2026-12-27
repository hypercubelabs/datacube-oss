// Real PostgreSQL for persistence/RLS; sandbox, S3 and Polaris are explicit doubles in this file.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildWorld, A, B, WS, identityOf } from '../../../runs/test/pg/world.ts';
import { adminContext, manifestFor, refOf, poolCeiling } from '../../../runs/src/testing.ts';
import { createRunsService, createSnapshotCommitPublisher, createWorkScanner, databaseRuntimeRef, getArtifact, registerArtifact, registerEngine, registerComputePool, selectRun } from '../../../runs/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../secrets/src/index.ts';
import { createCatalogService, unwrap, Denied } from '../../../catalog/src/index.ts';
import { grantMembership } from '../../../identity/src/index.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { StorageGateway, PolarisSnapshotPublisher, commitPortsOf } from '../../../storage/src/index.ts';
import { digest } from '../../../contracts-ts/src/index.ts';
import type { DatabaseConnection, DatabaseIngestionRequest, DatabaseOperation, TypedValue } from '../../../contracts-ts/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDatabaseSandboxPreparation, createDatabaseCapabilityAuthorization } from '../../../../workers/dispatcher/src/database.ts';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDatabaseService } from '../../src/database-service.ts';
import { createIngestionService } from '../../src/service.ts';
import { verifyDatabaseCapability } from '../../src/database-egress.ts';
const root = fileURLToPath(new URL('../../../../', import.meta.url)), key = randomBytes(32), clock = { current: new Date() };
const policyKey = randomBytes(32), policy = { versionKey: policyKey, now: () => clock.current };
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => clock.current });
const destinations = [{ host: '127.0.0.1', port: 55481, addresses: ['127.0.0.1'], tls: false, allowLoopback: true }];
const ana = identityOf(A, 'ana'), stranger = identityOf(A, 'stranger', { groups: [] });
const ctx = { requestId: 'database-proof' };
const columns = [{ name: 'id', type: 'integer' as const, nullable: false }, { name: 'value', type: 'string' as const, nullable: true }];
let backend: Awaited<ReturnType<typeof fakeBackend>>, world: Awaited<ReturnType<typeof buildWorld>>, scanner: ReturnType<typeof createWorkScanner>, service: ReturnType<typeof createDatabaseService>, dispatcher: ReturnType<typeof createDispatcher>;
const events: unknown[] = [];
let sandboxCalls = 0;
let connection: DatabaseConnection, failNext = false, nextRows = 2, nextWatermark = '2', beforeResult: undefined | (() => Promise<void>);
const call = <T>(fn: (s: Parameters<Parameters<typeof world.app.withTenant>[1]>[0]) => Promise<T>) => world.app.withTenant(A, fn);
before(async () => {
    backend = await fakeBackend();
    const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
    const catalog = createCatalogService({ cursorKey: key, policy, now: () => clock.current, publisher: new PolarisSnapshotPublisher({ s3: backend.s3, polaris: backend.polaris }) });
    const ports = commitPortsOf({ gateway, polaris: backend.polaris }, catalog);
    world = await buildWorld({ clock, policyKey, secrets, outputs: ports.outputs, publisher: createSnapshotCommitPublisher(ports.publication) });
    service = createDatabaseService({ catalog, runs: world.runs, policy, now: () => clock.current, destinations, enabled: true, secrets });
    const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
    for (const tenant of [A, B])
        await world.app.withTenant(tenant, async (s) => {
            const admin = adminContext(tenant, WS);
            await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
            await secrets.put(s, admin, { workspaceId: WS, id: 'source-db', revision: '1', value: 'fixture-password' });
            await registerEngine(s, admin, WS, adapter.engine);
            await registerComputePool(s, admin, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: poolCeiling });
            await registerArtifact(s, admin, { manifest: manifestFor(refOf(tenant, WS, 'runtime', 'database-python'), 'runtime', tenant===A?'sha256:68d9c981a5bbb1babda85af3e365fc1271cc1915263ac2674cf3c2a27a6e5d31':adapter.engine.runtimeDigest) });
            if(tenant===A)await registerArtifact(s,admin,{manifest:manifestFor(refOf(tenant,WS,'runtime','database-python','2'),'runtime',adapter.engine.runtimeDigest)});
            // USE CATALOG and USE SCHEMA (#414, DAT-262): read the table that the load created asks for both, as in Datacube Catalog.
            for (const [kind, ops] of [['connector', ['create']], ['pipeline', ['execute']], ['dataset', ['create', 'read', 'write', 'replace_snapshot']], ['schema', ['create', 'use_schema']], ['catalog', ['use_catalog']], ['secret', ['use']]] as const)
                await publishPolicy(s, admin, { policyId: `database-proof-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: [...ops], allowedColumns: ['id', 'value'] });
            await catalog.ensureDefaultNamespaces(s, WS, { principal: admin.actor, requestId: ctx.requestId });
        });
    scanner = createWorkScanner({ connectionString: world.testDb.systemUrl });
    const opts = { db: world.app, policy, capabilityKey: key, destinations, subject: 'svc-dispatcher', now: () => clock.current }, authorization = createDatabaseCapabilityAuthorization(opts);
    dispatcher = createDispatcher({ log: e => events.push(e), db: world.app, runs: world.runs, scanner, secrets, profiles: loadProfiles(root, { database: true, libs: 'trust' }), actor: { subjectId: 'svc-dispatcher', workerId: 'database-proof' }, maxParallel: 1, now: () => clock.current, prepareSandbox: createDatabaseSandboxPreparation(opts), outputs: createOutputPreparer({ gateway, stage: backend.stage }), results: { accept: (scope, spec, value) => world.app.withTenant(scope.tenantId, s => service.acceptResult(s, scope.workspaceId, scope.runId, scope.attemptId, spec, value)) }, sandbox: async (args) => {
            sandboxCalls++;
            const config = JSON.parse((args.job.parameters.config as {
                value: string;
            }).value);
            const token = args.job.secrets.__database_egress!;
            const capability = verifyDatabaseCapability(key, token, clock.current.getTime());
            assert.ok(capability);
            assert.ok(await authorization(capability));
            assert.equal(args.job.secrets['source-db'], 'fixture-password');
            await beforeResult?.();
            if (failNext) {
                failNext = false;
                return { outcome: 'user_error', exitCode: 10, durationMs: 1 };
            }
            const value = config.operation === 'test' ? { tables: [{ schema: 'public', name: 'sales', columns }] } : { rows: nextRows, watermark: { type: 'integer', value: nextWatermark } satisfies TypedValue };
            return { outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: digest(value), files: config.operation === 'test' ? [] : [{ name: `${config.dataset}.parquet`, bytes: Buffer.from('PAR1|database-double') }] };
        } });
});
after(async () => { await scanner?.close(); await world?.close(); await backend?.close(); });
const run = async () => { await dispatcher.tick(); await dispatcher.idle(); };
const status = (id: string) => call(async (s) => unwrap(await service.getOperation(s, ana, id, ctx)));
const body = (mode: 'full' | 'incremental'): DatabaseIngestionRequest => ({ sourceSchema: 'public', sourceTable: 'sales', target: { catalog: 'workspace', schema: 'default', table: 'sales' }, mode, watermarkColumn: 'id' });
test('connection: reference only password, creator reads, isolamento/RLS, replay and discovery confirmed', async () => {
    const request = { name: 'Sales', driver: 'postgresql', host: '127.0.0.1', port: 55481, database: 'sales', username: 'reader', password: { provider: 'local', id: 'source-db', revision: '1' } };
    connection = await call(async (s) => unwrap(await service.create(s, ana, request, 'create-connection', ctx)));
    assert.deepEqual(await call(async (s) => unwrap(await service.create(s, ana, request, 'create-connection', ctx))), connection);
    assert.ok(await call(s => service.get(s, stranger, connection.ref.id, ctx)) instanceof Denied);
    assert.ok(await world.app.withTenant(B, s => service.get(s, identityOf(B, 'ana'), connection.ref.id, ctx)) instanceof Denied);
    assert.equal((await world.app.withTenant(B, s => s.query('SELECT * FROM dados.database_connections WHERE connection_id=$1', [connection.ref.id]))).rows.length, 0);
    await assert.rejects(call(s => service.create(s, ana, { ...request, name: 'other' }, 'create-connection', ctx)), { code: 'idempotency_conflict' });
    await assert.rejects(call(s => service.create(s, ana, { ...request, password: '' }, 'bad-secret', ctx)), { code: 'invalid_schema' });
    const check = await call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'test', {}, 'test-connection', 1, ctx)));
    assert.equal((await call(s=>selectRun(s,WS,check.run.id)))?.spec.runtime.version,'2');
    assert.equal((await call(s=>getArtifact(s,WS,'runtime','database-python','1')))?.manifest.digest,'sha256:68d9c981a5bbb1babda85af3e365fc1271cc1915263ac2674cf3c2a27a6e5d31');
    assert.equal((await world.app.withTenant(B,s=>databaseRuntimeRef(s,WS))).version,'1');
    await call(async s=>{
      await databaseRuntimeRef(s,WS);
      const other=await call(t=>t.query<{ acquired:boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['database-runtime:'+A+':'+WS]));
      assert.equal(other.rows[0]?.acquired,false);
    });
    await assert.rejects(call(s=>s.query(`INSERT INTO fundacao.runs
     SELECT (jsonb_populate_record(NULL::fundacao.runs,to_jsonb(r)||jsonb_build_object('spec',
      jsonb_set(jsonb_set(r.spec,'{runtime,version}',to_jsonb('1'::text)),'{runtimeDigest}',to_jsonb($2::text))))).*
     FROM fundacao.runs r WHERE r.tenant_id=$3 AND r.workspace_id=$4 AND r.run_id=$1`,
     [check.run.id,'sha256:68d9c981a5bbb1babda85af3e365fc1271cc1915263ac2674cf3c2a27a6e5d31',A,WS])),/runtime database-python@1 mudou/);
    await assert.rejects(call(s => service.schemas(s, ana, connection.ref.id, {}, ctx)), { code: 'invalid_transition' });
    await run();
    assert.equal((await status(check.ref.id)).state, 'succeeded', JSON.stringify({ events, run: (await call(s => selectRun(s, WS, check.run.id)))?.failure }));
    assert.deepEqual(unwrap(await call(s => service.schemas(s, ana, connection.ref.id, {}, ctx))).items, ['public']);
});
test('password typed: goes to the vault in the same transaction, only the reference stays and returns; exchange with If-Match revokes the previous one; never in audit or error', async () => {
    const typed = 'senha-digitada-xyz-123';
    const request = { name: 'Digitada', driver: 'postgresql', host: '127.0.0.1', port: 55481, database: 'sales', username: 'reader', password: typed };
    const created = await call(async (s) => unwrap(await service.create(s, ana, request, 'create-typed', ctx)));
    assert.equal(created.password.provider, 'local');
    assert.equal(created.password.id, `dbconn-${created.ref.id}`);
    assert.equal(JSON.stringify(created).includes(typed), false);
    assert.deepEqual(await call(async (s) => unwrap(await service.create(s, ana, request, 'create-typed', ctx))), created);
    const row = (await world.app.withTenant(A, s => s.query('SELECT spec FROM dados.database_connections WHERE connection_id=$1', [created.ref.id]))).rows[0];
    assert.equal(JSON.stringify(row!.spec).includes(typed), false);
    // The password exists in the vault (resolvable for the admission of run) and the owner has use of it.
    assert.ok(await world.app.withTenant(A, s => secrets.lookup(s, WS, created.password)));
    // Never in audit, idempotence or error.
    for (const table of ['fundacao.audit', 'fundacao.idempotency'])
        assert.equal((await world.testDb.admin.query(`SELECT 1 FROM ${table} WHERE (to_jsonb(${table.split('.')[1]}))::text LIKE $1`, [`%${typed}%`])).rowCount, 0, table);
    const failure = await call(s => service.changePassword(s, ana, created.ref.id, { password: 'x' }, 99, 'pw-stale', ctx)).catch((e: unknown) => e);
    assert.equal((failure as { code?: string }).code, 'revision_conflict');
    assert.equal(JSON.stringify(failure instanceof Error ? failure.message : failure).includes('x'.repeat(9)), false);
    // Exchange: new revision, mandatory If-Match, other person not exchange, previous review revoked.
    const changed = await call(async (s) => unwrap(await service.changePassword(s, ana, created.ref.id, { password: 'outra-senha-456' }, created.revision, 'pw-1', ctx)));
    assert.equal(changed.revision, created.revision + 1);
    assert.equal(changed.password.revision, '2');
    assert.equal(JSON.stringify(changed).includes('outra-senha-456'), false);
    assert.deepEqual(await call(async (s) => unwrap(await service.changePassword(s, ana, created.ref.id, { password: 'outra-senha-456' }, created.revision, 'pw-1', ctx))), changed);
    assert.ok(await call(s => service.changePassword(s, stranger, created.ref.id, { password: 'zzz' }, changed.revision, 'pw-2', ctx)) instanceof Denied);
    assert.equal(await world.app.withTenant(A, s => secrets.lookup(s, WS, created.password)), null);
    assert.ok(await world.app.withTenant(A, s => secrets.lookup(s, WS, changed.password)));
    await assert.rejects(call(s => service.changePassword(s, ana, created.ref.id, { password: '' }, changed.revision, 'pw-3', ctx)), { code: 'invalid_schema' });
});

test('connection editing: owner changes host, port, database, user and optional password; unapproved destination, other person and other tenant refused; password never returns', async () => {
    const created = await call(async (s) => unwrap(await service.create(s, ana, { name: 'Editável', driver: 'postgresql', host: '127.0.0.1', port: 55481, database: 'sales', username: 'reader', password: 'senha-original-777' }, 'create-edit', ctx)));
    const edit = { name: 'Editada', host: '127.0.0.1', port: 55481, database: 'sales2', username: 'reader' };
    // No password in the body: keeps the current reference, ups the review and changes only the requested fields.
    const kept = await call(async (s) => unwrap(await service.update(s, ana, created.ref.id, edit, created.revision, 'edit-1', ctx)));
    assert.equal(kept.revision, created.revision + 1);
    assert.deepEqual([kept.name, kept.database, kept.username], ['Editada', 'sales2', 'reader']);
    // The password saved never goes to another server or user: exchange host, port or user without informing the password is refused.
    for (const [field, value, k] of [['username', 'outro-usuario', 'edit-u'], ['port', 55482, 'edit-p'], ['host', '203.0.113.9', 'edit-h']] as const) {
        const refused = await call(s => service.update(s, ana, created.ref.id, { ...edit, [field]: value }, kept.revision, k, ctx)).catch((e: unknown) => e) as { code?: string; details?: { field: string }[] };
        assert.equal(refused.code, 'invalid_schema', field);
        assert.equal(refused.details?.[0]?.field, 'password', field);
    }
    assert.deepEqual(kept.password, created.password);
    assert.deepEqual(await call(async (s) => unwrap(await service.update(s, ana, created.ref.id, edit, created.revision, 'edit-1', ctx))), kept);
    // Old review, other person and other tenant don't edit.
    assert.equal(((await call(s => service.update(s, ana, created.ref.id, edit, created.revision, 'edit-2', ctx)).catch((e: unknown) => e)) as { code?: string }).code, 'revision_conflict');
    assert.ok(await call(s => service.update(s, stranger, created.ref.id, edit, kept.revision, 'edit-3', ctx)) instanceof Denied);
    const other = await world.app.withTenant(B, s => service.update(s, identityOf(B, 'ana'), created.ref.id, edit, kept.revision, 'edit-4', ctx).catch((e: unknown) => e));
    assert.ok(other instanceof Denied || (other as { code?: string }).code !== undefined);
    // Destination that the administrative list does not approve is refused before recording.
    const denied = await call(s => service.update(s, ana, created.ref.id, { ...edit, host: '10.1.2.3', password: 'senha-para-outro-host' }, kept.revision, 'edit-5', ctx)).catch((e: unknown) => e);
    assert.equal((denied as { status?: number }).status, 403);
    assert.equal((await call(s => service.get(s, ana, created.ref.id, ctx)).then(unwrap)).revision, kept.revision);
    // With password: new revision in the vault, the previous one ceases to be valid, and the text does not appear in response, line, audit or idempotence.
    const typed = 'senha-nova-editada-888';
    const changed = await call(async (s) => unwrap(await service.update(s, ana, created.ref.id, { ...edit, password: typed }, kept.revision, 'edit-6', ctx)));
    assert.equal(changed.password.revision, '2');
    assert.equal(JSON.stringify(changed).includes(typed), false);
    assert.equal(await world.app.withTenant(A, s => secrets.lookup(s, WS, created.password)), null);
    assert.ok(await world.app.withTenant(A, s => secrets.lookup(s, WS, changed.password)));
    for (const table of ['fundacao.audit', 'fundacao.idempotency', 'dados.database_connections'])
        assert.equal((await world.testDb.admin.query(`SELECT 1 FROM ${table} WHERE (to_jsonb(${table.split('.')[1]}))::text LIKE ANY($1)`, [[`%${typed}%`, '%senha-original-777%']])).rowCount, 0, table);
    // The previous test is not valid for the new review: schemas require a confirmed test.
    await assert.rejects(call(s => service.schemas(s, ana, created.ref.id, {}, ctx)), { code: 'invalid_transition' });
});

test('full/incremental: Receipt before watermark; retry and failure do not duplicate or advance', async () => {
    const full = await call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'ingestion', body('full'), 'full', 1, ctx)));
    beforeResult = async () => assert.equal((await status(full.ref.id)).watermark, null);
    await run();
    beforeResult = undefined;
    let done = await status(full.ref.id);
    assert.equal(done.state, 'succeeded', JSON.stringify(await call(s => selectRun(s, WS, full.run.id))));
    assert.deepEqual(done.watermark, { type: 'integer', value: '2' });
    assert.ok(done.snapshot);
    const registry=createIngestionService({catalog:service.options.catalog,runs:world.runs,policy,now:()=>clock.current});
    const pipelines=await call(s=>registry.listConnectors(s,ana,{},ctx));
    const pipeline=pipelines.items.find(item=>item.adapter==='database');assert.ok(pipeline);assert.equal(pipeline.dataset?.id,done.target?.id);assert.equal(JSON.parse(pipeline.cursor!).value,'2');
    nextRows = 3;
    nextWatermark = '5';
    const inc = await call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'ingestion', body('incremental'), 'incremental', 1, ctx)));
    await run();
    done = await status(inc.ref.id);
    assert.equal(done.state, 'succeeded');
    assert.equal(done.rows, 3);
    assert.deepEqual(done.watermark, { type: 'integer', value: '5' });
    assert.equal((await call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'ingestion', body('incremental'), 'incremental', 1, ctx)))).ref.id, inc.ref.id);
    failNext = true;
    nextWatermark = '99';
    const failed = await call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'ingestion', body('incremental'), 'fail', 1, ctx)));
    await run();
    assert.equal((await status(failed.ref.id)).state, 'failed');
    assert.equal((await status(failed.ref.id)).watermark, null);
    const projected=unwrap(await call(s=>registry.getConnector(s,ana,pipeline.ref.id,ctx)));assert.equal(JSON.parse(projected.spec.cursor!).value,'5','list keeps cursor confirmed after SQL failure');
    nextRows = 0;
    nextWatermark = '5';
    const resumed = await call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'ingestion', body('incremental'), 'resume', 1, ctx)));
    const spec = (await call(s => selectRun(s, WS, resumed.run.id)))!.spec;
    assert.deepEqual(JSON.parse((spec.parameters.config as {
        value: string;
    }).value).watermark, { type: 'integer', value: '5' });
    await run();
    assert.equal((await status(resumed.ref.id)).state, 'succeeded');
    const table = await call(s => service.options.catalog.getTable(s, ana, body('full').target, ctx));
    assert.ok(!(table instanceof Denied));
});
test('DAT-363: another table created during reading does not drop the load; revoked middle pass', async () => {
    const start = (table: string) => call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'ingestion', { ...body('full'), target: { catalog: 'workspace', schema: 'default', table } }, `two-${table}`, 1, ctx)));
    nextRows = 260_000;
    const first = await start('lote_a');
    let second: Awaited<ReturnType<typeof start>> | undefined;
    beforeResult = async () => { beforeResult = undefined; second = await start('lote_b'); };
    await run();
    await run();
    for (const op of [first, second!]) {
        const done = await status(op.ref.id);
        assert.deepEqual([done.state, done.rows], ['succeeded', 260_000]);
    }
    const third = await start('lote_c');
    const secretUse = (expiresAt?: Date) => call(s => publishPolicy(s, adminContext(A, WS), { policyId: 'database-proof-secret', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'secret' }, operations: ['use'], allowedColumns: ['id', 'value'], ...(expiresAt ? { expiresAt } : {}) }));
    beforeResult = async () => { beforeResult = undefined; await secretUse(new Date(Date.now() - 60_000)); };
    await run();
    await secretUse();
    assert.equal((await status(third.ref.id)).state, 'failed');
    nextRows = 2;
});
// HTTP contract authenticated on the same PostgreSQL of the test; no handler fake.
test('HTTP: session, Idempotency-Key, If-Match, 202/Location/monitor and 404 of another tenant', async () => {
    const { TestIdp } = await import('../../../identity/src/testing.ts');
    const { createIdentityService } = await import('../../../identity/src/index.ts');
    const { createSearchService } = await import('../../../search/src/index.ts');
    const { buildApp } = await import('../../../api/src/app.ts');
    const { default: ingestion } = await import('../../../api/src/modules/ingestion.ts');
    const idp = await TestIdp.start();
    const priorDest = process.env.DATACUBE_DATABASE_DESTINATIONS, priorEnabled = process.env.DATACUBE_DATABASE_CONNECTORS;
    process.env.DATACUBE_DATABASE_DESTINATIONS = JSON.stringify(destinations);
    process.env.DATACUBE_DATABASE_CONNECTORS = 'on';
    const app = buildApp({ modules: [ingestion], context: { readiness: [], db: world.app, runs: world.runs, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: key, policyVersionKey: policyKey }), policy, catalog: service.options.catalog } } });
    try {
        await app.ready();
        const token = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read' }), other = await idp.token({ sub: 'ana', tenant: B, scope: 'datacube.read' });
        const headers = { authorization: `Bearer ${token}` };
        assert.equal((await app.inject({ method: 'GET', url: '/v1/database-connections' })).statusCode, 401);
        const got = await app.inject({ method: 'GET', url: `/v1/database-connections/${connection.ref.id}`, headers });
        assert.equal(got.statusCode, 200);
        assert.equal(got.headers.etag, '"1"');
        assert.equal((await app.inject({ method: 'GET', url: `/v1/database-connections/${connection.ref.id}`, headers: { authorization: `Bearer ${other}` } })).statusCode, 404);
        const url = `/v1/database-connections/${connection.ref.id}/test`;
        assert.equal((await app.inject({ method: 'POST', url, headers, payload: {} })).statusCode, 400);
        assert.equal((await app.inject({ method: 'POST', url, headers: { ...headers, 'idempotency-key': 'http-test' }, payload: {} })).statusCode, 400);
        assert.equal((await app.inject({ method: 'POST', url, headers: { ...headers, 'idempotency-key': 'http-test', 'if-match': '"2"' }, payload: {} })).statusCode, 409);
        const accepted = await app.inject({ method: 'POST', url, headers: { ...headers, 'idempotency-key': 'http-test', 'if-match': '"1"' }, payload: {} });
        assert.equal(accepted.statusCode, 202, accepted.body);
        assert.match(String(accepted.headers.location), /^\/v1\/database-ingestions\//);
        await run();
        const monitor = await app.inject({ method: 'GET', url: String(accepted.headers.location), headers });
        assert.equal(monitor.statusCode, 200, monitor.body);
        assert.equal(monitor.json().state, 'succeeded');
    }
    finally {
        if (priorDest === undefined)
            delete process.env.DATACUBE_DATABASE_DESTINATIONS;
        else
            process.env.DATACUBE_DATABASE_DESTINATIONS = priorDest;
        if (priorEnabled === undefined)
            delete process.env.DATACUBE_DATABASE_CONNECTORS;
        else
            process.env.DATACUBE_DATABASE_CONNECTORS = priorEnabled;
        await app.close();
        await idp.stop();
    }
});
test('capacity: revoked policy and arbitrary code in runtime DB never start sandbox', async () => {
    const op = await call(async (s) => unwrap(await service.submit(s, ana, connection.ref.id, 'test', {}, 'revoked-before-worker', 1, ctx)));
    const seen = sandboxCalls;
    await call(s => publishPolicy(s, adminContext(A, WS), { policyId: `owner-db-${connection.ref.id}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'connector', id: connection.ref.id }, operations: ['read', 'execute'], expiresAt: new Date(Date.now() - 60000) }));
    await run();
    assert.equal(sandboxCalls, seen);
    assert.equal((await call(s => selectRun(s, WS, op.run.id)))?.state, 'failed');
    assert.ok(await call(s => service.get(s, ana, connection.ref.id, ctx)) instanceof Denied);
    const { publishFunction } = await import('../../../runs/src/testing.ts');
    const arbitrary = await call(s => publishFunction(s, adminContext(A, WS), WS, { kind: 'pipeline', id: 'hostile-source', source: 'def main(p,s):\n return {}\n' }));
    const admitted = await call(s => world.runs.submit(s, ana, { definition: arbitrary, runtime: refOf(A, WS, 'runtime', 'database-python', '2'), inputs: [], parameters: {}, budget: poolCeiling }, { key: 'hostile-source-run', requestId: ctx.requestId }));
    assert.ok(admitted.ok);
    await run();
    assert.equal(sandboxCalls, seen);
    assert.equal((await call(s => selectRun(s, WS, admitted.value.run.ref.id)))?.state, 'failed');
});
