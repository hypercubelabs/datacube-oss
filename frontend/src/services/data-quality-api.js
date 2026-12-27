// Data Quality Monitoring through the real API (DAT-103, group data; summary in contracts/v1/openapi.json, contract in
// contracts/v1/openapi.json). Every route and body of the feature lives in this file, so a contract change is a one-file fix.
// Routes: /v1/data-quality/* and GET /v1/jobs/{id}/output-tables. Nothing is invented: a missing value stays null (a dash on screen).
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';

const BASE = '/v1/data-quality';
export const MAX_SLICES = 3;
export const MAX_BATCH = 50;
export const STATUSES = ['healthy', 'unhealthy', 'training', 'error', 'excluded', 'not_enabled'];
export const STATUS_LABEL = {healthy: phrase('Healthy'), unhealthy: phrase('Unhealthy'), training: phrase('Training'), error: phrase('Error'), excluded: phrase('Excluded'), not_enabled: phrase('Not enabled')};
export const GRANULARITIES = [['5 minutes', '5 minutes'], ['30 minutes', '30 minutes'], ['1 hour', '1 hour'], ['1 day', '1 day'], ['1 week', '1 week'], ['2 weeks', '2 weeks'], ['3 weeks', '3 weeks'], ['4 weeks', '4 weeks'], ['1 month', '1 month'], ['1 year', '1 year']];
export const PROFILE_TYPES = [['time_series', phrase('Time series'), phrase('Quality metrics aggregated over time windows')], ['snapshot', phrase('Snapshot'), phrase('Quality metrics calculated over the full table')], ['inference', phrase('Inference'), phrase('Model drift and performance over time')]];

const list = body => Array.isArray(body?.items) ? body.items : [];
const etagOf = (result, body) => result.etag || (body?.revision != null ? `"${body.revision}"` : null);
const status = value => { const text = String(value ?? '').toLowerCase(); return STATUSES.includes(text) ? text : null; };
const person = item => ({kind: item?.kind === 'destination' ? 'destination' : 'user', id: String(item?.id ?? ''), name: String(item?.name ?? item?.id ?? '')});

export function splitName(name) {
  const parts = String(name || '').split('.');
  if (parts.length !== 3 || parts.some(part => !part)) throw new Error(phrase('A table is named catalog.schema.table.'));
  return {catalog: parts[0], schema: parts[1], table: parts[2]};
}
const schemaPath = (catalog, schema) => `${BASE}/schemas/${segment(`${catalog}.${schema}`)}`;
const tablePath=name=>{splitName(name);if(typeof name!=='string'||name.length>200||!/^([a-z0-9][a-z0-9_]{0,62}|cat:[a-f0-9]{32})\.[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}$/.test(name))throw Error(phrase('A table is named catalog.schema.table.'));return `${BASE}/tables/${encodeURIComponent(name)}`;};

// ---- Normalizers ----
export function schemaMonitor(body, etag) {
  return {
    enabled: body?.enabled === true, anomalyDetection: body?.anomalyDetection !== false, slices: (body?.slices ?? []).map(String), alertsEnabled: body?.alertsEnabled === true,
    recipients: (body?.recipients ?? []).map(person), excludedTables: (body?.excludedTables ?? []).map(String), revision: body?.revision ?? 0, etag: etag ?? '"0"',
  };
}
export const healthEntry = item => ({table: String(item?.table ?? ''), tableId: item?.tableId ?? null, status: status(item?.status) ?? 'not_enabled', lastScannedAt: item?.lastScannedAt ?? null, reasons: item?.reasons ?? []});
const series = points => (points ?? []).map(p => ({at: p.at, observed: p.observed ?? null, low: p.expectedLow ?? null, high: p.expectedHigh ?? null})).filter(p => p.at && Number.isFinite(Date.parse(p.at)));
const rootCause = item => ({kind: String(item.kind ?? 'job'), id: String(item.id ?? ''), name: String(item.name ?? item.id ?? ''), detail: item.detail ?? null});
const refreshRow = r => r ? {id: String(r.id ?? ''), state: String(r.state ?? ''), startedAt: r.startedAt ?? null, finishedAt: r.finishedAt ?? null, error: r.error ?? null} : null;
export const REFRESH_RUNNING = ['pending', 'queued', 'running'];
// The monitor as the form edits it (e-mails of failures live in notifications.onFailure).
export function monitorBody(m) {
  return {
    profileType: m.profileType ?? 'snapshot', granularities: m.granularities ?? [], timestampColumn: m.timestampColumn ?? '',
    inference: {problemType: m.inference?.problemType ?? 'classification', predictionColumn: m.inference?.predictionColumn ?? '', labelColumn: m.inference?.labelColumn ?? '', modelIdColumn: m.inference?.modelIdColumn ?? ''},
    schedule: {mode: m.schedule?.mode ?? 'manual', cron: m.schedule?.cron || '0 0 * * *', timezone: m.schedule?.timezone ?? 'UTC'},
    notifications: {onFailure: m.failureEmails ?? []}, metricsSchema: m.metricsSchema ?? '', assetsDirectory: m.assetsDirectory ?? '', baselineTable: m.baselineTable ?? '',
    slicingExpressions: m.slicingExpressions ?? [], customMetrics: (m.customMetrics ?? []).map(c => ({name: c.name ?? '', type: c.type ?? 'aggregate', inputColumns: c.inputColumns ?? [], outputType: c.outputType ?? '', definition: c.definition ?? ''})),
  };
}
function profileView(m, etag) {
  return {monitor: {...monitorBody(m), etag: etag ?? (m.revision != null ? `"${m.revision}"` : null)}, lastRefresh: refreshRow(m.lastRefresh), nextRefreshAt: m.nextRefreshAt ?? null, cdfWarning: m.cdfWarning === true, metricTables: [m.profileMetricsTable, m.driftMetricsTable].filter(Boolean)};
}
export function tableDetails(body) {
  const profile = body?.profile ?? null;
  return {
    table: body?.table ?? null, status: status(body?.status) ?? 'not_enabled', anomalyEnabled: body?.monitoredBySchema === true, canEnable: body?.canEnable === true,
    lastScannedAt: body?.scannedAt ?? null, reason: (body?.reasons ?? []).join(', ') || null, errorState: body?.errorState ?? null,
    checks: (body?.checks ?? []).map(c => ({kind: String(c.kind ?? ''), status: status(c.status) ?? 'error', summary: c.summary ?? '', unit: c.unit ?? '', column: c.column ?? null, slice: c.slice ?? null, lastValue: c.lastValue ?? null, series: series(c.series)})),
    rootCause: body?.rootCause ? [rootCause(body.rootCause)] : [], profiling: profile ? profileView(profile) : null,
  };
}
const incident = item => ({
  tableId: item.tableId ?? '', table: String(item.table ?? ''), schema: item.schema ?? null, status: status(item.status) ?? 'unhealthy', firstDetectedAt: item.firstDetectedAt ?? null, lastScannedAt: item.lastScannedAt ?? null,
  reason: (item.reasons ?? []).join(', ') || null, rootCause: item.rootCause ? [rootCause(item.rootCause)] : [], impact: item.impact ?? null, scanFrequency: item.scanFrequency ?? null,
  errorState: item.errorState ?? null, details: item.errorDetails ?? null, assignedTo: item.assignedTo ?? null, assignedUntil: item.assignedUntil ?? null, resolution: item.resolution ?? null, resolvedAt: item.resolvedAt ?? null,
});

// ---- Bodies (pure, exported for tests) ----
export const schemaBody = ({anomalyDetection = true, slices = [], alertsEnabled = false, recipients = [], excludedTables = []}) => ({
  anomalyDetection, slices: slices.slice(0, MAX_SLICES), alertsEnabled, recipients: alertsEnabled ? recipients.map(r => ({kind: r.kind, id: r.id})) : [], excludedTables,
});
export function validateSchemaDraft(draft) {
  if (draft.slices.length > MAX_SLICES) return phrase`Choose at most ${MAX_SLICES} columns to slice by.`;
  if (draft.alertsEnabled && !draft.recipients.length) return phrase('Add at least one recipient or disable alerts.');
  return null;
}
export function cronOf({every = 'day', hours = 0, minutes = 0, weekday = 1, monthday = 1}) {
  const h = Math.min(23, Math.max(0, Number(hours) || 0)), m = Math.min(59, Math.max(0, Number(minutes) || 0));
  return every === 'week' ? `${m} ${h} * * ${weekday}` : every === 'month' ? `${m} ${h} ${Math.min(28, Math.max(1, Number(monthday) || 1))} * *` : `${m} ${h} * * *`;
}
export function parseCron(cron) {
  const p = String(cron || '').trim().split(/\s+/);
  if (p.length !== 5 || !/^\d+$/.test(p[0]) || !/^\d+$/.test(p[1])) return null;
  return {every: p[4] !== '*' ? 'week' : p[2] !== '*' ? 'month' : 'day', minutes: Number(p[0]), hours: Number(p[1]), weekday: /^\d$/.test(p[4]) ? Number(p[4]) : 1, monthday: /^\d+$/.test(p[2]) ? Number(p[2]) : 1};
}
export function monitorRequest(d) {
  const ts = d.profileType === 'time_series', inference = d.profileType === 'inference';
  return {
    profileType: d.profileType, granularities: ts || inference ? d.granularities : [], timestampColumn: ts || inference ? d.timestampColumn : null,
    inference: inference ? {problemType: d.inference.problemType, predictionColumn: d.inference.predictionColumn, labelColumn: d.inference.labelColumn || null, modelIdColumn: d.inference.modelIdColumn} : null,
    schedule: d.schedule.mode === 'scheduled' ? {mode: 'scheduled', cron: d.schedule.cron, timezone: d.schedule.timezone || 'UTC'} : {mode: 'manual', cron: null, timezone: d.schedule.timezone || 'UTC'},
    failureEmails: d.notifications.onFailure.filter(Boolean), metricsSchema: d.metricsSchema, assetsDirectory: d.assetsDirectory || null,
    baselineTable: d.baselineTable || null, slicingExpressions: d.slicingExpressions.filter(Boolean),
    customMetrics: d.customMetrics.filter(c => c.name).map(c => ({name: c.name, type: c.type, inputColumns: c.inputColumns, outputType: c.outputType, definition: c.definition})),
  };
}
export function validateMonitorDraft(d) {
  const ts = d.profileType === 'time_series', inference = d.profileType === 'inference';
  if (!['time_series', 'snapshot', 'inference'].includes(d.profileType)) return phrase('Choose the profile type.');
  if ((ts || inference) && !d.granularities.length) return phrase('Choose at least one metric granularity.');
  if ((ts || inference) && !d.timestampColumn) return phrase('Choose the timestamp column.');
  if (inference && (!d.inference.predictionColumn || !d.inference.modelIdColumn)) return phrase('Inference needs a prediction column and a model ID column.');
  if (!/^[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/.test(d.metricsSchema)) return phrase('The metric tables schema is written catalog.schema.');
  if (d.assetsDirectory && !d.assetsDirectory.startsWith('/')) return phrase('The assets directory is a path that starts with /.');
  if (d.schedule.mode === 'scheduled' && !/^\S+( \S+){4}$/.test(d.schedule.cron)) return phrase('The schedule is not a valid cron expression.');
  const bad = d.notifications.onFailure.filter(Boolean).find(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  if (bad) return phrase`"${bad}" is not an e-mail address.`;
  const metric = d.customMetrics.find(c => c.name && (!c.definition || !c.outputType));
  if (metric) return phrase`The custom metric "${metric.name}" needs an output type and a definition.`;
  return null;
}
const filters = ({catalog, schema}, extra = {}) => { const params = new URLSearchParams(extra); if (catalog) params.set('catalog', catalog); if (schema) params.set('schema', schema); return params.size ? '?' + params : ''; };

export const dataQualityApi = {
  // Without a monitor the server answers enabled:false and ETag "0", which is the If-Match of the first PUT.
  async getSchema(catalog, schema, signal) { const r = await request(schemaPath(catalog, schema), {signal}); return schemaMonitor(r.body, etagOf(r, r.body)); },
  async putSchema(catalog, schema, draft, etag) { const r = await change(schemaPath(catalog, schema), {method: 'PUT', body: schemaBody(draft), etag: etag || '"0"'}); return schemaMonitor(r.body, etagOf(r, r.body)); },
  async deleteSchema(catalog, schema, etag) { await change(schemaPath(catalog, schema), {method: 'DELETE', etag: etag || '"0"'}); },
  // Only the schemas the person manages come back.
  async catalogSchemas(catalog, signal) {
    const r = await request(`${BASE}/catalogs/${segment(catalog)}/schemas`, {signal});
    return list(r.body).map(item => ({name: String(item.schema), enabled: item.enabled === true, manageable: true, tables: item.monitoredTables ?? null}));
  },
  async enableSchemas(catalog, schemas) {
    if (!schemas.length || schemas.length > MAX_BATCH) throw new Error(phrase`Choose between 1 and ${MAX_BATCH} schemas.`);
    return list((await change(`${BASE}/catalogs/${segment(catalog)}/schemas`, {method: 'PUT', body: {schemas, config: schemaBody({})}})).body);
  },
  async overview(filter = {}, signal) {
    const b = (await request(`${BASE}/overview${filters(filter)}`, {signal})).body ?? {}, ratio = (a, t) => t ? a / t * 100 : null;
    return {
      healthyPercent: b.healthyPercent ?? null, healthy: b.healthyTables ?? 0, unhealthy: b.unhealthyTables ?? 0, error: b.errorTables ?? 0,
      monitoredSchemasPercent: ratio(b.monitoredSchemas, b.totalSchemas), monitoredTablesPercent: ratio(b.monitoredTables, b.totalTables),
      catalogs: (b.catalogs ?? []).map(c => ({name: String(c.catalog), monitoredTables: c.monitoredTables ?? 0, criticalUnhealthy: c.criticalUnhealthy ?? 0, healthyPercent: c.healthyPercent ?? null, owner: c.owner ?? null})),
      schemas: (b.schemas ?? []).map(String),
    };
  },
  async incidents({catalog, schema, status: st}, signal) { return list((await request(`${BASE}/incidents${filters({catalog, schema}, {status: st})}`, {signal})).body).map(incident); },
  async resolved(filter, signal) { return list((await request(`${BASE}/incidents/resolved${filters(filter)}`, {signal})).body).map(incident); },
  async assign(tableId) { return (await change(`${BASE}/incidents/${segment(tableId)}:assign`, {method: 'POST'})).body; },
  async dismiss(tableId) { return (await change(`${BASE}/incidents/${segment(tableId)}:dismiss`, {method: 'POST'})).body; },
  async table(name, signal) { return tableDetails((await request(tablePath(name), {signal})).body); },
  // Indicators in one call for lists, overviews and lineage. Returns Map(fullName -> entry).
  async health(tables, signal) {
    const r = await change(`${BASE}/health`, {method: 'POST', body: {tables: [...new Set(tables)].slice(0, 200)}, signal, fresh: true});
    return new Map(list(r.body).map(healthEntry).filter(entry => entry.table).map(entry => [entry.table, entry]));
  },
  // Data profiling monitor of a table (404 = none).
  async getMonitor(name, signal) {
    try { const r = await request(`${tablePath(name)}/monitor`, {signal}); return profileView(r.body ?? {}, etagOf(r, r.body)); }
    catch (error) { if (error.status === 404) return null; throw error; }
  },
  async createMonitor(name, draft) { const r = await change(`${tablePath(name)}/monitor`, {method: 'POST', body: monitorRequest(draft)}); return profileView(r.body ?? {}, r.etag); },
  async updateMonitor(name, draft, etag) { const r = await change(`${tablePath(name)}/monitor`, {method: 'PUT', body: monitorRequest(draft), etag}); return profileView(r.body ?? {}, r.etag); },
  async deleteMonitor(name, etag) { await change(`${tablePath(name)}/monitor`, {method: 'DELETE', etag}); },
  async refresh(name) { return refreshRow((await change(`${tablePath(name)}/monitor/refreshes`, {method: 'POST', fresh: true})).body); },
  async refreshes(name, signal) { return list((await request(`${tablePath(name)}/monitor/refreshes`, {signal})).body).map(refreshRow); },
  // Tables the runs of a job wrote (from lineage), for "Enable monitoring" on the job page.
  async jobOutputTables(jobId, signal) {
    return list((await request(`/v1/jobs/${segment(jobId)}/output-tables`, {signal})).body).map(item => String(item.table)).filter(name => name.split('.').length === 3);
  },
};
