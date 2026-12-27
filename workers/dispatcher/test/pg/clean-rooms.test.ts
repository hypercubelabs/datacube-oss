// CAT-08 (DAT-248, 3b slice): real running of Clean Room notebook run, end to end in PC. The production code (clean room service, run adapter, admission,
// dispatcher, reader between tenants, catalog, reading per page) with the actual worker.py (netless container) on Python notebooks. S3 and Polaris are the fake ones in process.
// Two tenants: A (executor, has `orders`) and B (owner of `customers`, fixed partition region=south); C is from outside. Nothing is marked as finished by hand.
// You need DATACUBE_PYTHON or DATACUBE_TEST_PYTHON_IMAGE; without them, jump.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createCleanRoomsService } from '../../../../platform/catalog/src/clean-rooms.ts';
import { Denied, ensureDefaultNamespaces, unwrap } from '../../../../platform/catalog/src/index.ts';
import { createCleanRoomExecutor } from '../../../../platform/api/src/clean-room-runs.ts';
import { compactPoolBudget, registerComputePool } from '../../../../platform/runs/src/index.ts';
import { grantMembership } from '../../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { PageReader } from '../../../../platform/storage/src/index.ts';
import { adminContext, requestFor } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { createQueryResultPublisher } from '../../../../platform/queries/src/index.ts';
import { createCleanRoomInputReader } from '../../src/clean-room-inputs.ts';
import { InputRefused, createScanMaterializer } from '../../src/inputs.ts';
import type { SandboxArgs, SandboxResult } from '../../src/sandbox.ts';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import type { LogicalSchema, TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { fakeBackend } from '../support/fake-backend.ts';
import { pythonSandbox } from '../support/ingestao.ts';
import { receivedInputs, A, WS, buildTableWorld } from '../support/tabelas.ts';
import type { ControlledSandbox, TableWorld } from '../support/tabelas.ts';

void createQueryResultPublisher;
const B = 'tenant-b', C = 'tenant-c';
let during: (() => Promise<void>) | null = null;
const python = pythonSandbox();
const skip = python === null;
const timeout = 300_000;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }, { name: 'amount', type: 'integer', nullable: false }] };
const row = (id: number, region: string, amount: number): TypedValue[] => [{ type: 'integer', value: String(id) }, { type: 'string', value: region }, { type: 'integer', value: String(amount) }];
const ctx = { requestId: 'cr-e2e' };

let w: TableWorld;
const finished: SandboxResult[] = [];
const ana = () => identityOf(A, 'ana', { groups: ['analysts', 'admin'] });
const bia = () => identityOf(B, 'bia', { groups: ['admin'] });
const cris = () => identityOf(C, 'cris', { groups: ['admin'] });
let counter = 0;
const key = () => `cr-${++counter}`;

before(async () => {
  if (skip) return;
  const backend = await fakeBackend();
  // The scenario duckdb is a stunt (the actual DuckDB and the refusal of the file and network are in workers/python/test_duckdb_worker.py); Python runs on the real worker.py.
  const spy = (async (args: SandboxArgs): Promise<SandboxResult> => {
    if (args.profile.dialect === 'duckdb') {
      if (during) { const hook = during; during = null; await hook(); }
      const table = receivedInputs(args.job)?.['creator.orders'];
      const total = (table?.rows ?? []).reduce((sum, r) => sum + Number((r[2] as { value: string }).value), 0);
      const value = { columns: [{ name: 'n', type: 'integer', nullable: true }, { name: 'total', type: 'integer', nullable: true }], rows: [[String(table?.rows.length ?? 0), String(total)]] };
      const done: SandboxResult = { outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: digest(value), files: [] };
      finished.push(done);
      return done;
    }
    const result = await python!(args);
    finished.push(result);
    return result;
  }) as ControlledSandbox;
  spy.next = []; spy.seen = python!.seen;
  w = await buildTableWorld(backend, { sandbox: spy, cleanRoom: true });
  for (const [T, who, groups] of [[A, 'ana', ['analysts', 'admin']], [B, 'bia', ['admin']], [C, 'cris', ['admin']]] as const) {
    await w.app.withTenant(T, async s => {
      await grantMembership(s, adminContext(T, WS), { workspaceId: WS, subjectId: who, subjectKind: 'human', groups: [...groups] });
      for (const kind of ['catalog', 'schema', 'dataset']) await publishPolicy(s, adminContext(T, WS), { policyId: `${who}-${kind}`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind }, operations: ['create', 'read', 'write', 'execute'], allowedColumns: ['id', 'region', 'amount'] });
      await ensureDefaultNamespaces(s, WS, { principal: identityOf(T, who).principal, requestId: 'cr' });
    });
  }
}, { timeout });
after(async () => { if (w) await w.close(); });

const svc = () => createCleanRoomsService({ policy: { versionKey: w.policyKey, now: () => w.clock.current } as never, tables: w.catalog, now: () => w.clock.current, executor: createCleanRoomExecutor(w.runs.runs) });
const as = <R>(T: string, who: ReturnType<typeof ana>, fn: (s: Parameters<Parameters<TableWorld['app']['withTenant']>[1]>[0]) => Promise<R>) => w.app.withTenant(T, fn);
const tick = async () => { await w.dispatcher.tick(); await w.dispatcher.idle(); };
const sql = (text: string, values: unknown[] = []) => w.runs.testDb.admin.query(text, values);

async function seed(T: string, who: ReturnType<typeof ana>, name: string, rows: TypedValue[][]) {
  return as(T, who, async s => {
    const asset = unwrap(await w.catalog.createAsset(s, who, { parent: null, kind: 'dataset', name, classification: 'internal' }, `ds-${T}-${name}`, ctx));
    const id = asset.ref.id, snapshotId = `snap-${T}-${name}`;
    const metadataDigest = await w.backend.stageRows({ tenantId: T, datasetId: id, runId: `seed-${T}-${name}`, attemptId: 'a1', snapshotId, expectedSnapshotId: null, schema, rows });
    unwrap(await w.catalog.commitSnapshot(s, who, {
      commit: { dataset: { tenantId: T, workspaceId: WS, kind: 'dataset', id, version: 'current' }, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest, runId: `seed-${T}-${name}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `seed-${T}-${name}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
      schema, format: 'iceberg', physicalBinding: { tenantId: T, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${id}`, version: 'v1' },
    }, ctx));
    await w.catalog.registerTable(s, WS, { catalog: 'workspace', schema: 'default', table: name, datasetId: id, createdBy: who.principal.subjectId, now: new Date(), ownershipActor: who.principal });
    return id;
  });
}

interface Room { id: string; assetOfB: string }
async function newRoom(name: string): Promise<Room> {
  const idB = (await as(B, bia(), s => svc().context(s, bia()))).sharingIdentifier;
  const made = await as(A, ana(), s => svc().create(s, ana(), { name, alias: 'creator', collaborators: [{ sharingIdentifier: idB, alias: 'partner' }] }, key(), ctx));
  await as(B, bia(), s => svc().accept(s, bia(), made.id, key(), ctx));
  await as(A, ana(), s => svc().addAsset(s, ana(), made.id, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'orders', alias: 'orders' }, key(), ctx));
  const b = await as(B, bia(), s => svc().addAsset(s, bia(), made.id, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'customers', alias: 'customers', partition: { column: 'region', value: 'sul' } }, key(), ctx));
  return { id: made.id, assetOfB: b.id };
}
/** Executor A Notebook, approved by B, and the admitted run (queued). */
async function approvedRun(room: Room, name: string, language: 'python' | 'sql', content: string) {
  const nb = await as(A, ana(), s => svc().createNotebook(s, ana(), room.id, { name, language, content, executorAlias: 'creator' }, key(), ctx));
  await as(B, bia(), s => svc().review(s, bia(), room.id, nb.id, 1, { decision: 'approve' }, key(), ctx));
  const run = await as(A, ana(), s => svc().startRun(s, ana(), room.id, nb.id, { versionNo: 1 }, key(), ctx));
  return { nb, run };
}
const stateOf = async (room: Room, runId: string) => (await as(A, ana(), s => svc().run(s, ana(), room.id, runId, ctx)));
const fundacaoOf = async (runId: string) => (await sql('SELECT r.state FROM fundacao.runs r JOIN dados.clean_room_runs c ON c.fundacao_run_id=r.run_id WHERE c.run_id=$1', [runId])).rows[0]?.state as string;
const events = async (room: Room, kind: string) => (await as(A, ana(), s => svc().events(s, ana(), room.id, ctx))).items.filter(e => e.kind === kind);

test('Clean Room 3b: Real execution in the sandbox, read between tenants only fixed assets, cancellations, rechecks and audit', { skip, timeout }, async t => {
  const ordersId = await seed(A, ana(), 'orders', [row(1, 'sul', 10), row(2, 'norte', 5), row(3, 'sul', 7)]);
  const customersId = await seed(B, bia(), 'customers', [row(1, 'sul', 100), row(2, 'sul', 200), row(3, 'leste', 999)]);
  const otherId = await seed(B, bia(), 'secret_b', [row(9, 'sul', 12345)]);
  const room = await newRoom('e2e_room');

  await t.test('P2-2: two concurrent admissions to the same workspace (service, pool rule and artifact still do not exist) do not give error; one rule only, by pool', async () => {
    const executor = createCleanRoomExecutor(w.runs.runs);
    const launched: string[] = [];
    const launch = async (n: number, content: string) => { const id = await w.app.withTenant(A, s => executor.launch(s, ana(), { runId: `concorrente-${n}`, language: 'sql', content, requestId: `conc-${n}` })); launched.push(id); return id; };
    const ids = await Promise.all([launch(1, 'SELECT 1'), launch(2, 'SELECT 1'), launch(3, 'SELECT 2'), launch(4, 'SELECT 2')]);
    assert.equal(new Set(ids).size, 4);
    const rules = (await sql("SELECT DISTINCT policy_id,resource_id FROM fundacao.policies WHERE tenant_id=$1 AND policy_id LIKE 'clean-room-service-pool%'", [A])).rows;
    assert.ok(rules.length >= 1 && rules.every((r: { resource_id: string | null }) => r.resource_id !== null), 'a regra do pool tem o id do pool: ' + JSON.stringify(rules));
    assert.equal((await sql("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND subject_id='system-clean-room'", [A])).rowCount, 1);
    // Second round with the existing bond: the rule is conferred and not republished.
    const before = (await sql("SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id=$1 AND policy_id LIKE 'clean-room-service-pool%'", [A])).rows[0].n as number;
    await launch(5, 'SELECT 3');
    assert.equal((await sql("SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id=$1 AND policy_id LIKE 'clean-room-service-pool%'", [A])).rows[0].n, before);
    // The adulterated rule (repealed) with the existing bond: the next admission to the republic.
    await sql("UPDATE fundacao.policies SET expires_at='2000-01-01' WHERE tenant_id=$1 AND policy_id LIKE 'clean-room-service-pool-%'", [A]);
    await launch(6, 'SELECT 4');
    const live = await sql("SELECT policy_id,policy_version,expires_at FROM fundacao.policies WHERE tenant_id=$1 AND policy_id LIKE 'clean-room-service-pool%' ORDER BY 1,2", [A]);
    assert.ok(live.rows.some((r: { expires_at: Date | null }) => r.expires_at === null), JSON.stringify(live.rows));
    for (const id of launched) await w.app.withTenant(A, s => executor.cancel(s, ana(), id, 'conc-cancel')); // There's no loose run left for the other scenarios.
  });

  await t.test('compact installation (512 MiB, 2 runs; DuckDB ready + pool of fixed database; Python stopped): run Python wakes up the pool and is admitted instead of 429 compute.capacity', async () => {
    const names = ['DATACUBE_COMPUTE_MEMORY_BYTES', 'DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS', 'DATACUBE_MAX_PARALLEL'], saved = names.map(n => process.env[n]);
    process.env.DATACUBE_COMPUTE_MEMORY_BYTES = String(512 * 1024 ** 2); process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS = '2'; process.env.DATACUBE_MAX_PARALLEL = '2';
    const executor = createCleanRoomExecutor(w.runs.runs);
    try {
      await w.app.withTenant(A, async s => {
        const ctxA = adminContext(A, WS);
        await s.query("UPDATE fundacao.compute_pools SET state='stopped', min_processes=0, max_concurrent_runs=1, max_queued_runs=10, budget=$2::jsonb WHERE tenant_id=$1 AND engine_id='python-sandbox'", [A, JSON.stringify(compactPoolBudget)]);
        await s.query("UPDATE fundacao.compute_pools SET state='ready', min_processes=0, max_concurrent_runs=1, max_queued_runs=10, budget=$2::jsonb WHERE tenant_id=$1 AND engine_id='duckdb'", [A, JSON.stringify(compactPoolBudget)]);
        await registerComputePool(s, ctxA, WS, { poolId: 'compact-database', engineId: 'duckdb', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: compactPoolBudget });
        await s.query("UPDATE fundacao.compute_pools SET min_processes=1 WHERE tenant_id=$1 AND pool_id='compact-database'", [A]);
      });
      const id = await w.app.withTenant(A, s => executor.launch(s, ana(), { runId: 'py-compacto', language: 'python', content: 'def main(p, s):\n    return {"n": 1}', requestId: 'py-compacto' }));
      assert.ok(id);
      assert.equal((await sql("SELECT state FROM fundacao.compute_pools WHERE tenant_id=$1 AND engine_id='python-sandbox'", [A])).rows[0].state, 'starting');
      await w.app.withTenant(A, s => executor.cancel(s, ana(), id, 'py-compacto-cancel'));
    } finally {
      names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; });
      await sql("DELETE FROM fundacao.compute_pools WHERE tenant_id=$1 AND pool_id='compact-database'", [A]);
      await sql("UPDATE fundacao.compute_pools SET state='ready' WHERE tenant_id=$1", [A]);
    }
  });

  await t.test('run reads the assets of A and B (fixed partition) and the result beats; the engine only received the closed list', async () => {
    finished.length = 0;
    const { run } = await approvedRun(room, 'totals', 'python', [
      'a = read_dataset("orders")', 'b = read_dataset("partner.customers")',
      'result = {"a_count": len(a), "a_sum": sum(r["amount"] for r in a), "b_count": len(b), "b_sum": sum(r["amount"] for r in b), "b_regions": sorted({r["region"] for r in b})}',
    ].join('\n'));
    assert.equal(run.state, 'queued');
    const spec = (await sql('SELECT spec FROM fundacao.runs r JOIN dados.clean_room_runs c ON c.fundacao_run_id=r.run_id WHERE c.run_id=$1', [run.id])).rows[0].spec;
    assert.equal(spec.principal.delegatedSubjectId, 'system-clean-room');
    assert.deepEqual(spec.inputs, [], 'no dataset from another tenant in spec');
    await tick();
    const done = await stateOf(room, run.id);
    assert.equal(done.state, 'succeeded', JSON.stringify([done.message, w.events.slice(-6), (await sql('SELECT failure FROM fundacao.runs ORDER BY created_at DESC LIMIT 1')).rows, (await sql('SELECT outcome,state FROM fundacao.run_attempts ORDER BY issued_at DESC LIMIT 2')).rows]));
    assert.equal(done.message, 'Concluído.');
    const outcome = finished.at(-1)!;
    assert.deepEqual(outcome.value, { a_count: 3, a_sum: 22, b_count: 2, b_sum: 300, b_regions: ['sul'] });
    assert.equal(done.resultDigest, outcome.resultDigest);
    const seen = python!.seen.at(-1)!.inputs as Record<string, { schema: { columns: Array<{ name: string }> } }>;
    assert.deepEqual(Object.keys(seen).sort(), ['creator.orders', 'partner.customers']);
    assert.ok(!JSON.stringify(seen).includes('12345') && !JSON.stringify(seen).includes('999'), 'nothing off the list or partition');
    // B sees the same real state, no assets.
    const forB = await as(B, bia(), s => svc().run(s, bia(), room.id, run.id, ctx));
    assert.equal(forB.state, 'succeeded');
    assert.equal(forB.assets, null);
    // The executable never got permission in the dataset of B.
    assert.equal((await sql('SELECT 1 FROM fundacao.policies WHERE tenant_id=$1 AND resource_id=$2', [A, customersId])).rowCount, 0);
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT 1 FROM dados.datasets WHERE dataset_id=$1', [customersId]))).rowCount, 0, 'in the A session the B dataset does not exist');
    // Audit: run_started on admission and run_finished on end (without human actor: it was the service).
    assert.equal((await events(room, 'run_started')).filter(e => e.target?.startsWith('totals@v1:')).length, 1);
    const fin = (await events(room, 'run_finished')).filter(e => e.target?.startsWith('totals@v1:'));
    assert.equal(fin.length, 1);
    assert.equal(fin[0]!.actorSubjectId, null);
  });

  await t.test('code that reads dataset off the list (by id or by name) or tries network fails run and nothing leaks', async () => {
    for (const [name, code] of [
      ['peek_id', `read_dataset("${otherId}")`], ['peek_name', 'read_dataset("partner.secret_b")'], ['peek_own', `read_dataset("${ordersId}")`],
      ['net', 'import socket\nsocket.create_connection(("1.1.1.1", 80), timeout=3)'],
    ] as const) {
      const { run } = await approvedRun(room, name, 'python', code);
      await tick();
      const done = await stateOf(room, run.id);
      assert.equal(done.state, 'failed', name);
      assert.equal(done.message, 'Erro no notebook.');
      assert.ok(!JSON.stringify(done).includes('12345'));
    }
    // Reading between tenants refuses any pair that is not fixed on run: run cancelled, or outside the clean room, is denied.
    const reader = createCleanRoomInputReader({
      db: w.app, reader: new PageReader({ catalog: w.catalog, s3: w.backend.s3, cursorKey: Buffer.alloc(32, 7), now: () => w.clock.current }), catalog: w.catalog, subject: 'svc-test',
      materialize: createScanMaterializer({ catalog: w.catalog, gateway: w.gateway, scan: w.backend.scan }),
    });
    await assert.rejects(reader.read({ tenantId: A, workspaceId: WS, runId: 'run-que-nao-e-de-clean-room', attemptId: 'x' }, {} as never), (e: unknown) => e instanceof InputRefused && e.reason === 'denied');
    const stale = (await sql("SELECT fundacao_run_id FROM dados.clean_room_runs WHERE state='failed' LIMIT 1")).rows[0].fundacao_run_id as string;
    await assert.rejects(reader.read({ tenantId: A, workspaceId: WS, runId: stale, attemptId: 'x' }, {} as never), (e: unknown) => e instanceof InputRefused && e.reason === 'denied', 'run que já terminou não lê mais nada');
  });

  await t.test('SQL: Executor only result; B, C and wrong room receive 404; limited page', async () => {
    const { run } = await approvedRun(room, 'sqlq', 'sql', 'SELECT count(*) AS n, sum(amount) AS total FROM creator.orders');
    await tick();
    assert.equal((await stateOf(room, run.id)).state, 'succeeded');
    const page = await as(A, ana(), s => svc().result(s, ana(), room.id, run.id, { limit: 1 }, ctx));
    assert.deepEqual(page.columns.map(c => c.name), ['n', 'total']);
    assert.deepEqual(page.rows, [[{ type: 'integer', value: '3' }, { type: 'integer', value: '22' }]]);
    assert.equal(page.page.nextCursor, null);
    await assert.rejects(as(B, bia(), s => svc().result(s, bia(), room.id, run.id, {}, ctx)), (e: { status?: number }) => e.status === 404);
    await assert.rejects(as(C, cris(), s => svc().result(s, cris(), room.id, run.id, {}, ctx)), (e: { status?: number }) => e.status === 404);
    await assert.rejects(as(A, ana(), s => svc().result(s, ana(), room.id, run.id, { limit: 5000 }, ctx)), (e: { status?: number }) => e.status === 400);
  });

  await t.test('cancel by the executable also cancels the real run', async () => {
    const { run } = await approvedRun(room, 'to_cancel', 'python', 'result = 1');
    assert.equal(await fundacaoOf(run.id), 'queued');
    const canceled = await as(A, ana(), s => svc().cancelRun(s, ana(), room.id, run.id, key(), ctx));
    assert.equal(canceled.state, 'canceled');
    assert.equal(await fundacaoOf(run.id), 'canceled');
    const before = python!.seen.length;
    await tick();
    assert.equal(python!.seen.length, before, 'nada executou');
  });

  await t.test('B withdraws the asset with run queued: run is cancelled and dispatcher refuses before reading (closed failure)', async () => {
    const r2 = await newRoom('asset_gone');
    const { run } = await approvedRun(r2, 'gone', 'python', 'result = read_dataset("partner.customers")');
    const rev = String((await as(B, bia(), s => svc().assets(s, bia(), r2.id, ctx))).items.find(a => a.id === r2.assetOfB)!.revision);
    await as(B, bia(), s => svc().removeAsset(s, bia(), r2.id, r2.assetOfB, `"${rev}"`, key(), ctx));
    const after = await stateOf(r2, run.id);
    assert.equal(after.state, 'canceled');
    const before = python!.seen.length;
    await tick();
    assert.equal(python!.seen.length, before, 'The engine didn\'t get anything.');
    assert.ok(['failed', 'canceled'].includes(await fundacaoOf(run.id)));
    assert.equal((await stateOf(r2, run.id)).state, 'canceled');
  });

  await t.test('B leaves during queued: run is cancelled; delete the notebook cancels its active run', async () => {
    const r3 = await newRoom('left_room');
    const { run } = await approvedRun(r3, 'left', 'python', 'result = 1');
    await as(B, bia(), s => svc().leave(s, bia(), r3.id, key(), ctx));
    assert.equal((await stateOf(r3, run.id)).state, 'canceled');
    const before = python!.seen.length;
    await tick();
    assert.equal(python!.seen.length, before);
    assert.ok((await events(r3, 'run_canceled')).length >= 1);
    const r4 = await newRoom('nb_gone');
    const second = await approvedRun(r4, 'doomed', 'python', 'result = 1');
    await as(A, ana(), s => svc().removeNotebook(s, ana(), r4.id, second.nb.id, `"${second.nb.revision}"`, key(), ctx));
    assert.equal((await stateOf(r4, second.run.id)).state, 'canceled');
    assert.equal((await sql('SELECT cancel_reason FROM dados.clean_room_runs WHERE run_id=$1', [second.run.id])).rows[0].cancel_reason, 'notebook_removed');
  });

  await t.test('P2-1: B leaves with run in sandbox: the result is not recorded and A reads nothing by no route; already recorded result is deleted in cancellation', async () => {
    const r6 = await newRoom('left_running');
    const { run } = await approvedRun(r6, 'running_sql', 'sql', 'SELECT count(*) AS n, sum(amount) AS total FROM creator.orders');
    during = () => as(B, bia(), s => svc().leave(s, bia(), r6.id, key(), ctx)); // B leaves while the engine "executs"
    await tick();
    const done = await stateOf(r6, run.id);
    assert.equal(done.state, 'canceled');
    const fid = (await sql('SELECT fundacao_run_id FROM dados.clean_room_runs WHERE run_id=$1', [run.id])).rows[0].fundacao_run_id as string;
    assert.equal((await sql('SELECT 1 FROM dados.results WHERE tenant_id=$1 AND result_id=$2', [A, fid])).rowCount, 0, 'result not recorded');
    await assert.rejects(as(A, ana(), s => svc().result(s, ana(), r6.id, run.id, {}, ctx)), (e: { status?: number }) => e.status === 404);
    // Database: Even if someone tries to record after the cancellation, the trigger refuses.
    const insert = (id: string) => w.app.withTenant(A, s => s.query(`INSERT INTO dados.results(tenant_id,workspace_id,result_id,run,dataset_id,snapshot,snapshot_id,schema_def,row_data,row_count,policy_version,byte_limit,created_by,created_at,expires_at,source_access)
      VALUES($1,$2,$3,'{}','x','{}','x','{"columns":[]}','[]',0,'p',1000,'ana',now(),now()+interval '1 hour','[]')`, [A, WS, id]));
    await assert.rejects(insert(fid), /não está mais válido/);
    // Result already recorded when cancellation arrives (run valid at the time of recording): cancellation deletes.
    const r7 = await newRoom('left_after_store');
    const second = await approvedRun(r7, 'stored', 'sql', 'SELECT 1');
    const fid2 = (await sql('SELECT fundacao_run_id FROM dados.clean_room_runs WHERE run_id=$1', [second.run.id])).rows[0].fundacao_run_id as string;
    await insert(fid2);
    assert.equal((await sql('SELECT 1 FROM dados.results WHERE tenant_id=$1 AND result_id=$2', [A, fid2])).rowCount, 1);
    await as(B, bia(), s => svc().leave(s, bia(), r7.id, key(), ctx));
    assert.equal((await stateOf(r7, second.run.id)).state, 'canceled');
    assert.equal((await sql('SELECT 1 FROM dados.results WHERE tenant_id=$1 AND result_id=$2', [A, fid2])).rowCount, 0, 'deleted by cancellation');
  });

  await t.test('P2-1: the generic route of results does not serve the result of clean room run (only the route of the room)', async () => {
    const r8 = await newRoom('generic_route');
    const { run } = await approvedRun(r8, 'generic', 'sql', 'SELECT count(*) AS n, sum(amount) AS total FROM creator.orders');
    await tick();
    assert.equal((await stateOf(r8, run.id)).state, 'succeeded');
    const fid = (await sql('SELECT fundacao_run_id FROM dados.clean_room_runs WHERE run_id=$1', [run.id])).rows[0].fundacao_run_id as string;
    const generic = await as(A, ana(), s => w.catalog.readResult(s, ana(), fid, { limit: 10 }, ctx));
    assert.ok(generic instanceof Denied, 'generic route denies');
    assert.equal((await as(A, ana(), s => svc().result(s, ana(), r8.id, run.id, {}, ctx))).rows.length, 1, 'the route of the room serves');
    // Digest only appears for the executable; B sees fixed status and message.
    assert.ok((await as(A, ana(), s => svc().run(s, ana(), r8.id, run.id, ctx))).resultDigest);
    assert.equal((await as(B, bia(), s => svc().run(s, bia(), r8.id, run.id, ctx))).resultDigest, null);
  });

  await t.test('P3: canceling by direct SQL requires the action that justifies it; motive outside the list is refused; the event is born in the function itself', async () => {
    const r5 = await newRoom('p3_room');
    const { run, nb } = await approvedRun(r5, 'p3', 'python', 'result = 1');
    const direct = (T: string, scope: string, id: string | null, reason: string) => as(T, ana(), s => s.query('SELECT * FROM dados.clean_room_cancel_runs($1::uuid,$2,$3::uuid,$4,$5)', [r5.id, scope, id, reason, 'x']));
    // B is an asset owner and collaborator, but did not remove the asset, did not exit, did not delete the notebook or is an executable: no scope reaches the A run.
    for (const [scope, id, reason] of [['tenant', null, 'collaborator_left'], ['asset', r5.assetOfB, 'asset_removed'], ['notebook', nb.id, 'notebook_removed'], ['room', null, 'room_deleted'], ['run', run.id, 'canceled_by_request']] as const) {
      assert.equal((await direct(B, scope, id, reason)).rowCount, 0, scope);
    }
    await assert.rejects(direct(A, 'run', run.id, 'porque_sim'), /motivo de cancelamento inválido/);
    assert.equal((await stateOf(r5, run.id)).state, 'queued');
    assert.equal((await direct(A, 'run', run.id, 'canceled_by_request')).rowCount, 1);
    assert.equal((await events(r5, 'run_canceled')).length, 1, 'the event was recorded by function of');
  });

  await t.test('compact installation by public run API (DAT-248): who treats refusal as error is also admitted; without pool draining 429 continues', async () => {
    const names = ['DATACUBE_COMPUTE_MEMORY_BYTES', 'DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS', 'DATACUBE_MAX_PARALLEL'], saved = names.map(n => process.env[n]);
    process.env.DATACUBE_COMPUTE_MEMORY_BYTES = String(512 * 1024 ** 2); process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS = '2'; process.env.DATACUBE_MAX_PARALLEL = '2';
    const world = w.runs.tenants[A]!, rollback = new Error('rollback');
    // Everything in a transaction that is always undone at the end: it does not contaminate other scenarios. Like the POST /v1/runs route, the refusal becomes exception.
    const scenario = async (key: string, drainable: boolean, check: (s: Parameters<Parameters<typeof w.app.withTenant>[1]>[0]) => Promise<void>) => {
      await assert.rejects(w.app.withTenant(A, async s => {
        const ctxA = adminContext(A, WS);
        // Last scenario of the file: what the previous ones left reserve capacity exits the path (the transaction is undone at the end).
        await s.query("UPDATE fundacao.compute_pools SET state='stopped', min_processes=0 WHERE tenant_id=$1 AND engine_id NOT IN ('duckdb','python-sandbox')", [A]);
        await s.query("UPDATE fundacao.compute_pools SET state='stopped', min_processes=0, max_concurrent_runs=1, max_queued_runs=10, budget=$2::jsonb WHERE tenant_id=$1 AND engine_id='python-sandbox'", [A, JSON.stringify(compactPoolBudget)]);
        await s.query("UPDATE fundacao.compute_pools SET state='ready', min_processes=$3, max_concurrent_runs=1, max_queued_runs=10, budget=$2::jsonb WHERE tenant_id=$1 AND engine_id='duckdb'", [A, JSON.stringify(compactPoolBudget), drainable ? 0 : 1]);
        await registerComputePool(s, ctxA, WS, { poolId: 'compact-database', engineId: 'duckdb', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: compactPoolBudget });
        await s.query("UPDATE fundacao.compute_pools SET min_processes=1 WHERE tenant_id=$1 AND pool_id='compact-database'", [A]);
        await check(s);
        throw rollback;
      }), (e: unknown) => e === rollback || (key === 'recusa' && (e as { status?: number }).status === 429));
    };
    try {
      await sql("DELETE FROM fundacao.runs WHERE tenant_id=$1 AND state NOT IN ('succeeded','failed','canceled','expired')", [A]); // last scenario of the file: loose runes of the previous do not reserve capacity
      await scenario('admitido', true, async s => {
        const outcome = await w.runs.runs.submit(s, ana(), requestFor(world.sum, world.seeded.runtime), { key: 'api-compacto', requestId: 'api-compacto' });
        if (!outcome.ok) throw outcome.refusal; // the route treats refusal as error
        assert.equal(outcome.value.run.state, 'queued');
        assert.equal((await s.query("SELECT state FROM fundacao.compute_pools WHERE tenant_id=$1 AND engine_id='python-sandbox'", [A])).rows[0]!.state, 'starting');
        assert.equal((await s.query("SELECT count(*)::int AS n FROM fundacao.runs WHERE tenant_id=$1 AND request_id='api-compacto'", [A])).rows[0]!.n, 1, 'one run only');
      });
      // Without idle pool to drain (the DuckDB has minimal process), the actual refusal continues 429 on time.
      await scenario('recusa', false, async s => {
        const outcome = await w.runs.runs.submit(s, ana(), requestFor(world.sum, world.seeded.runtime), { key: 'api-compacto-2', requestId: 'api-compacto-2' });
        assert.ok(!outcome.ok && outcome.refusal.status === 429, 'royal refusal: 429');
      });
    } finally {
      names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; });
    }
  });
});
