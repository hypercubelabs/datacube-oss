// Physical cleaning of a purged table (DROP TABLE expired the 30-day window): Take out the Polaris table and delete the files from its prefix.
// Same TableCleaner contract as the backup catalog and PhysicalStore; the two steps are idempotent.
import type { PolarisClient } from './iceberg.ts';
import { expectedTableKey, tableIdentifier } from './naming.ts';
import type { S3Client } from './s3.ts';

type DatasetKey = { tenantId: string; workspaceId: string; id: string };

export function createTableCleaner(deps: { polaris: PolarisClient; s3: S3Client }) {
  return {
    async dropTable(dataset: DatasetKey): Promise<void> {
      await deps.polaris.dropTable(tableIdentifier(dataset));
    },
    async purgeFiles(dataset: DatasetKey): Promise<number> {
      return deps.s3.deletePrefix(`${expectedTableKey(dataset)}/`);
    },
  };
}
