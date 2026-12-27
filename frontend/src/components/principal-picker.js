// Principal picker of the policy page ("Applied to" and "Except for"): the same combo as the Grant dialog (components/share-dialog.js:
// chips, search box, "Suggested choices" list, same classes and same /v1/principals search). Pure renderer; actions/policies.js owns the state.
//   principalPicker({field, label, picker, selected, hint}) -> HTML.   picker: {query, results, open, searching, truncated}
//   selected: [{kind, id, displayName} | 'account users']
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {ALL_USERS} from '../services/governance-api.js';

export const principalKey = p => typeof p === 'string' ? `special:${p}` : `${p.kind}:${p.id}`;
export const principalLabel = p => typeof p === 'string' ? (p === ALL_USERS ? phrase('All account users') : p) : p.displayName || p.id;
const avatar = p => `<span class="collab-avatar">${ic(typeof p === 'string' || p.kind === 'group' ? 'users' : 'user')}</span>`;

export function principalPicker({field, label, picker = {}, selected = [], hint = ''}) {
  const taken = new Set(selected.map(principalKey)), q = (picker.query || '').trim().toLowerCase();
  const special = !q || phrase('all account users').includes(q) ? [ALL_USERS] : [];
  const choices = [...special, ...(picker.results || [])];
  const list = picker.searching ? `<p class="share-suggest-empty">${phrase`Searching…`}</p>` : choices.map(p => {
    const on = taken.has(principalKey(p)), attrs = typeof p === 'string' ? `data-special="${esc(p)}"` : `data-kind="${esc(p.kind)}" data-id="${esc(p.id)}"`;
    return `<button type="button" role="option" class="share-suggest-item" aria-selected="${on}" data-a="gvPpPick" data-field="${field}" ${attrs}>${avatar(p)}<span class="share-name">${esc(principalLabel(p))}</span>${on ? `<span class="share-check">${ic('check')}</span>` : ''}</button>`;
  }).join('') || `<p class="share-suggest-empty">${phrase`No results found`}</p>`;
  const chips = selected.map(p => `<span class="share-chip">${esc(principalLabel(p))}<button type="button" data-a="gvPpRemove" data-field="${field}" data-key="${esc(principalKey(p))}" aria-label="${phrase`Remove ${esc(principalLabel(p))}`}">${ic('close')}</button></span>`).join('');
  return `<div class="form-field gv-principals" data-picker="${field}"><span class="gv-label" id="gv-pp-${field}">${esc(label)}</span><div class="share-add"><div class="share-combo active${picker.open ? ' open' : ''}">${chips}<input name="${field}" data-a="gvPpOpen" data-field="${field}" data-in="gvPpQuery" data-focus="gv-pp-${field}" value="${esc(picker.query || '')}" placeholder="${selected.length ? '' : phrase('Search users, groups or service principals')}" autocomplete="off" role="combobox" aria-expanded="${!!picker.open}" aria-labelledby="gv-pp-${field}"><button type="button" class="share-combo-chevron" tabindex="-1" data-a="gvPpToggle" data-field="${field}" aria-label="${phrase`Show suggestions`}">${ic('chevron')}</button></div></div>${picker.open ? `<div class="share-suggest" role="listbox" aria-label="${phrase`Suggested choices`}"><div class="share-suggest-heading">${q ? phrase('Results') : phrase('Suggested choices')}</div>${list}${picker.truncated ? `<p class="share-suggest-empty">${phrase`Type to narrow the list`}</p>` : ''}</div>` : ''}${hint ? `<p class="catalog-form-help">${esc(hint)}</p>` : ''}</div>`;
}
