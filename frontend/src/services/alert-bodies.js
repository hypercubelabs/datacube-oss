// Request bodies of the SQL alerts API, kept pure so a test can validate them against the v1 schemas.
import {phrase} from '../core/i18n.js';
export const ALERT_BUDGET = Object.freeze({cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0});
// The operator list of the reference alert editor, all evaluated by the server (DAT-277, ALR-07).
export const OPERATORS = Object.freeze([['<', '<', true], ['>', '>', true], ['=', '=', true], ['!=', '≠', true], ['>=', '≥', true], ['<=', '≤', true], ['is_null', 'is NULL', true], ['is_not_null', 'is not NULL', true], ['changed', phrase('Value changed'), true]]);
// Operators without a value to compare with.
export const NO_VALUE = Object.freeze(['is_null', 'is_not_null', 'changed']);
export const operatorLabel = operator => (OPERATORS.find(([value]) => value === operator) || [operator, operator])[1];
// "Trigger alert when ..." aggregations of the editor: the server aggregates the column over the rows before comparing (ALR-08).
export const AGGREGATIONS = Object.freeze([['first', phrase('First row'), true], ['sum', phrase('Sum'), true], ['count', phrase('Count'), true], ['count_distinct', phrase('Count distinct'), true], ['avg', phrase('Average'), true], ['median', phrase('Median'), true], ['min', phrase('Min'), true], ['max', phrase('Max'), true], ['stddev', phrase('Standard deviation'), true]]);
export const aggregationLabel = key => (AGGREGATIONS.find(([value]) => value === key) || ['first', phrase('First row')])[1];
// The threshold takes the type of the chosen column so the server compares like with like.
export const thresholdValue = (columnType, text) => {
  const value = String(text).trim();
  if (columnType === 'integer') return {type: 'integer', value};
  if (columnType === 'decimal') return {type: 'decimal', value};
  if (columnType === 'double') return {type: 'double', value};
  if (columnType === 'boolean') return {type: 'boolean', value: value === 'true'};
  return {type: 'string', value: String(text)};
};
// Condition of the form: column and aggregation, operator, and the static value or the threshold column with its aggregation.
// Count and Count distinct give an integer whatever the column, so the static value is an integer then.
export const conditionOf = ({column, columnType, operator, threshold, aggregation = 'first', thresholdMode = 'value', thresholdColumn = ''}) => {
  const counted = aggregation === 'count' || aggregation === 'count_distinct';
  const base = {column, operator, ...(aggregation && aggregation !== 'first' ? {aggregation} : {})};
  if (NO_VALUE.includes(operator)) return {...base, value: null};
  if (thresholdMode && thresholdMode !== 'value') return {...base, value: null, threshold: {column: thresholdColumn, aggregation: thresholdMode}};
  return {...base, value: thresholdValue(counted ? 'integer' : columnType, threshold)};
};
// Notification frequency (Once, Always, At most every N unit), destinations, "When status returns to ok" and the template.
export const RETRIGGER_UNITS = Object.freeze([['minute', 'minutes', 60], ['hour', 'hours', 3600], ['day', 'days', 86400]]);
// People of Notify (users) are workspace members the server emails at the address of their account (R2A, ALR-10).
export const notificationOf = ({frequency = 'once', retriggerEvery = 1, retriggerUnit = 'hour', notifyOnOk = false, destinations = [], users = [], template = null} = {}) => {
  const out = {frequency, notifyOnOk: !!notifyOnOk, destinations: [...new Set(destinations)], ...(users.length ? {users: [...new Set(users)]} : {})};
  if (frequency === 'at_most') {
    const seconds = Number(retriggerEvery) * (RETRIGGER_UNITS.find(([unit]) => unit === retriggerUnit)?.[2] ?? 3600);
    if (!Number.isInteger(seconds) || seconds < 60 || seconds > 2592000) throw new Error(phrase('Enter how often to notify again: between one minute and 30 days.'));
    out.retriggerSeconds = seconds;
  }
  if (template) {
    if (!String(template.subject ?? '').trim() || !String(template.body ?? '').trim()) throw new Error(phrase('Enter the subject and the body of the notification template.'));
    out.template = {subject: String(template.subject), body: String(template.body)};
  }
  return out;
};
export const retriggerFields = seconds => {
  for (const [unit, , size] of [...RETRIGGER_UNITS].reverse()) if (seconds && seconds % size === 0) return {retriggerEvery: seconds / size, retriggerUnit: unit};
  return {retriggerEvery: 1, retriggerUnit: 'hour'};
};
// The template variables the server fills (Customize template), with the query result ones of the reference product: the evaluated value,
// the rows and the columns as JSON, and the first 100 rows as a table (an HTML table in email, text elsewhere) (R2A, ALR-14).
export const TEMPLATE_VARIABLES = Object.freeze(['ALERT_NAME', 'ALERT_STATUS', 'ALERT_URL', 'ALERT_CONDITION', 'ALERT_THRESHOLD', 'ALERT_COLUMN', 'QUERY_RESULT_VALUE', 'QUERY_RESULT_ROWS', 'QUERY_RESULT_COLS', 'QUERY_RESULT_TABLE']);
export const DEFAULT_TEMPLATE = Object.freeze({subject: 'Alert "{{ALERT_NAME}}" changed status to {{ALERT_STATUS}}', body: 'Alert "{{ALERT_NAME}}" changed status to {{ALERT_STATUS}}.\nCondition: {{ALERT_COLUMN}} {{ALERT_CONDITION}} {{ALERT_THRESHOLD}}\n{{ALERT_URL}}'});

// Optional fields of a new alert (AlertRequest).
// resultTabs are the result tabs added with "+" (Add result tab), saved with the alert (R2A, ALR-15).
const extras = ({parentId, emptyResultState, notification, warehouseId, runAs, resultTabs}) => ({
  ...(parentId && parentId !== 'Home' ? {parentId} : {}), ...(emptyResultState && emptyResultState !== 'error' ? {emptyResultState} : {}),
  ...(notification ? {notification} : {}), ...(warehouseId ? {warehouseId} : {}), ...(runAs ? {runAs} : {}), ...(resultTabs?.length ? {resultTabs} : {}),
});
// The SQL belongs to the alert, as in the reference product: it is sent as text and never becomes a query of the user.
export const alertRequest = form => ({
  name: form.name.trim(), sql: form.sql, ...extras(form),
  condition: conditionOf(form),
  schedule: form.schedule ?? {intervalSeconds: form.intervalSeconds, startAt: form.startAt},
  parameters: form.parameters ?? {}, ...(form.parameterSchema ? {parameterSchema: form.parameterSchema} : {}), budget: ALERT_BUDGET,
});
// The notification of an alert saved without one (Once, no destination, nothing on OK, default template).
export const DEFAULT_NOTIFICATION = Object.freeze({frequency: 'once', notifyOnOk: false, destinations: []});
// The editor form of an alert that exists: the same fields as the New Alert form, so one panel edits both.
export const formOf = alert => {
  const c = alert.condition ?? {}, n = alert.notification ?? {};
  return {
    alertId: alert.id, name: alert.name ?? '', sql: alert.sql ?? '', column: c.column ?? '', columnType: c.value?.type ?? 'string', operator: c.operator ?? '>',
    threshold: c.value == null || c.value.value === undefined ? '' : String(c.value.value), aggregation: c.aggregation ?? 'first',
    thresholdMode: c.threshold ? c.threshold.aggregation : 'value', thresholdColumn: c.threshold?.column ?? '',
    frequency: n.frequency ?? 'once', ...retriggerFields(n.retriggerSeconds), notifyOnOk: !!n.notifyOnOk, destinations: [...(n.destinations ?? [])], users: [...(n.users ?? [])],
    template: n.template ? {subject: n.template.subject, body: n.template.body} : null, emptyResultState: alert.emptyResultState ?? 'error',
    warehouseId: alert.warehouseId ?? null, runAs: alert.runAs ?? null, query: alert.query ?? null, legacy: !!alert.legacy, runSql: null, error: null,
  };
};
// What the panel of an existing alert says now, in the AlertUpdate shape (updateBody keeps only what changed).
export const nextOf = (form, columnType) => ({
  condition: conditionOf({...form, columnType: columnType || form.columnType}), notification: notificationOf(form), emptyResultState: form.emptyResultState ?? 'error',
  warehouseId: form.warehouseId ?? null,
});
// Edit of an alert (PATCH): only what changed. sql only for the alert's own SQL; warehouseId null goes back to the default compute.
export const updateBody = (alert, next) => {
  const out = {}, same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const plain = condition => condition && condition.aggregation === 'first' ? (({aggregation, ...rest}) => rest)(condition) : condition;
  alert = {...alert, condition: plain(alert.condition), notification: alert.notification ?? DEFAULT_NOTIFICATION};
  next = {...next, ...(next.condition ? {condition: plain(next.condition)} : {})};
  if (next.sql !== undefined && !alert.legacy && next.sql !== alert.sql) out.sql = next.sql;
  if (next.parameterSchema !== undefined && !alert.legacy && !same(next.parameterSchema, alert.parameterSchema)) out.parameterSchema = next.parameterSchema;
  for (const key of ['condition', 'schedule', 'parameters', 'notification']) if (next[key] !== undefined && !same(next[key], alert[key])) out[key] = next[key];
  if (next.emptyResultState !== undefined && next.emptyResultState !== (alert.emptyResultState ?? 'error')) out.emptyResultState = next.emptyResultState;
  if (next.warehouseId !== undefined && (next.warehouseId || null) !== (alert.warehouseId || null)) out.warehouseId = next.warehouseId || null;
  if (next.runAs !== undefined && next.runAs !== alert.runAs) out.runAs = next.runAs;
  if (next.query !== undefined && alert.legacy && !same(next.query, alert.query)) out.query = next.query;
  if (next.resultTabs !== undefined && !same(next.resultTabs, alert.resultTabs ?? [])) out.resultTabs = next.resultTabs;
  return out;
};
// Run all of the alert editor: the SQL as written, run without saving a query (AlertPreviewRequest).
export const previewRequest = (sql, {parameterSchema, parameters, warehouseId} = {}) => ({sql, ...(parameterSchema ? {parameterSchema, parameters: parameters ?? {}} : {}), ...(warehouseId ? {warehouseId} : {})});
// Test condition: the condition applied to the result of the run of Run all (AlertConditionTest).
export const testRequest = (run, condition, emptyResultState) => ({run, condition, ...(emptyResultState ? {emptyResultState} : {})});
// pause, resume, Run now and Restore send an empty object (AlertCommand).
export const commandBody = () => ({});

// Filters of the Alerts list (one list: the legacy alerts were retired, DAT-248 E6-22). The server filters by Owned by me, Modified since, Status and Location (GET /v1/alerts); Favorited, Owner,
// Shared with me and the search box narrow the answer on the screen.
export const LIST_STATUSES = Object.freeze([['not_run', phrase('Not Run')], ['unknown', phrase('Unknown')], ['ok', 'OK'], ['triggered', phrase('Triggered')], ['error', phrase('Error')]]);
export const MODIFIED_DAYS = Object.freeze([[1, phrase('Within 24 hours')], [7, phrase('Within 7 days')], [30, phrase('Within 30 days')]]);
export const daysAgo = (days, now = new Date()) => new Date(now.getTime() - days * 86400000).toISOString();
export const serverFilters = ({mine = false, week = false, modified = 0, status = [], parentId = null} = {}, now = new Date()) => {
  const days = [week ? 7 : 0, Number(modified) || 0].filter(Boolean);
  return {...(mine ? {owner: 'me'} : {}), ...(days.length ? {modifiedSince: daysAgo(Math.min(...days), now)} : {}), ...(status.length ? {status: [...status]} : {}), ...(parentId ? {parentId} : {})};
};
export const screenFilter = (items, {query = '', favorite = false, owners = [], shared = false} = {}, favorites = new Set(), me = '') => {
  const q = String(query).toLowerCase();
  return items.filter(a => (!q || a.name.toLowerCase().includes(q)) && (!favorite || favorites.has('alert:' + a.id)) && (!owners.length || owners.includes(a.ownerId)) && (!shared || a.ownerId !== me));
};

// The "Edit schedule" dialog (Every N Minute/Hour, Day at hh:mm, Week on a weekday, Month on a day, or the cron syntax) as the API
// schedule. In the browser's time zone, minutes to weeks are an interval in seconds from the first evaluation; Month, the cron syntax
// and another time zone are a Quartz cron in that zone, as in the reference product.
export const SCHEDULE_UNITS = Object.freeze([['minute', phrase('Minute'), true], ['hour', phrase('Hour'), true], ['day', phrase('Day'), true], ['week', phrase('Week'), true], ['month', phrase('Month'), true]]);
export const WEEKDAYS = Object.freeze([phrase('Sunday'), phrase('Monday'), phrase('Tuesday'), phrase('Wednesday'), phrase('Thursday'), phrase('Friday'), phrase('Saturday')]);
const SECONDS = {minute: 60, hour: 3600, day: 86400, week: 604800};
export const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
export const timeZones = () => { let all = []; try { all = Intl.supportedValuesOf('timeZone'); } catch { all = []; } return [...new Set(['UTC', browserZone(), ...all])]; };
const QUARTZ = /^[0-9*?/,\- A-Za-z#]{9,120}$/;
// Quartz cron of the dialog fields (seconds minutes hours day-of-month month day-of-week; Sunday is 1).
export const quartzOf = ({unit, every, hour, minute, weekday, monthDay}) => {
  const count = Number(every), m = Number(minute ?? 0), h = Number(hour ?? 0);
  if (unit === 'minute') { if (!Number.isInteger(count) || count < 1 || count > 59) throw new Error(phrase('Enter a whole number of minutes, 1 to 59.')); return `0 0/${count} * * * ?`; }
  if (unit === 'hour') { if (!Number.isInteger(count) || count < 1 || count > 23) throw new Error(phrase('Enter a whole number of hours, 1 to 23.')); return `0 ${m} 0/${count} * * ?`; }
  if (unit === 'day') return `0 ${m} ${h} * * ?`;
  if (unit === 'week') return `0 ${m} ${h} ? * ${Number(weekday) + 1}`;
  if (unit === 'month') { const day = Number(monthDay ?? 1); if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error(phrase('Choose a day of the month.')); return `0 ${m} ${h} ${day} * ?`; }
  throw new Error(phrase('Choose Minute, Hour, Day, Week or Month.'));
};
export const scheduleSpec = (fields, now = new Date()) => {
  const {unit, every, hour, minute, weekday, cron, cronText, timezone} = fields, zone = timezone || browserZone();
  if (cron) {
    const text = String(cronText ?? '').trim();
    if (!QUARTZ.test(text) || text.split(/\s+/).length < 6) throw new Error(phrase('Enter a valid Quartz cron expression, like 0 0 9 ? * MON-FRI.'));
    return {quartzCron: text, timezone: zone};
  }
  if (unit === 'month' || zone !== browserZone()) return {quartzCron: quartzOf(fields), timezone: zone};
  if (!SECONDS[unit]) throw new Error(phrase('Choose Minute, Hour, Day, Week or Month.'));
  const count = unit === 'minute' || unit === 'hour' ? Number(every) : 1;
  if (!Number.isInteger(count) || count < 1) throw new Error(phrase('Enter a whole number of ') + unit + phrase('s, 1 or more.'));
  const intervalSeconds = count * SECONDS[unit];
  if (intervalSeconds < 60 || intervalSeconds > 31536000) throw new Error(phrase('The interval is between one minute and one year.'));
  const start = new Date(now.getTime());
  start.setSeconds(0, 0);
  if (unit === 'minute') start.setMinutes(start.getMinutes() + 1);
  else {
    start.setMinutes(Number(minute));
    if (unit !== 'hour') start.setHours(Number(hour));
    if (unit === 'week') start.setDate(start.getDate() + ((Number(weekday) - start.getDay() + 7) % 7));
    while (start.getTime() <= now.getTime()) {
      if (unit === 'hour') start.setHours(start.getHours() + 1);
      else start.setDate(start.getDate() + (unit === 'day' ? 1 : 7));
    }
  }
  return {intervalSeconds, startAt: start.toISOString()};
};
// The reverse, to show the schedule of an alert that exists. A Quartz cron the dialog cannot show as fields opens in the cron syntax.
export const scheduleFields = (schedule = {}) => {
  if (schedule.quartzCron) {
    const zone = schedule.timezone || 'UTC', parts = schedule.quartzCron.trim().split(/\s+/), cron = {cron: true, cronText: schedule.quartzCron, timezone: zone, unit: 'day', every: 1, hour: 0, minute: 0, weekday: 1, monthDay: 1};
    const [sec, min, hr, dom, month, dow, year] = parts, n = v => /^\d+$/.test(v ?? '') ? Number(v) : null;
    if (sec !== '0' || year !== undefined && year !== '*' || month !== '*') return cron;
    const every = /^0\/(\d+)$/.exec(min ?? '')?.[1], hourEvery = /^0\/(\d+)$/.exec(hr ?? '')?.[1];
    if (every && hr === '*' && dom === '*' && dow === '?') return {...cron, cron: false, unit: 'minute', every: Number(every)};
    if (n(min) !== null && hourEvery && dom === '*' && dow === '?') return {...cron, cron: false, unit: 'hour', every: Number(hourEvery), minute: n(min)};
    if (n(min) !== null && n(hr) !== null && dom === '*' && dow === '?') return {...cron, cron: false, unit: 'day', hour: n(hr), minute: n(min)};
    if (n(min) !== null && n(hr) !== null && dom === '?' && n(dow) !== null && n(dow) >= 1 && n(dow) <= 7) return {...cron, cron: false, unit: 'week', hour: n(hr), minute: n(min), weekday: n(dow) - 1};
    if (n(min) !== null && n(hr) !== null && n(dom) !== null && dow === '?') return {...cron, cron: false, unit: 'month', hour: n(hr), minute: n(min), monthDay: n(dom)};
    return cron;
  }
  const {intervalSeconds, startAt} = schedule, date = new Date(startAt), valid = Number.isFinite(date.getTime());
  const base = {hour: valid ? date.getHours() : 0, minute: valid ? date.getMinutes() : 0, weekday: valid ? date.getDay() : 1, monthDay: valid ? date.getDate() : 1, cron: false, cronText: '', timezone: browserZone()};
  if (intervalSeconds === 604800) return {unit: 'week', every: 1, ...base};
  if (intervalSeconds === 86400) return {unit: 'day', every: 1, ...base};
  if (intervalSeconds % 3600 === 0) return {unit: 'hour', every: intervalSeconds / 3600, ...base};
  if (intervalSeconds % 60 === 0) return {unit: 'minute', every: intervalSeconds / 60, ...base};
  return {unit: 'minute', every: Math.ceil(intervalSeconds / 60), ...base};
};
