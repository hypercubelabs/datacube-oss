// Custom classifiers (Beta): side panel with list and search, full-screen Add Custom Classifier (3 steps), detail/edit and delete.
// The preview and the write answer 202 {pending:true} while the sample columns are read: the same call (same Idempotency-Key) is repeated.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay} from '../overlays/layer.js';
import {toast} from '../ui/toast.js';
import {catalogApi} from '../services/catalog-api.js';
import {dataClassificationApi as api, classifierBody, MAX_SAMPLE_COLUMNS, treeFilterCount, treeFilterQueries} from '../services/data-classification-api.js';
import {classifiersPanel, classifierForm, classifierDetail, deleteClassifierDialog} from '../components/data-classification-classifiers.js';
import {urlParam, loadDc, dcClose} from './data-classification.js';
import {request} from '../real/api.js';
import {tagsApi} from '../services/tags-api.js';
import {discoverDomains} from '../services/discover-domains.js';

const failure = error => error?.message || phrase('The operation was not confirmed.');
const lift = (o, fn) => { if (S.ui.overlay === o) fn(); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let searchTimer, previewTimer;
export function resetClassifiers() { clearTimeout(searchTimer); clearTimeout(previewTimer); }

// -----table ------------------------------------------------------------------------------------------------------------------------
async function loadPanel(o, quiet = false) {
  if (!quiet) { o.status = 'loading'; renderOverlay(); }
  try { const items = await api.classifiers(o.query.trim()); lift(o, () => { o.items = items; o.status = 'ready'; o.stale = false; renderOverlay(); }); }
  catch (error) { lift(o, () => { o.status = 'error'; o.error = failure(error); renderOverlay(); }); }
}
function openPanel(el) {
  openOverlay('dcClassifiers', el);
  const o = Object.assign(S.ui.overlay, {status: 'loading', items: [], query: '', error: null});
  renderOverlay(); void loadPanel(o);
}

// ---- form ---------------------------------------------------------------------------------------------------------
const newForm = (mode, extra = {}) => ({mode, step: 1, tagQuery: '', tagOpen: false, tag: null, tagLocked: false, governed: {status: 'loading', items: []}, description: '', columns: [], treeQuery: '', expanded: new Set(), catalogs: {status: 'loading', items: []}, children: {}, preview: null, runFullScan: false, keys: {}, ...extra});
const keyFor = (f, kind, body) => { const id = kind + JSON.stringify(body); return f.keys[id] ||= crypto.randomUUID(); };
const bodyOf = f => classifierBody({tagKey: f.tag.key, tagValue: f.tag.value, description: f.description.trim(), columns: f.columns, createTag: f.tag.isNew === true, runFullScan: f.runFullScan});
async function loadGoverned(o, f) {
  try { const items = await api.governedTags(); lift(o, () => { f.governed = {status: 'ready', items}; renderOverlay(); }); }
  catch (error) { lift(o, () => { f.governed = {status: 'ready', items: []}; renderOverlay(); }); }
}
async function loadCatalogs(o, f) {
  try { const items = await catalogApi.listCatalogs(); lift(o, () => { f.catalogs = {status: 'ready', items}; renderOverlay(); }); }
  catch (error) { lift(o, () => { f.catalogs = {status: 'error', error: failure(error)}; renderOverlay(); }); }
}
async function loadNode(o, f, key) {
  f.children[key] = {status: 'loading'}; renderOverlay();
  try {
    const kind = key[0], id = key.slice(2);
    const items = kind === 'c' ? await catalogApi.listSchemas(id) : kind === 's' ? await catalogApi.listTables(...id.split('.')) : (await catalogApi.getTable(id)).columns;
    lift(o, () => { f.children[key] = {status: 'ready', items: kind === 'c' ? items.filter(s => s.name !== 'information_schema') : items}; renderOverlay(); });
  } catch (error) { lift(o, () => { f.children[key] = {status: 'error', error: failure(error)}; renderOverlay(); }); }
}
// Filter of the sample columns tree (DAT-248, GOV-09): the tree shows only the tables that GET /v1/search returns for the facets.
async function loadFilterOptions(o, f) {
  if (f.filterOptions) return; f.filterOptions = {status: 'loading', tags: [], domains: []}; renderOverlay();
  try { const [tags, domains] = await Promise.all([tagsApi.keys(), discoverDomains.list()]); lift(o, () => { f.filterOptions = {status: 'ready', tags: [...new Set(tags.map(t => t.key))].sort(), domains: domains.map(d => d.name)}; renderOverlay(); }); }
  catch (error) { lift(o, () => { f.filterOptions = {status: 'error', tags: [], domains: [], error: failure(error)}; renderOverlay(); }); }
}
async function applyTreeFilter(o, f) {
  const token = f.filterToken = (f.filterToken || 0) + 1;
  if (!treeFilterCount(f.filter)) { f.filterIds = null; f.filterStatus = 'idle'; renderOverlay(); return; }
  f.filterStatus = 'loading'; renderOverlay();
  try {
    const ids = new Set();
    for (const params of treeFilterQueries(f.filter)) for (const item of (await request('/v1/search?' + params)).body.items || []) if (item.path) ids.add(`${item.path}.${item.name}`);
    if (f.filterToken !== token) return;
    lift(o, () => { f.filterIds = ids; f.filterStatus = 'ready'; renderOverlay(); });
    for (const id of ids) { const [c, sc] = id.split('.'); for (const key of ['c:' + c, `s:${c}.${sc}`]) if (!f.expanded.has(key)) { f.expanded.add(key); if (!f.children[key]) await loadNode(o, f, key); } }
  } catch (error) { if (f.filterToken === token) lift(o, () => { f.filterStatus = 'error'; f.filterError = failure(error); renderOverlay(); }); }
}
// Generates (or regenerates) the preview of the current definition. Stops quietly when the screen changed meanwhile.
async function runPreview(o, f) {
  const body = bodyOf(f), key = keyFor(f, 'preview', body), mark = f.preview = {status: 'loading'};
  renderOverlay();
  try {
    for (let n = 0; n < 40; n++) {
      const data = await api.preview(body, key);
      if (S.ui.overlay !== o || f.preview !== mark) return;
      if (!data.pending) { f.preview = {status: 'ready', data}; renderOverlay(); return; }
      await sleep(2500);
      if (S.ui.overlay !== o || f.preview !== mark) return;
    }
    f.preview = {status: 'error', error: phrase('Reading the sample columns is taking too long. Try again.')};
  } catch (error) { if (S.ui.overlay !== o || f.preview !== mark) return; f.preview = {status: 'error', error: failure(error)}; }
  renderOverlay();
}
const schedulePreview = (o, f) => { clearTimeout(previewTimer); f.preview = {status: 'loading'}; previewTimer = setTimeout(() => { if (S.ui.overlay === o) void runPreview(o, f); }, 900); renderOverlay(); };
// Repeats a write while the server says 202 pending.
async function write(o, f, call) {
  for (let n = 0; n < 40; n++) {
    const done = await call();
    if (S.ui.overlay !== o) return null;
    if (!done.body?.pending) return done.body;
    await sleep(2500);
    if (S.ui.overlay !== o) return null;
  }
  throw new Error(phrase('Reading the sample columns is taking too long. Try again.'));
}
function openForm(el) {
  const parent = S.ui.overlay;
  openOverlay('dcClassifierForm', el);
  const f = newForm('create'), o = Object.assign(S.ui.overlay, {form: f, prev: parent?.type === 'dcClassifiers' ? parent : null, saving: false, saveError: null});
  urlParam({customClassifier: 'create', customClassifierTag: ''});
  renderOverlay(); void loadGoverned(o, f); void loadCatalogs(o, f);
}
async function createClassifier() {
  const o = S.ui.overlay, f = o.form; if (o.saving) return;
  o.saving = true; o.saveError = null; renderOverlay();
  try {
    const body = bodyOf(f), key = keyFor(f, 'create', body);
    const made = await write(o, f, () => api.createClassifier(body, key));
    if (!made) return;
    const panel = o.prev; if (panel) panel.stale = true;
    o.saving = false; urlParam({customClassifier: ''});
    dcClose({restoreFocus: false});
    toast(phrase('It may take a few hours to start seeing results.'), false, {placement: 'side', title: phrase`${f.tag.key} has been successfully configured.`, icon: 'success'});
    void loadDc({quiet: true});
  } catch (error) { lift(o, () => { o.saving = false; o.saveError = failure(error); renderOverlay(); }); }
}

// ---- detail / edit ------------------------------------------------------------------------------------------------
async function openDetail(el) {
  const parent = S.ui.overlay, id = el.dataset.id;
  openOverlay('dcClassifierDetail', el);
  const o = Object.assign(S.ui.overlay, {prev: parent?.type === 'dcClassifiers' ? parent : null, status: 'loading', classifier: null, etag: null, editing: false, form: null, saving: false, saveError: null});
  renderOverlay();
  try {
    const {classifier, etag} = await api.classifier(id);
    lift(o, () => { o.classifier = classifier; o.etag = etag; o.status = 'ready'; urlParam({customClassifier: 'edit', customClassifierTag: classifier.tagKey}); renderOverlay(); });
  } catch (error) { lift(o, () => { o.status = 'error'; o.error = failure(error); renderOverlay(); }); }
}
function startEdit() {
  const o = S.ui.overlay, c = o.classifier;
  const f = newForm('edit', {step: 2, tag: {key: c.tagKey, value: c.tagValue || '', isNew: false}, tagLocked: true, description: c.description || '', columns: [...(c.columns || [])]});
  o.form = f; o.editing = true; renderOverlay(); void loadCatalogs(o, f); void runPreview(o, f);
}
async function updateClassifier() {
  const o = S.ui.overlay, f = o.form; if (o.saving) return;
  o.saving = true; o.saveError = null; renderOverlay();
  try {
    const body = bodyOf(f), key = keyFor(f, 'update' + o.classifier.revision, body);
    const done = await write(o, f, () => api.updateClassifier(o.classifier.id, body, o.classifier.revision, key));
    if (!done) return;
    const panel = o.prev; if (panel) panel.stale = true;
    const fresh = await api.classifier(o.classifier.id);
    lift(o, () => { o.classifier = fresh.classifier; o.etag = fresh.etag; o.editing = false; o.form = null; o.saving = false; renderOverlay(); });
    toast(phrase`${o.classifier.tagKey} was updated.`); void loadDc({quiet: true});
  } catch (error) { lift(o, () => { o.saving = false; o.saveError = failure(error); renderOverlay(); }); }
}

// ---- delete -------------------------------------------------------------------------------------------------------
async function confirmDelete() {
  const o = S.ui.overlay; if (o.saving) return;
  o.saving = true; o.error = null; renderOverlay();
  try {
    await api.removeClassifier(o.id, o.revision);
    const panel = o.from === 'detail' ? o.prev?.prev : o.prev;
    S.ui.overlay = panel || null; if (panel) { panel.stale = true; void loadPanel(panel, true); }
    urlParam({customClassifier: '', customClassifierTag: ''});
    toast(phrase('Custom classifier deleted.')); render(); void loadDc({quiet: true});
  } catch (error) { lift(o, () => { o.saving = false; o.error = failure(error); renderOverlay(); }); }
}

export function classifierOverlay(o) {
  if (o.type === 'dcClassifiers') return classifiersPanel(o);
  if (o.type === 'dcClassifierForm') return classifierForm(o);
  if (o.type === 'dcClassifierDetail') return classifierDetail(o);
  if (o.type === 'dcDelete') return deleteClassifierDialog(o);
  return '';
}
// ?classification_tag=class.x, ?customClassifier=create, ?customClassifier=edit&customClassifierTag=<tag> open their screen on load.
export function openFromUrl(params, openReview) {
  if (params.classification_tag) openReview(params.classification_tag);
  else if (params.customClassifier === 'create') openForm(null);
  else if (params.customClassifier === 'edit' && params.customClassifierTag) {
    api.classifiers(params.customClassifierTag).then(items => { const hit = items.find(c => c.tagKey === params.customClassifierTag); if (hit) void openDetail({dataset: {id: hit.id}}); }).catch(error => toast(failure(error), true));
  }
}

export const CLA = {
  dcFormFilter() { const o = S.ui.overlay, f = o?.form; if (!f) return; f.filter ||= {open: false, section: '', tags: [], domains: [], locations: [], certification: []}; f.filter.open = !f.filter.open; renderOverlay(); if (f.filter.open) void loadFilterOptions(o, f); },
  dcFormFilterSection(el) { const f = S.ui.overlay?.form; if (!f?.filter) return; f.filter.section = f.filter.section === el.dataset.value ? '' : el.dataset.value; renderOverlay(); },
  reloadPanel(panel) { void loadPanel(panel, true); },
  dcClassifiersOpen(el) { openPanel(el); },
  dcClassifierAdd(el) { openForm(el); },
  dcClassifierOpen(el) { void openDetail(el); },
  dcClassifierDelete(el) {
    const parent = S.ui.overlay, from = el.dataset.from || 'panel';
    const item = from === 'detail' ? parent.classifier : parent.items.find(c => c.id === el.dataset.id); if (!item) return;
    openOverlay('dcDelete', el);
    Object.assign(S.ui.overlay, {id: item.id, revision: item.revision, from, prev: parent, saving: false, error: null}); renderOverlay();
  },
  dcClassifierDeleteConfirm() { void confirmDelete(); },
  // form
  dcFormTagFocus() { const f = S.ui.overlay.form; if (f.step === 1 && !f.tagOpen) { f.tagOpen = true; renderOverlay(); } },
  dcFormTagPick(el) { const o = S.ui.overlay, f = o.form; f.tag = {key: el.dataset.id, value: el.dataset.value || '', isNew: false}; f.tagOpen = false; f.step = 2; renderOverlay(); },
  dcFormTagNew(el) { const f = S.ui.overlay.form; f.tag = {key: el.dataset.value, value: '', isNew: true}; f.tagOpen = false; renderOverlay(); },
  dcFormTagConfirm() { const f = S.ui.overlay.form; if (!f.tag?.key) return; f.step = 2; renderOverlay(); },
  dcFormStep(el) { const o = S.ui.overlay, f = o.form, to = Number(el.dataset.value); f.step = to; if (to === 1) { f.tag = null; f.tagQuery = ''; } renderOverlay(); },
  dcFormNext() { const o = S.ui.overlay, f = o.form; f.step = 3; void runPreview(o, f); },
  dcFormCreate() { void createClassifier(); },
  dcFormNode(el) {
    const o = S.ui.overlay, f = o.form, key = el.dataset.value;
    if (f.expanded.has(key)) f.expanded.delete(key); else { f.expanded.add(key); if (key !== 'root' && !f.children[key]) void loadNode(o, f, key); }
    renderOverlay();
  },
  dcDetailEdit() { startEdit(); },
  dcDetailCancelEdit() { const o = S.ui.overlay; o.editing = false; o.form = null; o.saveError = null; clearTimeout(previewTimer); renderOverlay(); },
  dcDetailUpdate() { void updateClassifier(); },
  dcCopy(el) { navigator.clipboard?.writeText(el.dataset.value).then(() => toast(phrase('Copied.'))).catch(() => toast(phrase('Could not copy.'), true)); },
};
export const CLI = {
  dcFormFilterPick(el) { const o = S.ui.overlay, f = o?.form, group = el.dataset.group; if (!f?.filter || !['tags', 'domains', 'locations', 'certification'].includes(group)) return; const list = f.filter[group]; f.filter[group] = el.checked ? [...new Set([...list, el.dataset.value])] : list.filter(v => v !== el.dataset.value); void applyTreeFilter(o, f); },
  dcClassifierSearch(el) { const o = S.ui.overlay; o.query = el.value; clearTimeout(searchTimer); searchTimer = setTimeout(() => { if (S.ui.overlay === o) void loadPanel(o, true); }, 250); },
  dcFormTagQuery(el) { const f = S.ui.overlay.form; f.tagQuery = el.value; f.tagOpen = true; renderOverlay(); },
  dcFormAllowed(el) { const f = S.ui.overlay.form; if (f.tag) f.tag.value = el.value; },
  dcFormDescription(el) { const o = S.ui.overlay, f = o.form; f.description = el.value; if (o.type === 'dcClassifierDetail') schedulePreview(o, f); },
  dcFormTreeSearch(el) { const f = S.ui.overlay.form; f.treeQuery = el.value; renderOverlay(); },
  dcFormColumn(el) {
    const o = S.ui.overlay, f = o.form, [catalog, schema, table, ...rest] = el.dataset.id.split('.'), column = rest.join('.');
    if (el.checked) { if (f.columns.length < MAX_SAMPLE_COLUMNS) f.columns.push({catalog, schema, table, column}); }
    else f.columns = f.columns.filter(c => !(c.catalog === catalog && c.schema === schema && c.table === table && c.column === column));
    if (o.type === 'dcClassifierDetail') schedulePreview(o, f); else renderOverlay();
  },
  dcFormFullScan(el) { S.ui.overlay.form.runFullScan = el.checked; },
};
