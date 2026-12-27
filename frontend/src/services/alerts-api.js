import {personLabel,loadPeople} from './people.js';
// SQL alerts through the real API: list (with the filters of the screen), detail, evaluation history, create, edit (PATCH),
// versions and restore, Run all, Test condition, Run now, pause and resume. Nothing is simulated here.
import {request, mutate, change, pagePath, segment} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';
import {alertRequest, commandBody, previewRequest, testRequest} from './alert-bodies.js';
import {runsApi} from './runs-api.js';
import {runFailureText} from '../real/run-errors.js';
import {phrase, t} from '../core/i18n.js';

const quoted = revision => `"${revision}"`;
const owner = id => personLabel(id);
export const alertRow = (alert, etag = null) => {
  if (!alert?.ref?.id || !alert.condition || !alert.schedule) throw new Error(phrase('The server returned an incompatible alert.'));
  return {
    id: alert.ref.id, ref: alert.ref, etag: etag || quoted(alert.revision), name: alert.name, query: alert.query, sql: typeof alert.sql === 'string' ? alert.sql : '', condition: alert.condition, schedule: alert.schedule,
    ownerId: alert.ownerSubjectId, owner: owner(alert.ownerSubjectId), state: alert.state, status: alert.status ?? null, revision: alert.revision,
    nextEvaluationAt: alert.nextEvaluationAt ?? null, createdAt: alert.createdAt ?? null, updatedAt: alert.updatedAt ?? alert.createdAt ?? null, budget: alert.budget,
    legacy: alert.legacy === true, parameters: alert.parameters ?? {}, parameterSchema: alert.parameterSchema ?? null, emptyResultState: alert.emptyResultState ?? 'error',
    notification: alert.notification ?? null, warehouseId: alert.warehouseId ?? null, runAs: alert.runAs ?? alert.ownerSubjectId, runAsLabel: owner(alert.runAs ?? alert.ownerSubjectId),
    runAsKind: alert.runAsKind ?? 'human', evaluated: alert.evaluated ?? null, resultTabs: Array.isArray(alert.resultTabs) ? alert.resultTabs : [],
  };
};
export const historyRow = item => ({
  id: item.id, scheduledAt: item.scheduledAt, finishedAt: item.finishedAt, runId: item.run?.id ?? null, status: item.status, errorCode: item.errorCode,
  notified: !!item.notification, notifiedAt: item.notification?.recordedAt ?? null, event: item.notification?.event ?? null,
  destinations: item.notification?.destinations ?? [], users: item.notification?.users ?? [],
});
export const versionRow = item => ({version: item.version, name: item.name, sql: item.sql, condition: item.condition, schedule: item.schedule, savedBy: item.savedBy, savedByLabel: owner(item.savedBy), savedAt: item.savedAt});
const page = (body, map) => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items.map(map), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
};
// Query string of the list filters (tab, Owned by me, Modified since, Status, Location) and of the history filters (Status, Start, End).
export const listQuery = ({type, owner: who, modifiedSince, status, parentId} = {}) => [type ? 'type=' + type : '', who ? 'owner=' + who : '', modifiedSince ? 'modifiedSince=' + encodeURIComponent(modifiedSince) : '', status?.length ? 'status=' + status.join(',') : '', parentId ? 'parentId=' + encodeURIComponent(parentId) : ''].filter(Boolean).join('&');
export const historyQuery = ({status, from, to} = {}) => [status ? 'status=' + status : '', from ? 'from=' + encodeURIComponent(from) : '', to ? 'to=' + encodeURIComponent(to) : ''].filter(Boolean).join('&');
const withQuery = (path, query) => query ? path + '&' + query : path;
const FINAL = ['succeeded', 'failed', 'canceled', 'expired'];
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); }, {once: true});
});
const cell = value => value && typeof value === 'object' && 'type' in value ? (value.type === 'null' ? null : value.value) : value;
// Waits for the run of Run all, then reads its result pages: up to 1000 rows with LIMIT 1000 (Run query menu), more for a download.
async function finished(created, signal) {
  let run = created;
  const started = Date.now();
  while (!FINAL.includes(run.state)) { if (Date.now() - started > 120000) throw new Error(t('alerts.stillRunning')); await wait(1000, signal); run = (await runsApi.get(run.ref.id, signal)).run; }
  if (run.state !== 'succeeded') throw new Error(runFailureText(run));
  return run;
}
export async function resultRows(runId, maxRows, signal) {
  const rows = [];
  let columns = null, cursor;
  for (let n = 0; n < 200; n++) {
    const page = await runsApi.result(runId, cursor, signal);
    columns ??= page.schema.columns.map(column => ({name: column.name, type: column.type}));
    for (const row of page.rows) { if (rows.length >= maxRows) break; rows.push(row.map(cell)); }
    cursor = page.page?.nextCursor ?? null;
    if (!cursor || rows.length >= maxRows) break;
  }
  return {columns: columns ?? [], rows, truncated: !!cursor};
}

export const alertsApi = {
  async list({signal, filters} = {}) {
    const items = [], query = listQuery(filters);
    let cursor;
    for (let n = 0; n < 5; n++) { const next = page((await request(withQuery(pagePath('/v1/alerts', cursor, 100), query), {signal})).body, row => alertRow(row)); items.push(...next.items); cursor = next.nextCursor; if (!cursor) break; }
    return items;
  },
  async get(id, signal) { const found = await request(`/v1/alerts/${segment(id)}`, {signal}); return alertRow(found.body, found.etag); },
  async history(id, {cursor, signal, filters} = {}) { return page((await request(withQuery(pagePath(`/v1/alerts/${segment(id)}/history`, cursor, 50), historyQuery(filters)), {signal})).body, historyRow); },
  async create(form) { const result = await mutate('/v1/alerts', alertRequest(form)); return alertRow(result.body, result.etag); },
  // Edit (autosave of the editor and of the schedule, notification and run as): If-Match with the revision read.
  async update(alert, body) { const result = await change(`/v1/alerts/${segment(alert.id)}`, {method: 'PATCH', body, etag: alert.etag || quoted(alert.revision)}); return alertRow(result.body, result.etag); },
  async versions(id, {cursor, signal} = {}) { return page((await request(pagePath(`/v1/alerts/${segment(id)}/versions`, cursor, 50), {signal})).body, versionRow); },
  async restore(alert, version) { const result = await mutate(`/v1/alerts/${segment(alert.id)}/versions/${segment(String(version))}/restore`, commandBody(), {etag: alert.etag || quoted(alert.revision)}); return alertRow(result.body, result.etag); },
  // Run all of the editor: the server runs the SQL as written (202 with the run) on the compute chosen in Connect; the rows come
  // from the run's result (options.rows: 1000 with LIMIT 1000, otherwise up to 10000 on the screen).
  async preview(sql, options = {}, signal) {
    let created;
    try { created = (await mutate('/v1/alerts:preview', previewRequest(sql, options))).body; }
    catch (error) {
      // 409 invalid_transition: the compute pool was stopped by hand. Same sentence as the SQL Editor.
      if (error?.status === 409 && error.code === 'invalid_transition') throw new Error(t('alerts.warehouseStopped'));
      throw error;
    }
    const run = await finished(created, signal);
    return {...await resultRows(run.ref.id, options.rows ?? 1000, signal), runId: run.ref.id};
  },
  // SQL of a saved query: Create alert of the SQL Editor starts from it; an old legacy alert the installer could not convert runs that version.
  async querySql(id, signal) { const body = (await request(`/v1/queries/${segment(id)}`, {signal})).body; return {sql: body.sql ?? '', version: body.ref?.version ?? null, parameters: body.parameterDefaults ?? {}}; },
  // Test condition: the server applies the condition to the result of that run (read only).
  async test(runId, condition, emptyResultState) { return (await request('/v1/alerts:test', {method: 'POST', body: testRequest(runId, condition, emptyResultState)})).body; },
  // Run now: one evaluation right away, recorded in the history like the scheduled ones (If-Match revision).
  async runNow(alert) {
    const result = await mutate(`/v1/alerts/${segment(alert.id)}/evaluations`, commandBody(), {etag: alert.etag || quoted(alert.revision)});
    return historyRow(result.body);
  },
  // If-Match "revision" and Idempotency-Key; 409 revision_conflict means someone else changed the alert.
  async setState(alert, action) {
    const result = await mutate(`/v1/alerts/${segment(alert.id)}/${action}`, commandBody(), {etag: alert.etag || quoted(alert.revision)});
    return alertRow(result.body, result.etag);
  },
};
