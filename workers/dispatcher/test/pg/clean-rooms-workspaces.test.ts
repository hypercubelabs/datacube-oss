// DAT-248 / ADR-28 item 7 (C-slice): Clean Room with a WORKSPACE account of the same participant, from end to end in PC.
// Participants: A/WS (creator, owner and executor, has `orders`) and A/ws-2 (invited, has `customers`), the two of the account tenant-a; ws-4 (member without administration) and C (other account) are left out.
// Each session opens with app.workspace_id, as identity.resolve does in a request: that's what RLS par sees. SQL (DuckDB double) Notebooks; no Python.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createCleanRoomsService } from '../../../../platform/catalog/src/clean-rooms.ts';
import { Denied, ensureDefaultNamespaces, unwrap } from '../../../../platform/catalog/src/index.ts';
import { createCleanRoomExecutor } from '../../../../platform/api/src/clean-room-runs.ts';
import { grantMembership } from '../../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { adminContext } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import type { LogicalSchema, TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { fakeBackend } from '../support/fake-backend.ts';
import { receivedInputs, A, WS, buildTableWorld } from '../support/tabelas.ts';
import type { ControlledSandbox, TableWorld } from '../support/tabelas.ts';
import type { SandboxArgs, SandboxResult } from '../../src/sandbox.ts';

const W2 = 'ws-2', W3 = 'ws-3', W4 = 'ws-4', C = 'tenant-c';
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }, { name: 'amount', type: 'integer', nullable: false }] };
const row = (id: number, region: string, amount: number): TypedValue[] => [{ type: 'integer', value: String(id) }, { type: 'string', value: region }, { type: 'integer', value: String(amount) }];
const ctx = { requestId: 'cr-ws' };
const timeout = 300_000;
const seen: Array<Record<string, { rows: unknown[][] }>> = [];

let w: TableWorld;
const ana = () => identityOf(A, 'ana', { groups: ['analysts', 'admin'] });
const bia = () => identityOf(A, 'bia', { groups: ['admin'], workspaceId: W2 });
const dan = () => identityOf(A, 'dan', { groups: [], workspaceId: W4 });
const cris = () => identityOf(C, 'cris', { groups: ['admin'] });
let counter = 0;
const key = () => `crws-${++counter}`;
const svc = () => createCleanRoomsService({ policy: { versionKey: w.policyKey, now: () => w.clock.current } as never, tables: w.catalog, now: () => w.clock.current, executor: createCleanRoomExecutor(w.runs.runs) });
/** Tenant session with the workspace of the recorded identity, such as the actual request (RLS per pair reads app.workspace_id). */
const as = <R>(T: string, who: ReturnType<typeof ana>, fn: (s: Parameters<Parameters<TableWorld['app']['withTenant']>[1]>[0]) => Promise<R>) =>
  w.app.withTenant(T, async s => { await s.query("SELECT set_config('app.workspace_id',$1,true), set_config('app.identity_workspace',$1,true)", [who.principal.workspaceId]); return fn(s); });
const tick = async () => { await w.dispatcher.tick(); await w.dispatcher.idle(); };
const sql = (text: string, values: unknown[] = []) => w.runs.testDb.admin.query(text, values);
const code = (refusal: unknown) => (refusal as { status?: number }).status;
const rejects = async (p: Promise<unknown>, status: number, why: string) => assert.equal(await p.then(() => 0, e => code(e)), status, why);

before(async () => {
  const backend = await fakeBackend();
  const spy = (async (args: SandboxArgs): Promise<SandboxResult> => {
    const inputs = (receivedInputs(args.job) ?? {}) as Record<string, { rows: unknown[][] }>;
    seen.push(inputs);
    const table = inputs['creator.orders'];
    const total = (table?.rows ?? []).reduce((sum, r) => sum + Number((r[2] as { value: string }).value), 0);
    const value = { columns: [{ name: 'n', type: 'integer', nullable: true }, { name: 'total', type: 'integer', nullable: true }], rows: [[String(table?.rows.length ?? 0), String(total)]] };
    return { outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: digest(value), files: [] } as SandboxResult;
  }) as ControlledSandbox;
  spy.next = []; spy.seen = [];
  w = await buildTableWorld(backend, { sandbox: spy, cleanRoom: true });
  const members: Array<[string, string, string, string[]]> = [[A, WS, 'ana', ['analysts', 'admin']], [A, W2, 'ana', ['admin']], [A, W2, 'bia', ['admin']], [A, W4, 'dan', []], [A, W4, 'ana', []], [C, WS, 'cris', ['admin']]];
  for (const [T, W, who, groups] of members) {
    await w.app.withTenant(T, async s => {
      await grantMembership(s, adminContext(T, W), { workspaceId: W, subjectId: who, subjectKind: 'human', groups });
      for (const kind of ['catalog', 'schema', 'dataset']) await publishPolicy(s, adminContext(T, W), { policyId: `${who}-${kind}`, workspaceId: W, subject: { kind: 'human', id: who }, resource: { kind }, operations: ['create', 'read', 'write', 'execute'], allowedColumns: ['id', 'region', 'amount'] });
      await ensureDefaultNamespaces(s, W, { principal: identityOf(T, who, { workspaceId: W }).principal, requestId: 'cr' });
    });
  }
  // Account registration (the list of inviting workspaces comes from it): ws-2 and ws-4 exist and ws-3 also, but the ana only manages ws-2.
  for (const [id, name] of [[W2, 'Parceiro'], [W3, 'Outro'], [W4, 'Observador']]) await sql("INSERT INTO fundacao.workspaces (tenant_id,workspace_id,name,created_by) VALUES ($1,$2,$3,'teste')", [A, id, name]);
}, { timeout });
after(async () => { if (w) await w.close(); });

async function seedTable(T: string, W: string, who: ReturnType<typeof ana>, name: string, rows: TypedValue[][]) {
  return as(T, who, async s => {
    const asset = unwrap(await w.catalog.createAsset(s, who, { parent: null, kind: 'dataset', name, classification: 'internal' }, `ds-${T}-${W}-${name}`, ctx));
    const id = asset.ref.id, snapshotId = `snap-${W}-${name}`;
    const metadataDigest = await w.backend.stageRows({ tenantId: T, workspaceId: W, datasetId: id, runId: `seed-${W}-${name}`, attemptId: 'a1', snapshotId, expectedSnapshotId: null, schema, rows });
    unwrap(await w.catalog.commitSnapshot(s, who, {
      commit: { dataset: { tenantId: T, workspaceId: W, kind: 'dataset', id, version: 'current' }, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest, runId: `seed-${W}-${name}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `seed-${W}-${name}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
      schema, format: 'iceberg', physicalBinding: { tenantId: T, workspaceId: W, kind: 'iceberg-binding', id: `binding-${id}`, version: 'v1' },
    }, ctx));
    await w.catalog.registerTable(s, W, { catalog: 'workspace', schema: 'default', table: name, datasetId: id, createdBy: who.principal.subjectId, now: new Date(), ownershipActor: who.principal });
    return id;
  });
}

test('Clean Room between workspaces of the same account: managed workspace only invitation, raw data isolation, approved execution, output and cut', { timeout }, async t => {
  const ordersId = await seedTable(A, WS, ana(), 'orders', [row(1, 'sul', 10), row(2, 'norte', 5), row(3, 'sul', 7)]);
  const customersId = await seedTable(A, W2, bia(), 'customers', [row(1, 'sul', 100), row(2, 'sul', 200), row(3, 'leste', 999)]);
  const idOf = async (T: string, who: ReturnType<typeof ana>) => (await as(T, who, s => svc().context(s, who)));
  let roomId = '';

  await t.test('only appear for invitation other workspaces of the account that the person manages', async () => {
    const ctxA = await idOf(A, ana());
    assert.deepEqual(ctxA.workspaces.map(x => x.workspaceId), [W2], 'ws-3 (no link) and ws-4 (only member) are left out');
    assert.notEqual(ctxA.workspaces[0]!.sharingIdentifier, ctxA.sharingIdentifier);
    const forBia = await idOf(A, bia());
    assert.deepEqual(forBia.workspaces.map(x => x.workspaceId), [], 'who manages only the workspace itself has no other to invite');
    // The calculated identifier of ws-3 and ws-4 (which opened the screen and is in the directory) are not valid: the person does not manage them.
    const idW4 = (await idOf(A, dan())).sharingIdentifier;
    await rejects(as(A, ana(), s => svc().create(s, ana(), { name: 'sem_admin', alias: 'creator', collaborators: [{ sharingIdentifier: idW4, alias: 'obs' }] }, key(), ctx)), 404, 'ws-4 no diretório, mas sem administração');
    assert.equal((await sql('SELECT 1 FROM dados.clean_rooms WHERE name=$1', ['sem_admin'])).rowCount, 0, 'The whole creation was undone');
  });

  await t.test('the invited workspace sees the invitation, accepts and adds the asset itself; outsiders do not see the room', async () => {
    const idW2 = (await idOf(A, ana())).workspaces[0]!.sharingIdentifier;
    const made = await as(A, ana(), s => svc().create(s, ana(), { name: 'ws_room', alias: 'creator', collaborators: [{ sharingIdentifier: idW2, alias: 'partner' }] }, key(), ctx));
    roomId = made.id;
    assert.deepEqual(made.collaborators.map(c => [c.alias, c.state]), [['creator', 'active'], ['partner', 'invited']]);
    // Guest pending: sees the room and the invitation itself (as among tenants).
    const pending = await as(A, bia(), s => svc().get(s, bia(), roomId, ctx));
    assert.equal(pending.collaborators.find(c => c.current)?.alias, 'partner');
    await as(A, bia(), s => svc().accept(s, bia(), roomId, key(), ctx));
    assert.equal((await as(A, bia(), s => svc().list(s, bia(), ctx))).items.length, 1);
    // Out: ws-4 from the same account and another account.
    await rejects(as(A, dan(), s => svc().get(s, dan(), roomId, ctx)), 404, 'ws-4 da mesma conta');
    assert.equal((await as(A, dan(), s => svc().list(s, dan(), ctx))).items.length, 0);
    await rejects(as(C, cris(), s => svc().get(s, cris(), roomId, ctx)), 404, 'outra conta');
    // The creator and guest are different participants: B does not act as an owner or creator.
    await rejects(as(A, bia(), s => svc().remove(s, bia(), roomId, '"2"', key(), ctx)), 403, 'convidado não apaga a sala');
    await rejects(as(A, bia(), s => svc().setOwner(s, bia(), roomId, { ownerAlias: 'partner', ownerSubjectId: 'bia' }, '"2"', key(), ctx)), 403, 'convidado não troca o dono');
    // Each adds the asset itself; the other appears only as a metadata.
    await as(A, ana(), s => svc().addAsset(s, ana(), roomId, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'orders', alias: 'orders' }, key(), ctx));
    const b = await as(A, bia(), s => svc().addAsset(s, bia(), roomId, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'customers', alias: 'customers', partition: { column: 'region', value: 'sul' } }, key(), ctx));
    assert.equal(b.collaboratorAlias, 'partner');
    const forB = (await as(A, bia(), s => svc().assets(s, bia(), roomId, ctx))).items;
    assert.deepEqual(forB.map(x => [x.collaboratorAlias, x.alias, x.source === null]), [['partner', 'customers', false], ['creator', 'orders', true]].sort((x, y) => String(x[1]).localeCompare(String(y[1]))));
    const forA = (await as(A, ana(), s => svc().assets(s, ana(), roomId, ctx))).items;
    assert.equal(forA.find(x => x.alias === 'customers')!.source, null, 'the origin of the asset of B does not reach A');
    // B does not add the table of A (it does not exist in the catalogue of ws-2).
    await rejects(as(A, bia(), s => svc().addAsset(s, bia(), roomId, { kind: 'table', catalog: 'workspace', schema: 'default', table: 'orders', alias: 'roubo' }, key(), ctx)), 404, 'tabela de A não existe para B');
  });

  await t.test('B does not read raw A asset outside approved execution: neither by SQL nor by the catalogue', async () => {
    // SQL: Only the origin of the asset itself appears in the ws-2 session; A (and lines) do not.
    const sources = (await as(A, bia(), s => s.query('SELECT table_name FROM dados.clean_room_asset_sources WHERE room_id=$1', [roomId]))).rows.map(r => r.table_name);
    assert.deepEqual(sources, ['customers']);
    const sourcesA = (await as(A, ana(), s => s.query('SELECT table_name FROM dados.clean_room_asset_sources WHERE room_id=$1', [roomId]))).rows.map(r => r.table_name);
    assert.deepEqual(sourcesA, ['orders'], 'and A does not see the origin of the asset of B');
    assert.equal((await as(A, bia(), s => s.query('SELECT 1 FROM dados.clean_room_run_assets'))).rowCount, 0);
    // Cross-written by SQL: B does not become an owner, does not delete, read or change A's active.
    assert.equal((await as(A, bia(), s => s.query('UPDATE dados.clean_rooms SET owner_alias=$2 WHERE room_id=$1', [roomId, 'partner']))).rowCount, 0);
    assert.equal((await as(A, bia(), s => s.query("UPDATE dados.clean_room_assets SET columns='[{\"name\":\"x\",\"type\":\"string\"}]'::jsonb WHERE room_id=$1 AND alias='orders'", [roomId]))).rowCount, 0);
    assert.equal((await as(A, bia(), s => s.query("DELETE FROM dados.clean_room_assets WHERE room_id=$1 AND alias='orders'", [roomId]))).rowCount, 0);
    // Catalog: The A `workspace` catalogue is isolated and unconnected with ws-2; name, id and reading per page are refused.
    const byName = await as(A, bia(), s => w.catalog.getTable(s, bia(), { catalog: 'workspace', schema: 'default', table: 'orders' }, { requestId: 'x' }));
    assert.ok(byName instanceof Denied, 'by name');
    const byId = await as(A, bia(), s => w.catalog.getDatasetMaterializationVersion(s, bia(), ordersId, 'v1', { requestId: 'x', datasetWorkspaceId: WS }));
    assert.ok(byId instanceof Denied || 'refusal' in byId, 'by dataset id');
    const forA = await as(A, ana(), s => w.catalog.getDatasetMaterializationVersion(s, ana(), ordersId, 'v1', { requestId: 'x' }));
    assert.ok(!(forA instanceof Denied), 'dataset owner keeps reading');
    // The B asset is also not read by A out of execution (B customers never enter the A workspace).
    const reverse = await as(A, ana(), s => w.catalog.getDatasetMaterializationVersion(s, ana(), customersId, 'v1', { requestId: 'x', datasetWorkspaceId: W2 }));
    assert.ok(reverse instanceof Denied || 'refusal' in reverse, 'A does not read the dataset of B');
  });

  let runId = '', secondRun = '';
  await t.test('B notebook needs A approval; the approved execution reads only fixed assets and only the result comes out', async () => {
    const nb = await as(A, bia(), s => svc().createNotebook(s, bia(), roomId, { name: 'totals', language: 'sql', content: 'SELECT count(*) AS n, sum(amount) AS total FROM creator.orders', executorAlias: 'creator' }, key(), ctx));
    assert.equal(nb.version.approval.state, 'pending');
    await rejects(as(A, ana(), s => svc().startRun(s, ana(), roomId, nb.id, { versionNo: 1 }, key(), ctx)), 409, 'sem a aprovação de A');
    await rejects(as(A, bia(), s => svc().startRun(s, bia(), roomId, nb.id, { versionNo: 1 }, key(), ctx)), 403, 'B não é o executor');
    await as(A, ana(), s => svc().review(s, ana(), roomId, nb.id, 1, { decision: 'approve' }, key(), ctx));
    const run = await as(A, ana(), s => svc().startRun(s, ana(), roomId, nb.id, { versionNo: 1 }, key(), ctx));
    runId = run.id;
    assert.equal(run.state, 'queued');
    assert.deepEqual(run.assets!.map(a => `${a.collaboratorAlias}.${a.alias}`).sort(), ['creator.orders', 'partner.customers']);
    assert.equal((await as(A, bia(), s => svc().run(s, bia(), roomId, runId, ctx))).assets, null, 'B sees run without fixed assets');
    seen.length = 0;
    await tick();
    const done = await as(A, ana(), s => svc().run(s, ana(), roomId, runId, ctx));
    assert.equal(done.state, 'succeeded', JSON.stringify(done));
    // The engine received only the closed list, with the partition fixed from B (without the east region).
    const inputs = seen.at(-1)!;
    assert.deepEqual(Object.keys(inputs).sort(), ['creator.orders', 'partner.customers']);
    assert.ok(!JSON.stringify(inputs).includes('999'), 'the line outside the fixed partition never reaches the engine');
    // The result is only from the executable: B (author of the notebook) receives 404 in the result and outputs.
    const result = await as(A, ana(), s => svc().result(s, ana(), roomId, runId, {}, ctx));
    assert.deepEqual(result.rows, [[{ type: 'integer', value: '3' }, { type: 'integer', value: '22' }]]);
    await rejects(as(A, bia(), s => svc().result(s, bia(), roomId, runId, {}, ctx)), 404, 'resultado do executor');
    await rejects(as(A, bia(), s => svc().outputs(s, bia(), roomId, runId, ctx)), 404, 'saídas do executor');
    // By SQL and the normal route of results, the result of the run of the room only exists in the executable workspace.
    const fid = (await sql('SELECT fundacao_run_id FROM dados.clean_room_runs WHERE run_id=$1', [runId])).rows[0]!.fundacao_run_id as string;
    assert.equal((await as(A, bia(), s => s.query('SELECT 1 FROM dados.results WHERE result_id::text=$1', [fid]))).rowCount, 0, 'B does not read the result line');
    assert.equal((await as(A, ana(), s => s.query('SELECT 1 FROM dados.results WHERE result_id::text=$1', [fid]))).rowCount, 1);
    assert.equal((await as(A, ana(), s => s.query('SELECT dados.clean_room_result_owned($1) AS owned', [fid]))).rows[0]!.owned, true, 'the generic route treats the result as the room');
    assert.equal((await as(A, bia(), s => s.query('SELECT dados.clean_room_result_owned($1) AS owned', [fid]))).rows[0]!.owned, false);
  });

  await t.test('Remove B cuts access: run in progress cancels, active and notebook exits and the room disappears to it', async () => {
    const nb2 = await as(A, bia(), s => svc().createNotebook(s, bia(), roomId, { name: 'again', language: 'sql', content: 'SELECT count(*) AS n, sum(amount) AS total FROM creator.orders', executorAlias: 'creator' }, key(), ctx));
    await as(A, ana(), s => svc().review(s, ana(), roomId, nb2.id, 1, { decision: 'approve' }, key(), ctx));
    secondRun = (await as(A, ana(), s => svc().startRun(s, ana(), roomId, nb2.id, { versionNo: 1 }, key(), ctx))).id;
    await as(A, bia(), s => svc().leave(s, bia(), roomId, key(), ctx));
    const canceled = await as(A, ana(), s => svc().run(s, ana(), roomId, secondRun, ctx));
    assert.equal(canceled.state, 'canceled');
    await tick();
    assert.equal((await as(A, ana(), s => svc().run(s, ana(), roomId, secondRun, ctx))).state, 'canceled', 'the dispatcher does not revive the run');
    await rejects(as(A, bia(), s => svc().get(s, bia(), roomId, ctx)), 404, 'B não vê mais a sala');
    await rejects(as(A, bia(), s => svc().assets(s, bia(), roomId, ctx)), 404, 'nem os ativos');
    assert.equal((await as(A, bia(), s => s.query('SELECT 1 FROM dados.clean_room_collaborators WHERE room_id=$1', [roomId]))).rowCount, 0);
    assert.equal((await as(A, ana(), s => svc().get(s, ana(), roomId, ctx))).collaborators.length, 1);
    assert.equal((await as(A, ana(), s => svc().assets(s, ana(), roomId, ctx))).items.length, 1, 'Only the A asset stays');
    assert.equal((await as(A, ana(), s => svc().notebooks(s, ana(), roomId, ctx))).items.length, 0, 'B notebooks are out.');
    // B dataset's still on him in his workspace.
    assert.ok(!((await as(A, bia(), s => w.catalog.getDatasetMaterializationVersion(s, bia(), customersId, 'v1', { requestId: 'x' }))) instanceof Denied));
  });

  await t.test('delete the room cuts everyone\'s access', async () => {
    const idW2 = (await idOf(A, ana())).workspaces[0]!.sharingIdentifier;
    const made = await as(A, ana(), s => svc().create(s, ana(), { name: 'ws_room_2', alias: 'creator', collaborators: [{ sharingIdentifier: idW2, alias: 'partner' }] }, key(), ctx));
    await as(A, bia(), s => svc().accept(s, bia(), made.id, key(), ctx));
    const current = await as(A, ana(), s => svc().get(s, ana(), made.id, ctx));
    await as(A, ana(), s => svc().remove(s, ana(), made.id, `"${current.revision}"`, key(), ctx));
    await rejects(as(A, bia(), s => svc().get(s, bia(), made.id, ctx)), 404, 'B depois da exclusão');
    await rejects(as(A, ana(), s => svc().get(s, ana(), made.id, ctx)), 404, 'o dono também');
  });
});
