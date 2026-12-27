// Catalog DROP TABLE and UNDROP (DAT-55). Hide dropped managed tables for 30 days and allow UNDROP during that window.
// After expiry, background cleanup drops the Polaris table and deletes S3 files, as for volumes.
// Keep a tombstone in fundacao.assets (deleted_at and deleted_by). Omit trash_root_id to exclude it from the Workspace Recycle Bin.
// Remove the name from dados.table_names. Dependent queries, alerts, jobs, pipelines and object types remain in place.
// Subsequent reads return 404 table_not_found with errorClass catalog. Only the owner and the person who dropped it see the full name.
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { DroppedTable, DroppedTablePage, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { indexRemove, signCursor, verifyCursor } from '@datacube/search';
import { bumpAsset, loadAsset, syncAssetIndex } from './assets.ts';
import { beginIdempotent, finishIdempotent } from './idempotency.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef,catalogWorkspace } from './runtime.ts';
import { requireNamespaceManager } from './namespace-governance.ts';
import { catalogBindingAccess } from '@datacube/policy';
import { findMemberships } from '@datacube/identity';
import { catalogContextCurrent } from './catalog-context.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { datasetOfTable } from './tables.ts';
import type { TableName } from './tables.ts';
import { loadSchema } from './namespaces.ts';
import { invalid } from './util.ts';
import { lockNamespace } from './namespace-lock.ts';
import type { NamespaceScope } from './namespace-governance.ts';

/** Days when the deleted table can return (the same retention as Workspace Recycle Bin). */
export const droppedTableRetentionDays = 30;
const cutoff = (now: Date): Date => new Date(now.getTime() - droppedTableRetentionDays * 86_400_000);

interface DroppedRow {
  table_id:string;metadata_updated_by:string|null;metadata_updated_at:Date|null;
  dataset_id: string; catalog_name: string; schema_name: string; table_name: string; owner_subject_id: string; dropped_by: string; dropped_at: Date;
  created_by: string; created_at: Date; description: string | null; tags: string[]; metadata_revision: number; column_metadata: ColumnMeta[]; purged_at: Date | null; cleaned_at: Date | null;
}
interface ColumnMeta { column_name: string; comment: string | null; tags: string[]; revision: number; updated_at: string }
interface NameRow { table_id:string;metadata_updated_by:string|null;metadata_updated_at:Date|null; description: string | null; tags: string[]; metadata_revision: number; created_by: string; created_at: Date }

const conflict = (field: string): Refusal => new Refusal(409, 'revision_conflict', [{ field, reason: 'conflict' }]);
const lockName = (s: TenantSession, ws: string, name: TableName) => s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`table-name\n${s.tenantId}\n${ws}\n${name.catalog}.${name.schema}.${name.table}`]);
const datasetRef = (s: TenantSession, ws: string, id: string): ResourceRef => resourceRef(s, ws, 'dataset', id, 'current');

function toDto(s: TenantSession, ws: string, row: DroppedRow): DroppedTable {
  return assertValid<DroppedTable>('DroppedTable', {
    dataset: datasetRef(s, ws, row.dataset_id), catalog: row.catalog_name, schema: row.schema_name, name: row.table_name, ownerSubjectId: row.owner_subject_id, droppedBy: row.dropped_by,
    droppedAt: row.dropped_at.toISOString(), restorableUntil: new Date(row.dropped_at.getTime() + droppedTableRetentionDays * 86_400_000).toISOString(),
  });
}

/**
 * * Refuses `table_not_found` (404, errorClass `catalog`) for those who read a dataset that was deleted as table; null if the dataset was never erased like this. The
 * policy treats deleted item as nonexistent, so there is no way to know if the person PODIA read: the id comes from an object of it (see, alert, job), so confirming that the table is missing
 * is safe; The full name, which is given from the catalogue, only goes to the owner and the one who erased it.
 */
export async function droppedTableRefusal(s: TenantSession, ws: string, datasetId: string, subjectId: string): Promise<Denied | null> {
  const row = (await s.query<Pick<DroppedRow, 'catalog_name' | 'schema_name' | 'table_name' | 'owner_subject_id' | 'dropped_by'>>(
    'SELECT catalog_name, schema_name, table_name, owner_subject_id, dropped_by FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, datasetId])).rows[0];
  if (!row) return null;
  const known = row.owner_subject_id === subjectId || row.dropped_by === subjectId;
  const message = known ? `Tabela ou view não encontrada: ${row.catalog_name}.${row.schema_name}.${row.table_name} (apagada)` : 'Tabela ou view não encontrada: a tabela usada por este objeto foi apagada';
  return new Denied(404, 'table_not_found', [], { errorClass: 'catalog', message });
}

/** Was the dataset deleted as table (in the restore window or already purged)? No policy: for whom keep dependencies (alerts, jobs). */
export async function droppedTableInfo(s: TenantSession, ws: string, datasetId: string): Promise<{ dropped: boolean; restorable: boolean }> {
  const row = (await s.query<{ purged_at: Date | null; namespace_deleted_at:Date|null }>('SELECT purged_at,namespace_deleted_at FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, datasetId])).rows[0];
  return { dropped: row !== undefined, restorable: row !== undefined && row.purged_at === null && row.namespace_deleted_at===null };
}

/** `table_not_found` by NOME (the person typed the name of a table that she created or deleted): only for owner and those who erased; otherwise null (404 common). */
export async function droppedTableRefusalByName(s: TenantSession, ws: string, name: TableName, subjectId: string): Promise<Denied | null> {
  const row = (await s.query<{ dataset_id: string }>(
    `SELECT dataset_id FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5 AND (owner_subject_id=$6 OR dropped_by=$6)
      ORDER BY dropped_at DESC LIMIT 1`, [s.tenantId, ws, name.catalog, name.schema, name.table, subjectId])).rows[0];
  return row ? droppedTableRefusal(s, ws, row.dataset_id, subjectId) : null;
}

/**
 * * DELETE /v1/tables/{catalog}/{schema}/{table} (DROP TABLE): requires writing on the dataset (owner, MODIFY or manage), If-Match with the metadata revision of the table (GET ETag) and
 * Idempotency-Key. The one who does not read is 404; the one who reads and does not write is 403. Replay with the same key returns the same result.
 */
export async function dropTable(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, name: TableName, expected: number, key: string, context: CatalogContext, cascade?:{scope:NamespaceScope;policyVersion:string}): Promise<DroppedTable | Denied> {
  const ws = catalogWorkspace(identity,context), subject = identity.principal.subjectId;
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  await lockNamespace(s,ws);
  if(!await catalogContextCurrent(s,context))return hidden();
  if(!await catalogBindingAccess(s,identity,resourceRef(s,ws,'catalog',name.catalog),'write'))return new Denied(403,'forbidden');
  await lockName(s, ws, name);
  const datasetId = await datasetOfTable(s, ws, name);
  const operation = 'catalog.table.drop', hash = digest({ ws, name, expected,...(ws!==identity.principal.workspaceId?{consumerWorkspaceId:identity.principal.workspaceId}:{}) });
  if (!datasetId) {
    // Repeat the same request (table has already been deleted by this key): the same result.
    const replay = await beginIdempotent<DroppedTable>(s, subject, operation, key, hash);
    return replay.replay ?? hidden();
  }
  const asset = await loadAsset(s, ws, datasetId, true);
  if (!asset || asset.kind !== 'dataset') return hidden();
  const resource = datasetRef(s, ws, datasetId);
  if(await authorize(rt,s,identity,resource,'read',context) instanceof Denied)return hidden();
  await requireNamespaceManager(rt,s,identity,'dataset',datasetId,context);
  // The internal door receives the scope already authorized by the namespace owner, keeping the real actor.
  if(cascade&&(cascade.scope.catalog!==name.catalog||cascade.scope.schema!==undefined&&cascade.scope.schema!==name.schema))throw new Refusal(403,'forbidden');
  const write = cascade ? {policyVersion:cascade.policyVersion} : await authorize(rt, s, identity, resource, 'write', context);
  if (write instanceof Denied) {
    // Read but do not write: 403; nor read: 404 (nothing confirms that the table exists).
    return (await authorize(rt, s, identity, resource, 'read', context)) instanceof Denied ? hidden() : new Denied(403, 'forbidden');
  }
  const started = await beginIdempotent<DroppedTable>(s, subject, operation, key, hash);
  if (started.replay) return started.replay;
  const row = (await s.query<NameRow>('SELECT description, tags, metadata_revision, created_by, created_at,table_id,metadata_updated_by,metadata_updated_at FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 FOR UPDATE', [s.tenantId, ws, datasetId])).rows[0];
  if (!row) return hidden();
  if (row.metadata_revision !== expected) throw conflict('if-match');
  const columns = (await s.query<ColumnMeta>('SELECT column_name, comment, tags, revision, updated_at::text AS updated_at FROM dados.table_column_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5 ORDER BY column_name',
    [s.tenantId, ws, name.catalog, name.schema, name.table])).rows;
  const now = rt.now();
  const inserted = (await s.query<DroppedRow>(
    `INSERT INTO dados.dropped_tables (tenant_id, workspace_id, dataset_id, catalog_name, schema_name, table_name, owner_subject_id, dropped_by, dropped_at, created_by, created_at, description, tags, metadata_revision, column_metadata,table_id,metadata_updated_by,metadata_updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18) RETURNING *`,
    [s.tenantId, ws, datasetId, name.catalog, name.schema, name.table, asset.owner_subject_id, subject, now, row.created_by, row.created_at, row.description, row.tags, row.metadata_revision, JSON.stringify(columns),row.table_id,row.metadata_updated_by,row.metadata_updated_at])).rows[0]!;
  await s.query('DELETE FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, datasetId]);
  const revision = await bumpAsset(s, ws, datasetId, now);
  await s.query('UPDATE fundacao.assets SET deleted_at=$4, deleted_by=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, datasetId, now, subject]);
  await indexRemove(s, { workspaceId: ws, kind: 'dataset', id: datasetId });
  // Sample Data and the other materialized dataset results come together: nothing derived from the deleted table continues to serve data.
  await s.query('DELETE FROM dados.results WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, datasetId]);
  await record(s, { principal: identity.principal, operation, resource: { kind: 'dataset', id: datasetId, version: `r${revision}` }, decision: 'allowed', policyVersion: write.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}),
    payload: { catalog: name.catalog, schema: name.schema, table: name.table, restorableDays: droppedTableRetentionDays } });
  const result = toDto(s, ws, inserted);
  await finishIdempotent(s, subject, operation, key, hash, result);
  return result;
}

/** GET /v1/dropped-tables: the tables that the person himself created or deleted and are still in the restore window, the most recently deleted first. */
export async function listDroppedTables(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }): Promise<DroppedTablePage> {
  const ws = identity.principal.workspaceId, limit = query.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw invalid('limit');
  const binding = { t: s.tenantId, w: ws, s: identity.principal.subjectId, d: identity.delegate?.subjectId ?? null, f: 'dropped-tables', o: 'dropped_at:desc' };
  let offset = query.cursor === undefined ? 0 : verifyCursor(rt.cursorKey, 'workspace-cursor', query.cursor, binding, rt.now().getTime());
  const rows = (await s.query<DroppedRow>(
    `SELECT * FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND purged_at IS NULL AND namespace_deleted_at IS NULL AND dropped_at>$3 AND (owner_subject_id=$4 OR dropped_by=$4 OR EXISTS(SELECT 1 FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=dados.dropped_tables.dataset_id AND a.owner_kind='group' AND a.owner_subject_id=dados.dropped_tables.owner_subject_id AND a.owner_subject_id=ANY($7::text[])))
      ORDER BY dropped_at DESC, dataset_id DESC LIMIT $5 OFFSET $6`, [s.tenantId, ws, cutoff(rt.now()), identity.principal.subjectId, limit + 1, offset, identity.delegate?[]:identity.principal.groups])).rows;
  const page = rows.slice(0, limit);
  offset += page.length;
  const nextCursor = rows.length > limit ? signCursor(rt.cursorKey, 'workspace-cursor', binding, offset, rt.now().getTime() + rt.cursorTtlSeconds * 1000) : null;
  return assertValid<DroppedTablePage>('DroppedTablePage', { items: page.map(row => toDto(s, ws, row)), nextCursor });
}

/**
 * * POST /v1/dropped-tables/{id}/restore (UNDROP): returns the table with the same name, versions and metadata. Only the owner and those who deleted within 30 days; outside of it (or someone else) is 404. If
 * another table has already taken the name, 409. Returns the restored dataset and the name for the caller to mount the detail.
 */
export async function restoreDroppedTable(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<{ name: TableName; datasetId: string } | Denied> {
  const ws = catalogWorkspace(identity,context), subject = identity.principal.subjectId;
  await lockNamespace(s,ws);
  const peek = (await s.query<DroppedRow>('SELECT * FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, datasetId])).rows[0];
  if (!peek) return hidden();
  if(!await catalogBindingAccess(s,identity,resourceRef(s,ws,'catalog',peek.catalog_name),'write'))return new Denied(403,'forbidden');
  const groups=ws===identity.principal.workspaceId?identity.principal.groups:(await findMemberships(s,subject,ws)).find(m=>m.state==='active'&&m.subjectKind===identity.principal.subjectKind)?.groups??[];
  const name: TableName = { catalog: peek.catalog_name, schema: peek.schema_name, table: peek.table_name };
  await lockName(s, ws, name);
  const row = (await s.query<DroppedRow>(`SELECT * FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND purged_at IS NULL AND namespace_deleted_at IS NULL AND dropped_at>$4 AND (owner_subject_id=$5 OR dropped_by=$5 OR EXISTS(SELECT 1 FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=dados.dropped_tables.dataset_id AND a.owner_kind='group' AND a.owner_subject_id=dados.dropped_tables.owner_subject_id AND a.owner_subject_id=ANY($6::text[]))) FOR UPDATE`,
    [s.tenantId, ws, datasetId, cutoff(rt.now()), subject, identity.delegate?[]:groups])).rows[0];
  if (!row) return hidden();
  if (!(await loadSchema(s, ws, name.catalog, name.schema))) throw conflict('schema');
  if (await datasetOfTable(s, ws, name)) throw conflict('name');
  const now = rt.now();
  await s.query(
    `INSERT INTO dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name, dataset_id, created_by, created_at, description, tags, metadata_revision,table_id,metadata_updated_by,metadata_updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, [s.tenantId, ws, name.catalog, name.schema, name.table, datasetId, row.created_by, row.created_at, row.description, row.tags, row.metadata_revision,row.table_id,subject,now]);
  for (const column of row.column_metadata) {
    await s.query('INSERT INTO dados.table_column_metadata (tenant_id, workspace_id, catalog_name, schema_name, table_name, column_name, comment, tags, revision, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [s.tenantId, ws, name.catalog, name.schema, name.table, column.column_name, column.comment, column.tags, column.revision, column.updated_at]);
  }
  const revived = (await s.query<{ asset_id: string; kind: 'dataset'; name: string; classification: 'public' | 'internal' | 'restricted'; revision: number; updated_at: Date; owner_subject_id: string }>(
    "UPDATE fundacao.assets SET deleted_at=NULL, deleted_by=NULL, revision=revision+1, updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND kind='dataset' AND trash_root_id IS NULL RETURNING asset_id, kind, name, classification, revision, updated_at, owner_subject_id", [s.tenantId, ws, datasetId, now])).rows[0];
  if (!revived) throw conflict('dataset');
  await syncAssetIndex(s, ws, revived);
  await s.query('DELETE FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, datasetId]);
  await record(s, { principal: identity.principal, operation: 'catalog.table.restore', resource: { kind: 'dataset', id: datasetId, version: `r${revived.revision}` }, decision: 'allowed', policyVersion: 'none', requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}),
    payload: { catalog: name.catalog, schema: name.schema, table: name.table } });
  return { name, datasetId };
}

/**
 * * Automatic definitive deletion: the table deleted more than 30 days ago enters the exclusion ledger (never back) and stands in the queue of physical cleaning. Confidence code (bootstrap),
 * idempotent. Returns the purged datasets.
 */
export async function purgeExpiredDroppedTables(s: TenantSession, ws: string, actor: { principal: ResolvedIdentity['principal']; requestId: string }, now = new Date()): Promise<string[]> {
  const rows = (await s.query<DroppedRow>('SELECT * FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND purged_at IS NULL AND dropped_at<=$3 ORDER BY dataset_id FOR UPDATE', [s.tenantId, ws, cutoff(now)])).rows;
  for (const row of rows) {
    await s.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1,$2,'dataset',$3,'retention') ON CONFLICT DO NOTHING", [s.tenantId, ws, row.dataset_id]);
    await s.query('UPDATE dados.dropped_tables SET purged_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, row.dataset_id, now]);
    await record(s, { principal: actor.principal, operation: 'catalog.table.purge', resource: { kind: 'dataset', id: row.dataset_id }, decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { catalog: row.catalog_name, schema: row.schema_name, table: row.table_name, reason: 'retention' } });
  }
  return rows.map(row => row.dataset_id);
}

/** Who deletes physical snapshots from a purged dataset (Polaris and S3); compatible with PhysicalStore of backup reconciliation. Both idempotents. */
export interface TableCleaner {
  dropTable(dataset: { tenantId: string; workspaceId: string; id: string }): Promise<void>;
  purgeFiles(dataset: { tenantId: string; workspaceId: string; id: string }): Promise<number>;
}

/**
 * * Physical background cleaning of the purged tables: dropTable and files, then `cleaned_at`. A dataset failure (storage out of the air) does not prevent the others and leaves
 * the item in line for the next round. Returns the clean datasets in this round.
 */
export async function drainTableCleanup(s: TenantSession, ws: string, cleaner: TableCleaner, now = new Date(), limit = 8): Promise<string[]> {
  const rows = (await s.query<{ dataset_id: string }>('SELECT dataset_id FROM dados.dropped_tables WHERE tenant_id=$1 AND workspace_id=$2 AND purged_at IS NOT NULL AND cleaned_at IS NULL ORDER BY purged_at LIMIT $3 FOR UPDATE SKIP LOCKED', [s.tenantId, ws, limit])).rows;
  const cleaned: string[] = [];
  for (const { dataset_id } of rows) {
    const dataset = { tenantId: s.tenantId, workspaceId: ws, id: dataset_id };
    try {
      await cleaner.dropTable(dataset);
      await cleaner.purgeFiles(dataset);
    } catch {
      continue;
    }
    await s.query('UPDATE dados.dropped_tables SET cleaned_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, dataset_id, now]);
    cleaned.push(dataset_id);
  }
  return cleaned;
}
