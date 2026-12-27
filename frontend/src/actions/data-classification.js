// Data Classification: the catalog dialog (Enable / edit), the Govern > Data Classification page, Manage catalogs and the Review panel.
// State: S.ui.dc (page) and S.ui.overlay (dialogs and panels, types dcCatalog, dcManage, dcReview, dcErrors, dcClassifiers...).
// Custom classifiers live in data-classification-classifiers.js and are merged here.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {catalogApi} from '../services/catalog-api.js';
import {loadPeople} from '../services/people.js';
import {functions} from '../services/governance-api.js';
import {dataClassificationApi as api, policyPrefill} from '../services/data-classification-api.js';
import {setDcConfig, loadDcConfig} from './data-classification-config.js';
import {dcCatalogDialog} from '../components/data-classification-catalog.js';
import {dataClassificationPage, manageCatalogsPanel, reviewPanel, errorsDialog, computeDialog, PAGE_SIZE} from '../components/data-classification-page.js';
import {computePools} from '../services/compute-pools-api.js';
import {phrase, t} from '../core/i18n.js';
import {CMA} from './catalog-menus.js';
import {startPolicyDraft, closePolicyDraft, policyPanelBody} from './policies.js';
import {dialogHtml} from './governance-core.js';
import {dcIcon} from '../components/data-classification-parts.js';
import {CLA, CLI, classifierOverlay, openFromUrl, resetClassifiers} from './data-classification-classifiers.js';

let controller, pollTimer;
const EMPTY = Object.freeze({items: [], suspended: [], enabledCatalogs: 0, tablesScanned: 0, scanState: 'not_started', tablesScannedByDay: []});
export const dcState = () => S.ui.dc ||= {status: 'idle', error: null, catalogs: [], catalog: '', catalogQuery: '', menu: null, results: null, config: null, q: '', kind: 'all', frameworks: new Set(), scanning: false, errorScans: []};
const onPage = () => S.ui.route === 'data-classification';
const failure = error => error?.message || phrase('The operation was not confirmed.');
const bad = error => error?.name === 'AbortError';

// URL parameters of the page (catalog, classification_tag, customClassifier...) without triggering a route change.
export function urlParam(patch) {
  const [path, query = ''] = location.hash.replace(/^#/, '').split('?'), params = new URLSearchParams(query);
  for (const [k, v] of Object.entries(patch)) { if (v) params.set(k, v); else params.delete(k); }
  const text = params.toString();
  history.replaceState(null, '', location.pathname + location.search + '#' + path + (text ? '?' + text : ''));
  S.ui.params = Object.fromEntries(params);
  if (S.ui.dc) S.ui.dc.openedFromUrl = deepLink(S.ui.params);
}
// Panel or screen the address asks for (Review of a class, create or open classifier); empty when none.
const deepLink = params => [params.classification_tag, params.customClassifier, params.customClassifierTag].filter(Boolean).join('|');

export function cancelDc() { controller?.abort(); controller = null; clearTimeout(pollTimer); }
export async function loadDc({quiet = false} = {}) {
  cancelDc();
  const c = controller = new AbortController(), signal = c.signal, u = dcState(), current = () => controller === c && onPage();
  const p = S.ui.params || {};
  if (!quiet) { if (p.catalog !== undefined) u.catalog = p.catalog; u.status = 'loading'; u.error = null; u.menu = null; render(); }
  try {
    const catalogs = await api.catalogs(signal).catch(error => { if (bad(error)) throw error; return []; });
    if (!current()) return;
    u.catalogs = catalogs;
    const catalog = u.catalog || undefined;
    const [results, config, errorScans, compute] = await Promise.all([
      api.results({catalog}, signal).catch(error => { if (bad(error)) throw error; if (error.status === 404) return EMPTY; throw error; }),
      catalog ? api.config(catalog, signal).then(r => r.config).catch(error => { if (bad(error)) throw error; return null; }) : null,
      api.scans({status: 'error', catalog}, signal).catch(error => { if (bad(error)) throw error; return []; }),
      api.settings(signal).catch(error => { if (bad(error)) throw error; return null; }),
    ]);
    if (!current()) return;
    Object.assign(u, {results, config, errorScans, compute, status: 'ready', error: null});
    if (results.scanState === 'in_progress' || config?.scanInProgress) pollTimer = setTimeout(() => { if (current()) void loadDc({quiet: true}); }, 10000);
  } catch (error) { if (bad(error) || !current()) return; if (!quiet) { u.status = 'error'; u.error = failure(error); } }
  if (!current()) return;
  render();
  // Open the requested panel on entry or when the URL changes through a pasted link or browser navigation.
  const link = deepLink(S.ui.params || {});
  if (!quiet && link && link !== u.openedFromUrl) { u.openedFromUrl = link; openFromUrl(S.ui.params || {}, reviewOpenByKey); }
}
export function resetDc() { cancelDc(); S.ui.dc = null; resetClassifiers(); }

// "New policy" of the Review panel: the SAME form of the Policies page (actions/policies.js), drawn inside a panel on top of the Review (← New Policy, ×).
// There is one policy editor; this only prefills it (a column mask over the class tag) and says what happens when it ends.
export function openClassificationPolicy(prefill) {
  const review = S.ui.overlay; if (review?.type !== 'dcReview') return;
  openOverlay('dcPolicy', null);
  const o = Object.assign(S.ui.overlay, {prev: review, host: null});
  o.host = {
    onDone: () => { toast(phrase('Policy created.')); closePolicyDraft(o.host); backToReview(o, true); },
    onCancel: () => { closePolicyDraft(o.host); backToReview(o, false); },
  };
  renderOverlay(); void startPolicyDraft(prefill, o.host);
}
function backToReview(o, reload) {
  if (S.ui.overlay !== o) return;
  const review = o.prev; S.ui.overlay = review; render();
  if (reload && review) void loadReview(review, true);
}
function policyPanel(o) {
  return `<div class="dc-drawer-wrap" data-modal-root><aside class="dc-drawer dc-drawer-wide" role="dialog" aria-modal="true" aria-labelledby="dc-policy-title"><header><button class="icon-btn" data-a="dcPolicyBack" aria-label="${phrase`Back to the review`}">${dcIcon.back}</button><h2 id="dc-policy-title">${phrase`New Policy`}</h2><span class="dc-spacer"></span><button class="icon-btn" data-a="dcPolicyClose" aria-label="${phrase`Close`}">${dcIcon.close}</button></header><div class="dc-drawer-body">${policyPanelBody(o.host, 'dcPolicyBack') || `<p class="catalog-form-help" role="status">${phrase`Loading…`}</p>`}</div></aside>${dialogHtml()}</div>`;
}

// ---- catalog dialog -----------------------------------------------------------------------------------------------
const dlg = () => S.ui.overlay?.type === 'dcCatalog' ? S.ui.overlay : null;
const lift = (o, fn) => { if (S.ui.overlay === o) fn(); };
async function loadTables(o, name) {
  o.tables[name] = {status: 'loading'}; renderOverlay();
  try { const [items, fns] = await Promise.all([catalogApi.listTables(o.catalog, name), functions.list(o.catalog, name).catch(() => [])]); lift(o, () => { o.tables[name] = {status: 'ready', items, functions: fns}; renderOverlay(); }); }
  catch (error) { lift(o, () => { o.tables[name] = {status: 'error', error: failure(error)}; renderOverlay(); }); }
}
async function loadColumns(o, table) {
  o.columns[table] = {status: 'loading'}; renderOverlay();
  try { const detail = await catalogApi.getTable(table); lift(o, () => { o.columns[table] = {status: 'ready', items: detail.columns}; renderOverlay(); }); }
  catch (error) { lift(o, () => { o.columns[table] = {status: 'error', error: failure(error)}; renderOverlay(); }); }
}
async function openCatalogDialog(el) {
  const name = el.dataset.id;
  openOverlay('dcCatalog', el);
  const o = Object.assign(S.ui.overlay, {catalog: name, status: 'loading', schemaStatus: 'loading', schemas: [], tables: {}, columns: {}, expanded: new Set(), draft: {enabled: true, scope: 'all', schemas: [], checked: new Set()}, etag: null, saving: false, saveError: null});
  renderOverlay();
  try {
    const [{config, etag}, schemas] = await Promise.all([api.config(name), catalogApi.listSchemas(name)]);
    lift(o, () => {
      const names = schemas.map(s => s.name).filter(n => n !== 'information_schema');
      o.schemas = schemas.filter(s => s.name !== 'information_schema'); o.etag = etag; o.config = config;
      const scope = config.enabled ? config.scope : 'all', excluded = new Set(config.excludedSchemas || []), selected = new Set(config.schemas || []);
      o.draft = {enabled: true, scope, schemas: names, checked: new Set(names.filter(n => config.enabled && scope === 'selected' ? selected.has(n) : !excluded.has(n)))};
      o.status = 'ready'; o.schemaStatus = 'ready'; renderOverlay();
    });
  } catch (error) { lift(o, () => { o.status = 'error'; o.error = failure(error); renderOverlay(); }); }
}
async function saveCatalog() {
  const o = dlg(); if (!o || o.saving) return;
  o.saving = true; o.saveError = null; renderOverlay();
  try {
    const {config, etag} = await api.saveConfig(o.catalog, o.draft, o.etag);
    setDcConfig(o.catalog, config, etag);
    closeOverlay(); toast(config.enabled ? phrase`Data Classification enabled for ${o.catalog}.` : phrase`Data Classification disabled for ${o.catalog}.`);
    render(); if (onPage()) void loadDc({quiet: true});
  } catch (error) { lift(o, () => { o.saving = false; o.saveError = failure(error); renderOverlay(); }); }
}

// ---- Manage catalogs ----------------------------------------------------------------------------------------------
async function openManage(el) {
  openOverlay('dcManage', el);
  const o = Object.assign(S.ui.overlay, {status: 'loading', items: [], query: '', expanded: new Set(), saving: false, saveError: null});
  renderOverlay();
  try { const items = await api.catalogs(); lift(o, () => { o.items = items.map(c => ({catalog: c.catalog, enabled: c.enabled, draft: c.enabled, schemas: c.schemas || []})); o.status = 'ready'; renderOverlay(); }); }
  catch (error) { lift(o, () => { o.status = 'error'; o.error = failure(error); renderOverlay(); }); }
}
async function saveManage() {
  const o = S.ui.overlay; if (o?.type !== 'dcManage' || o.saving) return;
  const changes = o.items.filter(c => c.draft !== c.enabled); if (!changes.length) return;
  o.saving = true; o.saveError = null; renderOverlay();
  try {
    await api.saveCatalogs(changes.map(c => ({catalog: c.catalog, enabled: c.draft})));
    const enabled = o.items.filter(c => c.draft).map(c => c.catalog);
    for (const c of changes) void loadDcConfig(c.catalog);
    closeOverlay(); toast(changes.some(c => c.draft) ? phrase('Data Classification is scanning the enabled catalogs.') : phrase('Catalogs updated.'));
    const u = dcState(); if (!enabled.includes(u.catalog)) u.catalog = enabled.length === 1 ? enabled[0] : '';
    else if (!u.catalog && enabled.length === 1) u.catalog = enabled[0];
    urlParam({catalog: u.catalog}); void loadDc();
  } catch (error) { lift(o, () => { o.saving = false; o.saveError = failure(error); renderOverlay(); }); }
}

// ---- Review -------------------------------------------------------------------------------------------------------
async function loadReview(o, quiet = false) {
  if (!quiet) { o.status = 'loading'; renderOverlay(); }
  try { const [detail] = await Promise.all([api.detail(o.classKey, o.catalog || undefined), loadPeople()]); lift(o, () => { o.detail = detail; o.status = 'ready'; o.error = null; renderOverlay(); }); }
  catch (error) { lift(o, () => { if (!quiet) { o.status = 'error'; o.error = failure(error); renderOverlay(); } }); }
}
function reviewOpen(classKey, el) {
  const u = dcState(), row = u.results?.items.find(r => r.classKey === classKey);
  openOverlay('dcReview', el);
  const o = Object.assign(S.ui.overlay, {classKey, title: row?.name || classKey, catalog: u.catalog, status: 'loading', detail: null, tab: 'columns', page: 0, expanded: new Set(), menu: null, autoBusy: false, busyId: null});
  urlParam({classification_tag: classKey});
  renderOverlay(); void loadReview(o);
}
function reviewOpenByKey(classKey) { reviewOpen(classKey, null); }

// ---- closing ------------------------------------------------------------------------------------------------------
export function dcClose(options = {}) {
  const o = S.ui.overlay; if (!o || o.saving) return;
  const prev = o.prev, opener = closeOverlay();
  if (o.type === 'dcReview') urlParam({classification_tag: ''});
  if (o.type === 'dcPolicy') closePolicyDraft(o.host);
  if (o.type === 'dcClassifierForm' || o.type === 'dcClassifierDetail') urlParam({customClassifier: '', customClassifierTag: ''});
  if (prev) { S.ui.overlay = prev; if (prev.stale) void CLA.reloadPanel(prev); }
  render();
  if (options.restoreFocus !== false && opener) focus(opener);
}

// ---- overlay renderer ---------------------------------------------------------------------------------------------
export function dcOverlay(o) {
  if (o.type === 'dcCatalog') return dcCatalogDialog(o);
  if (o.type === 'dcManage') return manageCatalogsPanel(o);
  if (o.type === 'dcReview') return reviewPanel(o);
  if (o.type === 'dcErrors') return errorsDialog(o);
  if (o.type === 'dcCompute') return computeDialog(o);
  if (o.type === 'dcPolicy') return policyPanel(o);
  return classifierOverlay(o);
}
export const pageDataClassification = () => dataClassificationPage(dcState());

// Menus close when the click lands outside them.
document.addEventListener('click', event => {
  if (event.target.closest('[data-dc-menu]')) return;
  const u = S.ui.dc, o = S.ui.overlay; let changed = false;
  if (u?.menu) { u.menu = null; changed = true; }
  if (o?.menu && o.type?.startsWith('dc')) { o.menu = null; changed = true; }
  if (o?.form?.tagOpen) { o.form.tagOpen = false; changed = true; }
  if (changed) render();
});

export const DCA = {
  ...CLA,
  dcOpenPage() { S.ui.overlay = null; location.hash = '#/data-classification'; },
  dcCatalogOpen(el) { void openCatalogDialog(el); },
  dcViewResults(el) { window.open(`${location.href.split('#')[0]}#/data-classification?catalog=${encodeURIComponent(el.dataset.id)}`, '_blank', 'noopener'); },
  dcClose(el, event) { dcClose(); },
  dcDialogEnabled() { const o = dlg(); if (!o || o.saving) return; o.draft.enabled = !o.draft.enabled; renderOverlay(); },
  dcNode(el) {
    const o = dlg(); if (!o) return; const key = el.dataset.value;
    if (o.expanded.has(key)) o.expanded.delete(key); else { o.expanded.add(key); if (key.startsWith('s:') && !o.tables[key.slice(2)]) void loadTables(o, key.slice(2)); if (key.startsWith('t:') && !o.columns[key.slice(2)]) void loadColumns(o, key.slice(2)); }
    renderOverlay();
  },
  dcCatalogSave() { void saveCatalog(); },
  // page
  dcMenu(el) { const o = S.ui.overlay, u = dcState(), key = el.dataset.value; if (key === 'auto' && o?.type === 'dcReview') { o.menu = o.menu === 'auto' ? null : 'auto'; renderOverlay(); return; } u.menu = u.menu === key ? null : key; render(); },
  dcCatalogPick(el) { const u = dcState(); u.catalog = el.dataset.value; u.menu = null; u.catalogQuery = ''; u.results = null; urlParam({catalog: u.catalog}); void loadDc(); },
  dcKind(el) { dcState().kind = el.dataset.value; render(); },
  dcRetry() { void loadDc(); },
  dcFeedback(el) { CMA.catalogFeedbackOpen(el); },
  // Compute for scans (DAT-248, GOV-08): the SQL warehouses of the workspace come from the Compute screen's API.
  async dcComputeOpen(el) {
    const u = dcState(), current = u.compute?.computePoolId || '';
    openOverlay('dcCompute', el); const o = S.ui.overlay; Object.assign(o, {status: 'loading', pools: [], draft: current, current, canManage: !!u.compute?.canManage, revision: u.compute?.revision ?? 0}); renderOverlay();
    try { const pools = await computePools.list(); if (S.ui.overlay !== o) return; Object.assign(o, {pools, status: 'ready'}); }
    catch (error) { if (S.ui.overlay !== o) return; Object.assign(o, {status: 'error', error: failure(error)}); }
    renderOverlay();
  },
  async dcComputeSave() {
    const o = S.ui.overlay; if (o?.type !== 'dcCompute' || o.saving || !o.canManage) return;
    o.saving = true; o.saveError = null; renderOverlay();
    try { dcState().compute = await api.saveSettings(o.draft, o.revision); closeOverlay(); render(); toast(t('dataClassification.compute.saved')); }
    catch (error) { if (S.ui.overlay !== o) return; o.saving = false; o.saveError = failure(error); renderOverlay(); }
  },
  async dcScan() {
    const u = dcState(); if (u.scanning) return; u.scanning = true; render();
    try { await api.scan(u.catalog || undefined); toast(phrase('Full scan started.')); }
    catch (error) { toast(failure(error), true); }
    u.scanning = false; void loadDc({quiet: true}); render();
  },
  dcErrorsOpen(el) { openOverlay('dcErrors', el); S.ui.overlay.items = dcState().errorScans; renderOverlay(); },
  dcManageOpen(el) { void openManage(el); },
  dcManageNode(el) { const o = S.ui.overlay; const k = el.dataset.value; if (o.expanded.has(k)) o.expanded.delete(k); else o.expanded.add(k); renderOverlay(); },
  dcManageSave() { void saveManage(); },
  dcReviewOpen(el) { reviewOpen(el.dataset.id, el); },
  dcTab(el) { const o = S.ui.overlay; o.tab = el.dataset.value; renderOverlay(); },
  dcPage(el) { const o = S.ui.overlay, max = Math.max(0, Math.ceil(o.detail.columns.length / PAGE_SIZE) - 1); o.page = Math.min(max, Math.max(0, o.page + Number(el.dataset.value))); renderOverlay(); },
  dcSampleToggle(el) { const o = S.ui.overlay, id = el.dataset.id; if (o.expanded.has(id)) o.expanded.delete(id); else o.expanded.add(id); renderOverlay(); },
  async dcReviewSet(el) {
    const o = S.ui.overlay, col = o.detail.columns.find(c => c.id === el.dataset.id); if (!col || o.busyId) return;
    const wanted = el.dataset.value, next = col.reviewStatus === wanted ? null : wanted;
    o.busyId = col.id; renderOverlay();
    try { const done = await api.review(col.id, next); Object.assign(col, {reviewStatus: done?.reviewStatus ?? next, excluded: done?.excluded ?? next === 'excluded', tagApplied: done?.tagApplied ?? next === 'tagged'}); toast(next === 'tagged' ? phrase`Tag applied to ${col.column}.` : next === 'excluded' ? phrase`Detection of ${col.column} excluded.` : phrase('Review undone.')); void loadDc({quiet: true}); }
    catch (error) { toast(failure(error), true); }
    lift(o, () => { o.busyId = null; renderOverlay(); });
  },
  async dcAutoSet(el) {
    const o = S.ui.overlay, state = el.dataset.value; if (o.autoBusy) return;
    o.autoBusy = true; o.menu = null; renderOverlay();
    try {
      const done = await api.autoTagging(o.classKey, {catalog: o.catalog, state});
      lift(o, () => { o.detail.autoTagging = done?.effective ?? state; });
      toast(done?.effective === 'active' || state === 'active' ? phrase`Auto-tagging active${done?.applied ? phrase`: ${done.applied} column${done.applied === 1 ? '' : 's'} tagged` : ''}.` : phrase('Auto-tagging stopped; existing tags stay.'), Boolean(done?.failed));
      void loadReview(o, true); void loadDc({quiet: true});
    } catch (error) { toast(failure(error), true); }
    lift(o, () => { o.autoBusy = false; renderOverlay(); });
  },
  dcPolicyBack() { const o = S.ui.overlay; if (o?.type === 'dcPolicy') o.host.onCancel(); },
  dcPolicyClose() { const o = S.ui.overlay; if (o?.type !== 'dcPolicy') return; closePolicyDraft(o.host); closeOverlay(); urlParam({classification_tag: ''}); render(); },
  dcNewPolicy() { const o = S.ui.overlay; openClassificationPolicy(policyPrefill(o.classKey, o.catalog)); },
};
export const DCI = {
  dcComputePick(el) { const o = S.ui.overlay; if (o?.type !== 'dcCompute' || o.saving || !o.canManage) return; o.draft = el.value; renderOverlay(); },
  ...CLI,
  dcScope(el) { const o = dlg(); if (!o) return; const d = o.draft; d.scope = el.value; d.checked = new Set(d.scope === 'all' ? d.schemas : []); renderOverlay(); },
  dcSchemaCheck(el) { const o = dlg(); if (!o) return; const c = o.draft.checked; if (el.checked) c.add(el.dataset.id); else c.delete(el.dataset.id); renderOverlay(); },
  dcCatalogSearch(el) { dcState().catalogQuery = el.value; render(); },
  dcSearch(el) { dcState().q = el.value; render(); },
  dcFramework(el) { const f = dcState().frameworks; if (el.checked) f.add(el.dataset.id); else f.delete(el.dataset.id); render(); },
  dcManageSearch(el) { S.ui.overlay.query = el.value; renderOverlay(); },
  dcManageCheck(el) { const c = S.ui.overlay.items.find(x => x.catalog === el.dataset.id); if (c) c.draft = el.checked; renderOverlay(); },
};
