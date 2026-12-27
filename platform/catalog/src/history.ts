// Committed snapshot history. Before DAT-69, dados.datasets omitted physical operations and size metrics.
// Preserve missing values as null rather than inferring append, overwrite, zero rows or zero bytes.
import type { TenantSession } from '@datacube/db';
import { assertValid, Refusal } from '@datacube/contracts-ts';
import type { DatasetHistoryItem, DatasetHistoryPage } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadAsset } from './assets.ts';
import { datasetColumns, runRef, snapshotRefOf } from './model.ts';
import type { DatasetRow } from './model.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';

const maxLimit = 200;
const defaultLimit = 50;

function limitOf(value: number | undefined): number {
  const limit = value ?? defaultLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  return limit;
}

function decodeCursor(value: string | undefined): number | null {
  if (value === undefined) return null;
  if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 1 || !Number.isSafeInteger(parsed[0]) || parsed[0] < 1 || parsed[0] > 2_147_483_647) throw new Error('invalid');
    return parsed[0];
  } catch {
    throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  }
}

const encodeCursor = (version: number) => Buffer.from(JSON.stringify([version]), 'utf8').toString('base64url');

function operation(row: DatasetRow, previous: DatasetRow | undefined): DatasetHistoryItem['operation'] {
  if (row.version_no === 1) return 'create';
  // The material difference of schema is observable in the version itself; the origin append/overwrite was not stored.
  if (previous && JSON.stringify(previous.schema_def) !== JSON.stringify(row.schema_def)) return 'schema_change';
  return row.snapshot_operation;
}

/** GET /v1/datasets/{id}/history. The dataset readout authorization is reevaluated on each page. */
export async function getDatasetHistory(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, datasetId: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<DatasetHistoryPage | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const limit = limitOf(query.limit);
  const after = decodeCursor(query.cursor);
  const asset = await loadAsset(session, workspaceId, datasetId);
  if (!asset || asset.kind !== 'dataset') return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', datasetId), 'read', context);
  if (decision instanceof Denied) return decision;
  const { rows } = await session.query<DatasetRow>(
    `SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND ($4::integer IS NULL OR version_no < $4) ORDER BY version_no DESC LIMIT $5`,
    [session.tenantId, workspaceId, datasetId, after, limit + 1],
  );
  const page = rows.slice(0, limit);
  const items = page.map((row, index) => assertValid<DatasetHistoryItem>('DatasetHistoryItem', {
    version: row.version_no, committedAt: row.committed_at.toISOString(), operation: operation(row, rows[index + 1]), actor: row.committed_by, snapshot: snapshotRefOf(session, workspaceId, row),
    rowCount: null, byteCount: null, producerRun: runRef(session, workspaceId, row.producer_run_id),
  }));
  return assertValid<DatasetHistoryPage>('DatasetHistoryPage', { items, nextCursor: rows.length > limit && page.length ? encodeCursor(page.at(-1)!.version_no) : null });
}
