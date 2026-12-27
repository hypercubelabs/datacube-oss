// DAT-103: Data Quality Monitoring. Setting up by schema, actual scan (freshness, completeness, percentage null, slices),
// incidents, overview, batch health and table details. Data read only by the catalog path (saved + engine run + readResult).
// The person who writes is always a subject with MANAGE; who reads, with SELECT in the table or BROWSE in the catalog. Audit in each writing.
import { createHash, randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertIdempotencyKey, beginIdempotent, Denied, finishIdempotent, governanceAccess } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { LineagePage, Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { NotificationsService } from '@datacube/notifications';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import { workspacePrincipalEmail } from '@datacube/identity';
import { executionIdentity } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { readLineage } from '../modules/catalog-lineage.ts';
import * as stats from './stats.ts';

export type Ctx = { requestId: string };
export interface QualityDeps { catalog: CatalogService; runs: RunsService; queries: QueriesService; policy: DecideOptions; notifications?: NotificationsService; now?: () => Date }
type Recipient = { kind: 'user' | 'destination'; id: string };
export interface MonitorRow {
  tenant_id: string; workspace_id: string; catalog_name: string; schema_name: string; anomaly_detection: boolean; slices: string[]; alerts_enabled: boolean;
  recipients: Recipient[]; excluded_tables: string[]; owner_subject_id: string; owner_kind: Principal['subjectKind']; owner_purpose: string; revision: number;
  created_by: string; created_at: Date; updated_by: string; updated_at: Date; next_scan_at: Date;
}
interface TableRow { table_id: string; catalog_name: string; schema_name: string; table_name: string; dataset_id: string }
interface ScanRow {
  scan_id: string; table_id: string; catalog_name: string; schema_name: string; table_name: string; dataset_id: string; version_no: number; state: 'pending' | 'done'; status: 'healthy' | 'unhealthy' | 'training' | 'error';
  reasons: string[]; run_id: string | null; started_at: Date; scanned_at: Date | null; committed_at: Date | null; freshness: stats.FreshnessResult | null;
  completeness: { table: stats.CompletenessResult; slices: Array<stats.CompletenessResult & { column: string; value: string }>; nulls?: stats.NullResult[] } | null;
  null_pcts: Record<string, number> | null; null_counts: Record<string, number> | null; slice_results: { columns: string[]; values: Record<string, Record<string, number>>; whole: string[] } | null;
  rows_total: string | null; rows_written: string | null; root_cause: RootCause; impact: 'high' | 'medium' | 'low' | null; downstream_tables: number; downstream_queries: number; error: string | null;
}
interface IncidentRow {
  incident_id: string; table_id: string; catalog_name: string; schema_name: string; table_name: string; first_detected_at: Date; reasons: string[];
  assigned_to: string | null; assigned_until: Date | null; dismissed_until: Date | null; resolved_at: Date | null; resolution: 'auto_resolved' | 'not_an_issue' | null; alerted_at: Date | null;
}
type RootCause = { kind: 'job' | 'table'; id: string; name: string; detail: string } | null;
const sevenDays = 7 * stats.dayMs;
const hidden = () => new Refusal(404, 'not_found');
const invalid = (field = 'body', reason: 'invalid' | 'required' = 'invalid') => new Refusal(400, 'invalid_schema', [{ field, reason }]);
const iso = (d: Date | null) => d?.toISOString() ?? null;
const sha = (...parts: string[]) => createHash('sha256').update(parts.join('\n')).digest('hex');
export const parseSchema = (full: string) => { const m = /^([^.]+)\.([a-z0-9][a-z0-9_]{0,62})$/.exec(full); if (!m) throw invalid('schema'); return { catalog: m[1]!, schema: m[2]! }; };
export const parseTable = (full: string) => { const m = /^([^.]+)\.([a-z0-9][a-z0-9_]{0,62})\.([a-z0-9][a-z0-9_]{0,62})$/.exec(full); if (!m) throw invalid('table'); return { catalog: m[1]!, schema: m[2]!, table: m[3]! }; };
const budget = { cpuMillis: 30_000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 120, inputBytes: 1024 ** 2, outputBytes: 1024 ** 2, egressHosts: [], maxCalls: 0 };

export function createQualityCore(deps: QualityDeps) {
  const { catalog, runs, queries } = deps, now = deps.now ?? (() => new Date()), gov = { policy: deps.policy };
  const full = (t: { catalog_name: string; schema_name: string; table_name: string }) => `${t.catalog_name}.${t.schema_name}.${t.table_name}`;
  const rowsOf = async <T>(s: TenantSession, sql: string, params: unknown[]) => ((await s.query<any>(sql, params)).rows as T[]);

  /** MANAGE in the schema or parent catalog (owner, admin or grant). Denied and nonexistent respond equal. */
  async function manage(s: TenantSession, i: ResolvedIdentity, catalogName: string, schema: string, ctx: Ctx, write = true): Promise<void> {
    const exists = await s.query('SELECT 1 FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4', [s.tenantId, i.principal.workspaceId, catalogName, schema]);
    if (!exists.rowCount) throw hidden();
    try { await governanceAccess(gov, s, i, 'schema', `${catalogName}.${schema}`, write, ctx); return; } catch (e) { if (!(e instanceof Refusal && e.status === 404)) throw e; }
    await governanceAccess(gov, s, i, 'catalog', catalogName, write, ctx);
  }
  const canManage = async (s: TenantSession, i: ResolvedIdentity, c: string, sc: string, ctx: Ctx) => { try { await manage(s, i, c, sc, ctx); return true; } catch (e) { if (e instanceof Refusal && e.status === 404) return false; throw e; } };
  /** SELECT in the table (the decision of the catalogue) or BROWSE in the catalogue. */
  function visibility(s: TenantSession, i: ResolvedIdentity, ctx: Ctx) {
    const browse = new Map<string, boolean>();
    return async (t: { catalog_name: string; schema_name: string; table_name: string }): Promise<boolean> => {
      const found = await catalog.tableAccess(s, i, { catalog: t.catalog_name, schema: t.schema_name, table: t.table_name }, ctx);
      if (!(found instanceof Denied)) return true;
      if (!browse.has(t.catalog_name)) browse.set(t.catalog_name, await governanceAccess(gov, s, i, 'catalog', t.catalog_name, false, ctx).then(() => true, (e: unknown) => { if (e instanceof Refusal && e.status === 404) return false; throw e; }));
      return browse.get(t.catalog_name)!;
    };
  }
  const audit = async (s: TenantSession, i: ResolvedIdentity, operation: string, kind: string, id: string, ctx: Ctx, payload: Record<string, unknown> = {}) =>
    record(s, { principal: i.principal, operation, resource: { kind, id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, deps.policy.versionKey), requestId: ctx.requestId, payload });

  const monitorOf = async (s: TenantSession, ws: string, c: string, sc: string, lock = false) =>
    (await rowsOf<MonitorRow>(s, `SELECT * FROM dados.quality_schema_monitors WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, c, sc]))[0];
  const monitorDto = (c: string, sc: string, r: MonitorRow | undefined) => r ? {
    catalog: c, schema: sc, enabled: r.anomaly_detection, anomalyDetection: r.anomaly_detection, slices: r.slices, alertsEnabled: r.alerts_enabled, recipients: r.recipients, excludedTables: r.excluded_tables,
    revision: r.revision, createdBy: r.created_by, updatedBy: r.updated_by, updatedAt: r.updated_at.toISOString(),
  } : { catalog: c, schema: sc, enabled: false, anomalyDetection: false, slices: [], alertsEnabled: false, recipients: [], excludedTables: [], revision: 0, createdBy: null, updatedBy: null, updatedAt: null };

  async function validateRequest(s: TenantSession, i: ResolvedIdentity, raw: unknown, ctx: Ctx) {
    if (!isValid('QualitySchemaMonitorRequest', raw)) throw invalid();
    const b = raw as { anomalyDetection: boolean; slices: string[]; alertsEnabled: boolean; recipients: Recipient[]; excludedTables: string[] };
    if (b.alertsEnabled && !b.recipients.length) throw invalid('recipients', 'required');
    if (new Set(b.recipients.map(r => r.kind + ':' + r.id)).size !== b.recipients.length) throw invalid('recipients');
    for (const r of b.recipients) if (r.kind === 'destination') { if (!deps.notifications) throw new Refusal(503, 'dependency_unavailable'); await deps.notifications.checkUse(s, i, r.id, ctx); }
    return b;
  }
  async function saveOne(s: TenantSession, i: ResolvedIdentity, catalogName: string, schema: string, b: Awaited<ReturnType<typeof validateRequest>>, expected: number | null, ctx: Ctx): Promise<MonitorRow> {
    const ws = i.principal.workspaceId;
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`quality\n${s.tenantId}\n${ws}\n${catalogName}.${schema}`]);
    const prior = await monitorOf(s, ws, catalogName, schema, true);
    if (expected !== null && (prior?.revision ?? 0) !== expected) throw new Refusal(409, 'revision_conflict');
    const row = (await rowsOf<MonitorRow>(s, `INSERT INTO dados.quality_schema_monitors(tenant_id,workspace_id,catalog_name,schema_name,anomaly_detection,slices,alerts_enabled,recipients,excluded_tables,owner_subject_id,owner_kind,owner_purpose,revision,created_by,updated_by,next_scan_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$10,$10,clock_timestamp()) ON CONFLICT(tenant_id,workspace_id,catalog_name,schema_name) DO UPDATE SET anomaly_detection=EXCLUDED.anomaly_detection,slices=EXCLUDED.slices,
      alerts_enabled=EXCLUDED.alerts_enabled,recipients=EXCLUDED.recipients,excluded_tables=EXCLUDED.excluded_tables,owner_subject_id=EXCLUDED.owner_subject_id,owner_kind=EXCLUDED.owner_kind,owner_purpose=EXCLUDED.owner_purpose,
      revision=dados.quality_schema_monitors.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp(),next_scan_at=clock_timestamp() RETURNING *`,
      [s.tenantId, ws, catalogName, schema, b.anomalyDetection, JSON.stringify([...new Set(b.slices)]), b.alertsEnabled, JSON.stringify(b.recipients), JSON.stringify([...new Set(b.excludedTables)]), i.principal.subjectId, i.principal.subjectKind, i.principal.purpose]))[0]!;
    await audit(s, i, 'data-quality.schema.save', 'schema', `${catalogName}.${schema}`, ctx, { revision: row.revision, anomalyDetection: b.anomalyDetection, slices: b.slices.length, alerts: b.alertsEnabled });
    return row;
  }

  async function tablesOf(s: TenantSession, ws: string, mon: Pick<MonitorRow, 'catalog_name' | 'schema_name'>): Promise<TableRow[]> {
    return rowsOf<TableRow>(s, 'SELECT table_id,catalog_name,schema_name,table_name,dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 ORDER BY table_name', [s.tenantId, ws, mon.catalog_name, mon.schema_name]);
  }
  const resultTables = (t: { table_name: string }) => /_(profile|drift)_metrics$/.test(t.table_name);

  // --------scan ----------
  async function insertScan(s: TenantSession, ws: string, t: TableRow, v: number, fields: { state: 'pending' | 'done'; status: ScanRow['status']; runId?: string | null; error?: string | null; committedAt?: Date | null }) {
    const id = randomUUID();
    await s.query(`INSERT INTO dados.quality_table_scans(tenant_id,workspace_id,scan_id,table_id,catalog_name,schema_name,table_name,dataset_id,version_no,state,status,run_id,error,committed_at,scanned_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,CASE WHEN $10='done' THEN clock_timestamp() END)`, [s.tenantId, ws, id, t.table_id, t.catalog_name, t.schema_name, t.table_name, t.dataset_id, v, fields.state, fields.status, fields.runId ?? null, fields.error ?? null, fields.committedAt ?? null]);
    return id;
  }
  async function head(s: TenantSession, ws: string, datasetId: string) {
    return (await rowsOf<{ version_no: number; committed_at: Date; schema_def: { columns: Array<{ name: string; type: string }> }; snapshot_operation: string | null }>(s,
      'SELECT version_no,committed_at,schema_def,snapshot_operation FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1', [s.tenantId, ws, datasetId]))[0];
  }
  /** Evaluate the table now and save a scan. Only read the data when there is new version (or new slices); or reuse the last reading. */
  async function scanTable(s: TenantSession, i: ResolvedIdentity, mon: MonitorRow, t: TableRow, ctx: Ctx): Promise<ScanRow['status']> {
    const ws = i.principal.workspaceId, h = await head(s, ws, t.dataset_id);
    if (!h) return 'error';
    if ((await rowsOf(s, "SELECT 1 FROM dados.quality_table_scans WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND state='pending'", [s.tenantId, ws, t.table_id])).length) return 'training';
    const last = (await rowsOf<ScanRow>(s, 'SELECT * FROM dados.quality_table_scans WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND state=$4 AND rows_total IS NOT NULL ORDER BY started_at DESC LIMIT 1', [s.tenantId, ws, t.table_id, 'done']))[0];
    const columns = h.schema_def.columns.map(c => c.name), wanted = mon.slices.filter(c => columns.includes(c));
    const sameSlices = last?.slice_results && JSON.stringify([...last.slice_results.columns].sort()) === JSON.stringify([...wanted].sort());
    if (last && last.version_no >= h.version_no && sameSlices) return finish(s, i, mon, t, h, null, ctx);
    const found = await catalog.tableAccess(s, i, { catalog: t.catalog_name, schema: t.schema_name, table: t.table_name }, ctx);
    if (found instanceof Denied) { await insertScan(s, ws, t, h.version_no, { state: 'done', status: 'error', error: 'access_denied', committedAt: h.committed_at }); return 'error'; }
    const allowed = new Set(found.access.decision.allowedColumns), cols = columns.filter(c => allowed.has(c));
    const sql = stats.scanSql(t.dataset_id, cols, wanted.filter(c => allowed.has(c)));
    const queryId = `sample-quality-${sha(ws, t.dataset_id, i.principal.subjectId, sql).slice(0, 32)}`;
    try {
      if ((await queries.get(s, i, queryId, null, ctx)) instanceof Denied) {
        const saved = await queries.save(s, i, { queryId, sql, dialect: 'duckdb', parameters: null, datasets: [{ ...found.access.snapshot.resource, version: 'current' }] }, `quality-save:${queryId}`, { ...ctx, internal: true });
        if (saved instanceof Denied) throw saved.refusal;
      }
      const outcome = await queries.run(s, i, { query: { tenantId: s.tenantId, workspaceId: ws, kind: 'query', id: queryId, version: '1' }, parameters: {}, inputs: [found.access.snapshot], budget }, `quality-run:${sha(ws, t.dataset_id, found.access.snapshot.snapshotId, i.principal.subjectId, sql)}`, ctx);
      if (!outcome.ok) throw outcome.refusal;
      await insertScan(s, ws, t, h.version_no, { state: 'pending', status: 'training', runId: outcome.value.run.ref.id, committedAt: h.committed_at });
      return 'training';
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      await insertScan(s, ws, t, h.version_no, { state: 'done', status: 'error', error: e.status === 503 ? 'engine_unavailable' : 'scan_failed', committedAt: h.committed_at });
      return 'error';
    }
  }
  /** No new reading: evaluates freshness/completeness/nulos with what is already known and saves the scan (frequency = scan number). */
  async function finish(s: TenantSession, i: ResolvedIdentity, mon: MonitorRow, t: TableRow, h: NonNullable<Awaited<ReturnType<typeof head>>>, data: { scanId: string; parsed: stats.ScanData } | null, ctx: Ctx): Promise<ScanRow['status']> {
    const ws = i.principal.workspaceId, at = now();
    const commits = (await rowsOf<{ committed_at: Date }>(s, 'SELECT committed_at FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1000', [s.tenantId, ws, t.dataset_id])).map(r => r.committed_at);
    const freshness = stats.evalFreshness(commits, at);
    const history = await rowsOf<{ scan_id: string; committed_at: Date; rows_total: string; snapshot_operation: string | null; null_pcts: Record<string, number> | null; null_counts: Record<string, number> | null; slice_results: ScanRow['slice_results'] }>(s,
      `SELECT sc.scan_id,sc.committed_at,sc.rows_total,d.snapshot_operation,sc.null_pcts,sc.null_counts,sc.slice_results FROM dados.quality_table_scans sc
       LEFT JOIN dados.datasets d ON d.tenant_id=sc.tenant_id AND d.workspace_id=sc.workspace_id AND d.dataset_id=sc.dataset_id AND d.version_no=sc.version_no
       WHERE sc.tenant_id=$1 AND sc.workspace_id=$2 AND sc.table_id=$3 AND sc.state='done' AND sc.rows_total IS NOT NULL ORDER BY sc.committed_at,sc.started_at LIMIT 400`, [s.tenantId, ws, t.table_id]);
    let latest = history.at(-1) ?? null;
    if (data) {
      const total = data.parsed.total;
      await s.query('UPDATE dados.quality_table_scans SET rows_total=$4,null_counts=$5,slice_results=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3', [s.tenantId, ws, data.scanId, total, JSON.stringify(data.parsed.nulls),
        JSON.stringify({ columns: mon.slices, values: data.parsed.slices, whole: data.parsed.wholeTable })]);
      latest = { scan_id: data.scanId, committed_at: h.committed_at, rows_total: String(total), snapshot_operation: h.snapshot_operation, null_pcts: null, null_counts: data.parsed.nulls, slice_results: { columns: mon.slices, values: data.parsed.slices, whole: data.parsed.wholeTable } };
      // Percentage null of commit lines for the last 24 h (difference of accumulated counts against leitura-base).
      const prior = history.filter(r => r.null_counts), cutoff = at.getTime() - stats.dayMs;
      const base = [...prior].reverse().find(r => r.committed_at.getTime() <= cutoff) ?? prior[0] ?? null;
      const overwritten = base !== null && (h.snapshot_operation === 'overwrite' || history.some(r => r.committed_at > base.committed_at && r.snapshot_operation === 'overwrite'));
      latest.null_pcts = stats.windowNulls({ total, nulls: data.parsed.nulls }, base ? { total: Number(base.rows_total), nulls: base.null_counts! } : null, overwritten);
      history.push(latest);
    }
    const totals = history.map(r => ({ at: r.committed_at, total: Number(r.rows_total), operation: r.snapshot_operation }));
    const observations = stats.writtenObservations(totals);
    const completeness = { table: stats.evalCompleteness(observations, at), slices: [] as Array<stats.CompletenessResult & { column: string; value: string }> };
    const values = new Set<string>();
    for (const r of history) for (const [col, vs] of Object.entries(r.slice_results?.values ?? {})) for (const v of Object.keys(vs)) values.add(col + '\u0000' + v);
    for (const key of values) {
      const [col, value] = key.split('\u0000') as [string, string];
      if (!(latest?.slice_results?.values[col] && value in latest.slice_results.values[col]!)) continue;
      const series = history.filter(r => r.slice_results?.values[col]).map(r => ({ at: r.committed_at, total: r.slice_results!.values[col]![value] ?? 0, operation: r.snapshot_operation }));
      completeness.slices.push({ column: col, value, ...stats.evalCompleteness(stats.writtenObservations(series), at) });
    }
    const nulls: stats.NullResult[] = Object.entries(latest?.null_pcts ?? {}).map(([col, pct]) => stats.evalNull(col, pct, history.slice(0, -1).filter(r => r.null_pcts && col in r.null_pcts).map(r => ({ at: r.committed_at, percent: r.null_pcts![col]! })), at));
    const reasons = [...(freshness.status === 'unhealthy' ? ['freshness'] : []), ...([completeness.table, ...completeness.slices].some(c => c.status === 'unhealthy') ? ['completeness'] : []), ...(nulls.some(n => n.status === 'unhealthy') ? ['percent_null'] : [])];
    const checked = [freshness.status, completeness.table.status, ...nulls.map(n => n.status)];
    let status: ScanRow['status'] = reasons.length ? 'unhealthy' : checked.includes('healthy') ? 'healthy' : 'training';
    const dismissed = (await rowsOf(s, 'SELECT 1 FROM dados.quality_incidents WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND dismissed_until>$4 LIMIT 1', [s.tenantId, ws, t.table_id, at]))[0];
    if (status === 'unhealthy' && dismissed) status = 'healthy';
    let root: RootCause = null, impact: ScanRow['impact'] = null, dt = 0, dq = 0;
    if (status === 'unhealthy') ({ root, impact, tables: dt, queries: dq } = await lineageOf(s, i, t, ctx));
    const written = observations.at(-1)?.at.getTime() === h.committed_at.getTime() ? observations.at(-1)!.written : null;
    const completenessBody = JSON.stringify({ ...completeness, nulls: nulls.filter(n => n.status !== 'healthy' || n.percent > 0).slice(0, 50) }), freshBody = JSON.stringify(freshness);
    if (data) await s.query(`UPDATE dados.quality_table_scans SET null_pcts=$14,state='done',status=$4,reasons=$5,scanned_at=clock_timestamp(),freshness=$6,completeness=$7,rows_written=$8,root_cause=$9,impact=$10,downstream_tables=$11,downstream_queries=$12,committed_at=$13,error=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3`,
      [s.tenantId, ws, data.scanId, status, JSON.stringify(status === 'unhealthy' ? reasons : []), freshBody, completenessBody, written, JSON.stringify(root), impact, dt, dq, h.committed_at, JSON.stringify(latest?.null_pcts ?? {})]);
    else {
      const id = await insertScan(s, ws, t, h.version_no, { state: 'done', status, committedAt: h.committed_at });
      await s.query('UPDATE dados.quality_table_scans SET reasons=$4,freshness=$5,completeness=$6,root_cause=$7,impact=$8,downstream_tables=$9,downstream_queries=$10 WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3',
        [s.tenantId, ws, id, JSON.stringify(status === 'unhealthy' ? reasons : []), freshBody, completenessBody, JSON.stringify(root), impact, dt, dq]);
    }
    await settleIncident(s, i, mon, t, status, reasons, root, at, ctx);
    return status;
  }
  /** Root cause (upstream sick table or upstream job with run faulty) and impact (tables and downstream consultations) by existing lineage. */
  async function lineageOf(s: TenantSession, i: ResolvedIdentity, t: TableRow, ctx: Ctx) {
    let page: LineagePage | null = null;
    try { const r = await readLineage({ catalog, runs, policy: deps.policy }, s, i, t.dataset_id, { direction: 'both' }, ctx); page = r instanceof Denied ? null : r as LineagePage; } catch (e) { if (!(e instanceof Refusal)) throw e; }
    const items = (page?.items ?? []).filter((x): x is Extract<typeof x, { kind: string }> => !('masked' in x));
    const down = items.filter(x => x.direction === 'downstream'), up = items.filter(x => x.direction === 'upstream');
    const tables = down.filter(x => x.kind === 'table').length, qs = down.filter(x => ['query', 'dashboard', 'notebook'].includes(x.kind)).length;
    let root: RootCause = null;
    for (const u of up.filter(x => x.kind === 'table')) {
      const bad = (await rowsOf<{ catalog_name: string; schema_name: string; table_name: string }>(s, `SELECT n.catalog_name,n.schema_name,n.table_name FROM dados.table_names n JOIN LATERAL (SELECT status FROM dados.quality_table_scans WHERE tenant_id=n.tenant_id AND workspace_id=n.workspace_id AND table_id=n.table_id AND state='done' ORDER BY started_at DESC LIMIT 1) sc ON true
        WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND n.dataset_id=$3 AND sc.status='unhealthy'`, [s.tenantId, i.principal.workspaceId, u.id]))[0];
      if (bad) { root = { kind: 'table', id: u.id, name: full(bad), detail: 'Upstream table with an anomaly' }; break; }
    }
    if (!root) for (const u of up.filter(x => x.kind === 'job')) {
      const failed = (await rowsOf<{ state: string }>(s, "SELECT state FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 ORDER BY created_at DESC LIMIT 1", [s.tenantId, i.principal.workspaceId, u.id]))[0];
      if (failed?.state === 'failed') { root = { kind: 'job', id: u.id, name: u.name, detail: 'The last run of the job failed' }; break; }
    }
    return { root, impact: stats.impactOf(tables, qs), tables, queries: qs };
  }

  async function settleIncident(s: TenantSession, i: ResolvedIdentity, mon: MonitorRow, t: TableRow, status: string, reasons: string[], root: RootCause, at: Date, ctx: Ctx) {
    const ws = i.principal.workspaceId;
    const open = (await rowsOf<IncidentRow>(s, 'SELECT * FROM dados.quality_incidents WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND resolved_at IS NULL FOR UPDATE', [s.tenantId, ws, t.table_id]))[0];
    if (status === 'unhealthy') {
      if (open) { await s.query('UPDATE dados.quality_incidents SET reasons=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND incident_id=$3', [s.tenantId, ws, open.incident_id, JSON.stringify(reasons)]); return; }
      const id = randomUUID();
      await s.query('INSERT INTO dados.quality_incidents(tenant_id,workspace_id,incident_id,table_id,catalog_name,schema_name,table_name,first_detected_at,reasons) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [s.tenantId, ws, id, t.table_id, t.catalog_name, t.schema_name, t.table_name, at, JSON.stringify(reasons)]);
      await audit(s, i, 'data-quality.incident.open', 'dataset', t.dataset_id, ctx, { table: full(t), reasons });
      await alert(s, i, mon, t, id, reasons, root, at, ctx);
    } else if (open && status !== 'error') {
      await s.query("UPDATE dados.quality_incidents SET resolved_at=$4,resolution='auto_resolved' WHERE tenant_id=$1 AND workspace_id=$2 AND incident_id=$3", [s.tenantId, ws, open.incident_id, at]);
      await audit(s, i, 'data-quality.incident.resolve', 'dataset', t.dataset_id, ctx, { table: full(t), resolution: 'auto_resolved' });
    }
  }
  /** Warning when turning Unhealthy, with root cause, by the notification module: destinations per destination; users by e-mail of the registration, by SMTP of a e-mail destination released. */
  async function alert(s: TenantSession, i: ResolvedIdentity, mon: MonitorRow, t: TableRow, incidentId: string, _reasons: string[], _root: RootCause, at: Date, ctx: Ctx) {
    if (!mon.alerts_enabled || !deps.notifications) return;
    let sent = false, missing = false;
    for (const r of mon.recipients.filter(x => x.kind === 'destination')) {
      try { await deps.notifications.enqueue(s, i, { destinationId: r.id, source: { kind: 'data_quality', id: t.table_id } }, `quality-alert:${incidentId}:${r.id}`, ctx); sent = true; }
      catch (e) { if (!(e instanceof Refusal)) throw e; missing = true; }
    }
    const users = mon.recipients.filter(x => x.kind === 'user');
    if (users.length) {
      const emails: string[] = [];
      for (const u of users) { const email = await workspacePrincipalEmail(s, i.principal.workspaceId, u.id); if (email) emails.push(email); }
      if (emails.length) {
        try { await deps.notifications.enqueueMail(s, i, { to: emails, source: { kind: 'data_quality', id: t.table_id } }, `quality-alert-mail:${incidentId}`, ctx); sent = true; }
        catch (e) { if (!(e instanceof Refusal)) throw e; missing = true; }
      } else missing = true;
    }
    if (missing) await audit(s, i, 'data-quality.alert.undeliverable', 'dataset', t.dataset_id, ctx, { table: full(t), recipients: mon.recipients.length });
    await s.query('UPDATE dados.quality_incidents SET alerted_at=$4,alert_state=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND incident_id=$3', [s.tenantId, i.principal.workspaceId, incidentId, at, sent ? 'sent' : 'no_channel']);
  }

  /** Adaptive interval: a quarter of the typical interval between schema tables' commits, between 5 minutes and 6 hours (1 hour without history). */
  async function nextInterval(s: TenantSession, ws: string, mon: MonitorRow): Promise<number> {
    const rows = await rowsOf<{ typical: number | null }>(s, `SELECT (SELECT extract(epoch FROM (max(committed_at)-min(committed_at)))/60/NULLIF(count(*)-1,0) FROM dados.datasets d WHERE d.tenant_id=n.tenant_id AND d.workspace_id=n.workspace_id AND d.dataset_id=n.dataset_id) AS typical
      FROM dados.table_names n WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND n.catalog_name=$3 AND n.schema_name=$4`, [s.tenantId, ws, mon.catalog_name, mon.schema_name]);
    const known = rows.map(r => r.typical).filter((x): x is number => typeof x === 'number' && x > 0);
    return known.length ? Math.min(360, Math.max(5, Math.min(...known) / 4)) * 60_000 : 3_600_000;
  }
  async function scanSchema(s: TenantSession, i: ResolvedIdentity, mon: MonitorRow, ctx: Ctx, limit = 25): Promise<number> {
    const ws = i.principal.workspaceId;
    if (!mon.anomaly_detection) return 0;
    const tables = (await tablesOf(s, ws, mon)).filter(t => !mon.excluded_tables.includes(t.table_name) && !resultTables(t));
    let n = 0;
    for (const t of tables.slice(0, limit)) { await scanTable(s, i, mon, t, ctx); n++; }
    await s.query('UPDATE dados.quality_schema_monitors SET next_scan_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4', [s.tenantId, ws, mon.catalog_name, mon.schema_name, new Date(now().getTime() + await nextInterval(s, ws, mon))]);
    await s.query("DELETE FROM dados.quality_table_scans WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND state='done' AND started_at<$5", [s.tenantId, ws, mon.catalog_name, mon.schema_name, new Date(now().getTime() - 35 * stats.dayMs)]);
    return n;
  }
  const ownerIdentity = async (s: TenantSession, ws: string, mon: Pick<MonitorRow, 'owner_subject_id' | 'owner_kind' | 'owner_purpose'>) => executionIdentity(s, {
    tenantId: s.tenantId, workspaceId: ws, subjectId: mon.owner_subject_id, subjectKind: mon.owner_kind, groups: [], purpose: mon.owner_purpose, sessionExpiresAt: new Date(now().getTime() + 600_000).toISOString(),
  }, { refreshPrincipal: true });

  /** Scans with running in progress: collects the result and closes. */
  async function collect(s: TenantSession, ctx: Ctx): Promise<number> {
    const pending = await rowsOf<ScanRow & { workspace_id: string }>(s, "SELECT * FROM dados.quality_table_scans WHERE tenant_id=$1 AND state='pending' ORDER BY started_at LIMIT 20 FOR UPDATE SKIP LOCKED", [s.tenantId]);
    for (const sc of pending) {
      const ws = sc.workspace_id, mon = await monitorOf(s, ws, sc.catalog_name, sc.schema_name);
      const fail = (error: string) => s.query("UPDATE dados.quality_table_scans SET state='done',status='error',error=$4,scanned_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3", [s.tenantId, ws, sc.scan_id, error]);
      const id = mon ? await ownerIdentity(s, ws, mon) : null;
      if (!mon || !id) { await fail('access_denied'); continue; }
      try {
        const got = await runs.getRun(s, id, sc.run_id!, ctx);
        if (!got.ok) { await fail('access_denied'); continue; }
        const state = got.value.state;
        if (state === 'succeeded') {
          const page = await catalog.readResult(s, id, sc.run_id!, { limit: 1000 }, ctx);
          if (page instanceof Denied) { await fail('access_denied'); continue; }
          const h = await head(s, ws, sc.dataset_id);
          if (!h) { await fail('table_missing'); continue; }
          await finish(s, id, mon, { table_id: sc.table_id, catalog_name: sc.catalog_name, schema_name: sc.schema_name, table_name: sc.table_name, dataset_id: sc.dataset_id }, h, { scanId: sc.scan_id, parsed: stats.parseScan(page.rows as never) }, ctx);
        } else if (['failed', 'canceled', 'expired'].includes(state)) await fail('scan_failed');
        else if (now().getTime() - sc.started_at.getTime() > 15 * 60_000) await fail('timeout');
      } catch (e) { if (!(e instanceof Refusal)) throw e; await fail('dependency_unavailable'); }
    }
    return pending.length;
  }
  async function scanDue(s: TenantSession, ctx: Ctx): Promise<number> {
    const due = await rowsOf<MonitorRow>(s, 'SELECT * FROM dados.quality_schema_monitors WHERE tenant_id=$1 AND anomaly_detection AND next_scan_at<=$2 ORDER BY next_scan_at LIMIT 5 FOR UPDATE SKIP LOCKED', [s.tenantId, now()]);
    let n = 0;
    for (const mon of due) {
      const id = await ownerIdentity(s, mon.workspace_id, mon);
      if (!id) { await s.query('UPDATE dados.quality_schema_monitors SET next_scan_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4', [s.tenantId, mon.workspace_id, mon.catalog_name, mon.schema_name, new Date(now().getTime() + 3_600_000)]); continue; }
      n += await scanSchema(s, id, mon, ctx, 10);
    }
    return n;
  }

  return { manage, canManage, visibility, audit, monitorOf, monitorDto, validateRequest, saveOne, tablesOf, resultTables, scanSchema, scanTable, collect, scanDue, ownerIdentity, rowsOf, full, now, sha, gov, deps };
}
export type QualityCore = ReturnType<typeof createQualityCore>;
export type { ScanRow, IncidentRow, TableRow, RootCause, Recipient };
export { hidden, invalid, iso, sevenDays, beginIdempotent, finishIdempotent, assertIdempotencyKey, digest };
