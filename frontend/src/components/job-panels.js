// Dialogs of the job page that edit the settings of a job or of one of its tasks (J-A, J-B, J-C): Change run as, Job parameters, Tags,
// Add metric thresholds, Edit notifications, Advanced settings, Swap compute, Run now with different settings and Edit retries.
// Pure renderers over ui.panel and ui.draft; src/actions/job-config.js owns the state. Notifications and metric thresholds are one piece each,
// used by the job and by its tasks (draft.scope).
import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {skeleton} from '../shell/skeletons.js';
import {keyValueRows} from './key-value-rows.js';
import {METRICS, NOTIFY_EVENTS, GIT_PROVIDERS, GIT_REFERENCES, EMAIL_DESTINATION} from '../services/job-bodies.js';
import {typeLabel} from '../services/notifications-bodies.js';

const txt = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const error = text => text ? `<p class="job-detail-error" role="alert">${esc(txt(text))}</p>` : '';
const field = (label, control, hint = '') => `<label class="job-detail-field"><span>${label}</span>${control}${hint ? `<small class="job-detail-note">${hint}</small>` : ''}</label>`;
const input = (name, value, extra = '') => `<input class="form-control" name="${name}" value="${esc(txt(value))}" data-in="jobDetailDraft" data-field="${name}" ${extra}>`;
const check = (name, checked, label, extra = '') => `<label class="job-detail-check"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''} data-in="jobDetailDraft" data-field="${name}" ${extra}><span>${label}</span></label>`;

// The card every dialog is made of: title, body, footer with Cancel and the main button (and optional extra buttons before it).
function card(title, body, {ui, submit = phrase('Save'), extra = '', intro = ''} = {}) {
  const busy = ui.saving ? 'disabled' : '';
  return `<form class="job-detail-card" data-submit="jobDetailSavePanel" aria-busy="${!!ui.saving}"><header><h2>${esc(title)}</h2></header>${intro ? `<p class="job-detail-note">${intro}</p>` : ''}${error(ui.panelError)}${body}<footer><button type="button" class="btn" data-a="jobDetailClosePanel" ${busy}>${phrase`Cancel`}</button>${extra}<button class="btn primary" type="submit" ${busy}>${esc(submit)}</button></footer></form>`;
}

function runAs(job, ui) {
  const d = ui.draft || {};
  const options = d.searching ? `<p role="status">${phrase`Searching…`}</p>` : (d.suggestions || []).length ? d.suggestions.map(p => `<button type="button" role="option" aria-selected="${d.selected?.id === p.id}" data-a="jobDetailRunAsPick" data-id="${esc(p.id)}" data-label="${esc(p.displayName || p.id)}">${esc(p.displayName || p.id)}</button>`).join('') : `<p role="status">${phrase`No matches`}</p>`;
  const body = `<div class="job-detail-field"><label for="job-run-as"><span>${phrase`Run as`}</span></label><div class="compute-permission-picker"><input id="job-run-as" type="search" role="combobox" aria-expanded="${!!d.open}" aria-autocomplete="list" autocomplete="off" placeholder="${phrase`Select a user or service principal`}" value="${esc(txt(d.query))}" data-in="jobDetailRunAsQuery" data-focus="job-run-as">${d.open ? `<div class="compute-permission-suggest" role="listbox" aria-label="${phrase`Run as options`}">${options}</div>` : ''}</div></div>`;
  return card(phrase('Change run as'), body, {ui});
}
const parameters = (job, ui) => card(phrase('Job parameters'), keyValueRows(ui.draft?.rows, 'draft', {disabled: ui.saving}), {ui, intro: phrase('Add job parameters that are automatically pushed down to tasks that take key/value-based parameters. The job parameters can also be referenced explicitly in individual tasks.')});
const tags = (job, ui) => `${card(phrase('Tags'), `${keyValueRows(ui.draft?.rows, 'draft', {disabled: ui.saving, valueLabel: phrase('Value (optional)'), addLabel: phrase('Add tag'), keyList: 'job-tag-keys'})}<datalist id="job-tag-keys">${(ui.draft?.keys || []).map(k => `<option value="${esc(k)}"></option>`).join('')}</datalist>`, {ui, submit: phrase('Confirm')})}`;

function thresholds(job, ui) {
  const d = ui.draft || {}, rows = d.rows || [], busy = ui.saving ? 'disabled' : '';
  const body = `<div class="job-detail-thresholds">${rows.map((row, index) => `<div class="job-detail-threshold"><label class="job-detail-field"><span>${phrase`Metric`}</span><select class="form-control" name="metric" aria-label="${phrase`Metric ${index + 1}`}" data-in="jobDetailDraft" data-field="metric" data-index="${index}" data-repaint="1">${row.metric ? '' : `<option value="" selected disabled>${phrase`Select a metric...`}</option>`}${METRICS.filter(m => m[0] === row.metric || !rows.some(r => r.metric === m[0])).map(([id, label]) => `<option value="${id}" ${id === row.metric ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label><label class="job-detail-field"><span>${phrase`Warning (${esc((METRICS.find(m => m[0] === row.metric) || [0, 0, 'seconds'])[2])})`}</span><input class="form-control" type="number" min="1" name="warning" aria-label="${phrase`Warning ${index + 1}`}" value="${esc(txt(row.warning))}" data-in="jobDetailDraft" data-field="warning" data-index="${index}"></label>${row.metric === 'RUN_DURATION_SECONDS' ? `<label class="job-detail-field"><span>${phrase`Timeout (seconds)`}</span><input class="form-control" type="number" min="1" name="timeout" aria-label="${phrase`Timeout ${index + 1}`}" value="${esc(txt(row.timeout))}" data-in="jobDetailDraft" data-field="timeout" data-index="${index}"></label>` : '<span></span>'}<button type="button" class="icon-btn" data-a="jobDetailThresholdRemove" data-index="${index}" aria-label="${phrase`Remove metric ${index + 1}`}" ${busy}>×</button></div>`).join('')}${rows.length < METRICS.length ? `<button type="button" class="text-link" data-a="jobDetailThresholdAdd" ${busy}>${phrase`Add metric`}</button>` : ''}</div>`;
  const extra = d.scope === 'job' ? `<button class="btn" type="button" data-a="jobDetailSaveThenNotify" ${busy}>${phrase`Save and edit notifications`}</button>` : '';
  return card(phrase('Metric thresholds'), body, {ui, extra, intro: d.scope === 'task' ? '' : `“${esc(txt(job?.name))}” job`});
}

function notifications(job, ui) {
  const d = ui.draft || {}, busy = ui.saving ? 'disabled' : '';
  if (d.status === 'loading' || d.status === undefined) return card(phrase('Job notifications'), skeleton(phrase('Loading destinations')), {ui});
  const destinations = d.destinations || [], emails = d.scope !== 'task';
  // "Email address" first, as in the reference product (job scope: the job's emailNotifications), then the system destinations the person can use.
  const emailOption = row => emails ? `<option value="${EMAIL_DESTINATION}" ${row.dest === EMAIL_DESTINATION ? 'selected' : ''}>${esc(t('jobs.notify.emailAddress'))}</option>` : '';
  const emailField = (row, index) => row.dest === EMAIL_DESTINATION ? `<input class="form-control" type="email" name="email" maxlength="254" required aria-label="${esc(t('jobs.notify.emailLabel', {n: index + 1}))}" value="${esc(txt(row.email))}" data-in="jobDetailDraft" data-field="email" data-index="${index}" data-focus="job-notify-email-${index}">` : '';
  const rows = (d.rows || []).map((row, index) => `<fieldset class="job-detail-notify-row"><legend class="sr-only">${phrase`Notification ${index + 1}`}</legend><div class="job-detail-notify-head"><span>${phrase`Destination`}</span><select class="form-control" name="dest" aria-label="${phrase`Destination ${index + 1}`}" data-in="jobDetailDraft" data-field="dest" data-index="${index}" data-repaint="1"><option value="">${phrase`Select a destination`}</option>${emailOption(row)}${destinations.map(item => `<option value="${esc(item.id)}" ${item.id === row.dest ? 'selected' : ''}>${esc(item.name)} · ${esc(typeLabel(item.type))}</option>`).join('')}${row.dest && row.dest !== EMAIL_DESTINATION && !destinations.some(item => item.id === row.dest) ? `<option value="${esc(row.dest)}" selected>${esc(row.dest)}</option>` : ''}</select>${emailField(row, index)}<button type="button" class="icon-btn" data-a="jobDetailNotifyRemove" data-index="${index}" aria-label="${phrase`Remove notification ${index + 1}`}" ${busy}>×</button></div><div class="job-detail-notify-events">${NOTIFY_EVENTS.map(([key, label]) => `<label class="job-detail-check"><input type="checkbox" name="${key}" ${row.events?.[key] ? 'checked' : ''} data-in="jobDetailDraft" data-field="event" data-event="${key}" data-index="${index}"><span>${label}</span></label>`).join('')}</div></fieldset>`).join('');
  const mute = d.scope === 'job' ? `<div class="job-detail-notify-mute">${check('noAlertForSkipped', d.noAlertForSkipped, phrase('Mute notifications for skipped runs'))}${check('noAlertForCanceled', d.noAlertForCanceled, phrase('Mute notifications for canceled runs'))}</div>` : `<div class="job-detail-notify-mute">${check('alertOnLastAttempt', d.alertOnLastAttempt, phrase('Notify only after the last retry'))}</div>`;
  const empty = (d.rows || []).length ? '' : `<p><strong>${phrase`No notifications set for this job`}</strong></p><p class="job-detail-note">${phrase`You can send notifications to email addresses or system destinations like Slack, webhooks...`}</p>`;
  const body = `${empty}${rows}<button type="button" class="text-link" data-a="jobDetailNotifyAdd" ${busy || !destinations.length && !emails ? 'disabled' : ''}>${phrase`Add notification`}</button>${mute}`;
  return card(d.scope === 'task' ? phrase('Notifications') : phrase('Job notifications'), body, {ui});
}

function advanced(job, ui) {
  const d = ui.draft || {};
  const body = `<div class="job-detail-fields">${field(phrase('Maximum concurrent runs'), input('max', d.max, 'type="number" min="1" max="1000" required'))}</div>${check('queue', d.queue, phrase('Queue'))}`;
  return card(phrase('Advanced settings'), body, {ui});
}

function compute(job, ui) {
  const d = ui.draft || {}, pools = d.pools || [];
  const body = `<div class="job-detail-radios" role="radiogroup" aria-label="${phrase`Compute`}"><label class="job-detail-check"><input type="radio" name="kind" value="serverless" ${d.kind !== 'pool' ? 'checked' : ''} data-in="jobDetailDraft" data-field="kind" data-repaint="1"><span>${phrase`Serverless`}</span></label><label class="job-detail-check"><input type="radio" name="kind" value="pool" ${d.kind === 'pool' ? 'checked' : ''} data-in="jobDetailDraft" data-field="kind" data-repaint="1" ${d.status === 'loading' || !pools.length ? 'disabled' : ''}><span>${phrase`SQL warehouse compute`}</span></label></div>${d.kind === 'pool' ? field(phrase('Compute'), `<select class="form-control" name="poolId" data-in="jobDetailDraft" data-field="poolId" required><option value="" ${d.poolId ? '' : 'selected'} disabled>${phrase`Select a compute`}</option>${pools.map(p => `<option value="${esc(p.id)}" ${p.id === d.poolId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`) : ''}${d.status === 'loading' ? `<p class="job-detail-note" role="status">${phrase`Loading compute…`}</p>` : ''}`;
  return card(phrase('Swap compute'), body, {ui, submit: phrase('Confirm')});
}

function runSettings(job, ui) {
  const d = ui.draft || {};
  const body = `<h3>${phrase`Job parameters`}</h3>${(d.rows || []).length ? keyValueRows(d.rows, 'draft', {disabled: ui.saving, addLabel: phrase('Add parameter')}) : keyValueRows([], 'draft', {disabled: ui.saving, addLabel: phrase('Add parameter')})}<h3>${phrase`Tasks`}</h3><div class="job-detail-run-tasks">${(d.tasks || []).map((t, index) => `<label class="job-detail-check"><input type="checkbox" name="task${index}" ${t.checked ? 'checked' : ''} ${t.disabled ? 'disabled' : ''} data-in="jobDetailDraft" data-field="runTask" data-index="${index}"><span>${esc(t.name)}${t.disabled ? ` <small>${phrase`(disabled)`}</small>` : ''}</span></label>`).join('')}</div>`;
  return card(phrase('Run now with different settings'), body, {ui, submit: phrase('Run now')});
}

function retries(job, ui) {
  const d = ui.draft || {};
  const body = `<div class="job-detail-fields">${field(phrase('Retries'), input('max', d.max, 'type="number" min="-1" max="100" required'))}${field(phrase('Minimum interval between retries (seconds)'), input('interval', d.interval, 'type="number" min="0" max="86400"'))}</div>${check('onTimeout', d.onTimeout, phrase('Retry on timeout'))}`;
  return card(phrase('Retries'), body, {ui, submit: phrase('Confirm')});
}

// Git settings (JOB-07): where the job's code comes from. Tasks with the source Git provider fetch it at the start of each run (one commit per run).
function git(job, ui) {
  const d = ui.draft || {}, saved = !!job.raw?.config?.gitSource;
  const select = (name, value, options) => `<select class="form-control" name="${name}" data-in="jobDetailDraft" data-field="${name}"${name === 'refKind' ? ' data-repaint="1"' : ''} required>${options.map(([id, label]) => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  const body = `<div class="job-detail-fields">${field(esc(t('jobs.gitProvider')), select('provider', d.provider, GIT_PROVIDERS))}${field(esc(t('jobs.gitUrl')), input('url', d.url, `type="url" required placeholder="${esc(t('jobs.gitUrlHint'))}"`))}${field(esc(t('jobs.gitReference')), select('refKind', d.refKind, GIT_REFERENCES.map(kind => [kind, t('jobs.gitRef.' + kind)])))}${field(esc(t('jobs.gitRef.' + (GIT_REFERENCES.includes(d.refKind) ? d.refKind : 'branch'))), input('refValue', d.refValue, 'required'))}</div><p class="job-detail-note">${esc(t('jobs.gitNote'))}</p>`;
  return card(t('jobs.gitTitle'), body, {ui, submit: phrase('Confirm'), extra: saved ? `<button type="button" class="btn" data-a="jobDetailGitRemove" ${ui.saving ? 'disabled' : ''}>${esc(t('jobs.gitRemove'))}</button>` : ''});
}
const PANELS = {runAs, parameters, tags, thresholds, notifications, advanced, compute, runSettings, retries, git};
export const isConfigPanel = kind => Object.hasOwn(PANELS, kind);
export const renderConfigPanel = (job, ui) => PANELS[ui.panel](job, ui);
