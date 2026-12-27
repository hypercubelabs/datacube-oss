// Delete an empty workspace (DAT-248, ADR-28, slice 5a). Empty workspaces contain only records seeded by
// `provisionWorkspace` and `PUT admins/{me}` plus the telemetry and derived records listed below.
// Check every workspace_id table in platform/db/workspace-scoped-tables.json and pg_catalog, including new tables.
// Check other workspace references and tables linked to the workspace catalog as well. Any row in a table without
// a seed predicate blocks deletion. If the application role cannot read a table, block deletion and explain why.
// The application role lacks DELETE on account and metastore tables. The SECURITY DEFINER function
// `fundacao.purge_empty_workspace` (dados/0083) rechecks partially seeded tables and removes only matching rows.
// The session already targets the workspace via RLS and app.identity_workspace. Queries also filter by ID.
import { Refusal } from '@datacube/contracts-ts';
import { workspaceScopedTables } from '@datacube/db';
import type { TenantSession } from '@datacube/db';
import { defaultCatalog, defaultSchema } from '@datacube/catalog';
import { sharedUsersPolicyId, usersGroup } from '@datacube/installation';
import { installerSubject } from '@datacube/runs';

/** Audit is account (tenant-wide): the trail of creation and exclusion remains. */
const auditTable = 'fundacao.audit';

/**
 * Identify policies seeded during provisioning using the same predicates as the purge function (dados/0083).
 * Include admin policies (`installation-admin-<kind>`), each administrator's Home folder (`ws-home-<hash>`),
 * Shared, default grants for the users group on workspace and workspace.default (`share-<hash>`), and built-in pools.
 * Keep the predicates in sync so the function deletes exactly the policies the server accepts.
 */
export const seededPolicies = `(policy_id LIKE 'installation-admin-%' AND subject_kind = 'group' AND subject_id = 'admin')
  OR (policy_id LIKE 'ws-home-%' AND resource_kind = 'folder')
  OR (policy_id = '${sharedUsersPolicyId}' AND resource_kind = 'folder')
  OR (policy_id LIKE 'share-%' AND subject_kind = 'group' AND subject_id = '${usersGroup}' AND resource_kind IN ('catalog', 'schema') AND resource_id IN ('${defaultCatalog}', '${defaultCatalog}.${defaultSchema}'))
  OR (policy_id LIKE 'users-use-pool-%' AND subject_kind = 'group' AND subject_id = '${usersGroup}' AND resource_kind = 'compute_pool')
  OR (policy_id LIKE 'owner-read-pool-%' AND subject_kind = 'service' AND subject_id = '${installerSubject}' AND resource_kind = 'compute_pool')`;

/**
 * SQL predicates identify seeded rows in each table ($1 = workspace_id). Any other row counts as content.
 * The purge function (dados/0083) uses these same predicates and tables.
 */
export const seededTables: ReadonlyArray<{ table: string; where: string; why: string }> = [
  { table: 'fundacao.policies', where: seededPolicies, why: 'políticas administrativas (installation-admin-<kind>), da Home de cada administrador (ws-home-<hash>), de Shared e os privilégios padrão do catálogo workspace (share-<hash>), em todas as versões' },
  { table: 'fundacao.assets', where: "kind = 'folder' AND workspace_role IS NOT NULL", why: 'pastas de sistema: root, Users, Shared, Groups, Repos e a Home/Drafts/Repos de cada administrador; nenhum arquivo' },
  { table: 'fundacao.memberships', where: 'TRUE', why: 'memberships do workspace (administradores atribuídos e quem mais entrou), não são conteúdo' },
  { table: 'fundacao.workspace_groups', where: "group_id IN ('admin', 'users')", why: 'grupos padrão' },
  { table: 'dados.catalog_aliases', where: `alias = '${defaultCatalog}'`, why: 'alias do catálogo workspace' },
  { table: 'dados.schemas', where: `catalog_name = '${defaultCatalog}' AND schema_name = '${defaultSchema}'`, why: 'schema default do catálogo workspace' },
  { table: 'dados.catalogs', where: `catalog_name = '${defaultCatalog}'`, why: 'catálogo workspace' },
  // Factory computing (seedWorkspaceCompute, DAT-290). Pool created by a person and any run remains content.
  { table: 'fundacao.compute_pools', where: `coalesce(created_by, '') = '${installerSubject}' AND coalesce(created_by_kind, '') = 'service'`, why: 'pools de fábrica' },
  { table: 'fundacao.runtime_versions', where: 'TRUE', why: 'catálogo de runtimes, só o instalador registra' },
  { table: 'fundacao.artifacts', where: "kind = 'runtime' OR artifact_id LIKE 'ingest-validate-%'", why: 'runtimes e a definição de validação da ingestão' },
  { table: 'fundacao.engines', where: 'TRUE', why: 'motores, só o instalador registra' },
  { table: 'fundacao.workspace_settings', where: 'TRUE', why: 'settings do workspace' },
  { table: 'fundacao.workspaces', where: 'TRUE', why: 'o registro' },
];

/** Telemetry and derivatives: do not count as content, but disappear together (also by purging function). */
export const purgedWithoutCheck: ReadonlyArray<{ table: string; why: string }> = [
  { table: 'fundacao.user_activity', why: 'telemetria: recentes e favoritos de cada pessoa no workspace' },
  { table: 'fundacao.search_index', why: 'índice de busca derivado dos itens (pastas de sistema, catálogo e schema semeados)' },
];

/** Binding of the workspace catalog to its own workspace. dados.catalog_workspace_bindings uses catalog_id and consumer_workspace_id instead of workspace_id. */
const bindingsTable = 'dados.catalog_workspace_bindings';
const ownCatalogs = `SELECT catalog_id FROM dados.catalogs WHERE tenant_id = $2 AND workspace_id = $1`;
const seededBinding = `consumer_workspace_id = $1 AND catalog_id IN (${ownCatalogs} AND catalog_name = '${defaultCatalog}')`;
/** Exact SQL Parameters (PostgreSQL refuses parameter provided and unused). */
const params = (sql: string, workspaceId: string, second: unknown): unknown[] => (sql.includes('$2') ? [workspaceId, second] : [workspaceId]);
/** Refusal of purging function (SQLSTATE 22023: line outside the set sown in a partial table) turns 409, never 5xx. */
const purgeRefusal = (error: unknown): error is { code: string; message: string } => typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '22023';

/** Columns that point to a workspace without calling themselves workspace_id and that are NOT content of the deleted workspace. */
const ignoredWorkspaceColumns: ReadonlyArray<string> = [
  'fundacao.assets.workspace_role',            // folder role, not an id
  'fundacao.browser_sessions.active_workspace', // Session choice: falls alone in the next request (rule #776)
  'fundacao.local_accounts.last_workspace',     // last used: cleared by deletion
];

const tablePattern = /^[a-z_]+\.[a-z0-9_]+$/;
const ident = (name: string): string => { if (!tablePattern.test(name)) throw new Error(`table name out of default: ${name}`); return name; };
const columnPattern = /^[a-z_][a-z0-9_]*$/;
const column = (name: string): string => { if (!columnPattern.test(name)) throw new Error(`column name out of default: ${name}`); return name; };

/** Tables with column workspace_id according to pg_catalog (see everything, without depending on privilege), added to the inventory. */
async function allWorkspaceTables(s: TenantSession): Promise<string[]> {
  const { rows } = await s.query<{ t: string }>(
    `SELECT n.nspname || '.' || c.relname AS t FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE a.attname = 'workspace_id' AND NOT a.attisdropped AND c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')`);
  return [...new Set([...workspaceScopedTables().map(e => e.table), ...rows.map(r => r.t)])].sort((a, b) => a.localeCompare(b, 'en'));
}

/** Text columns whose name contains "workspace" (less than workspace_id) and tables with catalog_id without workspace_id. */
async function otherReferences(s: TenantSession): Promise<{ columns: Array<{ table: string; col: string }>; byCatalog: string[] }> {
  const { rows } = await s.query<{ t: string; col: string }>(
    `SELECT n.nspname || '.' || c.relname AS t, a.attname AS col FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_type y ON y.oid = a.atttypid LEFT JOIN pg_type b ON b.oid = y.typbasetype
      WHERE a.attname ~ 'workspace' AND a.attname <> 'workspace_id' AND NOT a.attisdropped AND c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND (y.typname IN ('text', 'varchar') OR b.typname IN ('text', 'varchar'))
      ORDER BY 1, 2`);
  const columns = rows.filter(r => !ignoredWorkspaceColumns.includes(`${r.t}.${r.col}`)).map(r => ({ table: r.t, col: r.col }));
  const cat = await s.query<{ t: string }>(
    `SELECT n.nspname || '.' || c.relname AS t FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE a.attname = 'catalog_id' AND NOT a.attisdropped AND c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND NOT EXISTS (SELECT 1 FROM pg_attribute w WHERE w.attrelid = c.oid AND w.attname = 'workspace_id' AND NOT w.attisdropped)
      ORDER BY 1`);
  return { columns, byCatalog: cat.rows.map(r => r.t) };
}

/** Can you read the column? No reading proof is empty: the table counts as contents (fail closed), without aborting the transaction. */
async function readable(s: TenantSession, table: string, col: string): Promise<boolean> {
  return (await s.query<{ ok: boolean }>('SELECT has_column_privilege($1::regclass, $2::text, $3::text) AS ok', [table, col, 'SELECT'])).rows[0]!.ok;
}

export interface WorkspaceContent { table: string; reason: 'has_rows' | 'unreadable' }

/**
 * * Tables with workspace content (outside the sown set and telemetry), in order of name. Empty = can exclude.
 * Table that the application role cannot read enters as `unreadable`: without empty proof there is no exclusion.
 */
export async function findWorkspaceContent(s: TenantSession, workspaceId: string): Promise<WorkspaceContent[]> {
  const skip = new Set([auditTable, ...purgedWithoutCheck.map(p => p.table)]);
  const seeded = new Map(seededTables.map(t => [t.table, t.where]));
  const found = new Map<string, WorkspaceContent['reason']>();
  const note = (table: string, reason: WorkspaceContent['reason']) => { if (!found.has(table)) found.set(table, reason); };
  for (const table of await allWorkspaceTables(s)) {
    if (skip.has(table)) continue;
    if (!(await readable(s, ident(table), 'workspace_id'))) { note(table, 'unreadable'); continue; }
    const where = seeded.get(table);
    const sql = where
      ? `SELECT 1 FROM ${ident(table)} WHERE workspace_id = $1 AND NOT (${where}) LIMIT 1`
      : `SELECT 1 FROM ${ident(table)} WHERE workspace_id = $1 LIMIT 1`;
    if ((await s.query(sql, [workspaceId])).rowCount) note(table, 'has_rows');
  }
  const other = await otherReferences(s);
  for (const { table, col } of other.columns) {
    if (!(await readable(s, ident(table), column(col)))) { note(table, 'unreadable'); continue; }
    const sql = table === bindingsTable && col === 'consumer_workspace_id'
      ? `SELECT 1 FROM ${ident(table)} WHERE ${column(col)} = $1 AND NOT (${seededBinding}) LIMIT 1`
      : `SELECT 1 FROM ${ident(table)} WHERE ${column(col)} = $1 LIMIT 1`;
    if ((await s.query(sql, params(sql, workspaceId, s.tenantId))).rowCount) note(table, 'has_rows');
  }
  for (const table of other.byCatalog) {
    if (!(await readable(s, ident(table), 'catalog_id'))) { note(table, 'unreadable'); continue; }
    const sql = table === bindingsTable
      ? `SELECT 1 FROM ${ident(table)} WHERE catalog_id IN (${ownCatalogs}) AND NOT (${seededBinding}) LIMIT 1`
      : `SELECT 1 FROM ${ident(table)} WHERE catalog_id IN (${ownCatalogs}) LIMIT 1`;
    if ((await s.query(sql, [workspaceId, s.tenantId])).rowCount) note(table, 'has_rows');
  }
  return [...found].map(([table, reason]) => ({ table, reason })).sort((a, b) => a.table.localeCompare(b.table, 'en'));
}

/** 409 workspace_not_empty with up to 20 tables in details and, in the message, the reason for each. */
export function notEmpty(content: WorkspaceContent[]): Refusal {
  const unreadable = content.filter(c => c.reason === 'unreadable').map(c => c.table);
  const message = unreadable.length
    ? `The workspace could not be proven empty: the application role cannot read ${unreadable.join(', ')}. Only an empty workspace can be deleted.`
    : 'The workspace has content. Only an empty workspace can be deleted.';
  return new Refusal(409, 'workspace_not_empty', content.slice(0, 20).map(c => ({ field: c.table, reason: 'has_rows' as const })), { message });
}

/**
 * * Deletes the sown set, telemetry and binding from the workspace catalog by function `fundacao.purge_empty_workspace`; then proves that
 * no table (less audit) guard workspace line, either by another column or by the catalog. Left = error, and the entire transaction
 * returns. Only call after empty `findWorkspaceContent`, in the same transaction and with the workspace creation lock.
 */
export async function purgeSeededWorkspace(s: TenantSession, workspaceId: string): Promise<number> {
  let purged: number;
  try {
    purged = (await s.query<{ n: number }>('SELECT fundacao.purge_empty_workspace($1, $2) AS n', [s.tenantId, workspaceId])).rows[0]!.n;
  } catch (error) {
    if (purgeRefusal(error)) throw new Refusal(409, 'workspace_not_empty', [], { message: `The workspace could not be purged: ${error.message}` });
    throw error;
  }
  const left: string[] = [];
  for (const table of await allWorkspaceTables(s)) {
    if (table === auditTable) continue;
    if ((await s.query(`SELECT 1 FROM ${ident(table)} WHERE workspace_id = $1 LIMIT 1`, [workspaceId])).rowCount) left.push(table);
  }
  const other = await otherReferences(s);
  for (const { table, col } of other.columns) if ((await s.query(`SELECT 1 FROM ${ident(table)} WHERE ${column(col)} = $1 LIMIT 1`, [workspaceId])).rowCount) left.push(`${table}.${col}`);
  for (const table of other.byCatalog) if ((await s.query(`SELECT 1 FROM ${ident(table)} WHERE catalog_id IN (${ownCatalogs}) LIMIT 1`, [workspaceId, s.tenantId])).rowCount) left.push(table);
  if (left.length) throw new Error(`${workspaceId} workspace deletion left left in: ${left.join(', ')}`);
  return purged;
}
