// Catalog > table > Create > Synced table (CAT-16): the dialog, the synced table view (Catalog Overview and Datacube Database Tables),
// "Sync now", "Delete" and the notice that replaces "Online table". The server decides everything; this file only asks and shows.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {t} from '../core/i18n.js';
import {lakebaseApi, DEFAULT_BRANCH} from '../services/lakebase.js';
import {syncedTables, splitSource, validateDraft, syncedError, isActive} from '../services/synced-tables.js';

const current = () => S.ui.overlay?.type === 'catalogSynced' ? S.ui.overlay : null;
let read, poll, afterDelete = null;
const stop = () => { read?.abort(); read = null; clearTimeout(poll); poll = null; };
// Leading the view: no timer, no hanging read, and no state for a late answer to write into.
export function cancelSynced() { stop(); S.ui.synced = null; }
const quiet = error => error?.status === 403 || error?.status === 404;
const schedule = () => {
  clearTimeout(poll); poll = null;
  const ui = S.ui.synced;
  if (ui && ui.status === 'ready' && ui.items.some(item => isActive(item.state))) poll = setTimeout(() => { if (S.ui.synced === ui) void refresh(ui, true); }, 2000);
};
async function fetchItems(ui, signal) {
  if (ui.kind === 'source') return syncedTables.forSource(ui.source, {signal});
  return (await syncedTables.forProject(ui.projectId, {signal})).filter(item => item.target.branch === ui.branch);
}
async function refresh(ui, isQuiet = false) {
  read?.abort(); const controller = read = new AbortController();
  if (!isQuiet) { ui.status = 'loading'; render(); }
  try {
    const items = await fetchItems(ui, controller.signal);
    if (S.ui.synced !== ui || read !== controller) return;
    Object.assign(ui, {items, status: 'ready', error: null});
    if (ui.kind === 'source' && items.length && !ui.managedLoaded) {
      ui.managedLoaded = true;
      try { for (const p of (await lakebaseApi.list(controller.signal)).items) ui.managed[p.id] = p.access?.canManage === true; } catch { /* read-only until known */ }
      if (S.ui.synced !== ui || read !== controller) return;
    }
  } catch (error) {
    if (controller.signal.aborted || S.ui.synced !== ui || read !== controller) return;
    if (quiet(error) && !isQuiet) Object.assign(ui, {items: [], status: 'ready', error: null});
    else if (isQuiet) ui.error = syncedError(error).message;
    else Object.assign(ui, {status: 'error', error: syncedError(error).message});
  }
  render(); schedule();
}
const fresh = fields => ({status: 'loading', items: [], managed: {}, managedLoaded: false, error: null, busy: null, confirm: null, ...fields});
/** Catalog table opened: lists the synced tables whose source is this table. */
export async function loadSyncedForTable(table) {
  cancelSynced();
  const source = splitSource(table);
  if (!source || table.pending) { S.ui.synced = null; return; }
  const ui = S.ui.synced = fresh({kind: 'source', key: `${source.catalog}.${source.schema}.${source.table}`, source});
  await refresh(ui);
}
/** Datacube Database Tables tab: lists the synced tables of the project and branch (their Postgres tables are read-only). */
export async function loadSyncedForProject(project, branch, {onDeleted} = {}) {
  afterDelete = onDeleted || null;
  const key = `${project.id}/${branch}`, prev = S.ui.synced;
  stop();
  // Same project and branch: keep the items while the list reloads, so the Preview never turns editable in between.
  if (prev?.kind === 'target' && prev.key === key) { prev.managed[project.id] = project.access?.canManage === true; await refresh(prev, true); return; }
  const ui = S.ui.synced = fresh({kind: 'target', key, projectId: project.id, branch});
  ui.managed[project.id] = project.access?.canManage === true;
  await refresh(ui);
}

export const SYA = {
  async syncedOpen(el) {
    const table = S.ui.catalog.table, source = splitSource(table);
    if (!table || !source) return toast(t('synced.openTable'), true);
    closeOverlay(); openOverlay('catalogSynced', el);
    const keys = (table.columns || []).filter(c => c.primaryKey).map(c => c.name);
    Object.assign(S.ui.overlay, {saving: false, error: null, errors: [], status: 'loading', projects: [], sourceName: table.fullName || table.name,
      columns: (table.columns || []).map(c => ({name: c.name, type: c.type})), draft: {source, projectId: '', branch: DEFAULT_BRANCH, primaryKey: keys}});
    renderOverlay();
    const o = S.ui.overlay;
    try {
      o.projects = (await lakebaseApi.list()).items.filter(p => p.access?.canManage && p.state === 'ready').map(p => ({id: p.id, name: p.name}));
      if (o.projects.length === 1) o.draft.projectId = o.projects[0].id;
    } catch (error) { o.error = syncedError(error).message; }
    if (current() !== o) return;
    o.status = 'ready'; renderOverlay(); focus('select[name=projectId]');
  },
  syncedOpenFromNotice(el) { return SYA.syncedOpen(el); },
  onlineTableNotice(el) { closeOverlay(); openOverlay('catalogOnlineNotice', el); renderOverlay(); },
  async syncedSyncNow(el) {
    const ui = S.ui.synced, item = ui?.items.find(x => x.id === el.dataset.id); if (!item || ui.busy) return;
    ui.busy = item.id; ui.error = null; render();
    try { const next = await syncedTables.syncNow(item); if (S.ui.synced !== ui) return; ui.items = ui.items.map(x => x.id === next.id ? next : x); }
    catch (error) { if (S.ui.synced !== ui) return; ui.error = syncedError(error).message; if (error?.status === 409) { await refresh(ui, true); if (S.ui.synced !== ui) return; } }
    ui.busy = null; render(); schedule();
  },
  syncedDeleteAsk(el) { const ui = S.ui.synced; if (!ui || ui.busy) return; ui.confirm = el.dataset.id; ui.error = null; render(); },
  syncedDeleteCancel() { const ui = S.ui.synced; if (!ui) return; ui.confirm = null; render(); },
  async syncedDeleteConfirm(el) {
    const ui = S.ui.synced, item = ui?.items.find(x => x.id === el.dataset.id); if (!item || ui.busy) return;
    ui.busy = item.id; ui.confirm = null; ui.error = null; render();
    try {
      await syncedTables.remove(item);
      if (S.ui.synced !== ui) { afterDelete?.(); return; }
      ui.items = ui.items.filter(x => x.id !== item.id); toast(t('synced.deleted'), false, {placement: 'side'});
      ui.busy = null; render(); schedule(); afterDelete?.(); return;
    } catch (error) { if (S.ui.synced !== ui) return; ui.error = syncedError(error).message; }
    ui.busy = null; render();
  },
  syncedReload() { const ui = S.ui.synced; if (ui) void refresh(ui); },
};
export const SYI = {
  syncedField(el) {
    const o = current(); if (!o || o.saving) return;
    o.error = null; o.errors = [];
    if (el.dataset.field === 'projectId' || el.dataset.field === 'branch') o.draft[el.dataset.field] = el.value;
  },
  syncedKey(el) {
    const o = current(); if (!o || o.saving) return;
    o.errors = []; const key = o.draft.primaryKey;
    o.draft.primaryKey = el.checked ? [...new Set([...key, el.dataset.id])] : key.filter(c => c !== el.dataset.id);
  },
};
export const SYS = {
  async syncedSave() {
    const o = current(); if (!o || o.saving) return;
    o.errors = validateDraft(o.draft, o.columns.map(c => c.name)); o.error = null;
    if (o.errors.length) { renderOverlay(); return; }
    o.saving = true; renderOverlay();
    try {
      const item = await syncedTables.create(o.draft);
      if (current() !== o) return;
      closeOverlay(); renderOverlay();
      const source = o.draft.source, ui = S.ui.synced = fresh({kind: 'source', key: `${source.catalog}.${source.schema}.${source.table}`, source, status: 'ready', items: [item]});
      ui.managed[item.target.projectId] = true; ui.managedLoaded = true;
      const id = S.ui.catalog.table?.id;
      if (id && S.ui.catalog.tab !== 'Overview') location.hash = `#/catalog?table=${encodeURIComponent(id)}&tab=Overview`;
      else { render(); document.getElementById('synced-tables')?.scrollIntoView?.(); }
      schedule(); void refresh(ui, true); // the full list of this source, not only the new one
    } catch (error) { if (current() !== o) return; o.saving = false; o.error = syncedError(error).message; renderOverlay(); }
  },
};
