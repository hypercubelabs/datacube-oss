// Functions of the Catalog (DAT-102): the Functions list of a schema, the page of a function (Overview, Permissions, Policies) and the
// ONE function picker ("fx Select function") used by New policy, Add filter and Add column mask.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc, focus} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {toast} from '../ui/toast.js';
import {functions, when} from '../services/governance-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {personLabel} from '../services/people.js';
import {sortObjects} from '../components/catalog-object.js';
import {permissionsSection} from '../components/permissions-section.js';
import {tagsSection} from '../components/tags-editor.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';
import {gov, openDialog, closeDialog, dialogOf, registerDialog, modal, errorLine, errorText, redraw} from './governance-core.js';
import {policiesTab} from './policies.js';
import {signature} from './function-chooser.js';
import {certificationApi} from '../services/catalog-meta-api.js';
import {activityApi, favoriteKey} from '../services/activity-api.js';
import {certificationBadge} from '../components/catalog-certification.js';
import {starIcon} from '../components/star-icon.js';

const state = () => gov().fn;
const owner = fn => fn.owner ? personLabel(fn.owner) : '—';

// ---- Functions list of a schema (Catalog > schema > Functions) ----
export function schemaFunctions(object) {
  const l = state().list;
  if (!l || l.key !== object.id) { state().list = {key: object.id, status: 'loading', items: [], error: null}; queueMicrotask(() => loadList(object)); return `<p class="catalog-form-help" role="status">${phrase`Loading functions…`}</p>`; }
  if (l.status === 'loading') return `<p class="catalog-form-help" role="status">${phrase`Loading functions…`}</p>`;
  if (l.status === 'error') return `<div class="catalog-message" role="alert"><strong>${phrase`Unable to load functions`}</strong><p>${esc(l.error)}</p><button class="btn" data-a="gvFnListRetry" data-id="${esc(object.id)}">${phrase`Try again`}</button></div>`;
  const q = String(S.ui.catalog?.objectQuery || '').trim().toLowerCase(), rows = sortObjects(l.items.filter(f => !q || `${f.name} ${f.comment}`.toLowerCase().includes(q)), S.ui.catalog?.objectSort, {owner, popularity: () => null});
  if (!rows.length) return `<div class="catalog-empty" role="status"><strong>${l.items.length ? phrase('No matching results') : phrase('No functions')}</strong></div>`;
  return `<table class="catalog-landing-table catalog-object-table has-extra"><caption class="sr-only">${phrase`${esc(object.name)} functions`}</caption><thead><tr><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Owner`}</th><th scope="col">${phrase`Created at`}</th><th scope="col">${phrase`Comment`}</th></tr></thead><tbody>${rows.map(f => `<tr><td><a href="#/catalog?function=${encodeURIComponent(f.id)}"><span class="catalog-row-icon small">${resourceTypeIcon('Function')}</span>${esc(f.name)}</a></td><td>${esc(owner(f))}</td><td>${esc(when(f.createdAt))}</td><td>${esc(f.comment) || '—'}</td></tr>`).join('')}</tbody></table>`;
}
async function loadList(object) {
  const l = state().list;
  try { l.items = await functions.list(object.catalog || object.id.split('.')[0], object.name); l.status = 'ready'; }
  catch (error) { l.status = 'error'; l.error = errorText(error); }
  render();
}
export const functionCount = object => { const l = state().list; return l && l.key === object.id && l.status === 'ready' ? l.items.length : null; };

// ---- Page of a function ----
const TABS = ['Overview', 'Permissions', 'Policies'];
const hrefOf = (fn, tab) => `#/catalog?function=${encodeURIComponent(fn.id)}${tab && tab !== 'Overview' ? `&tab=${tab}` : ''}`;
const bool = v => v ? phrase('True') : phrase('False');
export function functionPage() {
  const id = S.ui.params.function, tab = TABS.includes(S.ui.params.tab) ? S.ui.params.tab : 'Overview', p = state().page;
  if (!p || p.id !== id) { state().page = {id, status: 'loading', fn: null, error: null}; queueMicrotask(() => loadFunction(id)); }
  const crumbs = fn => { const [c, s] = id.split('.'); return `<nav class="catalog-breadcrumbs" aria-label="${phrase`Breadcrumb`}"><a href="#/catalog">${phrase`Catalog Explorer`}</a><span aria-hidden="true">›</span><a href="#/catalog?catalog=${encodeURIComponent(c)}">${esc(c)}</a><span aria-hidden="true">›</span><a href="#/catalog?schema=${encodeURIComponent(`${c}.${s}`)}">${esc(s)}</a></nav>`; };
  const page = state().page;
  if (page.status === 'loading') return `<section class="catalog-object catalog-table-detail gv-function">${crumbs()}<p class="catalog-form-help" role="status">${phrase`Loading function…`}</p></section>`;
  if (page.status === 'error') return `<section class="catalog-object catalog-table-detail gv-function">${crumbs()}<div class="catalog-message" role="alert"><strong>${phrase`Unable to load this function`}</strong><p>${esc(page.error)}</p><button class="btn" data-a="gvFnReload">${phrase`Try again`}</button></div></section>`;
  const fn = page.fn, caret = '<span class="icon" aria-hidden="true">▾</span>';
  const body = tab === 'Permissions' ? permissionsSection({kind: 'function', id: fn.id, name: fn.id})
    : tab === 'Policies' ? policiesTab({key: `function:${fn.id}`, securable: `schema:${fn.catalog}.${fn.schema}`, label: 'Function', name: fn.id, entity: `${fn.catalog}.${fn.schema}`, filter: pol => [fn.id, fn.name].includes(pol.functionName)})
    : overview(fn);
  return `<section class="catalog-object catalog-table-detail gv-function">${crumbs()}<header><div class="catalog-page-header"><button class="icon-btn catalog-panel-toggle" data-a="catalogPanel" aria-label="${phrase`Toggle catalog browser`}">${ic('Toggle navigation')}</button><span class="catalog-title-icon">${resourceTypeIcon('Function')}</span><h1>${esc(fn.name)}</h1>${certificationBadge(fn)}<button class="icon-btn" data-a="catalogCopy" data-value="${esc(fn.id)}" aria-label="${phrase`Copy ${esc(fn.id)}`}">${ic('Copy')}</button><button class="icon-btn catalog-favorite" data-a="gvFnFavorite" aria-pressed="${!!page.favorite}" aria-label="${page.favorite ? FAVORITE_LABELS[1] : FAVORITE_LABELS[0]}" ${page.favoriteBusy ? 'disabled' : ''}>${starIcon(!!page.favorite)}</button></div><div class="catalog-object-actions"><button class="icon-btn" data-a="catalogMenu" data-menu="catalogFunctionActions" aria-haspopup="menu" aria-label="${phrase`Actions`}">${ic('more')}</button><button class="btn" data-a="catalogMenu" data-menu="catalogFunctionShare" aria-haspopup="menu">${phrase`Share ${caret}`}</button></div></header><div class="catalog-tabs" role="tablist" aria-label="${phrase`Function views`}">${TABS.map(name => `<a role="tab" aria-selected="${name === tab}" href="${hrefOf(fn, name)}">${name}</a>`).join('')}</div><div role="tabpanel" aria-label="${tab}">${body}</div></section>`;
}
function overview(fn) {
  const row = (label, value) => `<tr><th scope="row">${label}</th><td>${value}</td></tr>`;
  const params = fn.parameters.length ? fn.parameters.map(p => `${esc(p.name)}: ${esc(p.type)}`).join('<br>') : '—';
  return `<div class="catalog-object-layout"><div class="catalog-object-main">
   <section class="catalog-object-description"><h3>${phrase`Description`} <button class="icon-btn" data-a="gvFnDescriptionOpen" aria-label="${phrase`Edit description`}">${ic('Edit')}</button></h3>${fn.comment ? `<p>${esc(fn.comment)}</p>` : `<p class="gv-muted">${phrase`No description`}</p>`}</section>
   <section class="gv-block"><h3>${phrase`Definition`}</h3><div class="gv-code"><span class="gv-code-lang">${esc(fn.language)}</span><pre><code>${esc(fn.body)}</code></pre></div></section>
   <section class="gv-block"><h3>${phrase`Function metadata`}</h3><table class="gv-kv"><tbody>${row(phrase('Parameters'), params)}${row(phrase('Type'), 'SCALAR')}${row(phrase('Return type'), esc(fn.returnType || '—'))}${row(phrase('Language'), esc(fn.language))}${row(phrase('Deterministic'), bool(fn.deterministic))}</tbody></table></section>
   <section class="gv-block"><h3>${phrase`Details`}</h3><table class="gv-kv"><tbody>${row(phrase('Parameter Style'), 'S')}${row(phrase('Sql Data Access'), 'CONTAINS_SQL')}${row(phrase('Security Type'), 'DEFINER')}${row(phrase('Specific Name'), esc(fn.name))}${row(phrase('Created At'), esc(when(fn.createdAt)))}${row(phrase('Created By'), esc(fn.createdBy ? personLabel(fn.createdBy) : '—'))}${row(phrase('Updated At'), esc(when(fn.updatedAt)))}${row(phrase('Updated By'), esc(fn.updatedBy ? personLabel(fn.updatedBy) : '—'))}${row(phrase('Function Id'), esc(fn.functionId || '—'))}</tbody></table></section>
  </div><aside class="catalog-object-about"><section><h3>${phrase`About this function`}</h3><dl><dt>${phrase`Owner`}</dt><dd>${esc(owner(fn))}</dd><dt>${phrase`Language`}</dt><dd>${esc(fn.language)}</dd></dl></section>${tagsSection({kind: 'function', id: fn.id, name: fn.name})}</aside></div>`;
}
async function loadFunction(id) {
  const page = state().page;
  try {
    page.fn = await functions.get(id); page.status = 'ready'; void activityApi.record('function', page.fn.id);
    // Certification (function system tag) and person's favorite: each in your owner; if it fails, the page goes on without them.
    const [cert, favorites] = await Promise.all([certificationApi.get('function', id).catch(() => null), activityApi.favoriteKeys().catch(() => null)]);
    if (cert) Object.assign(page.fn, {certification: cert.certification, certificationEtag: cert.etag});
    if (favorites) page.favorite = favorites.has(favoriteKey('function', id));
  }
  catch (error) { page.status = 'error'; page.error = error?.status === 404 ? phrase('This function was not found or is not available to you.') : errorText(error); }
  if (S.ui.params?.function === id) render();
}
registerDialog('gvFnDescription', d => modal({
  title: phrase('Edit description'), submit: 'gvFnDescriptionSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<label class="form-field">${phrase`Description`}<textarea rows="5" maxlength="2000" data-in="gvFnDescriptionText" data-focus="gv-fn-description">${esc(d.text)}</textarea></label>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn primary" ${d.busy ? 'disabled' : ''}>${phrase`Save`}</button>`,
}));
registerDialog('gvFnDelete', d => modal({
  title: phrase`Delete function ${d.name}`, submit: 'gvFnDeleteSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<p class="gv-alert"><span aria-hidden="true">⚠</span> ${phrase`Policies, row filters and column masks that use this function make queries on their tables fail until they are changed.`}</p>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn gv-danger" ${d.busy ? 'disabled' : ''}>${phrase`Delete`}</button>`,
}));

const FAVORITE_LABELS = [phrase('Add to favorites'), phrase('Remove from favorites')];
export const FA = {
  async gvFnFavorite() {
    const page = state().page, fn = page?.fn; if (!fn || page.favoriteBusy) return;
    const on = !page.favorite; page.favoriteBusy = true; render();
    try { const saved = await activityApi.setFavorite('function', fn.id, on); page.favorite = on; const activity = S.ui.catalog?.activity; if (activity) { const other = activity.favorites.filter(item => !(item.type === 'Function' && item.id === fn.id)); activity.favorites = on ? [...other, {id: fn.id, name: fn.name, type: 'Function', catalog: fn.catalog, schema: fn.schema, at: saved?.at || null}] : other; } }
    catch (error) { toast(errorText(error), true); }
    finally { page.favoriteBusy = false; render(); }
  },
  gvFnListRetry(el) { state().list = null; render(); },
  gvFnReload() { state().page = null; render(); },
  gvFnDescriptionOpen() { const fn = state().page?.fn; if (fn) openDialog('gvFnDescription', {text: fn.comment}); },
  gvFnDelete() { const fn = state().page?.fn; if (fn) { closeDialogsMenu(); openDialog('gvFnDelete', {name: fn.id}); } },
};
function closeDialogsMenu() { /* menus close themselves when an action runs */ }
export const FI = {
  gvFnDescriptionText(el) { const d = dialogOf('gvFnDescription'); if (d) d.text = el.value; },
};
export const FS = {
  async gvFnDescriptionSubmit() {
    const d = dialogOf('gvFnDescription'), page = state().page; if (!d || d.busy) return;
    d.busy = true; d.error = null; render();
    try { page.fn = await functions.save(page.fn.catalog, page.fn.schema, page.fn.name, {...page.fn, comment: d.text.trim()}, `"${page.fn.revision}"`); d.busy = false; closeDialog(); toast(phrase('Description saved')); }
    catch (error) { d.busy = false; d.error = errorText(error); render(); }
  },
  async gvFnDeleteSubmit() {
    const d = dialogOf('gvFnDelete'), fn = state().page?.fn; if (!d || d.busy || !fn) return;
    d.busy = true; render();
    try { await functions.remove(fn); d.busy = false; gov().dialog = null; state().list = null; state().page = null; toast(phrase('Function deleted')); location.hash = `#/catalog?schema=${encodeURIComponent(`${fn.catalog}.${fn.schema}`)}`; }
    catch (error) { d.busy = false; d.error = errorText(error); render(); }
  },
};
export {focus, signature};
