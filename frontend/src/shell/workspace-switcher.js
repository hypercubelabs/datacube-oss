// Top workspace selector (DAT-248, ADR-28 4 slice). The "Workspace Test" menu already exists; here only the lines of OUTROS workspaces
// enter where the person has membership (server list, GET /v1/session). With a single workspace nothing is added and the menu stays as it was.
// The exchange is requested from the server (POST /auth/workspace) and the application reloads; the client never decides the range.
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';

const chevron = '<svg class="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';

/** HTML of the lines of other workspaces; empty when the person has only one. */
export function otherWorkspacesHtml(list, activeId) {
  const others = list.filter(item => item.workspaceId !== activeId);
  if (!list.length || !others.length) return '';
  return `<hr role="separator"><div class="shell-ws-others"><div class="menu-header">${esc(t('shell.otherWorkspaces'))}</div>${others.map(item => `<button role="menuitem" class="menu-item shell-ws-row" data-a="switchWorkspace" data-value="${esc(item.workspaceId)}"><span><span data-brand-skip>${esc(item.name || item.workspaceId)}</span><small data-brand-skip>${esc(item.workspaceId)}</small></span>${chevron}</button>`).join('')}</div>`;
}

/** After drawing the "workspace" menu: marks the current one and adds the others, just below the current one. Impotent. */
export function enhanceWorkspaceMenu(root) {
  const current = root?.querySelector?.('.shell-ws-current');
  if (!current || root.querySelector('.shell-ws-others')) return;
  const html = otherWorkspacesHtml(sessionInfo.workspaces(), sessionInfo.get().workspaceId);
  if (!html) return;
  current.querySelector('.shell-ws-row')?.setAttribute('aria-current', 'true');
  current.insertAdjacentHTML('beforeend', html);
  // Who typed it before the other workspaces arrived: new lines entered already filtered.
  const query = root.querySelector?.('[data-ws-search]')?.value;
  if (query) filterWorkspaceRows(root, query);
}

/** SHL-14: Filters, without redesigning, the workspace lines by name or ID; shows the warning when nothing matches. Returns how many left. */
export function filterWorkspaceRows(root, query) {
  const q = String(query || '').trim().toLowerCase();
  const rows = [...(root?.querySelectorAll?.('.shell-ws-row') || [])];
  let shown = 0;
  for (const row of rows) {
    const match = !q || (row.textContent || '').toLowerCase().includes(q);
    row.hidden = !match;
    if (match) shown++;
  }
  for (const group of root?.querySelectorAll?.('.shell-ws-current, .shell-ws-others') || []) {
    const header = group.querySelector('.menu-header');
    if (header) header.hidden = !!q && ![...group.querySelectorAll('.shell-ws-row')].some(r => !r.hidden);
  }
  const empty = root?.querySelector?.('.shell-ws-empty');
  if (empty) empty.hidden = shown > 0;
  return shown;
}

/** Connects the selector search field (delegated in document; menu is redesigned at each opening). */
export function bindWorkspaceSearch(doc = globalThis.document) {
  doc?.addEventListener?.('input', event => {
    const el = event.target;
    if (!el?.matches?.('[data-ws-search]')) return;
    filterWorkspaceRows(el.closest('.popover'), el.value);
  }, true);
}

/**
 * * Switch on the server and reload. `post` does POST /auth/workspace; `reload` recharges the application in the Home of the new workspace.
 * Everything that the tab saved (sessionStorage: Ontology branch, computer chosen, etc.) belongs to the previous workspace and is clean.
 */
export function createWorkspaceSwitch({post, storage = () => globalThis.sessionStorage, reload}) {
  return async function switchWorkspace(workspaceId) {
    if (typeof workspaceId !== 'string' || !workspaceId) throw new Error('invalid_workspace');
    await post('/auth/workspace', {workspaceId});
    try { storage().clear(); } catch { /* no storage: nothing to clean */ }
    reload();
  };
}
