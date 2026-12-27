// DAT-103: quality public operations (modules/data-quality.ts routes). Always with the identity of the caller.
import { jobLineageRunIds } from '@datacube/jobs';
import { jobPipelineRunIds } from '@datacube/pipelines';
import { isValid, Refusal } from '@datacube/contracts-ts';
import { Denied } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { createQualityCore, hidden, invalid, iso, sevenDays, beginIdempotent, finishIdempotent, assertIdempotencyKey, digest, parseSchema, parseTable } from './service.ts';
import type { Ctx, IncidentRow, QualityDeps, ScanRow, TableRow } from './service.ts';
import { createProfileService } from './profile.ts';
import * as stats from './stats.ts';

type Status = 'healthy' | 'unhealthy' | 'training' | 'error' | 'excluded' | 'not_enabled';
interface State extends TableRow { enabled: boolean; excluded: boolean; scan: ScanRow | null; incident: IncidentRow | null; scans7d: number }

export function createQualityService(deps: QualityDeps) {
  const core = createQualityCore(deps), profile = createProfileService(deps, core);
  const { rowsOf, now } = core;
  const idem = async <T>(s: TenantSession, i: ResolvedIdentity, op: string, key: string, payload: unknown, fn: () => Promise<T>): Promise<T> => {
    const sum = digest(payload), operation = `data-quality.${op}`;
    const prior = await beginIdempotent<T>(s, i.principal.subjectId, operation, assertIdempotencyKey(key), sum);
    if (prior.replay) return prior.replay;
    const result = await fn();
    await finishIdempotent(s, i.principal.subjectId, operation, key, sum, result);
    return result;
  };

  /** Status of each table of the requested schemas (or all enabled): last scan completed, open incident and week scans. */
  async function states(s: TenantSession, ws: string, filter: { catalog?: string | undefined; schema?: string | undefined; names?: Array<{ catalog: string; schema: string; table: string }> }): Promise<State[]> {
    const at = now();
    const rows = await rowsOf<TableRow & { enabled: boolean | null; excluded: string[] | null }>(s, `SELECT n.table_id,n.catalog_name,n.schema_name,n.table_name,n.dataset_id,m.anomaly_detection AS enabled,m.excluded_tables AS excluded
      FROM dados.table_names n LEFT JOIN dados.quality_schema_monitors m ON m.tenant_id=n.tenant_id AND m.workspace_id=n.workspace_id AND m.catalog_name=n.catalog_name AND m.schema_name=n.schema_name
      WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND ($3::text IS NULL OR n.catalog_name=$3) AND ($4::text IS NULL OR n.schema_name=$4)
        AND ($5::text[] IS NULL OR n.catalog_name||'.'||n.schema_name||'.'||n.table_name=ANY($5)) AND ($6::boolean OR m.anomaly_detection) ORDER BY n.catalog_name,n.schema_name,n.table_name LIMIT 2001`,
      [s.tenantId, ws, filter.catalog ?? null, filter.schema ?? null, filter.names ? filter.names.map(n => `${n.catalog}.${n.schema}.${n.table}`) : null, !!filter.names]);
    if (rows.length > 2000) throw new Refusal(429, 'quota_exceeded');
    if (!rows.length) return [];
    const ids = rows.map(r => r.table_id);
    const scans = await rowsOf<ScanRow>(s, `SELECT DISTINCT ON (table_id) * FROM dados.quality_table_scans WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=ANY($3) AND state='done' ORDER BY table_id,started_at DESC`, [s.tenantId, ws, ids]);
    const incidents = await rowsOf<IncidentRow>(s, 'SELECT * FROM dados.quality_incidents WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=ANY($3) AND resolved_at IS NULL', [s.tenantId, ws, ids]);
    const counts = await rowsOf<{ table_id: string; n: string }>(s, "SELECT table_id,count(*) AS n FROM dados.quality_table_scans WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=ANY($3) AND state='done' AND started_at>$4 GROUP BY table_id", [s.tenantId, ws, ids, new Date(at.getTime() - sevenDays)]);
    return rows.map(r => ({ ...r, enabled: !!r.enabled, excluded: !!r.excluded?.includes(r.table_name), scan: scans.find(x => x.table_id === r.table_id) ?? null, incident: incidents.find(x => x.table_id === r.table_id) ?? null, scans7d: Number(counts.find(c => c.table_id === r.table_id)?.n ?? 0) }));
  }
  const statusOf = (st: State): Status => !st.enabled ? 'not_enabled' : st.excluded ? 'excluded' : st.scan ? st.scan.status : 'training';
  const visible = async (s: TenantSession, i: ResolvedIdentity, ctx: Ctx, list: State[]) => { const see = core.visibility(s, i, ctx), out: State[] = []; for (const st of list) if (await see(st)) out.push(st); return out; };
  const incidentDto = (st: State, status: 'unhealthy' | 'healthy' | 'error') => {
    const sc = st.scan, inc = st.incident, at = now(), assigned = inc?.assigned_until && inc.assigned_until > at;
    return {
      tableId: st.table_id, table: core.full(st), catalog: st.catalog_name, schema: st.schema_name, name: st.table_name, status,
      firstDetectedAt: status === 'unhealthy' ? iso(inc?.first_detected_at ?? null) : null, lastScannedAt: iso(sc?.scanned_at ?? null),
      reasons: status === 'unhealthy' ? (inc?.reasons ?? sc?.reasons ?? []) : [], rootCause: status === 'unhealthy' ? sc?.root_cause ?? null : null,
      impact: sc?.impact ?? 'low', downstreamTables: sc?.downstream_tables ?? 0, downstreamQueries: sc?.downstream_queries ?? 0, scanFrequency: st.scans7d,
      assignedTo: assigned ? inc!.assigned_to : null, assignedUntil: assigned ? iso(inc!.assigned_until) : null, resolution: null, resolvedAt: null,
      errorState: status === 'error' ? sc?.error ?? 'scan_failed' : null, errorDetails: status === 'error' ? errorText(sc?.error ?? null) : null,
    };
  };
  const errorText = (e: string | null) => ({ access_denied: 'The monitor owner can no longer read the table.', engine_unavailable: 'The query engine is not available.', timeout: 'Reading the table took too long.', scan_failed: 'Reading the table failed.', dependency_unavailable: 'A dependency is not available.', table_missing: 'The table no longer exists.' } as Record<string, string>)[e ?? ''] ?? 'The scan failed.';

  return {
    profile,
    scheduled: { collect: core.collect, scanDue: core.scanDue, profileTick: profile.tick },
    async tick(s: TenantSession, ctx: Ctx): Promise<number> { return (await core.collect(s, ctx)) + (await core.scanDue(s, ctx)) + (await profile.tick(s, ctx)); },
    /** Now perform the scan and collection of the tenant (the scheduler does the same in the background). */
    async scanNow(s: TenantSession, ctx: Ctx): Promise<number> { return core.collect(s, ctx).then(async n => n + await core.scanDue(s, ctx)); },

    async getSchema(s: TenantSession, i: ResolvedIdentity, fullName: string, ctx: Ctx) {
      const { catalog, schema } = parseSchema(fullName);
      await core.manage(s, i, catalog, schema, ctx, false);
      return core.monitorDto(catalog, schema, await core.monitorOf(s, i.principal.workspaceId, catalog, schema));
    },
    async putSchema(s: TenantSession, i: ResolvedIdentity, fullName: string, raw: unknown, expected: number, key: string, ctx: Ctx) {
      const { catalog, schema } = parseSchema(fullName);
      await core.manage(s, i, catalog, schema, ctx);
      const body = await core.validateRequest(s, i, raw, ctx);
      return idem(s, i, 'schema.save', key, { fullName, body, expected }, async () => {
        const row = await core.saveOne(s, i, catalog, schema, body, expected, ctx);
        await core.scanSchema(s, i, row, ctx, 20);
        return core.monitorDto(catalog, schema, await core.monitorOf(s, i.principal.workspaceId, catalog, schema));
      });
    },
    async deleteSchema(s: TenantSession, i: ResolvedIdentity, fullName: string, expected: number, key: string, ctx: Ctx) {
      const { catalog, schema } = parseSchema(fullName), ws = i.principal.workspaceId;
      await core.manage(s, i, catalog, schema, ctx);
      return idem(s, i, 'schema.delete', key, { fullName, expected }, async () => {
        const prior = await core.monitorOf(s, ws, catalog, schema, true);
        if (!prior || prior.revision !== expected) throw prior ? new Refusal(409, 'revision_conflict') : hidden();
        for (const table of ['quality_table_scans', 'quality_incidents']) await s.query(`DELETE FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4`, [s.tenantId, ws, catalog, schema]);
        await s.query('DELETE FROM dados.quality_schema_monitors WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4', [s.tenantId, ws, catalog, schema]);
        await core.audit(s, i, 'data-quality.schema.delete', 'schema', `${catalog}.${schema}`, ctx, { revision: prior.revision });
        return core.monitorDto(catalog, schema, undefined);
      });
    },
    async catalogSchemas(s: TenantSession, i: ResolvedIdentity, catalog: string, ctx: Ctx) {
      const ws = i.principal.workspaceId;
      const exists = await s.query('SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, ws, catalog]);
      if (!exists.rowCount) throw hidden();
      const names = await rowsOf<{ schema_name: string }>(s, 'SELECT schema_name FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ORDER BY schema_name LIMIT 500', [s.tenantId, ws, catalog]);
      const items = [];
      for (const n of names) {
        if (!await core.canManage(s, i, catalog, n.schema_name, ctx)) continue;
        const mon = await core.monitorOf(s, ws, catalog, n.schema_name), list = mon?.anomaly_detection ? (await states(s, ws, { catalog, schema: n.schema_name })).filter(t => !t.excluded) : [];
        items.push({ catalog, schema: n.schema_name, enabled: !!mon?.anomaly_detection, revision: mon?.revision ?? 0, monitoredTables: list.length, unhealthyTables: list.filter(t => statusOf(t) === 'unhealthy').length });
      }
      return { items };
    },
    async putCatalogSchemas(s: TenantSession, i: ResolvedIdentity, catalog: string, raw: unknown, key: string, ctx: Ctx) {
      if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { schemas?: unknown }).schemas)) throw invalid();
      const body = raw as { schemas: string[]; config: unknown };
      if (body.schemas.length < 1 || body.schemas.length > 50 || new Set(body.schemas).size !== body.schemas.length) throw invalid('schemas');
      for (const name of body.schemas) await core.manage(s, i, catalog, parseSchema(`${catalog}.${name}`).schema, ctx);
      const config = await core.validateRequest(s, i, body.config, ctx);
      return idem(s, i, 'catalog.batch', key, { catalog, body }, async () => {
        const items = [];
        for (const name of body.schemas) {
          const row = await core.saveOne(s, i, catalog, name, config, null, ctx);
          await core.scanSchema(s, i, row, ctx, 10);
          items.push(core.monitorDto(catalog, name, await core.monitorOf(s, i.principal.workspaceId, catalog, name)));
        }
        return { items };
      });
    },

    async overview(s: TenantSession, i: ResolvedIdentity, q: { catalog?: string; schema?: string }, ctx: Ctx) {
      const ws = i.principal.workspaceId;
      const list = (await visible(s, i, ctx, (await states(s, ws, q)).filter(t => t.enabled && !t.excluded)));
      const healthy = list.filter(t => statusOf(t) === 'healthy').length, unhealthy = list.filter(t => statusOf(t) === 'unhealthy').length;
      const count = async (table: string) => Number((await rowsOf<{ n: string }>(s, `SELECT count(*) AS n FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::text IS NULL OR catalog_name=$3) AND ($4::text IS NULL OR schema_name=$4)`, [s.tenantId, ws, q.catalog ?? null, q.schema ?? null]))[0]!.n);
      const monitors = await rowsOf<{ catalog_name: string; schema_name: string }>(s, 'SELECT catalog_name,schema_name FROM dados.quality_schema_monitors WHERE tenant_id=$1 AND workspace_id=$2 AND anomaly_detection AND ($3::text IS NULL OR catalog_name=$3) ORDER BY schema_name', [s.tenantId, ws, q.catalog ?? null]);
      const owners = new Map((await rowsOf<{ catalog_name: string; owner_subject_id: string }>(s, 'SELECT catalog_name,owner_subject_id FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, ws])).map(r => [r.catalog_name, r.owner_subject_id]));
      const byCatalog = new Map<string, State[]>();
      for (const t of list) byCatalog.set(t.catalog_name, [...(byCatalog.get(t.catalog_name) ?? []), t]);
      const pct = (h: number, u: number) => h + u ? Math.round((h * 100) / (h + u)) : null;
      const catalogs = [...byCatalog].map(([catalog, ts]) => {
        const h = ts.filter(t => statusOf(t) === 'healthy').length, u = ts.filter(t => statusOf(t) === 'unhealthy');
        return { catalog, owner: owners.get(catalog) ?? null, monitoredTables: ts.length, criticalUnhealthy: u.filter(t => t.scan?.impact === 'high').length, healthyPercent: pct(h, u.length), unhealthy: u.length };
      }).sort((a, b) => b.unhealthy - a.unhealthy || a.catalog.localeCompare(b.catalog)).map(({ unhealthy: _u, ...c }) => c);
      return {
        healthyPercent: pct(healthy, unhealthy), healthyTables: healthy, unhealthyTables: unhealthy, errorTables: list.filter(t => statusOf(t) === 'error').length, trainingTables: list.filter(t => statusOf(t) === 'training').length,
        monitoredTables: list.length, monitoredSchemas: monitors.length, totalSchemas: await count('schemas'), totalTables: await count('table_names'), catalogs, schemas: monitors.map(m => m.schema_name),
      };
    },
    async incidents(s: TenantSession, i: ResolvedIdentity, q: { catalog?: string; schema?: string; status?: 'unhealthy' | 'healthy' | 'error' }, ctx: Ctx) {
      const list = await visible(s, i, ctx, (await states(s, i.principal.workspaceId, q)).filter(t => t.enabled && !t.excluded && t.scan));
      const status = q.status ?? 'unhealthy', wanted = list.filter(t => statusOf(t) === status);
      const order = { high: 0, medium: 1, low: 2 } as const;
      return { items: wanted.map(t => incidentDto(t, status as 'unhealthy')).sort((a, b) => status === 'unhealthy' ? order[a.impact] - order[b.impact] || String(a.firstDetectedAt).localeCompare(String(b.firstDetectedAt)) : a.table.localeCompare(b.table)).slice(0, 1000) };
    },
    async resolved(s: TenantSession, i: ResolvedIdentity, q: { catalog?: string; schema?: string }, ctx: Ctx) {
      const ws = i.principal.workspaceId;
      const rows = await rowsOf<IncidentRow & { impact: 'high' | 'medium' | 'low' | null; dt: number | null; dq: number | null }>(s, `SELECT x.*,sc.impact,sc.downstream_tables AS dt,sc.downstream_queries AS dq FROM dados.quality_incidents x
        LEFT JOIN LATERAL (SELECT impact,downstream_tables,downstream_queries FROM dados.quality_table_scans WHERE tenant_id=x.tenant_id AND workspace_id=x.workspace_id AND table_id=x.table_id AND impact IS NOT NULL ORDER BY started_at DESC LIMIT 1) sc ON true
        WHERE x.tenant_id=$1 AND x.workspace_id=$2 AND x.resolved_at IS NOT NULL AND ($3::text IS NULL OR x.catalog_name=$3) AND ($4::text IS NULL OR x.schema_name=$4) ORDER BY x.resolved_at DESC LIMIT 200`, [s.tenantId, ws, q.catalog ?? null, q.schema ?? null]);
      const see = core.visibility(s, i, ctx), items = [];
      for (const r of rows) {
        if (!await see(r)) continue;
        items.push({ tableId: r.table_id, table: core.full(r), catalog: r.catalog_name, schema: r.schema_name, name: r.table_name, status: 'healthy' as const, firstDetectedAt: iso(r.first_detected_at), lastScannedAt: null, reasons: r.reasons, rootCause: null,
          impact: r.impact ?? 'low', downstreamTables: r.dt ?? 0, downstreamQueries: r.dq ?? 0, scanFrequency: 0, assignedTo: null, assignedUntil: null, resolution: r.resolution, resolvedAt: iso(r.resolved_at), errorState: null, errorDetails: null });
      }
      return { items };
    },
    async review(s: TenantSession, i: ResolvedIdentity, tableId: string, action: 'assign' | 'dismiss', key: string, ctx: Ctx) {
      const ws = i.principal.workspaceId;
      const st = (await states(s, ws, {})).find(t => t.table_id === tableId);
      if (!st || !(await visible(s, i, ctx, [st])).length) throw hidden();
      return idem(s, i, `incident.${action}`, key, { tableId, action }, async () => {
        const open = (await rowsOf<IncidentRow>(s, 'SELECT * FROM dados.quality_incidents WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND resolved_at IS NULL FOR UPDATE', [s.tenantId, ws, tableId]))[0];
        if (!open) throw new Refusal(409, 'invalid_transition');
        const until = new Date(now().getTime() + sevenDays);
        if (action === 'assign') await s.query('UPDATE dados.quality_incidents SET assigned_to=$4,assigned_until=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND incident_id=$3', [s.tenantId, ws, open.incident_id, i.principal.subjectId, until]);
        else await s.query("UPDATE dados.quality_incidents SET resolved_at=$4,resolution='not_an_issue',dismissed_until=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND incident_id=$3", [s.tenantId, ws, open.incident_id, now(), until]);
        await core.audit(s, i, `data-quality.incident.${action}`, 'dataset', st.dataset_id, ctx, { table: core.full(st) });
        const fresh = (await states(s, ws, { catalog: st.catalog_name, schema: st.schema_name })).find(t => t.table_id === tableId)!;
        if (action === 'assign') return incidentDto(fresh, 'unhealthy');
        return { ...incidentDto({ ...fresh, scan: fresh.scan && { ...fresh.scan, status: 'healthy' } }, 'healthy'), resolution: 'not_an_issue' as const, resolvedAt: now().toISOString() };
      });
    },
    async health(s: TenantSession, i: ResolvedIdentity, raw: unknown, ctx: Ctx) {
      if (!isValid('QualityHealthRequest', raw)) throw invalid();
      const names = (raw as { tables: string[] }).tables.map(parseTable);
      const list = await visible(s, i, ctx, await states(s, i.principal.workspaceId, { names }));
      return { items: list.map(t => { const status = statusOf(t); return { table: core.full(t), tableId: t.table_id, status, reasons: status === 'unhealthy' ? t.incident?.reasons ?? t.scan?.reasons ?? [] : [], lastScannedAt: iso(t.scan?.scanned_at ?? null), firstDetectedAt: status === 'unhealthy' ? iso(t.incident?.first_detected_at ?? null) : null }; }) };
    },
    async tableDetail(s: TenantSession, i: ResolvedIdentity, fullName: string, ctx: Ctx) {
      const n = parseTable(fullName), ws = i.principal.workspaceId;
      const st = (await states(s, ws, { names: [n] }))[0];
      if (!st) throw hidden();
      const found = await deps.catalog.tableAccess(s, i, n, ctx);
      if (found instanceof Denied) throw hidden();
      const sc = st.scan, status = statusOf(st), checks: unknown[] = [];
      if (sc?.freshness) {
        const f = sc.freshness, limit = f.limitAt && f.lastCommitAt ? (Date.parse(f.limitAt) - Date.parse(f.lastCommitAt)) / 60_000 : null;
        checks.push({ kind: 'freshness', status: f.status, summary: f.status === 'training' ? 'Building the baseline: there are still too few commits to predict the next one.' : `Last commit ${Math.round(f.minutesSince ?? 0)} min ago; typical interval ${Math.round(f.typicalMinutes ?? 0)} min.`,
          lastValue: f.minutesSince, expectedLow: f.status === 'training' ? null : 0, expectedHigh: limit, unit: 'minutes', column: null, slice: null, series: f.series });
      }
      const c = sc?.completeness;
      if (c) {
        const line = (x: stats.CompletenessResult, label: string) => ({ kind: 'completeness', status: x.status, summary: x.status === 'training' ? 'Building the baseline: there are not enough days yet for the expected range.' : `${label}${x.rows24h} rows in the last 24 h; expected range ${x.expectedLow} to ${x.expectedHigh}.`,
          lastValue: x.rows24h, expectedLow: x.expectedLow, expectedHigh: x.expectedHigh, unit: 'rows', column: null, series: x.series });
        checks.push({ ...line(c.table, ''), slice: null }, ...c.slices.map(x => ({ ...line(x, ''), slice: { column: x.column, value: x.value } })));
        for (const nl of c.nulls ?? []) checks.push({ kind: 'percent_null', status: nl.status, summary: nl.status === 'training' ? `${nl.column}: building the baseline.` : `${nl.column}: ${nl.percent.toFixed(1)}% null (limit ${nl.expectedHigh?.toFixed(1)}%).`, lastValue: nl.percent, expectedLow: null, expectedHigh: nl.expectedHigh, unit: 'percent', column: nl.column, slice: null, series: nl.series });
      }
      return {
        table: core.full(st), tableId: st.table_id, status, scannedAt: iso(sc?.scanned_at ?? null), checks, rootCause: status === 'unhealthy' ? sc?.root_cause ?? null : null,
        monitoredBySchema: st.enabled && !st.excluded, profile: await profile.dto(s, i, st.table_id, ctx), canEnable: await core.canManage(s, i, st.catalog_name, st.schema_name, ctx),
      };
    },
    /** Warning event (name, state and root cause) of an open incident, only for those who can see the table. */
    async alertEvent(s: TenantSession, i: ResolvedIdentity, tableId: string, ctx: Ctx) {
      const ws = i.principal.workspaceId;
      if (tableId.startsWith('refresh-')) {
        const r = (await rowsOf<{ catalog_name: string; schema_name: string; table_name: string }>(s, "SELECT m.catalog_name,m.schema_name,m.table_name FROM dados.quality_profile_refreshes f JOIN dados.quality_profile_monitors m ON m.tenant_id=f.tenant_id AND m.workspace_id=f.workspace_id AND m.table_id=f.table_id WHERE f.tenant_id=$1 AND f.workspace_id=$2 AND f.refresh_id=$3 AND f.state='failed'", [s.tenantId, ws, tableId.slice(8)]))[0];
        if (!r || !await core.visibility(s, i, ctx)(r)) return null;
        return { name: core.full(r).slice(0, 200), state: 'profile refresh failed' };
      }
      const inc = (await rowsOf<IncidentRow>(s, 'SELECT * FROM dados.quality_incidents WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND resolved_at IS NULL', [s.tenantId, ws, tableId]))[0];
      if (!inc || !await core.visibility(s, i, ctx)(inc)) return null;
      const sc = (await rowsOf<ScanRow>(s, "SELECT root_cause FROM dados.quality_table_scans WHERE tenant_id=$1 AND workspace_id=$2 AND table_id=$3 AND state='done' ORDER BY started_at DESC LIMIT 1", [s.tenantId, ws, tableId]))[0];
      const cause = sc?.root_cause ? ` (causa: ${sc.root_cause.name})` : '';
      return { name: (core.full(inc) + cause).slice(0, 200), state: ('unhealthy: ' + inc.reasons.join(', ')).slice(0, 64) };
    },
    async outputTables(s: TenantSession, i: ResolvedIdentity, jobId: string, ctx: Ctx) {
      const ws = i.principal.workspaceId;
      const runIds = await jobLineageRunIds(s, i, jobId, (ids, readable) => jobPipelineRunIds(s, i, ids, readable), deps.policy);
      if (!runIds.length) return { items: [] };
      const rows = await rowsOf<{ dataset_id: string }>(s, 'SELECT DISTINCT dataset_id FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND producer_run_id=ANY($3)', [s.tenantId, ws, runIds]);
      const names = await rowsOf<TableRow>(s, 'SELECT table_id,catalog_name,schema_name,table_name,dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=ANY($3)', [s.tenantId, ws, rows.map(r => r.dataset_id)]);
      const see = core.visibility(s, i, ctx), items = [];
      for (const t of names) {
        if (!await see(t)) continue;
        const mon = !!(await core.monitorOf(s, ws, t.catalog_name, t.schema_name))?.anomaly_detection;
        items.push({ table: core.full(t), tableId: t.table_id, catalog: t.catalog_name, schema: t.schema_name, name: t.table_name, monitored: mon });
      }
      return { items };
    },
  };
}
export type QualityService = ReturnType<typeof createQualityService>;
