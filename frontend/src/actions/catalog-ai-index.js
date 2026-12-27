// Catalog > table > Create > AI Search index (CAT-15): the dialog, the index page and "Sync now". The server decides everything.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {aiSearchIndex} from '../services/ai-search-index.js';
import {isSyncing} from '../pages/ai-search-index.js';

export const POLL_MS = 5000;

const current = () => S.ui.overlay?.type === 'catalogAiIndex' ? S.ui.overlay : null;
let read, poll;
export function cancelAiIndex() { read?.abort(); read = null; clearTimeout(poll); poll = null; }

export const CAA = {
  async catalogAiIndexOpen(el) {
    const table = S.ui.catalog.table;
    if (!table) return toast(phrase('Open an authorized table first.'), true);
    closeOverlay(); openOverlay('catalogAiIndex', el);
    const name = String(table.name || 'table').toLowerCase().replace(/[^a-z0-9_.-]+/g, '_') + '_index';
    Object.assign(S.ui.overlay, {saving: false, error: null, status: 'loading', endpoints: [], endpointId: '', name, primaryKey: '', textColumn: '', columns: [],
      table: {fullName: table.fullName || table.name, columns: (table.columns || []).map(c => ({name: c.name, type: c.type}))}});
    renderOverlay();
    const o = S.ui.overlay;
    try { o.endpoints = await aiSearchIndex.endpoints(); if (o.endpoints.length === 1) o.endpointId = o.endpoints[0].id; }
    catch (error) { o.error = error.message; }
    if (current() !== o) return;
    o.status = 'ready'; renderOverlay(); focus('select[name=endpointId]');
  },
  async catalogAiIndexSync() {
    const ui = S.ui.aiIndex; if (!ui?.index || ui.syncing) return;
    ui.syncing = true; ui.error = null; render();
    try { ui.index = await aiSearchIndex.syncNow(ui.index.id, ui.index.etag); } catch (error) { ui.error = error.message; }
    ui.syncing = false; render(); schedule();
  },
  catalogAiIndexDeleteAsk(el) {
    const ui = S.ui.aiIndex; if (!ui?.index) return;
    closeOverlay(); openOverlay('catalogAiIndexDelete', el);
    Object.assign(S.ui.overlay, {id: ui.index.id, name: ui.index.name, endpoints: ui.endpoints || [], source: ui.index.table?.name || '', error: null, saving: false});
    renderOverlay();
  },
};
export const CAI = {
  catalogAiIndexField(el) {
    const o = current(); if (!o || o.saving) return;
    o.error = null; o[el.dataset.field] = el.value;
    if (el.dataset.field === 'primaryKey' || el.dataset.field === 'textColumn') o.columns = o.columns.filter(c => c !== o.primaryKey && c !== o.textColumn);
    renderOverlay();
  },
  catalogAiIndexColumn(el) {
    const o = current(); if (!o || o.saving) return;
    o.columns = el.checked ? [...new Set([...o.columns, el.dataset.id])] : o.columns.filter(c => c !== el.dataset.id);
  },
};
export const CAS = {
  async catalogAiIndexDeleteSave() {
    const o = S.ui.overlay?.type === 'catalogAiIndexDelete' ? S.ui.overlay : null; if (!o || o.saving) return;
    o.saving = true; o.error = null; renderOverlay();
    try {
      await aiSearchIndex.remove(o.id);
      if (S.ui.overlay !== o) return;
      cancelAiIndex(); closeOverlay(); renderOverlay(); toast(t('aiIndex.deleted'));
      location.hash = o.source ? '#/catalog?table=' + encodeURIComponent(o.source) : '#/catalog';
    } catch (error) { if (S.ui.overlay !== o) return; o.saving = false; o.error = error.message; renderOverlay(); }
  },
  async catalogAiIndexSave() {
    const o = current(); if (!o || o.saving) return;
    o.saving = true; o.error = null; renderOverlay();
    try {
      const index = await aiSearchIndex.create({endpointId: o.endpointId, name: o.name.trim(), table: o.table.fullName, primaryKey: o.primaryKey, textColumn: o.textColumn, columns: o.columns});
      if (current() !== o) return;
      closeOverlay(); renderOverlay();
      location.hash = '#/catalog?aiIndex=' + encodeURIComponent(index.id);
    } catch (error) { if (current() !== o) return; o.saving = false; o.error = error.message; renderOverlay(); }
  },
};

// ---- Index page ----
// While the index syncs or is being provisioned, the page asks again every POLL_MS; it stops when the state settles or the page is left.
function schedule() {
  clearTimeout(poll); poll = null;
  const ui = S.ui.aiIndex, id = S.ui.params?.aiIndex;
  if (ui?.index && ui.id === id && id && isSyncing({index: ui.index})) poll = setTimeout(() => { void loadAiIndex(true); }, POLL_MS);
}
export async function loadAiIndex(quiet = false) {
  const id = S.ui.params?.aiIndex; if (!id) return;
  cancelAiIndex(); const controller = read = new AbortController();
  if (!quiet || S.ui.aiIndex?.id !== id) S.ui.aiIndex = {id, status: 'loading', index: null, error: null, syncing: false, endpoints: []};
  render();
  const ui = S.ui.aiIndex;
  try {
    const index = await aiSearchIndex.get(id, {signal: controller.signal}); if (read !== controller || S.ui.aiIndex !== ui) return;
    Object.assign(ui, {status: 'ready', index, error: null});
    if (!quiet) aiSearchIndex.endpointsHolding(id, {signal: controller.signal}).then(list => { if (S.ui.aiIndex === ui) { ui.endpoints = list; render(); } }, () => {});
  } catch (error) {
    if (controller.signal.aborted || read !== controller || S.ui.aiIndex !== ui) return;
    if (quiet && ui.index) ui.error = error.message; else Object.assign(ui, {status: 'error', error: error.message});
  }
  render(); schedule();
}
