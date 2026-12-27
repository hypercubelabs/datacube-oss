// Settings dialogs of the job page (J-A, J-B, J-C): run as, parameters, tags, metric thresholds, notifications, advanced settings, compute,
// Run now with different settings and the retries of a task. They are merged into the actions of the job page (JD, JDI, JDS in job-details.js).
// A dialog is ui.panel plus ui.draft of the job page, shown by the overlay 'jobDetailPanel'. Settings of the job are written with the whole job
// (PUT /v1/jobs/{id}, If-Match); the server refuses a field it does not know yet and the dialog shows why.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {renderOverlay} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {focus} from '../core/utils.js';
import {jobsApi} from '../services/jobs-api.js';
import {jobTags} from '../services/job-tags.js';
import {notificationsApi} from '../services/notifications-api.js';
import {permissionsApi} from '../services/permissions-api.js';
import {computePools} from '../services/compute-pools-api.js';
import {personLabel} from '../services/people.js';
import {DEFAULT_RUN_COLUMNS, toggleColumn} from '../components/runs-table.js';
import {parameterDefs, parameterRows, notificationsBody, NOTIFY_EVENTS, thresholdsBody, thresholdRows, concurrencyBody, retriesBody, METRICS, gitSourceBody, EMAIL_DESTINATION, notifyEmailsBody, notifyEmailRows} from '../services/job-bodies.js';
import {jobDetailState, jobPaint, jobUpdate, jobConflict, jobRefreshRuns, jobLegacyPanel, jobRunNow, jobToBundle} from './job-details.js';
import {openObjectPermissions} from './object-permissions.js';

const clone = value => structuredClone(value);
let searchTimer, searchRequest;
const unavailable = error => error.status === 501 ? phrase('The server does not support this setting yet.') : jobConflict(error);

// ---- drafts ----
function notifyRows(body) {
  const byDest = new Map();
  for (const [key] of NOTIFY_EVENTS) for (const id of body?.[key] ?? []) { if (!byDest.has(id)) byDest.set(id, {dest: id, events: {}}); byDest.get(id).events[key] = true; }
  return [...byDest.values()];
}
const notifyDraftBody = (d) => {
  const body = {};
  for (const [key] of NOTIFY_EVENTS) body[key] = (d.rows || []).filter(row => row.dest && row.dest !== EMAIL_DESTINATION && row.events?.[key]).map(row => row.dest);
  return notificationsBody({...body, noAlertForSkipped: d.noAlertForSkipped, noAlertForCanceled: d.noAlertForCanceled, alertOnLastAttempt: d.alertOnLastAttempt}, {scope: d.scope});
};
const configOf = u => u.job?.raw?.config || {};
const INIT = {
  runAs: u => ({query: '', selected: null, suggestions: [], open: false, searching: false, current: configOf(u).runAs ? personLabel(configOf(u).runAs) : u.job.runAs}),
  parameters: u => ({rows: parameterRows(configOf(u).parameters).length ? parameterRows(configOf(u).parameters) : [{key: '', value: ''}]}),
  tags: u => ({rows: ((u.tagRows ?? (u.job.tags || []).map(t => ({key: String(t)}))).map(t => ({key: t.key, value: t.value ?? ''}))).concat([{key: '', value: ''}]), keys: []}),
  advanced: u => ({max: String(configOf(u).maxConcurrentRuns ?? 1), queue: configOf(u).queue?.enabled ?? true}),
  compute: u => ({kind: configOf(u).compute?.kind === 'pool' ? 'pool' : 'serverless', poolId: configOf(u).compute?.poolId || '', pools: [], status: 'loading'}),
  runSettings: u => ({rows: parameterRows(configOf(u).parameters), tasks: (u.job.tasks || []).map(t => ({id: t.id, name: t.name, checked: !t.disabled, disabled: !!t.disabled}))}),
  thresholds: (u, scope) => scope === 'task'
    ? {scope, rows: thresholdRows(u.taskDraft?.metricThresholds?.rules, u.taskDraft?.metricThresholds?.timeoutSeconds)}
    : {scope, rows: thresholdRows(configOf(u).health?.rules, configOf(u).timeoutSeconds)},
  notifications: (u, scope) => {
    const body = scope === 'task' ? u.taskDraft?.notifications : configOf(u).notifications;
    // The job's email addresses (emailNotifications) come back as "Email address" rows; a task keeps only system destinations.
    return {scope, status: 'loading', destinations: [], rows: [...notifyRows(body), ...(scope === 'task' ? [] : notifyEmailRows(configOf(u).emailNotifications))], noAlertForSkipped: !!body?.noAlertForSkipped, noAlertForCanceled: !!body?.noAlertForCanceled, alertOnLastAttempt: !!body?.alertOnLastAttempt};
  },
  git: u => ({provider: configOf(u).gitSource?.provider || 'gitHub', url: configOf(u).gitSource?.url || '', refKind: configOf(u).gitSource?.reference?.kind || 'branch', refValue: configOf(u).gitSource?.reference?.value || ''}),
  retries: u => ({max: String(u.taskDraft?.retries?.max ?? 0), interval: String(u.taskDraft?.retries?.minIntervalSeconds ?? 0), onTimeout: !!u.taskDraft?.retries?.retryOnTimeout}),
};
// Panels that write into the job as soon as the job exists; the others (retries, task notifications, task thresholds) belong to the task being edited.
const TASK_ONLY = new Set(['retries']);

async function loadAux(u, kind) {
  const d = u.draft;
  try {
    // The destinations the person can use (any member), as in the reference product.
    if (kind === 'notifications') { d.destinations = await notificationsApi.usable(); d.status = 'ready'; }
    else if (kind === 'compute') { d.pools = (await computePools.list()).map(p => ({id: p.id, name: p.name})); d.status = 'ready'; }
    else if (kind === 'tags') d.keys = await jobTags.keys('').catch(() => []);
    else return;
  } catch (error) { if (kind === 'notifications') { d.status = 'ready'; d.destinations = []; u.panelError = error.status === 403 ? phrase('You do not have permission to use notification destinations.') : error.message; } else d.status = 'ready'; }
  if (u.panel === kind && u.draft === d) renderOverlay();
}
export function openPanel(kind, el, scope = 'job') {
  const u = jobDetailState();
  if (!INIT[kind]) return;
  if (!TASK_ONLY.has(kind) && scope === 'job' && (u.isNew || !u.job?.raw)) { u.error = phrase('Create the job first.'); jobPaint(u); return; }
  if (S.ui.overlay?.type === 'jobDetailPanel') closeOverlay();
  u.panel = kind; u.panelScope = scope; u.panelError = null; u.draft = INIT[kind](u, scope);
  openOverlay('jobDetailPanel', el);
  renderOverlay();
  void loadAux(u, kind);
  if (kind === 'runAs') focus('#job-run-as');
}
export function closePanel(u = jobDetailState(), {keepOverlay = false} = {}) {
  clearTimeout(searchTimer); searchRequest?.abort();
  u.panel = null; u.draft = null; u.panelError = null; u.scheduleDraft = undefined; u.scheduleError = null; u.descriptionDraft = undefined; u.tagsDraft = undefined;
  if (!keepOverlay && S.ui.overlay?.type === 'jobDetailPanel') { const opener = closeOverlay(); renderOverlay(); focus(opener); }
  jobPaint(u);
}
const rowsOf = (u, scope) => scope === 'task' ? u.taskDraft?.parameters : u.draft?.rows;
const withJob = async (u, fn) => { if (u.saving) return; u.saving = true; u.panelError = null; renderOverlay(); try { await fn(); } catch (error) { u.panelError = unavailable(error); } u.saving = false; if (u.panel) renderOverlay(); jobPaint(u); };

// ---- saving ----
const SAVE = {
  async runAs(u, d) {
    if (!d.selected) throw new Error(phrase('Select a user or service principal.'));
    await jobUpdate(u, {runAs: d.selected.id}, {done: phrase('Run as changed')});
  },
  async parameters(u, d) { await jobUpdate(u, {parameters: parameterDefs(d.rows)}, {done: phrase('Job parameters saved')}); },
  async tags(u, d) {
    const fresh = await jobTags.get(u.job.id), saved = await jobTags.put(u.job.id, d.rows, fresh.etag);
    u.tagRows = saved.tags.filter(t => !t.system); u.tagsEtag = saved.etag; await jobToBundle(u, null, phrase('Tags saved'));
  },
  async thresholds(u, d) {
    const t = thresholdsBody(d.rows);
    if (d.scope === 'task') { u.taskDraft.metricThresholds = t.rules.length || t.timeoutSeconds ? {rules: t.rules, ...(t.timeoutSeconds ? {timeoutSeconds: t.timeoutSeconds} : {})} : null; return; }
    await jobUpdate(u, {health: {rules: t.rules, ...(t.warning ? {durationWarningSeconds: t.warning} : {})}, timeoutSeconds: t.timeoutSeconds ?? 0}, {done: phrase('Metric thresholds saved')});
  },
  async notifications(u, d) {
    const body = notifyDraftBody(d);
    if (d.scope === 'task') { u.taskDraft.notifications = body; return; }
    await jobUpdate(u, {notifications: body ?? {}, emailNotifications: notifyEmailsBody(d.rows) ?? {}}, {done: phrase('Notifications saved')});
  },
  async advanced(u, d) { await jobUpdate(u, {maxConcurrentRuns: concurrencyBody(d.max), queue: {enabled: !!d.queue}}, {done: phrase('Advanced settings saved')}); },
  async compute(u, d) {
    if (d.kind === 'pool' && !d.poolId) throw new Error(phrase('Select a compute.'));
    await jobUpdate(u, {compute: d.kind === 'pool' ? {kind: 'pool', poolId: d.poolId} : {kind: 'serverless'}}, {done: phrase('Compute changed')});
  },
  async runSettings(u, d) {
    const enabled = d.tasks.filter(t => !t.disabled), chosen = enabled.filter(t => t.checked).map(t => t.id);
    if (!chosen.length) throw new Error(phrase('Choose at least one task to run.'));
    const fresh = await jobsApi.get(u.job.id);
    await jobsApi.run(fresh, {parameters: d.rows, onlyTasks: chosen.length === enabled.length ? undefined : chosen});
    u.tab = 'Runs'; toast(phrase('Run started'));
  },
  async git(u, d) { await jobUpdate(u, {gitSource: gitSourceBody(d)}, {done: phrase('Git settings saved')}); },
  async retries(u, d) { u.taskDraft.retries = retriesBody({max: d.max, minIntervalSeconds: d.interval, retryOnTimeout: d.onTimeout}); },
};
async function savePanel(then) {
  const u = jobDetailState(), kind = u.panel;
  if (!kind || !SAVE[kind]) return;
  await withJob(u, async () => {
    await SAVE[kind](u, u.draft);
    if (then) { closePanel(u, {keepOverlay: true}); openPanel(then, null); }
    else { closePanel(u); if (kind === 'runSettings') await jobRefreshRuns(u).catch(() => {}); }
  });
}
function searchPeople(u) {
  const d = u.draft;
  clearTimeout(searchTimer); searchRequest?.abort();
  const controller = searchRequest = new AbortController();
  d.searching = true; d.open = true; renderOverlay(); focus('#job-run-as');
  searchTimer = setTimeout(async () => {
    try { d.suggestions = (await permissionsApi.principals(d.query, controller.signal)).items.filter(p => p.kind === 'human'); }
    catch { if (controller.signal.aborted) return; d.suggestions = []; }
    if (controller.signal.aborted || u.draft !== d) return;
    d.searching = false; renderOverlay(); focus('#job-run-as');
  }, 200);
}

export const JC = {
  // Description and trigger keep their own forms (job-details.js); every panel is shown in the same modal.
  jobDetailPanel(el) {
    const kind = el.dataset.value;
    if (kind === 'description' || kind === 'schedule') {
      jobLegacyPanel(el);
      if (S.ui.overlay?.type !== 'jobDetailPanel') openOverlay('jobDetailPanel', el);
      renderOverlay();
      return;
    }
    return openPanel(kind, el, el.dataset.scope || 'job');
  },
  jobDetailClosePanel() { const u = jobDetailState(); if (u.panel && !u.saving) closePanel(u); },
  // Git settings (JOB-07): Remove takes gitSource out of the job; tasks from Git are refused by the server while it is missing.
  jobDetailGitRemove() { const u = jobDetailState(); if (u.panel !== 'git') return; return withJob(u, async () => { await jobUpdate(u, {gitSource: null}, {done: phrase('Git settings removed')}); closePanel(u); }); },
  jobDetailSaveThenNotify() { return savePanel('notifications'); },
  jobDetailRunAsPick(el) { const u = jobDetailState(), d = u.draft; if (!d) return; d.selected = {id: el.dataset.id, label: el.dataset.label}; d.query = el.dataset.label; d.open = false; renderOverlay(); },
  jobDetailThresholdAdd() { const u = jobDetailState(), d = u.draft; const next = METRICS.find(m => !d.rows.some(r => r.metric === m[0])); if (!next) return; d.rows.push({metric: next[0], warning: '', timeout: ''}); renderOverlay(); },
  jobDetailThresholdRemove(el) { const d = jobDetailState().draft; d.rows.splice(Number(el.dataset.index), 1); renderOverlay(); },
  jobDetailNotifyAdd() { const d = jobDetailState().draft; d.rows.push({dest: '', events: {onFailure: true}}); renderOverlay(); },
  jobDetailNotifyRemove(el) { const d = jobDetailState().draft; d.rows.splice(Number(el.dataset.index), 1); renderOverlay(); },
  // Key / Value rows of the dialogs (scope draft) and of the parameters of a task (scope task).
  jobDetailAddParameter(el) { const u = jobDetailState(), scope = el.dataset.scope, rows = rowsOf(u, scope); if (!rows || u.taskDraft?.readOnly && scope === 'task') return; rows.push({key: '', value: ''}); if (scope === 'task') jobPaint(u); else renderOverlay(); },
  jobDetailRemoveParameter(el) { const u = jobDetailState(), scope = el.dataset.scope, rows = rowsOf(u, scope), i = Number(el.dataset.index); if (!rows || !Number.isInteger(i) || !rows[i]) return; if (u.taskDraft?.readOnly && scope === 'task') return; rows.splice(i, 1); if (scope === 'task') jobPaint(u); else renderOverlay(); },
  // Run now with different settings, Run task, Disable task.
  jobDetailRunMenu(el) { const u = jobDetailState(); if (u.isNew) return; if (S.ui.overlay?.type === 'jobDetailRunMenu') { const opener = closeOverlay(); renderOverlay(); focus(opener); return; } openOverlay('jobDetailRunMenu', el); renderOverlay(); },
  jobDetailRunSettings(el) { const opener = closeOverlay(); openPanel('runSettings', el); if (S.ui.overlay) S.ui.overlay.opener = opener; },
  jobDetailRunNow() { const opener = closeOverlay(); renderOverlay(); focus(opener); return jobRunNow(); },
  async jobDetailRunTask() {
    const u = jobDetailState(), id = u.taskDraft?.existingId;
    if (!id || u.saving || !u.job?.raw) return;
    u.saving = true; jobPaint(u);
    try { const fresh = await jobsApi.get(u.job.id); await jobsApi.run(fresh, {onlyTasks: [id]}); u.tab = 'Runs'; u.error = null; toast(phrase('Run started for ') + id); await jobRefreshRuns(u); }
    catch (error) { u.error = error.status === 501 ? phrase('Running a single task is not available on the server yet.') : jobConflict(error); }
    u.saving = false; jobPaint(u);
  },
  async jobDetailToggleTask() {
    const u = jobDetailState(), id = u.taskDraft?.existingId;
    if (!id || u.saving) return;
    u.saving = true; u.taskError = null; jobPaint(u);
    try {
      const task = u.job.raw.tasks.find(t => t.id === id), disabling = !task.disabled;
      const tasks = u.job.raw.tasks.map(t => { if (t.id !== id) return t; const { disabled, ...rest } = t; return disabling ? {...rest, disabled: true} : rest; });
      await jobUpdate(u, {tasks}, {done: disabling ? phrase('Task disabled') : phrase('Task enabled')});
      const now = u.job.tasks.find(t => t.id === id); if (now && u.taskDraft) u.taskDraft.disabled = !!now.disabled;
    } catch (error) { u.taskError = jobConflict(error); }
    u.saving = false; jobPaint(u);
  },
  jobDetailTaskSearch() { const u = jobDetailState(); u.taskSearch = u.taskSearch === undefined ? '' : undefined; jobPaint(u); if (u.taskSearch !== undefined) focus('.job-detail-task-search input'); },
  jobDetailPermissions(el) { const u = jobDetailState(); if (u.isNew || !u.job?.id) return; return openObjectPermissions('job', u.job.id, u.job.name, el); },
  jobDetailRunsColumnsMenu() { const u = jobDetailState(); u.runsColumnsOpen = !u.runsColumnsOpen; jobPaint(u); },
  jobDetailRunsColumn(el) { const u = jobDetailState(); u.runColumns = toggle(u.runColumns, el.dataset.value); jobPaint(u); },
  // As in the reference: the run open in the job Runs tab turns the job execution details page, with path back to the job.
  jobDetailRunOpen(el) { const job = jobDetailState().job?.id; if (!el.dataset.id) return; location.hash = job ? '#/jobs-and-pipelines?id=' + encodeURIComponent(job) + '&run=' + encodeURIComponent(el.dataset.id) : '#/runs?id=' + encodeURIComponent(el.dataset.id); },
};
const toggle = (columns, key) => toggleColumn(columns || [...DEFAULT_RUN_COLUMNS], key);

export const JCI = {
  jobDetailDraft(el) {
    const u = jobDetailState(), d = u.draft, kind = u.panel, f = el.dataset.field, i = Number(el.dataset.index);
    if (!d) return;
    const repaint = el.dataset.repaint === '1';
    if (kind === 'thresholds') { if (d.rows[i]) { d.rows[i][f] = el.value; if (f === 'metric' && el.value !== 'RUN_DURATION_SECONDS') d.rows[i].timeout = ''; } }
    else if (kind === 'notifications') { if (f === 'dest' && d.rows[i]) d.rows[i].dest = el.value; else if (f === 'email' && d.rows[i]) d.rows[i].email = el.value; else if (f === 'event' && d.rows[i]) (d.rows[i].events ||= {})[el.dataset.event] = el.checked; else d[el.name] = el.checked; }
    else if (kind === 'runSettings') { if (f === 'runTask' && d.tasks[i]) d.tasks[i].checked = el.checked; }
    else d[f] = el.type === 'checkbox' ? el.checked : el.value;
    if (repaint) renderOverlay();
  },
  jobDetailRunAsQuery(el) { const u = jobDetailState(), d = u.draft; if (!d) return; d.query = el.value; d.selected = null; searchPeople(u); },
  jobDetailParameter(el) {
    const u = jobDetailState(), scope = el.dataset.scope, rows = rowsOf(u, scope), row = rows?.[Number(el.dataset.index)];
    if (!row || !['key', 'value'].includes(el.dataset.field) || (scope === 'task' && u.taskDraft?.readOnly)) return;
    row[el.dataset.field] = el.value;
  },
  jobDetailTaskQuery(el) { const u = jobDetailState(); u.taskSearch = el.value; jobPaint(u); focus('.job-detail-task-search input'); const input = document.querySelector('.job-detail-task-search input'); input?.setSelectionRange?.(el.value.length, el.value.length); },
};
export const JCS = {
  jobDetailSavePanel() { return savePanel(); },
};

