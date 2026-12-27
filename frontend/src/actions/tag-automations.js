// Catalog > Govern > Tag Automations (Beta): the Automations tab of Governed Tags and the 2-step creation page
// (1 Definition, 2 Schedule and details). Reads and writes /v1/tag-automations through services/governance-api.js.
// The "Describe your automation" box is drawn only when Tess is configured (it never shows as a disabled box).
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {ic} from '../core/icons.js';
import {toast} from '../ui/toast.js';
import {automations, governedTags, when} from '../services/governance-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {personLabel} from '../services/people.js';
import {tessStatus} from '../services/tess-status.js';
import {standardModal} from '../components/modal-standard.js';
import {gov, ensure, here, openDialog, closeDialog, dialogOf, registerDialog, modal, errorLine, crumb, errorText, redraw, TIP} from './governance-core.js';

const state = () => gov().automations;
const FEEDBACK = 'catalogFeedbackOpen';
const COND_GROUPS = [
  [phrase('Metadata'), [['name', phrase('Name')], ['createdAt', phrase('Created date')], ['updatedAt', phrase('Last updated')], ['description', phrase('Description')], ['owner', phrase('Owner')]]],
  ['Tag', [['tag', phrase('Tag')], ['tagValue', phrase('Tag value')], ['columnTag', phrase('Column tag')]]],
  [phrase('Usage'), [['lastQueriedAt', phrase('Last queried')], ['readQueryCount', phrase('Read query count')], ['writeQueryCount', phrase('Write query count')]]],
];
const KIND_CLASS = {name: 'text', description: 'text', owner: 'text', createdAt: 'date', updatedAt: 'date', lastQueriedAt: 'date', tag: 'tag', tagValue: 'tagValue', columnTag: 'tagValue', readQueryCount: 'count', writeQueryCount: 'count'};
const OPS = {text: [['equals', 'is'], ['contains', 'contains'], ['starts_with', 'starts with']], date: [['older_than_days', 'older than (days)'], ['newer_than_days', 'newer than (days)']], count: [['gt', 'greater than'], ['lt', 'less than'], ['eq', 'equal to']], tag: [['present', 'is present'], ['absent', 'is absent']], tagValue: [['eq', 'equals']]};
const SHORTCUTS = [phrase('Find certification candidates'), phrase('Tag sensitive tables'), phrase('Deprecate stale tables'), phrase('Perform tag cleanup')];
const SCHEDULES = [['manual', phrase('Manual'), phrase('Runs on demand')], ['daily', phrase('Daily'), phrase('Runs automatically once a day')]];
const blankCondition = () => ({kind: 'name', op: 'contains', key: '', value: ''});
const blankDraft = () => ({step: 1, name: '', description: '', catalog: '', schemas: [], assetType: 'table', conditions: [blankCondition()], actions: [{op: 'add', key: '', value: ''}], schedule: 'manual', notify: false, error: null, saving: false, describe: ''});
const people = id => id ? personLabel(id) : '—';

export async function loadAutomations() {
  const u = state(), key = S.ui.params;
  u.status = 'loading'; u.error = null; render();
  try { u.items = await automations.list(); u.status = 'ready'; }
  catch (error) { if (!here(key)) return; u.status = 'error'; u.error = errorText(error); }
  if (here(key)) render();
}

// ---- The Automations tab ----
const tagsText = a => a.actions.filter(x => x.key).map(x => x.value ? `${x.key}: ${x.value}` : x.key).join(', ');
const scopeText = a => `${a.scope?.catalog || '—'} / ${a.scope?.schemas?.length ? phrase`${a.scope.schemas.length} schema${a.scope.schemas.length === 1 ? '' : 's'}` : phrase('All schemas')} / ${a.scope?.assetType === 'volume' ? 'Volumes' : phrase('Tables')}`;
export function automationsTab() {
  const u = state();
  if (u.status === 'error') return `<div class="gv-empty" role="alert"><p>${esc(u.error)}</p><button type="button" class="btn" data-a="gvReload">${phrase`Try again`}</button></div>`;
  const items = u.items || [], f = u.filter || {};
  const rows = items.filter(a => (!f.status || a.status === f.status) && (!f.by || a.createdBy === f.by) && (!f.tag || a.actions.some(x => x.key === f.tag)));
  const by = [...new Set(items.map(a => a.createdBy).filter(Boolean))], tagKeys = [...new Set(items.flatMap(a => a.actions.map(x => x.key)).filter(Boolean))];
  const select = (name, label, options, value) => `<label class="gv-select"><span class="sr-only">${label}</span><select aria-label="${label}" data-in="gvAutoFilter" data-name="${name}"><option value="">${label}</option>${options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const toolbar = `<div class="gv-toolbar">${select('status', phrase('Status'), [['active', phrase('Active')], ['paused', phrase('Paused')]], f.status)}${select('by', phrase('Created by'), by.map(id => [id, people(id)]), f.by)}${select('tag', phrase('Tag'), tagKeys.map(k => [k, k]), f.tag)}<span class="gv-spacer"></span><button type="button" class="btn" data-a="${FEEDBACK}">${phrase`Send feedback`}</button><a class="btn primary" href="#/catalog?govern=automation-create">${phrase`Create automation`}</a></div>`;
  let body;
  if (u.status !== 'ready') body = `<p class="gv-empty" role="status">${phrase`Loading automations…`}</p>`;
  else if (!rows.length) body = `<p class="gv-empty">${items.length ? phrase('No matching automations') : phrase('No automations have been created yet')}</p>`;
  else body = `<table class="catalog-landing-table gv-table"><thead><tr><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Tags`}</th><th scope="col">${phrase`Scope`}</th><th scope="col">${phrase`Status`}</th><th scope="col">${phrase`Last run`}</th><th scope="col">${phrase`Assets targeted`}</th><th scope="col">${phrase`Created by`}</th><th></th></tr></thead><tbody>${rows.map(a => `<tr><td>${esc(a.name)}</td><td>${esc(tagsText(a)) || '—'}</td><td>${esc(scopeText(a))}</td><td>${a.status === 'paused' ? phrase('Paused') : phrase('Active')}</td><td>${esc(a.lastRun ? when(a.lastRun) : phrase('Never'))}</td><td>${a.assetsTargeted ?? '—'}</td><td>${esc(people(a.createdBy))}</td><td class="gv-more"><button type="button" class="icon-btn" data-a="gvAutoMenu" data-id="${esc(a.id)}" aria-haspopup="menu" aria-expanded="${u.menu === a.id}" aria-label="${phrase`Actions for ${esc(a.name)}`}">${ic('more')}</button>${u.menu === a.id ? `<div class="gv-menu" role="menu"><button type="button" role="menuitem" class="menu-item" data-a="gvAutoRun" data-id="${esc(a.id)}">${phrase`Run now`}</button><button type="button" role="menuitem" class="menu-item" data-a="gvAutoDeleteOpen" data-id="${esc(a.id)}">${phrase`Delete`}</button></div>` : ''}</td></tr>`).join('')}</tbody></table>`;
  return `${toolbar}${body}`;
}

// ---- The creation page ----
async function loadChoices() {
  const u = state(), key = S.ui.params;
  u.draft = blankDraft(); u.catalogs = []; u.schemas = []; u.tags = []; u.loading = true;
  void governedTags.list().then(list => { u.tags = list; if (here(key)) render(); }, () => {});
  void tessStatus.refresh().then(() => { if (here(key)) render(); });
  render();
  try { u.catalogs = (await catalogApi.listCatalogs()).map(c => c.name); }
  catch (error) { if (here(key)) u.draft.error = errorText(error); }
  u.loading = false;
  if (here(key)) render();
}
async function loadSchemas(catalog) {
  const u = state(); u.schemas = [];
  if (!catalog) { render(); return; }
  try { const list = (await catalogApi.listSchemas(catalog)).map(s => s.name); if (u.draft.catalog === catalog) u.schemas = list; }
  catch (error) { u.draft.error = errorText(error); }
  render();
}
const options = (list, value, empty) => `${empty ? `<option value="">${empty}</option>` : ''}${list.map(x => `<option value="${esc(x)}" ${x === value ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
function conditionRow(c, i) {
  const cls = KIND_CLASS[c.kind], ops = OPS[cls], needsKey = ['tag', 'tagValue'].includes(cls), needsValue = cls !== 'tag';
  return `<div class="gv-row" role="group" aria-label="${phrase`Condition ${i + 1}`}"><select aria-label="${phrase`Condition type`}" data-in="gvAutoCondKind" data-index="${i}">${COND_GROUPS.map(([g, list]) => `<optgroup label="${g}">${list.map(([id, l]) => `<option value="${id}" ${id === c.kind ? 'selected' : ''}>${l}</option>`).join('')}</optgroup>`).join('')}</select><select aria-label="${phrase`Operator`}" data-in="gvAutoCondOp" data-index="${i}">${ops.map(([id, l]) => `<option value="${id}" ${id === c.op ? 'selected' : ''}>${l}</option>`).join('')}</select>${needsKey ? `<input aria-label="${phrase`Tag key`}" placeholder="${phrase`Tag key`}" value="${esc(c.key)}" data-in="gvAutoCondKey" data-index="${i}" data-focus="gv-cond-key-${i}" autocomplete="off">` : ''}${needsValue ? `<input aria-label="${phrase`Value`}" placeholder="${phrase`Value`}" value="${esc(c.value)}" data-in="gvAutoCondValue" data-index="${i}" data-focus="gv-cond-value-${i}" autocomplete="off">` : ''}<button type="button" class="icon-btn" data-a="gvAutoCondRemove" data-index="${i}" aria-label="${phrase`Remove condition ${i + 1}`}" ${state().draft.conditions.length < 2 ? 'disabled' : ''}>${ic('Delete')}</button></div>`;
}
function valueField(a, i) {
  const tag = (state().tags || []).find(t => t.key === a.key.trim());
  if (a.op !== 'add') return '';
  if (tag && tag.values.length) return `<select aria-label="${phrase`Select value`}" data-in="gvAutoActValue" data-index="${i}"><option value="">${phrase`Select value`}</option>${tag.values.map(v => `<option value="${esc(v)}" ${v === a.value ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
  if (tag) return `<input aria-label="${phrase`Select value`}" placeholder="${phrase`Select value`}" value="" disabled aria-disabled="true" title="${phrase`This governed tag has no allowed values`}">`;
  return `<input aria-label="${phrase`Tag value`}" placeholder="${phrase`Value (optional)`}" value="${esc(a.value)}" data-in="gvAutoActValue" data-index="${i}" data-focus="gv-act-value-${i}" autocomplete="off">`;
}
function actionRow(a, i, count) {
  return `<div class="gv-row" role="group" aria-label="${phrase`Action ${i + 1}`}"><select aria-label="${phrase`Action`}" data-in="gvAutoActOp" data-index="${i}"><option value="add" ${a.op === 'add' ? 'selected' : ''}>${phrase`Add tag`}</option><option value="remove" ${a.op === 'remove' ? 'selected' : ''}>${phrase`Remove tag`}</option></select><input aria-label="${phrase`Select tag key`}" placeholder="${phrase`Select tag key`}" list="gv-tag-keys" value="${esc(a.key)}" data-in="gvAutoActKey" data-index="${i}" data-focus="gv-act-key-${i}" autocomplete="off">${valueField(a, i)}<button type="button" class="icon-btn" data-a="gvAutoActRemove" data-index="${i}" aria-label="${phrase`Remove action ${i + 1}`}" ${count < 2 ? 'disabled' : ''}>${ic('Delete')}</button></div>`;
}
function describeBox(d) {
  if (tessStatus.get() !== 'on') return '';
  return `<section class="gv-describe"><label class="gv-label" for="gv-describe">${phrase`Describe your automation. Include the scope, conditions, and action`}</label><textarea id="gv-describe" rows="3" data-in="gvAutoDescribe" data-focus="gv-describe" placeholder="${phrase`Describe your automation. Include the scope, conditions, and action`}">${esc(d.describe)}</textarea><div class="gv-chips">${SHORTCUTS.map(s => `<button type="button" class="gv-chip" data-a="gvAutoShortcut" data-value="${esc(s)}">${esc(s)}</button>`).join('')}<button type="button" class="btn primary gv-send" data-a="gvAutoGenerate" ${d.describing || !d.describe.trim() ? 'disabled' : ''}>${d.describing ? phrase('Generating…') : phrase('Generate')}</button></div></section>`;
}
export function automationCreatePage() {
  ensure(loadChoices);
  const u = state(), d = u.draft;
  const head = `${crumb([[phrase('Catalog Explorer'), '#/catalog'], [phrase('Automations'), '#/catalog?govern=tags&tab=automations'], [phrase('Create automation')]])}<header class="gv-head"><h1>${phrase`Create automation`}</h1></header><ol class="gv-steps"><li aria-current="${d?.step === 1}"><span>1</span> ${phrase`Definition`}</li><li aria-current="${d?.step === 2}"><span>2</span> ${phrase`Schedule and details`}</li></ol>`;
  if (!d) return `<section class="gv-page">${head}<p class="gv-empty" role="status">${phrase`Loading…`}</p></section>`;
  let body;
  if (d.step === 1) {
    const schemaBox = d.catalog ? `<fieldset class="gv-schemas"><legend class="sr-only">Schemas</legend><label class="catalog-choice"><input type="checkbox" data-in="gvAutoSchemaAll" ${d.schemas.length ? '' : 'checked'}> ${phrase`All schemas`}</label>${u.schemas.map(s => `<label class="catalog-choice"><input type="checkbox" data-in="gvAutoSchema" data-value="${esc(s)}" ${d.schemas.includes(s) ? 'checked' : ''}> ${esc(s)}</label>`).join('')}</fieldset>` : `<p class="gv-muted">${phrase`Choose a catalog first.`}</p>`;
    body = `${describeBox(d)}<section class="gv-block"><h3>${phrase`Scope`}</h3><label class="form-field">${phrase`Catalog`}*<select data-in="gvAutoCatalog" aria-label="${phrase`Catalog`}">${options(u.catalogs || [], d.catalog, phrase('Select a catalog'))}</select></label><div class="form-field"><span class="gv-label">Schemas</span>${schemaBox}</div><div class="gv-seg" role="radiogroup" aria-label="${phrase`Asset type`}"><button type="button" role="radio" aria-checked="${d.assetType === 'table'}" data-a="gvAutoAssetType" data-value="table">${phrase`Tables`}</button><button type="button" role="radio" aria-checked="${d.assetType === 'volume'}" data-a="gvAutoAssetType" data-value="volume">Volumes</button></div></section>
     <section class="gv-block"><h3>${phrase`Condition`}</h3>${d.conditions.map(conditionRow).join('')}<button type="button" class="text-link" data-a="gvAutoCondAdd">+ ${phrase`Add condition`}</button></section>
     <section class="gv-block"><h3>${phrase`Action`}</h3>${d.actions.map((a, i) => actionRow(a, i, d.actions.length)).join('')}<datalist id="gv-tag-keys">${(u.tags || []).map(t => `<option value="${esc(t.key)}"></option>`).join('')}</datalist><button type="button" class="text-link" data-a="gvAutoActAdd">+ ${phrase`Add action`}</button><label class="catalog-choice gv-notify"><input type="checkbox" role="switch" data-in="gvAutoNotify" ${d.notify ? 'checked' : ''}> ${phrase`Notify users via email`}</label></section>${errorLine(d.error)}
     <footer class="gv-foot"><a class="btn" href="#/catalog?govern=tags&tab=automations">${phrase`Cancel`}</a><button type="button" class="btn primary" data-a="gvAutoNext">${phrase`Next`}</button></footer>`;
  } else {
    body = `<section class="gv-block"><h3>${phrase`Schedule`}</h3><div class="gv-cards" role="radiogroup" aria-label="${phrase`Schedule`}">${SCHEDULES.map(([id, l, text]) => `<label class="gv-card${d.schedule === id ? ' selected' : ''}"><input type="radio" name="schedule" value="${id}" data-in="gvAutoSchedule" ${d.schedule === id ? 'checked' : ''}><span><strong>${l}</strong><small>${text}</small></span></label>`).join('')}</div></section><section class="gv-block"><h3>${phrase`Details`} <button type="button" class="btn gv-generate" disabled aria-disabled="true" title="${TIP}">${phrase`✦ Generate`}</button></h3><label class="form-field">${phrase`Name`}*<input value="${esc(d.name)}" maxlength="256" data-in="gvAutoName" data-focus="gv-auto-name" autocomplete="off"></label><label class="form-field">${phrase`Description`}<textarea rows="5" maxlength="2000" placeholder="${phrase`Start typing...`}" data-in="gvAutoDesc" data-focus="gv-auto-desc">${esc(d.description)}</textarea></label></section>${errorLine(d.error)}
     <footer class="gv-foot"><a class="btn" href="#/catalog?govern=tags&tab=automations">${phrase`Cancel`}</a><button type="button" class="btn" data-a="gvAutoBack">${phrase`Back`}</button><button type="button" class="btn primary" data-a="gvAutoDryRun" ${d.saving || d.dryRunning ? 'disabled' : ''} ${d.dryRunning ? 'aria-busy="true"' : ''}>${esc(t(d.dryRunning ? 'tagAutomation.dryRun.running' : 'tagAutomation.dryRun.button'))}</button><button type="button" class="btn" data-a="gvAutoCreate" ${d.saving ? 'disabled' : ''}>${d.saving ? phrase('Creating…') : phrase('Create automation')}</button></footer>`;
  }
  return `<section class="gv-page gv-wizard">${head}${body}</section>`;
}
registerDialog('gvAutoDelete', d => modal({
  title: phrase`Delete automation ${d.name}`, submit: 'gvAutoDeleteSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<p class="gv-alert"><span aria-hidden="true">⚠</span> ${phrase`The automation stops running. Tags it already applied stay on the objects.`}</p>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn gv-danger" ${d.busy ? 'disabled' : ''}>${phrase`Delete`}</button>`,
}));

// DAT-248 (GOV-10): result of the Dry run. Nothing was written; the list shows the tags each asset would gain or lose.
const tagText = x => x.value ? `${x.key}: ${x.value}` : x.key;
registerDialog('gvAutoDryRun', d => {
  const r = d.result;
  const rows = r.items.map(x => `<tr><td>${esc(x.schema ? `${x.schema}.${x.name}` : x.name)}</td><td>${esc(x.add.map(tagText).join(', ')) || '—'}</td><td>${esc(x.remove.map(tagText).join(', ')) || '—'}</td></tr>`).join('');
  const table = rows ? `<table class="catalog-landing-table gv-dry-run-table"><thead><tr><th scope="col">${esc(t('tagAutomation.dryRun.asset'))}</th><th scope="col">${esc(t('tagAutomation.dryRun.added'))}</th><th scope="col">${esc(t('tagAutomation.dryRun.removed'))}</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="gv-muted">${esc(t('tagAutomation.dryRun.none'))}</p>`;
  return standardModal({
    title: t('tagAutomation.dryRun.title'), id: 'gv-dry-run-title', className: 'gv-dry-run-dialog', closeAction: 'gvDialogClose',
    body: `<div class="gv-dry-run-content"><p>${esc(t('tagAutomation.dryRun.summary', {targeted: r.assetsTargeted, changed: r.assetsChanged}))}</p><p class="gv-muted">${esc(t('tagAutomation.dryRun.nothingWritten'))}</p>${table}${r.truncated ? `<p class="gv-muted">${esc(t('tagAutomation.dryRun.truncated', {shown: r.items.length}))}</p>` : ''}</div>`,
    footer: `<button type="button" class="btn primary" data-a="gvDialogClose">${esc(t('tagAutomation.dryRun.close'))}</button>`,
  });
});

function validate(step, d) {
  if (step === 1) {
    if (!d.catalog) return phrase('Choose the catalog the automation applies to.');
    for (const c of d.conditions) {
      const cls = KIND_CLASS[c.kind];
      if (['tag', 'tagValue'].includes(cls) && !c.key.trim()) return phrase('Enter the tag key of the condition.');
      if (cls !== 'tag' && !c.value.trim()) return phrase('Enter a value for every condition.');
      if (['date', 'count'].includes(cls) && !Number.isFinite(Number(c.value))) return phrase('Enter a number for the condition.');
    }
    if (d.actions.some(a => !a.key.trim())) return phrase('Enter the tag key of every action.');
  } else if (!d.name.trim()) return phrase('Enter a name for the automation.');
  return '';
}
// Wire form of the server contract (TagAutomationRequest): type/op/value as the server names them; "Manual" is a paused rule that only runs on demand.
const WIRE_OP = {equals: 'eq', starts_with: 'startsWith', present: 'exists', absent: 'missing', older_than_days: 'before', newer_than_days: 'after'};
const wireCondition = c => {
  const cls = KIND_CLASS[c.kind], value = c.value.trim();
  const out = {type: c.kind, op: WIRE_OP[c.op] ?? c.op};
  if (c.key.trim() && ['tag', 'tagValue'].includes(cls)) out.key = c.key.trim();
  if (value && cls !== 'tag') out.value = cls === 'date' ? `${Number(value)}d` : value;
  return out;
};
const body = d => ({
  name: d.name.trim(),
  scope: {catalog: d.catalog, schemas: d.schemas.length ? d.schemas : null, assetType: d.assetType},
  conditions: d.conditions.map(wireCondition),
  actions: d.actions.map(a => ({op: a.op, key: a.key.trim(), ...(a.op === 'add' && a.value.trim() ? {value: a.value.trim()} : {})})),
  schedule: {cron: d.schedule === 'daily' ? '0 3 * * *' : '0 0 * * *'}, status: d.schedule === 'daily' ? 'active' : 'paused',
});

const WIRE_BACK = Object.fromEntries(Object.entries(WIRE_OP).map(([ui, wire]) => [wire, ui]));
const fromWire = c => {
  const kind = KIND_CLASS[c.type] ? c.type : 'name', cls = KIND_CLASS[kind], op = WIRE_BACK[c.op] ?? c.op;
  const value = c.value == null ? '' : String(c.value);
  return {kind, op: OPS[cls].some(([id]) => id === op) ? op : OPS[cls][0][0], key: c.key ?? '', value: cls === 'date' ? value.replace(/d$/, '') : value};
};
const draft = () => state().draft;
export const TAA = {
  gvAutoMenu(el) { const u = state(); u.menu = u.menu === el.dataset.id ? null : el.dataset.id; render(); },
  async gvAutoRun(el) {
    const u = state(), item = u.items.find(a => a.id === el.dataset.id); u.menu = null; render();
    try { await automations.run(item); toast(phrase('Automation started')); void loadAutomations(); } catch (error) { toast(errorText(error), true); }
  },
  gvAutoDeleteOpen(el) { const u = state(), item = u.items.find(a => a.id === el.dataset.id); u.menu = null; if (item) openDialog('gvAutoDelete', {id: item.id, name: item.name}); },
  async gvAutoGenerate() {
    const d = draft(); if (!d || d.describing || !d.describe.trim()) return;
    d.describing = true; d.error = null; render();
    try {
      const result = await automations.describe(d.describe.trim(), d.catalog);
      if (result.scope?.catalog) { d.catalog = result.scope.catalog; d.schemas = Array.isArray(result.scope.schemas) ? result.scope.schemas : []; if (['table', 'volume'].includes(result.scope.assetType)) d.assetType = result.scope.assetType; void loadSchemas(d.catalog); }
      if (result.conditions.length) d.conditions = result.conditions.map(fromWire);
      if (result.actions.length) d.actions = result.actions.map(a => ({op: a.op === 'remove' ? 'remove' : 'add', key: String(a.key ?? ''), value: String(a.value ?? '')}));
    } catch (error) { d.error = error?.status === 403 ? phrase('Tess is not available to you: ask an administrator to set up a model.') : errorText(error); }
    d.describing = false; render();
  },
  gvAutoShortcut(el) { const d = draft(); d.describe = el.dataset.value; render(); },
  gvAutoAssetType(el) { draft().assetType = el.dataset.value; render(); },
  gvAutoCondAdd() { draft().conditions.push(blankCondition()); render(); },
  gvAutoCondRemove(el) { const d = draft(); if (d.conditions.length > 1) d.conditions.splice(Number(el.dataset.index), 1); render(); },
  gvAutoActAdd() { draft().actions.push({op: 'add', key: '', value: ''}); render(); },
  gvAutoActRemove(el) { const d = draft(); if (d.actions.length > 1) d.actions.splice(Number(el.dataset.index), 1); render(); },
  gvAutoNext() { const d = draft(), problem = validate(1, d); d.error = problem || null; if (!problem) d.step = 2; render(); },
  gvAutoBack() { const d = draft(); d.step = 1; d.error = null; render(); },
  async gvAutoDryRun() {
    const d = draft(); if (!d || d.saving || d.dryRunning) return;
    const problem = validate(1, d) || validate(2, d);
    if (problem) { d.error = problem; render(); return; }
    d.dryRunning = true; d.error = null; render();
    try { const result = await automations.dryRun(body(d)); d.dryRunning = false; openDialog('gvAutoDryRun', {result}); }
    catch (error) { d.dryRunning = false; d.error = errorText(error); render(); }
  },
  async gvAutoCreate() {
    const d = draft(), problem = validate(2, d); if (d.saving) return;
    if (problem) { d.error = problem; render(); return; }
    d.saving = true; d.error = null; render();
    try { await automations.create(body(d)); toast(phrase('Automation created')); location.hash = '#/catalog?govern=tags&tab=automations'; }
    catch (error) { d.saving = false; d.error = error?.status === 403 ? phrase('You need to be able to apply tags on these objects to create this automation.') : errorText(error); render(); }
  },
};
export const TAI = {
  gvAutoFilter(el) { const u = state(); u.filter = {...(u.filter || {}), [el.dataset.name]: el.value}; render(); },
  gvAutoDescribe(el) {
    const d = draft(); d.describe = el.value;
    // Without rendering (lose focus): only liga/desliga Generate according to text.
    const send = el.closest('.gv-describe')?.querySelector('[data-a="gvAutoGenerate"]');
    if (send) send.disabled = d.describing || !d.describe.trim();
  },
  gvAutoCatalog(el) { const d = draft(); d.catalog = el.value; d.schemas = []; void loadSchemas(d.catalog); },
  gvAutoSchemaAll() { draft().schemas = []; render(); },
  gvAutoSchema(el) { const d = draft(), s = new Set(d.schemas); el.checked ? s.add(el.dataset.value) : s.delete(el.dataset.value); d.schemas = [...s]; render(); },
  gvAutoCondKind(el) { const c = draft().conditions[Number(el.dataset.index)]; c.kind = el.value; c.op = OPS[KIND_CLASS[c.kind]][0][0]; c.key = ''; c.value = ''; render(); },
  gvAutoCondOp(el) { draft().conditions[Number(el.dataset.index)].op = el.value; },
  gvAutoCondKey(el) { draft().conditions[Number(el.dataset.index)].key = el.value; },
  gvAutoCondValue(el) { draft().conditions[Number(el.dataset.index)].value = el.value; },
  gvAutoActOp(el) { const a = draft().actions[Number(el.dataset.index)]; a.op = el.value; if (a.op === 'remove') a.value = ''; render(); },
  gvAutoActKey(el) { const a = draft().actions[Number(el.dataset.index)]; a.key = el.value; a.value = ''; redraw(el); },
  gvAutoActValue(el) { draft().actions[Number(el.dataset.index)].value = el.value; },
  gvAutoName(el) { draft().name = el.value; },
  gvAutoDesc(el) { draft().description = el.value; },
  gvAutoSchedule(el) { draft().schedule = el.value; render(); },
  gvAutoNotify(el) { draft().notify = el.checked; },
};
export const TAS = {
  async gvAutoDeleteSubmit() {
    const d = dialogOf('gvAutoDelete'); if (!d || d.busy) return;
    const item = state().items.find(a => a.id === d.id); d.busy = true; render();
    try { await automations.remove(item); d.busy = false; closeDialog(); toast(phrase('Automation deleted')); void loadAutomations(); }
    catch (error) { d.busy = false; d.error = errorText(error); render(); }
  },
};
export {redraw};
