import {phrase} from '../core/i18n.js';
import {entriesFromSaved} from '../services/query-parameters.js';
import {uid} from '../core/store.js';
// Version history of a file, saved query or notebook: list, comparison and restore (a restore writes a new version).
import {EU} from '../core/editor-state.js';
import {fileRemote, filesApi} from '../services/files-api.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {authoring} from '../services/authoring.js';
import {resources} from '../services/resources.js';
import {collabApi} from '../services/collab-api.js';
import {editorRemote} from '../services/editor-remote.js';
import {notebooksApi, notebookRemote} from '../services/notebooks-api.js';
import {rowFrom} from '../services/notebooks-bodies.js';
import {loadPeople, personLabel} from '../services/people.js';
import {synchronizeResourceModels} from '../ui/code-editor.js';

const friendly = error => error?.message || phrase('Something went wrong. Try again.');
const sessionOf = () => authoring.get(EU.focusedId || EU.activeId);
const metaOf = id => resources.get(id)?.remote;
export const cellsText = cells => cells.map((cell, index) => `-- Cell ${index + 1} (${cell.language || 'text'})\n${cell.content ?? ''}`).join('\n\n');
const currentText = session => session.resource.type === 'Query' || fileRemote.isRemote(session.id) ? String(authoring.cells(session.id)[0]?.content ?? '') : cellsText(authoring.cells(session.id));

function fileItems(page) {
  return page.items.map(item => ({
    key: String(item.revision), version: item.revision, file: true,
    at: item.createdAt, by: personLabel(item.createdBy),
  }));
}
async function loadList(session, state) {
  const meta = metaOf(session.id);
  await loadPeople();
  if (meta.fileId) {
    const page = await filesApi.versions(meta.fileId);
    state.nextBefore = page.nextBefore;
    return fileItems(page);
  }
  if (session.resource.type === 'Query') {
    // A new question that was never saved has no version on the server yet: the panel shows only the hanging one.
    if (!meta.version) return [];
    const items = await collabApi.queryVersions(meta.queryId);
    return items.map(item => ({key: String(item.version), version: item.version, at: item.at, by: item.by ? personLabel(item.by) : null, sql: item.sql}));
  }
  const page = await notebooksApi.versions(meta.notebookId, {limit: 100});
  return page.items.map(item => ({key: String(item.version), version: item.version, at: item.publishedAt, by: null, cells: item.cellCount}));
}
async function textOf(session, key, state) {
  if (key === 'current') return currentText(session);
  const item = state.items.find(entry => entry.key === key);
  if (!item) return '';
  if (item.sql !== undefined) return item.sql;
  if (item.file) return (await filesApi.version(metaOf(session.id).fileId, item.version)).content;
  const doc = await notebooksApi.version(metaOf(session.id).notebookId, item.version);
  return cellsText(docCells(doc));
}
const docCells = doc => { const row = rowFrom(doc, null); return [{id: row.primaryCellId, language: row.language, content: row.content}, ...row.cells]; };
async function ensureTexts(session) {
  const state = EU.versions;
  if (!state?.view) return;
  for (const key of new Set([state.view.a, state.view.b])) if (state.texts[key] === undefined || key === 'current') state.texts[key] = await textOf(session, key, state);
}
const refresh = () => { render(); };

export async function restoreVersion(session, key) {
  const state = EU.versions, item = state?.items.find(entry => entry.key === key), meta = metaOf(session.id);
  if (!item || !meta || state.id !== session.id) throw new Error(phrase('This version is unavailable.'));
  if (meta.fileId) {
    if (!item.file || !session.canEdit || session.conflict) throw new Error(phrase('This version is unavailable.'));
    const id = session.id, snapshot = structuredClone(session.resource);
    const {content} = await filesApi.version(meta.fileId, item.version);
    // Do not record an old review of a save or an edition made during reading.
    if (authoring.get(id) !== session || metaOf(id)?.etag !== meta.etag || session.resource.content !== snapshot.content)
      throw new Error(phrase('The file changed. Your draft was kept. Reopen the history and try again.'));
    await fileRemote.save(id, content);
    if (authoring.get(id) !== session) return;
    // If there was typing during PUT, just confirm what the server received.
    const changed = session.resource.content !== snapshot.content;
    if (!changed) authoring.patch(id, {content});
    authoring.save(id, {version: false, snapshot: {...snapshot, content}});
    if (!changed) synchronizeResourceModels(id, authoring.cells(id));
    render();
    return;
  }
  if (session.resource.type === 'Query') {
    const before=JSON.stringify(session.resource);
    const done = await collabApi.restoreQuery(meta.queryId, item.version, meta.etag);
    if(authoring.get(session.id)!==session||JSON.stringify(session.resource)!==before||(metaOf(session.id)?.contextEdit??0)!==(meta.contextEdit??0))throw Error(phrase('The query changed while the version was restored. Your draft was kept; reload to see the restored version.'));
    const sql = editorRemote.adopt(session.id, done.saved, done.etag);
    authoring.patch(session.id,{content:sql,parameters:entriesFromSaved(done.saved,uid),visualizations:structuredClone(done.saved.visualizations??[])}); synchronizeResourceModels(session.id, authoring.cells(session.id)); authoring.save(session.id, {version: false});
  } else {
    const doc = await notebooksApi.version(meta.notebookId, item.version);
    authoring.replaceCells(session.id, docCells(doc)); synchronizeResourceModels(session.id, authoring.cells(session.id));
    await notebookRemote.save(session.id, authoring.cells(session.id)); authoring.save(session.id, {version: false});
  }
  render();
}

export const versionActions = {
  async editorVersionsLoad() {
    const session = sessionOf();
    if (!session || !metaOf(session.id)) return;
    const state = EU.versions = {id: session.id, status: 'loading', items: [], texts: {}, view: null, error: ''};
    refresh();
    try {
      const items = await loadList(session, state);
      if (EU.versions !== state) return;
      if (!metaOf(session.id)?.fileId) items.sort((x, y) => String(y.at || '').localeCompare(String(x.at || '')) || y.version - x.version);
      Object.assign(state, {status: 'ready', items});
    } catch (error) { if (EU.versions !== state) return; Object.assign(state, {status: 'error', error: friendly(error)}); }
    refresh();
  },
  async editorVersionsMore() {
    const session = sessionOf(), state = EU.versions;
    if (!session || state?.id !== session.id || !state.nextBefore || state.loadingMore) return;
    state.loadingMore = true;
    refresh();
    try {
      const page = await filesApi.versions(metaOf(session.id).fileId, state.nextBefore);
      if (EU.versions !== state) return;
      state.items.push(...fileItems(page));
      state.nextBefore = page.nextBefore;
    } catch (error) { toast(friendly(error), true); }
    finally { state.loadingMore = false; refresh(); }
  },
  async editorVersionOpen(el) {
    const session = sessionOf(), state = EU.versions;
    if (!session || state?.id !== session.id) return;
    state.view = {a: el.dataset.key, b: 'current'}; state.texts = {};
    refresh();
    try { await ensureTexts(session); } catch (error) { state.view = null; toast(friendly(error), true); }
    refresh();
  },
  // "Last edit was ..." link: opens the history already comparing the latest saved version with the pending one.
  async editorLastEdit() {
    EU.rightPanel = 'versions'; render();
    await versionActions.editorVersionsLoad();
    const first = EU.versions?.items?.[0];
    if (first) await versionActions.editorVersionOpen({dataset: {key: first.key}});
  },
  editorVersionExit() { if (EU.versions) EU.versions.view = null; refresh(); },
  editorVersionRestore(el) {
    const session = sessionOf();
    if (!session) return;
    openRestoreDialog(el, el.dataset.key);
  },
};
export const versionInputs = {
  async editorVersionPick(el) {
    const session = sessionOf(), state = EU.versions;
    if (!session || !state?.view || state.id !== session.id) return;
    state.view = {...state.view, [el.dataset.side]: el.value};
    try { await ensureTexts(session); } catch (error) { state.view = null; toast(friendly(error), true); }
    refresh();
  },
};
let openRestoreDialog = () => {};
export const onRestoreDialog = fn => { openRestoreDialog = fn; };
