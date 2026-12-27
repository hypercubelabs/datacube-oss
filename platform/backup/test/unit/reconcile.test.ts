// Logical x physical reconciliation with a storage in memory: what has been deleted comes out of the physical, what is alive needs to exist,
// and the divergence that cannot be fixed alone is blocking (traffic does not open). The Polaris and the real SeaweedFS are proven in the IC.
import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile } from '../../src/reconcile.ts';
import type { DatasetKey, PhysicalSnapshot, PhysicalStore, PhysicalTable, RevertedSnapshot } from '../../src/reconcile.ts';

class MemoryStore implements PhysicalStore {
  tables = new Map<string, PhysicalTable>();
  files = new Map<string, number>();
  extraFolders: string[] = [];
  dropFails = false;
  /** Revert launches this error (main is no longer the orphan, catalog unavailable). */
  revertError: Error | null = null;
  /** The reverse "works" but the pointer doesn't walk. */
  revertNoEffect = false;
  calls: string[] = [];
  folderOf = (dataset: DatasetKey) => `warehouse/${dataset.tenantId}-${dataset.workspaceId}/${dataset.id}`;
  add(dataset: DatasetKey, table: PhysicalTable, files = 3): void {
    this.tables.set(this.folderOf(dataset), table);
    this.files.set(this.folderOf(dataset), files);
  }
  async table(dataset: DatasetKey) { return this.tables.get(this.folderOf(dataset)) ?? null; }
  async dropTable(dataset: DatasetKey) {
    this.calls.push(`drop ${dataset.id}`);
    if (!this.dropFails) this.tables.delete(this.folderOf(dataset));
  }
  async purgeFiles(dataset: DatasetKey) {
    this.calls.push(`purge ${dataset.id}`);
    const count = this.files.get(this.folderOf(dataset)) ?? 0;
    this.files.delete(this.folderOf(dataset));
    return count;
  }
  async tableFolders() { return [...this.files.keys(), ...this.tables.keys(), ...this.extraFolders]; }
  async revertAhead(dataset: DatasetKey, runId: string, attemptId: string): Promise<RevertedSnapshot | null> {
    this.calls.push(`revert ${dataset.id} ${runId}/${attemptId}`);
    if (this.revertError) throw this.revertError;
    const current = this.tables.get(this.folderOf(dataset))!;
    const orphan = current.snapshots!.find(snapshot => snapshot.logicalId === current.mainLogicalId)!;
    if (!this.revertNoEffect) {
      const remaining = current.snapshots!.filter(snapshot => snapshot.logicalId !== orphan.logicalId);
      this.tables.set(this.folderOf(dataset), { mainLogicalId: orphan.parentLogicalId, snapshotLogicalIds: remaining.map(snapshot => snapshot.logicalId), snapshots: remaining });
    }
    return { snapshotId: orphan.logicalId, parentSnapshotId: orphan.parentLogicalId };
  }
}

const key = (id: string): DatasetKey => ({ tenantId: 'a', workspaceId: 'w', id });
const live = (id: string, snapshotId: string) => ({ ...key(id), snapshotId });
const table = (main: string | null, ...others: string[]): PhysicalTable => ({ mainLogicalId: main, snapshotLogicalIds: [...(main ? [main] : []), ...others] });
/** A chain of snapshots from the youngest to the oldest; `who` says who published each (run/attempt), and without it the snapshot has no identification. */
const chain = (ids: string[], who: Record<string, [string, string]> = {}): PhysicalTable => {
  const snapshots: PhysicalSnapshot[] = ids.map((id, index) => ({ logicalId: id, parentLogicalId: ids[index + 1] ?? null, runId: who[id]?.[0] ?? null, attemptId: who[id]?.[1] ?? null }));
  return { mainLogicalId: ids[0] ?? null, snapshotLogicalIds: ids, snapshots };
};
const fixedNow = () => new Date('2026-10-22T12:00:00Z');

test('the deleted exits the physical (table and files) and the coherent live counts as consistent; without divergence the report is clean', async () => {
  const store = new MemoryStore();
  store.add(key('vivo'), table('s2', 's1'));
  store.add(key('excluido'), table('s1'), 5);
  const report = await reconcile({ live: [live('vivo', 's2')], deleted: [key('excluido')], physical: store, now: fixedNow });
  assert.deepEqual(report, { schema: 1, generatedAt: '2026-10-22T12:00:00.000Z', checked: 1, consistent: 1, purged: [{ tenantId: 'a', workspaceId: 'w', datasetId: 'excluido', tableDropped: true, files: 5 }], reverted: [], findings: [], blocking: 0 });
  assert.equal(await store.table(key('excluido')), null);
  assert.deepEqual(store.calls, ['drop excluido', 'purge excluido']);
});

test('Roll again is harmless: what has already been erased is not erased again or becomes a report', async () => {
  const store = new MemoryStore();
  store.add(key('vivo'), table('s1'));
  store.add(key('excluido'), table('s1'));
  await reconcile({ live: [live('vivo', 's1')], deleted: [key('excluido')], physical: store });
  const again = await reconcile({ live: [live('vivo', 's1')], deleted: [key('excluido')], physical: store });
  assert.deepEqual(again.purged, []);
  assert.equal(again.blocking, 0);
  assert.equal(again.consistent, 1);
});

test('live dataset without table, or whose snapshot the physical store does not have, is blocking divergence with dataset and the reason', async () => {
  const store = new MemoryStore();
  store.add(key('sem-snapshot'), table('s9', 's8'));
  const report = await reconcile({ live: [live('sem-tabela', 's1'), live('sem-snapshot', 's3')], deleted: [], physical: store });
  assert.equal(report.blocking, 2);
  assert.deepEqual(report.findings.map(finding => [finding.kind, finding.severity, finding.datasetId]), [['physical_missing', 'blocking', 'sem-tabela'], ['snapshot_missing', 'blocking', 'sem-snapshot']]);
  assert.match(report.findings[1]!.detail, /snapshot s3, que o Polaris não tem/);
  assert.equal(report.consistent, 0);
});

test('the physical store ahead of logic (commit that database never saw) is blocking: the dataset would be locked in base_changed, and the report says which and why', async () => {
  const store = new MemoryStore();
  store.add(key('adiantado'), table('s3', 's2', 's1'));
  const report = await reconcile({ live: [live('adiantado', 's2')], deleted: [], physical: store });
  assert.equal(report.blocking, 1);
  assert.deepEqual(report.findings.map(finding => [finding.kind, finding.severity, finding.datasetId]), [['physical_ahead', 'blocking', 'adiantado']]);
  assert.match(report.findings[0]!.detail, /a\/w\/adiantado: o ponteiro físico \(s3\) está à frente do snapshot lógico s2.*base_changed.*Não foi curado: o catálogo físico não informou a cadeia de snapshots/);
  assert.equal(report.consistent, 0);
  // Without the chain of snapshots, you can't tell what's ahead: nothing is undone blindly.
  assert.deepEqual(store.calls, []);
});

const orphanOf = { s3: ['run-1', 'att-1'] as [string, string] };

test('a snapshot ahead with run and attempt in the summary is the orphan commit of an attempt: the revert returns the main to logical, and this stays in the report', async () => {
  const store = new MemoryStore();
  store.add(key('adiantado'), chain(['s3', 's2', 's1'], orphanOf));
  const report = await reconcile({ live: [live('adiantado', 's2')], deleted: [], physical: store, now: fixedNow });
  assert.equal(report.blocking, 0);
  assert.equal(report.consistent, 1);
  assert.deepEqual(store.calls, ['revert adiantado run-1/att-1']);
  assert.deepEqual(report.reverted, [{ tenantId: 'a', workspaceId: 'w', datasetId: 'adiantado', snapshotId: 's3', runId: 'run-1', attemptId: 'att-1', restoredSnapshotId: 's2' }]);
  assert.deepEqual(report.findings.map(finding => [finding.kind, finding.severity, finding.datasetId]), [['physical_reverted', 'info', 'adiantado']]);
  assert.match(report.findings[0]!.detail, /snapshot s3 \(run run-1, tentativa att-1\).*nunca chegou ao banco.*voltou ao snapshot lógico s2/);
  assert.equal((await store.table(key('adiantado')))!.mainLogicalId, 's2');
  // Repeating is harmless: already coherent, nothing to undo.
  const again = await reconcile({ live: [live('adiantado', 's2')], deleted: [], physical: store });
  assert.deepEqual([again.blocking, again.consistent, again.reverted.length, store.calls.length], [0, 1, 0, 1]);
});

test('VALUE snapshots ahead, or a no run and attempt, remain blocked with the reason in the report; nothing is undone', async () => {
  const several = new MemoryStore();
  several.add(key('varios'), chain(['s4', 's3', 's2', 's1'], { s4: ['run-2', 'att-2'], s3: ['run-1', 'att-1'] }));
  const first = await reconcile({ live: [live('varios', 's2')], deleted: [], physical: several });
  assert.equal(first.blocking, 1);
  assert.match(first.findings[0]!.detail, /Não foi curado: há 2 snapshots à frente do lógico \(s4, s3\)/);
  assert.deepEqual(first.reverted, []);
  assert.deepEqual(several.calls, []);

  const anonymous = new MemoryStore();
  anonymous.add(key('anonimo'), chain(['s3', 's2', 's1']));
  const second = await reconcile({ live: [live('anonimo', 's2')], deleted: [], physical: anonymous });
  assert.equal(second.blocking, 1);
  assert.match(second.findings[0]!.detail, /Não foi curado: o snapshot à frente \(s3\) não traz run e attempt no resumo/);
  assert.deepEqual(anonymous.calls, []);

  // Logical snapshot outside the main chain (story that separated) is also not cured.
  const forked = new MemoryStore();
  forked.add(key('bifurcado'), { mainLogicalId: 's3', snapshotLogicalIds: ['s3', 's2', 'sx'], snapshots: [{ logicalId: 's3', parentLogicalId: 'sx', runId: 'r', attemptId: 'a' }, { logicalId: 'sx', parentLogicalId: null, runId: null, attemptId: null }, { logicalId: 's2', parentLogicalId: null, runId: null, attemptId: null }] });
  const third = await reconcile({ live: [live('bifurcado', 's2')], deleted: [], physical: forked });
  assert.match(third.findings[0]!.detail, /Não foi curado: o catálogo físico não informou a cadeia/);
  assert.deepEqual(forked.calls, []);
});

test('reverse refused (main has walked, catalog unavailable) or that does not move the pointer: blocking with the motive; without the reverse method, blocking', async () => {
  const refused = new MemoryStore();
  refused.revertError = Object.assign(new Error('main is no longer orphan snapshot'), { name: 'PublishConflict' });
  refused.add(key('recusado'), chain(['s3', 's2'], orphanOf));
  const first = await reconcile({ live: [live('recusado', 's2')], deleted: [], physical: refused });
  assert.equal(first.blocking, 1);
  assert.match(first.findings[0]!.detail, /Não foi curado: o revert foi recusado \(PublishConflict: main is no longer orphan snapshot\)/);
  assert.deepEqual(first.reverted, []);

  const stuck = new MemoryStore();
  stuck.revertNoEffect = true;
  stuck.add(key('parado'), chain(['s3', 's2'], orphanOf));
  const second = await reconcile({ live: [live('parado', 's2')], deleted: [], physical: stuck });
  assert.match(second.findings[0]!.detail, /Não foi curado: o revert terminou, mas o ponteiro físico continua em s3/);
  assert.equal(second.blocking, 1);

  const bare: PhysicalStore = { ...new MemoryStore(), folderOf: (dataset: DatasetKey) => dataset.id, table: async () => chain(['s3', 's2'], orphanOf), dropTable: async () => {}, purgeFiles: async () => 0, tableFolders: async () => [] };
  const third = await reconcile({ live: [live('sem-metodo', 's2')], deleted: [], physical: bare });
  assert.match(third.findings[0]!.detail, /Não foi curado: esta instalação não tem como desfazer snapshots/);
});

test('table that continues in Polaris after removal is blocking (incomplete purge)', async () => {
  const store = new MemoryStore();
  store.dropFails = true;
  store.add(key('teimoso'), table('s1'));
  const report = await reconcile({ live: [], deleted: [key('teimoso')], physical: store });
  assert.equal(report.blocking, 1);
  assert.equal(report.findings[0]!.kind, 'purge_incomplete');
  assert.deepEqual(report.purged, []);
});

test('folder in storage without logical dataset is only reported, never deleted', async () => {
  const store = new MemoryStore();
  store.add(key('vivo'), table('s1'));
  store.extraFolders = ['warehouse/a-w/resto-de-commit'];
  const report = await reconcile({ live: [live('vivo', 's1')], deleted: [], physical: store });
  assert.equal(report.blocking, 0);
  assert.deepEqual(report.findings.map(finding => [finding.kind, finding.severity]), [['orphan_folder', 'info']]);
  assert.match(report.findings[0]!.detail, /resto-de-commit/);
  assert.deepEqual(store.calls, []);
});
