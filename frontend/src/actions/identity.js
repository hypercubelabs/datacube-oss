// Settings › Identity and access on the real API: users, groups, members and invitations.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {identityApi} from '../services/identity-api.js';
import {identityDialog, IDENTITY_SECTION, tokenOwner} from '../components/identity.js';
import {loadPeople, forgetPeople} from '../services/people.js';
import {consoleApi} from '../services/console-api.js';
import {phrase, t} from '../core/i18n.js';

let request;
const active = () => S.ui.route === 'settings';
export const identityState = () => S.ui.identity ||= {principals: [], principal: null, principalTokens: [], view: 'overview', status: 'idle', users: [], groups: [], invitations: [], group: null, query: '', error: null, busy: false, admin: false};
export const identityOverlay = o => identityDialog(o);
export function cancelIdentity() { request?.abort(); request = null; }

// Reads what the current address asks for (#/settings?section=workspace-identity-and-access&view=users|groups|group&group=id).
export async function loadIdentity({quiet = false} = {}) {
  const u = identityState(), p = S.ui.params;
  if (p.section && p.section !== IDENTITY_SECTION) { cancelIdentity(); Object.assign(u, {status: 'idle', error: null}); render(); return; }
  request?.abort();
  const controller = request = new AbortController(), signal = controller.signal;
  const view = ['users', 'groups', 'group', 'service-principals', 'service-principal', 'tokens'].includes(p.view) ? p.view : 'overview';
  if (u.view !== view || u.groupId !== p.group) u.query = '';
  Object.assign(u, {view, groupId: p.group || null, admin: identityApi.isAdmin(), error: null});
  if (!quiet) { u.status = 'loading'; render(); }
  try {
    // As in the reference, the guest person already appears in the list; until he creates the account, the line is the invitation (only the administrator reads them).
    if (view === 'users') [u.users, u.groups, u.invitations] = await Promise.all([identityApi.users({signal}), identityApi.groups({signal}), u.admin ? identityApi.invitations({signal}) : []]);
    else if (view === 'groups') u.groups = await identityApi.groups({signal});
    else if (view === 'service-principals') u.principals = await consoleApi.principals({signal});
    // Personal access tokens › Manage: Tokens of all (only the administrator); the names of main people and service come together.
    else if (view === 'tokens') [u.tokens, u.principals] = await Promise.all([consoleApi.workspaceTokens({signal}), consoleApi.principals({signal}).catch(() => []), loadPeople(signal)]);
    else if (view === 'service-principal') {
      u.principal = await consoleApi.principal(p.principal, {signal}).catch(error => { if (error?.status === 404) return null; throw error; });
      u.principalTokens = u.principal ? await consoleApi.principalTokens(p.principal, {signal}) : [];
    }
    else if (view === 'group') {
      [u.group, u.users] = await Promise.all([identityApi.group(p.group, {signal}).catch(error => { if (error?.status === 404) return null; throw error; }), identityApi.users({signal})]);
    }
    if (signal.aborted || !active()) return;
    u.status = 'ready';
  } catch (error) {
    if (signal.aborted || !active()) return;
    Object.assign(u, {status: 'error', error: error?.status === 403 ? phrase('Only workspace admins can see users and groups.') : error.message});
  }
  render();
}
const reload = () => loadIdentity({quiet: true});
const fail = (u, error) => { u.error = error.message; u.busy = false; render(); };
const dialog = () => S.ui.overlay?.type === 'identityDialog' ? S.ui.overlay : null;
function open(kind, el, extra = {}) {
  closeOverlay(); openOverlay('identityDialog', el);
  Object.assign(S.ui.overlay, {kind, error: null, saving: false, ...extra});
  renderOverlay();
}
export function closeIdentityDialog(options = {}) {
  const opener = closeOverlay(); renderOverlay();
  if (options.restoreFocus !== false) focus(opener);
}
const userById = id => identityState().users.find(user => user.id === id);

export const IDA = {
  identityRetry() { return loadIdentity(); },
  identityDialogClose() { closeIdentityDialog(); },
  identityAddUser(el) { open('user', el); },
  identityAddGroup(el) { open('group', el); },
  identityDeleteGroupAsk(el) { const group = identityState().groups.find(item => item.id === el.dataset.id); if (group) open('deleteGroup', el, {id: group.id, name: group.name}); },
  async identityCopyLink() {
    const o = dialog(); if (!o?.url) return;
    try { await navigator.clipboard.writeText(o.url); toast(phrase('Link copied')); } catch { document.querySelector('[data-focus="identity-link"]')?.select(); toast(phrase('Select the link and copy it'), true); }
  },
  identityTokenRevokeAsk(el) { const u = identityState(), token = (u.tokens || []).find(item => item.id === el.dataset.id); if (token && !u.busy) open('revokeWorkspaceToken', el, {id: token.id, name: token.name, owner: tokenOwner(token, u.principals)}); },
  async identityTokenRevoke() {
    const o = dialog(), u = identityState(); if (!o || o.saving || o.kind !== 'revokeWorkspaceToken') return;
    const token = (u.tokens || []).find(item => item.id === o.id); if (!token) return closeIdentityDialog();
    o.saving = true; o.error = null; renderOverlay();
    try { await consoleApi.revokeWorkspaceToken(token); closeIdentityDialog({restoreFocus: false}); toast(t('identity.tokenRevoked')); await reload(); focus('[data-focus="identity-filter"]'); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } if ([404, 409, 412].includes(error?.status)) void reload(); }
  },
  // DAT-272: reset of another person's MFA (lost mobile phone and recovery codes), confirmed before; the server decides and audits.
  identityMfaResetAsk(el) { const u = identityState(), user = userById(el.dataset.id); if (user?.mfaEnabled === true && !u.busy) open('resetMfa', el, {id: user.id, name: user.displayName}); },
  async identityMfaReset() {
    const o = dialog(), u = identityState(); if (!o || o.saving || o.kind !== 'resetMfa') return;
    const user = userById(o.id); if (!user) return closeIdentityDialog();
    o.saving = true; o.error = null; renderOverlay();
    try { await identityApi.resetMfa(user); closeIdentityDialog({restoreFocus: false}); toast(t('identity.mfaResetDone')); await reload(); focus('[data-focus="identity-filter"]'); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } if ([404, 409, 412].includes(error?.status)) void reload(); }
  },
  async identityDeleteGroup() {
    const o = dialog(), u = identityState(); if (!o || o.saving) return;
    const group = u.groups.find(item => item.id === o.id); if (!group) return closeIdentityDialog();
    o.saving = true; o.error = null; renderOverlay();
    try { await identityApi.deleteGroup(group); closeIdentityDialog({restoreFocus: false}); toast(phrase('Group deleted')); await reload(); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
  async identityAdmin(el) {
    const u = identityState(), user = userById(el.dataset.id); if (!user || u.busy) return;
    u.busy = true; u.error = null; render();
    try { await identityApi.setUser(user, {workspaceAdmin: !user.workspaceAdmin}); forgetPeople(); toast(user.workspaceAdmin ? phrase('Admin role removed') : phrase('Made workspace admin')); u.busy = false; await reload(); }
    catch (error) { fail(u, error); }
  },
  async identityActive(el) {
    const u = identityState(), user = userById(el.dataset.id); if (!user || u.busy) return;
    u.busy = true; u.error = null; render();
    try { await identityApi.setUser(user, {active: !user.active}); toast(user.active ? phrase('User deactivated') : phrase('User activated')); u.busy = false; await reload(); }
    catch (error) { fail(u, error); }
  },
  async identityMemberRemove(el) {
    const u = identityState(); if (!u.group || u.busy) return;
    u.busy = true; u.error = null; render();
    try { await identityApi.removeMember(u.group.group, el.dataset.id); toast(phrase('Member removed')); u.busy = false; await reload(); }
    catch (error) { fail(u, error); }
  },
};
export const IDI = {
  identityFilter(el) { identityState().query = el.value; const caret = el.selectionStart; render(); const input = document.querySelector('[data-focus="identity-filter"]'); if (input) { input.focus(); input.setSelectionRange(caret, caret); } },
};
export const IDS = {
  async identityInvite(form) {
    const o = dialog(); if (!o || o.saving) return;
    const data = new FormData(form);
    o.saving = true; o.error = null; renderOverlay();
    try {
      const invitation = await identityApi.invite({email: data.get('email'), workspaceAdmin: data.get('workspaceAdmin') === 'on', expiresInHours: Number(data.get('hours'))});
      if (dialog() !== o) return;
      Object.assign(o, {kind: 'link', saving: false, url: invitation.registrationUrl, email: invitation.email, expiresAt: invitation.expiresAt});
      renderOverlay();
      if (identityState().view === 'users') void reload();
    } catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
  async identityGroupCreate(form) {
    const o = dialog(); if (!o || o.saving) return;
    const data = new FormData(form);
    o.saving = true; o.error = null; renderOverlay();
    try { await identityApi.createGroup(data.get('name')); closeIdentityDialog({restoreFocus: false}); toast(phrase('Group created')); await reload(); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
  async identityMemberAdd(form) {
    const u = identityState(); if (!u.group || u.busy) return;
    const subject = new FormData(form).get('subject'); if (!subject) return;
    u.busy = true; u.error = null; render();
    try { await identityApi.addMember(u.group.group, subject); toast(phrase('Member added')); u.busy = false; await reload(); }
    catch (error) { fail(u, error); }
  },
};
void loadPeople;
