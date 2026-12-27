// The marks of a dataset or an object type, shown next to the title (Palantir shows the marking as a lock chip). Loads once, then re-renders.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {cachedMarkings, cachedAppliers, originText} from '../services/markings-api.js';
import {render} from '../shell/render.js';

const lock = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="M4 7V5a4 4 0 1 1 8 0v2h.25c.41 0 .75.34.75.75v6.5c0 .41-.34.75-.75.75h-8.5a.75.75 0 0 1-.75-.75v-6.5c0-.41.34-.75.75-.75H4Zm1.5 0h5V5a2.5 2.5 0 0 0-5 0v2Z" clip-rule="evenodd"/></svg>';
const removeForm = (dataset, m) => `<details class="marking-remove"><summary aria-label="${phrase`Remove ${esc(m.name)}`}" title="${phrase`Remove this marking from the table and everything built from it`}">×</summary><form class="marking-form" data-submit="markingRemove" data-dataset="${esc(dataset)}" data-id="${esc(m.markingId)}"><label class="form-field">${phrase`Why is it safe to remove?`}<input name="reason" required maxlength="500" autocomplete="off"></label><button type="submit" class="btn">${phrase`Remove marking`}</button></form></details>`;
const addMenu = (dataset, options, current) => {
  const free = options.filter(o => !current.some(m => m.markingId === o.id));
  if (!free.length) return '';
  return `<details class="marking-add"><summary class="btn">${phrase`Add marking`}</summary><ul>${free.map(o => `<li><button type="button" class="btn" data-a="markingApply" data-dataset="${esc(dataset)}" data-id="${esc(o.id)}">${esc(o.categoryName)}: ${esc(o.name)}</button></li>`).join('')}</ul></details>`;
};
/** Marks next to the title. For a table, also the controls to add or remove a marking (only when the person holds the Applier or Remover role). */
export function markingBadges(kind, id) {
  if (!id) return '';
  const items = cachedMarkings(kind, id, render), options = kind === 'dataset' ? cachedAppliers(render) : null;
  const current = items || [];
  const pills = current.map(m => `<span class="marking-pill" title="${esc(m.categoryName)}: ${esc(m.name)}. ${esc(originText(m.origin))}.">${lock}<span>${esc(m.name)}</span>${kind === 'dataset' && m.canRemove ? removeForm(id, m) : ''}</span>`).join('');
  const add = kind === 'dataset' && options ? addMenu(id, options, current) : '';
  if (!pills && !add) return '';
  return `<span class="marking-badges" role="group" aria-label="Markings">${pills}${add}</span>`;
}
