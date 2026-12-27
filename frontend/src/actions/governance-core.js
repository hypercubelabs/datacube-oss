// Shared pieces of the governance screens (DAT-102): the state S.ui.gov, the one dialog slot, tiny HTML helpers and the route test.
// Governance pages are routes of the Catalog: #/catalog?govern=tags | tag | automation-create | policy-create, and #/catalog?function=<c.s.f>.
// A dialog is drawn inside the page (like the Connections dialog), one at a time: openDialog(type, data), closeDialog(), registerDialog(type, view).
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {closeOverlay} from '../overlays/layer.js';

export const gov = () => S.ui.gov ||= {dialog: null, tags: {}, automations: {}, policies: {}, fn: {}, tableGov: {}, paramsRef: null};
export const isGovernRoute = (params = S.ui.params) => S.ui.route === 'catalog' && typeof params?.govern === 'string' && !!params.govern;
export const isFunctionRoute = (params = S.ui.params) => S.ui.route === 'catalog' && typeof params?.function === 'string' && !!params.function;
export const TIP = phrase('Not available in this installation yet');

// Runs `loader` once per visit of a route (a new hash makes a new params object), after the first render.
export function ensure(loader) {
  const u = gov();
  if (u.paramsRef === S.ui.params) return;
  u.paramsRef = S.ui.params;
  queueMicrotask(loader);
}
export const current = () => S.ui.params;
export const here = key => S.ui.route === 'catalog' && S.ui.params === key;

const views = new Map();
export const registerDialog = (type, view) => views.set(type, view);
export function openDialog(type, data = {}) { gov().dialog = {type, busy: false, error: null, ...data}; render(); return gov().dialog; }
export function closeDialog() { const d = gov().dialog; if (d?.busy) return; gov().dialog = null; render(); }
export const dialogOf = type => gov().dialog?.type === type ? gov().dialog : null;
export function dialogHtml() {
  const d = gov().dialog, view = d && views.get(d.type);
  return view ? view(d) : '';
}

export const modal = ({title, id = 'gv-dialog', body, footer = '', wide = false, busy = false, close = 'govClose', submit = ''}) => `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog gv-dialog${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${id}-title"><header><h2 id="${id}-title">${esc(title)}</h2><button type="button" class="icon-btn" data-a="${close}" aria-label="${phrase`Close`}" ${busy ? 'disabled' : ''}>×</button></header>${submit ? `<form data-submit="${submit}">` : '<div>'}${body}${footer ? `<footer>${footer}</footer>` : ''}${submit ? '</form>' : '</div>'}</section></div>`;
export const errorLine = error => error ? `<div class="form-error" role="alert">${esc(error)}</div>` : '';
export const crumb = (items) => `<nav class="gv-crumb" aria-label="${phrase`Breadcrumb`}">${items.map(([label, href], i) => `${i ? `<span aria-hidden="true">›</span>` : ''}${href ? `<a href="${esc(href)}">${esc(label)}</a>` : `<span>${esc(label)}</span>`}`).join('')}</nav>`;
export const infoTip = text => `<span class="gv-info" title="${esc(text)}" aria-label="${esc(text)}">${ic('Info')}</span>`;
export {wrench, lock} from '../components/governance-icons.js';
export const errorText = error => error?.serverMessage || error?.message || phrase('The action was not confirmed.');
// Pagination of 20 rows: numbered buttons; the action is data-a="<action>" data-value="<page>".
export function pager(total, page, action, size = 20) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages < 2) return '';
  const nums = Array.from({length: pages}, (_, i) => i + 1).filter(n => n === 1 || n === pages || Math.abs(n - page) <= 2);
  let last = 0, html = '';
  for (const n of nums) { if (n - last > 1) html += '<span class="gv-gap">…</span>'; html += `<button type="button" class="gv-page" aria-current="${n === page}" data-a="${action}" data-value="${n}">${n}</button>`; last = n; }
  return `<nav class="gv-pager" aria-label="${phrase`Pagination`}"><button type="button" class="icon-btn" data-a="${action}" data-value="${page - 1}" aria-label="${phrase`Previous page`}" ${page <= 1 ? 'disabled' : ''}>‹</button>${html}<button type="button" class="icon-btn" data-a="${action}" data-value="${page + 1}" aria-label="${phrase`Next page`}" ${page >= pages ? 'disabled' : ''}>›</button></nav>`;
}
export const GC = {
  govClose() { closeDialog(); },
  govNavigate(el) { closeOverlay(); location.hash = el.dataset.value; },
};
// Redraws and puts the caret back: for text fields whose typing changes what is drawn around them.
export function redraw(el) {
  const key = el?.dataset?.focus, pos = el?.selectionStart;
  render();
  const next = key && document.querySelector(`[data-focus="${CSS.escape(key)}"]`);
  if (!next) return;
  next.focus({preventScroll: true});
  try { if (pos != null) next.setSelectionRange(pos, pos); } catch { /* not a text field */ }
}
