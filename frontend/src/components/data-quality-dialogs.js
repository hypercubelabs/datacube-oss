// The one piece with every Data Quality Monitoring dialog: table, schema, catalog and job (plus Create monitor, Add slices and
// Review incident). One overlay, type "dqDialog", with o.view choosing the screen. State and actions: actions/data-quality.js.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {treeRow, treeLeaf} from './tree-column.js';
import {learnMore, pill, statePill, dqIcon} from './data-quality-views.js';
import {GRANULARITIES, PROFILE_TYPES, MAX_SLICES, MAX_BATCH, validateSchemaDraft, parseCron} from '../services/data-quality-api.js';

const ANOMALY_TEXT = phrase("Automatically monitor freshness and completeness of all tables. Our intelligent scanning adapts to each table's update schedule to stay efficient and keep insights current.");
const PROFILING_TEXT = phrase('Create detailed profiles for column and row-level metrics. Dashboards provide visibility into quality trends over time.');
const stateOf = statePill;
const err = o => o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : '';
const sw = (on, action, label, extra = '', busy = false) => `<span class="settings-switch-wrap"><button type="button" class="settings-switch" role="switch" aria-label="${esc(label)}" aria-checked="${on}" data-a="${action}" ${extra} ${busy ? 'disabled' : ''}><span class="settings-switch-handle"></span></button></span>`;
const frame = (title, o, body, {back = null, menu = false, wide = false} = {}) => `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog dq-dialog${wide ? ' dq-wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header>${back ? `<button type="button" class="icon-btn" data-a="dqBack" aria-label="${phrase`Back`}" ${o.saving ? 'disabled' : ''}>${dqIcon.back}</button>` : ''}<h2>${esc(title)}</h2>${menu ? `<span class="catalog-ai-menu-wrap"><button type="button" class="icon-btn" data-a="dqMenu" aria-haspopup="menu" aria-expanded="${!!o.menuOpen}" aria-label="${phrase`More options`}">${ic('more')}</button>${o.menuOpen ? `<div class="catalog-ai-menu popover" role="menu"><a class="menu-item" role="menuitem" href="https://datacube.hypercubelabs.xyz/docs/features/data-quality/" target="_blank" rel="noreferrer">${phrase`View documentation`}</a><button type="button" class="menu-item" role="menuitem" data-a="dqCopyJson">${phrase`Copy configuration as JSON`}</button></div>` : ''}</span>` : ''}<span class="spacer"></span><button type="button" class="icon-btn" data-a="dqClose" aria-label="${phrase`Close`}" ${o.saving ? 'disabled' : ''}>${ic('close')}</button></header>${body}</section></div>`;
const footer = (o, ok, {disabled = false, cancel = 'dqClose', note = ''} = {}) => `<footer>${note ? `<span class="dq-note">${note}</span><span class="spacer"></span>` : ''}<button class="btn" type="button" data-a="${cancel}" ${o.saving ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving || disabled ? 'disabled' : ''}>${o.saving ? phrase('Saving…') : ok}</button></footer>`;
const loading = `<p class="catalog-form-help" role="status">${phrase`Loading…`}</p>`;
const input = (label, path, value, extra = '') => `<label class="dq-field"><span>${label}</span><input data-in="dqField" data-path="${path}" value="${esc(value)}" autocomplete="off" ${extra}></label>`;
const select = (label, path, value, options, extra = '') => `<label class="dq-field"><span>${label}</span><select data-in="dqField" data-path="${path}" data-render="1" ${extra}>${options.map(([v, t]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;

// ---- Table: two cards ----
function tableView(o) {
  if (o.status === 'loading') return frame(phrase('Data Quality Monitoring'), o, `<div class="dq-body">${loading}</div>`);
  const anomaly = !!o.schemaMon?.enabled, profiling = !!o.monitor;
  const card = (title, on, text, action, button) => `<section class="dq-option"><header><h3>${title}</h3>${stateOf(on)}</header><p>${text} ${learnMore}</p><button type="button" class="btn" data-a="${action}">${button}</button></section>`;
  return frame(phrase('Data Quality Monitoring'), o, `<div class="dq-body">${err(o)}${card(phrase('Anomaly detection'), anomaly, ANOMALY_TEXT, 'dqToSchema', phrase('Configure for schema'))}${card(phrase('Data profiling'), profiling, PROFILING_TEXT, 'dqToCreate', phrase('Configure'))}</div><footer><button class="btn" type="button" data-a="dqClose">${phrase`Close`}</button></footer>`);
}

// ---- Schema ----
function recipients(o) {
  const d = o.draft;
  if (!d.alertsEnabled) return '';
  const chips = d.recipients.map((r, i) => `<span class="notify-chip"><span>${esc(r.name)}${r.kind === 'destination' ? phrase(' (destination)') : ''}</span><button type="button" class="notify-chip-x" data-a="dqRecipientRemove" data-index="${i}" aria-label="${phrase`Remove ${esc(r.name)}`}">×</button></span>`).join('');
  const results = (o.recResults || []).filter(r => !d.recipients.some(x => x.kind === r.kind && x.id === r.id));
  return `${chips ? `<div class="notify-chips">${chips}</div>` : ''}<label class="dq-field"><span class="sr-only">${phrase`Search for users or destinations`}</span><input type="search" data-in="dqRecipientQuery" data-focus="dq-recipient" placeholder="${phrase`Search for users or destinations`}" aria-label="${phrase`Search for users or destinations`}" value="${esc(o.recQuery || '')}" autocomplete="off"></label>${o.recQuery && !results.length ? `<p class="catalog-form-help" role="status">${o.recSearching ? phrase('Searching…') : phrase('No users or destinations found')}</p>` : ''}${results.length ? `<ul class="dq-results" role="listbox" aria-label="${phrase`Recipients`}">${results.slice(0, 8).map(r => `<li><button type="button" class="menu-item" role="option" data-a="dqRecipientAdd" data-kind="${r.kind}" data-id="${esc(r.id)}">${esc(r.name)}${r.kind === 'destination' ? ` <small>${phrase`destination`}</small>` : ''}</button></li>`).join('')}</ul>` : ''}${d.recipients.length ? '' : `<div class="form-error" role="alert">${phrase`Add at least one recipient or disable alerts.`}</div>`}`;
}
function schemaView(o) {
  const title = phrase('Data Quality Monitoring');
  if (o.status === 'loading') return frame(title, o, `<div class="dq-body">${loading}</div>`, {back: o.canBack});
  const d = o.draft, problem = validateSchemaDraft(d), slices = d.slices;
  const sliceBox = `<div class="dq-sub"><h4><span class="dq-hook" aria-hidden="true">↳</span> ${phrase`Monitor by slice`} <span class="dq-beta">${phrase`Beta`}</span></h4><p>${phrase`Anomalies are detected for each value of the columns you slice by. Tables without the column are monitored whole, as are tables where the column has more than ${50} distinct values.`}</p>${slices.length ? `<p class="dq-slices">${slices.map(c => `<code>${esc(c)}</code>`).join(' ')} <button type="button" class="btn catalog-mini-btn" data-a="dqSlicesOpen">${phrase`Edit`}</button></p>` : `<button type="button" class="btn catalog-mini-btn" data-a="dqSlicesOpen">${phrase`+ Add slices`}</button>`}</div>`;
  const alerts = `<hr class="dq-rule"><header class="dq-card-head"><h3>${dqIcon.bell} ${phrase`Alerts`}</h3>${sw(d.alertsEnabled, 'dqToggle', phrase('Alerts'), 'data-path="draft.alertsEnabled"', o.saving)}</header><p>${phrase`Receive alerts when an unhealthy table is detected in this schema.`}</p>${recipients(o)}`;
  const body = `<div class="dq-body">${err(o)}<section class="dq-option dq-schema-card"><header class="dq-card-head"><h3>${dqIcon.sparkle} ${phrase`Anomaly detection`}</h3>${sw(d.anomalyDetection, 'dqToggle', phrase('Anomaly detection'), 'data-path="draft.anomalyDetection"', o.saving)}</header><p>${ANOMALY_TEXT} ${learnMore}</p>${d.anomalyDetection ? sliceBox + alerts : ''}</section></div>`;
  return frame(title, o, `<form data-submit="dqSave">${body}${footer(o, phrase('Save'), {disabled: !!problem && d.anomalyDetection})}</form>`, {back: o.canBack});
}
function confirmOff(o) {
  return frame(phrase('Disable Data Quality Monitoring'), o, `<form data-submit="dqConfirmOff"><div class="dq-body">${err(o)}<p>${phrase`Disabling anomaly detection for`} <strong>${esc(o.catalog)}.${esc(o.schema)}</strong> ${phrase`deletes its monitoring job and all of its results. This cannot be undone.`}</p></div><footer><button class="btn" type="button" data-a="dqBackToSchema" ${o.saving ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving ? 'disabled' : ''}>${o.saving ? phrase('Deleting…') : phrase('Delete results and disable')}</button></footer></form>`);
}

// ---- Add slices ----
const typeGlyph = type => { const t = String(type || '').toLowerCase(); return `<span class="dq-type" title="${esc(type)}" aria-hidden="true">${/int|long|double|float|decimal|number|short|byte/.test(t) ? '#' : /timestamp|date/.test(t) ? '◷' : /bool/.test(t) ? '✓' : /string|char|text/.test(t) ? 'A' : '▤'}</span>`; };
function slices(o) {
  const t = o.tree || {status: 'loading'}, sel = o.sliceDraft, group = o.groupOpen || new Set();
  const chevron = (action, name, open, label, extra = '') => `<button type="button" class="tree-chevron" data-a="${action}" ${extra} data-name="${esc(name)}" aria-expanded="${open}" aria-label="${open ? phrase('Collapse') : phrase('Expand')} ${esc(label)}">${ic('chevron')}</button>`;
  let body;
  if (t.status === 'loading') body = loading;
  else if (t.status === 'error') body = `<div class="form-error" role="alert">${esc(t.error)}</div><button type="button" class="btn" data-a="dqSlicesOpen">${phrase`Try again`}</button>`;
  else {
    const tables = t.tables.map(tb => {
      const open = o.treeOpen.has(tb.name);
      const cols = !open ? '' : tb.columns === undefined ? `<div class="catalog-tree-row" style="--level:4"><span class="catalog-form-help">${phrase`Loading…`}</span></div>` : tb.error ? `<div class="form-error" role="alert">${esc(tb.error)}</div>` : tb.columns.map(c => treeRow({level: 4, name: c.name, actions: '', toggle: treeLeaf, link: `<label class="dq-check-label"><input type="checkbox" data-in="dqSlice" data-column="${esc(c.name)}" ${sel.has(c.name) ? 'checked' : ''} ${!sel.has(c.name) && sel.size >= MAX_SLICES ? 'disabled' : ''}>${typeGlyph(c.type)}<span>${esc(c.name)}</span></label>`})).join('');
      return `<li role="none">${treeRow({level: 3, name: tb.name, actions: '', toggle: chevron('dqTreeToggle', tb.name, open, tb.name), link: `<span class="dq-node">${dqIcon.table}<span>${esc(tb.name)}</span></span>`})}${cols}</li>`;
    }).join('');
    const fns = t.functions || [], tablesOpen = group.has('tables'), fnsOpen = group.has('functions');
    body = `<ul class="dq-tree" role="tree" aria-label="${phrase`Schema tables`}">${treeRow({level: 1, name: o.schema, actions: '', toggle: treeLeaf, link: `<span class="dq-node">${dqIcon.schema}<span>${esc(o.schema)}</span></span>`})}${treeRow({level: 2, name: 'Tables', actions: '', toggle: chevron('dqGroupToggle', 'tables', tablesOpen, phrase('Tables')), link: `<span>${phrase`Tables (${t.tables.length})`}</span>`})}${tablesOpen ? tables : ''}${treeRow({level: 2, name: 'Functions', actions: '', toggle: chevron('dqGroupToggle', 'functions', fnsOpen, 'Functions'), link: `<span>Functions (${fns.length})</span>`})}${fnsOpen ? fns.map(n => treeRow({level: 3, name: n, actions: '', toggle: treeLeaf, link: `<span class="dq-node">${dqIcon.fn}<span>${esc(n)}</span></span>`})).join('') : ''}</ul>`;
  }
  return frame(phrase('Add slices'), o, `<form data-submit="dqSlicesSave"><div class="dq-body"><p>${phrase`Each column is matched by name across the schema — e.g. slicing by`} <strong>${phrase`region`}</strong> ${phrase`monitors every table with a region column, tracking each region value separately.`}</p>${body}</div><footer><button class="btn" type="button" data-a="dqBackToSchema">${phrase`Cancel`}</button><button class="btn primary" type="submit">${phrase`Save slices`}</button></footer></form>`, {back: true});
}

// ---- Catalog ----
function catalogView(o) {
  if (o.status === 'loading') return frame(phrase('Data Quality Monitoring'), o, `<div class="dq-body">${loading}</div>`);
  const items = o.schemas, free = items.filter(s => !s.enabled && s.manageable), all = free.length && free.every(s => o.selected.has(s.name));
  const rows = items.map(s => treeRow({level: 2, name: s.name, actions: '', toggle: treeLeaf, link: `<label class="dq-check-label"><input type="checkbox" data-in="dqSchemaPick" data-name="${esc(s.name)}" ${s.enabled || o.selected.has(s.name) ? 'checked' : ''} ${s.enabled || !s.manageable || (!o.selected.has(s.name) && o.selected.size >= MAX_BATCH) ? 'disabled' : ''}><span>${esc(s.name)}</span>${s.enabled ? ' ' + stateOf(true) : ''}</label>`})).join('');
  return frame(phrase('Data Quality Monitoring'), o, `<form data-submit="dqSaveCatalog"><div class="dq-body">${err(o)}<section class="dq-option"><header><h3>${phrase`Anomaly detection`}</h3></header><p>${ANOMALY_TEXT} ${learnMore}</p></section><p><strong>${esc(o.catalog)}</strong></p><p class="catalog-form-help">${phrase`Include current schemas that you can manage`}</p><ul class="dq-tree" role="tree" aria-label="${phrase`Schemas available to monitor`}">${treeRow({level: 1, name: 'Schemas', actions: '', toggle: treeLeaf, link: `<label class="dq-check-label"><input type="checkbox" data-in="dqSchemaAll" ${all ? 'checked' : ''} ${free.length ? '' : 'disabled'}><span>${phrase`Schemas available to monitor (${items.length})`}</span></label>`})}${rows}</ul><p class="catalog-form-help">${phrase`Only showing schemas based on your privileges. Up to ${MAX_BATCH} schemas at a time; schemas created later are not included.`}</p></div>${footer(o, phrase('Save'), {disabled: !o.selected.size})}</form>`);
}

// ---- Job ----
function jobView(o) {
  if (o.status === 'loading') return frame(phrase('Data Quality Monitoring'), o, `<div class="dq-body">${loading}</div>`);
  if (o.status === 'error') return frame(phrase('Data Quality Monitoring'), o, `<div class="dq-body">${err(o)}</div><footer><button class="btn" type="button" data-a="dqClose">${phrase`Close`}</button></footer>`);
  if (!o.groups.length) return frame(phrase('Data Quality Monitoring'), o, `<div class="dq-body"><p class="catalog-empty" role="status">${phrase`This job has not written any table yet, so there is nothing to monitor.`}</p></div><footer><button class="btn" type="button" data-a="dqClose">${phrase`Close`}</button></footer>`);
  const rows = o.groups.map(g => `<li class="dq-job-row"><label class="dq-check-label"><input type="checkbox" data-in="dqJobPick" data-key="${esc(g.key)}" ${g.enabled || o.selected.has(g.key) ? 'checked' : ''} ${g.enabled || !g.manageable ? 'disabled' : ''}><span>${esc(g.key)}</span></label> ${g.enabled ? stateOf(true) : !g.manageable ? `<small class="catalog-table-muted">${phrase`You cannot manage this schema`}</small>` : ''}<div class="catalog-table-muted dq-job-tables">${g.tables.map(esc).join(', ')}</div></li>`).join('');
  return frame(phrase('Data Quality Monitoring'), o, `<form data-submit="dqSaveJob"><div class="dq-body">${err(o)}<p>${phrase`Monitor the schemas of the tables this job writes. ${learnMore}`}</p><ul class="dq-job">${rows}</ul></div>${footer(o, phrase('Save'), {disabled: !o.selected.size})}</form>`);
}

// ---- Review incident ----
function review(o) {
  return frame(phrase('Review incident'), o, `<div class="dq-body">${err(o)}<p><strong>${esc(o.tableName)}</strong></p><p><strong>${phrase`Assign to me`}</strong> ${phrase`keeps the table Unhealthy and assigns the incident to you for 7 days.`}</p><p><strong>${phrase`Not an issue`}</strong> ${phrase`marks the table Healthy for 7 days with the resolution “Not an issue”.`}</p></div><footer><button class="btn" type="button" data-a="dqClose" ${o.saving ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn" type="button" data-a="dqAssign" ${o.saving ? 'disabled' : ''}>${phrase`Assign to me`}</button><button class="btn primary" type="button" data-a="dqDismiss" ${o.saving ? 'disabled' : ''}>${phrase`Not an issue`}</button></footer>`);
}
function alertsList(o) {
  if (o.status === 'loading') return frame(phrase('Manage alerts'), o, `<div class="dq-body">${loading}</div>`);
  const rows = o.items.map(s => `<li class="dq-job-row"><span>${esc(s.catalog)}.${esc(s.schema)}</span> <button type="button" class="btn catalog-mini-btn" data-a="dqOpen" data-view="schema" data-id="${esc(s.catalog)}.${esc(s.schema)}">${phrase`Edit`}</button></li>`).join('');
  return frame(phrase('Manage alerts'), o, `<div class="dq-body">${err(o)}${rows ? `<ul class="dq-job">${rows}</ul>` : `<p class="catalog-empty" role="status">${phrase`No schema is monitored yet.`}</p>`}</div><footer><button class="btn" type="button" data-a="dqClose">${phrase`Close`}</button></footer>`);
}

// ---- Create monitor ----
const DAYS = [phrase('Sunday'), phrase('Monday'), phrase('Tuesday'), phrase('Wednesday'), phrase('Thursday'), phrase('Friday'), phrase('Saturday')];
const TZ = [['UTC', '(UTC+00:00) UTC'], ['America/Sao_Paulo', '(UTC-03:00) America/Sao_Paulo'], ['America/New_York', '(UTC-05:00) America/New_York'], ['Europe/London', '(UTC+00:00) Europe/London'], ['Europe/Berlin', '(UTC+01:00) Europe/Berlin']];
const listbox = (id, open, items, picked, action) => open ? `<ul class="dq-list" role="listbox" id="${id}">${items.map(([v, t, h]) => `<li role="option" aria-selected="${picked === v}"><button type="button" class="menu-item" data-a="${action}" data-value="${esc(v)}"><strong>${esc(t)}</strong>${h ? `<small>${esc(h)}</small>` : ''}</button></li>`).join('')}</ul>` : '';
const split = (side, main) => `<div class="dq-split"><div class="dq-side">${side}</div><div class="dq-main">${main}</div></div>`;
function createView(o) {
  if (o.status === 'loading') return frame(phrase('Create monitor'), o, `<div class="dq-body">${loading}</div>`, {back: true});
  const d = o.mdraft, ts = d.profileType === 'time_series', inf = d.profileType === 'inference', cols = o.columns || [];
  const colOptions = (filter, blank) => [['', blank], ...cols.filter(c => !filter || filter.test(c.type)).map(c => [c.name, `${c.name} (${c.type})`])];
  const pickedType = PROFILE_TYPES.find(([v]) => v === d.profileType);
  const typeField = `<div class="dq-field dq-dropdown"><span id="dq-type-label">${phrase`Profile type`}</span><button type="button" class="btn dq-select" data-a="dqTypeMenu" aria-haspopup="listbox" aria-expanded="${!!o.typeOpen}" aria-labelledby="dq-type-label"><span class="${pickedType ? '' : 'dq-placeholder'}">${pickedType ? esc(pickedType[1]) : phrase('Select type')}</span>${ic('chevron')}</button>${listbox('dq-type-list', o.typeOpen, PROFILE_TYPES, d.profileType, 'dqTypePick')}</div>`;
  const granLabel = d.granularities.length ? GRANULARITIES.filter(([v]) => d.granularities.includes(v)).map(([, t]) => t).join(', ') : '';
  const grans = `<div class="dq-field dq-dropdown"><span id="dq-gran-label">${phrase`Metric granularities`}</span><button type="button" class="btn dq-select" data-a="dqGranMenu" aria-haspopup="listbox" aria-expanded="${!!o.granOpen}" aria-labelledby="dq-gran-label"><span class="${granLabel ? '' : 'dq-placeholder'}">${granLabel ? esc(granLabel) : phrase('Select granularities')}</span>${ic('chevron')}</button>${o.granOpen ? `<ul class="dq-list" role="listbox" aria-multiselectable="true">${GRANULARITIES.map(([v, t]) => `<li role="option" aria-selected="${d.granularities.includes(v)}"><label class="dq-check-label menu-item"><input type="checkbox" data-in="dqToggle" data-path="mdraft.granularities" data-value="${v}" ${d.granularities.includes(v) ? 'checked' : ''}><span>${t}</span></label></li>`).join('')}</ul>` : ''}</div>`;
  const tsBlock = (ts || inf) ? `<div class="dq-pair">${grans}${select(phrase('Timestamp column'), 'mdraft.timestampColumn', d.timestampColumn, colOptions(/timestamp|date/i, phrase('Select a column')))}</div>` : '';
  const inference = inf ? `${select(phrase('Problem type'), 'mdraft.inference.problemType', d.inference.problemType, [['classification', phrase('Classification')], ['regression', phrase('Regression')]])}${select(phrase('Prediction column'), 'mdraft.inference.predictionColumn', d.inference.predictionColumn, colOptions(null, phrase('Select a column')))}${select(phrase('Label column (optional)'), 'mdraft.inference.labelColumn', d.inference.labelColumn, colOptions(null, phrase('None')))}${select(phrase('Model ID column'), 'mdraft.inference.modelIdColumn', d.inference.modelIdColumn, colOptions(null, phrase('Select a column')))}` : '';
  const cdf = ts && o.cdfWarning === true ? `<div class="catalog-form-alert" role="status">${phrase`Warning: Change data feed (CDF) is not enabled for this table. For efficient execution, enable CDF so monitoring can incrementally process the data.`}</div>` : '';
  const s = d.schedule, cron = parseCron(s.cron) || {every: 'day', hours: 0, minutes: 0, weekday: 1, monthday: 1};
  const sched = `<div class="dq-radios"><label class="dq-radio"><input type="radio" name="dq-sched" data-in="dqField" data-path="mdraft.schedule.mode" data-render="1" value="scheduled" ${s.mode === 'scheduled' ? 'checked' : ''}><span>${phrase`Refresh on schedule`}</span></label><label class="dq-radio"><input type="radio" name="dq-sched" data-in="dqField" data-path="mdraft.schedule.mode" data-render="1" value="manual" ${s.mode === 'manual' ? 'checked' : ''}><span>${phrase`Refresh manually`}</span></label></div>${s.mode === 'scheduled' ? `<div class="dq-inline">${select(phrase('Every'), 'sched.every', cron.every, [['day', phrase('Day')], ['week', phrase('Week')], ['month', phrase('Month')]])}${cron.every === 'week' ? select(phrase('On'), 'sched.weekday', String(cron.weekday), DAYS.map((n, i) => [String(i), n])) : ''}${cron.every === 'month' ? input(phrase('Day of month'), 'sched.monthday', cron.monthday, 'inputmode="numeric"') : ''}${input(phrase('Hours'), 'sched.hours', cron.hours, 'inputmode="numeric"')}${input(phrase('Minutes'), 'sched.minutes', cron.minutes, 'inputmode="numeric"')}</div><button type="button" class="text-link" data-a="dqToggleCron">${phrase`${o.showCron ? phrase('Hide') : phrase('Show')} cron syntax`}</button>${o.showCron ? input(phrase('Cron expression'), 'mdraft.schedule.cron', s.cron) : ''}${select(phrase('Schedule timezone'), 'mdraft.schedule.timezone', s.timezone, TZ)}` : ''}`;
  const emails = `<table class="dq-table"><thead><tr><th scope="col">${phrase`Email`}</th><th scope="col">${phrase`Failures`}</th><th scope="col"></th></tr></thead><tbody>${d.notifications.onFailure.map((m, i) => `<tr><td><input data-in="dqField" data-path="mdraft.notifications.onFailure.${i}" value="${esc(m)}" aria-label="${phrase`Email ${i + 1}`}" type="email"></td><td><input type="checkbox" checked disabled aria-label="${phrase`Failures`}"></td><td><button type="button" class="icon-btn" data-a="dqListRemove" data-path="mdraft.notifications.onFailure" data-index="${i}" aria-label="${phrase`Remove ${esc(m)}`}">${ic('Trash')}</button></td></tr>`).join('')}</tbody></table><button type="button" class="text-link" data-a="dqListAdd" data-path="mdraft.notifications.onFailure" data-blank="">${phrase`Add email`}</button>`;
  const exprs = d.slicingExpressions.map((m, i) => `<div class="dq-inline"><input data-in="dqField" data-path="mdraft.slicingExpressions.${i}" value="${esc(m)}" aria-label="${phrase`Slicing expression ${i + 1}`}"><button type="button" class="icon-btn" data-a="dqListRemove" data-path="mdraft.slicingExpressions" data-index="${i}" aria-label="${phrase`Remove expression ${i + 1}`}">${ic('Trash')}</button></div>`).join('');
  const metrics = d.customMetrics.map((c, i) => { const p = `mdraft.customMetrics.${i}`; return `<fieldset class="dq-metric"><legend>${phrase`Custom metric ${i + 1}`}</legend><button type="button" class="icon-btn" data-a="dqListRemove" data-path="mdraft.customMetrics" data-index="${i}" aria-label="${phrase`Remove custom metric ${i + 1}`}">${ic('Trash')}</button>${input(phrase('Name'), p + '.name', c.name)}${select(phrase('Type'), p + '.type', c.type, [['aggregate', phrase('Aggregate')], ['derived', phrase('Derived')], ['drift', phrase('Drift')]])}${input(phrase('Input columns'), p + '.inputColumns', c.inputColumns.join(', '), 'data-split="1"')}${input(phrase('Output type'), p + '.outputType', c.outputType, `placeholder="${phrase`Spark data type of the metric`}"`)}${input(phrase('Definition'), p + '.definition', c.definition, 'placeholder="SQL expression with jinja variables for columns. For example: avg(log(`{{input_column}}`))"')}</fieldset>`; }).join('');
  const chips = [phrase`Schedule: ${s.mode === 'scheduled' ? (cron.every === 'day' ? phrase('Daily') : cron.every === 'week' ? phrase('Weekly') : phrase('Monthly')) : phrase('Manually')}`, phrase('Notifications: Failures'), phrase`Metrics schema: ${d.metricsSchema}`, phrase`Assets directory: ${d.assetsDirectory}`];
  const advMain = o.advanced
    ? `<h4>${phrase`Schedule`}</h4>${sched}<h4>${phrase`Notifications`}</h4>${emails}<h4>${phrase`Metrics`}</h4>${input(phrase('Metric tables schema name'), 'mdraft.metricsSchema', d.metricsSchema)}<small class="catalog-table-muted">${phrase`Location for tables generated by Warehouse Monitoring.`}</small>${input(phrase('Assets directory'), 'mdraft.assetsDirectory', d.assetsDirectory)}<small class="catalog-table-muted">${phrase`Location of generated assets, including monitoring dashboard.`}</small>${input(phrase('Unity catalog baseline table name (optional)'), 'mdraft.baselineTable', d.baselineTable)}<h5>${phrase`Metric slicing expressions (optional)`}</h5>${exprs}<button type="button" class="text-link" data-a="dqListAdd" data-path="mdraft.slicingExpressions" data-blank="">${phrase`Add expression`}</button><h5>${phrase`Custom metrics (optional)`}</h5>${metrics}<button type="button" class="text-link" data-a="dqListAdd" data-path="mdraft.customMetrics" data-blank="metric">${phrase`Add custom metric`}</button>`
    : `<p class="catalog-table-muted">${phrase`Optionally add custom metrics, slicing expressions, or change the default configuration`}</p><div class="dq-chips">${chips.map(c => `<span class="dq-chip">${esc(c)}</span>`).join('')}</div>`;
  const editing = !!o.monitor;
  const notice = `<div class="catalog-form-alert dq-info" role="note">${dqIcon.info}<span>${phrase`Create a monitor to capture profile and drift metrics for ${esc(o.tableName)}. ${learnMore}.`}</span></div>`;
  const form = `${err(o)}${notice}${split('<h3>Profiling</h3>', typeField + cdf + tsBlock + inference)}${split(`<button type="button" class="dq-adv-toggle" data-a="dqToggleAdvanced" aria-expanded="${!!o.advanced}"><h3>${phrase`Advanced options`} <span aria-hidden="true">${o.advanced ? '⌄' : '›'}</span></h3></button>`, advMain)}`;
  return frame(editing ? phrase('Edit monitor') : phrase('Create monitor'), o, `<form data-submit="dqSaveMonitor"><div class="dq-body">${form}</div>${footer(o, editing ? phrase('Save') : phrase('Create'), {disabled: !d.profileType})}</form>`, {back: true, menu: true, wide: true});
}

export function dqOverlay(o) {
  if (o.type !== 'dqDialog') return '';
  switch (o.view) {
    case 'table': return tableView(o);
    case 'schema': return schemaView(o);
    case 'confirmOff': return confirmOff(o);
    case 'slices': return slices(o);
    case 'catalog': return catalogView(o);
    case 'job': return jobView(o);
    case 'create': return createView(o);
    case 'review': return review(o);
    case 'alerts': return alertsList(o);
    default: return '';
  }
}
export { pill };
