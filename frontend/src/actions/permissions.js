// Share dialog and Catalog Permissions tab on the real per-item permissions (GET/PUT /v1/permissions/{kind}/{id}).
import {phrase} from '../core/i18n.js';
import {friendlyError} from '../real/friendly.js';
import {S} from '../core/store.js';
import {toast} from '../ui/toast.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {permissionsApi, defaultLevel} from '../services/permissions-api.js';
import {shareDialog, revokeDialog, permissionsPanel, keyOf, principalChoices, visibleChoices} from '../components/share-dialog.js';
import {GRANT_KINDS, levelOf, presetPrivileges} from '../services/privileges.js';

const describe = error => {
  if (error.status === 403) return phrase('You need "Can manage" on this item to change who has access.');
  if (error.status === 404) return phrase('This item was not found or is not available to you.');
  return friendlyError(error);
};
const conflict = error => error.code === 'revision_conflict' || error.status === 409 || error.status === 412;
const fresh = () => ({query: '', selected: [], level: null, menu: null, open: false, active: false, results: [], truncated: false, searching: false, privs: [], activeIndex: -1});
const current = () => S.ui.overlay?.type === 'itemShare' ? S.ui.overlay : null;
let loading, searching, timer;

export const itemShareOverlay = o => o.mode === 'revoke' ? revokeDialog(o) : shareDialog(o);
export function closeItemShare(options = {}) {
  loading?.abort(); searching?.abort(); clearTimeout(timer);
  const opener = closeOverlay(); renderOverlay();
  if (options.restoreFocus !== false) focus(opener);
}
// link: hash route of the item (for Copy link).
export function openItemShare({kind, id, name, link, mode = 'share'}, el) {
  closeOverlay(); openOverlay('itemShare', el);
  Object.assign(S.ui.overlay, {kind, id, name: name || id, link, mode, status: 'loading', perms: null, error: null, saving: false, rowMenu: null, d: fresh()});
  renderOverlay(); void loadShare(S.ui.overlay);
}
async function loadShare(o) {
  loading?.abort(); const controller = loading = new AbortController();
  try {
    o.perms = await permissionsApi.get(o.kind, o.id, controller.signal); o.status = 'ready'; o.error = null;
    o.d.level ||= defaultLevel(o.kind);
  } catch (error) { if (controller.signal.aborted) return; o.status = 'error'; o.error = describe(error); }
  if (current() === o) renderOverlay();
  if (current() === o && o.status === 'ready' && o.mode === 'grant') { o.d.open = true; void search(o, ''); focus('.share-combo input'); }
}
async function search(o, q) {
  searching?.abort(); const controller = searching = new AbortController(); o.d.searching = true; if (current() === o) renderOverlay();
  try { const page = await permissionsApi.principals(q, controller.signal, {includeServices: o.kind === 'lakebase_project'}); o.d.results = page.items; o.d.truncated = page.truncated; }
  catch (error) { if (controller.signal.aborted) return; o.d.results = []; o.error = describe(error); }
  o.d.searching = false;
  if (current() === o) { const input = document.querySelector('.share-combo input'), pos = input?.selectionStart; renderOverlay(); focus('.share-combo input'); try { document.querySelector('.share-combo input')?.setSelectionRange(pos, pos); } catch { /* not a text caret */ } }
}
const redraw = () => { renderOverlay(); focus('.share-combo input'); document.querySelector('.share-suggest-item.is-active')?.scrollIntoView?.({block: 'nearest'}); };
const changed = (o, perms, message) => {
  o.perms = perms; o.d = {...fresh(), level: o.d.level}; o.rowMenu = null; o.error = null; o.saving = false;
  toast(message || phrase`Successfully changed permissions on ${o.name}.`, false, {placement: 'side'});
  onChanged(o);
};
async function apply(o, changes, message) {
  if (o.saving) return; o.saving = true; o.error = null; renderOverlay();
  try { changed(o, await permissionsApi.put(o.kind, o.id, changes, o.perms.etag), message); }
  catch (error) {
    o.saving = false;
    if (conflict(error)) { o.error = phrase('These permissions changed elsewhere. The list was reloaded; try again.'); try { o.perms = await permissionsApi.get(o.kind, o.id); } catch { /* keep the old list */ } }
    else o.error = describe(error);
  }
  if (current() === o) renderOverlay();
  return o.error === null;
}
// Combobox keyboard (WAI-ARIA): ArrowDown/ArrowUp move the active option, Enter picks it, Escape closes the list first.
// Returns true when the key was handled, so the global Escape does not also close the dialog.
export function shareKeydown(event) {
  const o = current(); if (!o || o.mode === 'revoke' || o.status !== 'ready' || !event.target?.matches?.('.share-combo input')) return false;
  const count = visibleChoices(o).length, d = o.d;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!d.open) { d.open = d.active = true; d.menu = null; d.activeIndex = count ? 0 : -1; redraw(); void search(o, d.query); return true; }
    if (!count) return true;
    d.activeIndex = event.key === 'ArrowDown' ? Math.min(d.activeIndex + 1, count - 1) : Math.max(d.activeIndex - 1, 0);
    redraw(); return true;
  }
  if (event.key === 'Enter' && d.open && d.activeIndex >= 0 && d.activeIndex < count) {
    event.preventDefault(); const p = visibleChoices(o)[d.activeIndex];
    PM.ishareSharePick({dataset: {kind: p.kind, id: p.id}}); return true;
  }
  if (event.key === 'Escape' && d.open) { event.preventDefault(); d.open = false; d.activeIndex = -1; redraw(); return true; }
  return false;
}
const principalOf = el => ({kind: el.dataset.kind, id: el.dataset.id});
const grantOf = (o, policy) => o.perms.grants.find(g => g.policyId === policy && g.editable && !g.inheritedFrom && !g.owner);

export const PM = {
  ishareClose: closeItemShare,
  ishareOpenItem(el) { openItemShare({kind: el.dataset.kind, id: el.dataset.id, name: el.dataset.name, link: el.dataset.link}, el); },
  ishareRetry() { const o = current(); if (!o) return; o.status = 'loading'; renderOverlay(); void loadShare(o); },
  ishareOpen() { const o = current(); if (!o || o.d.open) return; o.d.open = o.d.active = true; o.d.menu = null; redraw(); void search(o, o.d.query); },
  ishareToggle() { const o = current(); if (!o) return; o.d.open = !o.d.open; o.d.active = true; o.d.menu = null; o.d.activeIndex = -1; redraw(); if (o.d.open) void search(o, o.d.query); },
  ishareSharePick(el) {
    const o = current(); if (!o) return; const p = o.d.results.find(r => r.kind === el.dataset.kind && r.id === el.dataset.id); if (!p) return;
    const on = o.d.selected.some(s => keyOf(s) === keyOf(p));
    o.d.selected = on ? o.d.selected.filter(s => keyOf(s) !== keyOf(p)) : [...o.d.selected, p]; o.d.query = ''; o.d.active = true; o.d.open = false; o.d.activeIndex = -1; redraw(); void search(o, '');
  },
  ishareChipRemove(el) { const o = current(); if (!o) return; const k = keyOf(principalOf(el)); o.d.selected = o.d.selected.filter(s => keyOf(s) !== k); redraw(); },
  ishareCancel() { const o = current(); if (!o) return; o.d = {...fresh(), level: o.d.level}; o.error = null; renderOverlay(); },
  ishareLevelMenu() { const o = current(); if (!o) return; o.d.menu = o.d.menu === 'draft' ? null : 'draft'; o.d.open = false; renderOverlay(); focus('.share-select'); },
  ishareLevelPick(el) { const o = current(); if (!o) return; o.d.level = el.dataset.value; o.d.menu = null; renderOverlay(); focus('.share-select'); },
  ishareRowMenu(el) { const o = current(); if (!o) return; o.rowMenu = o.rowMenu === el.dataset.policy ? null : el.dataset.policy; renderOverlay(); focus('.share-select[aria-expanded="true"]'); },
  ishareRowPick(el) { const o = current(), g = o && grantOf(o, el.dataset.policy); if (!g) return; return apply(o, [{principal: g.principal, level: el.dataset.value, policyId: g.policyId}]); },
  ishareRemove(el) { const o = current(), g = o && grantOf(o, el.dataset.policy); if (!g) return; return apply(o, [{principal: g.principal, level: null, policyId: g.policyId}]); },
  async ishareCopyLink() {
    const o = current(); if (!o) return;
    try { await navigator.clipboard.writeText(new URL(o.link || location.hash, location.href).href); toast(phrase('Link copied')); } catch { toast(phrase('Could not copy the link'), true); }
  },
  // ---- Catalog Permissions tab ----
  ipermGrant(el) { const p = permsState(); if (p?.data) openItemShare({kind: p.kind, id: p.id, name: p.name, mode: 'grant'}, el); },
  ipermRevoke(el) {
    const p = permsState(); if (!p?.data || !p.selected.length) return;
    const rows = p.data.grants.filter(g => p.selected.includes(g.policyId) && g.editable && !g.inheritedFrom && !g.owner); if (!rows.length) return;
    closeOverlay(); openOverlay('itemShare', el); Object.assign(S.ui.overlay, {mode: 'revoke', kind: p.kind, id: p.id, name: p.name, revoke: rows, perms: p.data, error: null, saving: false, status: 'ready'}); renderOverlay();
  },
  ipermRetry() { const p = permsState(); if (p) void loadPermsTab(p.kind, p.id, p.name, true); },
};
export const PMI = {
  ishareSearch(el) {
    const o = current(); if (!o) return; o.d.query = el.value; o.d.open = o.d.active = true; o.d.menu = null; o.d.activeIndex = -1;
    if (!document.querySelector('.share-suggest')) renderOverlay(), focus('.share-combo input');
    clearTimeout(timer); timer = setTimeout(() => search(o, o.d.query), 250);
  },
  // Grant dialog (catalog, schema, table, volume): one privilege box or a preset at a time.
  ishareGrantPriv(el) {
    const o = current(); if (!o) return; const on = new Set(o.d.privs); el.checked ? on.add(el.dataset.priv) : on.delete(el.dataset.priv); o.d.privs = [...on];
    renderOverlay(); focus(`[data-priv="${el.dataset.priv}"]`);
  },
  ishareGrantPreset(el) { const o = current(); if (!o || !el.value) return; o.d.privs = presetPrivileges(o.perms.kind, el.value); renderOverlay(); focus('.share-presets select'); },
  ipermLevel(el) { const p = permsState(); if (!p) return; p.level = el.value; render(); },
  ipermScope(el) { const p = permsState(); if (!p) return; p.scope = el.value; render(); },
  ipermFilter(el) { const p = permsState(); if (!p) return; p.q = el.value; const pos = el.selectionStart; render(); const input = document.querySelector('.catalog-perm-filter'); input?.focus(); try { input?.setSelectionRange(pos, pos); } catch { /* no career */ } },
  ipermSelect(el) { const p = permsState(); if (!p) return; const s = new Set(p.selected); el.checked ? s.add(el.dataset.policy) : s.delete(el.dataset.policy); p.selected = [...s]; render(); },
};
export const PMS = {
  async ishareSubmit() {
    const o = current(); if (!o || o.status !== 'ready' || !o.d.selected.length) return;
    if (o.mode === 'grant' && GRANT_KINDS.includes(o.perms.kind)) {
      if (!o.d.privs.length) return;
      const direct = g => g.editable && !g.inheritedFrom && !g.owner, changes = [];
      for (const p of o.d.selected) for (const privilege of o.d.privs) {
        const level = levelOf(o.perms.kind, privilege); if (!level) continue;
        if (o.perms.grants.some(g => direct(g) && keyOf(g.principal) === keyOf(p) && g.level === level)) continue;
        changes.push({principal: p, level});
      }
      if (!changes.length) { closeItemShare({restoreFocus: false}); return; }
      const done = await apply(o, changes, phrase`Granted privileges on ${o.name}.`);
      if (done && current() === o) closeItemShare({restoreFocus: false});
      return;
    }
    const changes = o.d.selected.map(p => {
      const old = o.perms.grants.find(g => keyOf(g.principal) === keyOf(p) && g.editable && !g.inheritedFrom && !g.owner);
      return {principal: p, level: o.d.level, ...(old ? {policyId: old.policyId} : {})};
    });
    const ok = await apply(o, changes);
    if (ok && o.mode === 'grant' && current() === o) closeItemShare({restoreFocus: false});
  },
  async ishareRevokeConfirm() {
    const o = current(); if (!o || o.mode !== 'revoke' || o.saving) return;
    o.saving = true; o.error = null; renderOverlay();
    try {
      const perms = await permissionsApi.put(o.kind, o.id, o.revoke.map(g => ({principal: g.principal, level: null, policyId: g.policyId})), o.perms.etag);
      const p = permsState(); if (p) Object.assign(p, {data: perms, selected: [], status: 'ready'});
      closeItemShare({restoreFocus: false}); toast(phrase('Privileges revoked')); render();
    } catch (error) {
      o.saving = false;
      if (conflict(error)) { closeItemShare({restoreFocus: false}); const p = permsState(); toast(phrase('These permissions changed elsewhere. The list was reloaded; try again.'), true); if (p) void loadPermsTab(p.kind, p.id, p.name, true); return; }
      o.error = describe(error); renderOverlay();
    }
  },
};

// ---- Permissions tab state ----
const permsState = () => S.ui.catalogPerms;
function onChanged(o) { const p = permsState(); if (p && p.kind === o.kind && p.id === o.id) { Object.assign(p, {data: o.perms, selected: [], status: 'ready'}); render(); } }
let tabRequest;
export async function loadPermsTab(kind, id, name, force = false) {
  const existing = permsState(); if (!force && existing?.kind === kind && existing.id === id && existing.status !== 'error') return;
  tabRequest?.abort(); const controller = tabRequest = new AbortController();
  const p = S.ui.catalogPerms = {kind, id, name, status: 'loading', data: null, error: null, q: '', level: '', scope: 'all', selected: []};
  render();
  try { p.data = await permissionsApi.get(kind, id, controller.signal); p.status = 'ready'; }
  catch (error) { if (controller.signal.aborted) return; p.status = 'error'; p.error = describe(error); }
  if (S.ui.catalogPerms === p) render();
}
export const permissionsTab = () => permissionsPanel(permsState());
