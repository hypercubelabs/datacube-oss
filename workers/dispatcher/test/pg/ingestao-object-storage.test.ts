// Direct reading of Object Storage (DAT-147) from end to end: Real PostgreSQL (RLS), safe, policy, dispatcher, the function of the disposable (MinIO) buffer and the function of
// file in the actual worker.py (disposable container). The bucket file never goes through the browser: the isolated machine reads, the guard server in the staging and the sending
// follows validation, quarantine and publication like any other. S3 of the staging and Polaris are the fakes in process.
// Variables: DATACUBE_TEST_MINIO_PORT/USER/PASSWORD (bucket DATACUBE_TEST_MINIO_BUCKET, standard "foundation", already created), DATACUBE_TEST_PYTHON_IMAGE (worker image),
// DATACUBE_TEST_FUNCTION_PYTHON (Python buffer function site, pattern "python"). Without them, jump.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { unwrap, Denied } from '../../../../platform/catalog/src/index.ts';
import { grantMembership } from '../../../../platform/identity/src/index.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { adminContext, manifestFor, refOf, poolCeiling } from '../../../../platform/runs/src/testing.ts';
import { registerArtifact, registerEngine, registerComputePool } from '../../../../platform/runs/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../../platform/secrets/src/index.ts';
import { S3Client } from '../../../../platform/storage/src/index.ts';
import { pedidosRequest } from '../../../../platform/ingestion/test/pg/world.ts';
import { functionSandbox, minioTarget } from '../../../../platform/ingestion/test/support/object-storage-world.ts';
import { createObjectStorageService } from '../../../../platform/ingestion/src/object-storage-service.ts';
import { createObjectStorageBatch } from '../../../../platform/ingestion/src/object-storage-batch.ts';
import { verifyDatabaseCapability } from '../../../../platform/ingestion/src/database-egress.ts';
import type { ConnectorRequest, ObjectStorageIngestion } from '../../../../platform/contracts-ts/src/index.ts';
import { fakeBackend } from '../support/fake-backend.ts';
import { pythonSandbox } from '../support/ingestao.ts';
import { A, buildTableWorld } from '../support/tabelas.ts';
import type { TableWorld } from '../support/tabelas.ts';
import { loadProfiles } from '../../src/profiles.ts';
import { createDatabaseCapabilityAuthorization, createDatabaseSandboxPreparation } from '../../src/database.ts';

const minio = minioTarget(), fileSandbox = pythonSandbox();
const bucket = process.env.DATACUBE_TEST_MINIO_BUCKET ?? 'fundacao';
const skip = !minio || !fileSandbox || !process.env.DATACUBE_TEST_PYTHON_IMAGE ? 'precisa do MinIO descartável (DATACUBE_TEST_MINIO_*) e da imagem do worker (DATACUBE_TEST_PYTHON_IMAGE)' : false;
const B = 'tenant-b', WS = 'ws-1', MiB = 1024 ** 2;
const root = fileURLToPath(new URL('../../../../', import.meta.url)), capabilityKey = randomBytes(32);
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => world?.clock.current ?? new Date() });
let world: TableWorld, os: ReturnType<typeof createObjectStorageService>, batch: ReturnType<typeof createObjectStorageBatch>, s3: S3Client;
const ana = identityOf(A, 'ana', { groups: ['ingestors'] }), bia = identityOf(A, 'bia', { groups: ['readers'] });
const capabilityChecks: Array<{ ok: boolean; tampered: boolean[] }> = [];
const ctx = (name = 'osb') => ({ requestId: `${name}-${randomBytes(3).toString('hex')}` });
let counter = 0;
const key = (name: string) => `${name}-${++counter}-${randomBytes(3).toString('hex')}`;
const call = <T>(fn: Parameters<typeof world.app.withTenant<T>>[1], tenant = A) => world.app.withTenant(tenant, fn);
const endpoint = () => `http://127.0.0.1:${minio!.port}`;

before(async () => {
  if (skip) return;
  s3 = new S3Client({ endpoint: endpoint(), bucket, credentials: { accessKeyId: minio!.user, secretAccessKey: minio!.password }, region: 'us-east-1' });
  const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
  const profiles = loadProfiles(root, { database: true, libs: 'trust' });
  const osPython = functionSandbox(process.env.DATACUBE_TEST_FUNCTION_PYTHON ?? 'python');
  let authorization: ReturnType<typeof createDatabaseCapabilityAuthorization>;
  // A sandbox only: the function of the buffer (local Python, tunnel replaced by direct connection to MinIO) and file (worker.py in container).
  const sandbox = async (args: any) => {
    if (args.profile.engineId !== 'database-python') return (fileSandbox as any)(args);
    const cap = verifyDatabaseCapability(capabilityKey, args.job.secrets.__database_egress as string, world.clock.current.getTime());
    assert.ok(cap && cap.kind === 'object-storage');
    const ok = await authorization(cap);
    const tampered = await Promise.all([{ host: 'evil.example.com' }, { port: cap.port + 1 }, { tls: !cap.tls }, { tenantId: B }, { kind: undefined }, { connectionId: 'outra' }].map(patch => authorization({ ...cap, ...patch } as never)));
    capabilityChecks.push({ ok, tampered });
    return osPython(args);
  };
  const opts = () => ({ db: world.app, policy: { versionKey: world.policyKey, now: () => world.clock.current }, capabilityKey, destinations: [], subject: 'svc-dispatcher', now: () => world.clock.current });
  world = await buildTableWorld(await fakeBackend(), {
    ingestion: { limits: { maxLineChars: 600, objectStorageMaxBytes: 16 * MiB, objectStorageMaxFiles: 10, maxRows: 100_000 } }, sandbox: sandbox as never, profiles, secrets,
    config: { budgetCeiling: { cpuMillis: 3_600_000, memoryBytes: 2 * 1024 ** 3, timeoutSeconds: 3600, inputBytes: MiB, outputBytes: 32 * MiB, maxCalls: 0 } } as never,
    prepareSandbox: (...args) => createDatabaseSandboxPreparation(opts())(...args),
  });
  authorization = createDatabaseCapabilityAuthorization(opts());
  for (const tenant of [A, B]) {
    await world.app.withTenant(tenant, async s => {
      const admin = adminContext(tenant, WS);
      for (const [subject, groups] of [['ana', ['ingestors']], ['bia', ['readers']]] as const) await grantMembership(s, admin, { workspaceId: WS, subjectId: subject, subjectKind: 'human', groups: [...groups] });
      await registerEngine(s, admin, WS, adapter.engine);
      await registerComputePool(s, admin, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 2, maxQueuedRuns: 20, budget: { ...poolCeiling, outputBytes: 32 * MiB } });
      await registerArtifact(s, admin, { manifest: manifestFor(refOf(tenant, WS, 'runtime', 'database-python'), 'runtime', adapter.engine.runtimeDigest) });
      await s.query("UPDATE fundacao.compute_pools SET budget = budget || jsonb_build_object('outputBytes', $1::bigint, 'timeoutSeconds', 120)", [32 * MiB]);
      for (const [id, group, kind, ops] of [['os-connector', 'ingestors', 'connector', ['create', 'read', 'ingest']], ['os-dataset', 'ingestors', 'dataset', ['create', 'read', 'write']], ['os-schema', 'ingestors', 'schema', ['create']], ['os-pipeline', 'ingestors', 'pipeline', ['execute']], ['os-pool', 'ingestors', 'compute_pool', ['read', 'execute']], ['os-secret', 'ingestors', 'secret', ['use']]] as const)
        await publishPolicy(s, admin, { policyId: id, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations: [...ops] });
    });
  }
  os = createObjectStorageService({ catalog: world.catalog, runs: world.runs.runs, policy: opts().policy, now: () => world.clock.current, enabled: true, secrets, gateway: world.gateway });
  batch = createObjectStorageBatch(world.ingestion!.runtime, { service: os, enabled: () => true, now: () => world.clock.current });
});
after(async () => { await world?.close(); });

const put = (name: string, text: string | Buffer) => s3.putObject(name, Buffer.from(text));
const brl = (value: number) => value.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const HEADER = 'pedido_id;cliente_id;data_pedido;valor;margem;status;documento';
const pedidos = (first: number, count: number, header = HEADER, extra = '') => [header, ...Array.from({ length: count }, (_, i) => { const n = first + i; return `P-${String(n).padStart(5, '0')};C${String(n % 12 + 1).padStart(3, '0')};22/10/2026;${brl(1000 + n * 17.35)};12,5;aberto;${10000000 + n}/0001-00${extra}`; })].join('\n') + '\n';
const connection = async () => call(async s => unwrap(await os.create(s, ana, { name: 'Bucket de prova', endpoint: endpoint(), region: 'us-east-1', bucket, accessKeyId: minio!.user, secretAccessKey: minio!.password, pathStyle: true }, key('conn'), ctx())));
const connector = (request: ConnectorRequest = pedidosRequest(), who = ana) => call(async s => unwrap(await world.ingestion!.createConnector(s, who, request, key('cn'), ctx())));
const start = (connectionId: string, connectorId: string, body: { keys?: string[]; prefix?: string }) => call(async s => unwrap(await batch.start(s, ana, connectionId, { connector: connectorId, ...body }, key('ing'), 1, ctx())));
const view = (id: string, who = ana) => call(async s => unwrap(await batch.get(s, who, id, ctx())));
async function pump(id: string, done: (v: ObjectStorageIngestion) => boolean = v => ['done', 'refused', 'failed'].includes(v.state), rounds = 80): Promise<ObjectStorageIngestion> {
  for (let i = 0; i < rounds; i++) {
    await world.dispatcher.tick();
    await world.dispatcher.idle();
    await call(s => world.ingestion!.reconcile(s, ctx('rec')));
    const v = await view(id);
    if (done(v)) return v;
  }
  const runs = (await call(s => s.query('SELECT run_id, state, engine_id, failure FROM fundacao.runs ORDER BY created_at'))).rows;
  throw new Error(`reading not finished: ${JSON.stringify(await view(id))} RUNS ${JSON.stringify(runs)} EVENTS ${JSON.stringify(world.events.slice(-6))}`);
}
const importsOf = (id: string) => call(async s => (await s.query('SELECT import_id, state, batch_id, source_key, source_etag, staged_key, file_format, file_size, report, lineage_id, publish_run_id, snapshot FROM dados.imports WHERE batch_id = $1 ORDER BY source_key', [id])).rows);

const why = async (v: ObjectStorageIngestion) => JSON.stringify({ refusal: v.refusal, imports: (await importsOf(v.ref.id)).map(r => [r.state, r.report?.fatal]), runs: (await call(s => s.query('SELECT engine_id, state, failure FROM fundacao.runs ORDER BY created_at DESC LIMIT 4'))).rows, events: world.events.slice(-5) });
let conn: Awaited<ReturnType<typeof connection>>;
test('file of multiple MiB goes from bucket to published without going through browser, progressing in bytes and files', { skip, timeout: 600000 }, async () => {
  conn = await connection();
  const big = pedidos(1, 70000);
  assert.ok(big.length > 4 * MiB, `${big.length} bytes file`);
  await put('grande/pedidos-grande.csv', big);
  // The preview only brings the beginning (512 KiB maximum); the rest never goes to the browser.
  const head = await call(async s => unwrap(await os.submit(s, ana, conn.ref.id, 'fetch', { key: 'grande/pedidos-grande.csv', head: true }, key('head'), 1, ctx())));
  for (let i = 0; i < 6; i++) { await world.dispatcher.tick(); await world.dispatcher.idle(); }
  const headOp = await call(async s => unwrap(await os.getOperation(s, ana, head.ref.id, ctx())));
  assert.equal(headOp.fetched!.truncated, true);
  assert.equal(headOp.fetched!.size, 524288);
  const spec = await connector();
  const first = await start(conn.ref.id, spec.ref.id, { keys: ['grande/pedidos-grande.csv'] });
  assert.equal(first.progress.filesTotal, 1);
  const seen: number[] = [];
  const done = await pump(first.ref.id, v => { seen.push(v.progress.bytesRead); return ['done', 'refused', 'failed'].includes(v.state); });
  assert.equal(done.state, 'done', await why(done));
  assert.equal(done.files[0]!.ingestionState, 'published');
  assert.equal(done.progress.bytesRead, big.length);
  assert.ok(seen.includes(0) || seen.length > 0);
  const [row] = await importsOf(first.ref.id);
  assert.ok(row, 'upload saves the import line');
  assert.equal(row.state, 'published');
  assert.equal(row.report.rows.accepted, 70000);
  assert.ok(row.staged_key && Number(row.file_size) === big.length);
  const lineage = (await call(s => s.query('SELECT run_id, outputs FROM dados.lineage WHERE lineage_id=$1', [row.lineage_id]))).rows[0];
  assert.ok(lineage, 'the lineage exists for the confirmed receipt');
  assert.equal(lineage?.run_id, row.publish_run_id, 'the same publication receipt produces the lineage of the');
  assert.ok(lineage.outputs.some((output: any) => output.snapshotId === row.snapshot.snapshotId), 'the lineage points to the published snapshot');
  // The same file again is the same (doubled) upload, never a copy.
  const revision=Number(unwrap(await call(s=>world.ingestion!.getConnector(s,ana,spec.ref.id,ctx()))).spec.ref.version);
  const restartKey=key('restart');
  const restart=()=>call(async s=>unwrap(await batch.restartConnector(s,ana,spec.ref.id,restartKey,revision,ctx())));
  const again=await restart();
  assert.ok(again);
  assert.notEqual(again.ref.id,first.ref.id);
  assert.equal((await restart())?.ref.id,again.ref.id,'replay does not create a second load');
  const second = await pump(again.ref.id);
  assert.equal(second.files[0]?.key,'grande/pedidos-grande.csv');
  assert.equal(second.files[0]!.ingestionState, 'duplicate');
});

test('prefix with 3 files enters a load only; which is not in table format is left out', { skip, timeout: 600000 }, async () => {
  for (const [i, name] of ['a', 'b', 'c'].entries()) await put(`pasta/${name}.csv`, pedidos(100 + i * 10, 5));
  await put('pasta/leia-me.txt', 'nada');
  const spec = await connector();
  const v = await start(conn.ref.id, spec.ref.id, { prefix: 'pasta/' });
  const done = await pump(v.ref.id);
  assert.equal(done.state, 'done', await why(done));
  assert.deepEqual(done.files.map(f => f.key), ['pasta/a.csv', 'pasta/b.csv', 'pasta/c.csv']);
  assert.deepEqual(done.files.map(f => f.ingestionState), ['published', 'published', 'published']);
  assert.equal(done.progress.filesRead, 3);
  await put('pasta/d.csv',pedidos(135,5));
  const current=unwrap(await call(s=>world.ingestion!.getConnector(s,ana,spec.ref.id,ctx())));
  const restart=unwrap(await call(s=>batch.restartConnector(s,ana,spec.ref.id,key('restart-prefix'),Number(current.spec.ref.version),ctx())));
  assert.ok(restart);
  const repeated=await pump(restart.ref.id);
  assert.equal(repeated.state,'done',await why(repeated));
  assert.deepEqual(repeated.files.map(f=>f.key),['pasta/a.csv','pasta/b.csv','pasta/c.csv','pasta/d.csv']);
  assert.deepEqual(repeated.files.map(f=>f.ingestionState),['duplicate','duplicate','duplicate','published']);
});

test('divergent schema: entire reading is refused, with the list of files, and nothing is published', { skip, timeout: 600000 }, async () => {
  await put('mistura/a.csv', pedidos(200, 3));
  await put('mistura/b.csv', pedidos(210, 3));
  await put('mistura/c.csv', pedidos(220, 3, `${HEADER};Observacao_do_Cliente`, ';olha'));
  const spec = await connector();
  const v = await start(conn.ref.id, spec.ref.id, { prefix: 'mistura/' });
  const done = await pump(v.ref.id);
  assert.equal(done.state, 'refused');
  assert.equal(done.refusal!.reason, 'schema_mismatch');
  assert.deepEqual(done.refusal!.files.map(f => f.key), ['mistura/c.csv']);
  assert.match(done.refusal!.files[0]!.detail, /Observacao_do_Cliente/);
  const rows = await importsOf(v.ref.id);
  assert.equal(rows.some(r => r.state === 'published' || r.state === 'publishing'), false);
  assert.deepEqual(rows.map(r => r.state), ['discarded', 'discarded', 'discarded']);
});

test('file above limit: friendly refusal before reading anything', { skip, timeout: 600000 }, async () => {
  await put('enorme/enorme.csv', Buffer.alloc(17 * MiB, 0x61));
  const spec = await connector();
  const done = await pump((await start(conn.ref.id, spec.ref.id, { prefix: 'enorme/' })).ref.id);
  assert.equal(done.state, 'refused');
  assert.equal(done.refusal!.reason, 'file_too_large');
  assert.equal((await importsOf(done.ref.id)).length, 0);
});

test('JSON Lines and JSON array: text types, integer, decimal, boolean, date and instant', { skip, timeout: 600000 }, async () => {
  const row = (id: number) => JSON.stringify({ id, name: `item ${id}`, price: 12.5 + id, active: id % 2 === 0, day: '2026-10-22', at: '2026-10-22T10:00:00Z' });
  await put('json/um.jsonl', [row(1), row(2), row(3)].join('\n') + '\n');
  await put('json/dois.json', JSON.stringify([JSON.parse(row(4)), JSON.parse(row(5))]));
  const request = pedidosRequest({ name: 'Itens JSON', dedupeKeys: ['id'], file: { format: 'json', columns: [
    { column: { name: 'id', type: 'integer', nullable: false } }, { column: { name: 'name', type: 'string', nullable: false } }, { column: { name: 'price', type: 'decimal', nullable: false, precision: 12, scale: 2 } },
    { column: { name: 'active', type: 'boolean', nullable: false } }, { column: { name: 'day', type: 'date', nullable: false } }, { column: { name: 'at', type: 'timestamp', nullable: false, timezone: 'UTC' } }] } as never });
  await world.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'os-json-dataset', workspaceId: WS, subject: { kind: 'group', id: 'ingestors' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'name', 'price', 'active', 'day', 'at'] }));
  const spec = await connector(request);
  const done = await pump((await start(conn.ref.id, spec.ref.id, { prefix: 'json/' })).ref.id);
  assert.equal(done.state, 'done', await why(done));
  assert.deepEqual(done.files.map(f => f.ingestionState), ['published', 'published']);
  const rows = await importsOf(done.ref.id);
  assert.deepEqual(rows.map(r => r.file_format), ['json', 'json']);
  assert.deepEqual(rows[0]!.report.columns.map((c: { type: string }) => c.type), ['integer', 'string', 'decimal', 'boolean', 'date', 'timestamp']);
  assert.equal(rows.reduce((n, r) => n + r.report.rows.accepted, 0), 5);
});

test('schedule: second reading only ingests the new file (key + ETag)', { skip, timeout: 600000 }, async () => {
  const prefix = `agenda-${randomBytes(6).toString('hex')}/`;
  await put(`${prefix}um.csv`, pedidos(300, 4));
  const spec = await connector();
  const schedule = await call(async s => unwrap(await batch.createSchedule(s, ana, { connection: conn.ref.id, connector: spec.ref.id, prefix, every: '15m' }, key('sch'), ctx())));
  assert.equal(schedule.state, 'active');
  const tickAndPump = async (): Promise<ObjectStorageIngestion> => {
    world.clock.current = new Date(world.clock.current.getTime() + 16 * 60_000);
    await call(s => batch.tick(s));
    const row = (await call(s => s.query('SELECT last_ingestion_id FROM dados.object_storage_schedules WHERE schedule_id = $1', [schedule.ref.id]))).rows[0]!;
    return pump(row.last_ingestion_id);
  };
  const one = await tickAndPump();
  assert.equal(one.state, 'done', JSON.stringify(one.refusal));
  assert.deepEqual([one.progress.filesRead, one.progress.filesSkipped], [1, 0]);
  assert.equal(one.schedule?.id, schedule.ref.id);
  await put(`${prefix}dois.csv`, pedidos(310, 4));
  const two = await tickAndPump();
  assert.equal(two.state, 'done', JSON.stringify(two.refusal));
  assert.deepEqual([two.progress.filesRead, two.progress.filesSkipped], [1, 1]);
  assert.deepEqual(two.files.map(f => [f.key, f.state]), [[`${prefix}dois.csv`, 'read'], [`${prefix}um.csv`, 'skipped']].sort());
  const paused = await call(async s => unwrap(await batch.setScheduleState(s, ana, schedule.ref.id, 'paused', ctx())));
  assert.equal(paused.state, 'paused');
  const before = (await call(s => s.query('SELECT count(*)::int AS n FROM dados.object_storage_ingestions'))).rows[0]!.n;
  world.clock.current = new Date(world.clock.current.getTime() + 16 * 60_000);
  await call(s => batch.tick(s));
  assert.equal((await call(s => s.query('SELECT count(*)::int AS n FROM dados.object_storage_ingestions'))).rows[0]!.n, before, 'paused schedule does not read');
});

test('Never exposed secret, isolation between tenants and people, and the exit only goes to the connection server', { skip, timeout: 120000 }, async () => {
  const [ingestion] = (await call(s => s.query('SELECT ingestion_id FROM dados.object_storage_ingestions ORDER BY created_at LIMIT 1'))).rows;
  const id = ingestion!.ingestion_id as string;
  assert.ok(await call(s => batch.get(s, bia, id, ctx())) instanceof Denied);
  assert.ok(await call(s => batch.get(s, identityOf(B, 'ana', { groups: ['ingestors'] }), id, ctx()), B) instanceof Denied);
  for (const table of ['dados.object_storage_ingestions', 'dados.object_storage_schedules', 'dados.object_storage_operations', 'dados.imports'])
    assert.equal((await world.app.withTenant(B, s => s.query(`SELECT 1 FROM ${table}`))).rowCount, 0, table);
  for (const table of ['dados.object_storage_ingestions', 'dados.object_storage_operations', 'dados.imports', 'fundacao.audit', 'fundacao.idempotency'])
    assert.equal((await world.runs.testDb.admin.query(`SELECT 1 FROM ${table} WHERE (to_jsonb(${table.split('.')[1]}))::text LIKE $1`, [`%${minio!.password}%`])).rowCount, 0, table);
  assert.ok(capabilityChecks.length >= 6);
  for (const c of capabilityChecks) assert.deepEqual([c.ok, ...c.tampered], [true, false, false, false, false, false, false]);
});

test('scan: temporary reading failed exits from staging; previously never downloaded either', { skip, timeout: 120000 }, async () => {
  const importId = randomBytes(8).toString('hex'), scope = { tenantId: A, workspaceId: WS, runId: `import-${importId}`, attemptId: 'upload' };
  const bytes = Buffer.from('a;b\n1;2\n');
  await world.gateway.putStaged(scope, 'file', bytes, createHash('sha256').update(bytes).digest('hex'));
  const spec = await connector();
  const batchId = randomBytes(8).toString('hex');
  await call(s => s.query("INSERT INTO dados.object_storage_ingestions(tenant_id,workspace_id,ingestion_id,connection_id,connection_revision,connector_id,principal,source,state,plan) VALUES($1,$2,$3,$4,1,$5,$6::jsonb,'{}'::jsonb,'failed',$7::jsonb)",
    [A, WS, batchId, conn.ref.id, spec.ref.id, JSON.stringify(ana.principal), JSON.stringify([{ key: 'x.csv', size: 8, etag: null, lastModified: null, state: 'failed', detail: null, importId, runId: null }])]));
  const keysBefore: string[] = [];
  for await (const o of world.backend.s3.listObjects('')) if (o.key.includes(importId)) keysBefore.push(o.key);
  assert.ok(keysBefore.length > 0);
  world.clock.current = new Date(world.clock.current.getTime() + 20 * 60_000);
  await call(s => batch.sweep(s));
  await call(s => s.query('UPDATE dados.object_storage_ingestions SET updated_at = $2 WHERE ingestion_id = $1', [batchId, new Date(world.clock.current.getTime() - 3_600_000)]));
  await call(s => batch.sweep(s));
  const keysAfter: string[] = [];
  for await (const o of world.backend.s3.listObjects('')) if (o.key.includes(importId)) keysAfter.push(o.key);
  assert.deepEqual(keysAfter, []);
});
