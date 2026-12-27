// The final step of the restore against a real PostgreSQL: the restored database is checked against the manifest, the exported ledger is checked and
// reapplied (tombstone, search, results, outbox), the physical store is reconciled, and the traffic only opens at the end. It requires DATACUBE_TEST_PG_ADMIN_URL.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LedgerError, accessSections, finishRestore, parseAccess, readAccess, reapplyAccess, ledgerFile, ledgerMetaFile, liveDatasets, readGate, reapplyLedger, snapshotSummary } from '../../src/index.ts';
import type { AccessState, BackupManifest, DatasetKey, FinishOptions, FinishResult, LedgerEntry, PhysicalStore, PhysicalTable, RevertedSnapshot } from '../../src/index.ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS, buildBackupWorld, human, indexUpsert } from '../support/world.ts';
import type { BackupWorld } from '../support/world.ts';
import { ledgerEntry, ledgerText, sampleManifest } from '../support/sample.ts';

class MemoryStore implements PhysicalStore {
  tables = new Map<string, PhysicalTable>();
  files = new Map<string, number>();
  folderOf = (dataset: DatasetKey) => `warehouse/${dataset.tenantId}/${dataset.id}`;
  add(dataset: DatasetKey, snapshot: string, files = 2): void {
    this.tables.set(this.folderOf(dataset), { mainLogicalId: snapshot, snapshotLogicalIds: [snapshot] });
    this.files.set(this.folderOf(dataset), files);
  }
  async table(dataset: DatasetKey) { return this.tables.get(this.folderOf(dataset)) ?? null; }
  async dropTable(dataset: DatasetKey) { this.tables.delete(this.folderOf(dataset)); }
  async purgeFiles(dataset: DatasetKey) { const count = this.files.get(this.folderOf(dataset)) ?? 0; this.files.delete(this.folderOf(dataset)); return count; }
  async tableFolders() { return [...this.files.keys()]; }
  /** The physical store a snapshot ahead of logic (the orphan commit of an attempt, or without identification when `who` is null). */
  addAhead(dataset: DatasetKey, logical: string, orphan: string, who: [string, string] | null): void {
    this.tables.set(this.folderOf(dataset), {
      mainLogicalId: orphan,
      snapshotLogicalIds: [orphan, logical],
      snapshots: [{ logicalId: logical, parentLogicalId: null, runId: null, attemptId: null }, { logicalId: orphan, parentLogicalId: logical, runId: who?.[0] ?? null, attemptId: who?.[1] ?? null }],
    });
    this.files.set(this.folderOf(dataset), 2);
  }
  reverts: string[] = [];
  async revertAhead(dataset: DatasetKey, runId: string, attemptId: string): Promise<RevertedSnapshot | null> {
    this.reverts.push(`${dataset.id} ${runId}/${attemptId}`);
    const current = this.tables.get(this.folderOf(dataset))!;
    const orphan = current.snapshots!.find(snapshot => snapshot.logicalId === current.mainLogicalId)!;
    this.tables.set(this.folderOf(dataset), { mainLogicalId: orphan.parentLogicalId, snapshotLogicalIds: [orphan.parentLogicalId!], snapshots: current.snapshots!.filter(snapshot => snapshot.logicalId !== orphan.logicalId) });
    return { snapshotId: orphan.logicalId, parentSnapshotId: orphan.parentLogicalId };
  }
}

let w: BackupWorld;
let dir: string;
before(async () => { w = await buildBackupWorld(); });
after(async () => { await w.close(); });

interface Scenario {
  live: string;
  gone: string;
  other: string;
  store: MemoryStore;
  manifest: BackupManifest;
  /** Ledger as backup saw it (the lines that were already in the database) and the checkpoint of the next deletion. */
  backupLedger: LedgerEntry[];
  next: number;
  paths: { manifest: string; ledgerDir: string; targetLedgerDir: string; gate: string; reports: string };
}

const key = (tenant: string, id: string): DatasetKey => ({ tenantId: tenant, workspaceId: WS, id });

/** The database ledger as the exporter writes it (one line by deletion, in checkpoint order). */
async function ledgerFromDb(): Promise<LedgerEntry[]> {
  const { rows } = await w.testDb.admin.query(
    `SELECT checkpoint::int AS checkpoint, ledger_id AS "ledgerId", tenant_id AS "tenantId", workspace_id AS "workspaceId", resource_kind AS "resourceKind", resource_id AS "resourceId", reason,
            deletion_request_id AS "deletionRequestId", to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt"
       FROM fundacao.deletion_ledger ORDER BY checkpoint`,
  );
  return rows as LedgerEntry[];
}

/** "Restored" state: the database as it was in the backup (two datasets of Tenant A and one of B), the coherent physical store and the manifest that describes it. */
async function scenario(options: { ledger?: LedgerEntry[] } = {}): Promise<Scenario> {
  dir = mkdtempSync(join(tmpdir(), 'dc-restore-'));
  const live = await w.dataset(A, `vivo-${Math.random().toString(16).slice(2, 8)}`);
  const gone = await w.dataset(A, `excluido-${Math.random().toString(16).slice(2, 8)}`);
  const other = await w.dataset(B, `outro-tenant-${Math.random().toString(16).slice(2, 8)}`);
  // The physical store has a table for each live logical dataset (including those from previous scenarios, which are in the same database).
  const store = new MemoryStore();
  for (const dataset of await liveDatasets(w.admin)) store.add(key(dataset.tenantId, dataset.id), dataset.snapshotId);
  const backupLedger = options.ledger ?? await ledgerFromDb();
  const manifest = sampleManifest({ ledgerEntries: backupLedger, snapshots: await snapshotSummary(w.admin) });
  const paths = { manifest: join(dir, 'manifest.json'), ledgerDir: join(dir, 'ledger-origem'), targetLedgerDir: join(dir, 'ledger-novo'), gate: join(dir, 'gate', 'gate.json'), reports: join(dir, 'relatorio') };
  writeFileSync(paths.manifest, JSON.stringify(manifest));
  mkdirSync(paths.ledgerDir, { recursive: true });
  const next = Math.max(0, ...(await ledgerFromDb()).map(entry => entry.checkpoint), ...backupLedger.map(entry => entry.checkpoint)) + 1;
  return { live, gone, other, store, manifest, backupLedger, next, paths };
}

// By default, the ledger counts as exported AGORA from the original installation (CLI testifies to this); the old ledger tests pass ledgerMode: 'stale'.
// Like the exporter, the date comes with the status of the source access; by default it is the database itself (nothing has changed after backup). `access: null` leaves it out.
const run = async (s: Scenario, planId = 'rp-teste', extra: Partial<FinishOptions> = {}, access?: AccessState | null): Promise<FinishResult> => {
  const ledgerPath = join(s.paths.ledgerDir, ledgerFile), metaPath = join(s.paths.ledgerDir, ledgerMetaFile);
  if ((extra.ledgerMode ?? 'fresh') === 'fresh' && access !== null && existsSync(ledgerPath)) {
    const lines = readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean);
    const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : { exportedAt: '2026-10-22T12:59:00Z', entries: lines.length, checkpoint: lines.length === 0 ? 0 : JSON.parse(lines.at(-1)!).checkpoint };
    writeFileSync(metaPath, JSON.stringify({ ...meta, access: access ?? await readAccess(w.admin) }));
  }
  return finish(s, planId, extra);
};
const finish = (s: Scenario, planId: string, extra: Partial<FinishOptions>): Promise<FinishResult> => finishRestore({
  db: w.admin, manifestPath: s.paths.manifest, ledgerSourceDir: s.paths.ledgerDir, ledgerTargetDir: s.paths.targetLedgerDir, gatePath: s.paths.gate, reportDir: s.paths.reports,
  physical: s.store, ledgerMode: 'fresh', planId, targetInstallationId: 'inst-destino', now: () => new Date('2026-10-22T13:00:00Z'), ...extra,
});
const writeMeta = (s: Scenario, exportedAt: string | null): void => {
  if (exportedAt !== null) writeFileSync(join(s.paths.ledgerDir, ledgerMetaFile), JSON.stringify({ exportedAt, entries: s.backupLedger.length + 1, checkpoint: s.next }));
};
const gone = (s: Scenario, id = s.gone, number = s.next): LedgerEntry => ledgerEntry(number, id, { tenantId: A });
const exported = (s: Scenario, extra: LedgerEntry[] = []): string => ledgerText([...s.backupLedger, ...extra]);
const plan = async (planId = 'rp-teste') => (await w.testDb.admin.query('SELECT state, reapplied_deletion_ledger AS reapplied, traffic_allowed AS traffic, pending, reconciliation_report AS report FROM operacao.restore_plans WHERE tenant_id = $1 AND plan_id = $2', [A, planId])).rows[0];
const counts = async (s: Scenario) => ({
  ledger: (await w.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE resource_id = $1', [s.gone])).rows[0].n as number,
  deleted: (await w.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.assets WHERE asset_id = $1 AND deleted_at IS NOT NULL', [s.gone])).rows[0].n as number,
});
beforeEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

test('restore complete: the exported ledger (with the deletion after backup) is reapplied, the physical store of the excluded exits and only then does the traffic open', async () => {
  const s = await scenario();
  // The item was deleted after backup: the restored database still has it; the exported ledger already knows.
  await w.run(A, session => indexUpsert(session, { workspaceId: WS, kind: 'dataset', id: s.gone, version: 'v1', title: 'Excluido pelo ledger', snippet: 'aparece na busca restaurada', sourceRevision: 1 }));
  await w.testDb.admin.query("INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload) VALUES ($1, $2, $3, 1, 'dataset.created', 'c', 'c', '{}')", [A, WS, s.gone]);
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));

  const result = await run(s);
  assert.equal(result.open, true, JSON.stringify(result.pending));
  assert.deepEqual(readGate(s.paths.gate).open, true);
  assert.equal(readGate(s.paths.gate).planId, 'rp-teste');
  assert.deepEqual(result.reapply, { inserted: 1, tombstoned: 1, searchRemoved: 1, resultsRemoved: 0, eventsSuppressed: 1, objectsTombstoned: 0 });
  assert.deepEqual(await counts(s), { ledger: 1, deleted: 1 });
  // The physical store of the excluded came out (table and files); the living and the other tenant continue.
  assert.equal(await s.store.table(key(A, s.gone)), null);
  assert.notEqual(await s.store.table(key(A, s.live)), null);
  assert.notEqual(await s.store.table(key(B, s.other)), null);
  assert.deepEqual(result.report?.purged.map(item => item.datasetId), [s.gone]);
  assert.equal(result.report?.blocking, 0);
  // The plan closed checked, with the traffic allowed and the report referenced; the backup of origin was also registered.
  const stored = await plan();
  assert.deepEqual([stored.state, stored.reapplied, stored.traffic, stored.pending], ['verified', true, true, []]);
  assert.match(stored.report.digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM operacao.backups WHERE backup_id = $1', [s.manifest.backupId])).rows[0].n, 2, 'a record by tenant');
  assert.ok(existsSync(join(s.paths.reports, 'reconciliation-report.json')));
  assert.equal(readFileSync(join(s.paths.targetLedgerDir, ledgerFile), 'utf8'), exported(s, [gone(s)]), 'the ledger also comes to live in new installation');
  // Search and catalog do not return the deleted one; tenant B and live dataset stay.
  assert.ok(!(await w.find(A)).ids.includes(s.gone));
  assert.ok((await w.find(A)).ids.includes(s.live));
  assert.ok((await w.find(B)).ids.includes(s.other));
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'operacao.restore.verify' AND resource_id = 'rp-teste'")).rows[0].n > 0, true, 'The restoration is on the trail');
});

test('replay does not resuscitate: reindexing the deleted after restore does not bring it back, either by search or by cursor issued before', async () => {
  const s = await scenario();
  const before = await w.find(A, undefined, undefined, 1);
  assert.ok(before.next, 'there\'s more than one page before the restor');
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  assert.equal((await run(s)).open, true);
  // A late consumer redelivers the old event and the item returns to the derivative index...
  await w.run(A, session => indexUpsert(session, { workspaceId: WS, kind: 'dataset', id: s.gone, version: 'v1', title: 'Ressuscitado por replay', snippet: 'evento antigo reentregue', sourceRevision: 99 }));
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.search_index WHERE resource_id = $1', [s.gone])).rows[0].n, 1);
  // ...but the query checks the ledger: the item does not appear, either on the first page or following the cursor.
  const all = await w.find(A);
  assert.ok(!all.ids.includes(s.gone));
  assert.ok(!(await w.find(A, undefined, before.next!, 100)).ids.includes(s.gone));
  assert.ok(!(await w.find(A, 'Ressuscitado')).ids.includes(s.gone));
});

test('without ledger traffic is closed and says why: nothing is reapplied, the physical store stays as it is and the plan fails', async () => {
  const s = await scenario();
  const result = await run(s);
  assert.equal(result.open, false);
  assert.deepEqual(result.pending.map(item => [item.field, item.reason]), [['deletionLedger', 'required']]);
  assert.match(result.pending[0]!.message, /missing deletion ledger/);
  const gate = readGate(s.paths.gate);
  assert.deepEqual([gate.open, gate.pending.map(item => item.field)], [false, ['deletionLedger']]);
  assert.deepEqual(await counts(s), { ledger: 0, deleted: 0 });
  assert.notEqual(await s.store.table(key(A, s.gone)), null);
  const stored = await plan();
  assert.deepEqual([stored.state, stored.reapplied, stored.traffic], ['failed', false, false]);
});

test('late ledger (less lines that backup saw) or divergent (other story) also keeps traffic closed', async () => {
  const atBackup = [ledgerEntry(1, 'ds-antigo-1'), ledgerEntry(2, 'ds-antigo-2')];
  const behind = await scenario({ ledger: atBackup });
  writeFileSync(join(behind.paths.ledgerDir, ledgerFile), ledgerText(atBackup.slice(0, 1)));
  const late = await run(behind, 'rp-atrasado');
  assert.deepEqual(late.pending.map(item => [item.field, item.reason]), [['deletionLedger', 'invalid']]);
  assert.match(late.pending[0]!.message, /ledger is behind/);

  const forked = await scenario({ ledger: atBackup });
  writeFileSync(join(forked.paths.ledgerDir, ledgerFile), ledgerText([ledgerEntry(1, 'ds-antigo-1'), ledgerEntry(2, 'ds-OUTRO')]));
  const other = await run(forked, 'rp-divergente');
  assert.deepEqual(other.pending.map(item => [item.field, item.reason]), [['deletionLedger', 'conflict']]);
  assert.equal(readGate(forked.paths.gate).open, false);
});

test('database that does not match the manifest (dump that did not return whole) for before reapplying anything', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  writeFileSync(s.paths.manifest, JSON.stringify({ ...s.manifest, snapshots: { count: s.manifest.snapshots.count + 1, digest: s.manifest.snapshots.digest } }));
  const result = await run(s);
  assert.deepEqual(result.pending.map(item => [item.field, item.reason]), [['database', 'invalid']]);
  assert.deepEqual(await counts(s), { ledger: 0, deleted: 0 });
  assert.notEqual(await s.store.table(key(A, s.gone)), null, 'Nothing was erased from the physical');
});

test('blocking divergence in reconciliation leaves traffic closed with the ledger already reapplied; corrected the physical, rotate again opens', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  const missing = s.store.tables.get(s.store.folderOf(key(A, s.live)))!;
  s.store.tables.delete(s.store.folderOf(key(A, s.live)));
  const closed = await run(s);
  assert.equal(closed.open, false);
  assert.deepEqual(closed.pending.map(item => [item.field, item.reason]), [['reconciliation', 'conflict']]);
  assert.match(closed.pending[0]!.message, /1 divergência/);
  const stored = await plan();
  assert.deepEqual([stored.state, stored.reapplied, stored.traffic, stored.report.blocking], ['failed', true, false, 1]);
  assert.equal(readGate(s.paths.gate).open, false);
  assert.ok(!existsSync(join(s.paths.targetLedgerDir, ledgerFile)), 'the ledger only goes to the new installation when the traffic opens');
  // Once the physical is repaired, the same step rotates again (dempotent) and opens.
  s.store.tables.set(s.store.folderOf(key(A, s.live)), missing);
  const again = await run(s);
  assert.equal(again.open, true, JSON.stringify(again.pending));
  assert.equal(again.reapply?.inserted, 0, 'the ledger was already reapplied');
  assert.deepEqual((await plan()).traffic, true);
});

test('reapplyLedger: idempotent effects, only in what the ledger names; divergent input undoes everything; the sequence continues from the largest checkpoint', async () => {
  const keep = await w.dataset(A, `fica-${Math.random().toString(16).slice(2, 8)}`);
  const drop = await w.dataset(A, `cai-${Math.random().toString(16).slice(2, 8)}`);
  const entry = ledgerEntry(40, drop, { ledgerId: '00000000-0000-4000-8000-0000000000aa' });
  const first = await reapplyLedger(w.admin, [entry]);
  assert.deepEqual([first.inserted, first.tombstoned, first.searchRemoved], [1, 1, 1]);
  const second = await reapplyLedger(w.admin, [entry]);
  assert.deepEqual(second, { inserted: 0, tombstoned: 0, searchRemoved: 0, resultsRemoved: 0, eventsSuppressed: 0, objectsTombstoned: 0 });
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.assets WHERE asset_id = $1 AND deleted_at IS NULL', [keep])).rows[0].n, 1, 'the other dataset was not touched');
  // Same deletion with another checkpoint = different story: the entire transaction is undone (not even the other batch entry stays).
  const nova = ledgerEntry(41, `novo-${Math.random().toString(16).slice(2, 8)}`);
  await assert.rejects(reapplyLedger(w.admin, [nova, { ...entry, checkpoint: 42, ledgerId: '00000000-0000-4000-8000-0000000000bb' }]), (error: unknown) => error instanceof LedgerError && error.fault === 'diverged');
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE resource_id = $1', [nova.resourceId])).rows[0].n, 0);
  // The next real deletion continues from the largest reapplied checkpoint.
  await w.tombstone(A, keep);
  const next = (await w.testDb.admin.query('SELECT checkpoint FROM fundacao.deletion_ledger WHERE resource_id = $1', [keep])).rows[0].checkpoint;
  assert.ok(Number(next) > 40, `checkpoint ${next} should be over 40`);
});

test('non-responsive storage (Polaris or SeaweedFS out) leaves traffic closed with the ledger already reapplied and the reason; after returning, run again opens', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  const original = s.store.table.bind(s.store);
  let down = true;
  s.store.table = async dataset => {
    if (down) throw new Error('Polaris Token: Network');
    return original(dataset);
  };
  const result = await run(s);
  assert.equal(result.open, false);
  assert.deepEqual(result.pending.map(item => [item.field, item.reason]), [['reconciliation', 'invalid']]);
  assert.match(result.pending[0]!.message, /falha ao consultar o armazenamento: Error: Polaris Token: Network/);
  const stored = await plan();
  assert.deepEqual([stored.state, stored.reapplied, stored.traffic], ['failed', true, false]);
  assert.equal(readGate(s.paths.gate).open, false);
  down = false;
  assert.equal((await run(s)).open, true);
});

test('ledger VELHO (the original installation could not export again): the restore is closed with the date of last export until the operator accepts it in writing', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  writeMeta(s, '2026-10-20T08:00:00Z');
  // Without acceptance: closed, the message shows the exact date and flag; nothing was reapplied and the physical store stayed as it was.
  const closed = await run(s, 'rp-velho', { ledgerMode: 'stale' });
  assert.equal(closed.open, false);
  assert.deepEqual(closed.pending.map(item => [item.field, item.reason]), [['deletionLedger', 'expired']]);
  assert.match(closed.pending[0]!.message, /exportação de 2026-10-20T08:00:00Z.*VOLTARIA.*--accept-ledger-from 2026-10-20T08:00:00Z/);
  assert.deepEqual(await counts(s), { ledger: 0, deleted: 0 });
  assert.notEqual(await s.store.table(key(A, s.gone)), null);
  assert.deepEqual(readGate(s.paths.gate).pending.map(item => [item.field, item.reason]), [['deletionLedger', 'expired']]);
  // Acceptance must be of the right date: another date (ledger exchanged since the operator looked) is not valid.
  const wrong = await run(s, 'rp-velho', { ledgerMode: 'stale', acceptLedgerFrom: '2026-10-19T08:00:00Z' });
  assert.deepEqual(wrong.pending.map(item => [item.field, item.reason]), [['deletionLedger', 'conflict']]);
  assert.equal((await counts(s)).ledger, 0);
  // With the right date, open and reapply.
  const lines: string[] = [];
  const accepted = await run(s, 'rp-velho', { ledgerMode: 'stale', acceptLedgerFrom: '2026-10-20T08:00:00Z', log: line => lines.push(line) });
  assert.equal(accepted.open, true, JSON.stringify(accepted.pending));
  assert.ok(lines.some(line => /ATENÇÃO: ledger de exclusão aceito pelo operador, exportado em 2026-10-20T08:00:00Z/.test(line)));
  assert.deepEqual(await counts(s), { ledger: 1, deleted: 1 });
});

test('undated ledger (exported by old version or without .meta.json): accepted is "unknown"; exported ledger now waives acceptance, even with the old date', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  const closed = await run(s, 'rp-sem-data', { ledgerMode: 'stale' });
  assert.match(closed.pending[0]!.message, /exportação de desconhecida.*--accept-ledger-from desconhecida/);
  assert.equal((await run(s, 'rp-sem-data', { ledgerMode: 'stale', acceptLedgerFrom: 'desconhecida' })).open, true);
  const fresh = await scenario();
  writeFileSync(join(fresh.paths.ledgerDir, ledgerFile), exported(fresh, [gone(fresh)]));
  writeMeta(fresh, '2020-01-01T00:00:00Z');
  assert.equal((await run(fresh, 'rp-agora')).open, true, 'exported now by CLI: the date of file does not matter');
});

test('the missing or missing ledger story continues to close before any question about the date, even with accepted', async () => {
  const s = await scenario();
  const missing = await run(s, 'rp-nada', { ledgerMode: 'stale', acceptLedgerFrom: 'desconhecida' });
  assert.deepEqual(missing.pending.map(item => [item.field, item.reason]), [['deletionLedger', 'required']]);
});

test('physical a snapshot ahead with run and attempt: the reverse returns the main to logic, report and audit record, and the traffic opens; without identification in the summary, closes by saying which', async () => {
  const s = await scenario();
  const liveRow = (await liveDatasets(w.admin)).find(dataset => dataset.id === s.live)!;
  s.store.addAhead(key(A, s.live), liveRow.snapshotId, 'orfao-1', ['run-7', 'att-1']);
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s));
  const lines: string[] = [];
  const healed = await run(s, 'rp-cura', { log: line => lines.push(line) });
  assert.equal(healed.open, true, JSON.stringify(healed.pending));
  assert.deepEqual(s.store.reverts, [`${s.live} run-7/att-1`]);
  assert.equal((await s.store.table(key(A, s.live)))!.mainLogicalId, liveRow.snapshotId);
  assert.deepEqual(healed.report!.reverted, [{ tenantId: A, workspaceId: WS, datasetId: s.live, snapshotId: 'orfao-1', runId: 'run-7', attemptId: 'att-1', restoredSnapshotId: liveRow.snapshotId }]);
  assert.ok(lines.some(line => /1 commit\(s\) órfão\(s\) desfeito\(s\)/.test(line)));
  const onDisk = JSON.parse(readFileSync(join(s.paths.reports, 'reconciliation-report.json'), 'utf8')) as { reverted: unknown[]; findings: Array<{ kind: string }> };
  assert.equal(onDisk.reverted.length, 1);
  assert.ok(onDisk.findings.some(finding => finding.kind === 'physical_reverted'));
  const audit = await w.testDb.admin.query("SELECT tenant_id, workspace_id, resource_kind, resource_id, request_id FROM fundacao.audit WHERE operation = 'operacao.restore.revert-snapshot' AND request_id = 'rp-cura'");
  assert.deepEqual(audit.rows, [{ tenant_id: A, workspace_id: WS, resource_kind: 'dataset', resource_id: s.live, request_id: 'rp-cura' }]);

  // The same deviation, but without run and attempt in the summary: it does not go blind, the traffic is closed and the report says which dataset and why.
  const anonymous = await scenario();
  const row = (await liveDatasets(w.admin)).find(dataset => dataset.id === anonymous.live)!;
  anonymous.store.addAhead(key(A, anonymous.live), row.snapshotId, 'orfao-2', null);
  writeFileSync(join(anonymous.paths.ledgerDir, ledgerFile), exported(anonymous));
  const closed = await run(anonymous, 'rp-sem-id');
  assert.equal(closed.open, false);
  assert.deepEqual(closed.pending.map(item => [item.field, item.reason]), [['reconciliation', 'conflict']]);
  assert.deepEqual(anonymous.store.reverts, []);
  const finding = closed.report!.findings.find(item => item.kind === 'physical_ahead')!;
  assert.equal(finding.datasetId, anonymous.live);
  assert.match(finding.detail, /não traz run e attempt no resumo/);
});

const savedLedger = async (planId: string) => (await w.testDb.admin.query('SELECT deletion_ledger AS ledger FROM operacao.restore_plans WHERE tenant_id = $1 AND plan_id = $2', [A, planId])).rows[0]?.ledger as Record<string, unknown> | undefined;

test('ledger.meta.json that does not describe the file (entry or checkpoint) does not lend the date: is "unknown"; the plan saves the date and mode', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  // Different entries from those in the file: the target is another ledger.
  writeFileSync(join(s.paths.ledgerDir, ledgerMetaFile), JSON.stringify({ exportedAt: '2026-10-20T08:00:00Z', entries: 99, checkpoint: s.next }));
  const lines: string[] = [];
  const closed = await run(s, 'rp-meta-errado', { ledgerMode: 'stale', log: line => lines.push(line) });
  assert.equal(closed.open, false);
  assert.match(closed.pending[0]!.message, /exportação de desconhecida.*--accept-ledger-from desconhecida/);
  assert.ok(lines.some(line => /ledger\.meta\.json não confere com ledger\.ndjson/.test(line)));
  // Different checkpoint: same.
  writeFileSync(join(s.paths.ledgerDir, ledgerMetaFile), JSON.stringify({ exportedAt: '2026-10-20T08:00:00Z', entries: s.backupLedger.length + 1, checkpoint: s.next + 7 }));
  assert.match((await run(s, 'rp-meta-errado', { ledgerMode: 'stale' })).pending[0]!.message, /exportação de desconhecida/);
  // The closed plan already records what ledger and how it was.
  const row = await savedLedger('rp-meta-errado');
  assert.deepEqual([row?.exportedAt, row?.mode], ['desconhecida', 'stale']);
  assert.match(String(row?.sha256), /^[a-f0-9]{64}$/);

  // A goal that confers: the date is valid, and the open plan keeps the date accepted and the mode.
  writeMeta(s, '2026-10-20T08:00:00Z');
  assert.equal((await run(s, 'rp-meta-certo', { ledgerMode: 'stale', acceptLedgerFrom: '2026-10-20T08:00:00Z' })).open, true);
  const accepted = await savedLedger('rp-meta-certo');
  assert.deepEqual([accepted?.exportedAt, accepted?.mode], ['2026-10-20T08:00:00Z', 'stale']);

  const fresh = await scenario();
  writeFileSync(join(fresh.paths.ledgerDir, ledgerFile), exported(fresh, [gone(fresh)]));
  writeMeta(fresh, '2026-10-22T12:59:00Z');
  assert.equal((await run(fresh, 'rp-agora-modo')).open, true);
  const now = await savedLedger('rp-agora-modo');
  assert.deepEqual([now?.exportedAt, now?.mode], ['2026-10-22T12:59:00Z', 'fresh']);
});

test('reapplyLedger and ontology: dataset of origin, type or object in the ledger take objects to tombstone, outside the search index, and relations have become historical (dempotent)', async () => {
  const tag = Math.random().toString(16).slice(2, 8);
  const source = await w.dataset(A, `fonte-${tag}`);
  const other = await w.dataset(A, `outra-${tag}`);
  const sha = `sha256:${'a'.repeat(64)}`;
  const run = '00000000-0000-4000-8000-0000000000f1';
  const sql = (text: string, values: unknown[] = []) => w.testDb.admin.query(text, values);
  const type = async (typeId: string, dataset: string) => sql(
    `INSERT INTO ontologia.object_type_versions (tenant_id, workspace_id, type_id, version_no, definition, definition_digest, source_dataset_id, source_snapshot, strategy, policy_version, created_by)
     VALUES ($1, $2, $3, 1, jsonb_build_object('identifierProperty', 'id'), $4, $5, '{}'::jsonb, 'materialized', 'pv1', 'ana')`, [A, WS, typeId, sha, dataset]);
  const object = async (typeId: string, key: string, dataset: string) => {
    await sql(
      `INSERT INTO ontologia.objects (tenant_id, workspace_id, object_id, type_id, type_version_no, key_text, properties, source_digest, source_dataset_id, source_version_no, source_snapshot_id, source_snapshot_digest, last_seen_run)
       VALUES ($1, $2, $3, $4, 1, $5, '{}'::jsonb, $6, $7, 1, 's1', $6, $8)`, [A, WS, `${typeId}:${key}`, typeId, key, sha, dataset, run]);
    await sql("INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision, auth_kind, auth_id, auth_column, auth_unfiltered, live_check) VALUES ($1, $2, 'object', $3, 'r1', $4, 'object', 1, 'object-type', $5, 'id', true, 'object')", [A, WS, `${typeId}:${key}`, `${typeId} ${key}`, typeId]);
  };
  const relate = (id: string, from: string, to: string) => sql(
    `INSERT INTO ontologia.relations (tenant_id, workspace_id, relation_id, relation_type, source_object_id, target_object_id, source_type_id, target_type_id, on_delete, single)
     VALUES ($1, $2, $3, 'link', $4, $5, $6, $7, 'unlink', false)`, [A, WS, id, from, to, from.split(':')[0], to.split(':')[0]]);
  await type(`fonte${tag}`, source);
  await type(`outra${tag}`, other);
  await type(`avulso${tag}`, other);
  for (const key of ['a', 'b']) await object(`fonte${tag}`, key, source);
  for (const key of ['a', 'b']) await object(`outra${tag}`, key, other);
  for (const key of ['a', 'b']) await object(`avulso${tag}`, key, other);
  await relate(`rel-1-${tag}`, `outra${tag}:a`, `fonte${tag}:a`);
  await relate(`rel-2-${tag}`, `outra${tag}:b`, `outra${tag}:a`);
  const live = async (typeId: string) => Number((await sql("SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id = $1 AND type_id = $2 AND lifecycle <> 'tombstone'", [A, typeId])).rows[0].n);
  const indexed = async () => Number((await sql("SELECT count(*)::int AS n FROM fundacao.search_index WHERE tenant_id = $1 AND resource_kind = 'object' AND resource_id LIKE $2", [A, `%${tag}%`])).rows[0].n);
  assert.equal(await indexed(), 6);

  // 1. The source dataset was deleted after backup: its objects leave; the relationship that points to them becomes historical; the rest stays.
  const first = await reapplyLedger(w.admin, [ledgerEntry(60, source)]);
  assert.equal(first.objectsTombstoned, 2);
  assert.deepEqual([await live(`fonte${tag}`), await live(`outra${tag}`), await indexed()], [0, 2, 4]);
  assert.deepEqual((await sql("SELECT relation_id, tombstone FROM ontologia.relations WHERE relation_id LIKE $1 ORDER BY 1", [`%${tag}`])).rows.map(row => [row.relation_id.slice(0, 5), row.tombstone]), [['rel-1', true], ['rel-2', false]]);
  const second = await reapplyLedger(w.admin, [ledgerEntry(60, source)]);
  assert.deepEqual([second.inserted, second.objectsTombstoned], [0, 0]);

  // 2. One object only, in the ledger as `object`.
  const single = await reapplyLedger(w.admin, [ledgerEntry(61, `outra${tag}:a`, { resourceKind: 'object' })]);
  assert.equal(single.objectsTombstoned, 1);
  assert.deepEqual([await live(`outra${tag}`), await indexed()], [1, 3]);
  assert.equal((await sql("SELECT tombstone FROM ontologia.relations WHERE relation_id = $1", [`rel-2-${tag}`])).rows[0].tombstone, true, 'the relationship with the removed object becomes historical');

  // 3. The whole type (`object-type`).
  const whole = await reapplyLedger(w.admin, [ledgerEntry(62, `avulso${tag}`, { resourceKind: 'object-type' })]);
  assert.equal(whole.objectsTombstoned, 2);
  assert.deepEqual([await live(`avulso${tag}`), await live(`outra${tag}`), await indexed()], [0, 1, 1]);
  // Another tenant is not touched by Tenant A's entry.
  assert.equal(Number((await sql("SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id = 'tenant-b'")).rows[0].n), 0);
});

test('reapplyLedger with a dump from before the schema of ontology usually follows: there is no object to drop and the ledger transaction does not fail', async () => {
  const old = await buildBackupWorld();
  try {
    const dataset = await old.dataset(A, `antigo-${Math.random().toString(16).slice(2, 8)}`);
    await old.testDb.admin.query('DROP SCHEMA ontologia CASCADE');
    const result = await reapplyLedger(old.admin, [ledgerEntry(70, dataset)]);
    assert.deepEqual([result.inserted, result.tombstoned, result.objectsTombstoned], [1, 1, 0]);
    assert.equal((await old.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.assets WHERE asset_id = $1 AND deleted_at IS NULL', [dataset])).rows[0].n, 0);
    // Idempotent too without schema.
    assert.deepEqual((await reapplyLedger(old.admin, [ledgerEntry(70, dataset)])).inserted, 0);
  } finally {
    await old.close();
  }
});

test('DAT-324: Access removed after backup does not return: person, group, policy, token, admin, markup, share, invitation and session', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s));
  const q = (sql: string, values: unknown[] = []) => w.admin.query(sql, values);
  const at = [A, WS];
  // The database as it was in the backup.
  for (const [who, groups] of [['chefe', '{admin,users}'], ['saiu', '{users}'], ['trocou', '{admin,financeiro,users}']]) await q("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind, groups) VALUES ($1, $2, $3, 'human', $4)", [...at, who, groups]);
  await w.run(A, async session => {
    const actor = { actor: human('chefe').principal, requestId: 'dat324' };
    for (const id of ['tirada', 'mantida']) await publishPolicy(session, actor, { policyId: `dat324-${id}`, workspaceId: WS, subject: { kind: 'human', id: 'trocou' }, resource: { kind: 'dataset', id: s.live }, operations: ['read'], allowedColumns: ['id', 'name'] });
  });
  const [kept, dead] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  for (const id of [kept, dead]) await q("INSERT INTO aplicacoes.credentials (tenant_id, workspace_id, credential_id, subject_id, subject_kind, name, verifier, scopes, expires_at) VALUES ($1, $2, $3, 'trocou', 'human', 'token', $4, '[\"tess\"]', now() + interval '1 day')", [...at, id, id.replaceAll('-', '').padEnd(64, '0')]);
  for (const table of ['installation_admins', 'marketplace_admins']) await q(`INSERT INTO fundacao.${table} (tenant_id, subject_id, granted_by${table === 'installation_admins' ? ', origin' : ''}) VALUES ($1, 'saiu', 'chefe'${table === 'installation_admins' ? ", 'grant'" : ''})`, [A]);
  await q("INSERT INTO dados.group_nesting (tenant_id, workspace_id, parent_group, child_group, created_by) VALUES ($1, $2, 'admin', 'financeiro', 'chefe')", at);
  await q("INSERT INTO fundacao.workspace_invitations (tenant_id, workspace_id, invitation_id, email, token_hash, created_by, created_purpose, expires_at) VALUES ($1, $2, 'convite', 'x@example.invalid', $3, 'chefe', 'interactive', now() + interval '1 day')", [...at, 'c'.repeat(64)]);
  await q("INSERT INTO fundacao.browser_sessions (tenant_id, session_hash, csrf, bearer, token, expires_at) VALUES ($1, $2, $3, 'b', '{}', now() + interval '1 day')", [A, 'd'.repeat(64), 'e'.repeat(43)]);

  // What the source did after backup, read by the same SQL exporter and then undone for the database to return to the backup instant.
  await q('BEGIN');
  await q("UPDATE fundacao.memberships SET state = 'revoked', revoked_at = now() WHERE tenant_id = $1 AND subject_id = 'saiu'", [A]);
  await q("UPDATE fundacao.memberships SET groups = '{users,novo}' WHERE tenant_id = $1 AND subject_id = 'trocou'", [A]);
  await q("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind, groups) VALUES ($1, $2, 'novata', 'human', '{admin}')", at);
  await q("INSERT INTO fundacao.policies SELECT tenant_id, workspace_id, policy_id, policy_version + 1, subject_kind, subject_id, resource_kind, resource_id, operations, allowed_columns, row_filter_digest, purpose, 'epoch'::timestamptz FROM fundacao.policies WHERE policy_id = 'dat324-tirada'");
  await q('UPDATE aplicacoes.credentials SET revoked_at = now() WHERE credential_id = $1', [dead]);
  for (const table of ['installation_admins', 'marketplace_admins']) await q(`UPDATE fundacao.${table} SET revoked_at = now() WHERE subject_id = 'saiu'`);
  await q("DELETE FROM dados.group_nesting WHERE child_group = 'financeiro'");
  await q("UPDATE fundacao.workspace_invitations SET expires_at = now() WHERE invitation_id = 'convite'");
  await q("INSERT INTO fundacao.revocations (tenant_id, kind, reference_hash, subject_id, reason, expires_at) VALUES ($1, 'jti', $2, 'trocou', 'security', now() + interval '1 day')", [A, `sha256:${'f'.repeat(64)}`]);
  const source = await readAccess(w.admin);
  await q('ROLLBACK');

  const lines: string[] = [];
  const result = await run(s, 'rp-acesso', { log: line => lines.push(line) }, source);
  assert.equal(result.open, true, JSON.stringify(result.pending));
  const { memberships, membershipLimits, policies, credentials, installationAdmins, marketplaceAdmins, groupNesting, invitations, revocations, sessions } = result.access!;
  assert.deepEqual({ memberships, membershipLimits, policies, credentials, installationAdmins, marketplaceAdmins, groupNesting, invitations, revocations, sessions },
    { memberships: 1, membershipLimits: 1, policies: 1, credentials: 1, installationAdmins: 1, marketplaceAdmins: 1, groupNesting: 1, invitations: 1, revocations: 1, sessions: 1 });
  const members = (await q("SELECT subject_id, state, groups FROM fundacao.memberships WHERE tenant_id = $1 AND subject_id IN ('chefe', 'saiu', 'trocou', 'novata') ORDER BY 1", [A])).rows;
  assert.deepEqual(members, [
    { subject_id: 'chefe', state: 'active', groups: ['admin', 'users'] },
    { subject_id: 'saiu', state: 'revoked', groups: ['users'] },
    { subject_id: 'trocou', state: 'active', groups: ['users'] },
  ], 'The one who left, the group taken does not return, and no one is granted by the rest');
  assert.deepEqual((await q("SELECT policy_id, coalesce(expires_at <= now(), false) AS ended FROM fundacao.effective_policies WHERE policy_id LIKE 'dat324-%' ORDER BY 1")).rows, [{ policy_id: 'dat324-mantida', ended: false }, { policy_id: 'dat324-tirada', ended: true }]);
  assert.deepEqual((await q('SELECT credential_id, revoked_at IS NOT NULL AS revoked FROM aplicacoes.credentials ORDER BY 1')).rows, [{ credential_id: kept, revoked: false }, { credential_id: dead, revoked: true }]);
  assert.ok(lines.some(line => /acesso conferido com a origem: retirado ou limitado/.test(line)));
  assert.ok(!lines.some(line => line.includes('saiu')), 'log account, no name people');

  // Running again doesn't change anything anymore.
  assert.ok(Object.values(await reapplyAccess(w.admin, source)).every(rows => rows === 0));
});

test('DAT-324: Without the status of access, the exported ledger now does not open traffic; the old ledger already accepted opens with warning', async () => {
  const s = await scenario();
  writeFileSync(join(s.paths.ledgerDir, ledgerFile), exported(s, [gone(s)]));
  writeMeta(s, '2026-10-20T08:00:00Z');
  const closed = await run(s, 'rp-sem-acesso', {}, null);
  assert.deepEqual([closed.open, ...closed.pending.map(item => [item.field, item.reason])], [false, ['deletionLedger', 'invalid']]);
  assert.match(closed.pending[0]!.message, /estado do acesso.*VOLTARIA/);
  assert.equal((await counts(s)).ledger, 0, 'closes before reapplying');
  const lines: string[] = [];
  const accepted = await run(s, 'rp-sem-acesso', { ledgerMode: 'stale', acceptLedgerFrom: '2026-10-20T08:00:00Z', log: line => lines.push(line) });
  assert.equal(accepted.open, true);
  assert.equal(accepted.access, null);
  assert.ok(lines.some(line => /ATENÇÃO: este ledger não traz o estado do acesso/.test(line)));
});

test('DAT-324: Each rule of withdrawal runs in the real schema (empty origin takes everything off) and the wrong format is rejected', async () => {
  const state = await readAccess(w.admin);
  assert.ok(accessSections.every(name => Array.isArray(state[name])), 'all export table exists in the current schema');
  assert.equal(parseAccess({ ...state, memberships: undefined }), null);
  assert.equal(parseAccess({ ...state, version: 2 }), null);
  assert.equal(parseAccess({ ...state, credentials: ['x'] }), null);
  await reapplyAccess(w.admin, Object.fromEntries([['version', 1], ...accessSections.map(name => [name, []])]) as unknown as AccessState);
  const after = await readAccess(w.admin);
  for (const name of accessSections) if (!['policies', 'revocations'].includes(name)) assert.deepEqual(after[name], [], name);
});
