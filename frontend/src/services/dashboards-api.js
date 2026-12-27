// SQL dashboards through the real API (/v1/dashboards). A dashboard is an Application of kind dashboard with a draft and
// published versions; its widgets point at saved queries (fixed version), never at SQL. Nothing is simulated here.
import {phrase} from '../core/i18n.js';
import {request, mutate, pagePath, segment} from '../real/api.js';
import {runsApi} from './runs-api.js';
import {runFailureText} from '../real/run-errors.js';
import {filterParams, metaOf} from './list-meta.js';
import {WIDGET_BUDGET,widgetRunBody,widgetReadBody,draftBody,scheduleRequest} from './dashboard-bodies.js';

const budget = WIDGET_BUDGET;
export const WIDGET_KINDS = Object.freeze(['table', 'bar', 'line', 'counter','area','pie','scatter','histogram']);
// The text widget is saved with the draft but never run or read: the server answers 400 to :run and :read on it.
export const TEXT_KIND = 'text';
const FINAL = ['succeeded', 'failed', 'canceled', 'expired'];
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const done = () => { clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', done); resolve(); }, ms);
  signal?.addEventListener('abort', done, {once: true});
});
const etagOf = (result, body) => result.etag || (body?.application?.revision ? `"${body.application.revision}"` : null);
const version = body => {
  if (!body?.application?.ref?.id || !Array.isArray(body.pages)) throw new Error(phrase('The server returned an incompatible dashboard.'));
  return body;
};
export const row = app => ({id: app.ref.id, ref: app.ref, name: app.title, state: app.state, revision: app.revision, ...metaOf(app), modifiedAt: app.updatedAt ?? app.createdAt ?? null, certification: app.certification ?? null, published: !!app.release});
export const scheduleRow = (body, etag) => {
  if (!body?.cron || !body.state) throw new Error(phrase('The server returned an incompatible schedule.'));
  return {cron: body.cron, timezone: body.timezone, state: body.state, publishedVersion: body.publishedVersion, revision: body.revision, nextRunAt: body.nextRunAt ?? null, createdAt: body.createdAt ?? null, subscribers: Array.isArray(body.subscribers) ? body.subscribers : [], subject: typeof body.subject === 'string' ? body.subject : '', etag: etag || `"${body.revision}"`};
};
const cell = value => value && typeof value === 'object' && 'type' in value ? (value.type === 'null' ? null : value.value) : value;
// Waits for an accepted run and reads its first page (up to 50 rows). A failed run says why, with the engine's own words.
export async function previewOf(created, signal) {
  let run = created;
  const started = Date.now();
  while (!FINAL.includes(run.state)) { if (Date.now() - started > 120000) throw new Error(phrase('The query is still running. Try again shortly.')); await wait(1000, signal); run = (await runsApi.get(run.ref.id, signal)).run; }
  if (run.state !== 'succeeded') throw new Error(runFailureText(run));
  const page = await runsApi.result(run.ref.id);
  return {runId: run.ref.id, columns: page.schema.columns.map(column => ({name: column.name, type: column.type})), rows: page.rows.slice(0, 50).map(row => row.map(cell))};
}

const widgetPage=(page,receipt)=>{
 const common={runId:receipt.runId,readVersion:receipt.readVersion,expiresAt:page.expiresAt,policyVersion:page.policyVersion,nextCursor:page.nextCursor};
 if(page.kind==='counter')return {...common,kind:'counter',value:cell(page.value),columns:[],types:[],rows:[],typedRows:[]};
 const columns=page.columns.map(c=>c.name);return {...common,kind:page.kind,columns,types:page.columns.map(c=>c.type),typedRows:structuredClone(page.items),rows:page.items.map(item=>Object.fromEntries(columns.map((name,i)=>[name,cell(item[i])])))};
};
export const dashboardsApi = {
  async refreshWidgetData(id,widgetId,data,signal){const page=(await request(`/v1/dashboards/${segment(id)}/widgets/${segment(widgetId)}:read`,{method:'POST',body:widgetReadBody(data.readVersion,data.runId),signal})).body;return widgetPage(page,data);},
  async list({cursor, limit = 100, signal, filters = {}} = {}) {
    const body = (await request(pagePath('/v1/dashboards', cursor, limit) + filterParams(filters), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible dashboard page.'));
    return {items: body.items.map(row), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
  },
  // mode: 'draft' | 'published' | 'vN'
  async open(id, mode, signal) {
    const path = mode === 'draft' ? `/v1/dashboards/${segment(id)}/draft` : mode === 'published' ? `/v1/dashboards/${segment(id)}` : `/v1/dashboards/${segment(id)}/versions/${segment(mode)}`;
    const result = await request(path, {signal});
    return {value: version(result.body), etag: etagOf(result, result.body)};
  },
  // parentId: the folder where the dashboard is born; without it the server puts it in the owner's Home.
  // rest: filters (and datasets) of an imported or sample document.
  async create(title, pages, parentId, rest = {}) { const result = await mutate('/v1/dashboards', draftBody({title, pages, ...rest}, parentId)); return {value: version(result.body), etag: etagOf(result, result.body)}; },
  async saveDraft(id, etag, doc) {
    if (!etag) throw new Error(phrase('Reopen the dashboard to obtain its revision.'));
    const result = await mutate(`/v1/dashboards/${segment(id)}/draft`, draftBody(doc), {etag});
    return {value: version(result.body), etag: etagOf(result, result.body)};
  },
  async rename(id, etag, title) { const result = await request(`/v1/dashboards/${segment(id)}`, {method: 'PATCH', body: {title}, etag, key: crypto.randomUUID()}); return {value: version(result.body), etag: etagOf(result, result.body)}; },
  async publish(id, etag) { const result = await mutate(`/v1/dashboards/${segment(id)}/publish`, undefined, {etag}); return {value: version(result.body), etag: etagOf(result, result.body)}; },
  // Discard changes: the draft goes back to the published version (title, pages, filters and datasets). Unpublish: the
  // published versions stop being served and the draft stays. Both take the revision of the draft (If-Match).
  async discard(id, etag) { const result = await mutate(`/v1/dashboards/${segment(id)}/discard`, undefined, {etag}); return {value: version(result.body), etag: etagOf(result, result.body)}; },
  async unpublish(id, etag) { const result = await mutate(`/v1/dashboards/${segment(id)}/unpublish`, undefined, {etag}); return {value: version(result.body), etag: etagOf(result, result.body)}; },
  async remove(id, etag) { await request(`/v1/dashboards/${segment(id)}`, {method: 'DELETE', etag, key: crypto.randomUUID()}); },
  // Schedule of the published version (contract DashboardSchedulePage). Create takes the revision of the dashboard; delete, pause and resume take the revision of the schedule.
  async schedule(id, signal) { return (await this.schedules(id, signal)).schedule; },
  // The list of schedules of the published version (0 or 1, like ListSchedules in the reference product); an empty list means none.
  // canManage (R4A): the person can create, edit, pause and delete it (Schedule); otherwise they can only subscribe (Subscribe).
  async schedules(id, signal) {
    const found = await request(`/v1/dashboards/${segment(id)}/schedules`, {signal});
    if (!Array.isArray(found.body?.items)) throw new Error(phrase('The server returned an incompatible schedule.'));
    return {schedule: found.body.items[0] ? scheduleRow(found.body.items[0]) : null, canManage: found.body.canManage !== false};
  },
  async createSchedule(id, cron, dashboardEtag) { const done = await request(`/v1/dashboards/${segment(id)}/schedules`, {method: 'POST', body: scheduleRequest(cron), etag: dashboardEtag, key: crypto.randomUUID()}); return scheduleRow(done.body, done.etag); },
  async removeSchedule(id, schedule) { await request(`/v1/dashboards/${segment(id)}/schedules`, {method: 'DELETE', etag: schedule.etag, key: crypto.randomUUID()}); },
  // Edit (R4A): cron, time zone, subscribers and Custom email subject of the existing schedule, with the revision of the schedule.
  async updateSchedule(id, form, schedule) { const done = await request(`/v1/dashboards/${segment(id)}/schedules`, {method: 'PUT', body: scheduleRequest(form), etag: schedule.etag, key: crypto.randomUUID()}); return scheduleRow(done.body, done.etag); },
  // Subscribe / Subscribed (R4A): the person joins or leaves the subscribers of the schedule by themselves.
  async setSubscription(id, schedule, subscribed) { const done = await request(`/v1/dashboards/${segment(id)}/schedules/${subscribed ? 'subscribe' : 'unsubscribe'}`, {method: 'POST', body: {}, etag: schedule.etag, key: crypto.randomUUID()}); return scheduleRow(done.body, done.etag); },
  async setScheduleState(id, schedule, action) { const done = await request(`/v1/dashboards/${segment(id)}/schedules/${action}`, {method: 'POST', body: {}, etag: schedule.etag, key: crypto.randomUUID()}); return scheduleRow(done.body, done.etag); },
  // Names of the parameters a saved query declares (the columns a global filter can bind to).
  async queryParameters(id, signal) { const body = (await request(`/v1/queries/${segment(id)}`, {signal})).body; return (body.parameters?.schema?.columns ?? []).filter(c => c.name !== 'sem_parametros').map(c => ({name: c.name, type: c.type})); },
  // Saved queries a widget can use (real list), each with the name of its Workspace file.
  async queries(signal) {
    const items = [];
    let cursor;
    for (let n = 0; n < 5; n++) {
      const body = (await request(pagePath('/v1/queries', cursor, 100), {signal})).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible query page.'));
      items.push(...body.items.map(item => ({id: item.ref.id, name: item.name || item.ref.id, ref: item.ref})));
      cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null;
      if (!cursor) break;
    }
    return items;
  },
  // Output columns of a saved query: run it and read the schema of the first result page.
  async queryColumns(ref, signal) { return (await dashboardsApi.queryPreview(ref, signal)).columns; },
  async querySql(id, signal) { return (await request(`/v1/queries/${segment(id)}`, {signal})).body.sql ?? ''; },
  async queryPreview(ref, signal) { return previewOf((await mutate('/v1/queries', {query: ref, parameters: {}, budget})).body, signal); },
  // Data of one widget: run it for the chosen version, wait, then read the page the run produced.
  async widgetData(id, widgetId, mode, etag, signal, filterValues = {}) {
    const created = (await mutate(`/v1/dashboards/${segment(id)}/widgets/${segment(widgetId)}/runs`, widgetRunBody(mode, filterValues), {etag})).body;
    let run = created.run;
    const started = Date.now();
    while (!FINAL.includes(run.state)) { if (Date.now() - started > 120000) throw new Error(phrase('The widget is still loading. Try again shortly.')); await wait(1000, signal); run = (await runsApi.get(run.ref.id, signal)).run; }
    if (run.state !== 'succeeded') throw new Error(runFailureText(run, 'widget query'));
    const page = (await request(`/v1/dashboards/${segment(id)}/widgets/${segment(widgetId)}:read`, {method: 'POST', body: widgetReadBody(created.application.version, run.ref.id), signal})).body;
    return widgetPage(page,{runId:run.ref.id,readVersion:created.application.version});
  },
};
