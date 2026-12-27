// Warehouse Federation foreign tables (DAT-248, CON-05). Use standard rows in dados.catalogs and dados.schemas
// with workspace bindings, USE CATALOG and USE SCHEMA. Each table has a dataset without a snapshot in fundacao.assets.
// Grant SELECT on the dataset through Permissions. Store its name in dados.table_names and the discovered columns
// and external schema.table in dados.foreign_tables. Read metastore objects in the catalog's source workspace.
// The federated query worker reads rows (platform/ingestion/src/foreign-catalog-service.ts).
import type { TenantSession } from '@datacube/db';
import { assertValid } from '@datacube/contracts-ts';
import type { ForeignTable, LogicalColumn, PolicyDecision } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadAsset } from './assets.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, catalogWorkspace, resourceRef } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { namespaceUseRefusal } from './namespace-use.ts';
import type { TableName } from './tables.ts';

export interface ForeignTableRow {
  catalog_name: string;
  /** Filled by the dataset (loadAsset). */
  schema_name: string;
  table_name: string;
  dataset_id: string;
  source_schema: string;
  source_table: string;
  columns: LogicalColumn[];
  created_at: Date;
  owner_subject_id: string;
  /** The catalog's source workspace (where the dataset and name live). */
  workspace_id: string;
}

export interface ForeignTableAccess {
  row: ForeignTableRow;
  decision: PolicyDecision;
}

const columns = 'f.catalog_name, f.schema_name, f.table_name, f.dataset_id, f.source_schema, f.source_table, f.columns, f.created_at, f.workspace_id';
// Dataset Vivacity (fundacao.assets is workspace-local): checked by loadAsset, which reads the requested source workspace; here only the metastore table.
const live = '';

/** The line of the foreign table by the canonical name (catalogue already solved by the caller), or null. No politics. */
export async function foreignTableRow(session: TenantSession, workspaceId: string, name: TableName): Promise<ForeignTableRow | null> {
  return (await session.query<ForeignTableRow>(
    `SELECT ${columns} FROM dados.foreign_tables f ${live} WHERE f.tenant_id = $1 AND f.workspace_id = $2 AND f.catalog_name = $3 AND f.schema_name = $4 AND f.table_name = $5`,
    [session.tenantId, workspaceId, name.catalog, name.schema, name.table])).rows[0] ?? null;
}

/** All foreign tables in the catalog (optionally from a schema) in order of name. No policy: who lists filters. */
export async function foreignTableRows(session: TenantSession, workspaceId: string, catalog: string, schema?: string): Promise<ForeignTableRow[]> {
  return (await session.query<ForeignTableRow>(
    `SELECT ${columns} FROM dados.foreign_tables f ${live} WHERE f.tenant_id = $1 AND f.workspace_id = $2 AND f.catalog_name = $3 AND ($4::text IS NULL OR f.schema_name = $4) ORDER BY f.schema_name, f.table_name LIMIT 1001`,
    [session.tenantId, workspaceId, catalog, schema ?? null])).rows;
}

/** Is the catalog (in the original workspace) a foreign catalog? */
export async function isForeignCatalog(session: TenantSession, workspaceId: string, catalog: string): Promise<boolean> {
  return (await session.query('SELECT 1 FROM dados.foreign_catalogs WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3', [session.tenantId, workspaceId, catalog])).rowCount === 1;
}

export const toForeignTable = (session: TenantSession, row: ForeignTableRow): ForeignTable => assertValid<ForeignTable>('ForeignTable', {
  catalog: row.catalog_name, schema: row.schema_name, name: row.table_name, dataset: resourceRef(session, row.workspace_id, 'dataset', row.dataset_id, '1'),
  sourceSchema: row.source_schema, sourceTable: row.source_table, columns: row.columns, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(),
});

/**
 * * SELECT in the foreign table, as in Datacube Catalog: `read` in its dataset (direct, schema or catalog, or owner) plus USE CATALOG and USE SCHEMA.
 * Denied and nonexistent respond equal (404); with SELECT and without USE, the 403 that says the privilege that is missing.
 */
export async function foreignTableAccess(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<ForeignTableAccess | Denied> {
  const workspaceId = catalogWorkspace(identity, context);
  const row = await foreignTableRow(session, workspaceId, name);
  if (!row) return hidden();
  const asset = await loadAsset(session, workspaceId, row.dataset_id);
  if (!asset || asset.kind !== 'dataset') return hidden();
  row.owner_subject_id = asset.owner_subject_id;
  const decision = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', row.dataset_id), 'read', context);
  if (decision instanceof Denied) return decision;
  const use = await namespaceUseRefusal(rt, session, identity, name, context);
  if (use) return use;
  return { row, decision };
}

/** Visible lines from a foreign catalogue to the person (each table by policy itself), in the order of name. */
export async function visibleForeignTables(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, catalog: string, schema: string | undefined, context: CatalogContext): Promise<ForeignTableRow[]> {
  const workspaceId = catalogWorkspace(identity, context);
  const rows = await foreignTableRows(session, workspaceId, catalog, schema);
  const visible: ForeignTableRow[] = [];
  for (const row of rows) {
    const asset = await loadAsset(session, workspaceId, row.dataset_id);
    if (!asset || asset.kind !== 'dataset') continue;
    if ((await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', row.dataset_id), 'read', context)) instanceof Denied) continue;
    visible.push({ ...row, owner_subject_id: asset.owner_subject_id });
  }
  return visible;
}
