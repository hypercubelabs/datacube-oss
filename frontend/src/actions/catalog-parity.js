// Catalog actions that used to be disabled: owner, rename, delete, certification, access request destinations, workspaces tab, AI generate
// (catalog, schema, table and columns), inline column comment, Row details, Select columns, Top users and the tree filters.
// Registered by actions/catalog.js together with the shared tags, lineage and permissions actions. Routes the server has not delivered yet
// answer 404/501: the error is shown in a toast and the screen keeps working.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {sessionInfo} from '../core/session-info.js';
import {catalogApi} from '../services/catalog-api.js';
import {catalogMeta, destinationsApi, workspacesApi, certificationApi, WORKSPACE_CERTIFIABLE} from '../services/catalog-meta-api.js';
import {permissionsApi} from '../services/permissions-api.js';
import {volumesApi} from '../services/volumes-api.js';
import {metastoreApi, metastoreError} from '../services/metastore-api.js';
import {metastoreTarget, loadMetastore} from './catalog-metastore.js';
import {notificationsApi} from '../services/notifications-api.js';
import {searchApi} from '../services/search-api.js';
import {tagsApi} from '../services/tags-api.js';
import {discoverDomains} from '../services/discover-domains.js';
import {tessApi} from '../services/tess-api.js';
import {columnPrefs} from '../components/catalog-table.js';
import {C} from './catalog.js';
import {TA, TI, TS} from './tags-editor.js';
import {LA, LI} from './lineage-section.js';
import {phrase, intlLocale} from '../core/i18n.js';

const state = () => S.ui.catalog;
const current = type => S.ui.overlay?.type === type ? S.ui.overlay : null;
const notReady = error => error?.status === 404 || error?.status === 501;
const say = error => { toast(error.message || phrase('The action was not completed.'), true); };
const conflict = error => error?.status === 409 || error?.status === 412;
function closeAndFocus() { const opener = closeOverlay(); renderOverlay(); focus(opener); }
// Open function (Catalog › function): common route access and certification destinations, kind function.
const functionTarget = () => { const fn = S.ui.gov?.fn?.page?.fn; return fn ? {type: 'Function', kind: 'function', noun: 'function', id: fn.id, name: fn.name, certification: fn.certification ?? null, etag: fn.certificationEtag, metadataWritable: true} : null; };
// Open volume (Catalog › volume): Rename and Change owner by PATCH /v1/volumes/{id}.
const volumeTarget = () => { const v = S.ui.catalog?.volumeUi?.volume; return v?.volumeId ? {type: 'Volume', kind: 'volume', noun: 'volume', id: v.id, volumeId: v.volumeId, name: v.name, catalog: v.catalog, schema: v.schema, metadataWritable: true} : null; };
const targetFor = el => { if (el.dataset.target === 'function') return functionTarget(); if (el.dataset.target === 'volume') return volumeTarget(); if (el.dataset.target === 'metastore') return metastoreTarget(); const st = state(), id = el.dataset.id; return el.dataset.target === 'table' || id && st.table?.id === id ? st.table : el.dataset.target === 'object' || id && st.object?.id === id ? st.object : st.table || st.object; };
const reload = () => C.loadCatalog({refresh: true});
const routeOf = (type, id) => `#/catalog?${type === 'Table' ? 'table' : type === 'Schema' ? 'schema' : 'catalog'}=${encodeURIComponent(id)}`;
function openDialog(type, el, fields) { closeOverlay(); openOverlay(type, el); Object.assign(S.ui.overlay, {saving: false, error: null, ...fields}); renderOverlay(); }

// ---- Owner, name, certification, delete ----
let ownerTimer, ownerRequest;
async function searchOwners(o, query) {
  ownerRequest?.abort(); const controller = ownerRequest = new AbortController(); o.searching = true; renderOwner(o);
  try { o.results = (await permissionsApi.principals(query, controller.signal)).items; o.error = null; }
  catch (error) { if (controller.signal.aborted) return; o.results = []; o.error = error.message; }
  o.searching = false; renderOwner(o);
}
function renderOwner(o) { if (current('catalogOwner') !== o) return; const input = document.querySelector('[data-focus="catalog-owner-search"]'), pos = input?.selectionStart; renderOverlay(); const next = document.querySelector('[data-focus="catalog-owner-search"]'); next?.focus(); try { next?.setSelectionRange(pos, pos); } catch { /* no career */ } }
const ownerWritable = target => target && target.metadataWritable !== false && !target.readOnly;

// ---- Workspaces tab ----
export async function loadWorkspaces(catalogId) {
  const st = state(), ui = st.workspacesUi = {catalog: catalogId, status: 'loading', data: null, selected: [], error: null, saving: false};
  render();
  try { ui.data = await workspacesApi.get(catalogId); ui.status = 'ready'; }
  catch (error) {
    // No route on the server yet (404/501): the tab keeps the layout of the reference product; only saving shows the error.
    if (notReady(error)) { ui.data = {mode: 'open', workspaces: [], etag: null}; ui.status = 'ready'; }
    else { ui.status = 'error'; ui.error = error.message; }
  }
  if (state().workspacesUi === ui) render();
}
async function saveWorkspaces(change, message) {
  const ui = state().workspacesUi; if (!ui?.data || ui.saving) return;
  const next = {mode: ui.data.mode, workspaces: ui.data.workspaces, ...change};
  ui.saving = true; ui.error = null; render();
  try { await workspacesApi.put(ui.catalog, next, ui.data.etag); toast(message); await loadWorkspaces(ui.catalog); }
  catch (error) { ui.saving = false; if (conflict(error)) { ui.error = null; toast(phrase('Workspace access changed elsewhere. It was reloaded; try again.'), true); await loadWorkspaces(ui.catalog); return; } ui.error = error.message; if (notReady(error)) say(error); render(); }
}

// ---- Description suggested by Tess ----
const failed = error => error?.message || phrase('Tess did not answer.');
function openDescriptionEditor(el, id, text) {
  openOverlay('catalogMetadataForm', el);
  Object.assign(S.ui.overlay, {mode: 'description', id, column: null, draft: {description: text}, conflict: false, readOnly: false, reloadConfirm: false, error: null});
  renderOverlay(); focus('[data-focus="catalog-metadata-text"]');
}

// ---- Tree filters (Add filter) ----
let filterToken = 0;
const FILTER_TYPES = {catalog: 'Catalog', schema: 'Schema', table: 'Table', volume: 'Volume'};
const fullName = row => { const path = row.path || ''; return row.kindName === 'table' || row.kindName === 'dataset' ? (path.split('.').length >= 3 ? path : path ? `${path}.${row.name}` : '') : row.kindName === 'catalog' ? row.name : path ? `${path}.${row.name}` : row.name; };
async function applyTreeFilters() {
  const st = state(), f = st.treeFilters, token = ++filterToken;
  if (!f.types.length && !f.owners.length && !f.certification.length && !f.tags?.length && !f.domains?.length && !f.locations?.length && !f.queryable) { Object.assign(st, {treeFilterIds: null, treeFilterStatus: 'idle', treeFilterError: null}); render(); return; }
  Object.assign(st, {treeFilterStatus: 'loading', treeFilterError: null}); render();
  try {
    const types = (f.types.length ? f.types : Object.keys(FILTER_TYPES)).map(name => FILTER_TYPES[name]), ids = new Set();
    // Values of one section are alternatives (any of them); different sections must all match.
    for (const owner of f.owners.length ? f.owners : ['']) for (const certification of f.certification.length ? f.certification : ['']) for (const tag of f.tags?.length ? f.tags : ['']) for (const domain of f.domains?.length ? f.domains : ['']) for (const location of f.locations?.length ? f.locations : ['']) {
      let cursor = '';
      for (let page = 0; page < 5; page++) {
        const result = await searchApi.page({type: types.join(','), owner, certification, tags: tag ? [tag] : [], domain, location, queryableOnly: f.queryable, limit: 200, cursor});
        for (const row of result.items) { const name = fullName(row); if (name) ids.add(name); }
        cursor = result.nextCursor || ''; if (!cursor) break;
      }
    }
    if (token !== filterToken) return;
    Object.assign(st, {treeFilterIds: ids, treeFilterStatus: 'ready'}); render();
    const parents = new Set(); for (const id of ids) { const [c, s] = id.split('.'); if (c) parents.add(c); if (s) parents.add(`${c}.${s}`); }
    for (const id of [...parents].slice(0, 30)) if (!st.expanded.has(id) && !st.children[id]) await C.expand(id);
  } catch (error) { if (token !== filterToken) return; Object.assign(st, {treeFilterIds: null, treeFilterStatus: 'error', treeFilterError: error.message}); render(); if (notReady(error)) say(error); }
}
const filters = () => state().treeFilters ??= {types: [], owners: [], certification: [], tags: [], domains: [], locations: [], queryable: false};
// Domains of Manage Discover (DAT-248, GOV-03), the same source as Discover and Dashboards, read when the Domain section opens.
async function loadDomains() {
  const st = state(); if (st.domainKeys?.status === 'loading' || st.domainKeys?.status === 'ready') return;
  st.domainKeys = {status: 'loading', items: []}; renderOverlay();
  try { st.domainKeys = {status: 'ready', items: (await discoverDomains.list()).map(d => d.name)}; }
  catch (error) { st.domainKeys = {status: 'error', items: [], error: error.message}; }
  if (current('catalogAddFilter')) renderOverlay();
}
// Tag keys in use (GET /v1/tags/keys), read when the Tag section of Add filter opens.
async function loadTagKeys() {
  const st = state(); if (st.tagKeys?.status === 'loading' || st.tagKeys?.status === 'ready') return;
  st.tagKeys = {status: 'loading', items: []}; renderOverlay();
  try { st.tagKeys = {status: 'ready', items: (await tagsApi.keys()).map(item => item.key)}; }
  catch (error) { st.tagKeys = {status: 'error', items: [], error: error.message}; }
  if (current('catalogAddFilter')) renderOverlay();
}

// ---- Row details ----
function profileOf(rows, column) {
  const values = rows.map(row => row[column.name]), present = values.filter(value => value !== null && value !== undefined), text = /string|char|text|varchar/i.test(column.type || '');
  const key = value => typeof value === 'object' ? JSON.stringify(value) : String(value), numeric = present.length > 0 && present.every(value => typeof value === 'number' || /^-?\d+(\.\d+)?$/.test(String(value)) && /int|double|float|decimal|number|long|short/i.test(column.type || ''));
  const sorted = [...present].sort((a, b) => numeric ? Number(a) - Number(b) : key(a).localeCompare(key(b)));
  const lengths = present.map(value => key(value).length);
  return {rows: values.length, nonNulls: present.length, nulls: values.length - present.length, distinct: new Set(present.map(key)).size, min: sorted.length ? key(sorted[0]) : null, max: sorted.length ? key(sorted.at(-1)) : null, avgLength: text && lengths.length ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length * 10) / 10 : null, maxLength: text && lengths.length ? Math.max(...lengths) : null};
}
const fmtDate = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '';

export const CPA = {
  ...TA, ...LA,
  // ---- Owner ----
  catalogOwnerOpen(el) {
    const target = targetFor(el); if (!ownerWritable(target)) return;
    openDialog('catalogOwner', el, {target, query: '', results: [], selected: null, searching: false});
    focus('[data-focus="catalog-owner-search"]'); void searchOwners(S.ui.overlay, '');
  },
  catalogOwnerPick(el) { const o = current('catalogOwner'); if (!o) return; o.selected = o.results.find(p => p.kind === el.dataset.kind && p.id === el.dataset.id) || null; renderOverlay(); },
  // ---- Rename ----
  catalogRenameOpen(el) { const target = targetFor(el); if (!ownerWritable(target)) return; openDialog('catalogRename', el, {target, name: target.name}); focus('[data-focus="catalog-rename-name"]'); },
  // ---- Delete (catalog, schema; a table has its own dialog with Undrop) ----
  catalogDeleteOpen(el) { const target = targetFor(el); if (!ownerWritable(target)) return; openDialog('catalogDelete', el, {target, force: false, needForce: false}); },
  // ---- Certification ----
  async catalogCertifyOpen(el) {
    const target = targetFor(el); if (!ownerWritable(target)) return;
    // Function: Read the current certification and ETag before opening (PUT requires If-Match).
    if (target.kind === 'function') { try { Object.assign(target, await certificationApi.get('function', target.id)); } catch (error) { say(error); return; } }
    openDialog('catalogCertify', el, {target, value: target.certification ?? null});
  },
  // Same dialog for Workspace notebook and dashboard: data-kind, data-id, data-name, data-certification (and data-etag, if any).
  certifyOpen(el) {
    const {kind, id, name = '', certification = '', etag} = el.dataset;
    if (!WORKSPACE_CERTIFIABLE.includes(kind) || !id) return;
    const target = {kind, id, name, noun: kind, etag, certification: certification || null, workspace: true};
    openDialog('catalogCertify', el, {target, value: target.certification});
  },
  // ---- Access request destinations ----
  async catalogDestinationsOpen(el) {
    const target = targetFor(el); if (!ownerWritable(target)) return;
    if (target.type === 'Table' && !target.datasetId) return toast(phrase('This table has no dataset yet.'), true);
    openDialog('catalogDestinations', el, {target, status: 'loading', data: null, emails: [], external: [], redirect: '', emailDraft: '', available: []});
    const o = S.ui.overlay;
    try {
      const [data, available] = await Promise.all([destinationsApi.get(target), notificationsApi.usable().catch(() => [])]);
      if (current('catalogDestinations') !== o) return;
      const own = data.source === null || data.source === 'explicit' ? data.destinations : [];
      Object.assign(o, {status: 'ready', data, available, emails: own.filter(item => item.type === 'email').map(item => item.value), external: own.filter(item => item.type === 'notification_destination').map(item => item.value), redirect: own.find(item => item.type === 'redirect_url')?.value || ''});
    } catch (error) { if (current('catalogDestinations') !== o) return; closeOverlay(); say(error); }
    renderOverlay();
  },
  catalogDestEmailAdd() {
    const o = current('catalogDestinations'); if (!o) return;
    const email = o.emailDraft.trim(); if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { o.error = phrase('Enter a valid email address.'); renderOverlay(); return; }
    if (!o.emails.includes(email)) o.emails.push(email); o.emailDraft = ''; o.error = null; renderOverlay();
  },
  catalogDestEmailRemove(el) { const o = current('catalogDestinations'); if (!o) return; o.emails.splice(Number(el.dataset.index), 1); renderOverlay(); },
  // ---- Workspaces tab ----
  catalogWorkspacesRetry() { const object = state().object; if (object) return loadWorkspaces(object.id); },
  async catalogWorkspaceAssign(el) {
    const ui = state().workspacesUi; if (!ui?.data || ui.data.editable === false) return;
    // DAT-248 (6a): the list comes from the account registry (routes of the Account Console); without that right, from the person's own workspaces.
    const here = sessionInfo.get().workspaceId, mine = () => { const list = sessionInfo.workspaces().map(item => ({id: item.workspaceId, name: item.name})); return list.length ? list : here ? [{id: here, name: sessionInfo.workspaceLabel()}] : []; };
    let directory;
    try { directory = await workspacesApi.directory(mine); }
    catch (error) { toast(error.message, true); directory = mine(); }
    if (state().workspacesUi !== ui) return;
    const assigned = new Set(ui.data.workspaces.map(item => item.id)), available = directory.filter(item => !assigned.has(item.id));
    openDialog('catalogWorkspaceAssign', el, {catalog: ui.catalog, available, selected: [], access: 'read_write'});
  },
  catalogWorkspaceLevel(el) { const ui = state().workspacesUi; if (!ui?.data || !ui.selected.length) return; const first = ui.data.workspaces.find(item => item.id === ui.selected[0]); openDialog('catalogWorkspaceLevel', el, {catalog: ui.catalog, ids: [...ui.selected], access: first?.access === 'read_only' ? 'read_only' : 'read_write'}); },
  catalogWorkspaceRevoke() {
    const ui = state().workspacesUi; if (!ui?.data || !ui.selected.length) return;
    const gone = new Set(ui.selected); ui.selected = [];
    return saveWorkspaces({workspaces: ui.data.workspaces.filter(item => !gone.has(item.id))}, gone.size === 1 ? phrase('Workspace revoked') : phrase('Workspaces revoked'));
  },
  // ---- AI generate: catalog and schema (Description Preview in the block) ----
  async catalogDescribeObject(el) {
    const st = state(), object = st.object; if (!object || st.descPreview?.status === 'loading') return;
    const preview = st.descPreview = {id: object.id, status: 'loading'}; render();
    try { const payload = await catalogMeta.describe(object); const text = String(payload?.description || '').trim(); if (!text) throw new Error(phrase('Tess had nothing to suggest.')); if (st.descPreview !== preview) return; Object.assign(preview, {status: 'ready', text}); }
    catch (error) { if (st.descPreview !== preview) return; Object.assign(preview, {status: 'error', error: failed(error)}); }
    render();
  },
  async catalogPreviewAccept() {
    const st = state(), p = st.descPreview, object = st.object; if (!p || p.status !== 'ready' || p.saving || !object) return;
    p.saving = true; render();
    try { await catalogApi.setNamespaceDescription(object.id, p.text, object.etag); st.descPreview = null; toast(phrase('Saved'), false, {placement: 'side', title: phrase('Changes saved')}); await reload(); }
    catch (error) { p.saving = false; render(); if (conflict(error)) toast(phrase('This item changed elsewhere. It was reloaded; generate again.'), true), await reload(); else say(error); }
  },
  catalogPreviewEdit(el) { const st = state(), p = st.descPreview; if (!p || p.status !== 'ready') return; const id = p.id, text = p.text; st.descPreview = null; render(); openDescriptionEditor(el, id, text); },
  // ---- AI generate: table (AI Suggested Description card and comments for the columns) ----
  async catalogSuggestStart() {
    const st = state(), table = st.table, ui = st.tableUi; if (!table?.datasetRef || ui.suggest?.status === 'loading') return;
    const suggest = ui.suggest = {status: 'loading'}; render();
    try {
      const names = (table.columns || []).map(column => column.name).slice(0, 256);
      const payload = (await tessApi.describe({dataset: table.datasetRef, columns: names})).payload;
      if (ui.suggest !== suggest) return;
      const text = String(payload.description || '').trim(); if (!text) throw new Error(phrase('Tess had nothing to suggest.'));
      Object.assign(suggest, {status: 'ready', text, columns: Object.fromEntries((payload.columns || []).filter(item => item?.name && item.description).map(item => [item.name, String(item.description)]))});
    } catch (error) { if (ui.suggest !== suggest) return; Object.assign(suggest, {status: 'error', error: failed(error)}); }
    render();
  },
  catalogSuggestMenu() { const s = state().tableUi.suggest; if (!s) return; s.menu = !s.menu; render(); },
  catalogSuggestClose() { state().tableUi.suggest = null; render(); },
  async catalogSuggestAccept() {
    const st = state(), table = st.table, s = st.tableUi.suggest; if (!table || s?.status !== 'ready' || s.saving) return;
    s.saving = true; render();
    try { await catalogApi.setTableMetadata(table.id, {description: s.text, tags: table.tags || []}, table.etag); s.text = ''; toast(phrase('Saved'), false, {placement: 'side', title: phrase('Changes saved')}); const keep = s.columns; await reload(); if (state().table?.id === table.id) state().tableUi.suggest = {status: 'idle', columns: keep}; render(); }
    catch (error) { s.saving = false; render(); if (conflict(error)) toast(phrase('This table changed elsewhere. It was reloaded; generate again.'), true), await reload(); else say(error); }
  },
  catalogSuggestEdit(el) { const s = state().tableUi.suggest, table = state().table; if (!s || s.status !== 'ready' || !table) return; openDescriptionEditor(el, table.id, s.text); },
  async catalogSuggestColumnAccept(el) {
    const st = state(), table = st.table, ui = st.tableUi, name = el.dataset.column, column = table?.columns.find(item => item.name === name), text = ui.suggest?.columns?.[name]; if (!column || !text) return;
    try { const saved = await catalogApi.setColumnMetadata(table.id, name, {comment: text, tags: column.tags || []}, column.revision); Object.assign(column, {comment: saved?.comment ?? text, revision: saved?.revision ?? column.revision}); delete ui.suggest.columns[name]; toast(phrase('Saved'), false, {placement: 'side', title: phrase('Comment saved')}); }
    catch (error) { if (conflict(error)) { toast(phrase('This column changed elsewhere. It was reloaded; try again.'), true); await reload(); return; } say(error); }
    render();
  },
  catalogSuggestColumnClose(el) { const ui = state().tableUi; if (ui.suggest?.columns) delete ui.suggest.columns[el.dataset.column]; render(); },
  // ---- Column comment edited in its own cell ----
  catalogColumnCommentEdit(el) {
    const table = state().table, column = table?.columns.find(item => item.name === el.dataset.column); if (!column) return;
    state().tableUi.editComment = {column: column.name, text: column.comment || '', saving: false, error: null}; render(); focus('[data-focus="catalog-col-comment"]');
  },
  catalogColumnCommentCancel() { state().tableUi.editComment = null; render(); },
  async catalogColumnCommentSave() {
    const st = state(), table = st.table, ed = st.tableUi.editComment, column = table?.columns.find(item => item.name === ed?.column); if (!ed || !column || ed.saving) return;
    ed.saving = true; ed.error = null; render();
    try { const saved = await catalogApi.setColumnMetadata(table.id, column.name, {comment: ed.text, tags: column.tags || []}, column.revision); Object.assign(column, {comment: saved?.comment ?? (ed.text.trim() || ''), revision: saved?.revision ?? column.revision}); st.tableUi.editComment = null; toast(phrase('Saved'), false, {placement: 'side', title: phrase('Comment saved')}); }
    catch (error) { ed.saving = false; if (conflict(error)) { ed.error = phrase('This column changed elsewhere. Reload the table and try again.'); } else ed.error = error.message; }
    render();
  },
  // ---- Row details, Select columns, Top users ----
  async catalogColumnDetails(el) {
    const table = state().table, column = table?.columns.find(item => item.name === el.dataset.column); if (!column) return;
    openOverlay('catalogColumnDetails', el);
    const o = Object.assign(S.ui.overlay, {id: table.id, column, status: 'loading', profile: null, error: null, created: fmtDate(table.createdAt), format: ''}); renderOverlay();
    try {
      // The sample is a run (202): catalogApi.sample waits for it like the Sample Data tab does. Rows the tab already read are reused.
      const held = state().preview, rows = Array.isArray(held?.rows) && held.rows.length ? held.rows : (await catalogApi.sample(table, {limit: 100})).rows;
      if (current('catalogColumnDetails') !== o) return; o.profile = profileOf(rows, column); o.status = 'ready';
    }
    catch (error) { if (current('catalogColumnDetails') !== o) return; o.status = 'error'; o.error = error.message; }
    renderOverlay();
  },
  catalogColumnToggle(el) { const st = state(), prefs = columnPrefs(); st.columnPrefs = {...prefs, [el.dataset.value]: !prefs[el.dataset.value]}; render(); renderOverlay(); },
  async catalogTopUsers(el) {
    const table = state().table; if (!table?.datasetId) return;
    const ui = state().tableUi; openDialog('catalogTopUsers', el, {name: table.fullName || table.name, users: ui.insights?.topUsers || [], error: ui.insightsError || null});
    if (!ui.insights && !ui.insightsError) { const o = S.ui.overlay; try { ui.insights = await catalogApi.insights(table.datasetId); o.users = ui.insights.topUsers; } catch (error) { o.error = error.message; } if (current('catalogTopUsers') === o) renderOverlay(); }
  },
  // ---- Add filter ----
  catalogFilterSection(el) { const o = current('catalogAddFilter'); if (!o) return; o.section = o.section === el.dataset.value ? '' : el.dataset.value; renderOverlay(); if (o.section === 'Tag') void loadTagKeys(); if (o.section === 'Domain') void loadDomains(); },
  catalogFilterRemove(el) {
    const f = filters(), group = el.dataset.group; if (group === 'queryable') f.queryable = false; else f[group] = (f[group] || []).filter(value => value !== el.dataset.value);
    void applyTreeFilters(); if (S.ui.overlay?.type === 'catalogAddFilter') renderOverlay();
  },
};

export const CPI = {
  ...TI, ...LI,
  catalogOwnerSearch(el) {
    const o = current('catalogOwner'); if (!o) return;
    o.selected = null; o.query = el.value; clearTimeout(ownerTimer); ownerTimer = setTimeout(() => searchOwners(o, o.query), 250);
    document.querySelector('[data-submit="catalogOwnerSave"] button[type=submit]')?.setAttribute('disabled', '');
  },
  catalogRenameDraft(el) { const o = current('catalogRename'); if (!o) return; o.name = el.value.trim(); const save = document.querySelector('[data-submit="catalogRenameSave"] button[type=submit]'); if (save) save.disabled = !o.name || o.name === o.target.name; },
  catalogDeleteForce(el) { const o = current('catalogDelete'); if (!o) return; o.force = el.checked; renderOverlay(); },
  catalogCertifyPick(el) { const o = current('catalogCertify'); if (!o) return; o.value = el.value === 'none' ? null : el.value; renderOverlay(); },
  catalogDestEmailDraft(el) { const o = current('catalogDestinations'); if (o) o.emailDraft = el.value; },
  catalogDestExternal(el) { const o = current('catalogDestinations'); if (!o) return; o.external = el.checked ? [...new Set([...o.external, el.dataset.id])] : o.external.filter(id => id !== el.dataset.id); renderOverlay(); },
  catalogDestRedirect(el) { const o = current('catalogDestinations'); if (!o) return; const had = !!o.redirect.trim(); o.redirect = el.value; if (had !== !!o.redirect.trim()) { renderOverlay(); focus('input[name=redirect]'); const input = document.querySelector('input[name=redirect]'); try { input?.setSelectionRange(input.value.length, input.value.length); } catch { /* no career */ } } },
  catalogWorkspaceSelect(el) { const ui = state().workspacesUi; if (!ui) return; const on = new Set(ui.selected); el.checked ? on.add(el.dataset.id) : on.delete(el.dataset.id); ui.selected = [...on]; render(); },
  catalogWorkspacesAll(el) {
    const ui = state().workspacesUi; if (!ui?.data) return;
    return saveWorkspaces({mode: el.checked ? 'open' : 'isolated'}, el.checked ? phrase('All workspaces have access') : phrase('Access is limited to the assigned workspaces'));
  },
  catalogWorkspaceAssignPick(el) { const o = current('catalogWorkspaceAssign'); if (!o) return; const on = new Set(o.selected); el.checked ? on.add(el.dataset.id) : on.delete(el.dataset.id); o.selected = [...on]; renderOverlay(); },
  catalogWorkspaceAssignAccess(el) { const o = current('catalogWorkspaceAssign'); if (o) o.access = el.value; },
  catalogWorkspaceLevelPick(el) { const o = current('catalogWorkspaceLevel'); if (o) o.access = el.value; },
  catalogColumnCommentDraft(el) { const ed = state().tableUi.editComment; if (ed) ed.text = el.value; },
  catalogFilterToggle(el) {
    const f = filters(), group = el.dataset.group, on = new Set(f[group] || []); el.checked ? on.add(el.dataset.value) : on.delete(el.dataset.value); f[group] = [...on];
    void applyTreeFilters(); renderOverlay();
  },
  catalogFilterQueryable(el) { filters().queryable = el.checked; void applyTreeFilters(); renderOverlay(); },
};

// Submits: the overlay owns the draft; a refusal stays in the dialog, a success reloads the open object.
async function run(o, work, message, after = reload) {
  if (o.saving) return; o.saving = true; o.error = null; renderOverlay();
  try { const done = await work(); closeOverlay(); renderOverlay(); toast(message, false, {placement: 'side', title: message}); await after(); return done ?? true; }
  catch (error) {
    if (current(o.type) !== o) return; o.saving = false;
    if (error?.status === 403) o.error = phrase('You need to own this object or have MANAGE on it.');
    else if (conflict(error) && o.type !== 'catalogDelete') o.error = phrase('This object changed elsewhere. Close this dialog; the page was reloaded.'), void reload();
    else o.error = error.message;
    renderOverlay(); if (notReady(error)) say(error);
  }
}
export const CPS = {
  ...TS,
  catalogOwnerSave() {
    const o = current('catalogOwner'); if (!o?.selected) return;
    if (o.target.type === 'Volume') return run(o, () => volumesApi.update(o.target.volumeId, {owner: {kind: o.selected.kind, id: o.selected.id}}), phrase('Owner changed'));
    // Settings › Metastore: PATCH /v1/metastore with the revision shown; one Idempotency-Key per dialog.
    if (o.target.type === 'Metastore') {
      o.key ||= crypto.randomUUID();
      // A refusal stays in the dialog with the metastore's own message; a change made elsewhere (409) reloads the page behind it.
      return run(o, async () => { try { return await metastoreApi.update(o.target, {owner: {kind: o.selected.kind, id: o.selected.id}}, o.key); } catch (error) { if (error?.status === 409) void loadMetastore(); throw new Error(metastoreError(error)); } }, phrase('Owner changed'), loadMetastore);
    }
    return run(o, () => catalogMeta.setOwner(o.target, o.selected.id), phrase('Owner changed'));
  },
  async catalogRenameSave() {
    const o = current('catalogRename'); if (!o) return; const name = o.name.trim();
    const [catalog, schema] = o.target.id.split('.'), id = o.target.type === 'Catalog' ? name : o.target.type === 'Schema' ? `${catalog}.${name}` : `${catalog}.${schema}.${name}`;
    if (o.target.type === 'Volume') { await run(o, () => volumesApi.update(o.target.volumeId, {name}), phrase('Name updated'), () => { location.hash = `#/catalog?${new URLSearchParams({volume: id})}`; }); return; }
    await run(o, () => catalogMeta.rename(o.target, name), phrase('Name updated'), () => { location.hash = routeOf(o.target.type, id); });
  },
  async catalogDeleteSave() {
    const o = current('catalogDelete'); if (!o || o.saving) return; const target = o.target;
    o.saving = true; o.error = null; renderOverlay();
    try { await catalogMeta.remove(target, {force: o.force}); closeOverlay(); renderOverlay(); toast(phrase`${target.type} deleted`); location.hash = target.type === 'Schema' ? `#/catalog?catalog=${encodeURIComponent(target.catalog)}` : '#/catalog'; }
    catch (error) {
      if (current('catalogDelete') !== o) return; o.saving = false;
      if (error?.status === 409 && !o.force) { o.needForce = true; o.error = phrase`This ${target.type.toLowerCase()} is not empty. Choose to delete everything inside it, or empty it first.`; }
      else o.error = error?.status === 403 ? phrase('Only the owner can delete this.') : error.message;
      renderOverlay(); if (notReady(error)) say(error);
    }
  },
  catalogCertifySave() {
    const o = current('catalogCertify'); if (!o) return;
    const message = o.value ? phrase`Marked as ${o.value}` : phrase('Certification removed');
    // Workspace Object: warns the screen that opened it (detail panel, list) to update the seal.
    if (o.target.workspace) return run(o, () => certificationApi.set(o.target, o.value), message, async () => { window.dispatchEvent(new CustomEvent('datacube:certification', {detail: {kind: o.target.kind, id: o.target.id, certification: o.value}})); });
    if (o.target.kind === 'function') return run(o, () => certificationApi.set(o.target, o.value), message, async () => { const fn = S.ui.gov?.fn?.page?.fn; if (fn?.id === o.target.id) { try { const now = await certificationApi.get('function', fn.id); Object.assign(fn, {certification: now.certification, certificationEtag: now.etag}); } catch { fn.certification = o.value; } } render(); });
    return run(o, () => catalogMeta.setCertification(o.target, o.value), message);
  },
  catalogDestinationsSave() {
    const o = current('catalogDestinations'); if (!o || o.status !== 'ready') return;
    const draft = o.emailDraft.trim();
    if (draft) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft)) { o.error = phrase('Enter a valid email address.'); renderOverlay(); return; } if (!o.emails.includes(draft)) o.emails.push(draft); o.emailDraft = ''; }
    const redirect = o.redirect.trim();
    if (redirect && !/^https?:\/\/[^\s]+$/i.test(redirect)) { o.error = 'The redirect URL must start with https:// or http://.'; renderOverlay(); return; }
    const destinations = redirect ? [{type: 'redirect_url', value: redirect}] : [...o.emails.map(value => ({type: 'email', value})), ...o.external.map(value => ({type: 'notification_destination', value}))];
    return run(o, () => destinationsApi.put(o.target, destinations, o.data.etag), phrase('Destinations updated'));
  },
  async catalogWorkspaceAssignSave() {
    const o = current('catalogWorkspaceAssign'), ui = state().workspacesUi; if (!o || !ui?.data || !o.selected.length) return;
    o.saving = true; o.error = null; renderOverlay();
    try { const added = o.available.filter(item => o.selected.includes(item.id)).map(item => ({id: item.id, name: item.name, access: o.access})); await workspacesApi.put(ui.catalog, {mode: 'isolated', workspaces: [...ui.data.workspaces, ...added]}, ui.data.etag); closeOverlay(); renderOverlay(); toast(phrase('Workspaces assigned')); await loadWorkspaces(ui.catalog); }
    catch (error) { if (current('catalogWorkspaceAssign') !== o) return; o.saving = false; o.error = error.message; renderOverlay(); if (notReady(error)) say(error); }
  },
  async catalogWorkspaceLevelSave() {
    const o = current('catalogWorkspaceLevel'), ui = state().workspacesUi; if (!o || !ui?.data) return;
    o.saving = true; o.error = null; renderOverlay();
    try { const ids = new Set(o.ids); await workspacesApi.put(ui.catalog, {mode: ui.data.mode, workspaces: ui.data.workspaces.map(item => ids.has(item.id) ? {...item, access: o.access} : item)}, ui.data.etag); closeOverlay(); renderOverlay(); toast(phrase('Access level updated')); ui.selected = []; await loadWorkspaces(ui.catalog); }
    catch (error) { if (current('catalogWorkspaceLevel') !== o) return; o.saving = false; o.error = error.message; renderOverlay(); if (notReady(error)) say(error); }
  },
};
