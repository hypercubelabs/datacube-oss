// DAT-179 T7: actions of Platform configuration (Account Console > Settings), on the real API (/v1/platform-config).
import {S} from '../core/store.js';
import {renderOverlay} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {newPlatformState, fieldOf} from '../components/platform-config.js';
import {platformConfigApi} from '../services/platform-config-api.js';
import {errorCode} from '../services/platform-config-bodies.js';

const active = () => S.ui.overlay?.type === 'accountDemo' && S.ui.accountDemo;
const pc = () => { const u = active(); if (!u) return null; return (u.pc ||= newPlatformState()); };
const paint = () => renderOverlay();
let seq = 0;

/** Reads the registry (called when the Platform configuration tab opens and by Refresh). 403 means this person is not the installation administrator. */
export async function loadPlatformConfig() {
  const u = active(); if (!u) return;
  const s = (u.pc ||= newPlatformState()), mine = ++seq;
  u.loaded = 'platform'; s.loading = true; s.error = null; paint();
  try {
    const items = await platformConfigApi.list();
    if (mine !== seq || active() !== u) return;
    s.fields = items; s.forbidden = false;
    // Names instead of ids where the people list is readable (best effort; not every session may list users).
    try {
      const {identityApi} = await import('../services/identity-api.js');
      const users = await identityApi.users();
      s.names = Object.fromEntries(users.map(x => [x.id, x.displayName]));
    } catch { /* ids stay as they are */ }
  } catch (error) {
    if (mine !== seq || active() !== u) return;
    if (error?.status === 403) { s.forbidden = true; s.fields = []; } else s.error = error?.message || t('pc.error.other');
  }
  s.loading = false; paint();
}
const notice = (s, text) => { s.notice = text; s.error = null; };
const apply = (s, item) => { const i = s.fields.findIndex(f => f.key === item.key); if (i >= 0) s.fields[i] = item; };
async function reread(s, key) {
  try { const f = (await platformConfigApi.list()).find(x => x.key === key); if (f) apply(s, f); } catch { /* the field stays as it was */ }
}

export const PCA = {
  pcRefresh() { void loadPlatformConfig(); },
  pcEdit(el) {
    const s = pc(); const f = s && fieldOf(s, el.dataset.value); if (!f) return;
    s.dialog = {kind: 'edit', key: f.key, draft: undefined, expected: f.version, error: null};
    active().modal = 'PC'; paint(); focus('[data-ac-dialog] [data-focus="pc-input"]');
  },
  pcRevoke(el) {
    const s = pc(); const f = s && fieldOf(s, el.dataset.value); if (!f) return;
    s.dialog = {kind: 'revoke', key: f.key, expected: f.version, error: null};
    active().modal = 'PC'; paint();
  },
  async pcHistory(el) {
    const s = pc(); const f = s && fieldOf(s, el.dataset.value); if (!f) return;
    const d = s.dialog = {kind: 'history', key: f.key, expected: f.version, error: null, items: null};
    active().modal = 'PC'; paint();
    try { d.items = await platformConfigApi.history(f.key); } catch (error) { d.items = []; d.error = errorCode(error, 'history', f); }
    if (s.dialog === d) paint();
  },
  pcClose() { const s = pc(); if (!s) return; s.dialog = null; active().modal = null; paint(); },
  /** After a conflict: read the field again (new expected version) and keep the form open. */
  async pcReload() {
    const s = pc(); const d = s?.dialog; if (!d) return;
    await reread(s, d.key);
    const f = fieldOf(s, d.key); if (!f || s.dialog !== d) return;
    d.expected = f.version; d.error = null; paint(); focus('[data-ac-dialog] [data-focus="pc-input"]');
  },
  async pcSave() {
    const s = pc(); const d = s?.dialog; if (!d || s.busy) return;
    const f = fieldOf(s, d.key); if (!f) return;
    // The server judges the version: the field is sent with the version the person was looking at.
    const item = {...f, version: d.expected};
    const op = d.kind === 'revoke' ? 'revoke' : 'set';
    s.busy = true; d.error = null; paint();
    try {
      const saved = op === 'revoke' ? await platformConfigApi.revoke(item) : await platformConfigApi.set(item, d.draft ?? (f.kind === 'secret' ? '' : f.value ?? ''));
      apply(s, saved);
      s.dialog = null; active().modal = null;
      const action = op === 'revoke' ? (f.kind === 'secret' ? 'revoke' : 'clear') : f.kind === 'secret' && f.secretConfigured ? 'rotate' : 'set';
      notice(s, t('pc.saved.' + action) + ' ' + t('pc.applyHint.' + f.apply));
    } catch (error) { d.error = errorCode(error, op, f); }
    s.busy = false; paint();
  },
  async pcRollback(el) {
    const s = pc(); const d = s?.dialog; if (!d || s.busy) return;
    const f = fieldOf(s, d.key); if (!f) return;
    s.busy = true; d.error = null; paint();
    try {
      const saved = await platformConfigApi.rollback({...f, version: d.expected}, Number(el.dataset.version));
      apply(s, saved); d.expected = saved.version; d.items = await platformConfigApi.history(d.key);
      notice(s, t('pc.saved.rollback') + ' ' + t('pc.applyHint.' + f.apply));
    } catch (error) { d.error = errorCode(error, 'rollback', f); }
    s.busy = false; paint();
  },
};
export const PCI = {
  pcDraft(el) { const s = pc(); if (!s?.dialog || (el.dataset.key && el.dataset.key !== s.dialog.key)) return; s.dialog.draft = el.value.slice(0, 2048); },
};
