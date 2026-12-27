// Permissions of an object, one piece for every screen (Catalog tabs, Workspace "<Type> details" panel...).
//   permissionsSection({kind, id, name}) -> HTML of the permissions table with Grant, Revoke, Privileges, Inherited and the filter.
// It loads itself (GET /v1/permissions/{kind}/{id}) and is built on the one dialog of components/share-dialog.js (Grant opens it).
// Its actions (ipermGrant, ipermRevoke, ipermLevel, ipermScope, ipermFilter, ipermSelect, ipermRetry, ishare*) are in actions/permissions.js.
// One object is shown at a time: the state is S.ui.catalogPerms.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {permissionsPanel} from './share-dialog.js';
import {loadPermsTab} from '../actions/permissions.js';
import {esc} from '../core/utils.js';
import {principalName} from '../services/people.js';
import {levelLabel, levelsFor} from '../services/permissions-api.js';

export function permissionsSection({kind, id, name = '', compact = false}) {
  if (!kind || !id) return '';
  const state = S.ui.catalogPerms;
  const fresh = !state || state.kind !== kind || state.id !== id;
  if (fresh) queueMicrotask(() => { void loadPermsTab(kind, id, name || id); });
  if (compact) return compactPanel(fresh ? null : state, {kind, id, name});
  return permissionsPanel(fresh ? null : state);
}

// Short version of the "<Type> details" panel of Workspace, as in the reference: "person — level" per line and the Share button,
// which opens the same permission dialog of the item.
// A line per person or group with the effective level (the largest between direct and inherited rules); rules without access do not appear.
const OWNER = Symbol('owner');
const groupName = principal => principal?.kind === 'group' && /^admins?$/i.test(String(principal.displayName || principal.id || '')) ? phrase('Admins') : principalName(principal) || principal?.id || '';
function effectiveGrants(grants, kind) {
  let order = []; try { order = levelsFor(kind); } catch { order = []; }
  const best = new Map();
  for (const g of grants) {
    const rank = g.owner ? Infinity : order.indexOf(g.level);
    if (rank < 0) continue;
    const key = `${g.principal?.kind}:${g.principal?.id}`, seen = best.get(key);
    if (!seen || rank > seen.rank) best.set(key, {principal: g.principal, rank, level: g.owner ? OWNER : g.level});
  }
  // The owner first, after the highest level to the smallest.
  return [...best.values()].sort((a, b) => b.rank - a.rank);
}
// The owner appears as "Can Manage" and labels with capital initials, as in the reference panel (checked in 26/10).
const levelText = (row, kind) => row.level === OWNER ? phrase('Can Manage') : levelLabel(row.level, kind).replace(/\b\w/g, c => c.toUpperCase());
function compactPanel(p, {kind, id, name}) {
  const share = `<button class="btn catalog-mini-btn" data-a="ishareOpenItem" data-kind="${esc(kind)}" data-id="${esc(id)}" data-name="${esc(name)}">${phrase`Share`}</button>`;
  if (!p || p.status === 'loading') return `<p role="status" class="share-suggest-empty">${phrase`Loading permissions…`}</p>`;
  if (p.status === 'error') return `<p role="alert" class="form-error">${esc(p.error)}</p>${share}`;
  const rows = effectiveGrants(p.data?.grants || [], kind).map(row => `<li class="perm-compact-row"><span>${esc(groupName(row.principal))}</span><span class="perm-compact-level">${esc(levelText(row, kind))}</span></li>`).join('');
  return `<ul class="perm-compact" aria-label="${phrase`Permissions`}">${rows || `<li class="perm-compact-row">${phrase`No permissions granted yet.`}</li>`}</ul>${share}`;
}
