// State and actions of the classic permission dialog (job, pipeline). Opened by openObjectPermissions(kind, id, name, element).
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {objectPermissions} from '../services/object-permissions.js';
import {objectPermissionsDialog} from '../components/object-permissions.js';
import {renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';

let read, searchTimer, searchRequest;
const state = () => S.ui.objPerm;
const key = rows => JSON.stringify(rows.map(r => [r.kind, r.principalId, r.level]));
const dirty = u => { u.dirty = key(u.draft) !== key(u.rows); };
export const objectPermissionsOverlay = () => objectPermissionsDialog(state() || {status: 'loading'});
export async function openObjectPermissions(kind, id, name, element) {
  read?.abort();
  const controller = read = new AbortController();
  const u = S.ui.objPerm = {kind, id, name, status: 'loading', rows: [], draft: [], levels: objectPermissions.levels(kind), error: null, saving: false, dirty: false, query: '', selected: null, newLevel: '', suggestions: [], open: false};
  openOverlay('objPerm', element);
  renderOverlay();
  try {
    const result = await objectPermissions.get(kind, id, controller.signal);
    if (controller.signal.aborted || state() !== u) return;
    Object.assign(u, {status: 'success', rows: result.rows, draft: structuredClone(result.rows), etag: result.etag});
  } catch (error) {
    if (controller.signal.aborted || state() !== u) return;
    u.status = 'error';
    u.error = error.status === 404 || error.status === 501 ? phrase('Permissions for this ') + kind + phrase(' are not available on the server yet.') : error.message;
  }
  if (state() === u) renderOverlay();
}
export function closeObjectPermissions() {
  if (state()?.saving) return;
  read?.abort(); clearTimeout(searchTimer); searchRequest?.abort();
  const opener = closeOverlay();
  S.ui.objPerm = null;
  renderOverlay();
  focus(opener);
}
function search(u) {
  clearTimeout(searchTimer); searchRequest?.abort();
  const controller = searchRequest = new AbortController();
  u.searching = true; u.open = true;
  renderOverlay(); focus('[data-focus="objperm-subject"]');
  searchTimer = setTimeout(async () => {
    try { u.suggestions = await objectPermissions.principals(u.query, controller.signal); }
    catch (error) { if (controller.signal.aborted) return; u.suggestions = []; }
    if (controller.signal.aborted || state() !== u) return;
    u.searching = false; renderOverlay(); focus('[data-focus="objperm-subject"]');
  }, 200);
}
export const OP = {
  objPermClose: closeObjectPermissions,
  objPermPick(el) {
    const u = state(); if (!u) return;
    const p = u.suggestions.find(s => s.id === el.dataset.id && s.kind === el.dataset.kind); if (!p) return;
    u.selected = p; u.query = p.displayName || p.id; u.open = false; renderOverlay(); focus('[data-focus="objperm-level"]');
  },
  objPermAdd() {
    const u = state(); if (!u || !u.selected || u.status !== 'success') return;
    const p = u.selected;
    if (u.draft.some(r => r.kind === p.kind && r.principalId === p.id)) { u.error = phrase('This subject already has a permission.'); renderOverlay(); return; }
    u.draft.push({kind: p.kind, principalId: p.id, label: p.displayName || p.id, level: u.newLevel || u.levels[0][0], owner: false, locked: false, inherited: false});
    Object.assign(u, {selected: null, query: '', error: null, open: false}); dirty(u); renderOverlay(); focus('[data-focus="objperm-subject"]');
  },
  objPermRemove(el) { const u = state(), i = Number(el.dataset.index); if (!u || !u.draft[i] || u.draft[i].locked) return; u.draft.splice(i, 1); u.error = null; dirty(u); renderOverlay(); },
};
export const OPI = {
  objPermQuery(el) { const u = state(); if (!u || u.status !== 'success') return; u.query = el.value; u.selected = null; u.error = null; search(u); },
  objPermDraft(el) {
    const u = state(); if (!u || u.status !== 'success') return;
    if (el.name === 'level') { u.newLevel = el.value; return; }
    const i = Number(el.name.split('-')[1]);
    if (u.draft[i] && !u.draft[i].locked && u.levels.some(l => l[0] === el.value)) { u.draft[i].level = el.value; u.error = null; dirty(u); renderOverlay(); }
  },
};
export const OPS = {
  async objPermSave() {
    const u = state(); if (!u || !u.dirty || u.saving) return;
    u.saving = true; u.error = null; renderOverlay();
    try { await objectPermissions.save(u.kind, u.id, u.rows, u.draft, u.etag); u.saving = false; closeObjectPermissions(); toast(phrase('Permissions saved')); }
    catch (error) { u.saving = false; u.error = error.status === 409 || error.status === 412 ? phrase('These permissions changed somewhere else. Close the dialog and open it again.') : error.message; renderOverlay(); }
  },
};
