// Screens of Git folders (DAT-248, WSP-01/SQL-09), as in the reference: Create › Git folder, the Git dialogue (branch, Create Branch,
// Pull, Reset menu, changed files, Commit & Push and conflict resolution) and Settings › Linked accounts (person's Git credentials).
// Only draws; the state and calls are in actions/git-folders.js. Every text passes by t() (core/locale-en.js).
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {t, formatDate} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {settingsHref} from '../core/settings-navigation.js';
import {GIT_PROVIDERS, providerLabel, changeMark} from '../services/git-api.js';
import '../styles/components/git.css';

export const BRANCH_ICON = '<span class="icon git-branch-icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 2.5-2.5 2.5-7 4"/></svg></span>';
const label = key => esc(t(key));
const error = o => o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : '';
const off = flag => flag ? ' disabled aria-disabled="true"' : '';
const options = (items, current) => items.map(([value, text]) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(text)}</option>`).join('');
const frame = (id, title, body, extra = '') => `<div class="modal-wrap" data-modal-root><section class="modal git-dialog ${extra}" role="dialog" aria-modal="true" aria-labelledby="${id}"><header><h2 id="${id}">${title}</h2><button type="button" class="icon-btn" data-a="gitClose" aria-label="${label('git.close')}">${ic('close')}</button></header>${body}</section></div>`;

// Branch button next to the name of the Git folder opened in Workspace (opens the Git dialog).
export const gitFolderButton = row => row?.gitFolder ? `<button type="button" class="btn git-branch-button" data-a="gitOpen" data-id="${esc(row.id)}" aria-label="${esc(t('git.folderButton', {branch: row.gitFolder.branch}))}">${BRANCH_ICON}<span>${esc(row.gitFolder.branch)}</span></button>` : '';

/** Create › Git folder: Git repository URL, Git provider (deduced from URL) and Git folder name (deduced from URL). */
export function gitCreateDialog(o) {
  const d = o.draft, busy = !!o.busy;
  const body = `<form class="git-form" data-submit="gitCreateSubmit" novalidate>`
    + `<label class="form-field">${label('git.create.url')}<input name="url" type="url" data-in="gitCreateDraft" data-focus="git-url" value="${esc(d.url)}" placeholder="${label('git.create.urlPlaceholder')}" required maxlength="2048" autocomplete="off" spellcheck="false"${off(busy)}></label>`
    + `<label class="form-field">${label('git.create.provider')}<select name="provider" data-in="gitCreateDraft"${off(busy)}><option value="">${label('git.create.providerChoose')}</option>${options(GIT_PROVIDERS, d.provider)}</select></label>`
    + `<label class="form-field">${label('git.create.name')}<input name="name" data-in="gitCreateDraft" value="${esc(d.name)}" required maxlength="120" autocomplete="off" spellcheck="false"${off(busy)}></label>`
    + `<p class="git-hint">${label('git.create.credentialHint')} <a class="text-link" href="${settingsHref('linked-accounts')}" data-a="gitClose">${label('git.dialog.linkedAccounts')}</a>.</p>${error(o)}`
    + `<footer><button type="button" class="btn" data-a="gitClose"${off(busy)}>${label('git.cancel')}</button><button type="submit" class="btn primary"${off(busy)}>${busy ? `${spinner()}${label('git.create.creating')}` : label('git.create.submit')}</button></footer></form>`;
  return frame('git-create-title', label('git.create.title'), body, 'git-create');
}

const changeTitle = change => t('git.change.' + change);
function changesList(folder) {
  if (!folder.changes.length) return `<p class="git-empty" role="status">${label('git.dialog.noChanges')}</p>`;
  return `<ul class="git-changes">${folder.changes.map(c => `<li><span class="git-mark git-mark-${esc(c.change)}" title="${esc(changeTitle(c.change))}" aria-label="${esc(changeTitle(c.change))}">${changeMark(c.change)}</span><span class="git-path" title="${esc(c.path)}">${esc(c.path)}</span></li>`).join('')}</ul>`;
}
function notices(folder) {
  const out = [];
  if (!folder.credential) out.push(`<div class="git-notice" role="note"><p>${esc(t('git.dialog.noCredential', {provider: providerLabel(folder.provider)}))}</p><a class="btn" href="${settingsHref('linked-accounts')}" data-a="gitClose">${label('git.dialog.linkedAccounts')}</a></div>`);
  if (!folder.canWrite) out.push(`<p class="git-notice" role="note">${label('git.dialog.readOnly')}</p>`);
  if (!folder.branchPublished) out.push(`<p class="git-hint">${label('git.dialog.unpublished')}</p>`);
  return out.join('');
}
function head(folder) {
  if (!folder.head) return `<p class="git-head">${label('git.dialog.noCommit')}</p>`;
  const when = folder.head.authoredAt && Number.isFinite(Date.parse(folder.head.authoredAt)) ? formatDate(folder.head.authoredAt, {dateStyle: 'medium', timeStyle: 'short'}) : '';
  const first = folder.head.message.split('\n')[0];
  return `<p class="git-head"><span class="git-head-message" title="${esc(folder.head.message)}">${esc(t('git.dialog.lastCommit', {message: first}))}</span><span class="git-head-meta">${esc(t('git.dialog.lastCommitBy', {author: folder.head.author || '—', date: when || '—'}))} · <code>${esc(folder.head.sha.slice(0, 7))}</code></span></p>`;
}
const branchOptions = (o, folder) => {
  const names = Array.isArray(o.branches?.branches) ? o.branches.branches : [folder.branch];
  return (names.includes(folder.branch) ? names : [folder.branch, ...names]).map(name => [name, name]);
};
function toolbar(o, folder) {
  const busy = !!o.busy, write = folder.canWrite;
  const kebab = o.kebab ? `<div class="git-kebab-menu" role="menu"><button type="button" class="menu-item" role="menuitem" data-a="gitResetOpen">${label('git.dialog.reset')}</button></div>` : '';
  return `<div class="git-toolbar"><label class="git-branch">${BRANCH_ICON}<span class="sr-only">${label('git.dialog.branch')}</span><select data-in="gitBranchPick" aria-label="${label('git.dialog.branch')}"${off(busy || !write || !o.branches)}>${options(branchOptions(o, folder), folder.branch)}</select></label>`
    + `<button type="button" class="btn" data-a="gitBranchOpen"${off(busy || !write)}>${label('git.dialog.createBranch')}</button><span class="spacer"></span>`
    + `<button type="button" class="btn" data-a="gitPull"${off(busy || !write)}>${label('git.dialog.pull')}</button>`
    + `<div class="git-kebab"><button type="button" class="icon-btn" data-a="gitKebab" aria-haspopup="menu" aria-expanded="${!!o.kebab}" aria-label="${label('git.dialog.more')}"${off(busy || !write)}>${ic('Overflow actions')}</button>${kebab}</div></div>`;
}
function mainView(o, folder) {
  const busy = !!o.busy, d = o.draft, blocked = busy || !folder.canWrite || !folder.credential || !folder.changes.length;
  const only = folder.repositoryOnly.length ? `<details class="git-only"><summary>${esc(t('git.dialog.repositoryOnly', {count: folder.repositoryOnly.length}))}</summary><ul>${folder.repositoryOnly.slice(0, 200).map(path => `<li class="git-path">${esc(path)}</li>`).join('')}</ul></details>` : '';
  return `<div class="git-body">${toolbar(o, folder)}<p class="git-url" title="${esc(folder.url)}">${esc(providerLabel(folder.provider))} · ${esc(folder.url)}</p>${o.branchesError ? `<p class="git-notice" role="note">${esc(o.branchesError)}</p>` : ''}${notices(folder)}${head(folder)}`
    + `<h3 class="git-section-title">${esc(t('git.dialog.changes', {count: folder.changes.length}))}</h3>${changesList(folder)}${only}`
    + `<form class="git-form git-commit" data-submit="gitCommit" novalidate><label class="form-field">${label('git.dialog.message')}<input name="message" data-in="gitDraft" data-focus="git-message" value="${esc(d.message)}" maxlength="4000" autocomplete="off"${off(blocked)}></label>`
    + `<label class="form-field">${label('git.dialog.description')}<textarea name="description" rows="3" maxlength="16000" data-in="gitDraft"${off(blocked)}>${esc(d.description)}</textarea></label>${error(o)}`
    + `<footer>${busy ? `<span class="git-working" role="status">${spinner()}${label('git.dialog.working')}</span>` : ''}<button type="button" class="btn" data-a="gitClose"${off(busy)}>${label('git.close')}</button><button type="submit" class="btn primary"${off(blocked)}>${label('git.dialog.commit')}</button></footer></form></div>`;
}
function branchView(o, folder) {
  const busy = !!o.busy, d = o.draft;
  return `<form class="git-form git-body" data-submit="gitBranchSubmit" novalidate><h3 class="git-section-title">${label('git.dialog.createBranch')}</h3>`
    + `<label class="form-field">${label('git.branch.name')}<input name="name" data-in="gitDraft" data-focus="git-branch-name" value="${esc(d.name)}" maxlength="255" autocomplete="off" spellcheck="false"${off(busy)}></label>`
    + `<label class="form-field">${label('git.branch.base')}<select name="base" data-in="gitDraft"${off(busy)}>${options(branchOptions(o, folder), d.base || folder.branch)}</select></label>${error(o)}`
    + `<footer><button type="button" class="btn" data-a="gitBack"${off(busy)}>${label('git.cancel')}</button><button type="submit" class="btn primary"${off(busy)}>${busy ? spinner() : ''}${label('git.branch.submit')}</button></footer></form>`;
}
function resetView(o, folder) {
  const busy = !!o.busy, d = o.draft;
  return `<form class="git-form git-body" data-submit="gitResetSubmit" novalidate><h3 class="git-section-title">${label('git.dialog.reset')}</h3><p class="git-hint">${label('git.reset.text')}</p>`
    + `<label class="form-field">${label('git.dialog.branch')}<select name="resetBranch" data-in="gitDraft" data-focus="git-reset-branch"${off(busy)}>${options(branchOptions(o, folder), d.resetBranch || folder.branch)}</select></label>${error(o)}`
    + `<footer><button type="button" class="btn" data-a="gitBack"${off(busy)}>${label('git.cancel')}</button><button type="submit" class="btn danger"${off(busy)}>${busy ? spinner() : ''}${label('git.reset.submit')}</button></footer></form>`;
}
function conflictsView(o) {
  const busy = !!o.busy, pull = o.conflictOp === 'pull';
  return `<div class="git-body"><h3 class="git-section-title">${label('git.conflicts.title')}</h3><p class="git-hint">${label(pull ? 'git.conflicts.text' : 'git.conflicts.switchText')}</p>`
    + `<ul class="git-changes">${o.conflicts.map(c => `<li><span class="git-mark git-mark-conflict" aria-hidden="true">!</span><span class="git-path" title="${esc(c.path)}">${esc(c.path)}</span></li>`).join('')}</ul>${error(o)}`
    + `<footer class="git-actions"><button type="button" class="btn" data-a="gitBack"${off(busy)}>${label('git.conflicts.abort')}</button>${pull ? `<button type="button" class="btn" data-a="gitResolve" data-value="keep_current"${off(busy)}>${label('git.conflicts.keep')}</button><button type="button" class="btn primary" data-a="gitResolve" data-value="take_incoming"${off(busy)}>${label('git.conflicts.take')}</button>` : ''}</footer></div>`;
}
/** The Git dialog of a Git folder (from the branch button, from the Git menu... from the line or from the SQL Editor's Commit to Git...). */
export function gitDialog(o) {
  if (o.status === 'loading') return frame('git-dialog-title', esc(o.title || ''), `<div class="git-body git-loading">${spinner('inline', t('git.dialog.loading'))}<span>${label('git.dialog.loading')}</span></div>`);
  if (o.status === 'none') return frame('git-dialog-title', esc(o.title || ''), `<div class="git-body"><p class="git-notice" role="note">${label('git.dialog.notInFolder')}</p><footer><button type="button" class="btn primary" data-a="gitClose">${label('git.close')}</button></footer></div>`);
  if (o.status === 'error') return frame('git-dialog-title', esc(o.title || ''), `<div class="git-body">${error(o)}<footer><button type="button" class="btn" data-a="gitClose">${label('git.close')}</button><button type="button" class="btn primary" data-a="gitRetry">${label('git.linked.retry')}</button></footer></div>`);
  const folder = o.folder, view = o.view === 'branch' ? branchView(o, folder) : o.view === 'reset' ? resetView(o, folder) : o.view === 'conflicts' ? conflictsView(o) : mainView(o, folder);
  return frame('git-dialog-title', `${BRANCH_ICON}<span>${esc(folder.name)}</span>`, view, 'git-main');
}

/** Settings › Linked accounts › Git integration: the person's Git credentials (token never appears). */
export function linkedAccountsContent(u) {
  if (u.status === 'loading' || u.status === 'idle') return `<div class="git-loading" role="status">${spinner('inline', t('git.linked.loading'))}<span>${label('git.linked.loading')}</span></div>`;
  if (u.status === 'error') return `<div class="settings-error" role="alert"><strong>${label('git.linked.error')}</strong><p>${esc(u.error)}</p><button type="button" class="btn" data-a="gitLinkedRetry">${label('git.linked.retry')}</button></div>`;
  const rows = u.items.map(c => `<tr><td>${esc(providerLabel(c.provider))}</td><td>${esc(c.username)}</td><td>${c.isDefault ? `<span class="git-default">${label('git.linked.default')}</span>` : ''}</td><td class="identity-actions"><button type="button" class="icon-btn" data-a="gitCredentialMenu" data-id="${esc(c.id)}" data-focus="git-credential-${esc(c.id)}" aria-haspopup="menu" aria-label="${esc(t('git.linked.actions', {name: `${providerLabel(c.provider)} ${c.username}`}))}">${ic('Overflow actions')}</button></td></tr>`).join('');
  return `<section class="git-linked"><h3 class="identity-group-title">${label('git.linked.title')}</h3><p class="ingestion-help">${label('git.linked.help')}</p><div class="identity-toolbar"><button type="button" class="btn primary" data-a="gitCredentialAdd" data-focus="git-credential-add"${off(u.items.length >= 10)}>${label('git.linked.add')}</button></div>`
    + `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th scope="col">${label('git.linked.provider')}</th><th scope="col">${label('git.linked.username')}</th><th scope="col"><span class="sr-only">${label('git.linked.default')}</span></th><th scope="col"><span class="sr-only">${esc(t('git.linked.actions', {name: ''}).trim())}</span></th></tr></thead>`
    + `<tbody>${rows || `<tr><td colspan="4" class="identity-empty">${label('git.linked.empty')}</td></tr>`}</tbody></table></div></section>`;
}
/** Menu of an credentials: Edit, Set as default and Delete. */
export function credentialMenu(credential) {
  if (!credential) return '';
  return `<div class="popover git-credential-menu" role="menu" data-pop-root><button type="button" class="menu-item" role="menuitem" data-a="gitCredentialEdit" data-id="${esc(credential.id)}">${label('git.linked.edit')}</button><button type="button" class="menu-item" role="menuitem" data-a="gitCredentialDefault" data-id="${esc(credential.id)}"${off(credential.isDefault)}>${label('git.linked.setDefault')}</button><button type="button" class="menu-item danger" role="menuitem" data-a="gitCredentialDelete" data-id="${esc(credential.id)}">${label('git.linked.delete')}</button></div>`;
}
/** Add/Edit Git credential and the confirmation of Delete. */
export function credentialDialog(o) {
  const busy = !!o.busy, d = o.draft;
  if (o.kind === 'delete') {
    const c = o.credential;
    return frame('git-credential-title', label('git.credential.deleteTitle'), `<div class="git-form"><p>${esc(t('git.credential.deleteText', {provider: providerLabel(c.provider), username: c.username}))}</p>${error(o)}<footer><button type="button" class="btn" data-a="gitClose"${off(busy)}>${label('git.cancel')}</button><button type="button" class="btn danger" data-a="gitCredentialRemove"${off(busy)}>${busy ? spinner() : ''}${label('git.linked.delete')}</button></footer></div>`, 'git-credential');
  }
  const editing = o.kind === 'edit';
  const provider = editing ? `<p class="form-field git-static"><span>${label('git.linked.provider')}</span><strong>${esc(providerLabel(o.credential.provider))}</strong></p>` : `<label class="form-field">${label('git.linked.provider')}<select name="provider" data-in="gitCredentialDraft" data-focus="git-credential-provider"${off(busy)}><option value="">${label('git.create.providerChoose')}</option>${options(GIT_PROVIDERS, d.provider)}</select></label>`;
  const body = `<form class="git-form" data-submit="gitCredentialSave" novalidate autocomplete="off">${provider}`
    + `<label class="form-field">${label('git.linked.username')}<input name="username" data-in="gitCredentialDraft" data-focus="git-credential-username" value="${esc(d.username)}" maxlength="256" autocomplete="off" spellcheck="false"${off(busy)}></label>`
    + `<label class="form-field">${label('git.credential.token')}<input name="token" type="password" data-in="gitCredentialDraft" value="" maxlength="4096" autocomplete="new-password" spellcheck="false"${off(busy)}></label><p class="git-hint">${label(editing ? 'git.credential.tokenKeep' : 'git.credential.tokenHelp')}</p>`
    + `<label class="git-check"><input type="checkbox" name="isDefault" data-in="gitCredentialDraft"${d.isDefault ? ' checked' : ''}${off(busy || (editing && o.credential.isDefault))}> ${label('git.credential.makeDefault')}</label>${error(o)}`
    + `<footer><button type="button" class="btn" data-a="gitClose"${off(busy)}>${label('git.cancel')}</button><button type="submit" class="btn primary"${off(busy)}>${busy ? `${spinner()}${label('git.credential.saving')}` : label('git.credential.save')}</button></footer></form>`;
  return frame('git-credential-title', label(editing ? 'git.credential.editTitle' : 'git.credential.addTitle'), body, 'git-credential');
}
