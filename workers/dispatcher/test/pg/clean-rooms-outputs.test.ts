// CAT-08 (DAT-248, 3c slice): Clean Room run exit tables and 30-day retention, end to end in PC. Production code (service, run adapter, dispatcher, publisher of
// output, retention job, catalog, reading per page) with the actual worker.py (netless container). S3 and Polaris are the fake ones in process; the fake `stage` reads the worker's Parquet.
// A is the executor (has `orders`); B is the DONO of the room and `customers`; C is from outside (or common collaborator, in the room of three). Needs DATACUBE_PYTHON or DATACUBE_TEST_PYTHON_IMAGE; without them, jumps.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createCleanRoomsService } from '../../../../platform/catalog/src/clean-rooms.ts';
import { Denied, ensureDefaultNamespaces, unwrap } from '../../../../platform/catalog/src/index.ts';
import { createCleanRoomExecutor } from '../../../../platform/api/src/clean-room-runs.ts';
import { grantMembership } from '../../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { PageReader } from '../../../../platform/storage/src/index.ts';
import { adminContext } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { createCleanRoomExpiry } from '../../src/clean-room-expiry.ts';
import { createScanMaterializer } from '../../src/inputs.ts';
import type { LogicalSchema, TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { fakeBackend } from '../support/fake-backend.ts';
import { parquetNdjson } from '../support/parquet-lite.ts';
import { tableIdentifier } from '../../../../platform/storage/src/index.ts';
import { pythonSandbox } from '../support/ingestao.ts';
import { A, WS, buildTableWorld } from '../support/tabelas.ts';
import type { TableWorld } from '../support/tabelas.ts';

const B = 'tenant-b', C = 'tenant-c';
const python = pythonSandbox();
const skip = python === null;
const timeout = 600_000;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }, { name: 'amount', type: 'integer', nullable: false }] };
const row = (id: number, region: string, amount: number): TypedValue[] => [{ type: 'integer', value: String(id) }, { type: 'string', value: region }, { type: 'integer', value: String(amount) }];
const ctx = { requestId: 'cr-out' };
const day = 86_400_000;

let w: TableWorld;
const ana = () => identityOf(A, 'ana', { groups: ['analysts', 'admin'] });
const bia = () => identityOf(B, 'bia', { groups: ['admin'] });
const cris = () => identityOf(C, 'cris', { groups: ['admin'] });
let counter = 0;
const key = () => `cro-${++counter}`;

before(async () => {
  if (skip) return;
  w = await buildTableWorld(await fakeBackend(), { sandbox: python!, cleanRoom: true });
  for (const [T, who, groups] of [[A, 'ana', ['analysts', 'admin']], [B, 'bia', ['admin']], [C, 'cris', ['admin']]] as const) {
    await w.app.withTenant(T, async s => {
      await grantMembership(s, adminContext(T, WS), { workspaceId: WS, subjectId: who, subjectKind: 'human', groups: [...groups] });
      for (const kind of ['catalog', 'schema', 'dataset']) await publishPolicy(s, adminContext(T, WS), { policyId: `${who}-${kind}`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind }, operations: ['create', 'read', 'write', 'execute'], allowedColumns: ['id', 'region', 'amount'] });
      await ensureDefaultNamespaces(s, WS, { principal: identityOf(T, who).principal, requestId: 'cr' });
    });
  }
}, { timeout });
after(async () => { if (w) await w.close(); });

const svc = () => createCleanRoomsService({ policy: { versionKey: w.policyKey, now: () => w.clock.current } as never, tables: w.catalog, now: () => w.clock.current, executor: createCleanRoomExecutor(w.runs.runs), outputs: w.cleanRoomOutputs });
const as = <R>(T: string, fn: (s: Parameters<Parameters<TableWorld['app']['withTenant']>[1]>[0]) => Promise<R>) => w.app.withTenant(T, fn);
const tick = async () => { await w.dispatcher.tick(); await w.dispatcher.idle(); };
const sql = (text: string, values: unknown[] = []) => w.runs.testDb.admin.query(text, values);
const status = (e: unknown) => (e as { status?: number }).status;

async function seed(T: string, who: ReturnType<typeof ana>, name: string, rows: TypedValue[][]) {
  return as(T, async s => {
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

interface Room { id: string }
/** B (DONO) room with A as executable ('runner'); A puts `orders`, B puts `customers`. */
async function roomOwnedByB(name: string): Promise<Room> {
  const idA = (await as(A, s => svc().context(s, ana()))).sharingIdentifier;
  const made = await as(B, s => svc().create(s, bia(), { name, alias: 'owner', collaborators: [{ sharingIdentifier: idA, alias: 'runner' }] }, key(), ctx));
  await as(A, s => svc().accept(s, ana(), made.id, key(), ctx));
  await as(A, s => svc().addAsset(s, ana(), made.id, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'orders', alias: 'orders' }, key(), ctx));
  await as(B, s => svc().addAsset(s, bia(), made.id, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'customers', alias: 'customers' }, key(), ctx));
  return { id: made.id };
}
/** A's own room (owner and executor). */
async function roomOwnedByA(name: string): Promise<Room> {
  const idB = (await as(B, s => svc().context(s, bia()))).sharingIdentifier;
  const made = await as(A, s => svc().create(s, ana(), { name, alias: 'creator', collaborators: [{ sharingIdentifier: idB, alias: 'partner' }] }, key(), ctx));
  await as(B, s => svc().accept(s, bia(), made.id, key(), ctx));
  await as(A, s => svc().addAsset(s, ana(), made.id, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'orders', alias: 'orders' }, key(), ctx));
  return { id: made.id };
}
async function startRun(room: Room, executor: 'runner' | 'creator', name: string, content: string) {
  const nb = await as(A, s => svc().createNotebook(s, ana(), room.id, { name, language: 'python', content, executorAlias: executor }, key(), ctx));
  await as(B, s => svc().review(s, bia(), room.id, nb.id, 1, { decision: 'approve' }, key(), ctx));
  return as(A, s => svc().startRun(s, ana(), room.id, nb.id, { versionNo: 1 }, key(), ctx));
}
const stateOf = (room: Room, runId: string) => as(A, s => svc().run(s, ana(), room.id, runId, ctx));
const events = async (room: Room, kind: string) => (await as(A, s => svc().events(s, ana(), room.id, ctx))).items.filter(e => e.kind === kind);
const tablesLeft = async () => (await sql("SELECT catalog_name,schema_name,table_name FROM dados.table_names WHERE catalog_name LIKE '%_output'")).rows;

/** Reading by the normal path of the Catalog: the name (USE CATALOG/USE SCHEMA/SELECT), the materialized reading and the page. Deny with 404/403 if the person does not read. */
async function readTable(T: string, who: ReturnType<typeof ana>, fullName: string): Promise<TypedValue[][]> {
  const [catalog, sch, table] = fullName.split('.') as [string, string, string];
  return as(T, async s => {
    const detail = await w.catalog.getTable(s, who, { catalog, schema: sch, table }, ctx);
    if (detail instanceof Denied) throw detail.refusal;
    const datasetId = (await s.query<{ dataset_id: string }>('SELECT dataset_id FROM dados.table_names WHERE tenant_id=$1 AND catalog_name=$2 AND schema_name=$3 AND table_name=$4', [T, catalog, sch, table])).rows[0]!.dataset_id;
    const head = await w.catalog.getDatasetMaterializationVersion(s, who, datasetId, 'v1', { requestId: 'rd', datasetWorkspaceId: WS });
    if (head instanceof Denied || 'refusal' in head) throw new Error('no reading');
    const ref = { resource: { tenantId: T, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'v1' }, snapshotId: head.snapshot.snapshotId, digest: head.snapshot.digest };
    const scope = { tenantId: T, workspaceId: WS, runId: `rd-${counter}`, attemptId: 'rd' };
    const materialized = await createScanMaterializer({ catalog: w.catalog, gateway: w.gateway, scan: w.backend.scan, now: () => w.clock.current })(s, { scope, identity: who, limits: { maxRows: 1000, maxBytes: 2 * 1024 ** 2 } }, ref as never, 0);
    const { resultId } = typeof materialized === 'function' ? await materialized() : materialized;
    const reader = new PageReader({ catalog: w.catalog, s3: w.backend.s3, cursorKey: Buffer.alloc(32, 9), now: () => w.clock.current });
    const page = await reader.readPage(s, who, { datasetId, resultId, datasetWorkspaceId: WS }, { limit: 100 }, { requestId: 'rd' });
    if ('refusal' in page) throw page.refusal;
    return page.rows as TypedValue[][];
  });
}

const fullNameOf3 = (list: { items: Array<{ fullName: string }> }) => list.items[0]!.fullName;
const resumo = [
  'a = read_dataset("orders")', 'tot = {}',
  'for r in a:', '    tot[r["region"]] = tot.get(r["region"], 0) + r["amount"]',
  'n = write_output("resumo", [{"region": k, "total": v} for k, v in sorted(tot.items())])',
  'result = {"linhas": n}',
].join('\n');

test('Clean Room 3c: Executor only exit tables, 10 limit, 30 day retention, cancellation and deleted room', { skip, timeout }, async t => {
  await seed(A, ana(), 'orders', [row(1, 'sul', 10), row(2, 'norte', 5), row(3, 'sul', 7)]);
  await seed(B, bia(), 'customers', [row(1, 'sul', 100)]);
  const expiry = () => createCleanRoomExpiry({ db: w.app, tenants: async at => (await sql('SELECT tenant_id FROM dados.clean_room_tenants_due($1::timestamptz)', [at])).rows.map((r: { tenant_id: string }) => r.tenant_id), outputs: w.cleanRoomOutputs, subject: 'svc-expiry', now: () => w.clock.current });

  const roomB = await roomOwnedByB('saida_sala');
  let run: Awaited<ReturnType<typeof startRun>>;
  let fullName = '';

  await t.test('run saves 1 table and the executable reads the right lines; the list has name, lines and digest', async () => {
    run = await startRun(roomB, 'runner', 'resumo', resumo);
    await tick();
    const done = await stateOf(roomB, run.id);
    assert.equal(done.state, 'succeeded', JSON.stringify([done.message, w.events.slice(-4)]));
    const list = await as(A, s => svc().outputs(s, ana(), roomB.id, run.id, ctx));
    assert.equal(list.items.length, 1);
    const out = list.items[0]!;
    assert.equal(out.name, 'resumo');
    assert.equal(out.rowCount, 2);
    assert.equal(out.catalog, 'saida_sala_output');
    assert.match(out.schema, /^run_[0-9a-f]{32}$/);
    assert.match(out.digest, /^sha256:[a-f0-9]{64}$/);
    fullName = out.fullName;
    const rows = await readTable(A, ana(), fullName);
    assert.deepEqual(rows.map(r => r.map(c => (c as { value: unknown }).value)), [['norte', '5'], ['sul', '17']]);
    // The executor reads the same through the room route.
    const viaRoute = await as(A, s => svc().outputRows(s, ana(), roomB.id, run.id, 'resumo', {}, ctx));
    assert.deepEqual(viaRoute.rows.map(r => r.map(c => (c as { value: unknown }).value)), [['norte', '5'], ['sul', '17']]);
  });

  await t.test('B (room owner) reads the list and lines along the route, without policy or catalog in his tenant; C (outside) receives 404', async () => {
    const list = await as(B, s => svc().outputs(s, bia(), roomB.id, run.id, ctx));
    assert.deepEqual(list.items.map(x => [x.name, x.rowCount, x.fullName]), [['resumo', 2, fullName]]);
    const page = await as(B, s => svc().outputRows(s, bia(), roomB.id, run.id, 'resumo', {}, ctx));
    assert.deepEqual(page.columns.map(c => c.name), ['region', 'total']);
    assert.deepEqual(page.rows.map(r => r.map(c => (c as { value: unknown }).value)), [['norte', '5'], ['sul', '17']]);
    assert.equal(page.page.nextCursor, null);
    assert.equal(page.digest, list.items[0]!.digest);
    const first = await as(B, s => svc().outputRows(s, bia(), roomB.id, run.id, 'resumo', { limit: '1' }, ctx));
    assert.equal(first.rows.length, 1);
    assert.equal(first.page.nextCursor, '1');
    const second = await as(B, s => svc().outputRows(s, bia(), roomB.id, run.id, 'resumo', { limit: '1', cursor: first.page.nextCursor }, ctx));
    assert.deepEqual(second.rows.map(r => r.map(c => (c as { value: unknown }).value)), [['sul', '17']]);
    assert.equal(second.page.nextCursor, null);
    await assert.rejects(as(B, s => svc().outputRows(s, bia(), roomB.id, run.id, 'resumo', { limit: '1001' }, ctx)), (e: unknown) => status(e) === 400, 'página limitada');
    await assert.rejects(as(B, s => svc().outputRows(s, bia(), roomB.id, run.id, 'inexistente', {}, ctx)), (e: unknown) => status(e) === 404);
    await assert.rejects(as(C, s => svc().outputs(s, cris(), roomB.id, run.id, ctx)), (e: unknown) => status(e) === 404, 'C: lista');
    await assert.rejects(as(C, s => svc().outputRows(s, cris(), roomB.id, run.id, 'resumo', {}, ctx)), (e: unknown) => status(e) === 404, 'C: linhas');
    // The owner only reads through the route: his tenant's normal catalogue continues with nothing, and no exit policy exists there.
    await assert.rejects(readTable(B, bia(), fullName), (e: unknown) => [403, 404].includes(status(e) ?? 0), 'B: Catálogo');
    await assert.rejects(readTable(C, cris(), fullName), (e: unknown) => [403, 404].includes(status(e) ?? 0), 'C: Catálogo');
    for (const T of [B, C]) {
      assert.equal((await as(T, s => s.query('SELECT 1 FROM dados.clean_room_run_outputs'))).rowCount, 0, `${T} no banco`);
      assert.equal((await as(T, s => s.query("SELECT 1 FROM dados.table_names WHERE catalog_name LIKE '%_output'"))).rowCount, 0);
      assert.equal((await as(T, s => s.query("SELECT 1 FROM dados.catalogs WHERE catalog_name LIKE '%_output'"))).rowCount, 0);
      assert.equal((await sql("SELECT 1 FROM fundacao.effective_policies WHERE policy_id LIKE 'clean-room-output-%' AND tenant_id=$1", [T])).rowCount, 0, `${T} without exit policy`);
    }
    // The readers of the owner are on the audit.
    assert.ok((await sql("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation IN ('clean-room.run_output_read','clean-room.run_outputs_read')", [B])).rowCount! >= 2, 'owner audit');
    // Only the person who executed reads: another person from A, without the rule of exit, does not read.
    const outsider = identityOf(A, 'dora', { groups: [] });
    await as(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'dora', subjectKind: 'human', groups: [] }));
    await assert.rejects(as(A, s => svc().outputs(s, outsider, roomB.id, run.id, ctx)), (e: unknown) => [403, 404].includes(status(e) ?? 0));
    assert.equal((await sql("SELECT subject_id FROM fundacao.effective_policies WHERE policy_id LIKE 'clean-room-output-read-%' AND tenant_id=$1", [A])).rows.map((r: { subject_id: string }) => r.subject_id).join(), 'ana');
  });

  await t.test('three room: common contributor (C) receives 404; changing the owner, the old loses the reading and the new read', async () => {
    const idA = (await as(A, s => svc().context(s, ana()))).sharingIdentifier;
    const idC = (await as(C, s => svc().context(s, cris()))).sharingIdentifier;
    const made = await as(B, s => svc().create(s, bia(), { name: 'tres_partes', alias: 'owner', collaborators: [{ sharingIdentifier: idA, alias: 'runner' }, { sharingIdentifier: idC, alias: 'third' }] }, key(), ctx));
    await as(A, s => svc().accept(s, ana(), made.id, key(), ctx));
    await as(C, s => svc().accept(s, cris(), made.id, key(), ctx));
    await as(A, s => svc().addAsset(s, ana(), made.id, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'orders', alias: 'orders' }, key(), ctx));
    const room3 = { id: made.id };
    const nb = await as(A, s => svc().createNotebook(s, ana(), room3.id, { name: 'resumo', language: 'python', content: resumo, executorAlias: 'runner' }, key(), ctx));
    await as(B, s => svc().review(s, bia(), room3.id, nb.id, 1, { decision: 'approve' }, key(), ctx));
    await as(C, s => svc().review(s, cris(), room3.id, nb.id, 1, { decision: 'approve' }, key(), ctx));
    const r3 = await as(A, s => svc().startRun(s, ana(), room3.id, nb.id, { versionNo: 1 }, key(), ctx));
    await tick();
    assert.equal((await stateOf(room3, r3.id)).state, 'succeeded');
    const rowsOf = (page: { rows: unknown[][] }) => page.rows.map(r => r.map(c => (c as { value: unknown }).value));
    await assert.rejects(as(C, s => svc().outputs(s, cris(), room3.id, r3.id, ctx)), (e: unknown) => status(e) === 404, 'C comum: lista');
    await assert.rejects(as(C, s => svc().outputRows(s, cris(), room3.id, r3.id, 'resumo', {}, ctx)), (e: unknown) => status(e) === 404, 'C comum: linhas');
    assert.deepEqual(rowsOf(await as(B, s => svc().outputRows(s, bia(), room3.id, r3.id, 'resumo', {}, ctx))), [['norte', '5'], ['sul', '17']], 'B owner reads');
    const etag = `"${(await as(B, s => svc().get(s, bia(), room3.id, ctx))).revision}"`;
    await as(B, s => svc().setOwner(s, bia(), room3.id, { ownerAlias: 'third' }, etag, key(), ctx));
    await assert.rejects(as(B, s => svc().outputs(s, bia(), room3.id, r3.id, ctx)), (e: unknown) => status(e) === 404, 'B antigo: lista');
    await assert.rejects(as(B, s => svc().outputRows(s, bia(), room3.id, r3.id, 'resumo', {}, ctx)), (e: unknown) => status(e) === 404, 'B antigo: linhas');
    assert.equal((await as(C, s => svc().outputs(s, cris(), room3.id, r3.id, ctx))).items.length, 1, 'C new owner: list');
    assert.deepEqual(rowsOf(await as(C, s => svc().outputRows(s, cris(), room3.id, r3.id, 'resumo', {}, ctx))), [['norte', '5'], ['sul', '17']], 'C new owner: lines');
    assert.equal((await readTable(A, ana(), fullNameOf3(await as(A, s => svc().outputs(s, ana(), room3.id, r3.id, ctx))))).length, 2, 'the executable keeps reading');
  });

  await t.test('retention uses the executable workspace, even with run assets in another; rule that missing deletion fails instead of passing', async () => {
    await sql("CREATE OR REPLACE FUNCTION public.cr_flip_ws() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN UPDATE dados.clean_room_run_assets SET workspace_id = 'ws-outro' WHERE run_id IN (SELECT run_id FROM dados.clean_room_runs WHERE state IN ('queued','running')); RETURN NEW; END $$");
    await sql('ALTER TABLE dados.clean_room_run_assets DISABLE TRIGGER clean_room_run_asset_frozen');
    await sql('CREATE TRIGGER cr_flip BEFORE INSERT ON dados.catalogs FOR EACH ROW EXECUTE FUNCTION public.cr_flip_ws()');
    const room = await roomOwnedByB('ws_outro');
    let r: Awaited<ReturnType<typeof startRun>>;
    try {
      r = await startRun(room, 'runner', 'resumo', resumo);
      await tick();
    } finally {
      await sql('DROP TRIGGER cr_flip ON dados.catalogs');
      await sql('ALTER TABLE dados.clean_room_run_assets ENABLE TRIGGER clean_room_run_asset_frozen');
      await sql('DROP FUNCTION public.cr_flip_ws()');
    }
    assert.equal((await stateOf(room, r.id)).state, 'succeeded');
    assert.equal((await sql("SELECT 1 FROM dados.clean_room_run_assets WHERE run_id=$1 AND workspace_id='ws-outro'", [r.id])).rowCount! > 0, true, 'run assets point to another workspace');
    const out = (await sql('SELECT workspace_id,dataset_id FROM dados.clean_room_run_outputs WHERE run_id=$1', [r.id])).rows[0] as { workspace_id: string; dataset_id: string };
    assert.equal(out.workspace_id, WS, 'the output saves the executable workspace');
    const name = (await as(A, s => svc().outputs(s, ana(), room.id, r.id, ctx))).items[0]!.fullName;
    assert.equal((await readTable(A, ana(), name)).length, 2);
    const live = () => sql("SELECT 1 FROM fundacao.effective_policies WHERE policy_id = $1 AND tenant_id=$2 AND (expires_at IS NULL OR expires_at > now())", ['clean-room-output-read-' + out.dataset_id, A]);
    // Rule searched in the wrong workspace: the deletion fails whole (nothing in half) and the reading continues as it was.
    await sql("UPDATE dados.clean_room_run_outputs SET workspace_id='ws-errado' WHERE run_id=$1", [r.id]);
    await assert.rejects(as(A, s => w.cleanRoomOutputs.purge(s, r.id, 'cr-ws')), /regra de saída não encontrada/);
    await sql('UPDATE dados.clean_room_run_outputs SET workspace_id=$2 WHERE run_id=$1', [r.id, WS]);
    assert.equal((await readTable(A, ana(), name)).length, 2, 'Nothing\'s been erased in half');
    assert.equal((await live()).rowCount, 1);
    // Right Workspace: the room is deleted by the owner (B), the job of the executable deletes and the executable reads nothing anymore.
    const etag = `"${(await as(B, s => svc().get(s, bia(), room.id, ctx))).revision}"`;
    await as(B, s => svc().remove(s, bia(), room.id, etag, key(), ctx));
    await expiry().tick();
    assert.equal((await live()).rowCount, 0, 'read policy repealed');
    await assert.rejects(readTable(A, ana(), name), (e: unknown) => [403, 404].includes(status(e) ?? 0));
  });

  await t.test('actual line count: file that does not match the declared by notebook refuses exit and leaves nothing', async () => {
    const room = await roomOwnedByA('conta_real');
    const before = (await tablesLeft()).length;
    w.cleanRoomRows.override = async (bytes, limits, hint) => Buffer.concat([await parquetNdjson(bytes, limits, hint), Buffer.from(JSON.stringify(['extra', '1']) + String.fromCharCode(10))]);
    let r: Awaited<ReturnType<typeof startRun>>;
    try {
      r = await startRun(room, 'creator', 'resumo', resumo);
      await tick();
    } finally { delete w.cleanRoomRows.override; }
    assert.equal((await stateOf(room, r.id)).state, 'failed');
    assert.equal((await tablesLeft()).length, before);
    assert.equal((await sql('SELECT 1 FROM dados.clean_room_run_outputs WHERE run_id=$1', [r.id])).rowCount, 0);
  });

  await t.test('catalog <room>_output that already belongs to another owner: run uses unique name, and delete removes only its catalog', async () => {
    await sql("INSERT INTO dados.catalogs (tenant_id, workspace_id, catalog_name, owner_subject_id, created_at) VALUES ($1,$2,'conflito_output','dora', now())", [A, WS]);
    const room = await roomOwnedByA('conflito');
    const r = await startRun(room, 'creator', 'resumo', resumo);
    await tick();
    assert.equal((await stateOf(room, r.id)).state, 'succeeded');
    const out = (await as(A, s => svc().outputs(s, ana(), room.id, r.id, ctx))).items[0]!;
    assert.match(out.catalog, /^conflito_[0-9a-f]{8}_output$/);
    assert.equal((await readTable(A, ana(), out.fullName)).length, 2);
    const etag = `"${(await as(A, s => svc().get(s, ana(), room.id, ctx))).revision}"`;
    await as(A, s => svc().remove(s, ana(), room.id, etag, key(), ctx));
    assert.equal((await sql('SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND catalog_name=$2', [A, out.catalog])).rowCount, 0, 'single catalogue deleted');
    assert.equal((await sql("SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND catalog_name='conflito_output' AND owner_subject_id='dora'", [A])).rowCount, 1, 'the other owner\'s follows');
  });

  await t.test('run_finished brings digest and count of rows per table', async () => {
    const fin = (await events(roomB, 'run_finished')).find(e => e.target?.startsWith('resumo@v1:'))!;
    const digest = (await as(A, s => svc().outputs(s, ana(), roomB.id, run.id, ctx))).items[0]!.digest;
    assert.ok(fin.target!.endsWith(` out=resumo:2:${digest.slice(7, 23)}`), fin.target!);
  });

  await t.test('limit of 10 tables: 10 pass, 11 miss the run and nothing stays in the Catalog', async () => {
    const make = (n: number) => ['for i in range(' + n + '):', '    write_output("t%d" % i, [{"v": i}])', 'result = {"ok": True}'].join('\n');
    const room = await roomOwnedByA('dez_tabelas');
    const ten = await startRun(room, 'creator', 'dez', make(10));
    await tick();
    assert.equal((await stateOf(room, ten.id)).state, 'succeeded');
    assert.equal((await as(A, s => svc().outputs(s, ana(), room.id, ten.id, ctx))).items.length, 10);
    const before = (await tablesLeft()).length;
    const eleven = await startRun(room, 'creator', 'onze', make(11));
    await tick();
    const failed = await stateOf(room, eleven.id);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.message, 'Erro no notebook.');
    assert.equal((await tablesLeft()).length, before, 'no table of the 11th attempt was left');
    assert.equal((await sql('SELECT 1 FROM dados.clean_room_run_outputs WHERE run_id=$1', [eleven.id])).rowCount, 0);
    // The database also refuses the 11th, even by whom it calls the direct function.
    const tenFid = (await sql('SELECT fundacao_run_id FROM dados.clean_room_runs WHERE run_id=$1', [ten.id])).rows[0].fundacao_run_id as string;
    await assert.rejects(as(A, s => s.query("SELECT dados.clean_room_output_record($1,$3,'extra','c','s','d',1,1,$2,'[]'::jsonb,'[]'::jsonb,false)", [tenFid, 'sha256:' + '1'.repeat(64), WS])), /válido|10 tabelas/);
  });

  await t.test('cancel run after posted output deletes partial output', async () => {
    const room = await roomOwnedByA('cancela_sala');
    const original = w.runs.runs.commit;
    let canceled = false;
    // Between the publication of the tables and the run commit, the executable cancels: the partial output must disappear along with the discard of the result.
    w.runs.runs.commit = (async (...args: Parameters<typeof original>) => {
      if (!canceled) {
        canceled = true;
        const pending = (await sql("SELECT run_id FROM dados.clean_room_runs WHERE state='running' AND room_id=$1", [room.id])).rows[0].run_id as string;
        await as(A, s => svc().cancelRun(s, ana(), room.id, pending, key(), ctx));
      }
      return original.apply(w.runs.runs, args);
    }) as typeof original;
    let r: Awaited<ReturnType<typeof startRun>>;
    try {
      r = await startRun(room, 'creator', 'parcial', resumo);
      await tick();
    } finally { w.runs.runs.commit = original; }
    assert.ok(canceled, 'the cancellation took place in the middle');
    assert.equal((await stateOf(room, r.id)).state, 'canceled');
    const rows = (await sql('SELECT table_name,purged_at FROM dados.clean_room_run_outputs WHERE run_id=$1', [r.id])).rows;
    assert.ok(rows.length === 1 && rows.every((x: { purged_at: Date | null }) => x.purged_at !== null), 'the partial output was published and then erased');
    assert.equal((await sql("SELECT 1 FROM dados.table_names n JOIN dados.clean_room_run_outputs o ON o.dataset_id=n.dataset_id WHERE o.run_id=$1", [r.id])).rowCount, 0);
    await assert.rejects(as(A, s => svc().outputs(s, ana(), room.id, r.id, ctx)), (e: unknown) => status(e) === 404);
  });

  await t.test('delete the room deletes the outputs (A is the owner: on time; B is the owner: in the job cycle)', async () => {
    // Owner = executor: leaves on time.
    const own = await roomOwnedByA('apaga_a');
    const ra = await startRun(own, 'creator', 'resumo', resumo);
    await tick();
    assert.equal((await stateOf(own, ra.id)).state, 'succeeded');
    const nameA = (await as(A, s => svc().outputs(s, ana(), own.id, ra.id, ctx))).items[0]!.fullName;
    assert.equal((await readTable(A, ana(), nameA)).length, 2);
    const etagA = `"${(await as(A, s => svc().get(s, ana(), own.id, ctx))).revision}"`;
    await as(A, s => svc().remove(s, ana(), own.id, etagA, key(), ctx));
    assert.equal((await sql("SELECT 1 FROM dados.table_names WHERE catalog_name || '.' || schema_name || '.' || table_name = $1", [nameA])).rowCount, 0);
    await assert.rejects(readTable(A, ana(), nameA), (e: unknown) => [403, 404].includes(status(e) ?? 0));
    // Owner = other tenant (B): the request tag; the job of the executable deletes.
    const other = await roomOwnedByB('apaga_b');
    const rb = await startRun(other, 'runner', 'resumo', resumo);
    await tick();
    assert.equal((await stateOf(other, rb.id)).state, 'succeeded');
    const nameB = (await as(A, s => svc().outputs(s, ana(), other.id, rb.id, ctx))).items[0]!.fullName;
    const etagB = `"${(await as(B, s => svc().get(s, bia(), other.id, ctx))).revision}"`;
    await as(B, s => svc().remove(s, bia(), other.id, etagB, key(), ctx));
    assert.equal((await sql('SELECT count(*)::int AS n FROM dados.clean_room_run_outputs WHERE run_id=$1 AND purge_requested_at IS NOT NULL AND purged_at IS NULL', [rb.id])).rows[0].n, 1, 'ticked, not yet deleted');
    await expiry().tick();
    assert.equal((await sql("SELECT 1 FROM dados.table_names WHERE catalog_name || '.' || schema_name || '.' || table_name = $1", [nameB])).rowCount, 0);
    await assert.rejects(readTable(A, ana(), nameB), (e: unknown) => [403, 404].includes(status(e) ?? 0));
  });

  await t.test('31 days ahead: the job goes out, the run gets blown out, the event comes out and reading goes 404', async () => {
    assert.equal((await readTable(A, ana(), fullName)).length, 2, 'still reads before 30 days');
    assert.equal((await expiry().tick()).length, 0, 'Nothing wins before the hour');
    const dataset = { tenantId: A, workspaceId: WS, id: (await sql('SELECT dataset_id FROM dados.clean_room_run_outputs WHERE run_id=$1', [run.id])).rows[0].dataset_id as string };
    const world = w.backend as unknown as { aws: { keys(prefix?: string): string[] }; fakePolaris: { tables: Map<string, unknown> } };
    const prefix = 'warehouse/' + tableIdentifier(dataset).namespace[0] + '/' + tableIdentifier(dataset).name + '/';
    assert.ok(world.aws.keys().some(k => k.includes(tableIdentifier(dataset).name)), 'Physical files exist before retention');
    // The database uses its own watch: to really win is to back off the expires_at from run (the app clock alone does not anticipate anything).
    await sql("UPDATE dados.clean_room_runs SET expires_at = clock_timestamp() - interval '1 second' WHERE run_id=$1", [run.id]);
    const saved = w.clock.current;
    w.clock.current = new Date(Date.now() + 31 * day);
    try {
      const done = await expiry().tick();
      const state = (await sql('SELECT state FROM dados.clean_room_runs WHERE run_id=$1', [run.id])).rows[0].state;
      assert.equal(state, 'expired');
      assert.equal((await events(roomB, 'run_output_expired')).filter(e => e.target?.startsWith('resumo@v1:')).length, 1);
      await assert.rejects(readTable(A, ana(), fullName), (e: unknown) => status(e) === 404);
      await assert.rejects(as(A, s => svc().outputs(s, ana(), roomB.id, run.id, ctx)), (e: unknown) => status(e) === 404);
      assert.equal((await sql("SELECT 1 FROM fundacao.effective_policies WHERE policy_id LIKE 'clean-room-output-read-%' AND expires_at IS NULL AND tenant_id=$1 AND resource_id IN (SELECT dataset_id FROM dados.clean_room_run_outputs WHERE run_id=$2)", [A, run.id])).rowCount, 0, 'policy repealed');
      assert.equal((await sql("SELECT 1 FROM dados.schemas WHERE schema_name = $1", [fullName.split('.')[1]])).rowCount, 0, 'schema apagado');
      assert.equal((await sql('SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND catalog_name=$2', [A, fullName.split('.')[0]])).rowCount, 0, 'empty catalogue deleted');
      assert.equal(world.aws.keys().filter(k => k.includes(tableIdentifier(dataset).name)).length, 0, 'Parquet physical files have been released');
      assert.equal([...world.fakePolaris.tables.keys()].filter(k => k.includes(tableIdentifier(dataset).name)).length, 0, 'table exited Polaris');
      assert.ok(prefix.length > 0);
      assert.equal((await expiry().tick()).length, 0, 'second cycle does not repeat the event');
    } finally { w.clock.current = saved; }
  });
});

test('Clean Room 3c: security reinforcements of the exits (database clock, system only job, closed preview, byte limit, signaled truncation)', { skip, timeout }, async () => {
  const room = await roomOwnedByB('reforco_sala');
  const big = [
    'n = write_output("grande", [{"region": ("x" * 600) + str(i), "total": i} for i in range(600)])',
    'result = {"linhas": n}',
  ].join('\n');
  const small = await startRun(room, 'runner', 'resumo', resumo);
  const large = await startRun(room, 'runner', 'grande', big);
  await tick();
  assert.equal((await stateOf(room, small.id)).state, 'succeeded');
  assert.equal((await stateOf(room, large.id)).state, 'succeeded');
  const page = (T: string, who: ReturnType<typeof ana>, runId: string, table: string) => as(T, s => svc().outputRows(s, who, room.id, runId, table, { limit: '1000' }, ctx));

  // Signed truncation: the large copy passed from the cut of 256 KB; the small came whole.
  const cut = await page(B, bia(), large.id, 'grande');
  assert.equal(cut.previewTruncated, true);
  assert.ok(cut.rows.length > 0 && cut.rows.length < 600, `cut bytes (${cut.rows.length})`);
  assert.equal((await page(B, bia(), small.id, 'resumo')).previewTruncated, false);
  assert.equal((await page(A, ana(), large.id, 'grande')).previewTruncated, true, 'the executable also sees the signal');

  // The executable does not read the direct preview column (neither by SELECT*); the columns without preview continue reading.
  await assert.rejects(as(A, s => s.query('SELECT preview FROM dados.clean_room_run_outputs')), /permission denied/);
  await assert.rejects(as(A, s => s.query('SELECT * FROM dados.clean_room_run_outputs')), /permission denied/);
  assert.ok((await as(A, s => s.query('SELECT table_name, preview_truncated FROM dados.clean_room_run_outputs WHERE run_id=$1', [large.id]))).rowCount === 1);

  // clean_room_tenants_due returns other tenants: denied common tenant session (only system role runs).
  await assert.rejects(as(A, s => s.query('SELECT * FROM dados.clean_room_tenants_due(now())')), /permission denied/);
  await assert.rejects(as(C, s => s.query('SELECT * FROM dados.clean_room_tenants_due(now() + interval \'90 days\')')), /permission denied/);

  // Byte limit in the database: 600 elements of 2000 bytes go beyond the limit of 1 MiB.
  await assert.rejects(sql("UPDATE dados.clean_room_run_outputs SET preview = (SELECT jsonb_agg(repeat('x', 2000)) FROM generate_series(1, 600)) WHERE run_id=$1", [small.id]), /clean_room_run_outputs_preview_bytes/);

  // Reading the owner after maturity: by direct SQL, even passing an old instant (the function does not accept the parameter) or the executable anymore.
  const direct = (T: string) => as(T, s => s.query("SELECT * FROM dados.clean_room_owner_output_rows($1::uuid,$2::uuid,'resumo',0,10)", [room.id, small.id]));
  const directList = (T: string) => as(T, s => s.query('SELECT * FROM dados.clean_room_owner_outputs($1::uuid,$2::uuid)', [room.id, small.id]));
  const directExec = () => as(A, s => s.query("SELECT * FROM dados.clean_room_executor_output_rows($1::uuid,$2::uuid,'resumo','ana',0,10)", [room.id, small.id]));
  assert.equal((await direct(B)).rowCount, 1, 'before maturity the owner reads');
  assert.equal((await directList(B)).rowCount, 1);
  assert.equal((await directExec()).rowCount, 1);
  assert.equal((await direct(C)).rowCount, 0, 'C is not an owner');
  await sql("UPDATE dados.clean_room_runs SET expires_at = clock_timestamp() - interval '1 second' WHERE run_id=$1", [small.id]);
  assert.equal((await direct(B)).rowCount, 0, 'expired: denied by direct SQL');
  assert.equal((await directList(B)).rowCount, 0);
  assert.equal((await directExec()).rowCount, 0, 'expired: the executable does not read the lines either');
  await assert.rejects(as(B, s => s.query("SELECT * FROM dados.clean_room_owner_output_rows($1::uuid,$2::uuid,'resumo','1970-01-01'::timestamptz,0,10)", [room.id, small.id])), /does not exist|não existe/);

  // expire_run does not anticipate: with an instant in the future, run still valid does not expire.
  const stillValid = await as(A, s => s.query<{ ok: boolean }>("SELECT dados.clean_room_expire_run($1::uuid, now() + interval '90 days') AS ok", [large.id]));
  assert.equal(stillValid.rows[0]!.ok, false);
  assert.equal((await sql('SELECT state FROM dados.clean_room_runs WHERE run_id=$1', [large.id])).rows[0].state, 'succeeded');
});
