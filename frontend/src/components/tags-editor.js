import {phrase} from '../core/i18n.js';
import {catalogCache,catalogScope} from '../core/catalog-cache.js';
// Tags of any object, one piece for every screen (Catalog, Workspace "<Type> details" panel, Jobs...).
//   tagsSection({kind, id, name, readOnly, heading}) -> HTML of the Tags section; it loads itself (GET /v1/tags/{kind}/{id}).
//   tagsDialog(overlay) -> HTML of the "Assign tags for <name>" dialog (overlay type "tagsEditor", opened by the action tagsOpen).
// Actions (tagsOpen, tagsAddRow, tagsRemoveRow, tagsDraft, tagsSave, tagsClose, tagsRetry) live in actions/tags-editor.js and are
// registered with the Catalog actions. Mount a section with the buttons' data-kind / data-id / data-name; nothing else is needed.
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {render} from '../shell/render.js';
import {tagsApi, TAG_LIMITS} from '../services/tags-api.js';
import {lock, wrench} from './governance-icons.js';

const cache = catalogCache();
export const tagKey = (kind, id) => `${kind}:${id}`;
export const tagsCache = {
  get: (kind, id) => cache.get(tagKey(kind, id)),
  set: (kind, id, value) => cache.set(tagKey(kind, id), value),
  drop: (kind, id) => cache.delete(tagKey(kind, id)),
};
// Called after tags were saved, so a screen that shows a copy of them can reload it.
export const tagsListeners = new Set();
// `system.*` (certification) has its own screen; the other system tags (`class.*` of Data Classification, `ai.*`) appear as in the reference, with the wrench.
export const visibleTags = tags => (tags || []).filter(tag => !(tag.system && tag.key.startsWith('system.')));

export async function loadTags(kind, id) {
  const scope=catalogScope(),entry = {status: 'loading', tags: [], error: null};
  cache.set(tagKey(kind, id), entry);
  try {const value=await tagsApi.get(kind,id);if(scope!==catalogScope()||cache.get(tagKey(kind,id))!==entry)return;Object.assign(entry,value,{status:'ready'});}
  catch (error) {if(scope!==catalogScope()||cache.get(tagKey(kind,id))!==entry)return;Object.assign(entry,{status:'error',tags:[],error:error.message});}
  render();
}
// The one tag chip of the product. A system tag shows the wrench and, for the classes of Data Classification (class.email_address), the name without the prefix
// ("email_address"), as the reference product does; a governed tag shows the padlock. chipInner is the content; chip wraps it in a list item and DC wraps it in its own span.
export const tagLabel = tag => tag.system && String(tag.key).startsWith('class.') ? String(tag.key).slice(6) : String(tag.key);
export const chipInner = tag => `${tag.governed ? (tag.system ? wrench : lock) : ''}${esc(tagLabel(tag))}${tag.value ? ` : ${esc(tag.value)}` : ''}`;
export const chip = tag => `<li class="${tag.governed ? 'tags-governed' : ''}">${chipInner(tag)}</li>`;

export function tagsSection({kind, id, name = '', readOnly = false, heading = true}) {
  if (!kind || !id) return '';
  let entry = cache.get(tagKey(kind, id));
  if (!entry) { entry = {status: 'loading', tags: [], error: null}; cache.set(tagKey(kind, id), entry); queueMicrotask(() => loadTags(kind, id)); }
  const attrs = `data-kind="${esc(kind)}" data-id="${esc(id)}" data-name="${esc(name || id)}"`, tags = visibleTags(entry.tags);
  let body;
  if (entry.status === 'loading') body = `<p class="catalog-form-help" role="status">${phrase`Loading tags…`}</p>`;
  else if (entry.status === 'error') body = `<p class="form-error" role="alert">${esc(entry.error)}</p><button class="text-link" data-a="tagsRetry" ${attrs}>${phrase`Try again`}</button>`;
  else body = `${tags.length ? `<ul class="catalog-table-tags tags-list">${tags.map(chip).join('')}</ul>` : ''}${readOnly ? '' : `<button class="btn catalog-mini-btn" data-a="tagsOpen" ${attrs} aria-label="${phrase`${tags.length ? phrase('Edit') : phrase('Add')} tags`}${kind === 'column' ? ' on ' + esc(name) : ''}">${tags.length ? ic('Edit') + phrase(' Edit tags') : phrase('Add tags')}</button>`}`;
  return `<section class="tags-section" data-tags="${esc(tagKey(kind, id))}">${heading ? '<h3>Tags</h3>' : ''}${body}</section>`;
}

const GOVERNED = '#/catalog?govern=tags';
const infoIcon = `<span class="gv-info" title="${phrase`System tags are created and managed by the platform`}" aria-label="${phrase`System tags are created and managed by the platform`}">ⓘ</span>`;
// The lists of the key box: governed keys first (padlock; system keys with a wrench only when "Include system tags" is on), then the other keys.
export function tagChoices(o, text) {
  const q = String(text || '').trim().toLowerCase(), has = item => !q || item.key.toLowerCase().includes(q);
  const governed = (o.governed || []).filter(item => (o.includeSystem || !item.system) && has(item)), other = (o.keys || []).filter(item => !(o.governed || []).some(g => g.key === item.key) && has(item));
  return {governed, other, exact: [...(o.governed || []), ...(o.keys || [])].some(item => item.key === text)};
}
const governedOf = (o, key) => (o.governed || []).find(item => item.key === key);
function keyBox(o, row, index) {
  const open = o.combo?.index === index && o.combo.field === 'key', gov = governedOf(o, row.key), choices = open ? tagChoices(o, row.key) : null;
  const item = (entry, icon) => `<button type="button" role="option" class="tags-option" data-a="tagsPick" data-field="key" data-index="${index}" data-value="${esc(entry.key)}">${icon}<span>${esc(entry.key)}</span></button>`;
  const panel = open ? `<div class="tags-combo-panel" role="listbox" aria-label="${phrase`Keys`}">${choices.governed.length ? `<div class="tags-section-head">${phrase`Governed`}</div>${choices.governed.map(e => item(e, e.system ? wrench : lock)).join('')}` : ''}${choices.other.length ? `<div class="tags-section-head">${phrase`Other`}</div>${choices.other.map(e => item(e, '')).join('')}` : ''}${row.key.trim() && !choices.exact ? `<button type="button" role="option" class="tags-option tags-create" data-a="tagsPick" data-field="key" data-index="${index}" data-value="${esc(row.key)}">+ ${phrase`Create new tag ${esc(row.key)}`}</button>` : ''}${!choices.governed.length && !choices.other.length && !row.key.trim() ? `<p class="share-suggest-empty">${phrase`No tags yet`}</p>` : ''}<label class="catalog-choice tags-system"><input type="checkbox" role="switch" data-in="tagsSystemToggle" ${o.includeSystem ? 'checked' : ''}> ${phrase`Include system tags ${infoIcon}`}</label></div>` : '';
  return `<div class="tags-combo"><input name="key" aria-label="${phrase`Key ${index + 1}`}" role="combobox" aria-expanded="${open}" maxlength="${TAG_LIMITS.length}" data-in="tagsDraft" data-a="tagsComboOpen" data-field="key" data-index="${index}" data-focus="tags-key-${index}" value="${esc(row.key)}" autocomplete="off">${gov ? `<span class="tags-row-lock">${gov.system ? wrench : lock}</span>` : ''}${panel}</div>`;
}
function valueBox(o, row, index) {
  const gov = governedOf(o, row.key), listed = gov?.values?.length > 0, open = o.combo?.index === index && o.combo.field === 'value';
  if (!listed) return `<input name="value" aria-label="${phrase`Value ${index + 1}`}" list="tags-values-${index}" maxlength="${TAG_LIMITS.length}" data-in="tagsDraft" data-index="${index}" value="${esc(row.value)}" autocomplete="off"><datalist id="tags-values-${index}">${((o.keys || []).find(item => item.key === row.key)?.values || gov?.values || []).map(value => `<option value="${esc(value)}"></option>`).join('')}</datalist>`;
  // A governed key with allowed values: the value is only picked from the list, never typed.
  const text = row.valueText ?? row.value, q = String(text).toLowerCase(), values = gov.values.filter(v => !q || v.toLowerCase().includes(q) || v === row.value);
  const panel = open ? `<div class="tags-combo-panel" role="listbox" aria-label="${phrase`Values`}">${(q && !gov.values.some(v => v.toLowerCase().includes(q))) ? `<p class="share-suggest-empty">${phrase`No results found`}</p>` : values.map(v => `<button type="button" role="option" class="tags-option" aria-selected="${v === row.value}" data-a="tagsPick" data-field="value" data-index="${index}" data-value="${esc(v)}">${esc(v)}</button>`).join('')}</div>` : '';
  return `<div class="tags-combo"><input name="value" aria-label="${phrase`Value ${index + 1}`}" role="combobox" aria-expanded="${open}" maxlength="${TAG_LIMITS.length}" data-in="tagsDraft" data-a="tagsComboOpen" data-field="value" data-index="${index}" data-focus="tags-value-${index}" value="${esc(text)}" autocomplete="off">${panel}</div>`;
}
// o: {name, draft:[{key,value,valueText?}], keys:[{key, values}], governed:[{key, values, system}], includeSystem, combo:{index, field}|null, status, saving, error}
export function tagsDialog(o) {
  const rows = o.draft || [];
  const body = o.status === 'loading' ? `<p class="catalog-form-help" role="status">${phrase`Loading tags…`}</p>` : `<p class="tags-governed-note">${phrase`Governed tags follow rules enforced by tag policies.`} <a href="${GOVERNED}">${phrase`Create and manage governed tags`}</a> <span aria-hidden="true">↗</span></p>
   <div class="tags-rows" role="group" aria-label="${phrase`Tags`}"><div class="tags-row tags-head"><span>${phrase`Key`}*</span><span>${phrase`Value`}</span><span></span></div>${rows.map((row, index) => `<div class="tags-row">${keyBox(o, row, index)}${valueBox(o, row, index)}<button type="button" class="icon-btn" data-a="tagsRemoveRow" data-index="${index}" aria-label="${phrase`Remove tag ${index + 1}`}">${ic('close')}</button></div>`).join('')}</div>
   <div class="tags-add"><button type="button" class="text-link" data-a="tagsAddRow" ${rows.length >= TAG_LIMITS.perObject ? 'disabled' : ''}>${phrase`Add tag`}</button></div>`;
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog tags-dialog" role="dialog" aria-modal="true" aria-labelledby="tags-dialog-title"><header><h2 id="tags-dialog-title">${phrase`Assign tags for ${esc(o.name)}`}</h2><button type="button" class="icon-btn" data-a="tagsClose" aria-label="${phrase`Close`}" ${o.saving ? 'disabled' : ''}>×</button></header><form data-submit="tagsSave">${body}${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="tagsClose" ${o.saving ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving || o.status === 'loading' ? 'disabled' : ''}>${o.saving ? phrase('Saving…') : phrase('Save')}</button></footer></form></section></div>`;
}
