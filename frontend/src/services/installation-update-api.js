// Settings › Workspace admin › Advanced › Datacube (DAT-331), on the real API: GET /v1/installation/update and POST /v1/installation/update-requests.
// The server never updates anything by itself: it records what the admin asked for and returns a datacube:// address that the Datacube app of
// this computer opens. The app writes the progress down, and GET reads it back.
import {phrase} from '../core/i18n.js';
import {request, change} from '../real/api.js';

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const OPEN = /^datacube:\/\/update\?ticket=[A-Za-z0-9_-]{43}$/;
export function checkUpdate(body) {
  const ok = body && typeof body.version === 'string' && typeof body.managed === 'boolean' && typeof body.available === 'boolean'
    && (body.latest === null || VERSION.test(body.latest)) && (body.notesUrl === null || /^https:\/\//.test(body.notesUrl));
  if (!ok) throw new Error(phrase('The server returned incompatible update data.'));
  return body;
}
export const installationUpdateApi = {
  // null: this person is not the admin of the installation, so the section is not shown.
  async get(signal) {
    try { return checkUpdate((await request('/v1/installation/update', {signal})).body); }
    catch (error) { if (error?.status === 404) return null; throw error; }
  },
  async ask(action) {
    const {body} = await change('/v1/installation/update-requests', {method: 'POST', body: {action}, fresh: true});
    if (!OPEN.test(body?.openUrl)) throw new Error(phrase('The server returned incompatible update data.'));
    return body;
  },
};

// A browser can only call the app of its own computer.
export const onThisComputer = (hostname = globalThis.location?.hostname) => ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname);

export const OPEN_WAIT_MS = 30_000;
// What the screen shows, from what the server says (value) and what was asked here (asked: {action, id, at, sinceCheck}).
export function updatePhase(value, {asked = null, offline = false, local = true, now = Date.now()} = {}) {
  if (!value.managed) return 'source';
  if (offline && (asked?.action === 'update' || value.run?.state === 'running')) return 'running';
  if (value.run?.state === 'running') return 'running';
  if (asked) {
    const mine = value.request?.id === asked.id ? value.request : null;
    const finished = asked.action === 'check' ? value.checkedAt !== asked.checkedAt : Boolean(value.run) && value.run.updatedAt !== asked.runAt;
    if (!finished) {
      if (mine?.state !== 'claimed' && now - asked.at > OPEN_WAIT_MS) return 'not-opened';
      // The app take the request but write nothing: on the internet, no access key or nothing to update. Its own record has the reason.
      if (mine?.state === 'claimed' && now - asked.at > 4 * OPEN_WAIT_MS) return 'no-answer';
      return asked.action === 'check' ? 'checking' : 'opening';
    }
  }
  if (value.available && ['failed', 'interrupted'].includes(value.run?.state) && value.run.to === value.latest) return value.run.state === 'failed' ? 'failed' : 'interrupted';
  if (!local) return value.latest && !value.available ? 'current' : 'elsewhere';
  return value.available ? 'available' : value.latest ? 'current' : 'unknown';
}
