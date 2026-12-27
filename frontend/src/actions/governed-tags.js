// Catalog > Govern > Governed Tags (DAT-102): the list, Create governed tag, the page of a tag (Policy Definition and Permissions)
// and Account Permissions. Everything reads and writes /v1/governed-tags and /v1/permissions/governed_tag(s) through services/governance-api.js.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {toast} from '../ui/toast.js';
import {governedTags, keyProblem, TAG_LIMITS, ago, KEY_ERROR} from '../services/governance-api.js';
import {permissionsSection} from '../components/permissions-section.js';
import {gov, ensure, here, openDialog, closeDialog, dialogOf, registerDialog, modal, errorLine, crumb, infoTip, wrench, lock, errorText, pager, redraw} from './governance-core.js';
import {automationsTab, loadAutomations} from './tag-automations.js';

const TABS = [['tags', phrase('Governed Tags')], ['automations', phrase('Automations')], ['permissions', phrase('Account Permissions')]];
const DOCS = 'https://datacube.hypercubelabs.xyz/docs/features/tags-and-classification/';
const state = () => gov().tags;
const tagHref = (key, tab = '') => `#/catalog?govern=tag&key=${encodeURIComponent(key)}${tab ? `&tab=${tab}` : ''}`;
const refuse = error => error?.status === 403 ? phrase('You need the permission to manage governed tags for this.') : error?.status === 409 ? phrase('A governed tag with this key already exists, or it changed in the meantime. Refresh and try again.') : errorText(error);

// ---- Loading ----
export async function loadTags() {
  const u = state(), key = S.ui.params;
  u.status = 'loading'; u.error = null; render();
  try { u.items = await governedTags.list(); u.status = 'ready'; }
  catch (error) { if (!here(key)) return; u.status = 'error'; u.error = errorText(error); }
  if (!here(key)) return;
  if (key.govern === 'tag') await loadTagPage(key);
  else render();
}
async function loadTagPage(key) {
  const p = state().detail = {status: 'loading', tag: null, error: null, valueQuery: '', selected: [], menu: null, key: key.key};
  render();
  const found = (state().items || []).find(item => item.key === key.key);
  if (!found) { p.status = 'missing'; render(); return; }
  try { p.tag = await governedTags.get(found.id); p.status = 'ready'; }
  catch (error) { if (!here(key)) return; p.status = 'error'; p.error = errorText(error); }
  if (here(key)) render();
}
export function loadGovernedTagsRoute() {
  const params = S.ui.params;
  if (params.govern === 'tag') { void loadTags(); return; }
  void loadTags();
  if (params.tab === 'automations') void loadAutomations();
}

// ---- Pages ----
const tabs = (active, base = '#/catalog?govern=tags') => `<div class="gv-tabs" role="tablist">${TABS.map(([id, label]) => `<a role="tab" class="gv-tab" aria-selected="${id === active}" href="${base}${id === 'tags' ? '' : `&tab=${id}`}">${label}</a>`).join('')}</div>`;
function banner() {
  if (state().bannerHidden) return '';
  return `<div class="gv-banner" role="status"><strong>${phrase`New!`}</strong> <span>${phrase`Streamline Governed Tag assignment on Datacube Catalog objects with Tag Automations (Now in Beta).`}</span> <a href="${DOCS}" target="_blank" rel="noreferrer">${phrase`Learn More`}</a><button type="button" class="icon-btn" data-a="gvBannerClose" aria-label="${phrase`Dismiss`}">×</button></div>`;
}
export function governedTagsPage(params) {
  ensure(loadGovernedTagsRoute);
  const tab = params.tab === 'automations' ? 'automations' : params.tab === 'permissions' ? 'permissions' : 'tags';
  const body = tab === 'automations' ? automationsTab() : tab === 'permissions' ? accountPermissions() : tagList();
  return `<section class="gv-page"><h1>${phrase`Governed Tags`}</h1>${banner()}${tabs(tab)}${body}</section>`;
}
const SHOW = {all: phrase('All'), system: phrase('System'), user: phrase('User-Defined')};
function filtered(u) {
  const q = (u.query || '').trim().toLowerCase();
  return (u.items || []).filter(t => (u.kind === 'system' ? t.system : u.kind === 'user' ? !t.system : true) && (!q || `${t.key} ${t.description} ${t.values.join(' ')}`.toLowerCase().includes(q)));
}
function tagList() {
  const u = state();
  if (u.status === 'error') return `<div class="gv-empty" role="alert"><p>${esc(u.error)}</p><button type="button" class="btn" data-a="gvReload">${phrase`Try again`}</button></div>`;
  const rows = filtered(u), size = 20, page = Math.min(u.page || 1, Math.max(1, Math.ceil(rows.length / size))), visible = rows.slice((page - 1) * size, page * size);
  const toolbar = `<div class="gv-toolbar"><label class="gv-filter"><input type="search" aria-label="${phrase`Filter governed tags`}" placeholder="${phrase`Filter governed tags`}" value="${esc(u.query || '')}" data-in="gvFilter" data-focus="gv-filter"></label><div class="gv-seg" role="radiogroup" aria-label="${phrase`Type`}">${Object.entries(SHOW).map(([id, label]) => `<button type="button" role="radio" aria-checked="${(u.kind || 'all') === id}" data-a="gvKind" data-value="${id}">${label}</button>`).join('')}</div><span class="gv-spacer"></span><button type="button" class="btn primary" data-a="gvCreateOpen">${phrase`Create governed tag`}</button></div>`;
  let body;
  if (u.status !== 'ready') body = `<p class="gv-empty" role="status">${phrase`Loading governed tags…`}</p>`;
  else if (!rows.length) body = `<p class="gv-empty">${(u.items || []).length ? phrase('No matching governed tags') : phrase('No governed tags have been created yet')}</p>`;
  else body = `<table class="catalog-landing-table gv-table"><thead><tr><th scope="col">${phrase`Tag key`}</th><th scope="col">${phrase`Type`}</th><th scope="col">${phrase`Description`}</th><th scope="col">${phrase`Allowed values`}</th></tr></thead><tbody>${visible.map(t => `<tr><td><a class="gv-key" href="${tagHref(t.key)}">${t.system ? wrench : lock}<span>${esc(t.key)}</span></a></td><td>${t.system ? phrase`${wrench} System` : phrase('User-Defined')}</td><td class="gv-desc">${esc(t.description) || '<span class="gv-muted">—</span>'}</td><td>${t.values.length ? esc(t.values.join(', ')) : phrase('None')}</td></tr>`).join('')}</tbody></table>${pager(rows.length, page, 'gvPage')}`;
  return `${toolbar}${body}`;
}
function accountPermissions() {
  return `<section class="gv-perm"><p class="gv-note">${phrase`These permissions control who can manage governed tags and their policies, as well as who can apply governed tags under your account. To manage permissions for a specific governed tag, choose one from the list.`}</p>${permissionsSection({kind: 'governed_tags', id: 'account', name: 'governed tags'})}</section>`;
}

// The page of one tag.
export function governedTagPage(params) {
  ensure(loadGovernedTagsRoute);
  const p = state().detail, key = params.key, tab = params.tab === 'permissions' ? 'permissions' : 'definition';
  const head = (tag) => `${crumb([[phrase('Catalog Explorer'), '#/catalog'], [phrase('Governed Tags'), '#/catalog?govern=tags']])}<header class="gv-head"><h1>${tag?.system ? wrench : lock}<span>${esc(key)}</span></h1><button type="button" class="btn gv-danger-outline" data-a="gvDeleteOpen" ${tag && !tag.system ? '' : 'disabled'}>${phrase`Delete`}</button></header>`;
  if (!p || p.status === 'loading') return `<section class="gv-page">${head()}<p class="gv-empty" role="status">${phrase`Loading governed tag…`}</p></section>`;
  if (p.status === 'missing') return `<section class="gv-page">${head()}<div class="gv-empty" role="alert"><p>${phrase`This governed tag was not found or is not available to you.`}</p><a class="btn" href="#/catalog?govern=tags">${phrase`Back to governed tags`}</a></div></section>`;
  if (p.status === 'error') return `<section class="gv-page">${head()}<div class="gv-empty" role="alert"><p>${esc(p.error)}</p><button type="button" class="btn" data-a="gvReload">${phrase`Try again`}</button></div></section>`;
  const tag = p.tag, base = tagHref(key);
  const nav = `<div class="gv-tabs" role="tablist"><a role="tab" class="gv-tab" aria-selected="${tab === 'definition'}" href="${base}">${phrase`Policy Definition`}</a><a role="tab" class="gv-tab" aria-selected="${tab === 'permissions'}" href="${base}&tab=permissions">${phrase`Permissions`}</a></div>`;
  const body = tab === 'permissions'
    ? `<section class="gv-perm"><p class="gv-note">${phrase`These permissions define who can manage a governed tag and its policy as well as who can apply the tag to objects`}</p>${permissionsSection({kind: 'governed_tag', id: tag.id, name: tag.key})}</section>`
    : definition(tag, p);
  return `<section class="gv-page">${head(tag)}${nav}${body}</section>`;
}
function definition(tag, p) {
  const editable = !tag.system, q = (p.valueQuery || '').trim().toLowerCase(), values = tag.values.filter(v => !q || v.toLowerCase().includes(q));
  const selected = new Set(p.selected);
  const valueRows = values.map(v => `<tr><td class="gv-check"><input type="checkbox" data-in="gvValueSelect" data-value="${esc(v)}" ${selected.has(v) ? 'checked' : ''} ${editable ? '' : 'disabled'} aria-label="${phrase`Select ${esc(v)}`}"></td><td>${esc(v)}</td><td class="gv-more"><button type="button" class="icon-btn" data-a="gvValueMenu" data-value="${esc(v)}" aria-haspopup="menu" aria-expanded="${p.menu === v}" aria-label="${phrase`Actions for ${esc(v)}`}" ${editable ? '' : 'disabled'}>${ic('more')}</button>${p.menu === v ? `<div class="gv-menu" role="menu"><button type="button" role="menuitem" class="menu-item" data-a="gvValueDelete" data-value="${esc(v)}">${phrase`Delete value`}</button></div>` : ''}</td></tr>`).join('');
  const assets = tag.assets;
  const aq = (p.assetQuery || '').trim().toLowerCase(), types = [...new Set((assets || []).map(a => a.type).filter(Boolean))], shown = (assets || []).filter(a => (!p.assetType || a.type === p.assetType) && (!aq || `${a.name} ${a.location} ${a.value}`.toLowerCase().includes(aq)));
  const assetRows = shown.map(a => `<tr><td>${esc(a.name ?? '')}</td><td>${esc(a.type ?? '')}</td><td>${esc(a.location ?? '')}</td><td>${esc(a.value ?? '')}</td></tr>`).join('');
  return `<div class="gv-two"><div class="gv-main">
    <section class="gv-block"><h3>${phrase`Description`} <button type="button" class="icon-btn" data-a="gvDescriptionOpen" aria-label="${phrase`Edit description`}" ${editable ? '' : 'disabled'}>${ic('Edit')}</button></h3><p>${tag.description ? esc(tag.description) : `<span class="gv-muted">${phrase`No description`}</span>`}</p></section>
    <section class="gv-block"><h3>${phrase`Allowed values ${infoTip(phrase('If a tag has allowed values, only those values can be assigned to objects.'))}`}</h3><div class="gv-toolbar"><button type="button" class="btn" data-a="gvValueAddOpen" ${editable ? '' : 'disabled'}>+ ${phrase`Add value`}</button><label class="gv-filter"><input type="search" aria-label="${phrase`Filter values`}" placeholder="${phrase`Filter values`}" value="${esc(p.valueQuery || '')}" data-in="gvValueFilter" data-focus="gv-value-filter"></label><span class="gv-count">${phrase`${tag.values.length} value`}${tag.values.length === 1 ? '' : 's'}</span><span class="gv-spacer"></span>${selected.size ? `<button type="button" class="btn" data-a="gvValuesDelete">${phrase`Delete ${selected.size}`}</button>` : ''}</div>${tag.values.length ? `<table class="catalog-landing-table gv-table"><thead><tr><th class="gv-check"></th><th scope="col">${phrase`Value`}</th><th></th></tr></thead><tbody>${valueRows}</tbody></table>` : `<p class="gv-muted">${phrase`No allowed values: any value can be assigned.`}</p>`}</section>
    <section class="gv-block"><h3>${phrase`Tagged assets ${infoTip(phrase('Objects that carry this tag.'))}`}</h3><div class="gv-toolbar"><label class="gv-filter"><input type="search" aria-label="${phrase`Filter`}" placeholder="${phrase`Filter`}" value="${esc(p.assetQuery || '')}" data-in="gvAssetFilter" data-focus="gv-asset-filter"></label><label class="gv-select"><span class="sr-only">${phrase`Type`}</span><select aria-label="${phrase`Type`}" data-in="gvAssetType"><option value="">${phrase`Type`}</option>${types.map(t => `<option value="${esc(t)}" ${t === p.assetType ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label></div>${assets === null ? `<p class="gv-muted">${phrase`The list of tagged assets is not available.`}</p>` : shown.length ? `<table class="catalog-landing-table gv-table"><thead><tr><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Type`}</th><th scope="col">${phrase`Location`}</th><th scope="col">${phrase`Value`}</th></tr></thead><tbody>${assetRows}</tbody></table>` : `<div class="gv-empty"><strong>${phrase`No assets found`}</strong><p>${phrase`Please adjust your filters or tag an asset`}</p></div>`}</section>
  </div><aside class="gv-aside"><section class="gv-block"><h3>${phrase`Details`}</h3><dl><dt>${phrase`Created`}</dt><dd>${esc(ago(tag.createdAt))}</dd><dt>${phrase`Last updated`}</dt><dd>${esc(ago(tag.updatedAt))}</dd></dl></section><section class="gv-block"><h3>${phrase`Tag propagation ${infoTip(phrase('Automatically propagates this governed tag when data is derived or updated for consistent governance'))}`}</h3><dl><dt>${phrase`Status`}</dt><dd><span class="gv-status ${tag.propagation ? 'on' : ''}"><span aria-hidden="true">${tag.propagation ? '●' : '○'}</span> ${tag.propagation ? phrase('Enabled') : phrase('Disabled')}</span></dd></dl><button type="button" class="btn" data-a="gvPropagationOpen" ${editable ? '' : 'disabled'}>${tag.propagation ? phrase('Edit') : phrase('Enable')}</button></section></aside></div>`;
}

// ---- Dialogs ----
registerDialog('gvCreate', d => modal({
  title: phrase('Create governed tag'), submit: 'gvCreateSubmit', busy: d.busy, close: 'gvDialogClose', wide: true,
  body: `<p class="catalog-form-help">${phrase`Creating a governed tag will define a tag policy with a set of allowed values and permissions for who can manage and apply the tag`}</p>
   <label class="form-field">${phrase`Tag key`}*<input name="key" value="${esc(d.key)}" maxlength="256" data-in="gvCreateKey" data-focus="gv-create-key" autocomplete="off" spellcheck="false" aria-invalid="${!!d.keyError}"></label>${d.keyError ? `<div class="form-error" role="alert">${esc(d.keyError)}</div>` : ''}
   <label class="form-field">${phrase`Description`}<textarea name="description" rows="3" maxlength="${TAG_LIMITS.description}" data-in="gvCreateDescription" data-focus="gv-create-description">${esc(d.description)}</textarea></label>
   <div class="gv-values" role="group" aria-label="${phrase`Allowed values`}"><span class="gv-label">${phrase`Allowed values`}</span>${d.values.map((v, i) => `<div class="gv-value-row"><input value="${esc(v)}" maxlength="${TAG_LIMITS.valueLength}" aria-label="${phrase`Allowed value ${i + 1}`}" data-in="gvCreateValue" data-index="${i}" data-focus="gv-create-value-${i}" autocomplete="off"><button type="button" class="icon-btn" data-a="gvCreateValueRemove" data-index="${i}" aria-label="${phrase`Remove value ${i + 1}`}">${ic('Delete')}</button></div>`).join('')}</div>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn primary" ${d.busy || !d.key.trim() || d.keyError ? 'disabled' : ''}>${phrase`Create`}</button>`,
}));
registerDialog('gvDescription', d => modal({
  title: phrase('Edit description'), submit: 'gvDescriptionSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<label class="form-field">${phrase`Description`}<textarea name="description" rows="5" maxlength="${TAG_LIMITS.description}" data-in="gvDescriptionText" data-focus="gv-description">${esc(d.text)}</textarea></label>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn primary" ${d.busy ? 'disabled' : ''}>${phrase`Save`}</button>`,
}));
registerDialog('gvValue', d => modal({
  title: phrase('Add value'), submit: 'gvValueSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<label class="form-field">${phrase`Value`}*<input name="value" value="${esc(d.text)}" maxlength="${TAG_LIMITS.valueLength}" data-in="gvValueText" data-focus="gv-value" autocomplete="off"></label>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn primary" ${d.busy || !d.text.trim() ? 'disabled' : ''}>${phrase`Add`}</button>`,
}));
registerDialog('gvPropagation', d => modal({
  title: phrase('Configure tag propagation'), submit: 'gvPropagationSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<label class="catalog-choice gv-switch"><input type="checkbox" role="switch" name="propagation" data-in="gvPropagationToggle" ${d.on ? 'checked' : ''}> ${phrase`Automatically propagates this governed tag when data is derived or updated for consistent governance`}</label>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn primary" ${d.busy ? 'disabled' : ''}>${phrase`Save`}</button>`,
}));
registerDialog('gvDelete', d => modal({
  title: phrase('Delete governed tag'), submit: 'gvDeleteSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<p class="gv-alert"><span aria-hidden="true">⚠</span> ${phrase`Deleting this governed tag will delete its tag policy and any associated domain. Existing tag assignments will remain, but the permissions defined by the policy will no longer be enforced.`}</p>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn gv-danger" ${d.busy ? 'disabled' : ''}>${phrase`Delete`}</button>`,
}));
registerDialog('gvValuesDelete', d => modal({
  title: d.values.length === 1 ? phrase('Delete allowed value') : phrase('Delete allowed values'), submit: 'gvValuesDeleteSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<p>${phrase`Are you sure you want to delete the allowed value${d.values.length === 1 ? '' : 's'} ${d.values.map(v => `<strong>${esc(v)}</strong>`).join(', ')} for`} <strong>${esc(state().detail?.tag?.key || '')}</strong>${phrase`? This operation cannot be undone.`}</p>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn gv-danger" ${d.busy ? 'disabled' : ''}>${phrase`Delete`}</button>`,
}));

// Saves the tag with a change and reloads the page copy.
async function saveTag(d, change, message) {
  const p = state().detail, next = {...p.tag, ...change};
  d.busy = true; d.error = null; render();
  try {
    const saved = await governedTags.save(next);
    p.tag = {...saved, assets: p.tag.assets}; p.selected = []; p.menu = null;
    const row = state().items?.findIndex(t => t.id === saved.id); if (row >= 0) state().items[row] = saved;
    d.busy = false; closeDialog(); if (message) toast(message);
  } catch (error) { d.busy = false; d.error = refuse(error); render(); }
}
const tagOfPage = () => state().detail?.tag;
const draftValues = d => d.values.map(v => v.trim()).filter(Boolean);

export const GT = {
  gvReload() { loadGovernedTagsRoute(); },
  gvBannerClose() { state().bannerHidden = true; render(); },
  gvKind(el) { const u = state(); u.kind = el.dataset.value; u.page = 1; render(); },
  gvPage(el) { state().page = Number(el.dataset.value) || 1; render(); },
  gvDialogClose() { closeDialog(); },
  gvCreateOpen() { openDialog('gvCreate', {key: '', keyError: '', description: '', values: ['']}); document.querySelector('[data-focus="gv-create-key"]')?.focus(); },
  gvCreateValueRemove(el) { const d = dialogOf('gvCreate'); if (!d) return; d.values.splice(Number(el.dataset.index), 1); if (!d.values.length) d.values.push(''); render(); },
  gvDescriptionOpen() { const tag = tagOfPage(); if (tag && !tag.system) openDialog('gvDescription', {text: tag.description}); },
  gvValueAddOpen() { openDialog('gvValue', {text: ''}); },
  gvPropagationOpen() { const tag = tagOfPage(); if (tag && !tag.system) openDialog('gvPropagation', {on: tag.propagation}); },
  gvDeleteOpen() { const tag = tagOfPage(); if (tag && !tag.system) openDialog('gvDelete', {key: tag.key}); },
  gvValueMenu(el) { const p = state().detail; p.menu = p.menu === el.dataset.value ? null : el.dataset.value; render(); },
  gvValueDelete(el) { openDialog('gvValuesDelete', {values: [el.dataset.value]}); state().detail.menu = null; },
  gvValuesDelete() { const p = state().detail; if (p.selected.length) openDialog('gvValuesDelete', {values: [...p.selected]}); },
};
export const GTI = {
  gvFilter(el) { const u = state(); u.query = el.value; u.page = 1; redraw(el); },
  gvAssetFilter(el) { state().detail.assetQuery = el.value; redraw(el); },
  gvAssetType(el) { state().detail.assetType = el.value; render(); },
  gvValueFilter(el) { state().detail.valueQuery = el.value; redraw(el); },
  gvValueSelect(el) { const p = state().detail, s = new Set(p.selected); el.checked ? s.add(el.dataset.value) : s.delete(el.dataset.value); p.selected = [...s]; render(); },
  gvCreateKey(el) { const d = dialogOf('gvCreate'); if (!d) return; d.key = el.value; d.keyError = keyProblem(el.value); redraw(el); },
  gvCreateDescription(el) { const d = dialogOf('gvCreate'); if (d) d.description = el.value; },
  gvCreateValue(el) {
    const d = dialogOf('gvCreate'); if (!d) return;
    const i = Number(el.dataset.index); d.values[i] = el.value;
    // A new empty row appears as soon as the last one has text.
    if (i === d.values.length - 1 && el.value && d.values.length < TAG_LIMITS.values) d.values.push('');
    redraw(el);
  },
  gvDescriptionText(el) { const d = dialogOf('gvDescription'); if (d) d.text = el.value; },
  gvValueText(el) { const d = dialogOf('gvValue'); if (d) { d.text = el.value; redraw(el); } },
  gvPropagationToggle(el) { const d = dialogOf('gvPropagation'); if (d) d.on = el.checked; },
};
export const GTS = {
  async gvCreateSubmit() {
    const d = dialogOf('gvCreate'); if (!d || d.busy) return;
    const key = d.key, problem = keyProblem(key), values = draftValues(d);
    if (!key.trim()) { d.error = phrase('Enter the tag key.'); render(); return; }
    if (problem) { d.keyError = problem; render(); return; }
    if (new Set(values).size !== values.length) { d.error = phrase('Each allowed value can appear only once.'); render(); return; }
    d.busy = true; d.error = null; render();
    try {
      const created = await governedTags.create({key, description: d.description.trim(), values});
      d.busy = false; closeDialog(); toast(phrase('Governed tag created'));
      const u = state(); u.items = [...(u.items || []), created].sort((a, b) => a.key.localeCompare(b.key)); render();
    } catch (error) { d.busy = false; d.error = refuse(error); render(); }
  },
  async gvDescriptionSubmit() { const d = dialogOf('gvDescription'); if (d && !d.busy) await saveTag(d, {description: d.text.trim()}, phrase('Description saved')); },
  async gvValueSubmit() {
    const d = dialogOf('gvValue'), tag = tagOfPage(); if (!d || d.busy || !tag) return;
    const value = d.text.trim();
    if (tag.values.includes(value)) { d.error = phrase('This value already exists.'); render(); return; }
    if (tag.values.length >= TAG_LIMITS.values) { d.error = phrase`A governed tag has at most ${TAG_LIMITS.values} values.`; render(); return; }
    await saveTag(d, {values: [...tag.values, value]}, phrase('Value added'));
  },
  async gvPropagationSubmit() { const d = dialogOf('gvPropagation'); if (d && !d.busy) await saveTag(d, {propagation: d.on}, phrase('Tag propagation saved')); },
  async gvValuesDeleteSubmit() { const d = dialogOf('gvValuesDelete'), tag = tagOfPage(); if (d && !d.busy && tag) await saveTag(d, {values: tag.values.filter(v => !d.values.includes(v))}, phrase('Values deleted')); },
  async gvDeleteSubmit() {
    const d = dialogOf('gvDelete'), tag = tagOfPage(); if (!d || d.busy || !tag) return;
    d.busy = true; d.error = null; render();
    try { await governedTags.remove(tag); d.busy = false; closeDialog(); toast(phrase('Governed tag deleted')); location.hash = '#/catalog?govern=tags'; }
    catch (error) { d.busy = false; d.error = refuse(error); render(); }
  },
};
export {KEY_ERROR};
// Enter in a value box of Create governed tag moves to a new line of value (as in the reference product); it never submits the form.
if (!window.__gvValueEnter) {
  window.__gvValueEnter = true;
  document.addEventListener('keydown', event => {
    const el = event.target;
    if (event.key !== 'Enter' || event.isComposing || !el?.matches?.('[data-in="gvCreateValue"]')) return;
    const d = dialogOf('gvCreate'); if (!d) return;
    event.preventDefault();
    const next = Number(el.dataset.index) + 1;
    if (d.values.length <= next && d.values.length < TAG_LIMITS.values) d.values.push('');
    render();
    document.querySelector(`[data-focus="gv-create-value-${next}"]`)?.focus();
  });
}
