// Classic "Permission Settings for: <name>" dialog of an object of the Workspace (job, pipeline): NAME / PERMISSION list, a principal search
// with a level and Add, Cancel and Save. Same markup and styles as the Serverless compute dialog. Pure renderer; src/actions/object-permissions.js owns the state.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {skeleton} from '../shell/skeletons.js';

const person = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="none" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="8" cy="5" r="2.75" stroke="currentColor" stroke-width="1.5"/><path stroke="currentColor" stroke-width="1.5" d="M2.5 14c.4-2.4 2.6-4 5.5-4s5.1 1.6 5.5 4z"/></svg>';
const levelSelect = (name, value, levels, locked) => `<select name="${name}" aria-label="${phrase`Permission`}" data-in="objPermDraft" data-focus="objperm-${name}" ${locked ? 'disabled' : ''}>${levels.map(([id, label]) => `<option value="${id}" ${id === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;

export function objectPermissionsDialog({kind = '', id = '', name = '', status = 'loading', draft = [], levels = [], error = null, saving = false, dirty = false, canEdit = true, query = '', selected = null, newLevel = '', suggestions = [], searching = false, open = false} = {}) {
  const loading = status === 'loading' || status === 'idle', locked = saving || loading || status === 'error' || canEdit === false;
  const taken = new Set(draft.map(row => row.kind + ':' + row.principalId));
  const choices = suggestions.filter(p => !taken.has(p.kind + ':' + p.id));
  let body;
  if (loading) body = skeleton(phrase('Loading permissions'));
  else if (status === 'error') body = `<p class="compute-permission-unavailable" role="status">${phrase`Permissions could not be loaded.`}${error ? ' ' + esc(error) : ''}</p>`;
  else {
    const rows = draft.map((row, index) => {
      const cell = row.owner ? `<div class="compute-permission-inherited"><span>${phrase`Is Owner`}</span></div>`
        : row.locked ? `<div class="compute-permission-inherited"><span>${esc((levels.find(l => l[0] === row.level) || [0, row.level])[1])}</span>${row.inherited ? `<span>${phrase`inherited`}</span>` : ''}</div>`
        : levelSelect(`level-${index}`, row.level, levels, locked);
      const remove = row.locked ? '' : `<button class="compute-permission-remove" type="button" aria-label="${phrase`Remove permission`}" data-a="objPermRemove" data-index="${index}" ${locked ? 'disabled' : ''}>${ic('close')}</button>`;
      return `<div class="compute-permission-row" role="row"><div class="compute-permission-subject" role="cell"><span class="compute-permission-group-icon" aria-hidden="true">${row.kind === 'group' ? ic('users') : person}</span><span>${esc(row.label)}</span></div><div role="cell">${cell}</div><div role="cell">${remove}</div></div>`;
    }).join('');
    const options = searching ? `<p role="status">${phrase`Searching…`}</p>` : choices.length ? choices.map(p => `<button type="button" role="option" aria-selected="${!!selected && selected.id === p.id}" data-a="objPermPick" data-kind="${esc(p.kind)}" data-id="${esc(p.id)}">${esc(p.displayName || p.id)}</button>`).join('') : `<p role="status">${phrase`No matches`}</p>`;
    body = `<p class="sr-only" role="status">${phrase`${draft.length} results found`}</p><div class="compute-permission-table" role="table" aria-label="${phrase`Permissions`}"><div class="compute-permission-table-header" role="row"><span role="columnheader">${phrase`Name`}</span><span role="columnheader">${phrase`Permission`}</span><span role="columnheader"></span></div>${rows}</div><div class="compute-permission-add"><div class="compute-permission-picker"><label class="sr-only" for="objperm-subject">${phrase`Subject Select`}</label><input id="objperm-subject" name="subject" type="search" role="combobox" aria-autocomplete="list" aria-expanded="${open}" aria-label="${phrase`Subject Select`}" placeholder="${phrase`Select user, group or service principal...`}" autocomplete="off" value="${esc(query)}" data-in="objPermQuery" data-focus="objperm-subject" ${locked ? 'disabled' : ''}>${open && !locked ? `<div class="compute-permission-suggest" role="listbox" aria-label="${phrase`Subject Select options`}">${options}</div>` : ''}</div>${levelSelect('level', newLevel || levels[0]?.[0], levels, locked)}<button class="btn primary" type="button" data-a="objPermAdd" ${!selected || locked ? 'disabled' : ''}>${phrase`Add`}</button></div>`;
  }
  return `<div class="modal-wrap compute-permission-wrap" data-modal-root><section class="compute-permission-modal" role="dialog" aria-modal="true" aria-labelledby="objperm-title" data-id="${esc(id)}" data-kind="${esc(kind)}"><header class="compute-permission-header"><h2 id="objperm-title">${phrase`Permission Settings for:`}<span>${esc(name)}</span></h2><button class="compute-permission-close" type="button" aria-label="${phrase`Close`}" data-a="objPermClose" ${saving ? 'disabled' : ''}>${ic('close')}</button></header><form data-submit="objPermSave" aria-busy="${loading || saving}"><div class="compute-permission-body">${error && status !== 'error' ? `<p class="compute-permission-error" role="alert">${esc(error)}</p>` : ''}${body}</div><footer class="compute-permission-footer"><button class="btn" type="button" data-a="objPermClose" ${saving ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${!dirty || locked ? 'disabled' : ''}>${saving ? phrase('Saving…') : phrase('Save')}</button></footer></form></section></div>`;
}
