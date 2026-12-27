// Warehouse Federation foreign catalogs (DAT-248, CON-05 and Redshift/Synapse in CON-03).
// POST /v1/foreign-catalogs requires CREATE CATALOG and USE CONNECTION (read and run) on a tested connection.
// Register the confirmed schemas and tables without copying data. Each catalog.schema.table maps to a snapshot-free
// dataset with its own SELECT policy. The SQL editor submits SELECT queries as federated-query runs.
// The database worker executes translated SQL with filter, projection and limit pushdown, a 100,000-row cap
// and a run timeout. Catalog stores results in dados.results for GET /v1/results/{run}. Reject all writes.
// The connection credentials are in the vault and only the worker opens it on the run admission; it never appears in response, audit, error or log (only `passwordId`).
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden, unwrap, beginIdempotent, finishIdempotent, toForeignTable } from '@datacube/catalog';
import type { CatalogService, ForeignTableRow } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { DatabaseSourceTable, ForeignCatalog, ForeignCatalogRequest, ForeignCatalogPage, ForeignTablePage, LogicalColumn, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, currentPolicyVersion, ensureOwnerRead } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { contentDigest, databaseRuntimeRef } from '@datacube/runs';
import type { Outcome, RunsService, SubmitResult } from '@datacube/runs';
import type { FederatedQueries, ForeignTableName, QueriesContext } from '@datacube/queries';
import { signCursor, verifyCursor } from '../../search/src/index.ts';
import { validatedRequest } from './model.ts';
import type { IngestionContext } from './runtime.ts';
import { connectionDestination, databaseConnectionRow, databaseRef, databaseWorkerConfigFor } from './database-service.ts';
import type { DatabaseConnectionRow, DatabaseOperationRow, DatabaseService } from './database-service.ts';
import { ensureDatabaseDefinition, federatedDefinition } from './database-definition.ts';
import { FEDERATED_MAX_ROWS, WRITE_VERBS, parseFederatedSelect, renderFederatedSql, statementVerb } from './federated-sql.ts';

export interface ForeignCatalogOptions {
  catalog: CatalogService;
  runs: RunsService;
  policy: DecideOptions;
  database: DatabaseService;
  now?: () => Date;
}
export interface ForeignCatalogRow {
  workspace_id: string;
  catalog_name: string;
  connection_id: string;
  connection_revision: number;
  discovery_operation_id: string;
  owner_subject_id: string;
  revision: number;
  created_at: Date;
  schemas: string;
  tables: string;
}
type Ctx = IngestionContext;
const NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
/** Datacube Catalog name for an external database identifier: lowercase, digits and `_`; the original is in source_schema/source_table. */
export const unityName = (text: string): string => {
  const base = text.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return (NAME.test(base) ? base : `t_${base}`).slice(0, 63);
};
const readOnly = (): Refusal => new Refusal(403, 'forbidden', [{ field: 'body.sql', reason: 'denied' }], { errorClass: 'unsupported_statement', message: '[FOREIGN_CATALOG_READ_ONLY] Foreign catalogs are read-only: Warehouse Federation does not write to the external database.' });

export async function foreignCatalogRow(s: TenantSession, w: string, name: string): Promise<ForeignCatalogRow | null> {
  // Metastore objects (RLS only by tenant): read from the original workspace without changing the scope of the session.
  return (async () => (await s.query<ForeignCatalogRow>(
    `SELECT f.*, (SELECT count(DISTINCT t.schema_name) FROM dados.foreign_tables t WHERE t.tenant_id=f.tenant_id AND t.workspace_id=f.workspace_id AND t.catalog_name=f.catalog_name) AS schemas,
            (SELECT count(*) FROM dados.foreign_tables t WHERE t.tenant_id=f.tenant_id AND t.workspace_id=f.workspace_id AND t.catalog_name=f.catalog_name) AS tables
       FROM dados.foreign_catalogs f WHERE f.tenant_id=$1 AND f.workspace_id=$2 AND f.catalog_name=$3`, [s.tenantId, w, name])).rows[0] ?? null)();
}

export function createForeignCatalogService(options: ForeignCatalogOptions) {
  const now = options.now ?? (() => new Date()), { catalog, runs, policy, database } = options;
  const view = (s: TenantSession, row: ForeignCatalogRow, connection: DatabaseConnectionRow, displayName = row.catalog_name): ForeignCatalog => assertValid<ForeignCatalog>('ForeignCatalog', {
    ref: databaseRef(s, row.workspace_id, 'foreign-catalog', row.catalog_name, String(row.revision)), name: displayName, connection: databaseRef(s, row.workspace_id, 'database-connection', row.connection_id, String(row.connection_revision)),
    driver: connection.spec.driver, database: connection.spec.database, ownerSubjectId: row.owner_subject_id, schemas: Number(row.schemas), tables: Number(row.tables), revision: row.revision, createdAt: row.created_at.toISOString(),
  });
  /** USE CONNECTION, as in the reference: read and run on the connection (owner has both). */
  async function useConnection(s: TenantSession, i: ResolvedIdentity, connectionId: string, ctx: Ctx): Promise<boolean> {
    for (const operation of ['read', 'execute']) {
      const { decision } = await decideAndAudit(s, i, { resource: databaseRef(s, i.principal.workspaceId, 'connector', connectionId), operation, purpose: i.principal.purpose }, ctx, { ...policy, now });
      if (!decision.allow) return false;
    }
    return true;
  }
  /** The confirmed discovery of the connection (last POST test bem-sucedido of the current revision), such as GET /schemes and /tables. */
  async function discovery(s: TenantSession, w: string, row: DatabaseConnectionRow): Promise<{ operation: string; tables: DatabaseSourceTable[] } | null> {
    const found = (await s.query<DatabaseOperationRow>("SELECT * FROM dados.database_operations WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3 AND connection_revision=$4 AND kind='test' ORDER BY sequence DESC LIMIT 1", [s.tenantId, w, row.connection_id, row.revision])).rows[0];
    if (!found || (await database.operationView(s, w, found)).state !== 'succeeded') return null;
    return { operation: found.operation_id, tables: found.report!.tables as DatabaseSourceTable[] };
  }
  /** The catalogue visible to the person (consumer name, link and policy of the catalog), or Denied. */
  async function visible(s: TenantSession, i: ResolvedIdentity, name: string, ctx: Ctx): Promise<{ row: ForeignCatalogRow; connection: DatabaseConnectionRow; displayName: string } | Denied> {
    const seen = await catalog.getCatalogMetadata(s, i, name, ctx);
    if (seen instanceof Denied) return seen;
    const row = await foreignCatalogRow(s, seen.ref.workspaceId, seen.ref.id);
    if (!row) return hidden();
    const connection = await databaseConnectionRow(s, row.workspace_id, row.connection_id);
    if (!connection) return hidden();
    return { row, connection, displayName: seen.name };
  }
  async function page<T>(s: TenantSession, i: ResolvedIdentity, items: T[], query: { limit?: number; cursor?: string }, resource: string) {
    const limit = query.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema');
    const binding = { t: s.tenantId, w: i.principal.workspaceId, u: i.principal.subjectId, p: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), r: resource, f: '' };
    const offset = query.cursor ? verifyCursor(policy.versionKey, 'workspace-cursor', query.cursor, binding, now().getTime()) : 0;
    return { items: items.slice(offset, offset + limit), nextCursor: items.length > offset + limit ? signCursor(policy.versionKey, 'workspace-cursor', binding, offset + limit, now().getTime() + 600000) : null };
  }

  const service = {
    async create(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: Ctx): Promise<ForeignCatalog | Denied> {
      const body = validatedRequest<ForeignCatalogRequest>('ForeignCatalogRequest', request), p = i.principal, w = p.workspaceId;
      const op = 'foreign-catalog.create', d = digest({ workspaceId: w, body }), started = await beginIdempotent<ForeignCatalog>(s, p.subjectId, op, key, d);
      if (started.replay) { const again = await visible(s, i, started.replay.name, ctx); return again instanceof Denied ? again : view(s, again.row, again.connection, again.displayName); }
      // USE CONNECTION before anything else: connection of another person, another workspace or nonexistent respond the same 404.
      const connection = await databaseConnectionRow(s, w, body.connection);
      if (!connection || !(await useConnection(s, i, body.connection, ctx))) return hidden();
      const found = await discovery(s, w, connection);
      if (!found) throw new Refusal(409, 'invalid_transition', [{ field: 'connection.test', reason: 'required' }], { message: 'Test the connection first: the foreign catalog is built from the confirmed discovery.' });
      if (!found.tables.length) throw new Refusal(422, 'capability_unsupported', [{ field: 'connection', reason: 'unsupported' }], { message: 'The connection discovered no tables.' });
      // Datacube Catalog names for schematics and tables; two objects from the external database that saw the same name is conflict, do not choose silent.
      const schemas = new Map<string, string>(), tables = new Map<string, DatabaseSourceTable>();
      for (const table of found.tables) {
        const schema = unityName(table.schema), tableName = unityName(table.name);
        const priorSchema = schemas.get(schema);
        if (priorSchema !== undefined && priorSchema !== table.schema) throw new Refusal(409, 'revision_conflict', [{ field: 'schema', reason: 'conflict' }], { message: `Schemas "${priorSchema}" and "${table.schema}" would both be named ${schema}.` });
        schemas.set(schema, table.schema);
        const full = `${schema}.${tableName}`;
        if (tables.has(full)) throw new Refusal(409, 'revision_conflict', [{ field: 'table', reason: 'conflict' }], { message: `Two tables would both be named ${full}.` });
        tables.set(full, table);
      }
      // CREATE CATALOG by the usual port (politics, single name in the tenant, index, track).
      const created = await catalog.createCatalog(s, i, { name: body.name }, `${key}:catalog`, ctx);
      if (created instanceof Denied) return created;
      // From here any refusal undoes the entire transaction (no half catalogue): the refusal goes up as Refusal.
      await s.query('INSERT INTO dados.foreign_catalogs(tenant_id,workspace_id,catalog_name,connection_id,connection_revision,discovery_operation_id,owner_subject_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [s.tenantId, w, body.name, body.connection, connection.revision, found.operation, p.subjectId, now()]);
      for (const [schema] of schemas) {
        const made = await catalog.createSchema(s, i, body.name, { name: schema }, `${key}:schema:${schema}`, ctx);
        if (made instanceof Denied) throw made.refusal;
      }
      for (const [full, source] of tables) {
        const [schema, tableName] = full.split('.') as [string, string];
        const asset = await catalog.createAsset(s, i, { parent: null, kind: 'dataset', name: tableName, classification: 'internal' }, `${key}:table:${full}`, { ...ctx, tableSchema: { catalog: body.name, schema } });
        if (asset instanceof Denied) throw asset.refusal;
        const datasetId = asset.ref.id;
        await catalog.registerTable(s, w, { catalog: body.name, schema, table: tableName, datasetId, createdBy: p.subjectId, now: now(), ownershipActor: p, requestId: ctx.requestId });
        await ensureOwnerRead(s, { actor: p, requestId: ctx.requestId }, { workspaceId: w, datasetId, subject: { kind: p.subjectKind, id: p.subjectId }, columns: source.columns.map(c => c.name) });
        await s.query('INSERT INTO dados.foreign_tables(tenant_id,workspace_id,catalog_name,schema_name,table_name,dataset_id,source_schema,source_table,columns,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)',
          [s.tenantId, w, body.name, schema, tableName, datasetId, source.schema, source.name, JSON.stringify(source.columns), now()]);
      }
      await record(s, { principal: p, operation: op, resource: { kind: 'foreign-catalog', id: body.name }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { connection: body.connection, driver: connection.spec.driver, schemas: schemas.size, tables: tables.size } });
      const result = view(s, (await foreignCatalogRow(s, w, body.name))!, connection);
      await finishIdempotent(s, p.subjectId, op, key, d, result);
      return result;
    },
    async get(s: TenantSession, i: ResolvedIdentity, name: string, ctx: Ctx): Promise<ForeignCatalog | Denied> {
      const seen = await visible(s, i, name, ctx);
      return seen instanceof Denied ? seen : view(s, seen.row, seen.connection, seen.displayName);
    },
    async list(s: TenantSession, i: ResolvedIdentity, query: { limit?: number; cursor?: string }, ctx: Ctx): Promise<ForeignCatalogPage> {
      // All foreign catalogs of the tenant (objects of the metastore); each one appears by the same rule of Catalog Explorer (link and policy), by the catalog id.
      const rows = (await s.query<{ catalog_id: string }>('SELECT c.catalog_id FROM dados.foreign_catalogs f JOIN dados.catalogs c ON c.tenant_id=f.tenant_id AND c.workspace_id=f.workspace_id AND c.catalog_name=f.catalog_name WHERE f.tenant_id=$1 ORDER BY c.catalog_name LIMIT 1001', [s.tenantId])).rows;
      if (rows.length > 1000) throw new Refusal(422, 'quota_exceeded');
      const items: ForeignCatalog[] = [];
      for (const row of rows) {
        const seen = await visible(s, i, row.catalog_id, ctx);
        if (!(seen instanceof Denied)) items.push(view(s, seen.row, seen.connection, seen.displayName));
      }
      items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return assertValid<ForeignCatalogPage>('ForeignCatalogPage', await page(s, i, items, query, 'foreign-catalogs'));
    },
    async tables(s: TenantSession, i: ResolvedIdentity, name: string, query: { limit?: number; cursor?: string; schema?: string }, ctx: Ctx): Promise<ForeignTablePage | Denied> {
      const rows = await catalog.foreignTables(s, i, name, query.schema, ctx);
      if (rows instanceof Denied) return rows;
      return assertValid<ForeignTablePage>('ForeignTablePage', await page(s, i, rows.map(row => toForeignTable(s, row)), query, `foreign-tables:${name}:${query.schema ?? ''}`));
    },
    async table(s: TenantSession, i: ResolvedIdentity, name: ForeignTableName, ctx: Ctx) {
      const access = await catalog.foreignTableAccess(s, i, name, ctx);
      return access instanceof Denied ? access : toForeignTable(s, access.row);
    },
    // --- the door of the federated consultation (@datacube/queries) ---
    async lookup(s: TenantSession, i: ResolvedIdentity, name: ForeignTableName, ctx: QueriesContext): Promise<boolean> {
      const seen = await catalog.getCatalogMetadata(s, i, name.catalog, ctx);
      if (seen instanceof Denied) return false;
      return (await catalog.foreignTableRow(s, seen.ref.workspaceId, { ...name, catalog: seen.ref.id })) !== null;
    },
    async access(s: TenantSession, i: ResolvedIdentity, name: ForeignTableName, ctx: QueriesContext): Promise<Denied | null> {
      const access = await catalog.foreignTableAccess(s, i, name, ctx);
      return access instanceof Denied ? access : null;
    },
    async run(s: TenantSession, i: ResolvedIdentity, input: { sql: string; table: ForeignTableName; query: ResourceRef }, key: string, ctx: QueriesContext): Promise<Outcome<SubmitResult>> {
      const p = i.principal, w = p.workspaceId;
      const access = await catalog.foreignTableAccess(s, i, input.table, ctx);
      if (access instanceof Denied) return { ok: false, refusal: access.refusal };
      const row: ForeignTableRow = access.row;
      const verb = statementVerb(input.sql);
      if (WRITE_VERBS.has(verb)) return { ok: false, refusal: readOnly() };
      if (access.decision.rowFilterDigest !== null) return { ok: false, refusal: new Refusal(422, 'capability_unsupported', [{ field: 'body.sql', reason: 'unsupported' }], { errorClass: 'unsupported_statement', message: '[FOREIGN_TABLE_QUERY_UNSUPPORTED] Row filters are not pushed down to foreign tables.' }) };
      // Policy by column, the same rule as the normal engine (storage/src/reader.ts only projects columns allowed before the engine): the hidden column
      // does not exist for the person anywhere in the text (projection, WHERE, ORDER BY, `*`), So no filter on it reaches the external database.
      const allowed = new Set(access.decision.allowedColumns), visibleColumns = row.columns.filter(c => allowed.has(c.name));
      if (!visibleColumns.length) return { ok: false, refusal: new Refusal(403, 'forbidden', [{ field: 'body.sql', reason: 'denied' }]) };
      let plan;
      try { plan = parseFederatedSelect(input.sql, { parts: [input.table.catalog, input.table.schema, input.table.table], columns: visibleColumns }); }
      catch (error) { if (error instanceof Refusal) return { ok: false, refusal: error }; throw error; }
      const fc = await foreignCatalogRow(s, row.workspace_id, row.catalog_name);
      const connection = fc ? await databaseConnectionRow(s, row.workspace_id, fc.connection_id) : null;
      if (!fc || !connection) return { ok: false, refusal: hidden().refusal };
      const destination = connectionDestination(database.options, connection.spec);
      if (!database.options.enabled || !destination) return { ok: false, refusal: new Refusal(503, 'dependency_unavailable') };
      const rendered = renderFederatedSql(plan, { schema: row.source_schema, table: row.source_table }, connection.spec.driver);
      // Snowflake/BigQuery (slice 6): the same base configuration as the worker (account, warehouse, role, type of credentials), never the secret.
      // Teradata (CON-03): without the driver installed by the administrator the query is refused here, with the reason, before any run.
      let base: Record<string, unknown>;
      try { base = databaseWorkerConfigFor(database.options, connection.spec, destination); }
      catch (error) { if (error instanceof Refusal) return { ok: false, refusal: error }; throw error; }
      const config: Record<string, unknown> = { operation: 'query', ...base, sql: rendered.sql, args: rendered.args, columns: plan.columns, maxRows: FEDERATED_MAX_ROWS };
      const content = federatedDefinition(), definition = await ensureDatabaseDefinition(s, p, ctx.requestId, content, 'fcat');
      // Internal port: only the embedded definition, in the name of who has SELECT in the table (checked above); the connection password is not declared in run: the
      // gateway opens in the catalog source workspace at each attempt (secrets.openForAttempt). The pool is still the person's.
      const platformGrant = async (resource: ResourceRef, op: string) => resource.kind === definition.kind && resource.id === definition.id && op === 'execute';
      const admitted = await runs.submit(s, i, { definition, runtime: await databaseRuntimeRef(s, w), inputs: [], parameters: { config: { type: 'string', value: JSON.stringify(config) } }, budget: { cpuMillis: 30000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 10 * 1048576, egressHosts: [], maxCalls: 0 } }, { key: `federated-${key}`, requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}), definitionOwner: 'foreign-catalogs', platformGrant });
      if (!admitted.ok) return admitted;
      if (admitted.value.replay) return admitted;
      const opId = randomUUID();
      const request = { query: input.query, sql: digest(input.sql), table: { workspaceId: row.workspace_id, catalog: row.catalog_name, schema: row.schema_name, table: row.table_name, datasetId: row.dataset_id }, config };
      // The operation lives in the CONEXION workspace (original to the catalogue), as do other operations of the catalogue; from a linked workspace, the recording leaves
      // the scope of identity only after the link and SELECT have been checked (foreignTableAccess) and the run has been admitted to the workspace of the query.
      await withWorkspaceScope(s, row.workspace_id, () => s.query('INSERT INTO dados.database_operations(tenant_id,workspace_id,operation_id,connection_id,connection_revision,kind,request,principal,run_id,definition_digest,dataset_id,stream_key,prior_watermark,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13::jsonb,$14)',
        [s.tenantId, row.workspace_id, opId, connection.connection_id, connection.revision, 'federated-query', JSON.stringify(request), JSON.stringify(p), admitted.value.run.ref.id, contentDigest(content), null, null, null, now()]));
      await record(s, { principal: p, operation: 'foreign-catalog.query.submit', resource: { kind: 'dataset', id: row.dataset_id }, decision: 'allowed', policyVersion: access.decision.policyVersion, requestId: ctx.requestId, payload: { run: admitted.value.run.ref.id, catalog: row.catalog_name, table: `${row.schema_name}.${row.table_name}`, query: input.query.id, sqlDigest: digest(input.sql) } });
      return admitted;
    },
  };
  return service;
}
export type ForeignCatalogService = ReturnType<typeof createForeignCatalogService>;
// The federated door is the service itself (lookup, access, run) for the query module.
export const federatedQueriesOf = (service: ForeignCatalogService): FederatedQueries => service;
export { unwrap };
