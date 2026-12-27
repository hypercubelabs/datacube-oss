// OpenSharing consumer catalogs (DAT-248, CON-06). Use standard rows in dados.catalogs and dados.schemas,
// including workspace bindings, USE CATALOG and USE SCHEMA. Each shared table has a snapshot-free dataset
// in fundacao.assets with SELECT granted through Permissions and a name in dados.table_names.
// Store schemaString columns and the shared schema and table names in dados.open_sharing_tables.
// The API reader downloads files through the egress guard (platform/api/src/open-sharing-catalogs.ts).
import type { TenantSession } from '@datacube/db';
import { assertValid } from '@datacube/contracts-ts';
import type { LogicalColumn, OpenSharingTable, PolicyDecision } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadAsset } from './assets.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, catalogWorkspace, resourceRef } from './runtime.ts';
import { namespaceUseRefusal } from './namespace-use.ts';
import { dataPolicyGuard } from './data-policy-guard.ts';
import { Refusal } from '@datacube/contracts-ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import type { TableName } from './tables.ts';

export interface SharingTableRow {
  catalog_name: string;
  schema_name: string;
  table_name: string;
  dataset_id: string;
  share_schema: string;
  share_table: string;
  columns: LogicalColumn[];
  unsupported_columns: string[];
  created_at: Date;
  /** Filled by the dataset (loadAsset). */
  owner_subject_id: string;
  /** The catalog's source workspace (where the dataset and name live). */
  workspace_id: string;
  provider_id: string;
  share_name: string;
}
export interface SharingTableAccess { row: SharingTableRow; decision: PolicyDecision }

const columns = 't.catalog_name, t.schema_name, t.table_name, t.dataset_id, t.share_schema, t.share_table, t.columns, t.unsupported_columns, t.created_at, t.workspace_id, c.provider_id, c.share_name';
const from = 'dados.open_sharing_tables t JOIN dados.open_sharing_catalogs c ON c.tenant_id = t.tenant_id AND c.workspace_id = t.workspace_id AND c.catalog_name = t.catalog_name';

/** The table line shared by the canonical name (catalogue already solved by the caller), or null. No politics. */
export async function sharingTableRow(session: TenantSession, workspaceId: string, name: TableName): Promise<SharingTableRow | null> {
  return (await session.query<SharingTableRow>(`SELECT ${columns} FROM ${from} WHERE t.tenant_id = $1 AND t.workspace_id = $2 AND t.catalog_name = $3 AND t.schema_name = $4 AND t.table_name = $5`,
    [session.tenantId, workspaceId, name.catalog, name.schema, name.table])).rows[0] ?? null;
}
/** All shared tables in the catalog (optionally from a schema) in order of name. No policy: who lists filters. */
export async function sharingTableRows(session: TenantSession, workspaceId: string, catalog: string, schema?: string): Promise<SharingTableRow[]> {
  return (await session.query<SharingTableRow>(`SELECT ${columns} FROM ${from} WHERE t.tenant_id = $1 AND t.workspace_id = $2 AND t.catalog_name = $3 AND ($4::text IS NULL OR t.schema_name = $4) ORDER BY t.schema_name, t.table_name LIMIT 1001`,
    [session.tenantId, workspaceId, catalog, schema ?? null])).rows;
}
/** Was the catalog (in the original workspace) created on a OpenSharing share? */
export async function isSharingCatalog(session: TenantSession, workspaceId: string, catalog: string): Promise<boolean> {
  return (await session.query('SELECT 1 FROM dados.open_sharing_catalogs WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3', [session.tenantId, workspaceId, catalog])).rowCount === 1;
}
export const toSharingTable = (session: TenantSession, row: SharingTableRow): OpenSharingTable => assertValid<OpenSharingTable>('OpenSharingTable', {
  catalog: row.catalog_name, schema: row.schema_name, name: row.table_name, dataset: resourceRef(session, row.workspace_id, 'dataset', row.dataset_id, '1'),
  share: row.share_name, shareSchema: row.share_schema, shareTable: row.share_table, columns: row.columns, unsupportedColumns: row.unsupported_columns, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(),
});
/**
 * * SELECT in the shared table, as in Datacube Catalog: `read` in its dataset (direct, schema or catalog, or owner) plus USE CATALOG and USE SCHEMA. Denied
 * and nonexistent respond equal (404); with SELECT and without USE, the 403 that says the privilege that is missing.
 */
export async function sharingTableAccess(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<SharingTableAccess | Denied> {
  const workspaceId = catalogWorkspace(identity, context);
  const row = await sharingTableRow(session, workspaceId, name);
  if (!row) return hidden();
  const asset = await loadAsset(session, workspaceId, row.dataset_id);
  if (!asset || asset.kind !== 'dataset') return hidden();
  row.owner_subject_id = asset.owner_subject_id;
  const decision = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', row.dataset_id), 'read', context);
  if (decision instanceof Denied) return decision;
  const use = await namespaceUseRefusal(rt, session, identity, name, context);
  if (use) return use;
  // Fail closed when a row filter, direct or function-based column mask, or dados/ABAC policy applies.
  // The provider sends whole Parquet files. Return 422 until shared reads can enforce these controls.
  const governed = (message: string) => new Denied(422, 'capability_unsupported', [{ field: 'table', reason: 'unsupported' }], { errorClass: 'unsupported_statement', message: '[SHARED_TABLE_GOVERNANCE_UNSUPPORTED] ' + message });
  if (decision.rowFilterDigest !== null) return governed('Row filters are not applied to shared tables yet; remove the filter from this table to read it.');
  let guard;
  try { guard = await dataPolicyGuard({ policy: rt.policy, functions: rt.sqlFunctions }, session, identity, row.dataset_id, { schemaVersion: 'v1', columns: row.columns }, workspaceId); }
  catch (error) { if (error instanceof Refusal && error.status < 500 && error.status !== 429) return governed('The data policies of this table could not be evaluated for a shared table.'); throw error; }
  if (guard.restricted || guard.maskedColumns.size || guard.applied.length) return governed('Column masks and data policies are not applied to shared tables yet; remove them from this table to read it.');
  return { row, decision };
}
/** Visible lines from a shared catalog to the person (each table by policy itself), in the order of name. */
export async function visibleSharingTables(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, catalog: string, schema: string | undefined, context: CatalogContext): Promise<SharingTableRow[]> {
  const workspaceId = catalogWorkspace(identity, context);
  const visible: SharingTableRow[] = [];
  for (const row of await sharingTableRows(session, workspaceId, catalog, schema)) {
    const asset = await loadAsset(session, workspaceId, row.dataset_id);
    if (!asset || asset.kind !== 'dataset') continue;
    if ((await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', row.dataset_id), 'read', context)) instanceof Denied) continue;
    visible.push({ ...row, owner_subject_id: asset.owner_subject_id });
  }
  return visible;
}
