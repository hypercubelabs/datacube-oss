// Request bodies of the Jobs API, kept pure so a test can validate them against the v1 schemas.
import {phrase, t} from '../core/i18n.js';
export const JOB_BUDGET = Object.freeze({cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0});
// Unit choices of the Simple trigger form. Minutes, hours and days become a five-field numeric UTC cron; seconds and weeks a periodic
// trigger of the scheduler (the scheduler wakes every 5 s, so the shortest interval is 10 s).
export const SCHEDULE_UNITS = Object.freeze({seconds: [10, 59], minutes: [1, 59], hours: [1, 23], days: [1, 31], weeks: [1, 52]});
export const PERIODIC_UNITS = Object.freeze(['seconds', 'weeks']);
export const cronFields = text => { const parts = String(text).trim().split(/\s+/); return parts.length === 5 && parts.every(part => /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/.test(part)) && String(text).trim().length <= 128; };
export function scheduleBody(draft) {
  if (!draft) return null;
  if (draft.scheduleType === 'Advanced') {
    if (!cronFields(draft.cron)) throw new Error(phrase('Enter a cron expression with five numeric fields (minute hour day month weekday), in UTC.'));
    return {cron: String(draft.cron).trim().replace(/\s+/g, ' '), timezone: 'UTC'};
  }
  const unit = String(draft.unit || '').trim().toLowerCase(), n = Number(draft.interval), range = PERIODIC_UNITS.includes(unit) ? null : SCHEDULE_UNITS[unit];
  if (!range) throw new Error(phrase('Choose minutes, hours or days.'));
  if (!Number.isInteger(n) || n < range[0] || n > range[1]) throw new Error(phrase`Enter a whole number from ${range[0]} to ${range[1]} ${unit}.`);
  const every = n === 1 ? '*' : '*/' + n;
  return {cron: unit === 'minutes' ? `${every} * * * *` : unit === 'hours' ? `0 ${every} * * *` : `0 0 ${every} * *`, timezone: 'UTC'};
}
const typedValue = text => ({type: 'string', value: String(text)});
export function parameterBody(rows) {
  const out = {}, list = Array.isArray(rows) ? rows : [];
  for (const row of list) {
    const key = String(row?.key ?? row?.name ?? '').trim();
    if (!key) continue;
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(key)) throw new Error(phrase('Parameter keys may contain letters, numbers, _, - or .'));
    if (Object.hasOwn(out, key)) throw new Error(phrase('Duplicate parameter key'));
    out[key] = typedValue(row.value ?? '');
  }
  return out;
}
// Parameters of a task in JSON (UI | JSON of the task editor): one object of names and values, the same rows the UI mode edits.
export const parametersJson = rows => JSON.stringify(Object.fromEntries((Array.isArray(rows) ? rows : []).filter(row => String(row?.key ?? '').trim()).map(row => [String(row.key).trim(), String(row.value ?? '')])), null, 2);
export function parametersFromJson(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const shape = phrase('Parameters must be one JSON object of names and values, for example {"limit": "10"}.');
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error(shape); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(shape);
  const rows = Object.entries(value).map(([key, item]) => {
    if (item === null || typeof item === 'object') throw new Error(phrase`The value of ${key} must be text, a number or true/false.`);
    return {key, value: String(item)};
  });
  parameterBody(rows);
  return rows;
}
export const queryTask = ({id, query, parameters}) => ({id, kind: 'query', query, parameters: parameterBody(parameters), budget: JOB_BUDGET});
export const taskId = name => String(name).trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64) || 'task';
// The trigger form (Trigger type Scheduled, File arrival, Continuous or None) as the two fields of the job: a cron `schedule` or a `trigger`.
export const FILE_ARRIVAL_URL = /^\/Volumes\/[^/]+\/[^/]+\/[^/]+(\/[^/]+)*\/?$/;
export function triggerBodies(draft) {
  const type = draft?.triggerType || 'Scheduled';
  if (!draft || type === 'None (manual)') return {schedule: null, trigger: null};
  if (type === 'Continuous') return {schedule: null, trigger: {kind: 'continuous'}};
  if (type === 'File arrival') {
    const url = String(draft.url ?? '').trim();
    if (!FILE_ARRIVAL_URL.test(url) || url.length > 1100) throw new Error(phrase('Enter the storage location as a volume path, for example /Volumes/catalog/schema/volume/folder/.'));
    const trigger = {kind: 'file_arrival', url};
    for (const [field, key] of [['minTime', 'minTimeBetweenTriggersSeconds'], ['waitAfter', 'waitAfterLastChangeSeconds']]) {
      const text = String(draft[field] ?? '').trim();
      if (!text) continue;
      const n = Number(text);
      if (!Number.isInteger(n) || n < 60 || n > 86400) throw new Error(phrase('Enter a whole number of seconds from 60 to 86400.'));
      trigger[key] = n;
    }
    return {schedule: null, trigger};
  }
  const unit = String(draft.unit || '').trim().toLowerCase();
  if (draft.scheduleType !== 'Advanced' && PERIODIC_UNITS.includes(unit)) {
    const n = Number(draft.interval), range = SCHEDULE_UNITS[unit];
    if (!Number.isInteger(n) || n < range[0] || n > range[1]) throw new Error(phrase`Enter a whole number from ${range[0]} to ${range[1]} ${unit}.`);
    return {schedule: null, trigger: {kind: 'periodic', interval: n, unit}};
  }
  return {schedule: scheduleBody(draft), trigger: null};
}
const withTrigger = (body, plan) => plan.trigger ? {...body, schedule: null, trigger: plan.trigger} : {...body, schedule: plan.schedule};
export const jobRequest = ({name, task, schedule}) => withTrigger({name: String(name).trim(), tasks: [task.kind ? task : queryTask(task)]}, triggerBodies(schedule));
// Tags are strings of the Job contract (up to 20); text is a comma-separated list.
export const JOB_TAG = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export function parseJobTags(text) {
  const tags = [...new Set(String(text ?? '').split(',').map(tag => tag.trim()).filter(Boolean))];
  if (tags.length > 20) throw new Error(phrase('A job has up to 20 tags.'));
  if (tags.some(tag => !JOB_TAG.test(tag))) throw new Error(phrase('Tags use letters, numbers, _ . : or -, starting with a letter or number.'));
  return tags;
}
const textOrNull = value => { const text = String(value ?? '').trim(); return text ? text : null; };
// PUT /v1/jobs/{id} takes the same body as the create (JobCreateRequest): the saved job with the patch applied. `schedule` in the patch is a form
// draft (Simple or Advanced) or null to remove the trigger; the saved one ({cron, timezone}) is kept when the patch has none.
// Settings of the job panel (J-A) that live in the spec of the job. A key the server does not know yet is refused by it and the screen shows why.
export const JOB_CONFIG_KEYS = Object.freeze(['runAs', 'parameters', 'notifications', 'emailNotifications', 'health', 'timeoutSeconds', 'maxConcurrentRuns', 'queue', 'compute', 'gitSource']);
// Git settings (JOB-07): provider, repository URL and the branch, tag or commit the job's code comes from. The URL never carries a credential.
export const GIT_PROVIDERS = Object.freeze([['gitHub', 'GitHub'], ['gitHubEnterprise', 'GitHub Enterprise'], ['bitbucketCloud', 'Bitbucket Cloud'], ['bitbucketServer', 'Bitbucket Server'], ['azureDevOpsServices', 'Azure DevOps Services'], ['gitLab', 'GitLab'], ['gitLabEnterpriseEdition', 'GitLab Enterprise Edition'], ['awsCodeCommit', 'AWS CodeCommit']]);
export const GIT_REFERENCES = Object.freeze(['branch', 'tag', 'commit']);
export function gitSourceBody({provider, url, refKind, refValue} = {}) {
  if (!GIT_PROVIDERS.some(([id]) => id === provider)) throw new Error(phrase('Select a Git provider.'));
  const link = String(url ?? '').trim();
  if (!/^https:\/\/[^\s/@]+\/[^\s@]+$/.test(link) || link.length > 2048) throw new Error('Enter the repository URL starting with https://, without a user name or token.');
  const kind = GIT_REFERENCES.includes(refKind) ? refKind : 'branch', value = String(refValue ?? '').trim();
  if (!value || value.length > 255) throw new Error(phrase`Enter the ${kind}.`);
  if (kind === 'commit' && !/^[0-9a-fA-F]{7,40}$/.test(value)) throw new Error(phrase('A commit is 7 to 40 hexadecimal characters.'));
  return {provider, url: link, reference: {kind, value}};
}
export const gitSourceText = git => git ? `${(GIT_PROVIDERS.find(([id]) => id === git.provider) || [, git.provider])[1]} · ${git.url} · ${git.reference.kind} ${git.reference.value}` : '';
export function jobUpdateRequest(saved, patch = {}) {
  const next = {name: saved.name, description: saved.description ?? null, tags: saved.tags ?? [], tasks: saved.tasks, schedule: saved.schedule ?? null, ...patch};
  // No schedule in the patch: the saved cron or trigger stays. A form draft alleys one of the two; null removes both.
  const draft = next.schedule;
  // The saved schedule keeps its time zone (a query schedule runs in the zone chosen in the SQL Editor).
  const plan = !('schedule' in patch) ? {schedule: saved.schedule ? {cron: saved.schedule.cron, timezone: saved.schedule.timezone || 'UTC'} : null, trigger: saved.trigger ?? null}
    : draft && (draft.scheduleType || draft.triggerType) ? triggerBodies(draft)
    : {schedule: draft ? {cron: draft.cron, timezone: 'UTC'} : null, trigger: null};
  const body = withTrigger({name: String(next.name).trim(), description: textOrNull(next.description), tags: next.tags, tasks: next.tasks}, plan);
  for (const key of JOB_CONFIG_KEYS) {
    const value = key in patch ? patch[key] : saved.config?.[key];
    if (value !== undefined && value !== null) body[key] = value;
  }
  return body;
}

// Text of a saved trigger of the scheduler: "Every 2 weeks", "Continuous", "File arrival: /Volumes/...".
export function triggerText(trigger) {
  if (!trigger?.kind) return '';
  if (trigger.kind === 'continuous') return 'Continuous';
  if (trigger.kind === 'file_arrival') return phrase`File arrival: ${trigger.url}`;
  const unit = String(trigger.unit).replace(/s$/, '');
  return trigger.interval === 1 ? phrase`Every ${phrase(unit)}` : phrase`Every ${trigger.interval} ${phrase(unit)}s`;
}
// Text of a saved trigger: the cron shapes the Simple form writes ("Every 2 hours"), any other cron as written (UTC).
export function scheduleText(schedule) {
  if (!schedule?.cron) return '';
  const m = /^(\*|\*\/(\d+)) \* \* \* \*$/.exec(schedule.cron), h = /^0 (\*|\*\/(\d+)) \* \* \*$/.exec(schedule.cron), d = /^0 0 (\*|\*\/(\d+)) \* \*$/.exec(schedule.cron);
  const every = (x, unit) => x[1] === '*' ? phrase`Every ${phrase(unit)}` : phrase`Every ${x[2]} ${phrase(unit)}s`;
  return m ? every(m, 'minute') : h ? every(h, 'hour') : d ? every(d, 'day') : schedule.cron + ' (UTC)';
}
// Schedule of an ETL pipeline (Schedule in the pipeline editor): a job with one pipeline task and the trigger chosen in the dialog.
export function pipelineScheduleRequest({name, pipelineId, schedule}) {
  const text = String(name ?? '').trim();
  if (!text) throw new Error(phrase('Enter a name for the job.'));
  return withTrigger({name: text, tasks: [pipelineTask({id: taskId(text), pipelineId, fullRefresh: false})]}, triggerBodies(schedule));
}
// Clone (menu of the job): the whole saved job under a new name, sent to POST /v1/jobs. the reference product names the copy "Clone of <job>".
export const cloneName = name => phrase`Clone of ${String(name ?? '').trim()}`.slice(0, 4096);
export function cloneRequest(saved, name) {
  const text = String(name ?? '').trim();
  if (!text) throw new Error(phrase('Enter a name for the new job.'));
  return jobUpdateRequest(saved, {name: text});
}

// ---- Job settings (J-A) ----
export const NOTIFY_EVENTS = Object.freeze([['onStart', phrase('Start')], ['onSuccess', phrase('Success')], ['onFailure', phrase('Failure')], ['onDurationWarning', phrase('Duration warning')], ['onStreamingBacklog', phrase('Streaming backlog')]]);
export const MAX_DESTINATIONS = 3;
const pairKey = row => String(row?.key ?? row?.name ?? '').trim();
// Job parameters: key and default value ("name" and "default" in the spec).
export function parameterDefs(rows) {
  const out = [], seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = pairKey(row);
    if (!name && !String(row?.value ?? '').trim()) continue;
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(name)) throw new Error(phrase('Parameter keys may contain letters, numbers, _, - or .'));
    if (seen.has(name)) throw new Error(phrase('Duplicate parameter key'));
    seen.add(name);
    out.push({name, default: String(row.value ?? row.default ?? '')});
  }
  return out;
}
export const parameterRows = defs => (Array.isArray(defs) ? defs : []).map(d => ({key: d.name ?? d.key ?? '', value: String(d.default ?? d.value ?? '')}));
// Notifications of a job or a task: destination ids per event, at most three per event; the job also mutes skipped and canceled runs.
export function notificationsBody(draft, {scope = 'job'} = {}) {
  const out = {};
  for (const [key, label] of NOTIFY_EVENTS) {
    const ids = [...new Set((draft?.[key] ?? []).filter(Boolean))];
    if (ids.length > MAX_DESTINATIONS) throw new Error(phrase`${label}: up to ${MAX_DESTINATIONS} destinations per event.`);
    if (ids.length) out[key] = ids;
  }
  if (scope === 'job') { if (draft?.noAlertForSkipped) out.noAlertForSkipped = true; if (draft?.noAlertForCanceled) out.noAlertForCanceled = true; }
  else if (draft?.alertOnLastAttempt) out.alertOnLastAttempt = true;
  return Object.keys(out).length ? out : null;
}
export const METRICS = Object.freeze([['RUN_DURATION_SECONDS', phrase('Run duration'), 'seconds'], ['STREAMING_BACKLOG_BYTES', phrase('Streaming backlog bytes'), 'bytes'], ['STREAMING_BACKLOG_SECONDS', phrase('Streaming backlog duration'), 'seconds'], ['STREAMING_BACKLOG_FILES', phrase('Streaming backlog files'), 'files'], ['STREAMING_BACKLOG_RECORDS', phrase('Streaming backlog records'), 'records']]);
// Metric thresholds: rows {metric, warning, timeout} become health rules (GREATER_THAN) and, for the run duration, a timeout.
export function thresholdsBody(rows) {
  const rules = [], seen = new Set();
  let timeoutSeconds = null, warning = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    const metric = METRICS.find(([id]) => id === row.metric);
    if (!metric) throw new Error(phrase('Choose a metric.'));
    if (seen.has(row.metric)) throw new Error(phrase('Each metric can be added once.'));
    seen.add(row.metric);
    const w = String(row.warning ?? '').trim(), t = String(row.timeout ?? '').trim();
    for (const [text, label] of [[w, phrase('Warning')], [t, phrase('Timeout')]]) if (text && (!/^\d{1,12}$/.test(text) || Number(text) < 1)) throw new Error(phrase`${label} of ${metric[1]} is a whole number above zero.`);
    if (t && row.metric !== 'RUN_DURATION_SECONDS') throw new Error(phrase('Only the run duration has a timeout.'));
    if (!w && !t) throw new Error(phrase`Enter a warning for ${metric[1]}.`);
    if (w) { rules.push({metric: row.metric, op: 'GREATER_THAN', value: Number(w)}); if (row.metric === 'RUN_DURATION_SECONDS') warning = Number(w); }
    if (t) timeoutSeconds = Number(t);
  }
  return {rules, warning, timeoutSeconds};
}
export function thresholdRows(rules, timeoutSeconds) {
  const rows = (Array.isArray(rules) ? rules : []).map(rule => ({metric: rule.metric, warning: String(rule.value ?? ''), timeout: rule.metric === 'RUN_DURATION_SECONDS' && timeoutSeconds ? String(timeoutSeconds) : ''}));
  if (timeoutSeconds && !rows.some(row => row.metric === 'RUN_DURATION_SECONDS')) rows.unshift({metric: 'RUN_DURATION_SECONDS', warning: '', timeout: String(timeoutSeconds)});
  return rows;
}
export function concurrencyBody(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error(phrase('Maximum concurrent runs is a whole number from 1 to 1000.'));
  return n;
}
// ---- Tasks (J-B) ----
// visual_preparation (DAT-281, VDP-02): the task the Schedule of a visual data prep creates; it runs the latest saved version.
export const TASK_TYPE_OF = Object.freeze({query: 'Query', notebook: 'Notebook', python_script: 'Python script', pipeline: 'Pipeline', visual_preparation: 'Visual data prep'});
export function retriesBody(draft) {
  const max = Number(draft?.max), interval = Number(draft?.minIntervalSeconds ?? 0);
  if (!Number.isInteger(max) || max < -1 || max > 100) throw new Error(phrase('Retries is a whole number from 0 to 100, or -1 for no limit.'));
  if (!Number.isInteger(interval) || interval < 0 || interval > 86400) throw new Error(phrase('The interval between retries is from 0 to 86,400 seconds.'));
  return max === 0 ? null : {max, minIntervalSeconds: interval, retryOnTimeout: !!draft.retryOnTimeout};
}
// The fields a task keeps besides its type: retries, notifications, metric thresholds and the disabled flag.
// Loop over this task (JOB-03): the Inputs field is a JSON array of values; each iteration replaces {{input}} in the parameters.
export function forEachBody(inputsText, concurrencyText) {
  let values;
  try { values = JSON.parse(String(inputsText ?? '').trim() || 'null'); } catch { values = null; }
  if (!Array.isArray(values) || !values.length || values.length > 100) throw new Error(phrase('Inputs must be a JSON array with 1 to 100 values, for example ["BR", "US"].'));
  const inputs = values.map(value => {
    if (value === null || typeof value === 'object') throw new Error(phrase('Each input is text, a number or true/false.'));
    const text = String(value);
    if (!text || text.length > 1000) throw new Error(phrase('Each input has 1 to 1,000 characters.'));
    return text;
  });
  const concurrency = Number(String(concurrencyText ?? '1').trim() || '1');
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) throw new Error(phrase('Concurrency is a whole number from 1 to 100.'));
  return {inputs, concurrency};
}
export function taskExtras(draft) {
  const out = {};
  if (draft?.forEach) out.forEach = draft.forEach;
  if (draft?.retries) out.retries = draft.retries;
  if (draft?.notifications) out.notifications = draft.notifications;
  if (draft?.metricThresholds) out.metricThresholds = draft.metricThresholds;
  if (draft?.disabled) out.disabled = true;
  return out;
}
// Source Git provider (JOB-07): the path starts at the root of the repository in the job's Git settings (the leading / is optional).
export const notebookTask = ({id, path, source, parameters, ...draft}) => {
  const git = source === 'GIT';
  let p = String(path ?? '').trim();
  if (git && p && !p.startsWith('/')) p = '/' + p;
  if (!p.startsWith('/') || p.length > 1024) throw new Error(phrase('Enter the full path of a notebook, starting with /.'));
  return {id, kind: 'notebook', notebook: {path: p, ...(git ? {source: 'GIT'} : {}), parameters: parameterBody(parameters)}, ...taskExtras(draft)};
};
// Python script (JOB-01): the .py of the workspace runs in the Python runtime with its command-line arguments (sys.argv[1:]),
// a JSON array of strings as in the reference product; {{job.parameters.<name>}} and, in a loop, {{input}} are replaced by the server.
export function scriptParameters(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  let values;
  try { values = JSON.parse(raw); } catch { values = null; }
  if (!Array.isArray(values) || values.length > 100) throw new Error(t('jobs.scriptParametersInvalid'));
  return values.map(value => {
    if (value === null || typeof value === 'object') throw new Error(t('jobs.scriptParametersInvalid'));
    const text = String(value);
    if (text.length > 10000) throw new Error(t('jobs.scriptParametersInvalid'));
    return text;
  });
}
export const scriptParametersText = values => Array.isArray(values) && values.length ? JSON.stringify(values) : '';
export const pythonScriptTask = ({id, path, args, ...draft}) => {
  const p = String(path ?? '').trim();
  if (!p.startsWith('/') || p.length > 1024) throw new Error(t('jobs.scriptPathInvalid'));
  return {id, kind: 'python_script', pythonScript: {path: p, source: 'WORKSPACE', parameters: scriptParameters(args)}, ...taskExtras(draft)};
};
export const visualPrepTask = ({id, visualPreparationId, ...draft}) => {
  if (!visualPreparationId) throw new Error(phrase('Select a visual data prep.'));
  const {forEach: _loop, ...extras} = taskExtras(draft);
  return {id, kind: 'visual_preparation', visualPreparation: {id: String(visualPreparationId)}, ...extras};
};
// Schedule of a visual data prep (DAT-281, VDP-02): one job, one task that runs it, and the trigger of the form.
export function visualPrepScheduleRequest({name, visualPreparationId, schedule}) {
  const text = String(name ?? '').trim();
  if (!text) throw new Error(phrase('Enter a name for the job.'));
  return withTrigger({name: text, tasks: [visualPrepTask({id: taskId(text), visualPreparationId})]}, triggerBodies(schedule));
}
export const pipelineTask = ({id, pipelineId, fullRefresh, ...draft}) => {
  if (!pipelineId) throw new Error(phrase('Select a pipeline.'));
  return {id, kind: 'pipeline', pipeline: {pipelineId: String(pipelineId), fullRefresh: !!fullRefresh}, ...taskExtras(draft)};
};
// Run now (J-C): parameters and the tasks to run; no body keys when nothing was chosen.
export function runBody({parameters, onlyTasks} = {}) {
  const out = {};
  const params = parameterDefs(parameters);
  if (params.length) out.parameters = Object.fromEntries(params.map(p => [p.name, p.default]));
  if (onlyTasks?.length) out.onlyTasks = onlyTasks;
  return out;
}
export function repairBody({tasks, parameters} = {}) {
  if (tasks !== 'failed' && !(Array.isArray(tasks) && tasks.length)) throw new Error(phrase('Choose at least one task to repair.'));
  const out = {tasks};
  const params = parameterDefs(parameters);
  if (params.length) out.parameters = Object.fromEntries(params.map(p => [p.name, p.default]));
  return out;
}
// run, pause and resume send an empty object (JobCommand); so does cancelling a run.
export const commandBody = () => ({});

// ---- Schedule of the SQL Editor (DAT-275, SQL-05; R2A) ----
// The schedule dialog of a saved query becomes a job with the query task, which runs the latest saved version of the query, as in the reference product.
// Interval: every N minutes or hours is a cron anchored on the current minute (UTC); every N days or weeks is the periodic trigger of the
// scheduler; every N months is a cron on today's day of the month. Schedule: a five-field cron in the chosen time zone, daylight saving
// time included (the server computes each run in that zone).
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const range = (value, low, high, text) => { const n = Number(value); if (!Number.isInteger(n) || n < low || n > high) throw new Error(text); return n; };
const knownZone = zone => { if (zone === 'UTC') return true; try { new Intl.DateTimeFormat('en', {timeZone: zone}); return true; } catch { return false; } };
export function queryScheduleTiming(form, now = new Date()) {
  if (form.mode !== 'cron') {
    const unit = form.unit, m = now.getUTCMinutes(), h = now.getUTCHours();
    const every = (n, max) => { range(n, 1, max, phrase`Choose an interval from 1 to ${max} for this unit.`); return Number(n) === 1 ? '*' : '*/' + Number(n); };
    if (unit === 'Minute') return {schedule: {cron: `${every(form.every, 59)} * * * *`, timezone: 'UTC'}, trigger: null};
    if (unit === 'Hour') return {schedule: {cron: `${m} ${every(form.every, 23)} * * *`, timezone: 'UTC'}, trigger: null};
    if (unit === 'Day' || unit === 'Week') return {schedule: null, trigger: {kind: 'periodic', interval: range(form.every, 1, 1000, phrase('Choose an interval from 1 to 1000.')), unit: unit === 'Day' ? 'days' : 'weeks'}};
    if (unit === 'Month') return {schedule: {cron: `${m} ${h} ${now.getUTCDate()} ${every(form.every, 12)} *`, timezone: 'UTC'}, trigger: null};
    throw new Error(phrase('Choose a valid unit'));
  }
  const zone = String(form.timezone || '');
  if (!knownZone(zone)) throw new Error(phrase('Choose a time zone.'));
  const [hh, mm] = String(form.time || '').split(':').map(Number);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) throw new Error(phrase('Enter a valid time'));
  const cron = (() => {
    switch (form.cronUnit) {
      case 'Minute': return '* * * * *';
      case 'Hour': return `${mm} * * * *`;
      case 'Day': return `${mm} ${hh} * * *`;
      case 'Week': { const day = WEEKDAYS.indexOf(form.weekday); if (day < 0) throw new Error(phrase('Choose a weekday')); return `${mm} ${hh} * * ${day}`; }
      case 'Month': return `${mm} ${hh} ${range(form.monthDay, 1, 31, phrase('Choose a day of the month'))} * *`;
      default: throw new Error(phrase('Choose a valid unit'));
    }
  })();
  return {schedule: {cron, timezone: zone}, trigger: null};
}
// Notifications of the dialog (Advanced settings): email addresses for On start, On success and On failure, as the job's emailNotifications.
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const EMAIL_EVENTS = Object.freeze({'On start': 'onStart', 'On success': 'onSuccess', 'On failure': 'onFailure'});
export function scheduleEmailNotifications(rows = []) {
  const out = {};
  for (const row of rows) {
    if (row?.dest) continue;
    const email = String(row?.email ?? '').trim();
    if (!email) continue;
    if (email.length > 254 || !EMAIL.test(email)) throw new Error(phrase`Enter a valid email address: ${email}`);
    for (const event of row.events?.length ? row.events : ['On failure']) {
      const key = EMAIL_EVENTS[event];
      if (!key) throw new Error(phrase('Choose when to notify.'));
      out[key] = [...new Set([...(out[key] || []), email])];
      if (out[key].length > 20) throw new Error(phrase('Up to 20 email addresses for each event.'));
    }
  }
  return Object.keys(out).length ? out : null;
}
// "Email address" in the destination list of the job notifications (R3B), as in the reference product: each row with that choice loads one address and
// its events; together they become the job's emailNotifications (up to 20 addresses per event). Streaming backlog has in email channel here.
export const EMAIL_DESTINATION = '@email';
const EMAIL_KEYS = Object.freeze(['onStart', 'onSuccess', 'onFailure', 'onDurationWarning']);
export function notifyEmailsBody(rows = []) {
  const out = {};
  for (const row of rows) {
    if (row?.dest !== EMAIL_DESTINATION) continue;
    const email = String(row.email ?? '').trim();
    if (!email || email.length > 254 || !EMAIL.test(email)) throw new Error(phrase`Enter a valid email address: ${email}`);
    const events = Object.keys(row.events || {}).filter(key => row.events[key]);
    if (!events.length) throw new Error(phrase`Choose when to notify ${email}.`);
    for (const key of events) {
      if (!EMAIL_KEYS.includes(key)) throw new Error(phrase('Streaming backlog notifications are not sent by email.'));
      out[key] = [...new Set([...(out[key] || []), email])];
      if (out[key].length > 20) throw new Error(phrase('Up to 20 email addresses for each event.'));
    }
  }
  return Object.keys(out).length ? out : null;
}
// Rows of the dialog for the saved emailNotifications: one row per address, with the events it gets.
export function notifyEmailRows(emails) {
  const byEmail = new Map();
  for (const key of EMAIL_KEYS) for (const email of emails?.[key] ?? []) { if (!byEmail.has(email)) byEmail.set(email, {dest: EMAIL_DESTINATION, email, events: {}}); byEmail.get(email).events[key] = true; }
  return [...byEmail.values()];
}
// Notifications of the dialog that go to a notification destination (R3B): the job's notifications, up to three destinations per event.
export function scheduleDestinationNotifications(rows = []) {
  const out = {};
  for (const row of rows) {
    if (!row?.dest) continue;
    for (const event of row.events?.length ? row.events : ['On failure']) {
      const key = EMAIL_EVENTS[event];
      if (!key) throw new Error(phrase('Choose when to notify.'));
      out[key] = [...new Set([...(out[key] || []), row.dest])];
      if (out[key].length > MAX_DESTINATIONS) throw new Error(phrase`${event}: up to ${MAX_DESTINATIONS} destinations per event.`);
    }
  }
  return Object.keys(out).length ? out : null;
}
// Schedule dialog of the editor (SQL Editor and notebook): name, the schedule or the periodic trigger, the compute, the job parameters, the emails and the destinations; the task comes from the caller.
function scheduleJobRequest(form, task, now) {
  const name = String(form.name ?? '').trim();
  if (!name || name.length > 4096) throw new Error(phrase('Enter a job name.'));
  const emailNotifications = scheduleEmailNotifications(form.notifications || []), notifications = scheduleDestinationNotifications(form.notifications || []);
  const parameters = (form.parameters || []).filter(row => String(row?.key ?? '').trim()).map(row => ({name: String(row.key).trim(), default: String(row.value ?? '')}));
  if (parameters.some(row => !/^[A-Za-z0-9_.-]{1,128}$/.test(row.name))) throw new Error(phrase('Parameter keys may contain letters, numbers, _, - or .'));
  if (new Set(parameters.map(row => row.name)).size !== parameters.length) throw new Error(phrase('Duplicate parameter key'));
  const compute = !form.compute || form.compute === 'Serverless' ? {kind: 'serverless', performanceOptimized: false} : JOB_TAG.test(form.compute) ? {kind: 'pool', poolId: form.compute} : null;
  if (!compute) throw new Error(phrase('Choose a compute'));
  const {schedule, trigger} = queryScheduleTiming(form, now);
  return {name, tasks: [task(taskId(name))], schedule, ...(trigger ? {trigger} : {}), compute, ...(parameters.length ? {parameters} : {}), ...(emailNotifications ? {emailNotifications} : {}), ...(notifications ? {notifications} : {})};
}
/** Body of POST /v1/jobs for the schedule of a saved query: the query task on the latest saved version. */
export function queryScheduleRequest(form, {query, now = new Date()}) {
  return scheduleJobRequest(form, id => ({...queryTask({id, query, parameters: []}), latestVersion: true}), now);
}
/** Body of POST /v1/jobs for the schedule of a notebook (R3G): the notebook task on its workspace path, as the "Schedule" of a the reference product notebook; each run takes the saved version. */
export function notebookScheduleRequest(form, {path, now = new Date()}) {
  return scheduleJobRequest(form, id => notebookTask({id, path, parameters: []}), now);
}
