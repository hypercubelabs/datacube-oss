// CLI Login with one click: CLI opens `#/cli-login?port=&state=&computer=`; with the browser session, the person authorizes,
// the front creates personal token and the form POST delivery to http://127.0.0.1:<porta>/callback (always literal host).
import {frame} from './auth-views.js';
import {consoleApi} from '../services/console-api.js';
import {SCOPE_FAMILIES} from '../services/console-bodies.js';
import {$, escape} from './ui.js';
import {phrase, t} from '../core/i18n.js';

const KEY = 'datacube-cli-login-pending';
const WAIT_MS = 5 * 60_000;
const DAYS = 90;

/** Validate hash `#/cli-login?...`. Return {port, state, computer}, null if not this route, or false if the parameters are invalid. */
export function parseCliLogin(hash) {
  const match = /^#\/cli-login(?:\?(.*))?$/.exec(hash);
  if (!match) return null;
  const q = new URLSearchParams(match[1] ?? '');
  const portText = q.get('port') ?? '', state = q.get('state') ?? '', computer = q.get('computer') ?? '';
  const port = /^\d{1,5}$/.test(portText) ? Number(portText) : 0;
  if (port < 1024 || port > 65535 || !/^[A-Za-z0-9_-]{20,128}$/.test(state) || computer.length > 64 || /[\u0000-\u001f\u007f]/.test(computer)) return false;
  return {port, state, computer};
}
export function savePending(params) {
  try { sessionStorage.setItem(KEY, JSON.stringify({...params, at: Date.now()})); } catch { /* no storage: the person runs the login again */ }
}
/** Read and delete the pending order; it's only worth 5 minutes. */
export function takePending() {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || Date.now() - value.at > WAIT_MS || Date.now() < value.at) return null;
    return parseCliLogin(`#/cli-login?${new URLSearchParams({port: String(value.port), state: String(value.state), computer: String(value.computer)})}`) || null;
  } catch { return null; }
}
export const cliLoginHash = ({port, state, computer}) => `#/cli-login?${new URLSearchParams({port: String(port), state, computer})}`;

export function showCliLoginInvalid() {
  frame(t('cliLogin.linkTitle'), `<p class="auth-error" role="alert">${escape(t('cliLogin.invalid'))}</p>`);
}
// Full-page POST: the secret goes in the body, never in the URL.
function post(port, fields) {
  const form = document.createElement('form');
  form.method = 'post'; form.action = `http://127.0.0.1:${Number(port)}/callback`; form.style.display = 'none';
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden'; input.name = name; input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}

export function showCliLogin({port, state, computer}, email) {
  const row = (label, value) => `<p class="auth-sub" style="margin:0 0 8px;text-align:left"><strong>${escape(label)}</strong> ${escape(value)}</p>`;
  frame(t('cliLogin.title'),
    `${row(t('cliLogin.computer'), computer || '?')}${row(t('cliLogin.account'), email ?? '')}${row(t('cliLogin.access'), t('cliLogin.accessValue'))}` +
    `<p class="auth-sub" style="margin:16px 0 0;text-align:left">${escape(t('cliLogin.warning'))}</p>` +
    '<p class="auth-error" id="cli-error" role="alert" hidden></p>' +
    `<button id="cli-authorize" class="btn btn-primary">${escape(t('cliLogin.authorize'))}</button><button id="cli-cancel" class="btn btn-secondary auth-secondary">${escape(t('cliLogin.cancel'))}</button>`);
  const authorize = $('#cli-authorize'), cancel = $('#cli-cancel'), error = $('#cli-error');
  let sent = false;
  authorize.addEventListener('click', async () => {
    if (sent) return;
    sent = true; authorize.disabled = true; cancel.disabled = true; error.hidden = true;
    try {
      const name = `Datacube CLI · ${computer || phrase('computer')}`.slice(0, 128);
      let result = await consoleApi.createToken({name, lifetimeDays: DAYS, scopes: SCOPE_FAMILIES.map(family => ({family, access: 'write'}))});
      if (!result.secret) throw new Error(t('cliLogin.noSecret'));
      post(port, {state, token: result.secret, name: result.token.name, expiresAt: result.token.expiresAt});
      result = null;
    } catch (e) {
      sent = false; authorize.disabled = false; cancel.disabled = false;
      error.textContent = e instanceof Error ? e.message : t('cliLogin.failed'); error.hidden = false;
    }
  });
  cancel.addEventListener('click', () => { if (sent) return; sent = true; post(port, {state, error: 'access_denied'}); });
}
