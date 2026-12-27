// The BFF owns OIDC and tokens. Browser state contains only a CSRF token.
import {phrase} from '../core/i18n.js';
let state;
const failure = status => Object.assign(new Error(status === 429 ? phrase('Too many attempts. Try again later.') : status === 503 ? phrase('Sign-in is temporarily unavailable. Try again later.') : phrase('The request could not be completed. Check your details and try again.')), {status});
export function clearAuth() { state = undefined; }
export function csrfToken() {
  if (!state?.csrfToken) throw new Error(phrase('Your session has expired. Sign in again.'));
  return state.csrfToken;
}
// During an installation update the server disappears for a few seconds: try again before quitting.
async function stateResponse() {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch('/auth/state', {credentials:'same-origin', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer'});
      if (response.status < 500 || attempt >= 5) return response;
    } catch (error) { if (attempt >= 5) throw error; }
    await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
  }
}
export async function initializeAuth() {
  clearAuth();
  const response = await stateResponse();
  if (!response.ok) throw failure(response.status);
  const value = await response.json();
  if (typeof value.authenticated !== 'boolean' || typeof value.setupRequired !== 'boolean' || typeof value.recoveryRequired !== 'boolean' || typeof value.csrfToken !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(value.csrfToken)) throw failure(0);
  if (value.invitation !== undefined && (typeof value.invitation?.email !== 'string' || !/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(value.invitation.email))) throw failure(0);
  if (value.authenticated && (typeof value.profile?.email !== 'string' || !/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(value.profile.email))) throw failure(0);
  if (value.mfaRequired !== undefined && (value.mfaRequired !== true || value.authenticated)) throw failure(0);
  state = value;
  return {...state};
}
export function signIn() { location.assign('/auth/login'); }
const mutations = new Set(['/auth/setup/bind','/auth/setup/account','/auth/recovery/enroll','/auth/recovery/reset','/auth/logout','/auth/workspace']);
// Manage MFA (SET-06): BFF saves the second factor; the browser only sends the code and receives the secret once, in the registration.
const mfaPaths = new Set(['/auth/mfa/enroll','/auth/mfa/confirm','/auth/mfa/disable','/auth/mfa/cancel','/auth/mfa/verify']);
const mfaFailure = async response => {
  let code = '';
  try { const body = await response.json(); code = typeof body?.error === 'string' ? body.error : ''; } catch { /* no body */ }
  return Object.assign(new Error(code || 'request_failed'), {status: response.status, code});
};
export async function mfaStatus(signal) {
  const response = await fetch('/auth/mfa', {credentials:'same-origin', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer', headers:{'Accept':'application/json'}, signal});
  if (!response.ok) throw await mfaFailure(response);
  const value = await response.json();
  if (typeof value?.available !== 'boolean' || typeof value.enabled !== 'boolean') throw Object.assign(new Error('invalid_response'), {status: 0, code: ''});
  return value;
}
export async function mfaMutation(path, body = {}) {
  if (!mfaPaths.has(path)) throw new Error(phrase('Invalid authentication operation.'));
  const response = await fetch(path, {method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer', headers:{'Content-Type':'application/json','Accept':'application/json','X-Datacube-CSRF':csrfToken()}, body:JSON.stringify(body)});
  if (!response.ok) throw await mfaFailure(response);
  if (response.status === 204) return null;
  const value = await response.json();
  // After the code, BFF opens a new session with another CSRF.
  if (path === '/auth/mfa/verify' && state && typeof value?.csrfToken === 'string') state = {...state, csrfToken: value.csrfToken};
  return value;
}
export async function authMutation(path, body = {}) {
  if (!mutations.has(path)) throw new Error(phrase('Invalid authentication operation.'));
  const response = await fetch(path, {method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer', headers:{'Content-Type':'application/json','Accept':'application/json','X-Datacube-CSRF':csrfToken()}, body:JSON.stringify(body)});
  if (!response.ok) throw failure(response.status);
  if (response.status === 204) return null;
  return response.json();
}
export function takeSetupTicket() {
  const fragment = location.hash;
  if (!fragment.startsWith('#setup=')) return null;
  history.replaceState(null, '', location.pathname);
  const ticket = fragment.slice(7);
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw new Error(phrase('The installation link is invalid. Open the installation link again.'));
  return ticket;
}
