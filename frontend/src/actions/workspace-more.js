// Clone, Import and the description of the details panel (DAT-100, second round). One implementation, used by every screen that shows the piece:
// the Workspace row / tree / header menus and the editor menus open the same dialogs and call the same services.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {dialogState} from '../core/workspace-dialog-state.js';
import {workspaceApi} from '../services/workspace-api.js';
import {workspaceState, openMove, reloadFolders, remember, describe, loadWorkspace} from './workspace.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';

// Merged into the Workspace action tables by actions.js (not here: workspace.js and the editor import each other).
export const WM = {}, WMI = {}, WMS = {};
const dialogOpen = name => S.ui.overlay?.type === 'resourceForm' && S.ui.overlay.operation === name;
async function ensureRoots(u) {
  if (u.roots) return u.roots;
  u.roots = await workspaceApi.roots();
  for (const row of Object.values(u.roots)) if (row) remember(u, row);
  return u.roots;
}
// Opens the folder a clone landed in (the Workspace screen reloads it; from another screen it navigates there).
async function showFolder(u, id) {
  await reloadFolders([id]);
  const hash = '#/workspace?folder=' + encodeURIComponent(id);
  if (S.ui.route === 'workspace' && location.hash === hash) return loadWorkspace();
  location.hash = hash;
}
const taken = (error, name) => error?.status === 409 ? (error.serverMessage || phrase`An item named "${name}" already exists in the destination folder.`) : null;

// ---- Clone ----
// target: {id, kind, name, parent} of the item (a Workspace row or the item open in an editor).
export async function openCloneAsset(el, target) {
  const u = workspaceState();
  try {
    const roots = await ensureRoots(u);
    let dest = target.parent ? u.rows.get(target.parent) : null;
    if (!dest && target.parent) { try { dest = remember(u, await workspaceApi.get(target.parent)); } catch { /* the folder is not reachable: Home */ } }
    dest = dest || roots.home || roots.root;
    dialogState.clone = {target, name: '(Clone) ' + target.name, dest: dest.id, includeOutputs: true, error: null, saving: false};
    reopenClone(el);
  } catch (error) { toast(describe(error), true); }
}
function reopenClone(el) {
  openOverlay('resourceForm', el);
  Object.assign(S.ui.overlay, {operation: 'clone', id: null, draft: {}, error: null, saving: false});
  renderOverlay();
  focus('#clone-name');
  document.querySelector('#clone-name')?.select();
}
const rowTarget = row => ({id: row.ref?.id || row.id, kind: row.kind, name: row.name, parent: row.parent});
Object.assign(WM, {
  workspaceClone(el) {
    const u = workspaceState(), row = u.rows.get(S.ui.overlay?.id);
    closeOverlay();
    if (!row) return;
    return openCloneAsset(el, rowTarget(row));
  },
  cloneBrowse(el) {
    const c = dialogState.clone; if (!c || c.saving) return;
    openMove(el, 'pick', null, c.dest);
    Object.assign(S.ui.overlay, {title: phrase('Clone to'), confirmLabel: phrase('Select'), onPick: id => { c.dest = id; c.error = null; reopenClone(el); }});
    renderOverlay();
  },
  clonePickCancel(el) { reopenClone(el); },
});
Object.assign(WMI, {
  cloneName(el) {
    const c = dialogState.clone; if (!c) return;
    c.name = el.value; c.error = null;
    const submit = el.form?.querySelector('[data-clone-submit]'); if (submit) submit.disabled = c.saving || !c.name.trim();
    el.form?.querySelector('[data-clone-error]')?.remove();
  },
  cloneOutputs(el) { if (dialogState.clone) dialogState.clone.includeOutputs = el.checked; },
});
Object.assign(WMS, {
  async workspaceCloneForm() {
    const c = dialogState.clone, o = S.ui.overlay;
    if (!c || c.saving || !dialogOpen('clone')) return;
    const name = c.name.trim(); if (!name) return;
    c.saving = true; c.error = null; renderOverlay();
    try {
      await workspaceApi.clone(c.target, {name, parentId: c.dest, includeOutputs: c.target.kind === 'notebook' ? c.includeOutputs : undefined});
      if (S.ui.overlay !== o) return;
      closeOverlay(); renderOverlay();
      await showFolder(workspaceState(), c.dest);
    } catch (error) {
      c.saving = false; c.error = taken(error, name) || (error.status ? describe(error) : error.message);
      if (S.ui.overlay === o) renderOverlay();
    }
  },
});

// ---- Import ----
const newKey = () => crypto.randomUUID();
function openImport(el, folder) {
  dialogState.import = {folderId: folder.id, folderPath: folder.path || folder.name, mode: 'file', file: null, url: '', key: newKey(), error: null, saving: false};
  openOverlay('resourceForm', el);
  Object.assign(S.ui.overlay, {operation: 'import', id: null, draft: {}, error: null, saving: false});
  renderOverlay();
}
const importReady = i => !!i && !i.saving && (i.mode === 'file' ? !!i.file : !!i.url.trim());
const syncImport = () => { const b = document.querySelector('[data-import-submit]'); if (b) b.disabled = !importReady(dialogState.import); document.querySelector('[data-import-error]')?.remove(); };
function takeFile(file, count = 1) {
  const i = dialogState.import; if (!i || i.saving) return;
  if (count > 1) { i.error = phrase('Drop one file only.'); renderOverlay(); return; }
  i.file = file || null; i.error = null; i.key = newKey(); renderOverlay();
}
Object.assign(WM, {
  workspaceImport(el) {
    const u = workspaceState(), folder = u.rows.get(S.ui.overlay?.id || u.folder);
    closeOverlay();
    if (!folder?.canCreate) return;
    openImport(el, folder);
  },
  importBrowse() { document.querySelector('[data-import-file]')?.click(); },
  importRemoveFile() { takeFile(null); },
});
Object.assign(WMI, {
  importMode(el) { const i = dialogState.import; if (!i || i.saving) return; i.mode = el.value === 'url' ? 'url' : 'file'; i.error = null; renderOverlay(); },
  importFile(el) { takeFile(el.files?.[0] || null, el.files?.length || 0); },
  importUrl(el) { const i = dialogState.import; if (!i) return; i.url = el.value; i.error = null; i.key = newKey(); syncImport(); },
});
Object.assign(WMS, {
  async workspaceImportForm() {
    const i = dialogState.import, o = S.ui.overlay;
    if (!importReady(i) || !dialogOpen('import')) return;
    i.saving = true; i.error = null; renderOverlay();
    try {
      const items = i.mode === 'file' ? await workspaceApi.importFile(i.folderId, i.file, i.key) : await workspaceApi.importUrl(i.folderId, i.url);
      const u = workspaceState();
      items.forEach(row => remember(u, row));
      if (S.ui.overlay !== o) return;
      closeOverlay(); renderOverlay();
      await reloadFolders([i.folderId]);
      render();
    } catch (error) {
      i.saving = false; i.error = error.serverMessage ? `${error.message} ${error.serverMessage}`.trim() : error.status ? describe(error) : error.message;
      if (S.ui.overlay === o) renderOverlay();
    }
  },
});
// Drag and drop onto the Import dialog. Anywhere else while it is open a dropped file is ignored (the browser would otherwise open it).
const zone = event => event.target instanceof Element ? event.target.closest('[data-import-drop]') : null;
document.addEventListener('dragover', event => {
  if (!dialogOpen('import')) return;
  event.preventDefault();
  const z = zone(event);
  document.querySelectorAll('[data-import-drop]').forEach(el => { el.dataset.over = String(el === z); });
});
document.addEventListener('dragleave', event => { const z = zone(event); if (z && !z.contains(event.relatedTarget)) z.dataset.over = 'false'; });
document.addEventListener('drop', event => {
  if (!dialogOpen('import')) return;
  event.preventDefault();
  if (!zone(event) || dialogState.import?.mode !== 'file') return;
  const files = [...(event.dataTransfer?.files || [])];
  takeFile(files[0] || null, files.length);
});

// ---- Description (details panel) ----
const detailsRow = () => { const u = workspaceState(); return {u, row: u.rows.get(u.details?.id)}; };
Object.assign(WM, {
  detailsDescEdit() {
    const {u, row} = detailsRow(); if (!row || row.revision == null) return;
    Object.assign(u.details, {editing: true, draft: row.description || '', saving: false, error: null});
    render(); focus('#ws-description');
  },
  detailsDescCancel() { const {u} = detailsRow(); if (!u.details) return; Object.assign(u.details, {editing: false, error: null}); render(); },
  async detailsDescSave() {
    const {u, row} = detailsRow(), d = u.details; if (!row || !d?.editing || d.saving) return;
    d.saving = true; d.error = null; render();
    try {
      const updated = await workspaceApi.setDescription(row, d.draft);
      remember(u, updated);
      await reloadFolders([row.parent]);
      if (u.details === d) Object.assign(d, {editing: false, saving: false});
    } catch (error) { if (u.details === d) Object.assign(d, {saving: false, error: error.serverMessage || describe(error)}); }
    render();
  },
});
Object.assign(WMI, {
  detailsDesc(el) { const {u} = detailsRow(); if (u.details) { u.details.draft = el.value; u.details.error = null; } },
});
