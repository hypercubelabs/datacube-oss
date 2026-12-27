import {locale, phrase, t as translateTess} from '../core/i18n.js';
import {shouldReloadFor} from '../core/start-locale.js';
import {takeTessReturn, finishTess} from '../services/tess-account.js';
// Authentication gate. The product (original screens, shell and store) is loaded only after a valid session.
import {skin} from '../core/skin.js';
import {initializeAuth, signIn, authMutation, clearAuth, takeSetupTicket} from './auth.js';
import {showSetup, showSetupClosed, showRecovery, showEnrollment, showAuthPending, showAuthUnavailable, showAuthFailed, showMfaChallenge} from './auth-views.js';
import {request, clearRequests} from './api.js';
import {$, busy} from './ui.js';
import {parseCliLogin, savePending, takePending, cliLoginHash, showCliLogin, showCliLoginInvalid} from './cli-login.js';
import {sessionInfo} from '../core/session-info.js';
import {createWorkspaceSwitch} from '../shell/workspace-switcher.js';

let started = false, profileEmail;
const startedLocale = locale();
document.documentElement.lang = startedLocale;
if (skin() === 'datacube') document.documentElement.dataset.brand = 'datacube';
else document.querySelector('#hypercube-theme')?.remove();
document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

async function logout() {
  try { await authMutation('/auth/logout'); } catch (error) { const {toast} = await import('../ui/toast.js'); toast(error.message, true); return; }
  clearAuth(); clearRequests(); signIn();
}
// Workspace Exchange (DAT-248, ADR-28): The server validates membership and records in the session; here only asks and reloads at Home.
const switchWorkspace = createWorkspaceSwitch({post: authMutation, reload: () => { history.replaceState(null, '', '/#/home'); location.reload(); }});
const tessReturn = takeTessReturn();
let consumedTessReturn = false;
async function openWorkspace() {
  const value = (await request('/v1/session')).body;
  if (value.authentication !== 'oidc' || !value.principal?.subjectId || !value.principal.workspaceId) throw new Error(phrase('The server returned an incompatible session.'));
  sessionInfo.set({email:profileEmail, principal:value.principal, workspaceName:value.workspaceName, workspaceDefaults:value.workspaceDefaults, docsUrl:value.docsUrl, logout, workspaces:value.workspaces, switchWorkspace});
  // The server theme and language rule on the front; if the reading fails, the front follows the system and the Preferences screen shows the error.
  // It comes before the first configuration, which already appears in the person's language.
  try { const {preferencesApi} = await import('../services/preferences-api.js'); await preferencesApi.get(); } catch { /* follows the theme of the system */ }
  if (!tessReturn && shouldReloadFor(locale(), startedLocale)) { location.reload(); return; }
  // First configuration: once, to the administrator, while workspace was never configured.
  let route = null;
  const {needsOnboarding, runOnboarding} = await import('./onboarding.js');
  let connection = null;
  if (tessReturn && !consumedTessReturn) {
    consumedTessReturn = true;
    try { connection = await finishTess(tessReturn); }
    catch { window.alert(translateTess('tessAccount.retry')); }
  }
  const resume = connection?.returnTo === 'onboarding';
  const fresh = resume ? await (await import('../services/preferences-api.js')).workspaceSettingsApi.get() : await needsOnboarding(sessionInfo.isAdmin());
  if (fresh) { route = await runOnboarding(fresh, profileEmail, resume ? connection : null); $('#surface').replaceChildren(); showAuthPending(); }
  // Reloading on an internal screen keeps the screen; outside the app (auth, setup) opens Home.
  history.replaceState(null, '', route ? '/' + route : location.pathname === '/' && /^#\/[a-z]/.test(location.hash) ? '/' + location.hash : '/#/home');
  const {loadPeople} = await import('../services/people.js');
  await loadPeople();
  // One indicator only: the input hexagon disappears as soon as the app draws the first screen (which brings its own).
  const app = $('#app'), hideGate = () => { $('#gate').hidden = true; };
  const firstPaint = new MutationObserver(() => { if (app.childElementCount) { firstPaint.disconnect(); hideGate(); } });
  firstPaint.observe(app, {childList: true});
  await import('../product/boot.js');
  firstPaint.disconnect();
  // Plotly figures of notebook outputs (E6-19): the plotly.js of the package is only loaded when the first figure appears.
  const {watchPlotly} = await import('../services/plotly-renderer.js'); watchPlotly();
  started = true;
  $('#surface').replaceChildren();
  $('#gate').hidden = true;
}
window.addEventListener('datacube-session-expired', async () => {
  if (!started) return;
  // An isolated 401 (e.g. during an update) does not drop the screen: it only leaves if the session is actually over.
  try { if ((await initializeAuth()).authenticated) return; } catch { /* then to login */ }
  if (!started) return;
  started = false; clearRequests();
  $('#app').replaceChildren(); $('#layer').replaceChildren();
  $('#gate').hidden = false;
  void initializeAuth().then(signIn).catch(showAuthUnavailable);
});
// A piece of the app that did not load (restarting server or new version) does not become a warning on screen:
// recharges once, quietly; if it fails again, the screen of "Unable to connect" takes care of the rest.
window.addEventListener('vite:preloadError', event => {
  event.preventDefault();
  let retried = false;
  try { retried = sessionStorage.getItem('datacube-preload-retry') === '1'; sessionStorage.setItem('datacube-preload-retry', '1'); } catch { /* no storage: just try */ }
  if (!retried) setTimeout(() => location.reload(), 1500);
});
window.addEventListener('load', () => setTimeout(() => { try { sessionStorage.removeItem('datacube-preload-retry'); } catch { /* ignora */ } }, 10000));
showAuthPending();
// Consume the installation capability before any network access or route rendering.
void busy(async () => {
  try {
    const ticket = takeSetupTicket();
    const authFailed = new URLSearchParams(location.search).get('auth') === 'failed';
    if (authFailed) history.replaceState(null, '', location.pathname);
    let state = await initializeAuth();
    // The invitation is only valid after the bid: the reading of before does not know it and would send the guest to the login.
    if (ticket) { await authMutation('/auth/setup/bind', {ticket}); state = await initializeAuth(); }
    profileEmail = state.profile?.email;
    if (location.pathname === '/auth/recovery') { showRecovery(state.authenticated); return; }
    if (state.setupRequired) { showSetup(state.invitation); return; }
    if (location.pathname === '/auth/setup') { showSetupClosed(); return; }
    // CLI Login with one click: without session, save the order and go through the normal login; on the return, open the authorization card.
    let cli = parseCliLogin(location.hash);
    if (cli === false) { showCliLoginInvalid(); return; }
    // MFA (DAT-272) is available: the second factor happens here in the browser. CLI's request is saved (5 minutes) while the person
    // types the code, and the authorization card opens only after it; before the code the API does not create any token.
    if (state.mfaRequired) { if (cli) savePending(cli); showMfaChallenge(() => location.assign('/')); return; }
    if (!state.authenticated) {
      if (authFailed) { showAuthFailed(); return; }
      if (cli) savePending(cli);
      signIn(); return;
    }
    if (!cli) {
      cli = takePending();
      if (cli) history.replaceState(null, '', '/' + cliLoginHash(cli));
    }
    if (cli) { showCliLogin(cli, profileEmail); $('#gate').hidden = false; return; }
    if (state.recoveryRequired) { showEnrollment(() => { void busy(openWorkspace); }); return; }
    await openWorkspace();
  } catch (error) { await showAuthUnavailable(error); }
});
