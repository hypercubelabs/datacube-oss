// SQL Editor Info Panel (in reference, "Info" on the right track): Workspace file data behind the open tab (saved query,
// notebook or file), read from GET /v1/assets/{id}, the unique source of name, owner, path and dates.
import {workspaceApi} from './workspace-api.js';
import {loadPeople} from './people.js';
import {resources} from './resources.js';
import {EU} from '../core/editor-state.js';

// Tab Workspace asset id (saved query, notebook or server file); null for what only exists in the browser.
export function assetIdOf(id) {
  const remote = resources.get(id)?.remote;
  if (!remote) return null;
  if (remote.queryId) return remote.version ? remote.queryId : null;
  return remote.notebookId || remote.fileId || null;
}

// Read the active and guard in EU.info; onChange redesigns the panel. A newer reading discards the previous one.
export async function loadEditorInfo(id, onChange = () => {}) {
  const assetId = assetIdOf(id);
  if (!assetId) { EU.info = {id, status: 'local'}; onChange(); return EU.info; }
  const state = EU.info = {id, status: 'loading'};
  onChange();
  try {
    await loadPeople();
    const entry = await workspaceApi.entry(assetId);
    if (EU.info !== state) return EU.info;
    EU.info = {id, status: 'ready', entry};
  } catch (error) {
    if (EU.info !== state) return EU.info;
    EU.info = {id, status: 'error', error: error?.message || String(error)};
  }
  onChange();
  return EU.info;
}

// The panel asks for the data from the tab that shows; reading starts out of the drawing (the drawing never fires another drawing on time).
let redraw = () => {};
export const setEditorInfoRedraw = fn => { redraw = fn; };
export function ensureEditorInfo(id) {
  if (!id || EU.info?.id === id) return;
  queueMicrotask(() => { if (EU.info?.id !== id && EU.rightPanel === 'info') void loadEditorInfo(id, redraw); });
}
