// Reconcile the logical catalog (PostgreSQL) with physical storage (Polaris and SeaweedFS) after restore (DAT-35, A07).
// The PostgreSQL dump and cold storage copy share a write barrier. Remove physical data deleted since the backup
// according to the ledger, then verify that each logical dataset references a snapshot in Polaris.
// Unresolved discrepancies block traffic. The report identifies affected datasets and explains each failure.
// A physical pointer ahead of the logical snapshot would cause every subsequent publish to fail with base_changed.
// Only revert a single orphan snapshot whose summary identifies the run and attempt. The storage package (DAT-36)
// uses compare-and-swap to reset main to the logical snapshot. Record the repair in the report and audit log.
// Multiple or unidentified snapshots still block traffic. Report unowned physical data without deleting it.
// Inject PhysicalStore to test these cases without external services. See physical.ts for the implementation.

export interface DatasetKey {
  tenantId: string;
  workspaceId: string;
  id: string;
}

export interface LogicalDataset extends DatasetKey {
  /** Current logical snapshot, identified by the highest version in dados.datasets. */
  snapshotId: string;
}

/** A snapshot of the physical table, with the parent and the attempt that published it (snapshot summary, DAT-36). */
export interface PhysicalSnapshot {
  logicalId: string;
  /** Logical snapshot parent id; null = the first. */
  parentLogicalId: string | null;
  runId: string | null;
  attemptId: string | null;
}

export interface PhysicalTable {
  /** The logical snapshot Id that the `main` pointer of the table points (null = table without published snapshot). */
  mainLogicalId: string | null;
  /** Logical Ids of all snapshots that the table has. */
  snapshotLogicalIds: string[];
  /** The snapshots with parent and try. Without it reconciliation does not know how many snapshots are ahead and it does not cure anything. */
  snapshots?: PhysicalSnapshot[];
}

export interface RevertedSnapshot {
  /** Logical snapshot id that was undone. */
  snapshotId: string;
  /** Logical Id of the snapshot to which `main` returned; null = the table was back without snapshot. */
  parentSnapshotId: string | null;
}

export interface PhysicalStore {
  table(dataset: DatasetKey): Promise<PhysicalTable | null>;
  /** Remove the table from the physical catalog (the files are purgeFiles). Idempotent. */
  dropTable(dataset: DatasetKey): Promise<void>;
  /** Deletes the files from the table and returns how many objects were. Idempotent. */
  purgeFiles(dataset: DatasetKey): Promise<number>;
  /** Table folders that exist in storage (`warehouse/<namespace>/<tabela>`). */
  tableFolders(): Promise<string[]>;
  folderOf(dataset: DatasetKey): string;
  /**
   * Returns `main` to the snapshot parent that `runId`/`attemptId` has published and removes it from the table (revert from storage package). Launches whether `main` is no longer
   * that snapshot or if the physical catalog does not respond. Without this method reconciliation does not cure anything.
   */
  revertAhead?(dataset: DatasetKey, runId: string, attemptId: string): Promise<RevertedSnapshot | null>;
}

export type FindingKind = 'physical_missing' | 'snapshot_missing' | 'purge_incomplete' | 'physical_ahead' | 'physical_reverted' | 'orphan_folder';

export interface Finding {
  severity: 'blocking' | 'info';
  kind: FindingKind;
  tenantId?: string;
  workspaceId?: string;
  datasetId?: string;
  detail: string;
}

export interface Purged {
  tenantId: string;
  workspaceId: string;
  datasetId: string;
  tableDropped: boolean;
  files: number;
}

/** An orphan commit (accepted by Polaris, never seen by the database) that reconciliation has broken down. */
export interface Reverted {
  tenantId: string;
  workspaceId: string;
  datasetId: string;
  /** The snapshot is undone and the attempt that published it. */
  snapshotId: string;
  runId: string;
  attemptId: string;
  /** The logical snapshot the physical pointer returned to. */
  restoredSnapshotId: string;
}

export interface ReconcileReport {
  schema: 1;
  generatedAt: string;
  /** Live logical datasets checked. */
  checked: number;
  /** The ones that point to the same snapshot on both sides. */
  consistent: number;
  /** Deleted (ledger) whose physique has been erased. */
  purged: Purged[];
  /** Undone orphan commits (the physical pointer was a snapshot ahead of logic). */
  reverted: Reverted[];
  findings: Finding[];
  blocking: number;
}

export interface ReconcileInput {
  live: LogicalDataset[];
  deleted: DatasetKey[];
  physical: PhysicalStore;
  now?: () => Date;
}

const label = (dataset: DatasetKey): string => `${dataset.tenantId}/${dataset.workspaceId}/${dataset.id}`;

/** The snapshots between `main` and logical snapshot (from the youngest to the oldest), or null if the chain does not allow to say (without parents, or logic outside of it). */
function snapshotsAhead(table: PhysicalTable, logicalId: string): PhysicalSnapshot[] | null {
  if (!table.snapshots) return null;
  const byId = new Map(table.snapshots.map(snapshot => [snapshot.logicalId, snapshot]));
  const chain: PhysicalSnapshot[] = [];
  let cursor = table.mainLogicalId;
  while (cursor !== null && cursor !== logicalId) {
    const snapshot = byId.get(cursor);
    if (!snapshot || chain.length >= byId.size) return null;
    chain.push(snapshot);
    cursor = snapshot.parentLogicalId;
  }
  return cursor === logicalId ? chain : null;
}

const errorText = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : 'erro desconhecido');

export async function reconcile(input: ReconcileInput): Promise<ReconcileReport> {
  const { physical } = input;
  const findings: Finding[] = [];
  const purged: Purged[] = [];
  const reverted: Reverted[] = [];
  const known = new Set<string>();

  // 1. What the ledger says was deleted comes out of the physical store: table, then files (HEAD 404 in old file is the F0 criterion).
  for (const dataset of input.deleted) {
    known.add(physical.folderOf(dataset));
    const table = await physical.table(dataset);
    if (table !== null) await physical.dropTable(dataset);
    const files = await physical.purgeFiles(dataset);
    if ((await physical.table(dataset)) !== null) {
      findings.push({ severity: 'blocking', kind: 'purge_incomplete', tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, datasetId: dataset.id, detail: `a tabela de ${label(dataset)} (excluída) continua no Polaris depois da remoção` });
      continue;
    }
    if (table !== null || files > 0) purged.push({ tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, datasetId: dataset.id, tableDropped: table !== null, files });
  }

  // 2. Each live dataset points to a snapshot that exists in the physical.
  let consistent = 0;
  for (const dataset of input.live) {
    known.add(physical.folderOf(dataset));
    const where = { tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, datasetId: dataset.id };
    const table = await physical.table(dataset);
    if (table === null) {
      findings.push({ severity: 'blocking', kind: 'physical_missing', ...where, detail: `${label(dataset)} aponta para o snapshot ${dataset.snapshotId}, mas a tabela não existe no Polaris` });
    } else if (table.mainLogicalId === dataset.snapshotId) {
      consistent += 1;
    } else if (table.snapshotLogicalIds.includes(dataset.snapshotId)) {
      // The physical store walked beyond logic (a commit that the Polaris accepted and the PostgreSQL never saw). Logical snapshot still exists and is readable, but the
      // dataset gets TRAVADO: the publisher (storage/publisher.ts) only publishes when the physical pointer is the expected base, which is the logical snapshot; with the
      // forward pointer, every next commit gets PublishConflict (base_changed). A single snapshot ahead, with run and attempt in the summary, is the
      // orphaned commit of a try: DAT-36 reverse returns `main` to logic. Any other way remains blocking, with the reason in the report.
      const base = `${label(dataset)}: o ponteiro físico (${table.mainLogicalId ?? 'nenhum'}) está à frente do snapshot lógico ${dataset.snapshotId}, que ainda existe: um commit foi aceito pelo Polaris e nunca chegou ao banco, e todo commit seguinte do dataset falharia com base_changed até o ponteiro voltar ao snapshot lógico`;
      const ahead = snapshotsAhead(table, dataset.snapshotId);
      const orphan = ahead?.length === 1 ? ahead[0]! : null;
      let why: string | null = null;
      if (ahead === null) why = 'o catálogo físico não informou a cadeia de snapshots até o snapshot lógico';
      else if (orphan === null) why = `há ${ahead.length} snapshots à frente do lógico (${ahead.map(snapshot => snapshot.logicalId).join(', ')}) e só se desfaz um, o de uma tentativa identificada`;
      else if (!orphan.runId || !orphan.attemptId) why = `o snapshot à frente (${orphan.logicalId}) não traz run e attempt no resumo: não dá para saber que é o commit órfão de uma tentativa`;
      else if (!physical.revertAhead) why = 'esta instalação não tem como desfazer snapshots no catálogo físico';
      if (why === null && orphan !== null && orphan.runId && orphan.attemptId) {
        try {
          await physical.revertAhead!(dataset, orphan.runId, orphan.attemptId);
          const after = await physical.table(dataset);
          if (after?.mainLogicalId === dataset.snapshotId) {
            reverted.push({ ...where, snapshotId: orphan.logicalId, runId: orphan.runId, attemptId: orphan.attemptId, restoredSnapshotId: dataset.snapshotId });
            findings.push({ severity: 'info', kind: 'physical_reverted', ...where, detail: `${label(dataset)}: o snapshot ${orphan.logicalId} (run ${orphan.runId}, tentativa ${orphan.attemptId}) foi aceito pelo Polaris e nunca chegou ao banco; o ponteiro físico voltou ao snapshot lógico ${dataset.snapshotId}` });
            consistent += 1;
            continue;
          }
          why = `o revert terminou, mas o ponteiro físico continua em ${after?.mainLogicalId ?? 'nenhum snapshot'}`;
        } catch (error) {
          why = `o revert foi recusado (${errorText(error)})`;
        }
      }
      findings.push({ severity: 'blocking', kind: 'physical_ahead', ...where, detail: `${base}. Não foi curado: ${why ?? 'motivo desconhecido'}` });
    } else {
      findings.push({ severity: 'blocking', kind: 'snapshot_missing', ...where, detail: `${label(dataset)} aponta para o snapshot ${dataset.snapshotId}, que o Polaris não tem (ponteiro físico: ${table.mainLogicalId ?? 'nenhum'})` });
    }
  }

  // 3. Folders in storage without any logical dataset: only reported (may be leftovers of a commit that never reached the database).
  for (const folder of (await physical.tableFolders()).sort()) {
    if (!known.has(folder)) findings.push({ severity: 'info', kind: 'orphan_folder', detail: `pasta sem dataset lógico: ${folder}` });
  }

  return {
    schema: 1,
    generatedAt: (input.now ?? (() => new Date()))().toISOString(),
    checked: input.live.length,
    consistent,
    purged,
    reverted,
    findings,
    blocking: findings.filter(finding => finding.severity === 'blocking').length,
  };
}
