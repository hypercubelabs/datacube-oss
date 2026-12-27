// Settings › Workspace admin › Advanced › Datacube: check for updates and update through the Datacube app of this computer (DAT-331).
// The page follows the update by itself: Datacube stops answering while it restarts, and the page reloads when the new version is up.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {t as tr} from '../core/i18n.js';
import {installationUpdateApi, updatePhase} from '../services/installation-update-api.js';

const POLL_MS = 2500;
let timer;
const state = () => S.ui.sr?.update;
const visible = () => S.ui.route === 'settings' && S.ui.sr?.section === 'workspace-advanced';
export function cancelUpdate() { clearTimeout(timer); timer = undefined; }

// The first read, with the rest of Advanced. A failure here shows in the row and never hides the page.
export async function loadUpdate(signal) {
  const u = S.ui.sr, before = u.update;
  try { u.update = {asked: before?.asked ?? null, value: await installationUpdateApi.get(signal), error: null, offline: false, busy: false}; }
  catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; u.update = {asked: null, value: null, error: error.message}; }
  if (!u.update.value && !u.update.error) u.update = null;
  follow();
}
const moving = s => Boolean(s?.value) && ['checking', 'opening', 'running'].includes(updatePhase(s.value, {asked: s.asked, offline: s.offline}));
function follow() { cancelUpdate(); if (moving(state())) timer = setTimeout(poll, POLL_MS); }

async function poll() {
  const s = state();
  if (!s || !visible()) return;
  const from = s.value.version, was = updatePhase(s.value, {asked: s.asked, offline: s.offline});
  try {
    const value = await installationUpdateApi.get();
    if (state() !== s) return;
    if (value) { s.value = value; s.offline = false; }
    // The new version brings its own page.
    if (value && value.version !== from) { location.reload(); return; }
  } catch (error) {
    if (state() !== s) return;
    // Restarting: the gateway answers 503 or nothing at all. Anything else is a real error.
    if (error?.status && ![502, 503, 504].includes(error.status)) { s.error = error.message; render(); return; }
    s.offline = true;
  }
  const phase = updatePhase(s.value, {asked: s.asked, offline: s.offline});
  if (!['checking', 'opening', 'running', 'not-opened', 'no-answer'].includes(phase)) s.asked = null;
  if (was === 'checking' && phase === 'current') toast(tr('update.current'));
  if (visible()) render();
  follow();
}

// Records what the admin asked for and calls the app. The browser asks the person once whether it may open Datacube.
export async function askApp(action) {
  const s = state(); if (!s?.value || s.busy) return false;
  s.busy = true; s.error = null; render();
  try {
    const ticket = await installationUpdateApi.ask(action);
    s.asked = {action, id: ticket.id, at: Date.now(), checkedAt: s.value.checkedAt, runAt: s.value.run?.updatedAt ?? null};
    location.assign(ticket.openUrl);
  } catch (error) { s.error = error?.status === 409 ? tr('update.alreadyRunning') : error.message; if (error?.status === 409) void loadUpdate().then(render); }
  s.busy = false; render(); follow();
  return !s.error;
}
