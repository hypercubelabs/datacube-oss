// Catalog > Clean Rooms (CAT-08, part 1): list, create, one room (Overview, Assets, Collaborators, Events), Accept / Leave for guests,
// Delete and Change owner for the owner. The server decides everything; a 403 turns the page read-only.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {cleanRooms, NAME, ALIAS, IDENTIFIER, MAX_COLLABORATORS} from '../services/clean-rooms.js';
import {catalogApi} from '../services/catalog-api.js';
import {NBA, NBI, NBS, dialogLanguage, loadTab, cancelNotebooks, isNotebookKind, confirmNotebook} from './catalog-clean-rooms-notebooks.js';
import {roomUi, act, dialog, submit, current, forbidden} from './catalog-clean-rooms-core.js';

let read, pick;
export function cancelCleanRooms() { cancelNotebooks(); read?.abort(); read = null; pick?.abort(); pick = null; }

// ---- Loading ----
export async function loadCleanRooms() {
  cancelCleanRooms(); const controller = read = new AbortController();
  const ui = S.ui.cleanRooms = {status: 'loading', items: S.ui.cleanRooms?.items || [], context: S.ui.cleanRooms?.context || null, error: null, readOnly: false};
  render();
  try {
    const [items, context] = await Promise.all([cleanRooms.list({signal: controller.signal}), cleanRooms.context({signal: controller.signal}).catch(() => null)]);
    if (read !== controller || S.ui.cleanRooms !== ui) return;
    Object.assign(ui, {status: 'ready', items, context});
  } catch (error) {
    if (controller.signal.aborted || read !== controller || S.ui.cleanRooms !== ui) return;
    Object.assign(ui, {status: 'error', error: error.message, readOnly: forbidden(error)});
  }
  render();
}
async function loadParts(ui, controller) {
  const id = ui.id;
  Object.assign(ui, {assetsStatus: 'loading', eventsStatus: 'loading'}); render();
  const settle = async (key, status, work) => {
    try { ui[key] = await work(); ui[status] = 'ready'; } catch (error) { if (controller.signal.aborted) return; ui[status] = 'error'; if (forbidden(error)) ui.readOnly = true; else ui.error = error.message; }
  };
  await Promise.all([settle('assets', 'assetsStatus', () => cleanRooms.assets(id, {signal: controller.signal})), settle('events', 'eventsStatus', () => cleanRooms.events(id, {signal: controller.signal}))]);
  if (read === controller && S.ui.cleanRoom === ui) render();
}
export async function loadCleanRoom(quiet = false) {
  const id = S.ui.params?.cleanRoom; if (!id) return;
  cancelCleanRooms(); const controller = read = new AbortController();
  const previous = S.ui.cleanRoom?.id === id ? S.ui.cleanRoom : null;
  const ui = S.ui.cleanRoom = quiet && previous ? previous : {id, status: 'loading', room: null, etag: null, assets: [], events: [], error: null, busy: false, readOnly: false, tab: 'Overview'};
  ui.tab = S.ui.params?.tab || 'Overview'; ui.notebookId = S.ui.params?.notebook || null; ui.runId = S.ui.params?.run || null;
  if (!S.ui.cleanRooms?.context) cleanRooms.context({signal: controller.signal}).then(context => { S.ui.cleanRooms = {...(S.ui.cleanRooms || {}), context}; if (S.ui.cleanRoom === ui) render(); }, () => {});
  render();
  try {
    const {room, etag} = await cleanRooms.get(id, {signal: controller.signal});
    if (read !== controller || S.ui.cleanRoom !== ui) return;
    Object.assign(ui, {status: 'ready', room, etag, error: null});
  } catch (error) {
    if (controller.signal.aborted || read !== controller || S.ui.cleanRoom !== ui) return;
    Object.assign(ui, {status: 'error', error: error.message, readOnly: forbidden(error)}); render(); return;
  }
  render(); await loadParts(ui, controller);
  if (read === controller && S.ui.cleanRoom === ui) await loadTab(ui);
}

const clean = value => String(value ?? '').trim();

// ---- Click actions ----
export const CRA = {
  ...NBA,
  cleanRoomsRefresh() { return S.ui.params?.cleanRoom ? loadCleanRoom(true) : loadCleanRooms(); },
  cleanRoomCreateOpen(el) {
    if (S.ui.cleanRooms?.readOnly) return;
    dialog('cleanRoomCreate', el, {name: '', alias: 'creator', collaborators: [{sharingIdentifier: '', alias: ''}], workspaces: S.ui.cleanRooms?.context?.workspaces || [], workspacePick: ''});
    focus('input[name=name]');
  },
  cleanRoomCollabAdd() { const o = current(); if (!o || o.saving || o.collaborators.length >= MAX_COLLABORATORS) return; o.collaborators.push({sharingIdentifier: '', alias: ''}); renderOverlay(); },
  /** Invites a workspace from the same account: the server already returns its identifier (only those that the person administers). */
  cleanRoomWorkspaceAdd() {
    const o = current(); if (!o || o.saving || o.collaborators.length >= MAX_COLLABORATORS) return;
    const w = (o.workspaces || []).find(item => item.workspaceId === o.workspacePick); if (!w) return;
    if (o.collaborators.some(c => c.sharingIdentifier === w.sharingIdentifier)) { o.error = t('cleanRooms.err.duplicate'); renderOverlay(); return; }
    const alias = String(w.name || w.workspaceId).toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, 'w_').slice(0, 63) || 'workspace';
    const blank = o.collaborators.findIndex(c => !c.sharingIdentifier && !c.alias);
    const row = {sharingIdentifier: w.sharingIdentifier, alias};
    if (blank >= 0) o.collaborators[blank] = row; else o.collaborators.push(row);
    o.workspacePick = ''; o.error = null; renderOverlay();
  },
  cleanRoomCollabRemove(el) { const o = current(); if (!o || o.saving) return; o.collaborators.splice(Number(el.dataset.index), 1); renderOverlay(); },
  async cleanRoomAssetAddOpen(el) {
    const ui = roomUi(); if (!ui || ui.readOnly || !ui.room.canModify) return;
    dialog('cleanRoomAsset', el, {catalogs: [], schemas: [], tables: [], catalog: '', schema: '', table: '', alias: '', partitionColumn: '', partitionValue: '', loading: true, roomId: ui.id});
    const o = S.ui.overlay; pick?.abort(); pick = new AbortController();
    try { o.catalogs = await catalogApi.listCatalogs({signal: pick.signal}); } catch (error) { if (pick.signal.aborted) return; o.error = error.message; }
    if (current() !== o) return; o.loading = false; renderOverlay(); focus('select[name=catalog]');
  },
  cleanRoomAssetRemoveAsk(el) {
    const ui = roomUi(); const asset = ui?.assets.find(a => a.id === el.dataset.id); if (!asset) return;
    dialog('cleanRoomConfirm', el, {kind: 'removeAsset', assetId: asset.id, name: asset.alias});
  },
  async cleanRoomAssetRefresh(el) {
    const ui = roomUi(); const asset = ui?.assets.find(a => a.id === el.dataset.id); if (!asset) return;
    await act(ui, async () => { const fresh = await cleanRooms.refreshAsset(ui.id, asset); ui.assets = ui.assets.map(a => a.id === asset.id ? fresh : a); }, () => toast(t('cleanRooms.assetRefreshed')));
  },
  async cleanRoomAccept() {
    const ui = roomUi(); if (!ui || !ui.room.invited) return;
    await act(ui, async () => { const result = await cleanRooms.accept(ui.id); ui.room = result.room; ui.etag = result.etag; }, () => { toast(t('cleanRooms.accepted')); void loadParts(ui, read || new AbortController()); });
  },
  cleanRoomLeaveAsk(el) { const ui = roomUi(); if (!ui) return; dialog('cleanRoomConfirm', el, {kind: el.dataset.value === 'decline' ? 'decline' : 'leave', name: ui.room.name}); },
  cleanRoomDeleteAsk(el) { const ui = roomUi(); if (!ui || !ui.room.isOwner) return; dialog('cleanRoomConfirm', el, {kind: 'delete', name: ui.room.name}); },
  cleanRoomOwnerOpen(el) {
    const ui = roomUi(); if (!ui || !ui.room.isOwner) return;
    const others = ui.room.collaborators.filter(c => c.state === 'active' && c.alias !== ui.room.ownerAlias);
    dialog('cleanRoomOwner', el, {options: others.map(c => c.alias), ownerAlias: others[0]?.alias || ''}); focus('select[name=ownerAlias]');
  },
};

// ---- Input actions ----
export const CRI = {
  ...NBI,
  cleanRoomField(el) {
    const o = current(); if (!o || o.saving) return;
    o.error = null; o[el.dataset.field] = el.value;
    const f = el.dataset.field;
    if (f === 'workspacePick') renderOverlay(); // "Add workspace" only enables with a chosen workspace.
    if (o.type === 'cleanRoomNotebook' && f === 'language') dialogLanguage(el.value);
    if (o.type === 'cleanRoomAsset' && (f === 'catalog' || f === 'schema' || f === 'table')) void CRI.cleanRoomPick(o, f);
  },
  cleanRoomCollab(el) { const o = current(); if (!o || o.saving) return; o.error = null; o.collaborators[Number(el.dataset.index)][el.dataset.field] = el.value; },
  // Catalog -> schema -> table, each list asked to the Catalog when the one above is chosen.
  async cleanRoomPick(o, field) {
    pick?.abort(); pick = new AbortController(); const signal = pick.signal;
    if (field === 'catalog') Object.assign(o, {schema: '', table: '', schemas: [], tables: []});
    if (field === 'schema') Object.assign(o, {table: '', tables: []});
    if (field === 'table' && o.table && !o.alias) o.alias = o.table.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^[^a-z]+/, 't');
    if (field === 'table') return renderOverlay();
    o.loading = true; renderOverlay();
    try {
      if (field === 'catalog' && o.catalog) o.schemas = await catalogApi.listSchemas(o.catalog, signal);
      if (field === 'schema' && o.schema) o.tables = await catalogApi.listTables(o.catalog, o.schema, signal);
    } catch (error) { if (signal.aborted) return; o.error = error.message; }
    if (current() !== o) return; o.loading = false; renderOverlay();
  },
};

// ---- Submit actions ----
export const CRS = {
  ...NBS,
  async cleanRoomCreateSave() {
    const o = S.ui.overlay?.type === 'cleanRoomCreate' ? S.ui.overlay : null; if (!o || o.saving) return;
    const name = clean(o.name), alias = clean(o.alias);
    const collaborators = o.collaborators.map(c => ({sharingIdentifier: clean(c.sharingIdentifier), alias: clean(c.alias)})).filter(c => c.sharingIdentifier || c.alias);
    const problem = !NAME.test(name) ? t('cleanRooms.err.name') : !ALIAS.test(alias) ? t('cleanRooms.err.alias')
      : collaborators.some(c => !IDENTIFIER.test(c.sharingIdentifier)) ? t('cleanRooms.err.identifier') : collaborators.some(c => !ALIAS.test(c.alias)) ? t('cleanRooms.err.collabAlias')
      : new Set([alias, ...collaborators.map(c => c.alias)]).size !== collaborators.length + 1 ? t('cleanRooms.err.duplicate') : '';
    if (problem) { o.error = problem; return renderOverlay(); }
    await submit(o, async () => {
      const {room} = await cleanRooms.create({name, alias, collaborators});
      if (current() !== o) return;
      closeOverlay(); renderOverlay(); toast(t('cleanRooms.created'));
      location.hash = '#/catalog?cleanRoom=' + encodeURIComponent(room.id);
    });
  },
  async cleanRoomAssetSave() {
    const o = S.ui.overlay?.type === 'cleanRoomAsset' ? S.ui.overlay : null; if (!o || o.saving) return;
    const alias = clean(o.alias), column = clean(o.partitionColumn), value = clean(o.partitionValue);
    const problem = !o.catalog || !o.schema || !o.table ? t('cleanRooms.err.table') : !ALIAS.test(alias) ? t('cleanRooms.err.alias') : (column || value) && !(column && value) ? t('cleanRooms.err.partition') : '';
    if (problem) { o.error = problem; return renderOverlay(); }
    await submit(o, async () => {
      const asset = await cleanRooms.addAsset(o.roomId, {catalog: o.catalog, schema: o.schema, table: o.table, alias, partition: column ? {column, value} : undefined});
      if (current() !== o) return;
      const ui = S.ui.cleanRoom; if (ui?.id === o.roomId) ui.assets = [...ui.assets, asset];
      closeOverlay(); renderOverlay(); render(); toast(t('cleanRooms.assetAdded'));
    });
  },
  async cleanRoomOwnerSave() {
    const o = S.ui.overlay?.type === 'cleanRoomOwner' ? S.ui.overlay : null; const ui = roomUi(); if (!o || o.saving || !ui) return;
    if (!o.ownerAlias) { o.error = t('cleanRooms.err.owner'); return renderOverlay(); }
    await submit(o, async () => {
      const result = await cleanRooms.changeOwner(ui.id, o.ownerAlias, ui.etag);
      if (current() !== o) return;
      ui.room = result.room; ui.etag = result.etag; closeOverlay(); renderOverlay(); render(); toast(t('cleanRooms.ownerChanged'));
      void cleanRooms.events(ui.id).then(events => { if (S.ui.cleanRoom === ui) { ui.events = events; render(); } }, () => {});
    });
  },
  // One confirmation for Delete, Leave, Decline and Remove asset.
  async cleanRoomConfirmSave() {
    const o = S.ui.overlay?.type === 'cleanRoomConfirm' ? S.ui.overlay : null; const ui = roomUi(); if (!o || o.saving || !ui) return;
    if (isNotebookKind(o.kind)) return confirmNotebook(o, ui);
    await submit(o, async () => {
      if (o.kind === 'removeAsset') {
        const asset = ui.assets.find(a => a.id === o.assetId); if (!asset) throw new Error(t('cleanRooms.loadFailed'));
        await cleanRooms.removeAsset(ui.id, asset);
        if (current() !== o) return;
        ui.assets = ui.assets.filter(a => a.id !== asset.id); closeOverlay(); renderOverlay(); render(); toast(t('cleanRooms.assetRemoved')); return;
      }
      if (o.kind === 'delete') await cleanRooms.remove(ui.id, ui.etag); else await cleanRooms.leave(ui.id);
      if (current() !== o) return;
      cancelCleanRooms(); closeOverlay(); renderOverlay(); toast(t(o.kind === 'delete' ? 'cleanRooms.deleted' : o.kind === 'decline' ? 'cleanRooms.declined' : 'cleanRooms.left'));
      location.hash = '#/catalog?cleanRooms=1';
    });
  },
};

export {roomUi, act, dialog, submit, current};
