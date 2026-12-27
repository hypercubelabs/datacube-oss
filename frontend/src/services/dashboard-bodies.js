// Request bodies of the dashboards API, kept pure so a test can validate them against the v1 schemas.
export const WIDGET_BUDGET = Object.freeze({cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0});
// AppWidgetRunRequest: every field is required. `inputs` is empty because the server reads the snapshots of the saved query itself.
// `filterValues` carries the global filters the viewer changed ({column: TypedValue}); it is left out when nothing changed.
export const widgetRunBody = (mode, filterValues = {}) => ({version: mode, parameters: {}, ...(Object.keys(filterValues).length ? {filterValues} : {}), inputs: [], budget: WIDGET_BUDGET});
// AppWidgetReadRequest: every field is required (cursor and resultId may be null).
export const widgetReadBody = (mode, resultId, {cursor = null, limit = 100} = {}) => ({version: mode, cursor, limit, resultId});
// DashboardDraftRequest: {title, pages}; extra fields are refused.
// A widget text has no query or mapping (DashboardWidget kind text); `layout` ({x,y,w,h} integers) is optional on every widget and is kept when present.
export const widgetBody = widget => {
  const body = widget.kind === 'text' ? {id: widget.id, title: widget.title, kind: 'text', markdown: widget.markdown ?? ''} : {id: widget.id, title: widget.title, kind: widget.kind, query: widget.query, mapping: widget.mapping};
  if(widget.crossFilter)body.crossFilter={column:widget.crossFilter.column,filter:widget.crossFilter.filter};
  if (widget.layout) body.layout = {x: widget.layout.x, y: widget.layout.y, w: widget.layout.w, h: widget.layout.h};
  return body;
};
// DashboardFilter: {column, type, default}; up to 20, one per column, the default has the type of the filter.
export const filterBody = filter => ({column: filter.column, type: filter.type, default: filter.default});
// datasets (aba Data): saved queries of the dashboard at a fixed version, besides the ones its widgets use; left out when empty.
const datasetRef = ref => ({tenantId: ref.tenantId, workspaceId: ref.workspaceId, kind: 'query', id: ref.id, version: String(ref.version)});
export const draftBody = (doc, parentId) => ({title: doc.title, pages: doc.pages.map(page => ({id: page.id, title: page.title, widgets: page.widgets.map(widgetBody)})), filters: (doc.filters ?? []).map(filterBody), ...(doc.datasets?.length ? {datasets: doc.datasets.map(datasetRef)} : {}), ...(parentId ? {parentId} : {})});
// DashboardScheduleRequest: a five-field cron (the same the jobs trigger builds) read in the chosen IANA time zone (UTC by
// default), and its subscribers (R3B): people ({kind: 'user', id}) and notification destinations ({kind: 'destination', id}), up to 100,
// left out when there are none. subject (R4A): the Custom email subject, one line up to 200 characters, left out when empty.
import {phrase} from '../core/i18n.js';
import {scheduleBody} from './job-bodies.js';
export const scheduleRequest = draft => {
  const cron = draft && draft.cron && !draft.scheduleType ? draft.cron : scheduleBody(draft).cron;
  const timezone = String(draft?.timezone || 'UTC'), seen = new Set(), subscribers = [];
  for (const item of draft?.subscribers ?? []) {
    const kind = item?.kind === 'user' ? 'user' : 'destination', id = String(item?.id ?? '');
    if (!id || seen.has(kind + ':' + id)) continue;
    seen.add(kind + ':' + id); subscribers.push({kind, id});
  }
  if (subscribers.length > 100) throw new Error(phrase('A schedule can have up to 100 subscribers.'));
  const subject = String(draft?.subject ?? '').trim();
  if (subject.length > 200) throw new Error(phrase('The email subject can have up to 200 characters.'));
  if (/[\u0000-\u001f\u007f]/.test(subject)) throw new Error(phrase('The email subject has to fit on one line.'));
  return {cron, timezone, ...(subscribers.length ? {subscribers} : {}), ...(subject ? {subject} : {})};
};
// Form of the Edit of an existing schedule: the simple intervals the dialog builds (every N minutes, hours or days) go back to
// Simple; any other cron stays as typed, in Advanced.
export const scheduleDraft = schedule => {
  const cron = String(schedule?.cron ?? ''), every = part => part === '*' ? '1' : /^\*\/([1-9][0-9]?)$/.exec(part)?.[1];
  const [m, h, d, mo, wd] = cron.split(' '), rest = (...xs) => xs.every(x => x === '*');
  const simple = cron.split(' ').length !== 5 ? null
    : every(m) && rest(h, d, mo, wd) ? ['minutes', every(m)]
    : m === '0' && every(h) && rest(d, mo, wd) ? ['hours', every(h)]
    : m === '0' && h === '0' && every(d) && rest(mo, wd) ? ['days', every(d)] : null;
  const base = {timezone: String(schedule?.timezone || 'UTC'), subscribers: (schedule?.subscribers ?? []).map(x => ({kind: x.kind, id: x.id})), subject: String(schedule?.subject ?? '')};
  const form = simple && {...base, scheduleType: 'Simple', unit: simple[0], interval: simple[1], cron: ''};
  let same = false; try { same = !!form && scheduleBody(form).cron === cron; } catch { /* out of the Simple range: Advanced */ }
  return same ? form : {...base, scheduleType: 'Advanced', unit: 'days', interval: '1', cron};
};
