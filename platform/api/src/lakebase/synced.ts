// Datacube Database snapshot sync (DAT-248, CAT-16). Copy a catalog table into a PostgreSQL project or branch.
// The API reads pages via tableAccess, an engine run and readResult. Revalidate the creator's identity, permissions,
// policies and columns on each run. Reject row filters, masks or denied columns. Denied reads return source_access_denied.
// Use SET ROLE inside the transaction to write as <physical>_sync, the NOLOGIN owner of the sync schema.
// The project owner and users receive only SELECT. Privileges and a trigger block INSERT, UPDATE and DELETE.
// Load <table>__new, add the primary key, swap names and drop the old table in one transaction.
// The scheduler handles initial loads and Sync now in the background. The route responds with 202.
import { createHash, randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, Denied, finishIdempotent } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema, SyncedTable, SyncedTableCreateRequest, SyncedTablePage, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import type { RunsService } from '@datacube/runs';
import { executionIdentity, SYNC_INPUT_MAX_BYTES, SYNC_INPUT_MAX_ROWS } from '@datacube/runs';
import type { Database } from '@datacube/db';
import { RowRefusal, SyncLockTimeout } from './host.ts';
import type { LakebaseHost, SyncColumn, SyncWriter } from './host.ts';
import { KIND, lakebaseProjectAccess } from './projects.ts';

type Ctx = { requestId: string };
/**
 * Sync HONESTO limit: each SQL run loads the entire source table as input (a WHERE or LIMIT does not reduce that), and the dispatcher gives the Synced table runs a fixed
 * and own roof (platform/runs/src/synced-input.ts). The table larger than this is not read by the engine, so that's the limit of sync. Datacube Database (256 MiB) is checked to the part.
 */
export const SYNC_MAX_ROWS = SYNC_INPUT_MAX_ROWS;
export const SYNC_MAX_BYTES = SYNC_INPUT_MAX_BYTES;
/** What a engine reading delivers (Catalog result: 100.000 lines and 100 MiB). Each page of sync fits in the accepted budget, within these ceilings. */
export const ENGINE_MAX_ROWS = 100_000;
export const ENGINE_MAX_BYTES = 100 * 1024 ** 2;
const LEASE_MINUTES = 45;
/** Storage of the Datacube Database Postgres (256 MiB); the table, the old one and the rest of the database need to fit. */
export const LAKEBASE_STORAGE_BYTES = 256 * 1024 ** 2;
const PAGE_ROWS = 1000;            // authorised reader roof (maxResultLimit)
const BATCH_ROWS = 5000;           // lines by INSERT in Postgres
const BATCH_BYTES = 8 * 1024 ** 2; // a lot in memory, well below 64 MiB
const RUN_TIMEOUT_MS = 15 * 60_000;     // a page (an engine run)
const LOAD_DEADLINE_MS = 60 * 60_000;   // the entire sync; the vacancy (45 min) is renewed at each page, so only the locked load expires
const PAGE_ATTEMPTS = 4;                // the page that the engine does not deliver is redone with fewer lines
const POLL_MS = 250;
const OPEN_STATES = ['PROVISIONING', 'SYNCING'];

interface Row {
  synced_table_id: string; project_id: string; branch_id: string | null; catalog_name: string; schema_name: string; table_name: string; dataset_id: string;
  source_columns: Array<Pick<LogicalColumn, 'name' | 'type' | 'precision' | 'scale'>>; source_snapshot: { snapshotId: string } | null;
  target_schema: string; target_table: string; primary_key: string[]; mode: 'SNAPSHOT'; created_by: string; created_by_kind: 'human' | 'service'; created_purpose: string;
  created_at: Date; state: SyncedTable['state']; message: string | null; run_id: string | null; run_started_at: Date | null; last_synced_at: Date | null;
  loading_since: Date | null; rows_synced: string | null; bytes_synced: string | null; updated_at: Date; revision: number; workspace_id: string;
}

/** Source reading by engine: Starts run `SELECT colunas FROM tabela` in snapshot and consults state. Separated for tests to inject a fake engine. */
export interface SyncedSource {
  /** Bytes that a reading delivers in this installation (engine output ceiling). Absent: ENGINE_MAX_BYTES. */
  maxBytes?: number;
  /**
   * Start reading. With `page`, read a page per key (keyset): lines with key >= `after` (or from the beginning, if `after` is null) in the order of the key, at most those
   * that fit in the accepted budget (rowBytes estimates the size of a line). All pages read the same `snapshot`. Without `page`, read the entire table.
   */
  start(s: TenantSession, i: ResolvedIdentity, input: { datasetId: string; snapshot: import('@datacube/contracts-ts').SnapshotRef; columns: string[]; page?: SyncPage }, ctx: Ctx): Promise<string>;
  state(s: TenantSession, i: ResolvedIdentity, runId: string, ctx: Ctx): Promise<'running' | 'succeeded' | 'failed'>;
  /** Why a run failed, in clear language: the entry did not fit into the engine job or was denied (definitive), the output passed from the budget (the page is redone smaller) or other reason (also remade smaller). */
  /** Lines that a page requested with this line size can bring in the accepted budget: fewer lines than that = the table has finished (one page only, fits into an output). */
  pageRows?(rowBytes: number): number;
  failure?(s: TenantSession, i: ResolvedIdentity, runId: string, ctx: Ctx): Promise<{ kind: 'input' | 'denied' | 'output' | 'other'; message: string } | null>;
}
/**
 * Reading budgets, from the largest to the smallest. The ceiling of an execution is the smallest between the installation (RunsConfig.budgetCeiling) and compute pool that
 * admits it (checkBudget): the standard SQL pool accepts 256 MiB, 120 s, 60 000 ms CPU and 1 MiB output, well below the roof of the installation. Therefore the first is the largest
 * that the installation accepts and the last is that of Preview/Sample Data, which fits in any pool; reading descends the ladder when admission refuses the budget.
 */
type BudgetCeiling = { cpuMillis: number; memoryBytes: number; timeoutSeconds: number; inputBytes: number; outputBytes: number };
const MiB = 1024 ** 2;
export function syncBudgets(ceiling: BudgetCeiling) {
  const make = (cpuMillis: number, memoryBytes: number, timeoutSeconds: number, outputBytes: number) => ({
    cpuMillis: Math.min(cpuMillis, ceiling.cpuMillis), memoryBytes: Math.min(memoryBytes, ceiling.memoryBytes), timeoutSeconds: Math.min(timeoutSeconds, ceiling.timeoutSeconds),
    inputBytes: Math.min(MiB, ceiling.inputBytes), outputBytes: Math.min(outputBytes, ceiling.outputBytes, ENGINE_MAX_BYTES), egressHosts: [] as string[], maxCalls: 0,
  });
  const ladder = [make(300_000, 1024 * MiB, 600, ENGINE_MAX_BYTES), make(60_000, 256 * MiB, 120, 16 * MiB), make(30_000, 256 * MiB, 60, MiB)];
  return ladder.filter((b, n) => ladder.findIndex(o => JSON.stringify(o) === JSON.stringify(b)) === n);
}
export interface SyncPage { keys: Array<Pick<LogicalColumn, 'name' | 'type' | 'precision' | 'scale'>>; after: string[] | null; rowBytes: number }
/** Key types that key pagination can compare in the engine (key goes as type parameter). Other types: table is read in one run. */
export const keysetType = (column: Pick<LogicalColumn, 'type' | 'precision' | 'scale'>) => ['integer', 'string', 'date'].includes(String(column.type)) || (column.type === 'decimal' && column.precision !== undefined && column.scale !== undefined);
/** One page lines: half of the output budget divided by the estimated line size (the engine result also loads the type of each cell). */
export const pageLimit = (outputBytes: number, rowBytes: number) => Math.max(50, Math.min(ENGINE_MAX_ROWS, Math.floor(outputBytes / 2 / Math.max(1, rowBytes))));
const isBudgetRefusal = (error: Refusal) => error.status === 429 && error.details.some(d => d.field.startsWith('body.budget'));
export function engineSource(deps: { queries: QueriesService; runs: Pick<RunsService, 'getRun' | 'config'> }): SyncedSource {
  const ladder = syncBudgets(deps.runs.config.budgetCeiling);
  let current = ladder[0]!;
  return {
    /** Bytes that a reading delivers: the budget with which the last reading was accepted (or the largest before the first). */
    get maxBytes() { return current.outputBytes; },
    pageRows(rowBytes) { return pageLimit(current.outputBytes, rowBytes); },
    async start(s, i, input, ctx) {
      const ws = i.principal.workspaceId, quote = (n: string) => `"${n.replaceAll('"', '""')}"`, page = input.page;
      // a query saved by (table, person, columns, key, first page or continuation): the `after` key and page size go as execution PARAMETERS, not in text.
      // Thus the N-page sync does not create N queries (the query table is unchangeable and nothing clean).
      const names = page ? [...(page.after ? page.keys.map((_, n) => `k${n}`) : []), 'page_limit'] : [];
      const keys = page?.keys.map(k => quote(k.name)) ?? [];
      const where = page?.after ? ` WHERE ${keys.length > 1 ? `(${keys.join(', ')}) >= (${keys.map((_, n) => `{{k${n}}}`).join(', ')})` : `${keys[0]} >= {{k0}}`}` : '';
      const sql = `SELECT ${input.columns.map(quote).join(', ')} FROM "${input.datasetId}"${page ? `${where} ORDER BY ${keys.map(k => `${k} NULLS FIRST`).join(', ')} LIMIT {{page_limit}}` : ''}`;
      const queryId = `sample-synced-${createHash('sha256').update([ws, input.datasetId, i.principal.subjectId, sql].join('\n')).digest('hex').slice(0, 32)}`;
      if ((await deps.queries.get(s, i, queryId, null, ctx)) instanceof Denied) {
        const schema: LogicalSchema = { schemaVersion: 'v1', columns: names.map(name => {
          const key = page!.keys[Number(name.slice(1))];
          return name === 'page_limit' || !key ? { name, type: 'integer' as const, nullable: false } : { name, type: key.type, nullable: false, ...(key.type === 'decimal' ? { precision: key.precision!, scale: key.scale! } : {}) };
        }) } as LogicalSchema;
        const saved = await deps.queries.save(s, i, { queryId, sql, dialect: 'duckdb', parameters: page ? { schema, schemaDigest: digest(schema) } : null, datasets: [{ ...input.snapshot.resource, version: 'current' }] }, `synced-save:${queryId}`, { ...ctx, internal: true });
        if (saved instanceof Denied) throw saved.refusal;
      }
      let lastRefusal: Refusal | null = null;
      // It starts in the budget that the last reading accepted: what the pool once refused is not tried again at each page.
      for (const budget of ladder.slice(Math.max(0, ladder.indexOf(current)))) {
        const parameters: Record<string, TypedValue> = {};
        if (page) {
          page.after?.forEach((v, n) => { parameters[`k${n}`] = { type: page.keys[n]!.type, value: v } as TypedValue; });
          parameters['page_limit'] = { type: 'integer', value: String(pageLimit(budget.outputBytes, page.rowBytes)) };
        }
        const request = { query: { tenantId: s.tenantId, workspaceId: ws, kind: 'query' as const, id: queryId, version: '1' }, parameters, inputs: [input.snapshot] };
        // Admission (checkBudget) LANCE the budget refusal; the others return in outcome.refusal. The two paths enter here.
        let outcome: Awaited<ReturnType<QueriesService['run']>>;
        try { outcome = await deps.queries.run(s, i, { ...request, budget }, `synced-run:${randomUUID()}`, { ...ctx, internal: true }); }
        catch (error) { if (!(error instanceof Refusal)) throw error; outcome = { ok: false, refusal: error }; }
        if (outcome.ok) { current = budget; return outcome.value.run.ref.id; }
        lastRefusal = outcome.refusal;
        if (!isBudgetRefusal(outcome.refusal)) break;
      }
      throw explainRefusal(lastRefusal!, ladder[ladder.length - 1]!);
    },
    async state(s, i, runId, ctx) {
      const got = await deps.runs.getRun(s, i, runId, ctx);
      if (!got.ok) return 'failed';
      const state = got.value.state as string;
      return state === 'succeeded' ? 'succeeded' : ['failed', 'canceled', 'expired'].includes(state) ? 'failed' : 'running';
    },
    async failure(s, i, runId, ctx) {
      const got = await deps.runs.getRun(s, i, runId, ctx);
      const problem = got.ok ? got.value.failure as { code?: string; details?: Array<{ field?: string }>; message?: string; errorClass?: string } | undefined : undefined;
      if (!problem) return null;
      const onInputs = problem.details?.some(d => d.field === 'run.inputs');
      if (onInputs && problem.code === 'quota_exceeded')
        return { kind: 'input', message: `The source table is larger than the engine can load to read it: one read loads the whole table, and a synced table can have at most ${SYNC_MAX_ROWS.toLocaleString('en-US')} rows and ${SYNC_MAX_BYTES / MiB} MiB in this version.` };
      if (problem.code === 'policy_revoked' || onInputs)
        return { kind: 'denied', message: 'The engine could not read the source table (the input was denied or is no longer available).' };
      if (problem.errorClass === 'result_too_large' || /result is over/i.test(problem.message ?? '')) return { kind: 'output', message: 'A page was larger than the output budget of the engine.' };
      return { kind: 'other', message: `The engine could not read the source table (${problem.code ?? 'failed'}${problem.message ? `: ${problem.message}` : ''}).`.slice(0, 600) };
    },
  };
}

/** Postgres type of a logical column, or the reason for refusal. */
export function pgTypeOf(column: Pick<LogicalColumn, 'name' | 'type' | 'precision' | 'scale'>): string {
  const type = String(column.type).toLowerCase();
  switch (type) {
    case 'integer': case 'tinyint': case 'smallint': case 'int': case 'bigint': case 'long': return 'bigint';
    case 'string': case 'varchar': case 'char': return 'text';
    case 'decimal': return column.precision && column.scale !== undefined ? `numeric(${column.precision},${column.scale})` : 'numeric';
    case 'double': case 'float': return 'double precision';
    case 'boolean': return 'boolean';
    case 'date': return 'date';
    case 'timestamp': case 'timestamp_ntz': return 'timestamptz';
    case 'binary': return 'bytea';
    case 'array': case 'map': case 'struct': case 'json': case 'variant': return 'jsonb';
    default: throw new Refusal(422, 'capability_unsupported', [{ field: 'source', reason: 'denied' }], { message: `The column "${column.name}" has the type ${String(column.type).toUpperCase()}, which cannot be synced to Postgres (GEOGRAPHY and GEOMETRY are not supported).` });
  }
}
function cellText(cell: TypedValue, column: string): string | null {
  const c = cell as { type: string; value: unknown };
  switch (c.type) {
    case 'null': return null;
    case 'boolean': return c.value ? 'true' : 'false';
    case 'binary': return `\\x${Buffer.from(String(c.value), 'base64').toString('hex')}`;
    case 'array': case 'struct': return JSON.stringify(c.value);
    default: {
      if (c.value !== null && typeof c.value === 'object') return JSON.stringify(c.value);
      const text = String(c.value);
      if (text.includes('\u0000')) throw new RowRefusal(422, `The column "${column}" has a NUL byte (0x00) in a value, which PostgreSQL cannot store. Clean the source and sync again.`);
      return text;
    }
  }
}
const sameColumns = (a: Row['source_columns'], b: Row['source_columns']) => a.length === b.length && a.every((c, n) => c.name === b[n]!.name && c.type === b[n]!.type && (c.precision ?? null) === (b[n]!.precision ?? null) && (c.scale ?? null) === (b[n]!.scale ?? null));
const slim = (c: LogicalColumn) => ({ name: c.name, type: c.type, ...(c.precision !== undefined ? { precision: c.precision } : {}), ...(c.scale !== undefined ? { scale: c.scale } : {}) });
const notFound = () => new Refusal(404, 'not_found');
const unsupported = (message: string) => new Refusal(422, 'capability_unsupported', [{ field: 'source', reason: 'denied' }], { message });
/** Refuses copy only when something actually limits reading: line filter, mask in a column of the denied table or column. Inherited policy that does not marry with any column does not count. */
export function copyRefusal(access: { rowFilter: unknown; decision: { allowedColumns: readonly string[] }; schema: { columns: ReadonlyArray<{ name: string }> }; governance?: { digest: string; applied: ReadonlyArray<{ name: string; type: string; columns: string[] }> } }): string | null {
  if (access.rowFilter) return 'This table has a row filter for you. Synced tables of tables with row filters or column masks are not supported in this version.';
  const g = access.governance;
  if (g?.digest === 'conflict') return 'The data policies of this table could not be evaluated, so it cannot be synced.';
  const filter = g?.applied.find(a => a.type === 'row_filter');
  if (filter) return `The policy "${filter.name}" applies a row filter to this table for you. Synced tables of tables with row filters or column masks are not supported in this version.`;
  const mask = g?.applied.find(a => a.type === 'column_mask' && a.columns.length > 0);
  if (mask) return `The column "${mask.columns[0]}" is masked by the policy "${mask.name}" for you. Masked data is never copied to PostgreSQL, so this table cannot be synced in this version.`;
  const allowed = new Set(access.decision.allowedColumns), hidden = access.schema.columns.filter(c => !allowed.has(c.name));
  if (hidden.length) return `You cannot read the column "${hidden[0]!.name}" of this table, and a synced table copies the whole table. Ask for access to all columns.`;
  return null;
}
/** Refusal of engine admission in clear language. Budget quota, full queue and unaccepted profile have the same code; the field says which one was. */
export function explainRefusal(refusal: Refusal, smallest: { outputBytes: number; memoryBytes: number }): Refusal {
  if (refusal.status === 429 || (refusal.status === 422 && refusal.code === 'quota_exceeded')) {
    const field = refusal.details[0]?.field ?? '';
    const message = field.startsWith('body.budget')
      ? `The compute of this installation does not accept even the smallest read (${Math.floor(smallest.memoryBytes / MiB)} MiB of memory, ${Math.floor(smallest.outputBytes / MiB)} MiB of output). Ask the operator to raise the limits of the SQL warehouse.`
      : field === 'compute.capacity' || field === 'profile'
        ? 'The compute of this installation has no capacity for another read right now. Try Sync now again later.'
        : 'The engine has too many reads waiting (queue full or no compute with room). Try Sync now again in a few minutes.';
    return unsupported(message);
  }
  return refusal;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface SyncedOptions {
  host: LakebaseHost | null; catalog: CatalogService | null; source: SyncedSource | null; policy: DecideOptions;
  now?: () => Date; capacityBytes?: number; maxRows?: number; maxBytes?: number;
  /** Test hook: runs after last page is recorded and before switch. */
  beforeFinish?: () => Promise<void>;
  /** Database of Datacube: the load opens its own short transactions outside the scheduler. */
  db?: Database | null;
}

export function createSyncedTables(options: SyncedOptions) {
  const now = options.now ?? (() => new Date());
  // The limit is the engine input ceiling for the sync (SYNC_MAX_*); the space of the Datacube Database the host gives to each batch and before the exchange.
  const capacity = options.capacityBytes ?? LAKEBASE_STORAGE_BYTES, maxRows = Math.min(options.maxRows ?? SYNC_MAX_ROWS, SYNC_MAX_ROWS), limitBytes = () => Math.min(options.maxBytes ?? SYNC_MAX_BYTES, SYNC_MAX_BYTES);
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const audit = async (s: TenantSession, i: ResolvedIdentity, operation: string, projectId: string, ctx: Ctx, payload: Record<string, unknown>) =>
    record(s, { principal: i.principal, operation, resource: { kind: KIND, id: projectId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: ctx.requestId, payload });

  const view = (r: Row, branch: string): SyncedTable => assertValid<SyncedTable>('SyncedTable', {
    id: r.synced_table_id, resourceName: `synced-tables/${r.synced_table_id}`,
    source: { catalog: r.catalog_name, schema: r.schema_name, table: r.table_name, snapshotId: r.source_snapshot?.snapshotId ?? null },
    target: { projectId: r.project_id, branch, schema: r.target_schema, table: r.target_table },
    primaryKey: r.primary_key, mode: r.mode, state: r.state, message: r.message, lastSyncedAt: r.last_synced_at?.toISOString() ?? null,
    rowCount: r.rows_synced, sizeBytes: r.bytes_synced, createdBy: { subjectId: r.created_by }, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision,
  });
  const branchName = async (s: TenantSession, r: Row) => r.branch_id ? (await s.query<{ name: string }>('SELECT name FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4', [s.tenantId, r.workspace_id, r.project_id, r.branch_id])).rows[0]?.name ?? 'production' : 'production';
  async function load(s: TenantSession, i: ResolvedIdentity, id: string, lock = false): Promise<Row> {
    if (!UUID.test(id)) throw notFound();
    const row = (await s.query<Row>(`SELECT * FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws(i), id])).rows[0];
    if (!row) throw notFound();
    return row;
  }
  /** Without reading the project is 404; without the requested operation is 403. */
  async function authorize(s: TenantSession, i: ResolvedIdentity, projectId: string, operation: 'read' | 'write', ctx: Ctx) {
    const access = await lakebaseProjectAccess(s, i, projectId, options.policy, ctx);
    if (!access || !await access('read')) throw notFound();
    if (operation === 'write' && !await access('write')) throw new Refusal(403, 'forbidden');
  }
  const configured = () => {
    if (!options.host) throw new Refusal(503, 'dependency_unavailable', [], { message: 'Datacube Database is not configured in this installation: the operator must connect a PostgreSQL server (DATACUBE_LAKEBASE_ADMIN_URL).' });
    if (!options.catalog || !options.source) throw new Refusal(503, 'dependency_unavailable');
    return { host: options.host, catalog: options.catalog, source: options.source };
  };
  async function destination(s: TenantSession, i: ResolvedIdentity, projectId: string, branch: string | undefined) {
    const project = (await s.query<{ physical: string; state: string; compute_state: string }>('SELECT physical, state, compute_state FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws(i), projectId])).rows[0];
    if (!project) throw notFound();
    if (project.state !== 'ready') throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'denied' }], { message: 'The project is not ready.' });
    if (branch === undefined || branch === 'production') return { physical: project.physical, database: project.physical, branchId: null as string | null, branch: 'production', compute: project.compute_state };
    const b = (await s.query<{ branch_id: string; database: string; state: string; compute_state: string }>('SELECT branch_id, database, state, compute_state FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND name=$4', [s.tenantId, ws(i), projectId, branch])).rows[0];
    if (!b) throw notFound();
    if (b.state !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'branch.state', reason: 'denied' }], { message: `The branch "${branch}" is not ACTIVE.` });
    return { physical: project.physical, database: b.database, branchId: b.branch_id, branch, compute: b.compute_state };
  }

  const service = {
    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Ctx): Promise<SyncedTable> {
      if (!isValid('SyncedTableCreateRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as SyncedTableCreateRequest;
      const { host: _host, catalog } = configured();
      const operation = 'lakebase.synced_table.create', hash = digest({ ws: ws(i), body });
      const started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, operation, key, hash);
      if (started.replay) return service.get(s, i, started.replay.id, ctx);
      await authorize(s, i, body.projectId, 'write', ctx);
      const dest = await destination(s, i, body.projectId, body.branch);
      if (dest.compute !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: `The compute of ${dest.branch === 'production' ? 'the project' : `branch "${dest.branch}"`} is suspended. Start it before creating a synced table.` });
      if (body.mode !== 'SNAPSHOT') throw new Refusal(400, 'invalid_schema', [{ field: 'mode', reason: 'invalid' }]);
      const found = await catalog.tableAccess(s, i, body.source, ctx);
      if (found instanceof Denied) throw found.refusal;
      const { datasetId, access } = found;
      const refusal = copyRefusal(access);
      if (refusal) throw unsupported(refusal);
      const columns = access.schema.columns.map(slim);
      columns.forEach(pgTypeOf); // type refusal without equivalent (GEOGRAPHY, GEOMETRY) before registering
      const names = new Set(columns.map(c => c.name));
      if (new Set(body.primaryKey).size !== body.primaryKey.length || body.primaryKey.some(k => !names.has(k))) throw new Refusal(400, 'invalid_schema', [{ field: 'primaryKey', reason: 'invalid' }], { message: 'The primary key must list distinct columns of the source table.' });
      const nullableKey = access.schema.columns.find(c => body.primaryKey.includes(c.name) && c.nullable);
      if (nullableKey) throw new Refusal(400, 'invalid_schema', [{ field: 'primaryKey', reason: 'invalid' }], { message: `The primary key column "${nullableKey.name}" allows NULL values in the source table. A primary key must be NOT NULL.` });
      if (body.source.table.length > 57) throw unsupported('The table name is too long for a synced table (at most 57 characters).');
      const taken = (await s.query('SELECT 1 FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND coalesce(branch_id, $4::uuid)=coalesce($5::uuid, $4::uuid) AND target_schema=$6 AND target_table=$7',
        [s.tenantId, ws(i), body.projectId, '00000000-0000-0000-0000-000000000000', dest.branchId, body.source.schema, body.source.table])).rowCount;
      if (taken) throw new Refusal(409, 'invalid_transition', [{ field: 'source', reason: 'conflict' }], { message: 'This table is already synced to that destination.' });
      const id = randomUUID();
      const row = (await s.query<Row>(`INSERT INTO dados.lakebase_synced_tables(tenant_id, workspace_id, synced_table_id, project_id, branch_id, catalog_name, schema_name, table_name, dataset_id, source_columns,
          target_schema, target_table, primary_key, mode, created_by, created_by_kind, created_purpose, state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'SNAPSHOT',$14,$15,$16,'PROVISIONING') RETURNING *`,
        [s.tenantId, ws(i), id, body.projectId, dest.branchId, body.source.catalog, body.source.schema, body.source.table, datasetId, JSON.stringify(columns), body.source.schema, body.source.table, body.primaryKey,
          i.principal.subjectId, i.principal.subjectKind, i.principal.purpose])).rows[0]!;
      await audit(s, i, operation, body.projectId, ctx, { syncedTableId: id, source: `${body.source.catalog}.${body.source.schema}.${body.source.table}`, branch: dest.branch, mode: 'SNAPSHOT' });
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { id });
      return view(row, dest.branch);
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<SyncedTable> {
      const row = await load(s, i, id);
      await authorize(s, i, row.project_id, 'read', ctx);
      return view(row, await branchName(s, row));
    },
    async list(s: TenantSession, i: ResolvedIdentity, query: { projectId?: string; catalog?: string; schema?: string; table?: string }, ctx: Ctx): Promise<SyncedTablePage> {
      const bySource = query.catalog !== undefined || query.schema !== undefined || query.table !== undefined;
      if (query.projectId === undefined && !bySource) throw new Refusal(400, 'invalid_schema', [{ field: 'projectId', reason: 'required' }]);
      if (query.projectId !== undefined) { if (!UUID.test(query.projectId)) throw notFound(); await authorize(s, i, query.projectId, 'read', ctx); }
      if (bySource && (!query.catalog || !query.schema || !query.table)) throw new Refusal(400, 'invalid_schema', [{ field: 'table', reason: 'required' }]);
      const rows = (await s.query<Row>(`SELECT * FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR project_id=$3)
        AND ($4::text IS NULL OR (catalog_name=$4 AND schema_name=$5 AND table_name=$6)) ORDER BY created_at DESC, synced_table_id LIMIT 200`,
        [s.tenantId, ws(i), query.projectId ?? null, query.catalog ?? null, query.schema ?? null, query.table ?? null])).rows;
      const items: SyncedTable[] = [], seen = new Map<string, boolean>();
      for (const row of rows) {
        if (!seen.has(row.project_id)) { const access = await lakebaseProjectAccess(s, i, row.project_id, options.policy, ctx); seen.set(row.project_id, !!access && await access('read')); }
        if (seen.get(row.project_id)) items.push(view(row, await branchName(s, row)));
      }
      return assertValid<SyncedTablePage>('SyncedTablePage', { items });
    },
    async syncNow(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Ctx): Promise<SyncedTable> {
      configured();
      const row = await load(s, i, id, true);
      await authorize(s, i, row.project_id, 'write', ctx);
      const operation = 'lakebase.synced_table.sync', hash = digest({ id, revision });
      const started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, operation, key, hash);
      if (started.replay) return view(row, await branchName(s, row));
      if (row.revision !== revision) throw new Refusal(409, 'revision_conflict');
      if (OPEN_STATES.includes(row.state)) throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'denied' }], { message: 'A synchronization is already running. Wait for it to finish.' });
      if (row.state === 'needs_recreate' || row.state === 'source_deleted') throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'denied' }], { message: 'The source table changed or was deleted. Delete this synced table and create it again.' });
      const updated = (await s.query<Row>("UPDATE dados.lakebase_synced_tables SET state='SYNCING', message=NULL, run_id=NULL, run_started_at=NULL, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3 RETURNING *", [s.tenantId, ws(i), id])).rows[0]!;
      await audit(s, i, operation, row.project_id, ctx, { syncedTableId: id });
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { id });
      return view(updated, await branchName(s, updated));
    },
    async remove(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, ctx: Ctx): Promise<void> {
      const { host } = configured();
      const row = await load(s, i, id, false); // without lock: the load in progress needs to be able to record its own state while DELETE waits for it
      await authorize(s, i, row.project_id, 'write', ctx);
      if (row.revision !== revision) throw new Refusal(409, 'revision_conflict');
      const dest = await destination(s, i, row.project_id, row.branch_id ? await branchName(s, row) : undefined);
      if (dest.compute !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: 'The compute is suspended. Start it before deleting the synced table, so the Postgres table can be dropped too.' });
      // Cancellation: the load mark (run_id) is deleted in a transaction itself already confirmed (and the vacancy postponed, so the scheduler does not restart the load). The load notices
      // on the next page (or before the change, under the log lock), discards the __new and releases the Postgres; the syncDrop below waits for it and then deletes the table and schema.
      if (options.db && row.loading_since && now().getTime() - row.loading_since.getTime() < LEASE_MINUTES * 60_000)
        await options.db.withTenant(s.tenantId, s2 => s2.query("UPDATE dados.lakebase_synced_tables SET run_id=NULL, loading_since=clock_timestamp() + interval '10 minutes' WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3 AND state IN ('PROVISIONING','SYNCING')", [s.tenantId, ws(i), id]));
      try { await host.syncDrop(dest.physical, dest.database, row.target_schema, row.target_table); }
      catch (error) { throw new Refusal(503, 'dependency_unavailable', [], { message: `The Postgres table could not be dropped: ${String((error as Error)?.message ?? error).slice(0, 300)}` }); }
      await load(s, i, id, true); // log lock: the change of a load that was already at the end ends before (and the syncDrop above deleted it)
      await s.query('DELETE FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3', [s.tenantId, ws(i), id]);
      await audit(s, i, 'lakebase.synced_table.delete', row.project_id, ctx, { syncedTableId: id });
    },

    // ---- Second plane ----
    /** Scheduler: Short phase of each synced table open from the tenant (revalidate the origin, start run, mark the load). The load itself runs outside this transaction. */
    async tick(s: TenantSession, ctx: Ctx): Promise<number> {
      if (!options.host || !options.catalog || !options.source) return 0;
      const rows = (await s.query<Row>(`SELECT * FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND state IN ('PROVISIONING','SYNCING')
          AND (loading_since IS NULL OR loading_since < clock_timestamp() - interval '${LEASE_MINUTES} minutes') ORDER BY updated_at LIMIT 3 FOR UPDATE SKIP LOCKED`, [s.tenantId])).rows;
      for (const row of rows) {
        await s.query('SAVEPOINT synced_row');
        try { await advance(s, row, ctx); await s.query('RELEASE SAVEPOINT synced_row'); }
        catch (error) {
          await s.query('ROLLBACK TO SAVEPOINT synced_row');
          await s.query("UPDATE dados.lakebase_synced_tables SET state='FAILED', message=$4, run_id=NULL, loading_since=NULL, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3",
            [s.tenantId, row.workspace_id, row.synced_table_id, describe(error)]);
        }
      }
      return rows.length;
    },
  };

  /** Message for the person: no values of the lines, no SQL. */
  function describe(error: unknown): string {
    if (error instanceof RowRefusal) return error.message.slice(0, 2000);
    const code = (error as { code?: unknown })?.code;
    if (code === '23505') return 'The primary key has duplicate values in the source table. The sync failed and the previous data was kept.';
    if (code === '23502') return 'The primary key (or a NOT NULL column) has NULL values in the source table. The sync failed and the previous data was kept.';
    if (code === '2BP01') return 'A view or another object depends on the synced table, so the previous table could not be replaced. Drop it and use Sync now. The previous data was kept.';
    if (error instanceof Refusal) return (error.status >= 500 ? 'The source table could not be read right now. Try Sync now again.' : (error.message && error.message !== error.code ? error.message : `The platform refused the read of the source table (${error.code}${error.details[0]?.field ? `, ${error.details[0].field}` : ''}).`)).slice(0, 2000);
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && error instanceof Error) return `PostgreSQL refused the load: ${error.message}`.slice(0, 600);
    return 'The synchronization failed unexpectedly. Try Sync now again.';
  }
  async function setState(s: TenantSession, row: Row, state: SyncedTable['state'], message: string | null, extra: { runId?: string | null; runStartedAt?: Date | null; snapshot?: unknown; rows?: number; bytes?: number; synced?: boolean } = {}) {
    await s.query(`UPDATE dados.lakebase_synced_tables SET state=$4, message=$5, run_id=$6, run_started_at=$7, source_snapshot=coalesce($8::jsonb, source_snapshot),
        rows_synced=coalesce($9::bigint, rows_synced), bytes_synced=coalesce($10::bigint, bytes_synced), last_synced_at=CASE WHEN $11 THEN clock_timestamp() ELSE last_synced_at END,
        loading_since=NULL, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3`,
      [s.tenantId, row.workspace_id, row.synced_table_id, state, message, extra.runId === undefined ? row.run_id : extra.runId, extra.runStartedAt === undefined ? row.run_started_at : extra.runStartedAt,
        extra.snapshot === undefined ? null : JSON.stringify(extra.snapshot), extra.rows ?? null, extra.bytes ?? null, extra.synced === true]);
    row.state = state;
  }
  const identityOf = (s: TenantSession, row: Row) => executionIdentity(s, { tenantId: s.tenantId, workspaceId: row.workspace_id, subjectId: row.created_by, subjectKind: row.created_by_kind, groups: [], purpose: row.created_purpose,
    sessionExpiresAt: new Date(now().getTime() + 600_000).toISOString() }, { refreshPrincipal: true });

  /** Short phase (tenant transaction): revalidates identity, access and origin, starts run and, with run ready, marks the load and fires it out of transaction. */
  async function advance(s: TenantSession, row: Row, ctx: Ctx): Promise<void> {
    const catalog = options.catalog!;
    const denied = (message: string) => setState(s, row, 'source_access_denied', message, { runId: null });
    // Identity of the created, read again now (groups and current bond): lost the bond, lost the sync.
    const identity = await identityOf(s, row);
    if (!identity) return denied('The person who created this synced table no longer has access to the workspace.');
    const projectAccess = await lakebaseProjectAccess(s, identity, row.project_id, options.policy, ctx);
    if (!projectAccess || !await projectAccess('write')) return setState(s, row, 'FAILED', 'The person who created this synced table no longer has Can manage on the Datacube Database project.', { runId: null });
    const dest = await destination(s, identity, row.project_id, row.branch_id ? await branchName(s, row) : undefined).catch(error => { if (error instanceof Refusal) return error; throw error; });
    if (dest instanceof Refusal) return setState(s, row, 'FAILED', dest.message || 'The destination is not available.', { runId: null });
    if (dest.compute !== 'ACTIVE') return setState(s, row, 'FAILED', 'The compute of the destination is suspended. Start it and use Sync now.', { runId: null });

    const found = await catalog.tableAccess(s, identity, { catalog: row.catalog_name, schema: row.schema_name, table: row.table_name }, ctx);
    if (found instanceof Denied) {
      const exists = (await s.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, row.workspace_id, row.dataset_id])).rowCount;
      return exists ? denied('The creator of this synced table can no longer read the source table.') : setState(s, row, 'source_deleted', 'The source table was deleted.', { runId: null });
    }
    if (found.datasetId !== row.dataset_id) return setState(s, row, 'needs_recreate', 'The source table was recreated. Delete this synced table and create it again.', { runId: null });
    const { access } = found;
    const refusal = copyRefusal(access);
    if (refusal) return denied(`The access policy of the source table changed for the creator. ${refusal}`);
    if (!sameColumns(access.schema.columns.map(slim), row.source_columns)) return setState(s, row, 'needs_recreate', 'The columns of the source table changed. Delete this synced table and create it again.', { runId: null });
    // One sync per project at a time: the vacancy is the loading_since stamp (lock only protects the decision, not the load).
    await s.query("SELECT pg_advisory_xact_lock(hashtext('synced:' || $1))", [row.project_id]);
    const busy = (await s.query(`SELECT 1 FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND synced_table_id<>$4
        AND loading_since > clock_timestamp() - interval '${LEASE_MINUTES} minutes'`, [s.tenantId, row.workspace_id, row.project_id, row.synced_table_id])).rowCount;
    if (busy) return;
    // The source version is fixed here: all pages read this snapshot. run_id is only the mark of this load (the runs of each page are not in the record).
    const token = `load-${randomUUID()}`, snapshot = { snapshotId: access.snapshot.snapshotId };
    await s.query(`UPDATE dados.lakebase_synced_tables SET loading_since=clock_timestamp(), run_id=$4, run_started_at=$5, source_snapshot=$6::jsonb, message='Copying: starting to read the source table in pages.',
        revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3`, [s.tenantId, row.workspace_id, row.synced_table_id, token, now(), JSON.stringify(snapshot)]);
    row.run_id = token; row.run_started_at = now(); row.source_snapshot = snapshot;
    const job = runLoad(s.tenantId, { ...row }, ctx).finally(() => inflight.delete(job));
    inflight.add(job);
  }

  const inflight = new Set<Promise<void>>();
  const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  /**
   * Load: outside the tenant transaction. Origin is read in PAGES (one engine run per page, in order of primary key, always in the same snapshot of the Catalog); each
   * page revalidates identity, policy, columns and version, and each state recording is a short transaction. Writing in Datacube Database has its own connection and only the final
   * swap shows the new table: any mid-failure (policy, version, engine, space, time) discards __new and leaves the previous table.
   */
  async function runLoad(tenant: string, row: Row, ctx: Ctx): Promise<void> {
    const db = options.db;
    if (!db) return;
    const { catalog, source } = { catalog: options.catalog!, source: options.source! };
    let writer: SyncWriter | null = null, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; void writer?.abort(); }, LOAD_DEADLINE_MS);
    timer.unref();
    const original = { rows: row.rows_synced, bytes: row.bytes_synced };
    // The final state enters a short transaction; recording failure here only resolves with the vacancy expiring (load starts again).
    const finalize = (fn: (s: TenantSession) => Promise<void>) => db.withTenant(tenant, async s => {
      const current = (await s.query<Row>('SELECT * FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3 FOR UPDATE', [tenant, row.workspace_id, row.synced_table_id])).rows[0];
      if (current && OPEN_STATES.includes(current.state) && current.run_id === row.run_id) await fn(s);
    });
    // Without swap, the published table is the previous one: the record counts back the lines and bytes of it, not the ones in the copy that did not finish.
    const restore = (s: TenantSession) => s.query('UPDATE dados.lakebase_synced_tables SET rows_synced=$4::bigint, bytes_synced=$5::bigint WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3',
      [tenant, row.workspace_id, row.synced_table_id, original.rows, original.bytes]);
    const stop = async (state: SyncedTable['state'], message: string) => {
      await writer?.abort();
      await finalize(async s => { await setState(s, row, state, message, { runId: null }); await restore(s); });
    };
    // Visible progress in GET: lines and bytes read up to here and pages. Renew the vacancy (loading_since).
    const progress = async (rows: number, bytes: number, pages: number) => { const done = await db.withTenant(tenant, s => s.query(`UPDATE dados.lakebase_synced_tables SET rows_synced=$4::bigint, bytes_synced=$5::bigint, message=$6,
        loading_since=clock_timestamp(), updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3 AND run_id=$7 AND state IN ('PROVISIONING','SYNCING')`,
      [tenant, row.workspace_id, row.synced_table_id, rows, bytes, `Copying: ${rows.toLocaleString('en-US')} rows read in ${pages} ${pages === 1 ? 'page' : 'pages'}.`, row.run_id]));
      if (!done.rowCount) throw new RowRefusal(409, 'The synchronization was canceled or replaced.'); };
    /** Revalidation to each page and before swap: current load, access, policy, columns and version. If something has changed, sync fails without swap and no partial load. */
    let validated = false;
    const revalidate = async (s: TenantSession) => {
      const vigente = (await s.query('SELECT 1 FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3 AND run_id=$4', [tenant, row.workspace_id, row.synced_table_id, row.run_id])).rowCount;
      // The first revalidation runs before the scheduler confirms the load mark; from there, missing mark = cancelled or replaced.
      if (!vigente && validated) throw new RowRefusal(409, 'The synchronization was canceled or replaced.');
      validated = true;
      const identity = await identityOf(s, row);
      if (!identity) return { stop: ['source_access_denied', 'The person who created this synced table no longer has access to the workspace.'] as const };
      const found = await catalog.tableAccess(s, identity, { catalog: row.catalog_name, schema: row.schema_name, table: row.table_name }, ctx);
      if (found instanceof Denied) {
        const exists = (await s.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [tenant, row.workspace_id, row.dataset_id])).rowCount;
        return exists ? { stop: ['source_access_denied', 'The creator of this synced table can no longer read the source table.'] as const } : { stop: ['source_deleted', 'The source table was deleted.'] as const };
      }
      if (found.datasetId !== row.dataset_id) return { stop: ['needs_recreate', 'The source table was recreated. Delete this synced table and create it again.'] as const };
      const refusal = copyRefusal(found.access);
      if (refusal) return { stop: ['source_access_denied', `The access policy of the source table changed for the creator while it was being copied. ${refusal}`] as const };
      if (!sameColumns(found.access.schema.columns.map(slim), row.source_columns)) throw new RowRefusal(422, 'The columns of the source table changed while it was being copied. Nothing was swapped; use Sync now again.');
      const pinned = row.source_snapshot!.snapshotId;
      if (found.access.snapshot.snapshotId !== pinned) throw new RowRefusal(422, `The source table changed while it was being copied (version ${pinned} became ${found.access.snapshot.snapshotId}). Nothing was swapped; use Sync now again.`);
      return { identity, snapshot: found.access.snapshot };
    };
    const tooLong = () => new RowRefusal(422, 'The synchronization took too long and was stopped. The previous data was kept.');
    try {
      const prepared = await db.withTenant(tenant, async s => {
        const identity = await identityOf(s, row);
        if (!identity) return null;
        const dest = await destination(s, identity, row.project_id, row.branch_id ? await branchName(s, row) : undefined);
        const project = (await s.query<{ physical: string }>('SELECT physical FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [tenant, row.workspace_id, row.project_id])).rows[0]!;
        return { database: dest.database, physical: project.physical };
      });
      if (!prepared) return await stop('source_access_denied', 'The person who created this synced table no longer has access to the workspace.');
      const syncColumns: SyncColumn[] = row.source_columns.map(c => ({ name: c.name, pgType: pgTypeOf(c) }));
      writer = await options.host!.syncBegin(prepared.physical, prepared.database, { schema: row.target_schema, table: row.target_table, columns: syncColumns, primaryKey: row.primary_key, capacityBytes: capacity });
      const pinned = row.source_snapshot!.snapshotId;
      const keyColumns = row.primary_key.map(k => row.source_columns.find(c => c.name === k)!), keyIdx = row.primary_key.map(k => syncColumns.findIndex(c => c.name === k));
      const paged = keyColumns.every(c => keysetType(c));
      let after: string[] | null = null, lastKey: string | null = null, total = 0, bytes = 0, pages = 0, rowBytes = 100 + 40 * syncColumns.length, batch: (string | null)[][] = [], batchBytes = 0;
      const flush = async () => { if (batch.length) { await writer!.write(batch, batchBytes); batch = []; batchBytes = 0; } };
      for (;;) { // one page around
        let begun: { identity: ResolvedIdentity; runId: string } | null = null, attempt = 0, startedRowBytes = rowBytes;
        for (;;) { // page attempts: the non-delivery engine (output larger than budget) receives a smaller page
          if (timedOut) throw tooLong();
          startedRowBytes = rowBytes;
          const started = await db.withTenant(tenant, async s => {
            const checked = await revalidate(s);
            if ('stop' in checked) return checked;
            const runId = await source.start(s, checked.identity, { datasetId: row.dataset_id, snapshot: checked.snapshot, columns: syncColumns.map(c => c.name), ...(paged ? { page: { keys: keyColumns, after, rowBytes } } : {}) }, ctx);
            return { identity: checked.identity, runId };
          });
          if ('stop' in started && started.stop) return await stop(started.stop[0], started.stop[1]);
          const ready = started as { identity: ResolvedIdentity; runId: string };
          const runStart = Date.now();
          let state: 'running' | 'succeeded' | 'failed';
          while ((state = await db.withTenant(tenant, s => source.state(s, ready.identity, ready.runId, ctx))) === 'running') {
            if (timedOut) throw tooLong();
            if (Date.now() - runStart > RUN_TIMEOUT_MS) throw new RowRefusal(422, 'Reading the source table took too long. The previous data was kept.');
            await sleep(POLL_MS);
          }
          if (state === 'succeeded') { begun = ready; break; }
          // Redo failed not to solve (too big entry for the engine, denied access): clear message without repeating.
          const why = await db.withTenant(tenant, async s => (await source.failure?.(s, ready.identity, ready.runId, ctx)) ?? null);
          if (why && (why.kind === 'input' || why.kind === 'denied')) throw new RowRefusal(422, `${why.message} The previous data was kept.`);
          // Output above budget, timeout, CPU, worker memory and other run failures: page is redone smaller.
          if (!paged || ++attempt >= PAGE_ATTEMPTS) throw new RowRefusal(422, `${why?.message ?? 'The engine could not read the source table.'}${paged ? ` (page ${pages + 1}, ${attempt} attempts, down to ${pageLimit(source.maxBytes ?? ENGINE_MAX_BYTES, rowBytes)} rows)` : ''} The previous data was kept.`);
          rowBytes *= 2;
        }
        const expectReread = paged && after !== null; // the page continues in "key >= last": the first line has to be the last already copied
        let reread = !expectReread, newRows = 0, cursor: string | undefined;
        for (;;) {
          if (timedOut) throw tooLong();
          const read = await db.withTenant(tenant, s => catalog.readResult(s, begun!.identity, begun!.runId, { limit: PAGE_ROWS, ...(cursor ? { cursor } : {}) }, ctx));
          if (read instanceof Denied) return await stop('source_access_denied', 'The creator of this synced table can no longer read the source table.');
          if (read.snapshot.snapshotId !== pinned) throw new RowRefusal(422, `The source table changed while it was being copied (version ${pinned} became ${read.snapshot.snapshotId}). Nothing was swapped; use Sync now again.`);
          if (read.schema.columns.length !== syncColumns.length || read.schema.columns.some((c, n) => c.name !== syncColumns[n]!.name)) throw new RowRefusal(422, 'The columns read from the source do not match the synced table.');
          for (const r of read.rows) {
            const cells = r.map((cell, n) => cellText(cell, syncColumns[n]!.name));
            const key = keyIdx.map(n => cells[n]!);
            if (key.some(v => v === null || v === undefined)) throw new RowRefusal(422, 'The primary key (or a NOT NULL column) has NULL values in the source table. The sync failed and the previous data was kept.');
            const keyText = JSON.stringify(key);
            if (!reread) {
              if (keyText !== lastKey) throw new RowRefusal(422, 'The source table changed while it was being copied (a page did not continue where the previous one ended). Nothing was swapped; use Sync now again.');
              reread = true; continue;
            }
            if (paged && keyText === lastKey) throw new RowRefusal(422, 'The primary key has duplicate values in the source table. The sync failed and the previous data was kept.');
            if (++total > maxRows) throw new RowRefusal(422, `The table has more than ${maxRows.toLocaleString('en-US')} rows, the limit of a synced table. The previous data was kept.`);
            const size = cells.reduce((sum, c) => sum + (c?.length ?? 1), 24);
            batch.push(cells); batchBytes += size; bytes += size; newRows++;
            if (bytes > limitBytes()) throw new RowRefusal(422, `The table is larger than ${Math.floor(limitBytes() / 1048576)} MiB, the limit of a synced table (the engine input limit). The previous data was kept.`);
            lastKey = keyText; if (paged) after = key as string[];
            if (batch.length >= BATCH_ROWS || batchBytes >= BATCH_BYTES) await flush();
          }
          if (!read.page.nextCursor) break;
          cursor = read.page.nextCursor;
        }
        if (!reread) throw new RowRefusal(422, 'The source table changed while it was being copied (the last row copied is no longer there). Nothing was swapped; use Sync now again.');
        pages++;
        await progress(total, bytes, pages);
        // Less lines than the page limit = table finished: when it fits in an output, it is a single page (without empty final reading).
        const expected = source.pageRows?.(startedRowBytes);
        if (!paged || newRows === 0 || (expected !== undefined && newRows + (expectReread ? 1 : 0) < expected)) break;
        // The following page uses the measured line size (the engine result loads the type of each cell); the redone page keeps the estimate higher.
        rowBytes = Math.max(Math.ceil(bytes / Math.max(1, total) * 1.5) + 40 * syncColumns.length, attempt ? rowBytes : 100);
      }
      await flush();
      await options.beforeFinish?.();
      // Switch under the log lock: DELETE waits for the end of the exchange (and then deletes the table already published) or, if it came before, the load sees it and discards __new.
      // Thus there is never a published table without registration. The Datacube Database connection is another; only the log lock serializes the two.
      await db.withTenant(tenant, async s => {
        const current = (await s.query<Row>('SELECT * FROM dados.lakebase_synced_tables WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3 FOR UPDATE', [tenant, row.workspace_id, row.synced_table_id])).rows[0];
        if (!current || !OPEN_STATES.includes(current.state) || current.run_id !== row.run_id) throw new RowRefusal(409, 'The synchronization was canceled or replaced.');
        const last = await revalidate(s);
        if ('stop' in last && last.stop) { await writer!.abort(); await setState(s, row, last.stop[0], last.stop[1], { runId: null }); await restore(s); return; }
        const done = await writer!.finish();
        await setState(s, row, 'ONLINE', null, { runId: null, rows: done.rows, bytes: done.bytes, synced: true });
        await audit(s, last.identity, 'lakebase.synced_table.synced', row.project_id, ctx, { syncedTableId: row.synced_table_id, rows: done.rows, bytes: done.bytes, pages });
      });
    } catch (error) {
      await writer?.abort().catch(() => undefined);
      await finalize(async s => {
        // Without the table lock in the swap: try again in the next cycle (once; if repeated, fails with the message).
        if (error instanceof SyncLockTimeout && row.message !== error.message) {
          await s.query("UPDATE dados.lakebase_synced_tables SET state='SYNCING', message=$4, run_id=NULL, loading_since=NULL, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND synced_table_id=$3", [tenant, row.workspace_id, row.synced_table_id, error.message]);
          await restore(s);
          return;
        }
        await setState(s, row, 'FAILED', timedOut ? tooLong().message : describe(error), { runId: null });
        await restore(s);
      }).catch(() => undefined);
    } finally { clearTimeout(timer); }
  }
  return Object.assign(service, { idle: async () => { while (inflight.size) await Promise.allSettled([...inflight]); } });
}
export type SyncedTables = ReturnType<typeof createSyncedTables>;
