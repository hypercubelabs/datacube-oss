// Datacube Database CDF (DAT-248, CMP-05), part 2. Stream changes from the PostgreSQL slot (cdf.ts) into
// lb_<table>_history catalog tables for each schema. Use the same publication path as Data Quality metrics.
// Create tables with createAsset and registerTable under the feed creator's identity, revalidated each cycle.
// Submit one Python engine run per page with runs.submit. Publish an append snapshot via commitSnapshot
// with expectedSnapshotId, audit, receipt and lineage. Run keys include feed, table, position and a random suffix.
// Register and admit runs in the same transaction. Create the slot before taking snapshots and pause streaming
// until all tables finish snapshotting. Peek at batches and acknowledge them only after all runs complete.
// For at-least-once delivery, store pending_lsn when admitting runs. On retry, read only up to that position
// without resubmitting runs. Ignore commits at or below confirmed_lsn to prevent duplicates.
// Skip tables without REPLICA IDENTITY FULL and issue a warning. Leave their replica identity unchanged.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, Denied, finishIdempotent, isMetastoreAdmin } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { assertValid, canonical, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ArtifactManifest, LakebaseCdfFeed, LakebaseCdfFeedCreateRequest, LakebaseCdfFeedPage, LakebaseCdfTable, LakebaseCdfTablePage, Principal, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, ensureOwnerRead } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { contentDigest, executionIdentity, getArtifact, registerArtifact } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { chunkRows, publishBudget } from '../quality/publish.ts';
import { CdfBatchTooLarge, CdfSlotLost, isoFromCommitTimestamp, toHistoryRows } from './cdf.ts';
import type { CdfChange, LakebaseCdf } from './cdf.ts';
import type { LakebaseHost } from './host.ts';
import { KIND, lakebaseProjectAccess } from './projects.ts';

type Ctx = { requestId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPEN = ['STARTING', 'SNAPSHOTTING', 'STREAMING'];
const SNAPSHOT_PAGE_ROWS = 1000;
const POOL_INPUT_BYTES = 1024 ** 2;  // standard SQL pool entrance roof; the effective is the smallest between it and the installation (RunsConfig.budgetCeiling)
const BUDGET_MARGIN = 2048 + 4096;   // budget slack (publishBudget sum 2048) and rounding
const TYPED_VALUE_CHARS = 100_000;   // limit of a contract string parameter
const CHANGES_PER_READ = 500;
/** Short reason for a run failure for the table message: collapsed spaces, up to 300 characters. */
export const shortReason = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 300);
/** Refusals to repeat does not solve. The 429 full-row is passenger; the 429 size (body.parameters) and the budget above the ceiling (body.budget.*) are definitive. */
export function isPermanentRefusal(error: unknown): boolean {
  if (error instanceof CdfBatchTooLarge || error instanceof CdfRowTooLarge) return true;
  if (!(error instanceof Refusal)) return false;
  if (error.status === 429) { const field = error.details[0]?.field; return field === 'body.parameters' || !!field?.startsWith('body.budget.'); }
  return error.status < 500;
}
const MAX_ATTEMPTS = 3;
/** A single line does not fit in a run (parameters above the entrance ceiling). */
class CdfRowTooLarge extends Error { readonly table: string; constructor(table: string) { super('row too large'); this.table = table; } }
/** The retainer of a lot divided into different parts from those already recorded (the ceiling changed); resend everything or skip parts would lose or duplicate lines. */
class CdfLayoutChanged extends Error { readonly table: string; constructor(table: string) { super('batch layout changed'); this.table = table; } }
/** pending_run_id guard one part per item, "run:linhas", separated by comma. No ":lines" (old format) count is unknown. */
const partsOf = (text: string) => text.split(',').filter(Boolean).map(item => { const [id, n] = item.split(':'); return { id: id!, rows: n === undefined ? null : Number(n) }; });
/** Type as test_decoding writes it (no size modifier, no quotes and no public schema). */
const normalType = (type: string) => type.toLowerCase().replace(/\(.*?\)/g, '').replace(/"/g, '').replace(/^public\./, '').replace(/\s+/g, ' ').trim();
const COLUMN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const META = ['pg_change_type', 'pg_lsn', 'pg_xid', 'pg_timestamp', 'pg_sort_by'];

interface FeedRow {
  feed_id: string; workspace_id: string; project_id: string; branch_id: string | null; branch_name: string; database_name: string; source_schema: string;
  target_catalog: string; target_schema: string; created_by: string; created_by_kind: 'human' | 'service'; created_purpose: string; created_at: Date;
  state: LakebaseCdfFeed['state']; message: string | null; slot_name: string | null; consistent_lsn: string | null; confirmed_lsn: string | null; pending_lsn: string | null;
  last_batch_at: Date | null; next_at: Date; updated_at: Date; revision: number;
}
interface Col { name: string; pgType: string; type: 'string' | 'integer' | 'boolean' | 'date' | 'timestamp' }
interface TableRow {
  feed_id: string; source_table: string; target_table: string | null; dataset_id: string | null; state: LakebaseCdfTable['state']; message: string | null; columns: Col[];
  snapshot_cursor: string | null; rows_written: string; last_lsn: string | null; pending_run_id: string | null; pending_kind: 'snapshot' | 'changes' | null;
  pending_rows: number | null; pending_cursor: string | null; pending_last: boolean | null; attempts: number; updated_at: Date;
}

/** Logical type of history. The platform output writer certifies string, integer, decimal, boolean, date and timestamp: which does not have direct equivalent (including float, numerical, json, uuid, bytea) turns STRING. */
export function logicalTypeOf(pgType: string): Col['type'] {
  const t = pgType.toLowerCase().replace(/\(.*\)/, '').trim();
  if (['smallint', 'integer', 'bigint', 'int2', 'int4', 'int8'].includes(t)) return 'integer';
  if (t === 'boolean') return 'boolean';
  if (t === 'date') return 'date';
  if (t.startsWith('timestamp')) return 'timestamp';
  return 'string';
}
const lsnNumber = (lsn: string): bigint => { const [hi, lo] = lsn.split('/'); return (BigInt(`0x${hi}`) << 32n) | BigInt(`0x${lo}`); };
const lsnHex = (lsn: string) => lsnNumber(lsn).toString(16).padStart(16, '0');
const iso = (text: string | null): string | null => {
  if (text === null) return null;
  try { return isoFromCommitTimestamp(/[+-]\d{2}(:?\d{2})?$/.test(text) ? text : `${text}+00`); } catch { return null; }
};
/** Text value of Postgres -> history cell (text that the engine converts by logical type). */
function cell(col: Col, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  switch (col.type) {
    case 'integer': return /^-?\d{1,19}$/.test(value) ? value : null;
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
    case 'timestamp': return iso(value);
    default: return value;
  }
}
const historySchema = (columns: Col[]) => ({ columns: [...columns.map(c => ({ name: c.name, type: c.type, nullable: true, ...(c.type === 'timestamp' ? { timezone: 'UTC' } : {}) })),
  { name: 'pg_change_type', type: 'string', nullable: false }, { name: 'pg_lsn', type: 'string', nullable: true }, { name: 'pg_xid', type: 'integer', nullable: true },
  { name: 'pg_timestamp', type: 'timestamp', nullable: false, timezone: 'UTC' }, { name: 'pg_sort_by', type: 'string', nullable: false }], schemaVersion: '1.0' });

const publishSource = `import datetime
import json


def _convert(kind, value):
    if value is None:
        return None
    try:
        if kind == "integer":
            return int(value)
        if kind == "boolean":
            return value in ("t", "true")
        if kind == "double":
            return float(value)
        if kind == "date":
            return datetime.date.fromisoformat(value)
        if kind == "timestamp":
            return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except Exception:
        return None
    return value


def publish(parameters, secrets):
    columns = json.loads(parameters["columns"])
    raw_rows = []
    for key in sorted((k for k in parameters if k.startswith("rows_")), key=lambda k: int(k[5:])):
        raw_rows.extend(json.loads(parameters[key]))
    rows = [tuple(_convert(c["type"], v) for c, v in zip(columns, raw)) for raw in raw_rows]
    write_parquet(parameters["dataset"], columns, rows)
    return {"v": 1, "rows": len(rows)}
`;
async function ensureDefinition(s: TenantSession, actor: Principal, requestId: string, dataset: string, columns: Col[]): Promise<ResourceRef> {
  const schema = historySchema(columns);
  const content = JSON.stringify({ language: 'python', entrypoint: 'publish', source: publishSource, secrets: [], outputs: [{ dataset, schema }] });
  const sum = contentDigest(content), id = `lakebase-cdf-${sum.slice(7, 31)}`;
  const ref: ResourceRef = { tenantId: s.tenantId, workspaceId: actor.workspaceId, kind: 'pipeline', id, version: '1' };
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`lakebase-cdf-definition\n${s.tenantId}\n${actor.workspaceId}\n${id}`]);
  if (!await getArtifact(s, actor.workspaceId, 'pipeline', id, '1')) {
    const manifest: ArtifactManifest = {
      ref: { ...ref, kind: 'artifact' }, kind: 'pipeline', semver: '1.0.0', state: 'published', digest: sum, schemaVersion: '1',
      apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [],
      sbomDigest: sum, provenanceDigest: sum, signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' },
    };
    await registerArtifact(s, { actor, requestId, owner: 'lakebase' }, { manifest, content });
  }
  return ref;
}

export interface CdfFeedsOptions {
  cdf: LakebaseCdf | null; catalog: CatalogService | null; runs: RunsService | null; host: Pick<LakebaseHost, 'asOwner'> | null; policy: DecideOptions;
  now?: () => Date;
  /** Range between batches when there is nothing pending (default 15 s) and between checks of an ongoing run (2s). Tests zero. */
  batchMs?: number; pollMs?: number;
}

export function createCdfFeeds(options: CdfFeedsOptions) {
  const now = options.now ?? (() => new Date());
  const batchMs = options.batchMs ?? 15_000, pollMs = options.pollMs ?? 2_000;
  /** Incoming ceiling of a run: the smallest between pool and installation, minus the slack. */
  const inputLimit = () => Math.min(POOL_INPUT_BYTES, options.runs?.config.budgetCeiling.inputBytes ?? POOL_INPUT_BYTES) - BUDGET_MARGIN;
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const notFound = () => new Refusal(404, 'not_found');
  const audit = async (s: TenantSession, i: ResolvedIdentity, operation: string, projectId: string, ctx: Ctx, payload: Record<string, unknown>) =>
    record(s, { principal: i.principal, operation, resource: { kind: KIND, id: projectId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: ctx.requestId, payload });
  const configured = () => {
    if (!options.cdf || !options.host) throw new Refusal(503, 'dependency_unavailable', [], { message: 'Datacube Database CDF is not configured in this installation (logical replication and the datacube_cdf role).' });
    if (!options.catalog || !options.runs) throw new Refusal(503, 'dependency_unavailable');
    return { cdf: options.cdf, asOwner: options.host.asOwner, catalog: options.catalog, runs: options.runs };
  };

  const view = (r: FeedRow): LakebaseCdfFeed => assertValid<LakebaseCdfFeed>('LakebaseCdfFeed', {
    id: r.feed_id, resourceName: `lakebase-cdf-feeds/${r.feed_id}`,
    source: { projectId: r.project_id, branch: r.branch_name, database: r.database_name, schema: r.source_schema }, target: { catalog: r.target_catalog, schema: r.target_schema },
    state: r.state, message: r.message, committedLsn: r.confirmed_lsn, lastUpdate: r.last_batch_at?.toISOString() ?? null,
    createdBy: { subjectId: r.created_by }, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision,
  });
  const tableView = (feed: FeedRow, t: TableRow): LakebaseCdfTable => assertValid<LakebaseCdfTable>('LakebaseCdfTable', {
    sourceTable: t.source_table, targetTable: t.target_table, targetName: t.target_table ? `${feed.target_catalog}.${feed.target_schema}.${t.target_table}` : null,
    state: t.state, message: t.message, rowCount: String(t.rows_written), lsn: t.last_lsn, updatedAt: t.updated_at.toISOString(),
  });
  async function load(s: TenantSession, i: ResolvedIdentity, id: string, lock = false): Promise<FeedRow> {
    if (!UUID.test(id)) throw notFound();
    const row = (await s.query<FeedRow>(`SELECT * FROM dados.lakebase_cdf_feeds WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws(i), id])).rows[0];
    if (!row) throw notFound();
    return row;
  }
  async function authorize(s: TenantSession, i: ResolvedIdentity, projectId: string, operation: 'read' | 'write', ctx: Ctx) {
    const access = await lakebaseProjectAccess(s, i, projectId, options.policy, ctx);
    if (!access || !await access('read')) throw notFound();
    if (operation === 'write' && !await access('write')) throw new Refusal(403, 'forbidden');
  }
  /** Database of the production or branch, with the state of compute. */
  async function destination(s: TenantSession, workspace: string, projectId: string, branch: string) {
    const project = (await s.query<{ physical: string; state: string; compute_state: string }>('SELECT physical, state, compute_state FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, workspace, projectId])).rows[0];
    if (!project) throw notFound();
    if (project.state !== 'ready') throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'denied' }], { message: 'The project is not ready.' });
    if (branch === 'production') return { physical: project.physical, database: project.physical, branchId: null as string | null, compute: project.compute_state };
    const b = (await s.query<{ branch_id: string; database: string; state: string; compute_state: string }>('SELECT branch_id, database, state, compute_state FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND name=$4', [s.tenantId, workspace, projectId, branch])).rows[0];
    if (!b) throw notFound();
    if (b.state !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'branch.state', reason: 'denied' }], { message: `The branch "${branch}" is not ACTIVE.` });
    return { physical: project.physical, database: b.database, branchId: b.branch_id, compute: b.compute_state };
  }
  const tablesOf = async (s: TenantSession, feed: Pick<FeedRow, 'workspace_id' | 'feed_id'>) =>
    (await s.query<TableRow>('SELECT * FROM dados.lakebase_cdf_tables WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3 ORDER BY source_table', [s.tenantId, feed.workspace_id, feed.feed_id])).rows;

  const service = {
    async start(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Ctx): Promise<LakebaseCdfFeed> {
      if (!isValid('LakebaseCdfFeedCreateRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as LakebaseCdfFeedCreateRequest, branch = body.branch ?? 'production';
      const { catalog } = configured();
      const operation = 'lakebase.cdf_feed.start', hash = digest({ ws: ws(i), body: { ...body, branch } });
      const started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, operation, key, hash);
      if (started.replay) return service.get(s, i, started.replay.id, ctx);
      await authorize(s, i, body.projectId, 'write', ctx);
      const dest = await destination(s, ws(i), body.projectId, branch);
      if (dest.compute !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: 'The compute is suspended. Start it before starting a CDF feed.' });
      // Destination: USE CATALOG, USE SCHEMA and CREATE TABLE (the installation administrator passes). Line filter in destination is refused.
      if (!await catalog.schemaExists(s, ws(i), body.targetCatalog, body.targetSchema)) throw notFound();
      if (!await isMetastoreAdmin(s, i)) {
        for (const [kind, id, op] of [['catalog', body.targetCatalog, 'read'], ['schema', `${body.targetCatalog}.${body.targetSchema}`, 'read'], ['schema', `${body.targetCatalog}.${body.targetSchema}`, 'create']] as const) {
          const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws(i), kind, id, version: 'current' }, operation: op, purpose: i.principal.purpose }, ctx, options.policy);
          if (!decision.allow) throw new Refusal(403, 'forbidden', [], { message: `You need ${kind === 'catalog' ? 'USE CATALOG' : op === 'read' ? 'USE SCHEMA' : 'CREATE TABLE'} on the destination.` });
          if (decision.rowFilterDigest !== null) throw new Refusal(422, 'capability_unsupported', [{ field: 'target', reason: 'denied' }], { message: 'The destination has a row filter or column mask for you. CDF history tables cannot be written to a destination with row filters or column masks.' });
        }
      }
      // Schema of non-existent origin: refusal at the time (the reference also refuses the origin that does not exist).
      if (!await configured().cdf.schemaExists(dest.physical, dest.database, configured().asOwner, body.sourceSchema)) throw new Refusal(404, 'not_found', [{ field: 'sourceSchema', reason: 'invalid' }], { message: `The schema "${body.sourceSchema}" does not exist in the source database.` });
      const taken = (await s.query('SELECT 1 FROM dados.lakebase_cdf_feeds WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND coalesce(branch_id, $4::uuid)=coalesce($5::uuid, $4::uuid) AND source_schema=$6 AND state <> \'DISABLED\'',
        [s.tenantId, ws(i), body.projectId, '00000000-0000-0000-0000-000000000000', dest.branchId, body.sourceSchema])).rowCount;
      if (taken) throw new Refusal(409, 'invalid_transition', [{ field: 'sourceSchema', reason: 'conflict' }], { message: 'There is already a CDF feed for this schema. Disable it first.' });
      const id = randomUUID();
      const row = (await s.query<FeedRow>(`INSERT INTO dados.lakebase_cdf_feeds(tenant_id, workspace_id, feed_id, project_id, branch_id, branch_name, database_name, source_schema, target_catalog, target_schema, created_by, created_by_kind, created_purpose, state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'STARTING') RETURNING *`,
        [s.tenantId, ws(i), id, body.projectId, dest.branchId, branch, dest.database, body.sourceSchema, body.targetCatalog, body.targetSchema, i.principal.subjectId, i.principal.subjectKind, i.principal.purpose])).rows[0]!;
      await audit(s, i, operation, body.projectId, ctx, { feedId: id, branch, sourceSchema: body.sourceSchema, target: `${body.targetCatalog}.${body.targetSchema}` });
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { id });
      return view(row);
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<LakebaseCdfFeed> {
      const row = await load(s, i, id);
      await authorize(s, i, row.project_id, 'read', ctx);
      return view(row);
    },
    async list(s: TenantSession, i: ResolvedIdentity, query: { projectId?: string; branch?: string }, ctx: Ctx): Promise<LakebaseCdfFeedPage> {
      if (query.projectId === undefined) throw new Refusal(400, 'invalid_schema', [{ field: 'projectId', reason: 'required' }]);
      if (!UUID.test(query.projectId)) throw notFound();
      await authorize(s, i, query.projectId, 'read', ctx);
      const rows = (await s.query<FeedRow>('SELECT * FROM dados.lakebase_cdf_feeds WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND ($4::text IS NULL OR branch_name=$4) ORDER BY created_at DESC, feed_id LIMIT 200',
        [s.tenantId, ws(i), query.projectId, query.branch ?? null])).rows;
      return assertValid<LakebaseCdfFeedPage>('LakebaseCdfFeedPage', { items: rows.map(view) });
    },
    async tables(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<LakebaseCdfTablePage> {
      const feed = await load(s, i, id);
      await authorize(s, i, feed.project_id, 'read', ctx);
      return assertValid<LakebaseCdfTablePage>('LakebaseCdfTablePage', { items: (await tablesOf(s, feed)).map(t => tableView(feed, t)) });
    },
    /** Disable: Deletes the slot (and revokes CONNECT from the reading role); the history is in the Catalog. */
    async disable(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Ctx): Promise<LakebaseCdfFeed> {
      const { cdf } = configured();
      const row = await load(s, i, id, true);
      await authorize(s, i, row.project_id, 'write', ctx);
      const operation = 'lakebase.cdf_feed.disable', hash = digest({ id, revision });
      const started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, operation, key, hash);
      if (started.replay) return view(row);
      if (row.revision !== revision) throw new Refusal(409, 'revision_conflict');
      if (row.state === 'DISABLED') throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'denied' }], { message: 'The feed is already disabled.' });
      try { await cdf.dropCdfSlot(row.database_name, row.feed_id); }
      catch (error) { throw new Refusal(503, 'dependency_unavailable', [], { message: `The replication slot could not be dropped: ${String((error as Error)?.message ?? error).slice(0, 300)}` }); }
      const updated = (await s.query<FeedRow>("UPDATE dados.lakebase_cdf_feeds SET state='DISABLED', message=NULL, slot_name=NULL, pending_lsn=NULL, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3 RETURNING *", [s.tenantId, ws(i), id])).rows[0]!;
      await s.query("UPDATE dados.lakebase_cdf_tables SET pending_run_id=NULL, pending_kind=NULL, pending_rows=NULL, pending_cursor=NULL, pending_last=NULL, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3", [s.tenantId, ws(i), id]);
      await audit(s, i, operation, row.project_id, ctx, { feedId: id });
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { id });
      return view(updated);
    },

    // ---- Second plane ----
    /** Scheduler (every ~5 s; each feed only walks when next_at has won): a short step by tenant open feed. */
    async tick(s: TenantSession, ctx: Ctx): Promise<number> {
      if (!options.cdf || !options.catalog || !options.runs) return 0;
      const rows = (await s.query<FeedRow>(`SELECT * FROM dados.lakebase_cdf_feeds WHERE tenant_id=$1 AND state = ANY($2::text[]) AND next_at <= clock_timestamp() ORDER BY next_at LIMIT 5 FOR UPDATE SKIP LOCKED`, [s.tenantId, OPEN])).rows;
      for (const row of rows) {
        await s.query('SAVEPOINT cdf_feed');
        try { await step(s, row, ctx); await s.query('RELEASE SAVEPOINT cdf_feed'); }
        catch (error) {
          await s.query('ROLLBACK TO SAVEPOINT cdf_feed');
          const fatal = isPermanentRefusal(error);
          if (fatal) await s.query("UPDATE dados.lakebase_cdf_feeds SET state='FAILED', message=$4, pending_lsn=NULL, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3", [s.tenantId, row.workspace_id, row.feed_id, describe(error)]);
          else await s.query("UPDATE dados.lakebase_cdf_feeds SET message=$4, next_at=clock_timestamp() + interval '30 seconds', updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3", [s.tenantId, row.workspace_id, row.feed_id, `Temporary problem, trying again: ${describe(error)}`.slice(0, 2000)]);
        }
      }
      return rows.length;
    },
  };

  function describe(error: unknown): string {
    if (error instanceof CdfRowTooLarge) return `A single row of "${error.table}" is too large to be written to the history table (about 1 MiB once encoded, or 100 000 characters in one row). The feed stopped to avoid losing data. Disable it, shrink or remove the row, and start it again.`;
    if (error instanceof CdfBatchTooLarge) return 'A single transaction in the source produced more changes than one read can carry (64 MiB). The feed stopped to avoid losing data. Disable it and start it again to take a new snapshot.';
    if (error instanceof Refusal) return (error.message && error.message !== error.code ? error.message : `The platform refused the operation (${error.code}${error.details[0]?.field ? `, ${error.details[0].field}` : ''}).`).slice(0, 2000);
    const code = (error as { code?: unknown })?.code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && error instanceof Error) return `PostgreSQL refused the operation: ${error.message}`.slice(0, 600);
    return 'The feed hit an unexpected problem.';
  }
  /** The revision (ETag/If-Match) only goes up when the feed state changes; the tick progress (LSN, next_at, message, counters) does not move it. */
  const setFeed = (s: TenantSession, feed: FeedRow, set: Partial<Record<'state' | 'message' | 'slot_name' | 'consistent_lsn' | 'confirmed_lsn' | 'pending_lsn', string | null>>, nextInMs: number, batch = false) => {
    const names = Object.keys(set), values = Object.values(set);
    return s.query(`UPDATE dados.lakebase_cdf_feeds SET ${names.map((n, k) => `${n}=$${k + 4}`).join(', ')}${names.length ? ',' : ''} ${batch ? 'last_batch_at=clock_timestamp(),' : ''} next_at=clock_timestamp() + ($${names.length + 4}::int * interval '1 millisecond'),
      ${set.state !== undefined ? `revision=revision+(CASE WHEN state IS DISTINCT FROM $${names.indexOf('state') + 4} THEN 1 ELSE 0 END),` : ''} updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3`, [s.tenantId, feed.workspace_id, feed.feed_id, ...values, nextInMs]);
  };
  const setTable = (s: TenantSession, feed: FeedRow, table: string, set: Record<string, unknown>) => {
    const names = Object.keys(set);
    return s.query(`UPDATE dados.lakebase_cdf_tables SET ${names.map((n, k) => `${n}=$${k + 5}`).join(', ')}, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND feed_id=$3 AND source_table=$4`,
      [s.tenantId, feed.workspace_id, feed.feed_id, table, ...Object.values(set).map(v => v !== null && typeof v === 'object' ? JSON.stringify(v) : v)]);
  };
  const noPending = { pending_run_id: null, pending_kind: null, pending_rows: null, pending_cursor: null, pending_last: null };
  const identityOf = (s: TenantSession, row: FeedRow) => executionIdentity(s, { tenantId: s.tenantId, workspaceId: row.workspace_id, subjectId: row.created_by, subjectKind: row.created_by_kind, groups: [], purpose: row.created_purpose,
    sessionExpiresAt: new Date(now().getTime() + 600_000).toISOString() }, { refreshPrincipal: true });

  async function runState(s: TenantSession, identity: ResolvedIdentity, runId: string, ctx: Ctx): Promise<'running' | 'succeeded' | 'failed'> {
    // A large batch turns several runs; the column guards comma separated ids. Anyone in progress = wait; without any in progress, any failure = redo.
    let failed = false, running = false;
    for (const { id } of partsOf(runId)) {
      const got = await options.runs!.getRun(s, identity, id, ctx);
      // Only 404 (non-existent run) is a failure; a passing error of getRun counts as in progress and the check repeats.
      if (!got.ok) { if ((got.refusal as { status?: number }).status === 404) failed = true; else running = true; continue; }
      const state = got.value.state as string;
      if (state === 'succeeded') continue;
      if (['failed', 'canceled', 'expired'].includes(state)) failed = true; else running = true;
    }
    return running ? 'running' : failed ? 'failed' : 'succeeded';
  }
  /** A summary reason for a lot's run failure (the message the engine saved on the run) for the table message. */
  async function failureReason(s: TenantSession, identity: ResolvedIdentity, runId: string, ctx: Ctx): Promise<string> {
    for (const { id } of partsOf(runId)) {
      const got = await options.runs!.getRun(s, identity, id, ctx);
      if (!got.ok) continue;
      const failure = got.value.failure as { message?: string; code?: string } | undefined;
      if (['failed', 'canceled', 'expired'].includes(got.value.state as string)) return shortReason(failure?.message ?? (failure?.code ? `the run ended with ${failure.code}` : `the run ended as ${got.value.state}`));
    }
    return 'the run did not finish';
  }
  /** Admits the run that adds the lines to the history. The key is stable: repeat the same step returns the same run without resaving. */
  async function submitRows(s: TenantSession, identity: ResolvedIdentity, table: TableRow, rows: (string | null)[][], key: string, ctx: Ctx): Promise<string> {
    const dataset = table.dataset_id!;
    const parameters = parametersOf(table, rows);
    await ensureOwnerRead(s, { actor: identity.principal, requestId: ctx.requestId }, { workspaceId: ws(identity), datasetId: dataset, subject: { kind: identity.principal.subjectKind as 'human' | 'service', id: identity.principal.subjectId }, columns: [...table.columns.map(c => c.name), ...META] });
    const definition = await ensureDefinition(s, identity.principal, ctx.requestId, dataset, table.columns);
    const outcome = await options.runs!.submit(s, identity, { definition, runtime: { tenantId: s.tenantId, workspaceId: ws(identity), kind: 'runtime', id: 'python-3.12', version: '1' }, inputs: [], parameters, budget: publishBudget(paramBytes(parameters)) }, { key, requestId: ctx.requestId });
    if (!outcome.ok) throw outcome.refusal;
    return outcome.value.run.ref.id;
  }
  /** Run parameters, how admission gets them. */
  function parametersOf(table: TableRow, rows: (string | null)[][]): Record<string, { type: 'string'; value: string }> {
    // The complete output scheme (nullable, timezone): the writer Parquet of the worker requires `nullable` in each column and `timezone` UTC in timestamps.
    const columns = historySchema(table.columns).columns;
    const parameters: Record<string, { type: 'string'; value: string }> = { dataset: { type: 'string', value: table.dataset_id! }, columns: { type: 'string', value: JSON.stringify(columns) } };
    chunkRows(rows).forEach((text, n) => { parameters[`rows_${n}`] = { type: 'string', value: text }; });
    return parameters;
  }
  /** Size measured as the intake measures (spec.ts checkParameters): canonical form in UTF-8. */
  const paramBytes = (parameters: Record<string, { type: 'string'; value: string }>) => Buffer.byteLength(canonical(parameters), 'utf8');
  const rowsFit = (table: TableRow, rows: (string | null)[][]) => {
    const p = parametersOf(table, rows);
    return paramBytes(p) <= inputLimit() && Object.values(p).every(v => v.value.length <= TYPED_VALUE_CHARS);
  };
  /** Split the lines in order into parts that fit into a run. A single line above the ceiling: CdfRowTooLarge. */
  function splitRows(table: TableRow, rows: (string | null)[][]): (string | null)[][][] {
    if (rowsFit(table, rows)) return [rows];
    if (rows.length <= 1) throw new CdfRowTooLarge(table.source_table);
    const mid = Math.ceil(rows.length / 2);
    return [...splitRows(table, rows.slice(0, mid)), ...splitRows(table, rows.slice(mid))];
  }
  /** One or more runs, in order; returns "run:linhas" from each part separated by comma. */
  async function submitAll(s: TenantSession, identity: ResolvedIdentity, table: TableRow, rows: (string | null)[][], key: string, ctx: Ctx, previous?: string): Promise<string> {
    const ids: string[] = [];
    const parts = splitRows(table, rows);
    // Retentative: the same lot must divide into the same parts (even number and same count of lines); those that have successfully finished remain as they are (the history only adds).
    const before = previous ? partsOf(previous) : [];
    if (previous && (before.length !== parts.length || before.some((b, n) => b.rows !== null && b.rows !== parts[n]!.length))) throw new CdfLayoutChanged(table.source_table);
    for (const [n, part] of parts.entries()) {
      if (before[n] && await runState(s, identity, before[n].id, ctx) === 'succeeded') { ids.push(`${before[n].id}:${part.length}`); continue; }
      ids.push(`${await submitRows(s, identity, table, part, `${key}:p${n}`, ctx)}:${part.length}`);
    }
    return ids.join(',');
  }
  const metaRow = (type: string, lsn: string | null, xid: string | null, at: string, sort: string) => [type, lsn, xid, at, sort];
  /** Lines of a change history, in the order of the columns of the destination. */
  function historyRows(table: TableRow, change: CdfChange): (string | null)[][] {
    return toHistoryRows(change).map((h, n) => {
      let values = h.values;
      if (h._pg_change_type === 'update_postimage' && change.unchangedToast.length) values = { ...values, ...Object.fromEntries(change.unchangedToast.map(c => [c, change.oldValues?.[c] ?? null])) };
      return [...table.columns.map(c => cell(c, values[c.name])), ...metaRow(h._pg_change_type, h._pg_lsn, h._pg_xid, h._timestamp, `${lsnHex(change.lsn)}:${String(n).padStart(2, '0')}`)] as (string | null)[];
    });
  }
  const sizeOf = (rows: unknown[][]) => Buffer.byteLength(JSON.stringify(rows));

  /** Creates the history table in the Catalog: lb_<table>_history, with numerical suffix if the name already exists. */
  async function createTarget(s: TenantSession, identity: ResolvedIdentity, feed: FeedRow, table: string, ctx: Ctx): Promise<{ name: string; datasetId: string }> {
    const catalog = options.catalog!;
    const base = `lb_${table.toLowerCase().replace(/[^a-z0-9_]/g, '_')}_history`.slice(0, 63);
    for (let n = 0; n < 100; n++) {
      const suffix = n === 0 ? '' : `_${n}`, name = base.slice(0, 63 - suffix.length) + suffix;
      if (await catalog.tableExists(s, ws(identity), { catalog: feed.target_catalog, schema: feed.target_schema, table: name })) continue;
      const asset = await catalog.createAsset(s, identity, { parent: null, kind: 'dataset', name, classification: 'internal' }, `cdf-asset:${feed.feed_id}:${table}`, { ...ctx, tableSchema: { catalog: feed.target_catalog, schema: feed.target_schema } });
      if (asset instanceof Denied) throw asset.refusal;
      await catalog.registerTable(s, ws(identity), { catalog: feed.target_catalog, schema: feed.target_schema, table: name, datasetId: asset.ref.id, createdBy: identity.principal.subjectId, now: now(), ownershipActor: identity.principal, requestId: ctx.requestId });
      return { name, datasetId: asset.ref.id };
    }
    throw new Refusal(409, 'invalid_transition', [], { message: `No free name for the history table of "${table}".` });
  }

  async function step(s: TenantSession, feed: FeedRow, ctx: Ctx): Promise<void> {
    const { cdf } = { cdf: options.cdf! };
    const failFeed = (message: string) => setFeed(s, feed, { state: 'FAILED', message, pending_lsn: null }, 60_000);
    const identity = await identityOf(s, feed);
    if (!identity) return void await failFeed('The person who started this feed no longer has access to the workspace.');
    const access = await lakebaseProjectAccess(s, identity, feed.project_id, options.policy, ctx);
    if (!access || !await access('write')) return void await failFeed('The person who started this feed no longer has Can manage on the Datacube Database project.');
    const dest = await destination(s, feed.workspace_id, feed.project_id, feed.branch_name).catch(error => error instanceof Refusal ? error : Promise.reject(error));
    if (dest instanceof Refusal) return void await failFeed(dest.message || 'The source is not available.');
    if (dest.compute !== 'ACTIVE') return void await setFeed(s, feed, { message: 'The compute is suspended; the feed resumes when it is started.' }, 30_000);
    const db = feed.database_name;

    if (feed.state === 'STARTING') {
      // The slot is born before any table reading: anything that changes from now on waits in the slot.
      const slot = await cdf.createCdfSlot(db, feed.feed_id);
      const found = await cdf.describeSchema(dest.physical, db, configured().asOwner, feed.source_schema);
      let eligible = 0;
      for (const t of found) {
        const columns: Col[] = t.columns.map(c => ({ name: c.name, pgType: c.pgType, type: logicalTypeOf(c.pgType) }));
        const skip = t.partitioned ? 'Partitioned tables are not supported.' : t.partition ? 'Partitions of a partitioned table are not supported.'
          : !t.replicaIdentityFull ? `The table does not have REPLICA IDENTITY FULL, so it was left out. Run ALTER TABLE "${feed.source_schema}"."${t.table}" REPLICA IDENTITY FULL on the source and start a new feed.`
          : !t.hasRows ? 'The table has no rows yet; a table needs at least one row to be included.'
          : t.columns.some(c => META.includes(c.name)) ? 'The table has a column whose name is reserved for the history table (pg_change_type, pg_lsn, pg_xid, pg_timestamp or pg_sort_by).'
          : t.columns.find(c => !COLUMN_NAME.test(c.name)) ? `The column "${t.columns.find(c => !COLUMN_NAME.test(c.name))!.name}" has a name the Catalog does not accept (letters, digits, _ . : - ; it must start with a letter or digit).` : null;
        if (skip) {
          await s.query("INSERT INTO dados.lakebase_cdf_tables(tenant_id, workspace_id, feed_id, source_table, state, message, columns) VALUES($1,$2,$3,$4,'Skipped',$5,$6::jsonb)", [s.tenantId, feed.workspace_id, feed.feed_id, t.table, skip, JSON.stringify(columns)]);
          continue;
        }
        const target = await createTarget(s, identity, feed, t.table, ctx);
        await s.query("INSERT INTO dados.lakebase_cdf_tables(tenant_id, workspace_id, feed_id, source_table, target_table, dataset_id, state, columns) VALUES($1,$2,$3,$4,$5,$6,'Snapshotting',$7::jsonb)",
          [s.tenantId, feed.workspace_id, feed.feed_id, t.table, target.name, target.datasetId, JSON.stringify(columns)]);
        eligible++;
      }
      if (!eligible) {
        await cdf.dropCdfSlot(db, feed.feed_id);
        const reasons = (await tablesOf(s, feed)).map(t => `${t.source_table}: ${t.message}`).join(' ');
        return void await setFeed(s, feed, { state: 'FAILED', message: (found.length ? `No table of the schema can be replicated. ${reasons}` : `The schema "${feed.source_schema}" has no tables.`).slice(0, 2000), slot_name: null }, 60_000);
      }
      await setFeed(s, feed, { state: 'SNAPSHOTTING', message: null, slot_name: slot.slot, consistent_lsn: slot.consistentPoint, confirmed_lsn: slot.consistentPoint }, 0);
      await audit(s, identity, 'lakebase.cdf_feed.started', feed.project_id, ctx, { feedId: feed.feed_id, tables: eligible, consistentLsn: slot.consistentPoint });
      return;
    }

    const tables = await tablesOf(s, feed);
    if (feed.state === 'SNAPSHOTTING') {
      let waiting = false;
      for (const t of tables.filter(x => x.state === 'Snapshotting')) {
        if (t.pending_run_id) {
          const state = await runState(s, identity, t.pending_run_id, ctx);
          if (state === 'running') { waiting = true; continue; }
          if (state === 'failed') {
            if (t.attempts + 1 >= MAX_ATTEMPTS) { await setTable(s, feed, t.source_table, { state: 'Failed', message: `Writing the snapshot to the Catalog failed repeatedly: ${await failureReason(s, identity, t.pending_run_id, ctx)}`.slice(0, 2000), ...noPending }); continue; }
            await setTable(s, feed, t.source_table, { attempts: t.attempts + 1, ...noPending });
            t.attempts++; t.pending_run_id = null;
          } else {
            const written = Number(t.rows_written) + (t.pending_rows ?? 0);
            if (t.pending_last) { await setTable(s, feed, t.source_table, { state: 'Streaming', rows_written: written, snapshot_cursor: t.pending_cursor, last_lsn: feed.consistent_lsn, attempts: 0, ...noPending }); continue; }
            await setTable(s, feed, t.source_table, { rows_written: written, snapshot_cursor: t.pending_cursor, attempts: 0, ...noPending });
            t.rows_written = String(written); t.snapshot_cursor = t.pending_cursor; t.pending_run_id = null;
          }
        }
        // Next page: reads maximum SNAPSHOT_PAGE_ROWS lines and reduces up to fit on run.
        const page = await cdf.snapshotPage(dest.physical, db, configured().asOwner, feed.source_schema, t.source_table, t.columns.map(c => c.name), t.snapshot_cursor, SNAPSHOT_PAGE_ROWS);
        if (!page.rows.length) { await setTable(s, feed, t.source_table, { state: 'Streaming', last_lsn: feed.consistent_lsn, ...noPending }); continue; }
        const stamp = now().toISOString();
        let out = page.rows.map((r, n) => [...t.columns.map((c, k) => cell(c, r[k])), ...metaRow('insert', feed.consistent_lsn, null, stamp, `${lsnHex(feed.consistent_lsn ?? '0/0')}:snap:${String(n).padStart(10, '0')}`)] as (string | null)[]);
        let used = out.length;
        while (used > 1 && !rowsFit(t, out.slice(0, used))) used = Math.floor(used / 2);
        if (!rowsFit(t, out.slice(0, used))) { await setTable(s, feed, t.source_table, { state: 'Failed', message: 'A row of this table is too large to be written to the history table.', ...noPending }); continue; }
        out = out.slice(0, used);
        const last = used === page.rows.length && page.rows.length < SNAPSHOT_PAGE_ROWS, cursor = page.ctids[used - 1]!;
        const runId = await submitRows(s, identity, t, out, `cdf-snap:${feed.feed_id}:${t.source_table}:${(t.snapshot_cursor ?? 'start').replace(/[^0-9a-z]/gi, '_')}:${t.attempts}:${randomUUID().slice(0, 8)}`, ctx);
        await setTable(s, feed, t.source_table, { pending_run_id: runId, pending_kind: 'snapshot', pending_rows: used, pending_cursor: cursor, pending_last: last });
        waiting = true;
      }
      const left = (await tablesOf(s, feed)).filter(t => t.state === 'Snapshotting').length;
      if (!left) {
        await setFeed(s, feed, { state: 'STREAMING', message: null }, 0);
        await audit(s, identity, 'lakebase.cdf_feed.streaming', feed.project_id, ctx, { feedId: feed.feed_id });
      } else await setFeed(s, feed, {}, waiting ? pollMs : 0);
      return;
    }

    // ---- STREAMING ----
    const streaming = tables.filter(t => t.state === 'Streaming');
    if (tables.some(t => t.state === 'Snapshotting')) return void await setFeed(s, feed, { state: 'SNAPSHOTTING' }, 0);
    // Lot in recording: wait for the runs; with everyone ready the slot advances (ack) and the batch becomes confirmed.
    if (feed.pending_lsn) {
      let waiting = false;
      for (const t of streaming.filter(x => x.pending_run_id)) {
        const state = await runState(s, identity, t.pending_run_id!, ctx);
        if (state === 'running') { waiting = true; continue; }
        if (state === 'succeeded') continue;
        if (t.attempts + 1 >= MAX_ATTEMPTS) { await setTable(s, feed, t.source_table, { state: 'Failed', message: `Writing changes to the Catalog failed repeatedly; this table left the feed: ${await failureReason(s, identity, t.pending_run_id!, ctx)}`.slice(0, 2000), ...noPending }); t.state = 'Failed'; continue; }
        // Redo the batch of this table (same window, new key): reload the slot to the recorded limit.
        const again = await cdf.readCdfChanges(db, feed.feed_id, CHANGES_PER_READ * 4, { consume: false });
        const rows = again.changes.filter(c => c.schema === feed.source_schema && c.table === t.source_table && lsnNumber(c.commitLsn) > lsnNumber(feed.confirmed_lsn ?? '0/0') && lsnNumber(c.commitLsn) <= lsnNumber(feed.pending_lsn!)).flatMap(c => historyRows(t, c));
        let runId: string;
        try { runId = await submitAll(s, identity, t, rows, `cdf-chg:${feed.feed_id}:${t.source_table}:${feed.pending_lsn!.replace('/', '_')}:${t.attempts + 1}:${randomUUID().slice(0, 8)}`, ctx, t.pending_run_id!); }
        catch (error) {
          if (!(error instanceof CdfLayoutChanged)) throw error;
          await setTable(s, feed, t.source_table, { state: 'Failed', message: 'The batch layout changed during retry; restart the feed.', ...noPending }); t.state = 'Failed'; continue;
        }
        await setTable(s, feed, t.source_table, { pending_run_id: runId, attempts: t.attempts + 1 });
        waiting = true;
      }
      if (waiting) return void await setFeed(s, feed, {}, pollMs);
      await cdf.ackCdfChanges(db, feed.feed_id, feed.pending_lsn);
      for (const t of streaming.filter(x => x.pending_run_id && x.state === 'Streaming')) await setTable(s, feed, t.source_table, { rows_written: Number(t.rows_written) + (t.pending_rows ?? 0), last_lsn: feed.pending_lsn, attempts: 0, ...noPending });
      return void await setFeed(s, feed, { confirmed_lsn: feed.pending_lsn, pending_lsn: null, message: null }, batchMs, true);
    }

    let read;
    try { read = await cdf.readCdfChanges(db, feed.feed_id, CHANGES_PER_READ, { consume: false }); }
    catch (error) {
      if (!(error instanceof CdfSlotLost)) throw error;
      // Slot invalidated: changes have been lost. New slot and new snapshot of tables.
      const slot = await cdf.createCdfSlot(db, feed.feed_id);
      for (const t of tables.filter(x => x.state === 'Streaming' || x.state === 'Failed')) await setTable(s, feed, t.source_table, { state: 'Snapshotting', message: null, snapshot_cursor: null, attempts: 0, ...noPending });
      await setFeed(s, feed, { state: 'SNAPSHOTTING', message: 'The replication slot was lost, so the tables are being copied again.', slot_name: slot.slot, consistent_lsn: slot.consistentPoint, confirmed_lsn: slot.consistentPoint, pending_lsn: null }, 0);
      await audit(s, identity, 'lakebase.cdf_feed.slot_lost', feed.project_id, ctx, { feedId: feed.feed_id });
      return;
    }
    const confirmed = lsnNumber(feed.confirmed_lsn ?? '0/0');
    let fresh = read.changes.filter(c => lsnNumber(c.commitLsn) > confirmed);
    const byTable = new Map(streaming.map(t => [t.source_table, t]));
    // Change of columns (name, order or type) in a table. The old record (delete) omits the NULL columns: only insert and update, which bring the whole new record, say layout.
    const layoutOf = (c: CdfChange) => {
      const t = c.schema === feed.source_schema ? byTable.get(c.table) : undefined;
      if (!t || c.op === 'truncate' || c.op === 'delete') return null;
      const same = c.columns.length === t.columns.length && c.columns.every((x, k) => x.name === t.columns[k]!.name && normalType(x.type) === normalType(t.columns[k]!.pgType));
      return same ? null : t;
    };
    let bad: CdfChange | null = null;
    for (const c of fresh) if (layoutOf(c) && (bad === null || lsnNumber(c.commitLsn) < lsnNumber(bad.commitLsn))) bad = c;
    let readUpTo = read.lastCommitLsn;
    if (bad) {
      const badAt = lsnNumber(bad.commitLsn);
      const earlier = fresh.filter(c => lsnNumber(c.commitLsn) < badAt);
      if (earlier.length) {
        // The changes prior to the new layout have the old layout: record and confirm first (the slot advances to the commit prior to the new layout). Snapshot comes in the next cycle.
        fresh = earlier;
        readUpTo = read.changes.filter(c => lsnNumber(c.commitLsn) < badAt).map(c => c.commitLsn).reduce((m, x) => lsnNumber(x) > lsnNumber(m) ? x : m);
      } else {
        const t = layoutOf(bad)!;
        const columns: Col[] = bad.columns.map(x => ({ name: x.name, pgType: x.type, type: logicalTypeOf(x.type) }));
        if (columns.some(x => META.includes(x.name))) { await setTable(s, feed, t.source_table, { state: 'Failed', message: 'A column name is reserved for the history table.', ...noPending }); return void await setFeed(s, feed, {}, 0); }
        await setTable(s, feed, t.source_table, { state: 'Snapshotting', message: 'The columns changed, so the table is being copied again.', columns, snapshot_cursor: null, attempts: 0, ...noPending });
        return void await setFeed(s, feed, { state: 'SNAPSHOTTING' }, 0);
      }
    }
    // Mount the batch by whole transaction (even commit LSN), within what fits in a run per table.
    const batch = new Map<string, (string | null)[][]>();
    let upto: string | null = null;
    const groups = new Map<string, CdfChange[]>();
    for (const c of fresh) groups.set(c.commitLsn, [...(groups.get(c.commitLsn) ?? []), c]);
    for (const [commit, changes] of [...groups].sort((a, b) => Number(lsnNumber(a[0]) - lsnNumber(b[0])))) {
      const add = new Map<string, (string | null)[][]>();
      for (const c of changes) {
        const t = c.schema === feed.source_schema ? byTable.get(c.table) : undefined;
        if (t) add.set(t.source_table, [...(add.get(t.source_table) ?? []), ...historyRows(t, c)]);
      }
      // The first transaction always enters (if large, turns several runs); the following only fit on the same roof.
      const fits = [...add].every(([name, rows]) => sizeOf([...(batch.get(name) ?? []), ...rows]) <= inputLimit());
      if (!fits && upto !== null) break;
      for (const [name, rows] of add) batch.set(name, [...(batch.get(name) ?? []), ...rows]);
      upto = commit;
    }
    if (upto === null) {
      // Nothing new for this feed (changes from other schemas or already recorded): the slot advances to not retain WAL.
      if (readUpTo) await cdf.ackCdfChanges(db, feed.feed_id, readUpTo);
      return void await setFeed(s, feed, readUpTo && lsnNumber(readUpTo) > confirmed ? { confirmed_lsn: readUpTo } : {}, batchMs);
    }
    for (const [name, rows] of batch) {
      const t = byTable.get(name)!;
      if (!rows.length) continue;
      const runId = await submitAll(s, identity, t, rows, `cdf-chg:${feed.feed_id}:${name}:${upto.replace('/', '_')}:0:${randomUUID().slice(0, 8)}`, ctx);
      await setTable(s, feed, name, { pending_run_id: runId, pending_kind: 'changes', pending_rows: rows.length, attempts: 0 });
    }
    await setFeed(s, feed, { pending_lsn: upto }, pollMs);
  }
  return service;
}
export type CdfFeeds = ReturnType<typeof createCdfFeeds>;
