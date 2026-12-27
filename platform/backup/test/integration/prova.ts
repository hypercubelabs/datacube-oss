// Verify backup and restore against a running installation in backup.yml. The workflow invokes three phases.
// semear creates real Polaris and SeaweedFS snapshots, one deletion, a pending outbox event and a signed search cursor.
// Save the state in DATACUBE_PROVA_ESTADO. depois-do-backup adds a marker, deletes one item and modifies another.
// verificar checks the restored checkpoint, deletions, physical files, replay behavior and the restore plan.
// The original cursor must still work with the restored keys. Failures exit nonzero. Publish results in the job summary.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Denied, unwrap } from '@datacube/catalog';
import { indexUpsert } from '@datacube/search';
import { expectedTableKey, tableIdentifier } from '@datacube/storage';
import { row, scanIds, stage } from '../../../storage/test/integration/world.ts';
import { A, WS, admin, ctx, openWorld } from './world.ts';
import type { ProofWorld } from './world.ts';

const stateFile = process.env.DATACUBE_PROVA_ESTADO ?? '/estado/estado.json';
const titles = { antes: 'prova-excluido-antes-do-backup', alvo: 'prova-alvo-excluido', alterado: 'prova-alterado', testemunha: 'prova-testemunha', marcador: 'prova-marcador-pos-backup' } as const;
type Name = keyof typeof titles;

interface State {
  ids: Partial<Record<Name, string>>;
  rows: Record<string, string[]>;
  files: Record<string, string[]>;
  cursor: string | null;
  firstPageIds: string[];
  backupLedgerCheckpoint: number;
  afterBackupCheckpoint: number;
}

const load = (): State => JSON.parse(readFileSync(stateFile, 'utf8')) as State;
const save = (state: State): void => {
  mkdirSync(stateFile.replace(/[\\/][^\\/]*$/, ''), { recursive: true });
  writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
};

const key = (id: string) => ({ tenantId: A, workspaceId: WS, id });
const ref = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'r1' });

async function filesOf(w: ProofWorld, id: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const object of w.s3.listObjects(`${expectedTableKey(key(id))}/`)) keys.push(object.key);
  return keys;
}

/** Creates the dataset, prepares the snapshot (Python adapter), confirms the catalog (public in Polaris) and checks the reading. */
async function publish(w: ProofWorld, id: string, snapshot: string, expected: string | null, ids: number[]): Promise<void> {
  const staged = await stage(id, { runId: `run-${snapshot}-${id.slice(0, 8)}`, snapshotId: snapshot, expected, rows: ids.map(value => row(value)) });
  await w.commit(id, { expected, next: snapshot, metadataDigest: staged.metadataDigest, runId: `run-${snapshot}-${id.slice(0, 8)}` });
}

async function logicalSnapshot(w: ProofWorld, id: string): Promise<string | null> {
  const { rows } = await w.root.query<{ snapshot_id: string }>('SELECT snapshot_id FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1', [A, WS, id]);
  return rows[0]?.snapshot_id ?? null;
}

async function ledgerCheckpoint(w: ProofWorld, id: string): Promise<number | null> {
  const { rows } = await w.root.query<{ checkpoint: string }>("SELECT checkpoint FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind = 'dataset' AND resource_id = $3", [A, WS, id]);
  return rows[0] ? Number(rows[0].checkpoint) : null;
}

const maxCheckpoint = async (w: ProofWorld): Promise<number> => Number((await w.root.query<{ n: string }>('SELECT coalesce(max(checkpoint), 0) AS n FROM fundacao.deletion_ledger')).rows[0]!.n);

async function semear(w: ProofWorld): Promise<void> {
  await w.rules();
  const state: State = { ids: {}, rows: {}, files: {}, cursor: null, firstPageIds: [], backupLedgerCheckpoint: 0, afterBackupCheckpoint: 0 };
  const plan: Array<[Name, number[]]> = [['antes', [1]], ['alvo', [10, 11]], ['alterado', [20, 21, 22]], ['testemunha', [30]]];
  for (const [name, values] of plan) {
    const id = await w.dataset(titles[name]);
    await publish(w, id, 's1', null, values);
    state.ids[name] = id;
    state.rows[name] = values.map(String);
    state.files[name] = await filesOf(w, id);
    assert.ok(state.files[name]!.length > 0, `${name}: SeaweedFS has table files`);
    assert.deepEqual(await scanIds(id), values.map(String), `${name}: Polaris returns what was posted`);
  }
  // A delete before backup: the backup ledger is already born with a line (the prefix that the restorate gives).
  await w.run(async session => { unwrap(await w.catalog.tombstoneAsset(session, admin, state.ids.antes!, 'user_request', ctx)); });
  // Event pending in the outbox about the item that will be deleted after backup (replay cannot re-deliver it).
  await w.root.query("INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload) VALUES ($1, $2, $3, 1, 'dataset.created', 'prova', 'prova', $4::jsonb)", [A, WS, state.ids.alvo, JSON.stringify({ resource: ref(state.ids.alvo!) })]);
  // Search cursor signed with the real key (cursor_key): after the rest it only goes if the key has returned.
  const page = await w.find(undefined, undefined, 1);
  assert.ok(page.next, 'there\'s more than one page');
  state.cursor = page.next;
  state.firstPageIds = page.ids;
  state.backupLedgerCheckpoint = await maxCheckpoint(w);
  assert.equal(state.backupLedgerCheckpoint, 1, 'the backup ledger has exactly the deletion done before');
  save(state);
  console.log(`seeded: ${Object.entries(state.ids).map(([name, id]) => `${name}=${id}`).join(' ')}; ledger=${state.backupLedgerCheckpoint}`);
}

async function depoisDoBackup(w: ProofWorld): Promise<void> {
  const state = load();
  // Bookmark: a new dataset, published after backup. The restore returns to the state of before: it needs to disappear.
  const marcador = await w.dataset(titles.marcador);
  await publish(w, marcador, 's1', null, [99]);
  state.ids.marcador = marcador;
  state.files.marcador = await filesOf(w, marcador);
  // Deletion after backup: only exported ledger knows.
  await w.run(async session => { unwrap(await w.catalog.tombstoneAsset(session, admin, state.ids.alvo!, 'user_request', ctx)); });
  // Change after backup: the checkpoint from before is what comes back.
  await publish(w, state.ids.alterado!, 's2', 's1', [23]);
  assert.deepEqual(await scanIds(state.ids.alterado!), ['20', '21', '22', '23']);
  assert.equal(await logicalSnapshot(w, state.ids.alterado!), 's2');
  state.afterBackupCheckpoint = await maxCheckpoint(w);
  assert.equal(state.afterBackupCheckpoint, 2);
  save(state);
  console.log(`after backup: marker=${marcador}, deleted target (ledger=${state.afterBackupCheckpoint}), changed in s2`);
}

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

async function verificar(w: ProofWorld): Promise<void> {
  const state = load();
  const checks: Check[] = [];
  const check = async (name: string, body: () => Promise<void>): Promise<void> => {
    try {
      await body();
      checks.push({ name, ok: true });
    } catch (error) {
      checks.push({ name, ok: false, detail: error instanceof Error ? error.message.split('\n')[0]! : String(error) });
    }
  };
  const ids = state.ids as Record<Name, string>;
  const gone = async (name: 'alvo' | 'antes') => {
    const id = ids[name];
    assert.ok((await ledgerCheckpoint(w, id)) !== null, 'ledger entry is in restored database');
    assert.equal((await w.root.query('SELECT 1 FROM fundacao.assets WHERE tenant_id = $1 AND asset_id = $2 AND deleted_at IS NOT NULL', [A, id])).rowCount, 1, 'The asset is with tombstone');
    assert.equal((await w.root.query('SELECT 1 FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2', [A, id])).rowCount, 0, 'out of search index');
    assert.ok((await w.run(async session => w.catalog.getAsset(session, admin, id, ctx))) instanceof Denied, 'The catalog replies "does not exist"');
    assert.equal(await w.polaris.loadTable(tableIdentifier(key(id))), null, 'table exited Polaris');
    assert.deepEqual(await filesOf(w, id), [], 'no table file in SeaweedFS');
    for (const file of state.files[name]!) assert.equal(await w.s3.headObject(file), null, `HEAD 404 em ${file}`);
  };

  await check('checkpoint: restore the modified item to its logical and physical backup snapshot', async () => {
    assert.equal(await logicalSnapshot(w, ids.alterado), 's1');
    assert.deepEqual(await scanIds(ids.alterado), state.rows.alterado);
    assert.deepEqual(await scanIds(ids.alterado, 's1'), state.rows.alterado);
  });
  await check('checkpoint: preserve the unchanged item', async () => {
    assert.equal(await logicalSnapshot(w, ids.testemunha), 's1');
    assert.deepEqual(await scanIds(ids.testemunha), state.rows.testemunha);
  });
  await check('remove the post-backup marker from the catalog, search, Polaris and SeaweedFS', async () => {
    assert.equal((await w.root.query('SELECT 1 FROM fundacao.assets WHERE tenant_id = $1 AND asset_id = $2', [A, ids.marcador])).rowCount, 0, 'no active');
    assert.equal((await w.root.query('SELECT 1 FROM dados.datasets WHERE tenant_id = $1 AND dataset_id = $2', [A, ids.marcador])).rowCount, 0, 'no logical snapshot');
    assert.ok(!(await w.find(titles.marcador)).ids.includes(ids.marcador), 'out of search');
    assert.equal(await w.polaris.loadTable(tableIdentifier(key(ids.marcador))), null, 'no table in Polaris');
    assert.deepEqual(await filesOf(w, ids.marcador), [], 'no files in SeaweedFS');
  });
  await check('reapply the ledger for the post-backup deletion, remove search and catalog entries and verify physical deletion (HEAD 404)', async () => {
    assert.equal(await ledgerCheckpoint(w, ids.alvo), state.afterBackupCheckpoint, 'ledger exported after backup was reapplied');
    await gone('alvo');
  });
  await check('keep the pre-backup deletion and remove its physical data', async () => {
    assert.equal(await ledgerCheckpoint(w, ids.antes), state.backupLedgerCheckpoint);
    await gone('antes');
  });
  await check('search: exclude deleted items by title, list and pre-restore cursor', async () => {
    assert.deepEqual((await w.find(titles.alvo)).ids, []);
    const all = (await w.find()).ids;
    assert.ok(!all.includes(ids.alvo) && !all.includes(ids.antes), 'off the list');
    assert.ok(all.includes(ids.alterado) && all.includes(ids.testemunha), 'the living continue to search');
    assert.ok(state.cursor, 'there is seeding cursor');
    // The cursor was signed before the restore, with the cursor_key of the installation in use: if the key had not returned, the query would be refused.
    const continued = await w.find(undefined, state.cursor!, 100);
    assert.ok(!continued.ids.includes(ids.alvo) && !continued.ids.includes(ids.antes), 'cursor does not bring deleted');
    assert.ok(continued.ids.length > 0, 'the cursor still holds (keys returned)');
  });
  await check('replay: suppress pending events and prevent old events or reindexing from restoring deleted items', async () => {
    await w.run(session => indexUpsert(session, { workspaceId: WS, kind: 'dataset', id: ids.alvo, version: 'v1', title: titles.alvo, snippet: 'evento antigo reentregue', sourceRevision: 9999 }));
    assert.equal((await w.root.query('SELECT 1 FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2', [A, ids.alvo])).rowCount, 1, 'replay re-located the line in the derivative index');
    assert.deepEqual((await w.find(titles.alvo)).ids, [], 'still the query (which checks the ledger) does not return the item');
    assert.ok(!(await w.find()).ids.includes(ids.alvo));
    assert.equal((await w.root.query('SELECT 1 FROM fundacao.outbox WHERE tenant_id = $1 AND aggregate_id = $2 AND delivered_at IS NULL', [A, ids.alvo])).rowCount, 0, 'no pending event from the deleted');
  });
  await check('verify the restore plan, ledger replay, reconciliation report and traffic authorization', async () => {
    const { rows } = await w.root.query<{ state: string; reapplied: boolean; traffic: boolean; pending: unknown[]; report: { blocking: number } }>(
      'SELECT state, reapplied_deletion_ledger AS reapplied, traffic_allowed AS traffic, pending, reconciliation_report AS report FROM operacao.restore_plans WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1', [A]);
    assert.deepEqual([rows[0]?.state, rows[0]?.reapplied, rows[0]?.traffic, rows[0]?.pending], ['verified', true, true, []]);
    assert.equal(rows[0]?.report.blocking, 0);
    assert.equal((await w.root.query('SELECT 1 FROM operacao.backups WHERE tenant_id = $1', [A])).rowCount, 1, 'source backup is registered in restored installation');
  });

  const failed = checks.filter(item => !item.ok);
  const lines = [
    '## Backup and restore verification on the restored installation',
    '',
    '| Check | Result |',
    '|---|---|',
    ...checks.map(item => `| ${item.name} | ${item.ok ? 'ok' : `**FAILED**: ${item.detail}`} |`),
    '',
  ];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  assert.equal(failed.length, 0, `${failed.length} check(s) failed: ${failed.map(item => item.name).join('; ')}`);
}

const phase = process.argv[2];
const w = await openWorld();
try {
  if (phase === 'semear') await semear(w);
  else if (phase === 'depois-do-backup') await depoisDoBackup(w);
  else if (phase === 'verificar') await verificar(w);
  else throw new Error('Usage: node prova.ts semear | depois-do-backup | verificar');
} catch (error) {
  console.error(`proof (${phase}) failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await w.close();
}
