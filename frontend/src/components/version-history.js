// Version history of a saved query or notebook: the list, the side by side comparison and Restore.
import {EU} from '../core/editor-state.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {diffLines} from '../core/line-diff.js';
import {sessionInfo} from '../core/session-info.js';
import {phrase, intlLocale} from '../core/i18n.js';

const when = value => value ? new Date(value).toLocaleString(intlLocale(), {month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'}) : phrase('Unknown time');
export const versionLabel = item => item ? (item.file ? `v${item.version} · ${when(item.at)}` : when(item.at)) : phrase('Current version');
const name = (state, key, dirty) => key === 'current' ? (dirty ? phrase('Pending version') : phrase('Current version')) : versionLabel(state.items.find(item => item.key === key));

function list(state, session) {
  const who = sessionInfo.chrome().userLabel;
  const pending = session.dirty ? `<div class="version-row pending"><div class="version-item"><strong>${phrase`Pending version`}</strong><small><i class="version-dot"></i>${esc(who)}</small></div><span class="version-tools"><button type="button" class="text-link" data-a="editorSave">${phrase`Save now`}</button></span></div>` : '';
  const rows = state.items.map(item => `<div class="version-row${state.view?.a === item.key ? ' selected' : ''}"><button type="button" class="version-item" data-a="editorVersionOpen" data-key="${esc(item.key)}"><strong>${esc(versionLabel(item))}</strong>${item.by ? `<small><i class="version-dot"></i>${esc(item.by)}</small>` : ''}</button><span class="version-tools"><button type="button" class="text-link" data-a="editorVersionRestore" ${item.file && (!session.canEdit || session.conflict) ? 'disabled' : ''} data-key="${esc(item.key)}">${phrase`Restore`}</button></span></div>`).join('');
  const more = state.nextBefore ? `<button type="button" class="text-link" data-a="editorVersionsMore" ${state.loadingMore ? 'disabled' : ''}>${phrase`Load more`}</button>` : '';
  return `<div class="version-list">${pending}${rows || `<p class="version-empty">${phrase`No earlier versions`}</p>`}${more}</div>`;
}

function side(rows, which) {
  return rows.map(row => { const cell = row[which], kind = row.type === 'same' ? 'same' : row.type === 'change' ? (which === 'left' ? 'del' : 'add') : row.type; return `<div class="diff-line ${cell ? kind : 'empty'}"><span class="diff-n">${cell ? cell.n : ''}</span><code>${cell ? esc(cell.text) || '&nbsp;' : ''}</code></div>`; }).join('');
}
export function versionsCompare(session, extra = '') {
  const state = EU.versions;
  if (!state || state.id !== session.id || !state.view || state.status !== 'ready') return '';
  return compare(state, extra);
}
// The blue "[version] comparing to [version] ... Exit" strip: it sits at the top of the editor area, above the toolbar.
export function versionsCompareBar(session) {
  const state = EU.versions;
  if (!state || state.id !== session.id || !state.view || state.status !== 'ready') return '';
  const {a, b} = state.view, dirty = session.dirty;
  const options = selected => ['current', ...state.items.map(item => item.key)].map(key => `<option value="${esc(key)}" ${key === selected ? 'selected' : ''}>${esc(name(state, key, dirty))}</option>`).join('');
  return `<div class="version-compare-bar"><select data-in="editorVersionPick" data-side="a" aria-label="${phrase`Version`}">${options(a)}</select><span>${phrase`comparing to`}</span><select data-in="editorVersionPick" data-side="b" aria-label="${phrase`Compared with`}">${options(b)}</select><button type="button" class="btn editor-small" data-a="editorVersionExit">${phrase`Exit`}</button></div>`;
}
function compare(state, extra = '') {
  const {a, b} = state.view, left = state.texts[a], right = state.texts[b];
  if (left === undefined || right === undefined) return `<div class="version-compare"><p class="diff-same">${phrase`Loading…`}</p></div>`;
  const rows = diffLines(left, right);
  // Equal versions still show the two columns with the same lines (no color), as the reference does.
  return `<div class="version-compare">${extra}<div class="diff-grid"><div class="diff-col">${side(rows, 'left')}</div><div class="diff-col">${side(rows, 'right')}</div></div></div>`;
}

export function versionsBody(session) {
  const state = EU.versions;
  if (!state || state.id !== session.id) return `<p>${phrase`Loading…`}</p>`;
  if (state.status === 'loading') return `<p>${phrase`Loading…`}</p>`;
  if (state.status === 'error') return `<p role="alert" class="form-error">${esc(state.error)}</p><button type="button" class="btn" data-a="editorVersionsLoad">${phrase`Try again`}</button>`;
  return list(state, session);
}
export const versionsDrawerClass = () => ' versions-drawer';
export const versionsDiffOpen = session => EU.rightPanel === 'versions' && EU.versions?.id === session.id && EU.versions.status === 'ready' && !!EU.versions.view;
