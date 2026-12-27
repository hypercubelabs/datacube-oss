// Object storage (DAT-145): Real PostgreSQL (RLS), safe, policy, dispatcher, real worker.py function and a disposable MinIO.
// Needs DATACUBE_PYTHON and DATACUBE_TEST_MINIO_* variables; without them jumps. S3 of the staging and Polaris are the false ones in process.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildWorld, A, B, WS, identityOf } from '../../../runs/test/pg/world.ts';
import { adminContext, manifestFor, refOf, poolCeiling } from '../../../runs/src/testing.ts';
import { createSnapshotCommitPublisher, createWorkScanner, registerArtifact, registerEngine, registerComputePool, selectRun } from '../../../runs/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../secrets/src/index.ts';
import { createCatalogService, unwrap, Denied } from '../../../catalog/src/index.ts';
import { grantMembership } from '../../../identity/src/index.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { S3Client, StorageGateway, PolarisSnapshotPublisher, commitPortsOf } from '../../../storage/src/index.ts';
import type { ObjectStorageConnection } from '../../../contracts-ts/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDatabaseSandboxPreparation, createDatabaseCapabilityAuthorization } from '../../../../workers/dispatcher/src/database.ts';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';
import { createObjectStorageService } from '../../src/object-storage-service.ts';
import { verifyDatabaseCapability } from '../../src/database-egress.ts';
import { functionSandbox, minioTarget } from '../support/object-storage-world.ts';
const minio = minioTarget(), inner = process.env.DATACUBE_PYTHON ? functionSandbox(process.env.DATACUBE_PYTHON) : null;
const skip = !minio || !inner ? 'precisa de DATACUBE_PYTHON e do MinIO descartável (DATACUBE_TEST_MINIO_*)' : false;
const root = fileURLToPath(new URL('../../../../', import.meta.url)), key = randomBytes(32), clock = { current: new Date() };
const policyKey = randomBytes(32), policy = { versionKey: policyKey, now: () => clock.current };
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => clock.current });
const ana = identityOf(A, 'ana'), stranger = identityOf(A, 'stranger', { groups: [] }), bia = identityOf(A, 'bia'), otherWorkspace = identityOf(A, 'ana', { workspaceId: 'ws-2' });
const ctx = { requestId: 'object-storage-proof' };
let backend: Awaited<ReturnType<typeof fakeBackend>>, world: Awaited<ReturnType<typeof buildWorld>>, scanner: ReturnType<typeof createWorkScanner>, service: ReturnType<typeof createObjectStorageService>, dispatcher: ReturnType<typeof createDispatcher>;
const capabilityChecks: Array<{ ok: boolean; tampered: boolean[] }> = [];
const call = <T>(fn: (s: Parameters<Parameters<typeof world.app.withTenant>[1]>[0]) => Promise<T>) => world.app.withTenant(A, fn);
const endpoint = () => `http://127.0.0.1:${minio!.port}`;
const request = (name: string, secretAccessKey: string) => ({ name, endpoint: endpoint(), region: 'us-east-1', bucket: minio!.bucket, accessKeyId: minio!.user, secretAccessKey, pathStyle: true });
before(async () => {
    if (skip)
        return;
    // Explicit disposable source: The test does not depend on the bucket of an installation or on the contents loaded by hand.
    const source = new S3Client({ endpoint: endpoint(), bucket: minio!.bucket, region: 'us-east-1', credentials: { accessKeyId: minio!.user, secretAccessKey: minio!.password } });
    await source.putObject('exemplo/2026/pedidos.csv', Buffer.from('pedido_id;cliente_id;data_pedido;valor;margem;status;documento\nP-00001;C001;22/10/2026;100,00;12,5;aberto;\n'));
    await source.putObject('exemplo/2026/pedidos.parquet', readFileSync(new URL('../../../storage/test/fixtures/dat148-values-snappy.parquet', import.meta.url)));
    await source.putObject('exemplo/2026/notas.txt', Buffer.from('arquivo da fonte descartável\n'));
    backend = await fakeBackend();
    const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
    const catalog = createCatalogService({ cursorKey: key, policy, now: () => clock.current, publisher: new PolarisSnapshotPublisher({ s3: backend.s3, polaris: backend.polaris }) });
    const ports = commitPortsOf({ gateway, polaris: backend.polaris }, catalog);
    // The reading round ranks seven operations before the dispatcher; it fits in the pool of ten, without changing the product limit.
    world = await buildWorld({ clock, policyKey, secrets, config: { tenantMaxPendingRuns: 10 }, outputs: ports.outputs, publisher: createSnapshotCommitPublisher(ports.publication) });
    service = createObjectStorageService({ catalog, runs: world.runs, policy, now: () => clock.current, enabled: true, secrets, gateway });
    const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
    for (const tenant of [A, B])
        await world.app.withTenant(tenant, async (s) => {
            const admin = adminContext(tenant, WS);
            for (const who of ['ana', 'bia'])
                await grantMembership(s, admin, { workspaceId: WS, subjectId: who, subjectKind: 'human', groups: ['analysts'] });
            await registerEngine(s, admin, WS, adapter.engine);
            await registerComputePool(s, admin, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: poolCeiling });
            await registerArtifact(s, admin, { manifest: manifestFor(refOf(tenant, WS, 'runtime', 'database-python'), 'runtime', adapter.engine.runtimeDigest) });
            // Only the bia has the group "readers" without `create`: it exists in workspace but cannot create or use the ana connection.
            for (const [kind, ops] of [['connector', ['create']], ['pipeline', ['execute']], ['secret', ['use']]] as const)
                await publishPolicy(s, admin, { policyId: `os-proof-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: [...ops] });
        });
    scanner = createWorkScanner({ connectionString: world.testDb.systemUrl });
    const opts = { db: world.app, policy, capabilityKey: key, destinations: [], subject: 'svc-dispatcher', now: () => clock.current }, authorization = createDatabaseCapabilityAuthorization(opts);
    const sandbox = async (args: any) => {
        const token = args.job.secrets.__database_egress as string, cap = verifyDatabaseCapability(key, token, clock.current.getTime());
        assert.ok(cap && cap.kind === 'object-storage');
        const ok = await authorization(cap);
        // Each variation in capacity (another server, another port, another TLS, another tenant, without the type, another connection) is refused by live authorization.
        const tampered = await Promise.all([{ host: 'evil.example.com' }, { port: cap.port + 1 }, { tls: !cap.tls }, { tenantId: B }, { kind: undefined }, { connectionId: 'outra' }].map(patch => authorization({ ...cap, ...patch })));
        capabilityChecks.push({ ok, tampered });
        return inner!(args);
    };
    dispatcher = createDispatcher({ log: () => { }, db: world.app, runs: world.runs, scanner, secrets, profiles: loadProfiles(root, { database: true, libs: 'trust' }), actor: { subjectId: 'svc-dispatcher', workerId: 'object-storage-proof' }, maxParallel: 1, now: () => clock.current, prepareSandbox: createDatabaseSandboxPreparation(opts), outputs: createOutputPreparer({ gateway, stage: backend.stage }), results: { accept: (scope, spec, value) => world.app.withTenant(scope.tenantId, s => service.acceptResult(s, scope.workspaceId, scope.runId, scope.attemptId, spec, value).then(() => undefined)) }, sandbox: sandbox as never });
});
after(async () => { await scanner?.close(); await world?.close(); await backend?.close(); });
const run = async () => { await dispatcher.tick(); await dispatcher.idle(); };
const status = (id: string, who = ana) => call(async (s) => unwrap(await service.getOperation(s, who, id, ctx)));
const submit = (id: string, kind: 'test' | 'list' | 'fetch', body: unknown, k: string, who = ana) => call(async (s) => unwrap(await service.submit(s, who, id, kind, body, k, 1, ctx)));
let good: ObjectStorageConnection, bad: ObjectStorageConnection;
const typed = minio?.password ?? 'x', wrong = 'segredo-errado-0000';
test('connection: secret only turns reference, never returns; replay; isolation between tenants, workspaces and people', { skip }, async () => {
    good = await call(async (s) => unwrap(await service.create(s, ana, request('Dados de exemplo', typed), 'os-create-good', ctx)));
    assert.equal(good.secretAccessKey.id, `osconn-${good.ref.id}`);
    assert.equal(JSON.stringify(good).includes(typed), false);
    assert.deepEqual(await call(async (s) => unwrap(await service.create(s, ana, request('Dados de exemplo', typed), 'os-create-good', ctx))), good);
    await assert.rejects(call(s => service.create(s, ana, request('Outro nome', typed), 'os-create-good', ctx)), { code: 'idempotency_conflict' });
    bad = await call(async (s) => unwrap(await service.create(s, ana, request('Credencial errada', wrong), 'os-create-bad', ctx)));
    for (const [patch, name] of [[{ endpoint: 'http://127.0.0.1/outro/caminho' }, 'caminho'], [{ endpoint: 'ftp://host' }, 'protocolo'], [{ bucket: 'Maiusculo' }, 'bucket'], [{ secretAccessKey: '' }, 'segredo vazio'], [{ extra: 1 }, 'campo extra']] as const)
        await assert.rejects(call(s => service.create(s, ana, { ...request('x', typed), ...patch }, `os-bad-${name}`, ctx)), { code: 'invalid_schema' }, name);
    const stored = (await world.app.withTenant(A, s => s.query('SELECT spec FROM dados.object_storage_connections WHERE connection_id=$1', [good.ref.id]))).rows[0];
    assert.equal(JSON.stringify(stored!.spec).includes(typed), false);
    assert.ok(await world.app.withTenant(A, s => secrets.lookup(s, WS, good.secretAccessKey)));
    for (const table of ['fundacao.audit', 'fundacao.idempotency'])
        assert.equal((await world.testDb.admin.query(`SELECT 1 FROM ${table} WHERE (to_jsonb(${table.split('.')[1]}))::text LIKE $1`, [`%${typed}%`])).rowCount, 0, table);
    assert.ok(await call(s => service.get(s, stranger, good.ref.id, ctx)) instanceof Denied);
    assert.ok(await call(s => service.get(s, bia, good.ref.id, ctx)) instanceof Denied);
    assert.ok(await call(s => service.get(s, otherWorkspace, good.ref.id, ctx)) instanceof Denied);
    assert.ok(await world.app.withTenant(B, s => service.get(s, identityOf(B, 'ana'), good.ref.id, ctx)) instanceof Denied);
    assert.equal((await world.app.withTenant(B, s => s.query('SELECT * FROM dados.object_storage_connections WHERE connection_id=$1', [good.ref.id]))).rows.length, 0);
    assert.deepEqual((await call(s => service.list(s, ana, {}, ctx))).items.map(c => c.ref.id).sort(), [good.ref.id, bad.ref.id].sort());
    assert.deepEqual((await call(s => service.list(s, bia, {}, ctx))).items, []);
    assert.ok(await call(s => service.submit(s, bia, good.ref.id, 'test', {}, 'os-bia-test', 1, ctx)) instanceof Denied);
});
test('test connection: certain pass credentials; wrong, missing buffer and server out of the air have seen friendly codes; the capability only applies to the connection server', { skip, timeout: 120000 }, async () => {
    const okOp = await submit(good.ref.id, 'test', {}, 'os-test-good'), badOp = await submit(bad.ref.id, 'test', {}, 'os-test-bad');
    const noBucket = await call(async (s) => unwrap(await service.create(s, ana, { ...request('Sem bucket', typed), bucket: 'nao-existe' }, 'os-create-nobucket', ctx)));
    const down = await call(async (s) => unwrap(await service.create(s, ana, { ...request('Fora do ar', typed), endpoint: 'http://127.0.0.1:1' }, 'os-create-down', ctx)));
    const nb = await submit(noBucket.ref.id, 'test', {}, 'os-test-nobucket'), dn = await submit(down.ref.id, 'test', {}, 'os-test-down');
    for (let i = 0; i < 4; i++)
        await run();
    const states = await Promise.all([okOp, badOp, nb, dn].map(o => status(o.ref.id)));
    assert.deepEqual(states.map(o => [o.state, o.outcome]), [['succeeded', 'ok'], ['failed', 'access_denied'], ['failed', 'bucket_not_found'], ['failed', 'endpoint_unreachable']], JSON.stringify((await call(s => selectRun(s, WS, okOp.run.id)))?.failure));
    assert.ok(capabilityChecks.length >= 4);
    for (const c of capabilityChecks)
        assert.deepEqual([c.ok, ...c.tampered], [true, false, false, false, false, false, false]);
    assert.equal(JSON.stringify(states).includes(typed) || JSON.stringify(states).includes(wrong), false);
});
test('list and read: folders and files, CSV, Parquet and byte text a byte, format rejected, content only from who asked and once', { skip, timeout: 120000 }, async () => {
    const top = await submit(good.ref.id, 'list', {}, 'os-list-root'), sub = await submit(good.ref.id, 'list', { prefix: 'exemplo/2026/' }, 'os-list-sub');
    const csv = await submit(good.ref.id, 'fetch', { key: 'exemplo/2026/pedidos.csv' }, 'os-fetch-csv'), pq = await submit(good.ref.id, 'fetch', { key: 'exemplo/2026/pedidos.parquet' }, 'os-fetch-pq');
    const txt = await submit(good.ref.id, 'fetch', { key: 'exemplo/2026/notas.txt' }, 'os-fetch-txt'), gone = await submit(good.ref.id, 'fetch', { key: 'exemplo/2026/nada.csv' }, 'os-fetch-gone');
    // DAT-265: text, XML, Avro and Excel are upload formats and pass; which is not upload format (PDF) is refused before going to the bucket.
    const pdf = await submit(good.ref.id, 'fetch', { key: 'exemplo/2026/relatorio.pdf' }, 'os-fetch-pdf');
    for (let i = 0; i < 10; i++)
        await run();
    const [r, sb] = await Promise.all([status(top.ref.id), status(sub.ref.id)]);
    assert.ok(r.listing!.folders.includes('exemplo/'));
    assert.deepEqual(sb.listing!.files.map(f => f.name).sort(), ['notas.txt', 'pedidos.csv', 'pedidos.parquet']);
    assert.equal(sb.listing!.files.find(f => f.name === 'pedidos.csv')!.key, 'exemplo/2026/pedidos.csv');
    assert.deepEqual((await Promise.all([pdf, gone].map(o => status(o.ref.id)))).map(o => [o.state, o.outcome]), [['failed', 'unsupported_format'], ['failed', 'not_found']]);
    const txtOp = await status(txt.ref.id);
    assert.deepEqual([txtOp.state, txtOp.fetched?.format], ['succeeded', 'text']);
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const csvOp = await status(csv.ref.id), pqOp = await status(pq.ref.id);
    assert.equal(csvOp.fetched!.format, 'csv');
    assert.equal(pqOp.fetched!.format, 'parquet');
    assert.ok(await call(s => service.getOperation(s, bia, csv.ref.id, ctx)) instanceof Denied);
    assert.ok(await call(s => service.content(s, bia, csv.ref.id, ctx)) instanceof Denied);
    assert.ok(await world.app.withTenant(B, s => service.content(s, identityOf(B, 'ana'), csv.ref.id, ctx)) instanceof Denied);
    const csvBytes = await call(async (s) => unwrap(await service.content(s, ana, csv.ref.id, ctx))), pqBytes = await call(async (s) => unwrap(await service.content(s, ana, pq.ref.id, ctx)));
    assert.equal(sha(csvBytes.bytes), csvOp.fetched!.sha256);
    assert.equal(csvBytes.bytes.toString('utf8').split('\n')[0], 'pedido_id;cliente_id;data_pedido;valor;margem;status;documento');
    assert.equal(sha(pqBytes.bytes), pqOp.fetched!.sha256);
    assert.equal(pqBytes.bytes.subarray(0, 4).toString(), 'PAR1');
    assert.ok(await call(s => service.content(s, ana, csv.ref.id, ctx)) instanceof Denied, 'second reading does not deliver');
    assert.equal(sha((await call(async (s) => unwrap(await service.content(s, ana, txt.ref.id, ctx)))).bytes), txtOp.fetched!.sha256);
    const leftover: string[] = [];
    for await (const o of backend.s3.listObjects(''))
        if (o.key.includes('objfetch'))
            leftover.push(o.key);
    assert.deepEqual(leftover, [], 'temporary file quits from staging after reading');
});
test('Report tampered with is refused and the repeated submission does not duplicate', { skip }, async () => {
    const first = await submit(good.ref.id, 'test', {}, 'os-replay'), again = await submit(good.ref.id, 'test', {}, 'os-replay');
    assert.equal(again.ref.id, first.ref.id);
    const spec = (await call(s => selectRun(s, WS, first.run.id)))!.spec;
    await assert.rejects(call(s => service.acceptResult(s, WS, first.run.id, 'attempt', spec, { outcome: 'ok', extra: 1 })), { code: 'invalid_schema' });
    await assert.rejects(call(s => service.acceptResult(s, WS, first.run.id, 'attempt', spec, { outcome: 'qualquer' })), { code: 'invalid_schema' });
    await assert.rejects(call(s => service.acceptResult(s, WS, first.run.id, 'attempt', { ...spec, definitionDigest: 'sha256:' + '0'.repeat(64) }, { outcome: 'ok' })), { code: 'forbidden' });
});
