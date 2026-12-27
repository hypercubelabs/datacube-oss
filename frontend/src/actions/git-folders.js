// Status and actions of Git (DAT-248, WSP-01/SQL-09) folders and Git (Settings › Linked accounts) credentials.
// Each button calls the real route (/v1/git-folders, /v1/git-credentials); the server clones, pulls, branch swaps, Reset and Commit & Push.
// The typed token lives only in the draft of the open dialogue: it comes out in a single request and the draft is deleted on time.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {gitApi, gitError, gitFolderBody, providerFromUrl, folderNameFromUrl} from '../services/git-api.js';

const overlay = type => S.ui.overlay?.type === type ? S.ui.overlay : null;
const dialog = () => overlay('gitDialog');
// After you've touched the Git folder items, Workspace opens reloads the folder (the server is the source).
async function refreshWorkspace(folderId) {
  if (S.ui.route !== 'workspace') return;
  const {loadWorkspace} = await import('./workspace.js');
  if (folderId && S.ui.workspace?.real) S.ui.workspace.children[folderId] = undefined;
  await loadWorkspace({refresh: true});
}

// ——— Create › Git folder ———
export function openGitCreate(el, parent) {
  closeOverlay(); openOverlay('gitCreate', el);
  Object.assign(S.ui.overlay, {parentId: parent.ref?.id || parent.id, draft: {url: '', provider: '', name: '', providerTouched: false, nameTouched: false}, busy: false, error: null});
  renderOverlay(); focus('[data-focus="git-url"]');
}

// —— Git dialogue ———
async function loadDialog(o) {
  try {
    const folder = o.folderId ? await gitApi.get(o.folderId) : await gitApi.containing(o.containing);
    if (dialog() !== o) return;
    if (!folder) { Object.assign(o, {status: 'none'}); renderOverlay(); return; }
    Object.assign(o, {status: 'ready', folder, folderId: folder.id, title: folder.name, error: null});
    renderOverlay();
    loadBranches(o);
  } catch (error) {
    if (dialog() !== o) return;
    Object.assign(o, {status: 'error', error: gitError(error)}); renderOverlay();
  }
}
async function loadBranches(o) {
  try { const branches = await gitApi.branches(o.folder); if (dialog() !== o) return; Object.assign(o, {branches, branchesError: null}); }
  catch (error) { if (dialog() !== o) return; Object.assign(o, {branches: null, branchesError: gitError(error)}); }
  renderOverlay();
}
/** Opens the Git dialog of a Git folder (id) or Git folder containing an item (containing: item id, SQL-09). */
export function openGitDialog(el, {folderId = null, containing = null, title = ''} = {}) {
  closeOverlay(); openOverlay('gitDialog', el);
  Object.assign(S.ui.overlay, {folderId, containing, title, status: 'loading', folder: null, branches: null, branchesError: null, view: 'main', kebab: false, conflicts: [], conflictOp: null, draft: {message: '', description: '', name: '', base: '', resetBranch: ''}, busy: false, error: null});
  renderOverlay();
  return loadDialog(S.ui.overlay);
}
// A dialog operation: locks the buttons, calls the server, shows conflicts (nothing applied) or the new folder.
async function operate(o, run, {done, op}) {
  if (o.busy) return;
  Object.assign(o, {busy: true, error: null, kebab: false}); renderOverlay();
  try {
    const result = await run(o.folder);
    if (dialog() !== o) return;
    o.folder = result.folder;
    if (result.conflicts?.length) { Object.assign(o, {busy: false, view: 'conflicts', conflicts: result.conflicts, conflictOp: op}); renderOverlay(); return; }
    Object.assign(o, {busy: false, view: 'main', conflicts: [], conflictOp: null});
    if (op === 'commit') Object.assign(o.draft, {message: '', description: ''});
    toast(typeof done === 'function' ? done(result) : done);
    renderOverlay();
    loadBranches(o);
    await refreshWorkspace(o.folder.id);
  } catch (error) {
    if (dialog() !== o) return;
    Object.assign(o, {busy: false, error: gitError(error)});
    // The folder changed since the dialog opened: reread to show the right state (the new revision goes in the next If-Match).
    if (error?.status === 409 && !error?.serverMessage) try { o.folder = await gitApi.get(o.folder.id); } catch { /* I'm sorry. */ }
    renderOverlay();
  }
}

// ——— Settings › Linked accounts ———
export const linkedState = () => S.ui.gitLinked ||= {status: 'idle', items: [], error: null};
export async function loadLinked() {
  const u = linkedState();
  if (u.status !== 'ready') u.status = 'loading';
  try { const items = await gitApi.credentials(); Object.assign(u, {status: 'ready', items, error: null}); }
  catch (error) { Object.assign(u, {status: 'error', error: gitError(error)}); }
  render();
}
/** Content of the section: Reread the list every time the person enters the section (each navigation brings a new S.ui.params). */
export function linkedSection(draw) {
  const u = linkedState();
  if (u.params !== S.ui.params) { u.params = S.ui.params; if (u.status !== 'ready') u.status = 'loading'; queueMicrotask(loadLinked); }
  return draw(u);
}
const credentialOf = id => linkedState().items.find(c => c.id === id) || null;
function openCredential(el, kind, credential = null) {
  closeOverlay(); openOverlay('gitCredential', el);
  Object.assign(S.ui.overlay, {kind, credential, draft: {provider: credential?.provider ?? '', username: credential?.username ?? '', token: '', isDefault: credential?.isDefault ?? false}, busy: false, error: null});
  renderOverlay(); focus(kind === 'add' ? '[data-focus="git-credential-provider"]' : '[data-focus="git-credential-username"]');
}
async function credentialChange(o, run, message) {
  if (o.busy) return;
  Object.assign(o, {busy: true, error: null}); renderOverlay();
  try {
    await run();
    if (overlay('gitCredential') === o) closeOverlay();
    o.draft.token = '';
    toast(t(message)); renderOverlay();
    await loadLinked();
  } catch (error) {
    // The typed token does not return to the screen: after an error the person type again.
    o.draft.token = '';
    if (overlay('gitCredential') !== o) return;
    Object.assign(o, {busy: false, error: gitError(error)}); renderOverlay();
  }
}

export const GFA = {
  gitClose() { const o = S.ui.overlay; if (o?.busy) return; if (o?.draft) o.draft.token = ''; closeOverlay(); renderOverlay(); },
  gitOpen(el) { const u = S.ui.workspace, row = u?.rows?.get(el.dataset.id); return openGitDialog(el, {folderId: el.dataset.id, title: row?.name || ''}); },
  gitOpenRow(el) { return GFA.gitOpen(el); },
  gitRetry() { const o = dialog(); if (!o) return; Object.assign(o, {status: 'loading', error: null}); renderOverlay(); return loadDialog(o); },
  gitKebab() { const o = dialog(); if (!o || o.busy) return; o.kebab = !o.kebab; renderOverlay(); if (o.kebab) focus('.git-kebab-menu .menu-item'); },
  gitBranchOpen() { const o = dialog(); if (!o?.folder || o.busy) return; Object.assign(o, {view: 'branch', kebab: false, error: null}); Object.assign(o.draft, {name: '', base: o.folder.branch}); renderOverlay(); focus('[data-focus="git-branch-name"]'); },
  gitResetOpen() { const o = dialog(); if (!o?.folder || o.busy) return; Object.assign(o, {view: 'reset', kebab: false, error: null}); o.draft.resetBranch = o.folder.branch; renderOverlay(); focus('[data-focus="git-reset-branch"]'); },
  gitBack() { const o = dialog(); if (!o || o.busy) return; Object.assign(o, {view: 'main', conflicts: [], conflictOp: null, error: null}); renderOverlay(); },
  gitPull() { const o = dialog(); if (!o?.folder) return; return operate(o, folder => gitApi.pull(folder), {op: 'pull', done: t('git.dialog.pulled')}); },
  gitResolve(el) { const o = dialog(); if (!o?.folder || o.conflictOp !== 'pull') return; const strategy = el.dataset.value === 'take_incoming' ? 'take_incoming' : 'keep_current'; return operate(o, folder => gitApi.pull(folder, strategy), {op: 'pull', done: t('git.dialog.pulled')}); },
  gitLinkedRetry() { linkedState().status = 'loading'; render(); return loadLinked(); },
  gitCredentialAdd(el) { return openCredential(el, 'add'); },
  gitCredentialMenu(el) { if (S.ui.overlay?.type === 'gitCredentialMenu' && S.ui.overlay.id === el.dataset.id) { closeOverlay(); renderOverlay(); return; } openOverlay('gitCredentialMenu', el); S.ui.overlay.id = el.dataset.id; renderOverlay(); focus('.git-credential-menu .menu-item:not([disabled])'); },
  gitCredentialEdit(el) { const c = credentialOf(el.dataset.id); if (c) openCredential(el, 'edit', c); },
  gitCredentialDelete(el) { const c = credentialOf(el.dataset.id); if (c) openCredential(el, 'delete', c); },
  async gitCredentialDefault(el) {
    const c = credentialOf(el.dataset.id); closeOverlay(); renderOverlay(); if (!c || c.isDefault) return;
    try { await gitApi.setDefault(c); toast(t('git.credential.defaultSet')); } catch (error) { toast(gitError(error), true); }
    await loadLinked();
  },
  gitCredentialRemove() { const o = overlay('gitCredential'); if (!o || o.kind !== 'delete') return; return credentialChange(o, () => gitApi.removeCredential(o.credential), 'git.credential.deleted'); },
};

export const GFI = {
  gitCreateDraft(el) {
    const o = overlay('gitCreate'); if (!o || o.busy) return;
    const d = o.draft;
    if (el.name === 'provider') { d.provider = el.value; d.providerTouched = true; return; }
    if (el.name === 'name') { d.name = el.value; d.nameTouched = !!el.value; return; }
    if (el.name !== 'url') return;
    d.url = el.value;
    // As in the reference: the provider and folder name leave the URL until the person chooses others.
    const form = el.closest('form');
    if (!d.providerTouched) { d.provider = providerFromUrl(d.url) || ''; const select = form?.querySelector('[name="provider"]'); if (select) select.value = d.provider; }
    if (!d.nameTouched) { d.name = folderNameFromUrl(d.url); const input = form?.querySelector('[name="name"]'); if (input) input.value = d.name; }
  },
  gitDraft(el) { const o = dialog(); if (!o || o.busy) return; o.draft[el.name] = el.value; },
  gitBranchPick(el) {
    const o = dialog(); if (!o?.folder || o.busy || el.value === o.folder.branch) return;
    const branch = el.value;
    return operate(o, folder => gitApi.checkout(folder, branch), {op: 'checkout', done: t('git.dialog.switched', {branch})});
  },
  gitCredentialDraft(el) { const o = overlay('gitCredential'); if (!o || o.busy) return; o.draft[el.name] = el.type === 'checkbox' ? el.checked : el.value; },
};

export const GFS = {
  async gitCreateSubmit() {
    const o = overlay('gitCreate'); if (!o || o.busy) return;
    let body;
    try { body = {...o.draft, parentId: o.parentId}; gitFolderBody(body); }
    catch (error) { o.error = error.message; renderOverlay(); return; }
    Object.assign(o, {busy: true, error: null}); renderOverlay();
    try {
      const folder = await gitApi.create(body);
      if (overlay('gitCreate') === o) closeOverlay();
      toast(t('git.create.done')); renderOverlay();
      if (S.ui.route === 'workspace') { await refreshWorkspace(o.parentId); location.hash = '#/workspace?folder=' + encodeURIComponent(folder.id); }
    } catch (error) {
      if (overlay('gitCreate') !== o) return;
      Object.assign(o, {busy: false, error: gitError(error)}); renderOverlay();
    }
  },
  gitCommit() {
    const o = dialog(); if (!o?.folder || o.busy) return;
    if (!String(o.draft.message || '').trim()) { o.error = t('git.error.message'); renderOverlay(); focus('[data-focus="git-message"]'); return; }
    const input = {message: o.draft.message, description: o.draft.description};
    return operate(o, folder => gitApi.commit(folder, input), {op: 'commit', done: t('git.dialog.committed')});
  },
  gitBranchSubmit() {
    const o = dialog(); if (!o?.folder || o.busy) return;
    const name = o.draft.name, base = o.draft.base || o.folder.branch;
    return operate(o, folder => gitApi.createBranch(folder, name, base), {op: 'branch', done: t('git.dialog.branchCreated', {branch: String(name).trim()})});
  },
  gitResetSubmit() {
    const o = dialog(); if (!o?.folder || o.busy) return;
    const branch = o.draft.resetBranch || o.folder.branch;
    return operate(o, folder => gitApi.reset(folder, branch), {op: 'reset', done: t('git.dialog.resetDone')});
  },
  gitCredentialSave() {
    const o = overlay('gitCredential'); if (!o || o.busy || o.kind === 'delete') return;
    const input = {...o.draft};
    return credentialChange(o, () => o.kind === 'edit' ? gitApi.updateCredential(o.credential, input) : gitApi.addCredential(input), 'git.credential.saved');
  },
};
