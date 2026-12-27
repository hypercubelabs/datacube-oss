// Table > Overview (DAT-102): Row filter > Add filter / Remove and, per column, Column masking > Add column mask / Remove.
// They write the "direct" policies of the table (POST /v1/policies with direct:true on securable dataset:<id>) and read table.rowFilter
// and column.mask from GET /v1/tables/{c}/{s}/{t}. The function is chosen with the shared picker (actions/functions.js).
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {policies, ALL_USERS} from '../services/governance-api.js';
import {functions} from '../services/governance-api.js';
import {gov, openDialog, closeDialog, dialogOf, registerDialog, modal, errorLine, errorText} from './governance-core.js';
import {functionChooser, resetChooser} from './function-chooser.js';
import {ic} from '../core/icons.js';

const shortName = name => String(name || '').split('.').pop();
const table = () => S.ui.catalog?.table;
const typed = (type, value) => /^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|LONG|DECIMAL|NUMERIC)/i.test(type) ? {type: 'decimal', value} : /^(DOUBLE|FLOAT|REAL)/i.test(type) ? {type: 'double', value} : {type: 'string', value};
const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
const writable = t => !!t?.datasetId && t.readOnly !== true && t.source !== 'sample' && t.source !== 'reference';

// The "Policies" block of the table sidebar: the ABAC policies that apply to the table (own and inherited), as chips.
const applied = new Map();
const keyIcon = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><path fill="currentColor" d="M10.5 1a4.5 4.5 0 1 0-2.2 8.2L9 10v1.5h1.5V13H12v1.5h2.5V12L9.8 7.3A4.5 4.5 0 0 0 10.5 1zm0 1.5a1 1 0 1 1 0 2 1 1 0 0 1 0-2z"/></svg>';
export function tablePoliciesSection(t) {
  const link = `<a class="btn catalog-mini-btn" href="#/catalog?govern=policy-create&entity=${encodeURIComponent(t.id)}" ${t.datasetId ? '' : 'aria-disabled="true"'}>${phrase`New policy`}</a>`;
  if (!t?.datasetId) return `<section><h3>${phrase`Policies`}</h3>${link}</section>`;
  let entry = applied.get(t.datasetId);
  if (!entry || Date.now() - entry.at > 10000) {
    entry = {at: Date.now(), items: entry?.items ?? null};
    applied.set(t.datasetId, entry);
    policies.list(`dataset:${t.datasetId}`, {includeInherited: true}).then(list => { entry.items = list.filter(p => !p.direct); render(); }, () => { entry.items = entry.items ?? []; });
  }
  const chips = (entry.items || []).map(p => `<li title="${esc(p.name)}">${keyIcon} ${esc(p.name)}</li>`).join('');
  return `<section><h3>${phrase`Policies`} <span class="gv-info" title="${phrase`Row filter and column mask policies that apply to this table, including inherited ones`}" aria-label="${phrase`Policies that apply to this table`}">ⓘ</span></h3>${chips ? `<ul class="catalog-table-tags tags-list">${chips}</ul>` : ''}${link}</section>`;
}
// "fx Row filter" / "fx Column mask" chips: a popover with the function (link), the table and the column(s), and Remove.
const pop = () => gov().tableGov;
const popKey = (kind, column = '') => `${kind}:${column}`;
const popOpen = (kind, column = '') => pop().open === popKey(kind, column);
const fullName = t => t.fullName || [t.catalog, t.schema, t.name].filter(Boolean).join('.');
async function loadDirect(t) {
  const p = pop(); p.direct = {key: t.datasetId, status: 'loading', items: []}; const entry = p.direct;
  try { entry.items = (await policies.list(`dataset:${t.datasetId}`, {includeInherited: false})).filter(x => x.direct); entry.status = 'ready'; }
  catch { entry.status = 'error'; }
  render();
}
function popover(t, kind, column, fnName) {
  const p = pop(), found = p.direct?.status === 'ready' ? p.direct.items.find(x => x.type === kind && (kind === 'row_filter' || x.columns.includes(column))) : null;
  const fnId = found?.functionName || fnName, id = String(fnId).split('.').length === 3 ? fnId : `${t.catalog}.${t.schema}.${shortName(fnId)}`;
  const row = (label, value) => `<dt>${label}</dt><dd>${value}</dd>`;
  const columns = kind === 'row_filter' ? (found?.columns?.length ? found.columns.map(c => `<code>${esc(c)}</code>`).join(', ') : p.direct?.status === 'loading' ? '…' : '—') : '';
  const title = kind === 'row_filter' ? phrase('Row filter') : phrase('Column mask'), sub = kind === 'row_filter' ? phrase('Table-local row filter') : phrase('Applied to this column');
  return `<div class="gv-popover" role="dialog" aria-label="${title}"><header><span class="gv-fx-icon" aria-hidden="true">fx</span><div><strong>${title}</strong><small>${sub}</small></div></header><dl>${row(phrase('Function'), `<a href="#/catalog?function=${encodeURIComponent(id)}">${esc(id)} <span aria-hidden="true">↗</span></a>`)}${row(phrase('Table'), esc(fullName(t)))}${kind === 'row_filter' ? row(phrase('Column'), columns) : row(phrase('Column'), `<code>${esc(column)}</code>`)}</dl><button type="button" class="btn gv-danger-outline" data-a="gvDirectRemoveOpen" data-kind="${kind}" data-column="${esc(column)}" data-fn="${esc(shortName(fnId))}" ${writable(t) ? '' : 'disabled'}>${phrase`Remove`}</button></div>`;
}
const chipButton = (kind, column, name, open) => `<button type="button" class="gv-fx-chip" aria-haspopup="dialog" aria-expanded="${open}" data-a="gvPopToggle" data-kind="${kind}" data-column="${esc(column)}"><span class="gv-fx-icon" aria-hidden="true">fx</span> ${kind === 'row_filter' ? phrase('Row filter') : phrase('Column mask')}</button>`;
// The "Row filter" block of the table sidebar.
export function rowFilterSection(t) {
  const f = t.rowFilter, can = writable(t);
  const body = f ? `<span class="gv-pop-host">${chipButton('row_filter', '', shortName(f.functionName), popOpen('row_filter'))}${popOpen('row_filter') ? popover(t, 'row_filter', '', f.functionName) : ''}</span>` : `<button class="btn catalog-mini-btn" data-a="gvFilterOpen" ${can ? '' : `disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`}>${phrase`Add filter`}</button>`;
  return `<section><h3>${phrase`Row filter`} <span class="gv-info" title="${phrase`Restricts which rows of this table people can see`}" aria-label="${phrase`Row filter information`}">ⓘ</span></h3>${body}</section>`;
}
// The "Column masking" cell of a column row.
export function maskCell(t, column) {
  const can = writable(t);
  if (column.mask) return `<td><span class="gv-pop-host">${chipButton('column_mask', column.name, shortName(column.mask.functionName), popOpen('column_mask', column.name))}${popOpen('column_mask', column.name) ? popover(t, 'column_mask', column.name, column.mask.functionName) : ''}</span></td>`;
  return `<td><button type="button" class="text-link gv-hover-add" data-a="gvMaskOpen" data-column="${esc(column.name)}" ${can ? '' : `disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`}>${phrase`Add column mask`}</button></td>`;
}
// Clicking outside a popover closes it.
if (!window.__gvPopClose) {
  window.__gvPopClose = true;
  document.addEventListener('click', event => { const p = S.ui.gov?.tableGov; if (p?.open && !event.target.closest?.('.gv-pop-host')) { p.open = null; render(); } });
}

const columnSelect = (name, columns, value, attrs) => `<select aria-label="${esc(name)}" ${attrs}><option value="">${phrase`Select a column`}</option>${columns.map(c => `<option value="${esc(c.name)}" ${c.name === value ? 'selected' : ''}>${esc(c.name)} (${esc(c.type)})</option>`).join('')}</select>`;
const paramRow = (p, control) => `<div class="gv-param-row"><span class="gv-label">${esc(p.name)}</span>${control}</div>`;
const pick = (d, kind) => fn => {
  d.fn = fn; d.error = null;
  if (kind === 'filter') d.map = fn.parameters.map(p => (d.columns.find(c => c.name === p.name) || {}).name || '');
  else d.extra = fn.parameters.slice(1).map(p => ({mode: 'column', column: (d.columns.find(c => c.name === p.name) || {}).name || '', value: ''}));
};
const extraRow = (d, p, i) => {
  const b = d.extra[i];
  const control = b.mode === 'column' ? columnSelect(phrase`Select a column for ${p.name}`, d.columns, b.column, `data-in="gvDirectExtraColumn" data-index="${i}"`) : `<input aria-label="${phrase`Constant for ${esc(p.name)}`}" value="${esc(b.value)}" data-in="gvDirectExtraValue" data-index="${i}" autocomplete="off">`;
  return paramRow(p, `<span class="gv-row"><select aria-label="${phrase`Source of ${esc(p.name)}`}" data-in="gvDirectExtraMode" data-index="${i}"><option value="column" ${b.mode === 'column' ? 'selected' : ''}>${phrase`Column`}</option><option value="const" ${b.mode === 'const' ? 'selected' : ''}>${phrase`Constant`}</option></select>${control}</span>`);
};
registerDialog('gvAddFilter', d => modal({
  title: phrase('Add row filter'), id: 'gv-add-filter', submit: 'gvFilterSubmit', busy: d.busy, close: 'gvDialogClose', wide: true,
  body: `<p class="gv-note"><span aria-hidden="true">ⓘ</span> ${phrase`This filter applies only to this table. To enforce row filtering with governed tags across multiple tables, use Policies instead.`}</p><p class="catalog-form-help">${phrase`The selected filter will be applied to`} <strong>${esc(d.table)}</strong> ${phrase`for all queries.`}</p>${functionChooser('filter', {fn: d.fn, onPick: pick(d, 'filter'), accept: f => f.returnType === 'BOOLEAN'})}${d.fn ? d.fn.parameters.map((p, i) => paramRow(p, columnSelect(phrase`Select a column for ${p.name}`, d.columns, d.map[i], `data-in="gvDirectMap" data-index="${i}"`))).join('') : ''}${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn primary" ${d.busy || !d.fn ? 'disabled' : ''}>${phrase`Add`}</button>`,
}));
registerDialog('gvAddMask', d => modal({
  title: phrase('Add column mask'), id: 'gv-add-mask', submit: 'gvMaskSubmit', busy: d.busy, close: 'gvDialogClose', wide: true,
  body: `<p class="gv-note"><span aria-hidden="true">ⓘ</span> ${phrase`This mask applies only to this table. To enforce masking with governed tags across multiple tables, use Policies instead.`}</p><p class="catalog-form-help">${phrase`The selected filter will be applied to`} <strong>${esc(d.column)}</strong> ${phrase`in`} <strong>${esc(d.table)}</strong> ${phrase`for all queries.`}</p>${functionChooser('mask', {fn: d.fn, onPick: pick(d, 'mask'), accept: f => f.parameters.length > 0})}${d.fn ? d.fn.parameters.slice(1).map((p, i) => extraRow(d, p, i)).join('') : ''}${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn primary" ${d.busy || !d.fn ? 'disabled' : ''}>${phrase`Add`}</button>`,
}));
registerDialog('gvRemoveDirect', d => modal({
  title: d.kind === 'row_filter' ? phrase('Remove row filter') : phrase('Remove column mask'), submit: 'gvDirectRemoveSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<p>${d.kind === 'row_filter' ? `${phrase`Are you sure you want to remove the row filter`} <strong>${esc(d.fn)}</strong> ${phrase`from this table?`}` : `${phrase`Are you sure you want to remove the column mask`} <strong>${esc(d.fn)}</strong> ${phrase`from column`} <strong>${esc(d.column)}</strong>?`}</p><p class="gv-alert"><span aria-hidden="true">⚠</span> ${phrase`Any data being filtered by this function will immediately be visible to table viewers. The function itself will not be deleted and can be re-added later.`}</p>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn gv-danger" ${d.busy ? 'disabled' : ''}>${phrase`Remove`}</button>`,
}));
const safeName = s => s.replace(/[^A-Za-z0-9_]/g, '_');

export const TGA = {
  gvFilterOpen() { const t = table(); if (t) { resetChooser('filter'); openDialog('gvAddFilter', {table: t.name, fn: null, map: [], columns: t.columns || []}); } },
  gvMaskOpen(el) { const t = table(); if (t) { resetChooser('mask'); openDialog('gvAddMask', {table: t.name, column: el.dataset.column, fn: null, extra: [], columns: t.columns || []}); } },
  gvPopToggle(el) {
    const p = pop(), t = table(), key = popKey(el.dataset.kind, el.dataset.column);
    p.open = p.open === key ? null : key;
    if (p.open && t?.datasetId && p.direct?.key !== t.datasetId) void loadDirect(t); else render();
  },
  gvDirectRemoveOpen(el) { pop().open = null; openDialog('gvRemoveDirect', {kind: el.dataset.kind, column: el.dataset.column || '', fn: el.dataset.fn || ''}); },
};
export const TGI = {
  gvDirectMap(el) { const d = dialogOf('gvAddFilter'); if (d) d.map[Number(el.dataset.index)] = el.value; },
  gvDirectExtraMode(el) { const d = dialogOf('gvAddMask'); if (d) { d.extra[Number(el.dataset.index)].mode = el.value; render(); } },
  gvDirectExtraColumn(el) { const d = dialogOf('gvAddMask'); if (d) d.extra[Number(el.dataset.index)].column = el.value; },
  gvDirectExtraValue(el) { const d = dialogOf('gvAddMask'); if (d) d.extra[Number(el.dataset.index)].value = el.value; },
};
async function save(d, body, message) {
  d.busy = true; d.error = null; render();
  try { await policies.create(body); d.busy = false; closeDialog(); toast(message); reload(); }
  catch (error) {
    d.busy = false;
    d.error = error?.status === 403 ? phrase('You need to own this table, or have MANAGE and SELECT on it, to change its filters and masks.') : error?.status === 409 ? phrase('This table already has a policy that conflicts with this one.') : error?.status === 422 ? phrase('The function does not fit the table: the types of its inputs must match the columns.') : errorText(error);
    render();
  }
}
export const TGS = {
  async gvFilterSubmit() {
    const d = dialogOf('gvAddFilter'), t = table(); if (!d || d.busy || !t || !d.fn) return;
    if (d.fn.parameters.length && d.map.some(m => !m)) { d.error = phrase('Select a column for every parameter.'); render(); return; }
    await save(d, {name: `row_filter_${safeName(t.name)}`, type: 'row_filter', securable: `dataset:${t.datasetId}`, scopeLevel: 'dataset', direct: true, toPrincipals: [ALL_USERS], functionName: d.fn.id, columns: d.map}, phrase('Row filter added'));
  },
  async gvMaskSubmit() {
    const d = dialogOf('gvAddMask'), t = table(); if (!d || d.busy || !t || !d.fn) return;
    if (d.extra.some(b => b.mode === 'column' && !b.column)) { d.error = phrase('Select a column for every parameter.'); render(); return; }
    if (d.extra.some(b => b.mode === 'const' && !b.value.trim())) { d.error = phrase('Enter a value for every constant.'); render(); return; }
    const using = [{param: d.fn.parameters[0].name, alias: d.column}, ...d.fn.parameters.slice(1).map((p, i) => d.extra[i].mode === 'column' ? {param: p.name, alias: d.extra[i].column} : {param: p.name, constant: typed(p.type, d.extra[i].value)})];
    await save(d, {name: `column_mask_${safeName(t.name)}_${safeName(d.column)}`, type: 'column_mask', securable: `dataset:${t.datasetId}`, scopeLevel: 'dataset', direct: true, toPrincipals: [ALL_USERS], functionName: d.fn.id, columns: [d.column], using}, phrase('Column mask added'));
  },
  async gvDirectRemoveSubmit() {
    const d = dialogOf('gvRemoveDirect'), t = table(); if (!d || d.busy || !t) return;
    d.busy = true; d.error = null; render();
    try {
      const list = await policies.list(`dataset:${t.datasetId}`, {includeInherited: false});
      const found = list.filter(p => p.direct && p.type === d.kind && (d.kind === 'row_filter' || p.columns.includes(d.column)));
      if (!found.length) throw new Error(phrase('This filter or mask is not stored as a direct rule of the table.'));
      for (const policy of found) await policies.remove(policy);
      d.busy = false; closeDialog(); toast(d.kind === 'row_filter' ? phrase('Row filter removed') : phrase('Column mask removed')); reload();
    } catch (error) { d.busy = false; d.error = errorText(error); render(); }
  },
};
export {functions};
