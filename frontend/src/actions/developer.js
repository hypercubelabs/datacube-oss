// Settings › User › Developer › Access tokens and the tokens of service principals, on the real API.
// The secret of a new token is shown once in a dialog and handed to nothing else.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {toast} from '../ui/toast.js';
import {consoleApi} from '../services/console-api.js';
import {SCOPE_FAMILIES, AUTOSCOPE_MIN_DAYS} from '../services/console-bodies.js';
import {identityState, closeIdentityDialog} from './identity.js';
import {sessionInfo} from '../core/session-info.js';

let request;
const active = () => S.ui.route === 'settings';
export const developerState = () => S.ui.developer ||= {view: 'overview', status: 'idle', tokens: [], error: null, busy: false};
export function cancelDeveloper() { request?.abort(); request = null; }

export async function loadDeveloper({quiet = false} = {}) {
  const u = developerState(), p = S.ui.params || {};
  request?.abort();
  const controller = request = new AbortController(), signal = controller.signal;
  u.view = p.view === 'access-tokens' ? 'access-tokens' : 'overview'; u.error = null;
  if (u.view === 'overview') { u.status = 'ready'; render(); return; }
  if (!quiet) { u.status = 'loading'; render(); }
  try { u.tokens = await consoleApi.tokens({signal}); if (signal.aborted || !active()) return; u.status = 'ready'; }
  catch (error) { if (signal.aborted || !active()) return; Object.assign(u, {status: 'error', error: error.message}); }
  render();
}
const dialog = () => S.ui.overlay?.type === 'identityDialog' ? S.ui.overlay : null;
function open(kind, el, extra = {}) {
  closeOverlay(); openOverlay('identityDialog', el);
  Object.assign(S.ui.overlay, {kind, error: null, saving: false, ...extra});
  renderOverlay();
}
const scopesOf = form => {
  const data = new FormData(form), scopes = [];
  for (const family of SCOPE_FAMILIES) if (data.get('scope-' + family) === 'on') scopes.push({family, access: data.get('access-' + family) === 'write' ? 'write' : 'read'});
  return scopes;
};
const reloadAll = async () => { await loadDeveloper({quiet: true}); const {loadIdentity} = await import('./identity.js'); if (identityState().view === 'service-principal') await loadIdentity({quiet: true}); };
async function submitToken(form, principal) {
  const o = dialog(); if (!o || o.saving) return;
  const data = new FormData(form), fields = {name: data.get('name'), lifetimeDays: Number(data.get('days')), scopes: scopesOf(form), autoscope: o.autoscope === true};
  o.saving = true; o.error = null; renderOverlay();
  try {
    const result = principal ? await consoleApi.createPrincipalToken(identityState().principal, fields) : await consoleApi.createToken(fields);
    if (dialog() !== o) return;
    // The secret lives only in this dialog; closing it forgets it.
    Object.assign(o, {kind: 'tokenSecret', saving: false, secret: result.secret, name: result.token.name, expiresAt: result.token.expiresAt});
    renderOverlay(); await reloadAll();
  } catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
}
async function revoke(principal) {
  const o = dialog(); if (!o || o.saving) return;
  const u = principal ? identityState() : developerState(), token = (principal ? u.principalTokens : u.tokens).find(item => item.id === o.id);
  if (!token) return closeIdentityDialog();
  o.saving = true; o.error = null; renderOverlay();
  try {
    if (principal) await consoleApi.revokePrincipalToken(u.principal, token); else await consoleApi.revokeToken(token);
    closeIdentityDialog({restoreFocus: false}); toast(phrase('Token revoked')); await reloadAll();
  } catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
}
const ask = (el, principal) => {
  const u = principal ? identityState() : developerState(), token = (principal ? u.principalTokens : u.tokens).find(item => item.id === el.dataset.id);
  if (token) open('revokeToken', el, {id: token.id, name: token.name, principal});
};

export const DVA = {
  developerRetry() { return loadDeveloper(); },
  developerGenerate(el) { open('token', el, {principal: false}); },
  // Auto-scope tokens (SET-33): keeps what was typed, flips the switch and, on, raises the lifetime to the minimum the server accepts.
  developerAutoscope(el) {
    const o = dialog(); if (!o || o.kind !== 'token' || o.saving) return;
    const form = el.closest('form'), data = form ? new FormData(form) : null;
    o.name = String(data?.get('name') ?? o.name ?? ''); o.days = Number(data?.get('days') ?? o.days ?? 14);
    o.autoscope = !o.autoscope;
    if (o.autoscope && !(o.days >= AUTOSCOPE_MIN_DAYS)) o.days = 90;
    renderOverlay(); setTimeout(() => document.querySelector('[data-focus="developer-autoscope"]')?.focus(), 0);
  },
  developerRevokeAsk(el) { ask(el, false); },
  developerRevoke() { return revoke(false); },
  developerPrincipalGenerate(el) { open('token', el, {principal: true}); },
  developerPrincipalTokenAsk(el) { ask(el, true); },
  developerPrincipalTokenRevoke() { return revoke(true); },
  async developerCopySecret() {
    const o = dialog(); if (!o?.secret) return;
    try { await navigator.clipboard.writeText(o.secret); toast(phrase('Token copied')); } catch { document.querySelector('[data-focus="developer-secret"]')?.select(); toast(phrase('Select the token and copy it'), true); }
  },
  developerPrincipalAdd(el) { open('principal', el, {workspaceName: sessionInfo.get().workspaceName || ''}); },
  developerPrincipalDeleteAsk(el) { const item = identityState().principal; if (item) open('deletePrincipal', el, {name: item.name}); },
  async developerPrincipalDelete() {
    const o = dialog(), item = identityState().principal; if (!o || o.saving || !item) return;
    o.saving = true; o.error = null; renderOverlay();
    try { await consoleApi.deletePrincipal(item); closeIdentityDialog({restoreFocus: false}); toast(phrase('Service principal deleted')); location.hash = '#/settings?section=workspace-identity-and-access&view=service-principals'; }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
};
export const DVS = {
  developerTokenCreate(form) { return submitToken(form, false); },
  developerPrincipalTokenCreate(form) { return submitToken(form, true); },
  async developerPrincipalCreate(form) {
    const o = dialog(); if (!o || o.saving) return;
    o.saving = true; o.error = null; renderOverlay();
    try { const item = await consoleApi.createPrincipal(new FormData(form).get('name')); closeIdentityDialog({restoreFocus: false}); toast(phrase('Service principal added')); location.hash = '#/settings?section=workspace-identity-and-access&view=service-principal&principal=' + encodeURIComponent(item.id); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
};
