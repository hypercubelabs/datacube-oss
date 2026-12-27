// Profile monitors (DAT-103) support manual or scheduled DuckDB refreshes through the catalog read path.
// Compute per-column, window and slice metrics, custom metrics and drift for each table.
// Store metrics in dados.quality_profile_refreshes.metrics. Publishing tables in the metrics schema is still pending.
import { randomUUID } from 'node:crypto';
import { Denied } from '@datacube/catalog';
import { isValid, Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { workspacePrincipalEmail } from '@datacube/identity';
import { ensureOwnerRead } from '@datacube/policy';
import { assertIdempotencyKey, beginIdempotent, digest, finishIdempotent, hidden, invalid, iso } from './service.ts';
import type { Ctx, QualityCore, QualityDeps } from './service.ts';
import { parseTable } from './service.ts';
import * as stats from './stats.ts';
import { nextOccurrenceInZone, validTimeZone } from './tz.ts';
import { chunkRows, ensureDefinition, metricColumns, metricRows, metricTableNames, publishBudget } from './publish.ts';

interface Config {
  profileType: 'time_series' | 'snapshot' | 'inference'; granularities: string[]; timestampColumn: string | null;
  inference: { problemType: 'classification' | 'regression'; predictionColumn: string; labelColumn: string | null; modelIdColumn: string } | null;
  schedule: { mode: 'manual' | 'scheduled'; cron: string | null; timezone: string }; failureEmails: string[]; metricsSchema: string; assetsDirectory: string | null;
  baselineTable: string | null; slicingExpressions: string[]; customMetrics: Array<{ name: string; type: 'aggregate' | 'derived' | 'drift'; inputColumns: string[]; outputType: string; definition: string }>;
}
interface MonitorRow { table_id: string; catalog_name: string; schema_name: string; table_name: string; config: Config; owner_subject_id: string; owner_kind: 'human' | 'service'; owner_purpose: string; revision: number; profile_dataset_id: string | null; drift_dataset_id: string | null; created_by?: string; created_at: Date; updated_at: Date; next_refresh_at: Date | null; workspace_id: string }
interface RefreshRow { refresh_id: string; table_id: string; trigger: 'manual' | 'scheduled' | 'create'; state: 'pending' | 'running' | 'succeeded' | 'failed'; run_id: string | null; started_at: Date; finished_at: Date | null; error: string | null; metrics: Metrics | null }
interface Metric { window: string | null; granularity: string | null; column: string | null; slice: string | null; metric: string; value: number | null; text: string | null }
interface Metrics { profile: Metric[]; drift: Metric[] }
const budget = { cpuMillis: 60_000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 120, inputBytes: 1024 ** 2, outputBytes: 1024 ** 2, egressHosts: [], maxCalls: 0 };
const unsupported = (field: string, message: string) => new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }], { message });
const forbidden = /(;|--|\/\*|\b(select|from|join|union|insert|update|delete|drop|copy|attach|install|load|pragma|read_\w+|glob|system|exec)\b)/i;
const cmp = /^([A-Za-z0-9_]+)\s*(=|!=|<>|<=|>=|<|>)\s*(-?\d+(?:\.\d+)?|'[^']*')$/;
const isoWindow = (v: string | null): string | null => { if (!v) return null; const d = new Date(v.replace(' ', 'T').replace(/(\.\d+)?(\+00(:00)?)?$/, '') + 'Z'); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const q = (n: string) => '"' + n.replace(/"/g, '""') + '"';

export function createProfileService(deps: QualityDeps, core: QualityCore) {
  const { catalog, runs, queries } = deps, { rowsOf, now } = core;
  const dtoOf = (m: MonitorRow, last: RefreshRow | undefined, cdfWarning: boolean, published: { profile: boolean; drift: boolean }) => ({
    table: `${m.catalog_name}.${m.schema_name}.${m.table_name}`, tableId: m.table_id, ...m.config, revision: m.revision, createdBy: m.created_by ?? m.owner_subject_id, createdAt: m.created_at.toISOString(), updatedAt: m.updated_at.toISOString(),
    profileMetricsTable: published.profile ? `${m.config.metricsSchema}.${metricTableNames(m.table_name).profile}` : null, driftMetricsTable: published.drift ? `${m.config.metricsSchema}.${metricTableNames(m.table_name).drift}` : null, lastRefresh: last ? refreshDto(last) : null, nextRefreshAt: iso(m.next_refresh_at), cdfWarning,
  });
  const publishedOf = async (s: TenantSession, ws: string, m: MonitorRow) => {
    const has = async (id: string | null) => id !== null && (await rowsOf(s, 'SELECT 1 FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 LIMIT 1', [s.tenantId, ws, id])).length > 0;
    return { profile: await has(m.profile_dataset_id), drift: await has(m.drift_dataset_id) };
  };
  /** Create (or reuse, if already from this monitor) the actual metric tables in the metrics schema; they only appear in the catalogue in the first commit. */
  /** Who creates the monitor reads and consults the metric tables that the platform publishes for it (explicit reading grant, as in every table created by the real flow). */
  const grantOwnerRead = (s: TenantSession, i: ResolvedIdentity, datasetId: string, ctx: Ctx) =>
    ensureOwnerRead(s, { actor: i.principal, requestId: ctx.requestId }, { workspaceId: i.principal.workspaceId, datasetId, subject: { kind: i.principal.subjectKind as 'human' | 'service', id: i.principal.subjectId }, columns: metricColumns.map(c => c.name) });
  async function ensureMetricTables(s: TenantSession, i: ResolvedIdentity, m: { table_id: string; table_name: string; profile_dataset_id: string | null; drift_dataset_id: string | null }, config: Config, previous: Config | null, ctx: Ctx): Promise<{ profile: string | null; drift: string | null }> {
    const ws = i.principal.workspaceId, [mc, ms] = config.metricsSchema.split('.');
    if (!mc || !ms || config.metricsSchema.split('.').length !== 2 || !(await rowsOf(s, 'SELECT 1 FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4', [s.tenantId, ws, mc, ms])).length) throw invalid('metricsSchema');
    const names = metricTableNames(m.table_name), out = { profile: m.profile_dataset_id, drift: m.drift_dataset_id };
    for (const key of ['profile', 'drift'] as const) {
      if (out[key] && previous?.metricsSchema === config.metricsSchema) continue;
      // Recreated monitor: reuse the metric table that a previous monitor left (never committed, or already with the metric schema); any other table with the name is conflict.
      const taken = (await rowsOf<{ dataset_id: string }>(s, 'SELECT dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5', [s.tenantId, ws, mc, ms, names[key]]))[0];
      if (taken) {
        const info = await format(s, ws, taken.dataset_id);
        if (info && JSON.stringify(info.schema_def.columns.map(c => c.name)) !== JSON.stringify(metricColumns.map(c => c.name))) throw new Refusal(409, 'revision_conflict', [{ field: 'metricsSchema', reason: 'conflict' }]);
        out[key] = taken.dataset_id;
        continue;
      }
      const asset = await catalog.createAsset(s, i, { parent: null, kind: 'dataset', name: names[key], classification: 'internal' }, `quality-metrics-asset:${m.table_id}:${key}:${config.metricsSchema}`, ctx);
      if (asset instanceof Denied) throw asset.refusal;
      await catalog.registerTable(s, ws, { catalog: mc, schema: ms, table: names[key], datasetId: asset.ref.id, createdBy: i.principal.subjectId, now: now(), ownershipActor: i.principal, requestId: ctx.requestId });
      out[key] = asset.ref.id;
    }
    for (const key of ['profile', 'drift'] as const) if (out[key]) await grantOwnerRead(s, i, out[key]!, ctx);
    return out;
  }
  /** Refresh failed: e-mail to the monitor addresses by SMTP transport of the notification module. Without e-mail destination registered, the audit is missing. */
  async function notifyFailure(s: TenantSession, i: ResolvedIdentity, m: MonitorRow, refreshId: string, ctx: Ctx) {
    if (!m.config.failureEmails.length || !deps.notifications) return;
    let delivered = false;
    try { await deps.notifications.enqueueMail(s, i, { to: m.config.failureEmails, source: { kind: 'data_quality', id: `refresh-${refreshId}` } }, `quality-refresh-mail:${refreshId}`, ctx); delivered = true; }
    catch (e) { if (!(e instanceof Refusal)) throw e; }
    await core.audit(s, i, delivered ? 'data-quality.monitor.failure_notified' : 'data-quality.monitor.failure_undeliverable', 'dataset', m.table_id, ctx, { refresh: refreshId, recipients: m.config.failureEmails.length });
  }
  /** Two publication runs (profile and drift). Returns ids or why the publication is not available at this installation. */
  async function publishRuns(s: TenantSession, id: ResolvedIdentity, m: MonitorRow, refreshId: string, metrics: Metrics, ctx: Ctx): Promise<{ runs: Record<string, string> } | { unavailable: string }> {
    const out: Record<string, string> = {}, at = now();
    // Every concession before admitting any run: publishing politics changes the overall version, and a run admitted before it is refused on the commit (policy_revoked).
    for (const dataset of [m.profile_dataset_id, m.drift_dataset_id]) if (dataset) await grantOwnerRead(s, id, dataset, ctx);
    for (const key of ['profile', 'drift'] as const) {
      const dataset = key === 'profile' ? m.profile_dataset_id : m.drift_dataset_id;
      if (!dataset) return { unavailable: 'metric table not created' };
      const parameters: Record<string, { type: 'string'; value: string }> = { dataset: { type: 'string', value: dataset }, columns: { type: 'string', value: JSON.stringify(metricColumns) } };
      chunkRows(metricRows(metrics[key], refreshId, at)).forEach((text, n) => { parameters[`rows_${n}`] = { type: 'string', value: text }; });
      let outcome;
      try {
        const definition = await ensureDefinition(s, id.principal, ctx.requestId, dataset);
        outcome = await runs.submit(s, id, { definition, runtime: { tenantId: s.tenantId, workspaceId: id.principal.workspaceId, kind: 'runtime', id: 'python-3.12', version: '1' }, inputs: [], parameters, budget: publishBudget(Buffer.byteLength(JSON.stringify(parameters))) }, { key: `quality-publish:${refreshId}:${key}`, requestId: ctx.requestId });
      } catch (e) { if (!(e instanceof Refusal)) throw e; return { unavailable: String(e.status) }; }
      if (!outcome.ok) return { unavailable: String(outcome.refusal.status) };
      out[key] = outcome.value.run.ref.id;
    }
    return { runs: out };
  }
  const refreshDto = (r: RefreshRow) => ({ id: r.refresh_id, state: r.state, trigger: r.trigger, startedAt: r.started_at.toISOString(), finishedAt: iso(r.finished_at), error: r.error });
  const load = async (s: TenantSession, ws: string, tableId: string, lock = false) =>
    (await rowsOf<MonitorRow>(s, `SELECT * FROM dados.quality_profile_monitors WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, tableId]))[0];
  const lastRefresh = async (s: TenantSession, ws: string, tableId: string) =>
    (await rowsOf<RefreshRow>(s, 'SELECT refresh_id,table_id,trigger,state,run_id,started_at,finished_at,error FROM dados.quality_profile_refreshes WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 ORDER BY started_at DESC LIMIT 1', [s.tenantId, ws, tableId]))[0];
  const format = async (s: TenantSession, ws: string, datasetId: string) =>
    (await rowsOf<{ format: string; schema_def: { columns: Array<{ name: string; type: string }> } }>(s, 'SELECT format,schema_def FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1', [s.tenantId, ws, datasetId]))[0];
  async function tableOf(s: TenantSession, i: ResolvedIdentity, fullName: string, ctx: Ctx) {
    const n = parseTable(fullName), found = await catalog.tableAccess(s, i, n, ctx);
    if (found instanceof Denied) throw hidden();
    const row = (await rowsOf<{ table_id: string; dataset_id: string }>(s, 'SELECT table_id,dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5', [s.tenantId, i.principal.workspaceId, n.catalog, n.schema, n.table]))[0];
    if (!row) throw hidden();
    return { n, found, ...row };
  }
  function validate(raw: unknown, columns: Array<{ name: string; type: string }>): Config {
    if (!isValid('QualityProfileMonitorRequest', raw)) throw invalid();
    const c = raw as Config, names = new Set(columns.map(x => x.name));
    if (c.profileType === 'time_series') {
      if (!c.granularities.length) throw invalid('granularities', 'required');
      const ts = columns.find(x => x.name === c.timestampColumn);
      if (!ts || !['timestamp', 'date'].includes(ts.type)) throw invalid('timestampColumn', 'required');
    } else if (c.granularities.length || c.timestampColumn && c.profileType === 'snapshot') throw invalid('profileType');
    if (c.profileType === 'inference') {
      const inf = c.inference;
      if (!inf || ![inf.predictionColumn, inf.modelIdColumn, ...(inf.labelColumn ? [inf.labelColumn] : [])].every(x => names.has(x))) throw invalid('inference', 'required');
    } else if (c.inference) throw invalid('inference');
    if (!validTimeZone(c.schedule.timezone)) throw invalid('schedule.timezone');
    if (c.schedule.mode === 'scheduled') { if (!c.schedule.cron) throw invalid('schedule.cron', 'required'); nextOccurrenceInZone(c.schedule.cron, now(), c.schedule.timezone); }
    else if (c.schedule.cron) throw invalid('schedule.cron');
    for (const e of c.slicingExpressions) { const m = cmp.exec(e); if (!(names.has(e) || m && names.has(m[1]!))) throw unsupported('slicingExpressions', 'Use a column name or a simple comparison (column > 10).'); }
    const seen = new Set<string>();
    for (const m of c.customMetrics) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(m.name) || seen.has(m.name) || forbidden.test(m.definition) || !/^[A-Za-z0-9_\s,.()+\-*/%<>=!'`{}|:"]*$/.test(m.definition)) throw invalid('customMetrics');
      seen.add(m.name);
      if (m.type === 'aggregate' && (!m.inputColumns.length || !m.inputColumns.every(x => names.has(x)))) throw invalid('customMetrics', 'required');
    }
    if (c.baselineTable) parseTable(c.baselineTable);
    return c;
  }
  const next = (c: Config, from: Date) => c.schedule.mode === 'scheduled' && c.schedule.cron ? nextOccurrenceInZone(c.schedule.cron, from, c.schedule.timezone) : null;

  /** A query with all variants (granularity x slice), the current table and, if any, the baseline table. */
  function planSql(c: Config, datasetId: string, baselineId: string | null, columns: Array<{ name: string; type: string }>): string {
    const cols = columns.filter(x => !['binary', 'geometry'].includes(x.type)), parts: string[] = [];
    const slices: Array<string | null> = [null, ...c.slicingExpressions];
    const grans: Array<string | null> = c.profileType === 'time_series' ? c.granularities : [null];
    const customs = c.customMetrics.filter(m => m.type === 'aggregate');
    for (const [src, id] of [['current', datasetId], ...(baselineId ? [['baseline', baselineId]] : [])] as Array<[string, string]>) for (const g of grans) for (const sl of slices) {
      const from = q(id), win = g ? stats.granularityTruncate(g, c.timestampColumn!) : null;
      const slExpr = sl ? (cmp.test(sl) ? `(${sl.replace(/^([A-Za-z0-9_]+)/, x => q(x))})` : q(sl)) : null;
      const keys = [win, slExpr].filter(Boolean) as string[], group = keys.length ? `GROUP BY ${keys.join(', ')}` : '';
      const head = `'${src}' AS src, ${g ? `'${g}'` : 'CAST(NULL AS VARCHAR)'} AS gran, ${win ? `CAST(${win} AS VARCHAR)` : 'CAST(NULL AS VARCHAR)'} AS win, ${slExpr ? `CAST(${slExpr} AS VARCHAR)` : 'CAST(NULL AS VARCHAR)'} AS sl`;
      const metric = (col: string | null, name: string, expr: string, textual = false) => `SELECT ${head}, ${col === null ? 'CAST(NULL AS VARCHAR)' : `'${col.replace(/'/g, "''")}'`} AS col, '${name.replace(/'/g, "''")}' AS metric, ${textual ? 'CAST(NULL AS DOUBLE)' : `CAST(${expr} AS DOUBLE)`} AS num, ${textual ? `CAST(${expr} AS VARCHAR)` : 'CAST(NULL AS VARCHAR)'} AS txt FROM ${from} ${group}`;
      parts.push(metric(null, 'count', 'count(*)'));
      for (const col of cols) {
        const n = q(col.name);
        parts.push(metric(col.name, 'null_count', `count(*) - count(${n})`), metric(col.name, 'distinct_count', `count(DISTINCT ${n})`));
        if (stats.numericTypes.has(col.type)) parts.push(metric(col.name, 'min', `min(${n})`), metric(col.name, 'max', `max(${n})`), metric(col.name, 'avg', `avg(${n})`), metric(col.name, 'stddev', `stddev_pop(${n})`));
        else parts.push(metric(col.name, 'min', `min(${n})`, true), metric(col.name, 'max', `max(${n})`, true));
      }
      for (const m of customs) for (const col of m.inputColumns) parts.push(metric(col, m.name, m.definition.replace(/\{\{\s*input_column\s*\}\}/g, col.replace(/"/g, '""')).replace(/`/g, '"')));
    }
    return `SELECT * FROM (${parts.join(' UNION ALL ')}) LIMIT 1000`;
  }
  const cell = (c: { type: string; value?: unknown } | undefined) => c && c.type !== 'null' ? String(c.value) : null;
  function evaluateMetrics(c: Config, rows: Array<Array<{ type: string; value?: unknown }>>, previous: Metrics | null): Metrics {
    const all = rows.map(r => ({ src: cell(r[0]), gran: cell(r[1]), win: cell(r[2]), sl: cell(r[3]), col: cell(r[4]), metric: cell(r[5])!, num: cell(r[6]) === null ? null : Number(cell(r[6])), txt: cell(r[7]) }));
    const toMetric = (x: typeof all[number]): Metric => ({ window: x.win ? new Date(x.win.replace(' ', 'T').replace(/(\.\d+)?(\+00(:00)?)?$/, '') + 'Z').toISOString().replace(/Z$/, 'Z') : null, granularity: x.gran, column: x.col, slice: x.sl, metric: x.metric, value: x.num, text: x.txt });
    const profile = all.filter(x => x.src === 'current').map(toMetric);
    const derived = c.customMetrics.filter(m => m.type === 'derived');
    for (const d of derived) {
      const groups = new Map<string, Metric[]>();
      for (const m of profile) groups.set(`${m.window}|${m.granularity}|${m.slice}|${m.column ?? ''}`, [...(groups.get(`${m.window}|${m.granularity}|${m.slice}|${m.column ?? ''}`) ?? []), m]);
      for (const group of groups.values()) {
        const vars = Object.fromEntries(group.filter(m => m.value !== null).map(m => [m.metric, m.value!]));
        const v = evalArithmetic(d.definition, vars);
        if (v !== null) profile.push({ ...group[0]!, metric: d.name, value: v, text: null });
      }
    }
    const key = (m: Metric) => `${m.granularity}|${m.slice}|${m.column ?? ''}|${m.metric}`;
    const drift: Metric[] = [];
    const baseline = new Map(all.filter(x => x.src === 'baseline').map(toMetric).map(m => [key(m), m]));
    const prior = new Map((previous?.profile ?? []).map(m => [`${m.window}|${key(m)}`, m]));
    const byWindow = new Map<string, Metric[]>();
    for (const m of profile) byWindow.set(`${m.granularity}|${m.slice}|${m.column ?? ''}|${m.metric}`, [...(byWindow.get(key(m)) ?? []), m]);
    for (const m of profile) {
      if (m.value === null) continue;
      let ref: Metric | undefined;
      if (baseline.size) ref = baseline.get(key(m));
      else if (c.profileType === 'time_series') { const series = (byWindow.get(key(m)) ?? []).filter(x => x.window !== null).sort((a, b) => a.window!.localeCompare(b.window!)); const at = series.findIndex(x => x.window === m.window); ref = at > 0 ? series[at - 1] : undefined; }
      else ref = prior.get(`${m.window}|${key(m)}`);
      if (!ref || ref.value === null) continue;
      drift.push({ ...m, metric: `${m.metric}_abs_diff`, value: m.value - ref.value, text: null });
      if (ref.value !== 0) drift.push({ ...m, metric: `${m.metric}_percent_change`, value: ((m.value - ref.value) / Math.abs(ref.value)) * 100, text: null });
    }
    return { profile: profile.slice(0, 5000), drift: drift.slice(0, 5000) };
  }

  async function submit(s: TenantSession, i: ResolvedIdentity, m: MonitorRow, refreshId: string, ctx: Ctx): Promise<string> {
    const ws = i.principal.workspaceId, n = { catalog: m.catalog_name, schema: m.schema_name, table: m.table_name };
    const found = await catalog.tableAccess(s, i, n, ctx);
    if (found instanceof Denied) throw found.refusal;
    const info = await format(s, ws, found.datasetId);
    if (!info) throw hidden();
    const allowed = new Set(found.access.decision.allowedColumns), columns = info.schema_def.columns.filter(c => allowed.has(c.name));
    let baseline: Awaited<ReturnType<typeof catalog.tableAccess>> | null = null;
    if (m.config.baselineTable) {
      baseline = await catalog.tableAccess(s, i, parseTable(m.config.baselineTable), ctx);
      if (baseline instanceof Denied) throw baseline.refusal;
    }
    const sql = planSql(m.config, found.datasetId, baseline && !(baseline instanceof Denied) ? baseline.datasetId : null, columns);
    const queryId = `sample-quality-profile-${core.sha(ws, found.datasetId, i.principal.subjectId, sql).slice(0, 32)}`;
    if ((await queries.get(s, i, queryId, null, ctx)) instanceof Denied) {
      const datasets = [{ ...found.access.snapshot.resource, version: 'current' }, ...(baseline && !(baseline instanceof Denied) ? [{ ...baseline.access.snapshot.resource, version: 'current' }] : [])];
      const saved = await queries.save(s, i, { queryId, sql, dialect: 'duckdb', parameters: null, datasets }, `quality-profile-save:${queryId}`, { ...ctx, internal: true });
      if (saved instanceof Denied) throw saved.refusal;
    }
    const inputs = [found.access.snapshot, ...(baseline && !(baseline instanceof Denied) ? [baseline.access.snapshot] : [])];
    const out = await queries.run(s, i, { query: { tenantId: s.tenantId, workspaceId: ws, kind: 'query', id: queryId, version: '1' }, parameters: {}, inputs, budget }, `quality-profile-run:${refreshId}`, ctx);
    if (!out.ok) throw out.refusal;
    return out.value.run.ref.id;
  }
  async function start(s: TenantSession, i: ResolvedIdentity, m: MonitorRow, trigger: RefreshRow['trigger'], ctx: Ctx) {
    const ws = i.principal.workspaceId, id = randomUUID();
    if ((await rowsOf(s, "SELECT 1 FROM dados.quality_profile_refreshes WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND state IN('pending','running')", [s.tenantId, ws, m.table_id])).length) throw new Refusal(409, 'invalid_transition');
    let runId: string | null = null, error: string | null = null;
    try { runId = await submit(s, i, m, id, ctx); } catch (e) { if (!(e instanceof Refusal)) throw e; error = e.status === 503 ? 'engine_unavailable' : e.status === 404 ? 'access_denied' : 'refresh_failed'; }
    await s.query(`INSERT INTO dados.quality_profile_refreshes(tenant_id,workspace_id,refresh_id,table_id,trigger,state,run_id,error,finished_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $6='failed' THEN clock_timestamp() END)`,
      [s.tenantId, ws, id, m.table_id, trigger, runId ? 'pending' : 'failed', runId, error]);
    if (!runId) await notifyFailure(s, i, m, id, ctx);
    return (await rowsOf<RefreshRow>(s, 'SELECT refresh_id,table_id,trigger,state,run_id,started_at,finished_at,error FROM dados.quality_profile_refreshes WHERE tenant_id=$1 AND workspace_id=$2 AND refresh_id=$3', [s.tenantId, ws, id]))[0]!;
  }
  const idem = async <T>(s: TenantSession, i: ResolvedIdentity, op: string, key: string, payload: unknown, fn: () => Promise<T>): Promise<T> => {
    const sum = digest(payload), operation = `data-quality.${op}`, prior = await beginIdempotent<T>(s, i.principal.subjectId, operation, assertIdempotencyKey(key), sum);
    if (prior.replay) return prior.replay;
    const result = await fn();
    await finishIdempotent(s, i.principal.subjectId, operation, key, sum, result);
    return result;
  };

  return {
    async dto(s: TenantSession, i: ResolvedIdentity, tableId: string, _ctx: Ctx) {
      const ws = i.principal.workspaceId, m = await load(s, ws, tableId);
      if (!m) return null;
      const d = (await rowsOf<{ dataset_id: string }>(s, 'SELECT dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3', [s.tenantId, ws, tableId]))[0];
      const info = d ? await format(s, ws, d.dataset_id) : undefined;
      return dtoOf(m, await lastRefresh(s, ws, tableId), info?.format !== 'iceberg', await publishedOf(s, ws, m));
    },
    async get(s: TenantSession, i: ResolvedIdentity, fullName: string, ctx: Ctx) {
      const t = await tableOf(s, i, fullName, ctx), d = await this.dto(s, i, t.table_id, ctx);
      if (!d) throw hidden();
      return d;
    },
    async create(s: TenantSession, i: ResolvedIdentity, fullName: string, raw: unknown, key: string, ctx: Ctx) {
      const t = await tableOf(s, i, fullName, ctx);
      await core.manage(s, i, t.n.catalog, t.n.schema, ctx);
      const info = await format(s, i.principal.workspaceId, t.dataset_id);
      const config = validate(raw, info!.schema_def.columns);
      return idem(s, i, 'monitor.create', key, { fullName, config }, async () => {
        const ws = i.principal.workspaceId;
        if (await load(s, ws, t.table_id, true)) throw new Refusal(409, 'revision_conflict');
        const tables = await ensureMetricTables(s, i, { table_id: t.table_id, table_name: t.n.table, profile_dataset_id: null, drift_dataset_id: null }, config, null, ctx);
        await s.query(`INSERT INTO dados.quality_profile_monitors(tenant_id,workspace_id,table_id,catalog_name,schema_name,table_name,config,owner_subject_id,owner_kind,owner_purpose,revision,next_refresh_at,profile_dataset_id,drift_dataset_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,$11,$12,$13)`,
          [s.tenantId, ws, t.table_id, t.n.catalog, t.n.schema, t.n.table, JSON.stringify(config), i.principal.subjectId, i.principal.subjectKind, i.principal.purpose, next(config, now()), tables.profile, tables.drift]);
        await core.audit(s, i, 'data-quality.monitor.create', 'dataset', t.dataset_id, ctx, { table: fullName, profileType: config.profileType });
        const m = (await load(s, ws, t.table_id))!;
        await start(s, i, m, 'create', ctx);
        return (await this.dto(s, i, t.table_id, ctx))!;
      });
    },
    async update(s: TenantSession, i: ResolvedIdentity, fullName: string, raw: unknown, expected: number, key: string, ctx: Ctx) {
      const t = await tableOf(s, i, fullName, ctx);
      await core.manage(s, i, t.n.catalog, t.n.schema, ctx);
      const config = validate(raw, (await format(s, i.principal.workspaceId, t.dataset_id))!.schema_def.columns);
      return idem(s, i, 'monitor.update', key, { fullName, config, expected }, async () => {
        const ws = i.principal.workspaceId, prior = await load(s, ws, t.table_id, true);
        if (!prior) throw hidden();
        if (prior.revision !== expected) throw new Refusal(409, 'revision_conflict');
        const tables = await ensureMetricTables(s, i, prior, config, prior.config, ctx);
        await s.query('UPDATE dados.quality_profile_monitors SET config=$4,revision=revision+1,updated_at=clock_timestamp(),next_refresh_at=$5,owner_subject_id=$6,owner_kind=$7,owner_purpose=$8,profile_dataset_id=$9,drift_dataset_id=$10 WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3',
          [s.tenantId, ws, t.table_id, JSON.stringify(config), next(config, now()), i.principal.subjectId, i.principal.subjectKind, i.principal.purpose, tables.profile, tables.drift]);
        await core.audit(s, i, 'data-quality.monitor.update', 'dataset', t.dataset_id, ctx, { table: fullName, revision: prior.revision + 1 });
        return (await this.dto(s, i, t.table_id, ctx))!;
      });
    },
    async remove(s: TenantSession, i: ResolvedIdentity, fullName: string, expected: number, key: string, ctx: Ctx) {
      const t = await tableOf(s, i, fullName, ctx);
      await core.manage(s, i, t.n.catalog, t.n.schema, ctx);
      return idem(s, i, 'monitor.delete', key, { fullName, expected }, async () => {
        const ws = i.principal.workspaceId, prior = await load(s, ws, t.table_id, true);
        if (!prior) throw hidden();
        if (prior.revision !== expected) throw new Refusal(409, 'revision_conflict');
        const result = (await this.dto(s, i, t.table_id, ctx))!;
        await s.query('DELETE FROM dados.quality_profile_monitors WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3', [s.tenantId, ws, t.table_id]);
        await core.audit(s, i, 'data-quality.monitor.delete', 'dataset', t.dataset_id, ctx, { table: fullName });
        return result;
      });
    },
    async refresh(s: TenantSession, i: ResolvedIdentity, fullName: string, key: string, ctx: Ctx) {
      const t = await tableOf(s, i, fullName, ctx);
      await core.manage(s, i, t.n.catalog, t.n.schema, ctx);
      return idem(s, i, 'monitor.refresh', key, { fullName }, async () => {
        const m = await load(s, i.principal.workspaceId, t.table_id, true);
        if (!m) throw hidden();
        const r = await start(s, i, { ...m, owner_subject_id: i.principal.subjectId }, 'manual', ctx);
        await core.audit(s, i, 'data-quality.monitor.refresh', 'dataset', t.dataset_id, ctx, { table: fullName, refresh: r.refresh_id });
        return refreshDto(r);
      });
    },
    async refreshes(s: TenantSession, i: ResolvedIdentity, fullName: string, ctx: Ctx) {
      const t = await tableOf(s, i, fullName, ctx);
      if (!await load(s, i.principal.workspaceId, t.table_id)) throw hidden();
      return { items: (await rowsOf<RefreshRow>(s, 'SELECT refresh_id,table_id,trigger,state,run_id,started_at,finished_at,error FROM dados.quality_profile_refreshes WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 ORDER BY started_at DESC LIMIT 100', [s.tenantId, i.principal.workspaceId, t.table_id])).map(refreshDto) };
    },
    async metrics(s: TenantSession, i: ResolvedIdentity, fullName: string, q2: { kind?: 'profile' | 'drift'; refresh?: string }, ctx: Ctx) {
      const t = await tableOf(s, i, fullName, ctx), kind = q2.kind ?? 'profile';
      if (!await load(s, i.principal.workspaceId, t.table_id)) throw hidden();
      const r = (await rowsOf<RefreshRow>(s, `SELECT * FROM dados.quality_profile_refreshes WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND state='succeeded' AND ($4::text IS NULL OR refresh_id=$4) ORDER BY started_at DESC LIMIT 1`, [s.tenantId, i.principal.workspaceId, t.table_id, q2.refresh ?? null]))[0];
      const m = (await load(s, i.principal.workspaceId, t.table_id))!, published = await publishedOf(s, i.principal.workspaceId, m);
      return { kind, refresh: r?.refresh_id ?? null, items: r?.metrics?.[kind] ?? [], publishedTable: published[kind] ? `${m.config.metricsSchema}.${metricTableNames(m.table_name)[kind]}` : null };
    },
    /** Scheduler: Refresh expired from the scheduled monitor, collection of the reading run (and publication of the two metric tables) and follow-up of the publication runs. */
    async tick(s: TenantSession, ctx: Ctx): Promise<number> {
      let n = 0;
      const due = await rowsOf<MonitorRow>(s, 'SELECT * FROM dados.quality_profile_monitors WHERE tenant_id=$1 AND next_refresh_at<=$2 ORDER BY next_refresh_at LIMIT 5 FOR UPDATE SKIP LOCKED', [s.tenantId, now()]);
      for (const m of due) {
        const id = await core.ownerIdentity(s, m.workspace_id, m);
        await s.query('UPDATE dados.quality_profile_monitors SET next_refresh_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3', [s.tenantId, m.workspace_id, m.table_id, next(m.config, now())]);
        if (!id) continue;
        try { await start(s, id, m, 'scheduled', ctx); n++; } catch (e) { if (!(e instanceof Refusal)) throw e; }
      }
      const pending = await rowsOf<RefreshRow & { workspace_id: string; publish_runs: Record<string, string> | null }>(s, "SELECT * FROM dados.quality_profile_refreshes WHERE tenant_id=$1 AND state IN('pending','running') ORDER BY started_at LIMIT 20 FOR UPDATE SKIP LOCKED", [s.tenantId]);
      for (const r of pending) {
        const m = await load(s, r.workspace_id, r.table_id), id = m ? await core.ownerIdentity(s, r.workspace_id, m) : null;
        const fail = async (error: string) => {
          await s.query("UPDATE dados.quality_profile_refreshes SET state='failed',error=$4,finished_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND refresh_id=$3", [s.tenantId, r.workspace_id, r.refresh_id, error]);
          if (m && id) await notifyFailure(s, id, m, r.refresh_id, ctx);
        };
        if (!m || !id) { await fail('access_denied'); continue; }
        try {
          if (r.state === 'pending') {
            const got = await runs.getRun(s, id, r.run_id!, ctx);
            if (!got.ok) { await fail('access_denied'); continue; }
            if (got.value.state === 'succeeded') {
              const page = await catalog.readResult(s, id, r.run_id!, { limit: 1000 }, ctx);
              if (page instanceof Denied) { await fail('access_denied'); continue; }
              const prev = (await rowsOf<{ metrics: Metrics }>(s, "SELECT metrics FROM dados.quality_profile_refreshes WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND state='succeeded' ORDER BY started_at DESC LIMIT 1", [s.tenantId, r.workspace_id, r.table_id]))[0]?.metrics ?? null;
              const metrics = evaluateMetrics(m.config, page.rows as never, prev), published = await publishRuns(s, id, m, r.refresh_id, metrics, ctx);
              if ('runs' in published) await s.query("UPDATE dados.quality_profile_refreshes SET state='running',metrics=$4,publish_runs=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND refresh_id=$3", [s.tenantId, r.workspace_id, r.refresh_id, JSON.stringify(metrics), JSON.stringify(published.runs)]);
              else await s.query("UPDATE dados.quality_profile_refreshes SET state='succeeded',finished_at=clock_timestamp(),metrics=$4,error=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND refresh_id=$3", [s.tenantId, r.workspace_id, r.refresh_id, JSON.stringify(metrics), 'Metrics computed; publishing the tables is not available in this installation (' + published.unavailable + ').']);
              n++;
            } else if (['failed', 'canceled', 'expired'].includes(got.value.state)) await fail('refresh_failed');
            else if (now().getTime() - r.started_at.getTime() > 15 * 60_000) await fail('timeout');
          } else {
            const states = [];
            for (const runId of Object.values(r.publish_runs ?? {})) { const got = await runs.getRun(s, id, runId, ctx); states.push(got.ok ? got.value.state : 'failed'); }
            if (states.some(x => ['failed', 'canceled', 'expired'].includes(x))) await fail('publish_failed');
            else if (states.length && states.every(x => x === 'succeeded')) { await s.query("UPDATE dados.quality_profile_refreshes SET state='succeeded',finished_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND refresh_id=$3", [s.tenantId, r.workspace_id, r.refresh_id]); n++; }
            else if (now().getTime() - r.started_at.getTime() > 45 * 60_000) await fail('timeout');
          }
        } catch (e) { if (!(e instanceof Refusal)) throw e; await fail('dependency_unavailable'); }
      }
      return n;
    },
  };
}
/** Safe arithmetic for derived metrics: numbers, metric names, + - * / and parentheses. */
export function evalArithmetic(expression: string, vars: Record<string, number>): number | null {
  const tokens = expression.replace(/\{\{|\}\}/g, ' ').match(/\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*|[()+\-*/]/g);
  if (!tokens || tokens.join('').length < expression.replace(/[\s{}]/g, '').length) return null;
  let at = 0;
  const peek = () => tokens[at], take = () => tokens[at++];
  const primary = (): number | null => {
    const t = take();
    if (t === undefined) return null;
    if (t === '(') { const v = sum(); return take() === ')' ? v : null; }
    if (t === '-') { const v = primary(); return v === null ? null : -v; }
    if (/^\d/.test(t)) return Number(t);
    return t in vars ? vars[t]! : null;
  };
  const term = (): number | null => { let v = primary(); while (v !== null && (peek() === '*' || peek() === '/')) { const op = take(), r = primary(); v = r === null || op === '/' && r === 0 ? null : op === '*' ? v * r : v / r; } return v; };
  function sum(): number | null { let v = term(); while (v !== null && (peek() === '+' || peek() === '-')) { const op = take(), r = term(); v = r === null ? null : op === '+' ? v + r : v - r; } return v; }
  const v = sum();
  return at === tokens.length && v !== null && Number.isFinite(v) ? v : null;
}
