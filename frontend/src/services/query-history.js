import {personLabel,loadPeople} from './people.js';
// Query history through the real API (GET /v1/query-history): one row per run of a saved query or of an alert's SQL.
// Every filter goes to the server (user, time, status, compute, duration, status, source, Statement ID) and so does the
// Duration sort; the list growths page by page (nextCursor) as the person scrolls. The server has total: the counter shows
// what is loaded. A page may come back empty with a cursor (runs the person cannot read), so list() follows it a few times.
import {request, segment} from '../real/api.js';
import {computePools} from './compute-pools-api.js';
import {engineMessage} from '../real/run-errors.js';
import {phrase, t} from '../core/i18n.js';
export const HISTORY_STATEMENTS=['ALTER','ANALYZE','CALL','COPY','CREATE','DELETE','DESCRIBE','DROP','EXPLAIN','GRANT','INSERT','MERGE','OPTIMIZE','OTHER','REFRESH','REPLACE','REVOKE','SELECT','SET','SHOW','TRUNCATE','UPDATE','USE'];
export const HISTORY_COLUMNS=[['name',phrase('Query')],['startedAt',phrase('Started at')],['endedAt',phrase('Ended at')],['executionTime',phrase('Execution time')],['duration',phrase('Duration')],['source',phrase('Source')],['sourceType',phrase('Source type')],['computeName',phrase('Compute')],['user',phrase('User')],['runAs',phrase('Run as')],['queryTags',phrase('Query tags')],['insights','Insights']];
export const HISTORY_STATUS=[['Queued',phrase('Queued')],['Running',phrase('Running')],['Succeeded',phrase('Finished')],['Cancelled',phrase('Canceled')],['Failed',phrase('Failed')]];
// Sources the server tells apart: runs of a saved query (SQL Editor, jobs) and runs of an alert's SQL.
export const historySources=()=>[['query',t('queryHistory.sourceQueries')],['alert',t('queryHistory.sourceAlerts')]];
export const PAGE_SIZE = 50;
const EMPTY_PAGES = 5;
// Which group of the status filter each server status belongs to.
const GROUP = {accepted:'Queued', queued:'Queued', preparing:'Queued', running:'Running', committing:'Running', cancel_requested:'Running', succeeded:'Succeeded', failed:'Failed', expired:'Failed', canceled:'Cancelled'};
export const statusesOf = groups => Object.keys(GROUP).filter(status => groups.includes(GROUP[status]));
const ALERT_PREFIX = 'sample-alert-', ALERT_PREVIEW_PREFIX = 'sample-alert-preview-', EDITOR_PREFIX = 'sample-editor-';
// Alerts by the id of their internal query (GET /v1/alerts), so a run of an alert names and links the alert.
let alerts = new Map();
export const setAlertNames = list => { alerts = new Map((list || []).filter(alert => alert?.query?.id).map(alert => [alert.query.id, {id: alert.id, name: alert.name}])); };
const oneLine = sql => String(sql).replace(/\s+/g, ' ').trim().slice(0, 300);
const problem = error => error ? engineMessage(error) || [error.code, error.title || error.detail].filter(Boolean).join(' · ') || phrase('The run failed.') : null;
function sourceOf(item) {
  const queryId = item.query.id;
  if (item.source === 'alert' || queryId.startsWith(ALERT_PREFIX)) {
    if (queryId.startsWith(ALERT_PREVIEW_PREFIX)) return {kind: 'alert', label: t('queryHistory.alertPreview'), href: null};
    const alert = alerts.get(queryId);
    return alert ? {kind: 'alert', label: alert.name || alert.id, href: '#/alerts?id=' + encodeURIComponent(alert.id)} : {kind: 'alert', label: t('queryHistory.sourceAlert'), href: null};
  }
  // Run selected / Run all statements (SQL-04): the statement ran from a saved query; Source names and opens that query, as in the reference product.
  if (queryId.startsWith(EDITOR_PREFIX)) {
    const origin = item.originQuery?.id;
    return origin ? {kind: 'query', label: item.queryName || origin, href: '#/editor?id=' + encodeURIComponent(origin), queryId: origin, queryVersion: item.originQuery.version} : {kind: 'query', label: t('queryHistory.sourceEditor'), href: null, queryId: null, queryVersion: null};
  }
  return {kind: 'query', label: item.queryName || queryId, href: '#/editor?id=' + encodeURIComponent(queryId)};
}
// The pool that ran it: a link to the SQL warehouse when it is one the person sees in Compute, otherwise its id as text.
function computeOf(id) {
  if (!id) return {id: null, name: null, href: null};
  const pool = computePools.cached(id);
  return pool ? {id, name: pool.name || id, href: '#/compute?warehouse=' + encodeURIComponent(id)} : {id, name: id, href: null};
}
export const historyRow = item => {
  if (!item?.run?.id || !item.query?.id) throw new Error(phrase('The server returned an incompatible history item.'));
  const group = GROUP[item.status] || 'Failed', source = sourceOf(item), compute = computeOf(item.computePoolId);
  return {
    id: item.run.id, runId: item.run.id, queryId: 'queryId' in source ? source.queryId : item.query.id, queryVersion: 'queryVersion' in source ? source.queryVersion : item.query.version, name: oneLine(item.sql), statementText: item.sql,
    status: group, statusLabel: HISTORY_STATUS.find(([value]) => value === group)?.[1] || group, rawStatus: item.status,
    startedAt: item.startedAt || item.createdAt, endedAt: item.finishedAt, duration: item.durationMs, executionTime: item.executionDurationMs ?? null,
    queueDuration: item.queueDurationMs ?? null, compileDuration: item.compileDurationMs ?? null, executionDuration: item.executionDurationMs ?? null, resultReadDuration: item.resultReadDurationMs ?? null, rowsRead: item.rowsRead ?? null, bytesRead: item.bytesRead ?? null,
    source: source.label, sourceKind: source.kind, sourceHref: source.href, statementType: item.statementType ?? null,
    computeId: compute.id, computeName: compute.name, computeHref: compute.href, user: personLabel(item.subjectId), rowCount: item.rowCount ?? null, error: problem(item.error),
    resourceId: null,
    // DAT-92: cache hit turns a new run pointing to the statusment of origin.
    fromResultCache: item.from_result_cache === true, cacheOriginStatementId: item.from_result_cache === true ? item.cache_origin_statement_id || null : null,
    // DAT-275 (SQL-24): The server saved the Query profile that the engine measured (only in the person's own runs).
    hasProfile: item.hasProfile === true,
  };
};
const ascending = direction => direction === 'ascending' || direction === 'asc';
// o: {user: 'me'|'', from, to, statuses: [groups], computeIds, durationMin (ms, "greater than"), statementTypes, sources, query (Statement ID), sort, direction, cursor, limit}.
export function historyPath(o = {}) {
  const p = new URLSearchParams(), list = value => Array.isArray(value) ? value.filter(Boolean) : [];
  p.set('limit', String(o.limit || PAGE_SIZE));
  if (o.cursor) p.set('cursor', o.cursor);
  p.set('user', o.user === 'me' ? 'me' : 'all');
  if (o.from) p.set('from', o.from);
  if (o.to) p.set('to', o.to);
  const statuses = statusesOf(list(o.statuses));
  if (statuses.length) p.set('statuses', statuses.join(','));
  if (list(o.computeIds).length) p.set('compute', list(o.computeIds).join(','));
  // "Greater than" in whole milliseconds: the server keeps durations at or above durationMin.
  if (o.durationMin !== null && o.durationMin !== undefined && Number.isFinite(Number(o.durationMin))) p.set('durationMin', String(Math.floor(Math.max(0, Number(o.durationMin))) + 1));
  if (list(o.statementTypes).length) p.set('statementTypes', list(o.statementTypes).join(','));
  if (list(o.sources).length) p.set('sources', list(o.sources).join(','));
  if (o.query) p.set('statementId', String(o.query).trim());
  if (o.sort === 'duration') { p.set('sort', 'duration'); p.set('direction', ascending(o.direction) ? 'asc' : 'desc'); }
  return '/v1/query-history?' + p;
}
const known = new Map();
async function page(path, signal) {
  const body = (await request(path, {signal})).body;
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible history page.'));
  return {items: body.items, nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
}
// Download profile (DAT-275, SQL-24): the JSON carries what the server measured for the run (phases, read volume, rows, status and statement).
// View Query Profile reads the per-operator profile the engine measured (GET /v1/query-history/{id}/profile) when the run has one.
const PROFILE_FORMAT = 'datacube.query-profile', FINISHED = ['succeeded', 'failed', 'canceled', 'expired'];
const PROFILE_KEYS = [['durationMs', 'duration'], ['queueMs', 'queueDuration'], ['compileMs', 'compileDuration'], ['executionMs', 'executionDuration'], ['resultReadMs', 'resultReadDuration'], ['rowsRead', 'rowsRead'], ['bytesRead', 'bytesRead'], ['rowCount', 'rowCount']];
const profiles = new Map();
const exportable = row => ({...row, profileAvailable: row.hasProfile === true, profile: profiles.get(row.id) ?? null, metricsExportable: FINISHED.includes(row.rawStatus)});
const count = value => Number.isSafeInteger(value) && value >= 0;
// The operators as the screen shows them: plan order (pre-order), each with its depth in the tree and its share of the engine time.
export function profileView(body) {
  if (!body || typeof body.runId !== 'string' || !Array.isArray(body.operators) || !body.operators.length || !['totalTimeUs', 'cpuTimeUs', 'rowsReturned', 'rowsScanned', 'peakMemoryBytes'].every(key => count(body[key]))) throw new Error(phrase('The server returned an incompatible query profile.'));
  const depth = [], total = Math.max(1, body.operators.reduce((sum, operator) => sum + (count(operator.timeUs) ? operator.timeUs : 0), 0));
  const operators = body.operators.map((operator, index) => {
    if (!operator || operator.id !== index || !(operator.parent === null || (Number.isInteger(operator.parent) && operator.parent < index)) || typeof operator.name !== 'string' || !['timeUs', 'rows', 'rowsScanned'].every(key => count(operator[key])) || !Array.isArray(operator.details)) throw new Error(phrase('The server returned an incompatible query profile.'));
    depth[index] = operator.parent === null ? 0 : depth[operator.parent] + 1;
    return {id: index, depth: depth[index], name: operator.name, timeUs: operator.timeUs, share: operator.timeUs / total, rows: operator.rows, rowsScanned: operator.rowsScanned,
      details: operator.details.filter(item => typeof item?.key === 'string' && typeof item?.value === 'string').map(item => ({key: item.key, value: item.value}))};
  });
  return {runId: body.runId, totalTimeUs: body.totalTimeUs, cpuTimeUs: body.cpuTimeUs, rowsReturned: body.rowsReturned, rowsScanned: body.rowsScanned, peakMemoryBytes: body.peakMemoryBytes, truncated: body.truncated === true, operators};
}
export function profileDocument(row) {
  return {format: PROFILE_FORMAT, version: 1, statementId: row.id, statement: row.statementText, statementType: row.statementType, status: row.rawStatus,
    startedAt: row.startedAt || null, endedAt: row.endedAt || null, compute: row.computeName || null, fromResultCache: row.fromResultCache === true,
    cacheOriginStatementId: row.cacheOriginStatementId || null, error: row.error || null, metrics: Object.fromEntries(PROFILE_KEYS.map(([key, field]) => [key, Number.isFinite(row[field]) ? row[field] : null]))};
}
const text = (value, max) => value === null || value === undefined ? null : typeof value === 'string' && value.length <= max ? value : bad();
const bad = () => { throw new Error(phrase('Choose a query profile JSON exported from Query History.')); };
export function readProfile(source) {
  let doc; try { doc = JSON.parse(source); } catch { bad(); }
  if (!doc || doc.format !== PROFILE_FORMAT || doc.version !== 1 || typeof doc.statementId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(doc.statementId) || !GROUP[doc.status] || !doc.metrics || typeof doc.metrics !== 'object') bad();
  const metrics = Object.fromEntries(PROFILE_KEYS.map(([key, field]) => { const n = doc.metrics[key]; if (n !== null && n !== undefined && !(Number.isFinite(n) && n >= 0)) bad(); return [field, Number.isFinite(n) ? n : null]; }));
  const statement = text(doc.statement, 1000000) ?? '', group = GROUP[doc.status];
  for (const key of ['startedAt', 'endedAt']) if (doc[key] !== null && doc[key] !== undefined && !Number.isFinite(Date.parse(doc[key]))) bad();
  return {id: doc.statementId, runId: doc.statementId, queryId: null, name: oneLine(statement) || doc.statementId, statementText: statement, statementType: text(doc.statementType, 32),
    status: group, statusLabel: HISTORY_STATUS.find(([value]) => value === group)?.[1] || group, rawStatus: doc.status, startedAt: doc.startedAt || null, endedAt: doc.endedAt || null,
    computeName: text(doc.compute, 256), user: null, error: text(doc.error, 2000), fromResultCache: doc.fromResultCache === true, cacheOriginStatementId: text(doc.cacheOriginStatementId, 128),
    ...metrics, executionTime: metrics.executionDuration, profileAvailable: false, profile: null, metricsExportable: false};
}
export const queryHistory = {
  // One page of rows for the filters in o (see historyPath); pass the previous nextCursor to continue.
  async list(o = {}) {
    await loadPeople(o.signal);
    let cursor = o.cursor || null;
    for (let n = 0; n < EMPTY_PAGES; n++) {
      const next = await page(historyPath({...o, cursor}), o.signal), rows = next.items.map(historyRow);
      for (const row of rows) known.set(row.id, row);
      cursor = next.nextCursor;
      if (rows.length || !cursor) return {rows, nextCursor: cursor};
    }
    return {rows: [], nextCursor: cursor};
  },
  async get(id, {signal} = {}) {
    let row = known.get(id);
    if (!row) {
      await loadPeople(signal);
      let cursor = null;
      for (let n = 0; n < 10 && !row; n++) {
        const next = await page(historyPath({user: 'all', query: id, cursor, limit: 1}), signal);
        row = next.items.map(historyRow).find(item => item.id === id);
        cursor = next.nextCursor;
        if (!cursor) break;
      }
      if (row) known.set(id, row);
    }
    if (!row) throw new Error(phrase('This run is not in your query history.'));
    return exportable(row);
  },
  getCurrent(id) { const row = known.get(id); if (!row) throw new Error(phrase('This run is not in your query history.')); return exportable(row); },
  forget() { known.clear(); profiles.clear(); },
  // View Query Profile: the per-operator profile of a run, read once and kept with the row.
  async loadProfile(id, {signal} = {}) {
    if (profiles.has(id)) return profiles.get(id);
    const view = profileView((await request('/v1/query-history/' + segment(id) + '/profile', {signal})).body);
    if (view.runId !== id) throw new Error(phrase('The server returned an incompatible query profile.'));
    profiles.set(id, view);
    return view;
  },
  async exportProfile(id) { const row = this.getCurrent(id); if (!row.metricsExportable) throw new Error(phrase('The profile is ready when the run finishes.')); return profileDocument(row); },
  importProfile(source) { return readProfile(String(source)); },
};
