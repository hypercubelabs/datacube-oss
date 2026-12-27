// Reconcile Polaris (Iceberg REST) and SeaweedFS (S3) through the storage package clients.
// Use the restored installation's S3 gateway and Polaris publisher credentials from the separate backup key archive.
import { S3Client, PolarisClient, expectedTableKey, revertAttemptSnapshot, summaryKeys, tableIdentifier, warehousePrefix } from '@datacube/storage';
import type { DatasetKey, PhysicalStore, PhysicalTable } from './reconcile.ts';

export function storagePhysical(deps: { polaris: PolarisClient; s3: S3Client }): PhysicalStore {
  const { polaris, s3 } = deps;
  const identifier = (dataset: DatasetKey) => tableIdentifier({ tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, id: dataset.id });
  return {
    folderOf: dataset => expectedTableKey({ tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, id: dataset.id }),
    async table(dataset): Promise<PhysicalTable | null> {
      const loaded = await polaris.loadTable(identifier(dataset));
      if (loaded === null) return null;
      // Logical id is in the snapshot summary (naming.ts); without it it is worth the physical id, which is the text itself when snapshot was numerical.
      const logical = (snapshot: { id: string; summary: Record<string, string> }) => snapshot.summary[summaryKeys.snapshotId] ?? snapshot.id;
      const main = loaded.snapshots.find(snapshot => snapshot.id === loaded.mainSnapshotId);
      const logicalOfPhysical = (physicalId: string | null): string | null => {
        if (physicalId === null) return null;
        const found = loaded.snapshots.find(snapshot => snapshot.id === physicalId);
        return found ? logical(found) : physicalId;
      };
      return {
        mainLogicalId: main ? logical(main) : null,
        snapshotLogicalIds: loaded.snapshots.map(logical),
        // Parent and attempt of each snapshot: it is what lets reconciliation know how many are ahead of logic and of who is the orphan commit.
        snapshots: loaded.snapshots.map(snapshot => ({
          logicalId: logical(snapshot),
          parentLogicalId: logicalOfPhysical(snapshot.parentId),
          runId: snapshot.summary[summaryKeys.runId] ?? null,
          attemptId: snapshot.summary[summaryKeys.attemptId] ?? null,
        })),
      };
    },
    // The physical pointer cure ahead of logic is the DAT-36 (CAS: only undoes if `main` is still the snapshot of the attempt), without copying logic.
    async revertAhead(dataset, runId, attemptId) {
      return revertAttemptSnapshot(polaris, { tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, id: dataset.id }, runId, attemptId);
    },
    async dropTable(dataset) {
      await polaris.dropTable(identifier(dataset));
    },
    async purgeFiles(dataset) {
      return s3.deletePrefix(`${expectedTableKey({ tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, id: dataset.id })}/`);
    },
    async tableFolders() {
      const folders = new Set<string>();
      for await (const object of s3.listObjects(`${warehousePrefix}/`)) {
        const match = new RegExp(`^(${warehousePrefix}/[^/]+/[^/]+)/`).exec(object.key);
        if (match) folders.add(match[1]!);
      }
      return [...folders];
    },
  };
}
