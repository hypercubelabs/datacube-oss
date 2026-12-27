// Settings › Workspace admin › Identity and access: the reference page with its "Manage" rows, and the Users and Groups lists
// behind them. Pure renderers; src/actions/identity.js owns the data. Only workspace admins see the buttons that change things.
import {esc} from '../core/utils.js';
import {skeleton} from '../shell/skeletons.js';
import {settingsHref} from '../core/settings-navigation.js';
import {developerDialog, principalsView, principalView} from './developer.js';
import {phrase, intlLocale, t} from '../core/i18n.js';
import {personLabel} from '../services/people.js';
import {scopeText} from '../services/console-bodies.js';
import {sessionInfo} from '../core/session-info.js';

export const IDENTITY_SECTION = 'workspace-identity-and-access';
const OFF = ` disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
const link = (view, extra = '') => settingsHref(IDENTITY_SECTION) + (view ? '&view=' + view : '') + extra;

function row(label, description, control) {
  return `<div class="settings-cell-container"><div class="settings-cell"><div class="settings-label"><strong>${esc(label)}</strong><span>${esc(description)}</span></div><div class="settings-value">${control}</div></div></div>`;
}
const crumbs = items => `<nav class="identity-crumbs" aria-label="${phrase`Breadcrumb`}">${items.map(([label, href]) => href ? `<a href="${href}">${esc(label)}</a>` : `<span aria-current="page">${esc(label)}</span>`).join('<span class="identity-crumb-sep">/</span>')}</nav>`;
const filter = (u, label) => `<label class="identity-filter"><span class="sr-only">${esc(label)}</span><input type="search" autocomplete="off" placeholder="${esc(label)}" value="${esc(u.query || '')}" data-in="identityFilter" data-focus="identity-filter"></label>`;
const failure = u => u.error ? `<p class="settings-error" role="alert">${esc(u.error)}</p>` : '';

function overview() {
  return `<section><h3>${phrase`Users and groups`}</h3>${row(phrase('Users'), phrase('Manage the people who can sign in to this workspace'), `<a class="btn" href="${link('users')}" data-focus="identity-users">${phrase`Manage`}</a>`)}${row(phrase('Groups'), phrase('Manage groups and their members'), `<a class="btn" href="${link('groups')}" data-focus="identity-groups">${phrase`Manage`}</a>`)}${row('Service principals', phrase('Manage identities used by automation'), `<a class="btn" href="${link('service-principals')}" data-focus="identity-principals">${phrase`Manage`}</a>`)}</section>`
    + `<section><h3>${phrase`Access`}</h3>${row(phrase('Personal access tokens'), phrase('Manage tokens that give access to the API'), `<a class="btn" href="${link('tokens')}" data-focus="identity-tokens">${phrase`Manage`}</a>`)}${row(phrase('Single sign-on'), phrase('Connect an identity provider'), `<button type="button" class="btn"${OFF}>${phrase`Configure`}</button>`)}</section>`;
}

const role = workspaceAdmin => workspaceAdmin ? phrase('Workspace admin') : phrase('User');
// DAT-272: status of the local account MFA, as in the reference user list; no local account (external provider), "—".
const mfaCell = user => user.mfaEnabled === true ? `<span class="identity-status on">${esc(t('identity.mfaOn'))}</span>` : user.mfaEnabled === false ? `<span class="identity-muted">${esc(t('identity.mfaOff'))}</span>` : '<span class="identity-muted">—</span>';
function users(u) {
  const q = (u.query || '').trim().toLowerCase(), admin = u.admin, me = sessionInfo.get()?.subjectId;
  const rows = u.users.filter(user => !q || `${user.displayName} ${user.email || ''}`.toLowerCase().includes(q));
  const groupName = id => u.groups.find(group => group.id === id)?.name || id;
  const known = new Set(u.users.map(user => String(user.email || '').toLowerCase()));
  const pending = (u.invitations || []).filter(item => !known.has(item.email.toLowerCase()) && (!q || item.email.toLowerCase().includes(q)));
  const invited = pending.map(item => `<tr><td><strong>${esc(item.email)}</strong></td><td>${role(item.workspaceAdmin)}</td><td><span class="identity-muted">—</span></td><td><span class="identity-muted">—</span></td><td><span class="identity-status off">${esc(t('identity.invitePending'))}</span><br><span class="identity-muted">${esc(t('identity.inviteExpires', {date: new Date(item.expiresAt).toLocaleString(intlLocale())}))}</span></td>${admin ? '<td></td>' : ''}</tr>`).join('');
  const body = rows.map(user => `<tr><td><strong>${esc(user.displayName)}</strong>${user.email && user.email !== user.displayName ? `<br><span class="identity-muted">${esc(user.email)}</span>` : ''}</td><td>${role(user.workspaceAdmin)}</td><td>${user.groups.length ? user.groups.map(id => `<span class="settings-group">${esc(groupName(id))}</span>`).join(' ') : '<span class="identity-muted">—</span>'}</td><td>${mfaCell(user)}</td><td><span class="identity-status ${user.active ? 'on' : 'off'}">${user.active ? phrase('Active') : phrase('Deactivated')}</span></td>${admin ? `<td class="identity-actions"><button type="button" class="btn" data-a="identityAdmin" data-id="${esc(user.id)}"${u.busy ? ' disabled' : ''}>${user.workspaceAdmin ? phrase('Remove admin') : phrase('Make admin')}</button><button type="button" class="btn" data-a="identityActive" data-id="${esc(user.id)}"${u.busy ? ' disabled' : ''}>${user.active ? phrase('Deactivate') : phrase('Activate')}</button>${user.mfaEnabled === true && user.id !== me ? `<button type="button" class="btn" data-a="identityMfaResetAsk" data-id="${esc(user.id)}"${u.busy ? ' disabled' : ''}>${esc(t('identity.mfaReset'))}</button>` : ''}</td>` : ''}</tr>`).join('');
  return `${crumbs([[phrase('Identity and access'), link()], [phrase('Users')]])}<div class="identity-toolbar">${filter(u, phrase('Filter users'))}${admin ? `<button type="button" class="btn primary" data-a="identityAddUser" data-focus="identity-add-user">${phrase`Add user`}</button>` : `<button type="button" class="btn primary"${OFF}>${phrase`Add user`}</button>`}</div>${failure(u)}`
    + `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th>${phrase`Name`}</th><th>${phrase`Role`}</th><th>${phrase`Groups`}</th><th>${esc(t('identity.mfaColumn'))}</th><th>${phrase`Status`}</th>${admin ? `<th><span class="sr-only">${phrase`Actions`}</span></th>` : ''}</tr></thead><tbody>${body + invited || `<tr><td colspan="${admin ? 6 : 5}" class="identity-empty">${q ? phrase('No users match this filter.') : phrase('No users yet.')}</td></tr>`}</tbody></table></div>`;
}

function groups(u) {
  const q = (u.query || '').trim().toLowerCase(), admin = u.admin;
  const rows = u.groups.filter(group => !q || group.name.toLowerCase().includes(q));
  const body = rows.map(group => `<tr><td><a href="${link('group', '&group=' + encodeURIComponent(group.id))}">${esc(group.name)}</a>${group.reserved ? ` <span class="settings-group">${phrase`System`}</span>` : ''}</td><td>${group.memberCount}</td>${admin ? `<td class="identity-actions"><button type="button" class="btn" data-a="identityDeleteGroupAsk" data-id="${esc(group.id)}"${group.reserved || u.busy ? ' disabled' : ''}${group.reserved ? ` title="${phrase`System groups cannot be deleted`}"` : ''}>${phrase`Delete`}</button></td>` : ''}</tr>`).join('');
  return `${crumbs([[phrase('Identity and access'), link()], [phrase('Groups')]])}<div class="identity-toolbar">${filter(u, phrase('Filter groups'))}${admin ? `<button type="button" class="btn primary" data-a="identityAddGroup" data-focus="identity-add-group">${phrase`Add group`}</button>` : `<button type="button" class="btn primary"${OFF}>${phrase`Add group`}</button>`}</div>${failure(u)}`
    + `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th>${phrase`Name`}</th><th>${phrase`Members`}</th>${admin ? `<th><span class="sr-only">${phrase`Actions`}</span></th>` : ''}</tr></thead><tbody>${body || `<tr><td colspan="${admin ? 3 : 2}" class="identity-empty">${q ? phrase('No groups match this filter.') : phrase('No groups yet.')}</td></tr>`}</tbody></table></div>`;
}

function group(u) {
  const detail = u.group, admin = u.admin;
  if (!detail) return `${crumbs([[phrase('Identity and access'), link()], [phrase('Groups'), link('groups')], [phrase('Group')]])}<p class="settings-error" role="alert">${esc(u.error || phrase('This group was not found.'))}</p>`;
  const inGroup = new Set(detail.members.map(member => member.id)), candidates = u.users.filter(user => !inGroup.has(user.id) && user.active);
  const body = detail.members.map(member => `<tr><td><strong>${esc(member.displayName)}</strong>${member.email && member.email !== member.displayName ? `<br><span class="identity-muted">${esc(member.email)}</span>` : ''}</td>${admin ? `<td class="identity-actions"><button type="button" class="btn" data-a="identityMemberRemove" data-id="${esc(member.id)}"${u.busy ? ' disabled' : ''}>${phrase`Remove`}</button></td>` : ''}</tr>`).join('');
  return `${crumbs([[phrase('Identity and access'), link()], [phrase('Groups'), link('groups')], [detail.group.name]])}<h3 class="identity-group-title">${esc(detail.group.name)}${detail.group.reserved ? ` <span class="settings-group">${phrase`System`}</span>` : ''}</h3>${failure(u)}`
    + (admin ? `<form class="identity-add-member" data-submit="identityMemberAdd"><label><span class="sr-only">${phrase`Add a member`}</span><select name="subject" aria-label="${phrase`Add a member`}"${candidates.length && !u.busy ? '' : ' disabled'}><option value="">${candidates.length ? phrase('Add a member…') : phrase('Everyone is already a member')}</option>${candidates.map(user => `<option value="${esc(user.id)}">${esc(user.displayName)}</option>`).join('')}</select></label><button type="submit" class="btn primary"${candidates.length && !u.busy ? '' : ' disabled'}>${phrase`Add`}</button></form>` : '')
    + `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th>${phrase`Member`}</th>${admin ? `<th><span class="sr-only">${phrase`Actions`}</span></th>` : ''}</tr></thead><tbody>${body || `<tr><td colspan="${admin ? 2 : 1}" class="identity-empty">${phrase`This group has no members.`}</td></tr>`}</tbody></table></div>`;
}

// Personal access tokens › Manage (DAT-272): the active tokens of all the main workspace people and services; the administrator revokes.
const day = iso => iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString(intlLocale(), {year: 'numeric', month: 'short', day: 'numeric'}) : '—';
export function tokenOwner(token, principals = []) {
  if (token.subjectKind !== 'service') return personLabel(token.subjectId);
  return t('identity.servicePrincipal', {name: principals.find(item => item.id === token.subjectId)?.name || token.subjectId});
}
function tokens(u) {
  const q = (u.query || '').trim().toLowerCase(), items = u.tokens || [];
  const rows = items.filter(token => !q || `${token.name} ${tokenOwner(token, u.principals)}`.toLowerCase().includes(q));
  const body = rows.map(token => `<tr><td><strong>${esc(tokenOwner(token, u.principals))}</strong></td><td>${esc(token.name)}</td><td>${esc(scopeText(token.scopes))}</td><td>${esc(day(token.createdAt))}</td><td>${esc(day(token.expiresAt))}</td><td class="identity-actions"><button type="button" class="btn" data-a="identityTokenRevokeAsk" data-id="${esc(token.id)}"${u.busy ? ' disabled' : ''}>${esc(t('identity.tokenRevoke'))}</button></td></tr>`).join('');
  const head = ['tokenOwner', 'tokenName', 'tokenScopes', 'tokenCreated', 'tokenExpires'].map(key => `<th>${esc(t('identity.' + key))}</th>`).join('');
  return `${crumbs([[phrase('Identity and access'), link()], [t('identity.tokensTitle')]])}<h3 class="identity-group-title">${esc(t('identity.tokensTitle'))}</h3><p class="ingestion-help">${esc(t('identity.tokensLead'))}</p><div class="identity-toolbar">${filter(u, t('identity.tokensFilter'))}</div>${failure(u)}`
    + `<div class="identity-table-wrap"><table class="identity-table"><thead><tr>${head}<th><span class="sr-only">${esc(t('identity.tokenRevoke'))}</span></th></tr></thead><tbody>${body || `<tr><td colspan="6" class="identity-empty">${esc(t(q ? 'settings.filterEmpty' : 'identity.tokensEmpty'))}</td></tr>`}</tbody></table></div>`;
}

export function identityContent(u) {
  if (u.status === 'loading') return skeleton(phrase('Loading identity settings'));
  if (u.status === 'error') return `<div class="settings-error" role="alert"><strong>${phrase`Identity settings unavailable`}</strong><p>${esc(u.error)}</p><button class="btn" data-a="identityRetry">${phrase`Try again`}</button></div>`;
  return u.view === 'users' ? users(u) : u.view === 'groups' ? groups(u) : u.view === 'group' ? group(u) : u.view === 'service-principals' ? principalsView(u, link) : u.view === 'service-principal' ? principalView(u, link) : u.view === 'tokens' ? tokens(u) : overview();
}

const dialog = (title, body, footer, {submit} = {}) => `<div class="modal-wrap" data-modal-root><section class="modal identity-modal" role="dialog" aria-modal="true" aria-labelledby="identity-dialog-title"><header><h2 id="identity-dialog-title">${esc(title)}</h2><button type="button" class="icon-btn" data-a="identityDialogClose" aria-label="${phrase`Close`}">×</button></header>${submit ? `<form data-submit="${submit}">` : '<div>'}${body}<footer>${footer}</footer>${submit ? '</form>' : '</div>'}</section></div>`;
export function identityDialog(o = {}) {
  const other = developerDialog(o); if (other) return other;
  const error = o.error ? `<p class="settings-error" role="alert">${esc(o.error)}</p>` : '';
  const busy = o.saving ? ' disabled' : '';
  if (o.kind === 'user') return dialog(phrase('Add user'), `<p class="ingestion-help">${phrase`Datacube sends no e-mail. You get a link that works once; send it to the person so they can create their account.`}</p><label class="form-field">${phrase`E-mail`}<input name="email" type="email" required maxlength="254" autocomplete="off" data-focus="identity-email"${busy}></label><label class="identity-check"><input type="checkbox" name="workspaceAdmin"${busy}> ${phrase`Workspace admin`}</label><label class="form-field">${phrase`The link expires in`}<select name="hours"${busy}><option value="24">${phrase`24 hours`}</option><option value="72" selected>${phrase`3 days`}</option><option value="168">${phrase`7 days`}</option></select></label>${error}`, `<button type="button" class="btn" data-a="identityDialogClose">${phrase`Cancel`}</button><button type="submit" class="btn primary"${busy}>${o.saving ? phrase('Creating…') : phrase('Create link')}</button>`, {submit: 'identityInvite'});
  if (o.kind === 'link') return dialog(phrase('Registration link'), `<p class="ingestion-help">${phrase`Send this link to ${esc(o.email)}. It works once${o.expiresAt ? phrase(' and expires on ') + esc(new Date(o.expiresAt).toLocaleString(intlLocale())) : ''}. It will not be shown again.`}</p><label class="form-field">${phrase`Link`}<input readonly value="${esc(o.url)}" data-focus="identity-link" aria-label="${phrase`Registration link`}"></label>`, `<button type="button" class="btn" data-a="identityCopyLink">${phrase`Copy link`}</button><button type="button" class="btn primary" data-a="identityDialogClose">${phrase`Done`}</button>`);
  if (o.kind === 'group') return dialog(phrase('Add group'), `<label class="form-field">${phrase`Group name`}<input name="name" required maxlength="128" autocomplete="off" data-focus="identity-group-name"${busy}></label>${error}`, `<button type="button" class="btn" data-a="identityDialogClose">${phrase`Cancel`}</button><button type="submit" class="btn primary"${busy}>${o.saving ? phrase('Creating…') : phrase('Create')}</button>`, {submit: 'identityGroupCreate'});
  if (o.kind === 'revokeWorkspaceToken') return dialog(t('identity.tokenRevokeTitle'), `<p>${esc(t('identity.tokenRevokeConfirm', {name: o.name, owner: o.owner}))}</p>${error}`, `<button type="button" class="btn" data-a="identityDialogClose">${esc(t('settings.cancel'))}</button><button type="button" class="btn danger" data-a="identityTokenRevoke"${busy}>${esc(t(o.saving ? 'identity.tokenRevoking' : 'identity.tokenRevoke'))}</button>`);
  if (o.kind === 'resetMfa') return dialog(t('identity.mfaResetTitle'), `<p>${esc(t('identity.mfaResetConfirm', {name: o.name}))}</p>${error}`, `<button type="button" class="btn" data-a="identityDialogClose">${esc(t('settings.cancel'))}</button><button type="button" class="btn danger" data-a="identityMfaReset"${busy}>${esc(t(o.saving ? 'identity.mfaResetting' : 'identity.mfaReset'))}</button>`);
  if (o.kind === 'deleteGroup') return dialog(phrase('Delete group'), `<p>${phrase`Delete the group "${esc(o.name)}"? Its members stay in the workspace but lose what this group gave them.`}</p>${error}`, `<button type="button" class="btn" data-a="identityDialogClose">${phrase`Cancel`}</button><button type="button" class="btn primary" data-a="identityDeleteGroup"${busy}>${o.saving ? phrase('Deleting…') : phrase('Delete')}</button>`);
  return '';
}
