// Data Classification in the Catalog: the aside block of a catalog Overview, the Details > Advanced row and the "Data Classification" dialog
// (switch, Schemas to scan, schema > Tables/Functions > table > columns tree). The actions live in actions/data-classification.js.
import {esc} from '../core/utils.js';
import {dcConfig} from '../actions/data-classification-config.js';
import {dcIcon, statePill, hint, spin} from './data-classification-parts.js';
import {SCHEMAS_TO_SCAN, canSaveConfig} from '../services/data-classification-api.js';
import {phrase, intlLocale} from '../core/i18n.js';

export const DC_INFO = phrase('Automatically scan tables in this catalog and tag columns that contain sensitive data.');
export const DC_DOCS = 'https://datacube.hypercubelabs.xyz/docs/features/tags-and-classification/';
const learn = `<a class="text-link" href="${DC_DOCS}" target="_blank" rel="noopener noreferrer">${phrase`Learn more`}</a>`;
const attrs = name => `data-id="${esc(name)}"`;

function control(name, {writable = true} = {}) {
  const entry = dcConfig(name), on = entry.config?.enabled === true;
  if (entry.status === 'loading') return {on: false, html: `<span class="catalog-form-help" role="status">${spin} ${phrase`Loading…`}</span>`};
  const failed = entry.status === 'error';
  return {on, failed, html: on
    ? `${statePill(true)} <button class="icon-btn" data-a="dcCatalogOpen" ${attrs(name)} aria-label="${phrase`Edit ${esc(name)} Data Classification settings`}" ${writable ? '' : 'disabled'}>${dcIcon.edit}</button>`
    : `${statePill(false)} <button class="btn catalog-mini-btn" data-a="dcCatalogOpen" ${attrs(name)} aria-label="${phrase`Edit ${esc(name)} Data Classification settings`}" ${writable && !failed ? '' : 'disabled'} ${failed ? `title="${esc(entry.error)}"` : ''}>${phrase`Enable`}</button>`};
}
// Overview, right column of a catalog (after About / Tags / Policies).
export function dcAside(object, infoIcon = '') {
  const {html} = control(object.name, {writable: object.metadataWritable !== false && !object.readOnly});
  return `<section class="dc-aside"><h3>Data Classification ${infoIcon || hint(DC_INFO + phrase(' Learn more'))}</h3><p class="catalog-object-readonly">${html}</p></section>`;
}
// Details > Advanced of a catalog.
export function dcDetailsRow(object) {
  const {on, html} = control(object.name, {writable: object.metadataWritable !== false && !object.readOnly});
  return `<div class="catalog-details-row"><dt>Data Classification</dt><dd>${html}${on ? ` <button class="btn catalog-mini-btn" data-a="dcViewResults" ${attrs(object.name)}>${phrase`View results`}</button>` : ''} <small class="catalog-table-muted">${esc(DC_INFO.replace('this catalog', 'the catalog'))} ${learn}</small></dd></div>`;
}

// ---- dialog -------------------------------------------------------------------------------------------------------
const typeLabel = type => `<small class="catalog-table-muted dc-type">${esc(String(type || '').toLowerCase())}</small>`;
function card(o, s) {
  const lines = [['Catalog', o.catalog], [phrase('Owner'), s.owner || '—'], [phrase('Updated'), s.updatedAt ? new Date(s.updatedAt).toLocaleDateString(intlLocale(), {dateStyle: 'medium'}) : '—']];
  return `<span class="dc-hovercard" role="tooltip"><strong>${esc(s.name)}</strong>${lines.map(([k, v]) => `<span>${k}: ${esc(v)}</span>`).join('')}${s.comment ? `<span>${esc(s.comment)}</span>` : ''}</span>`;
}
function columns(o, table) {
  const entry = o.columns[table.id];
  if (!entry || entry.status === 'loading') return `<li class="dc-tree-note">${spin} ${phrase`Loading columns…`}</li>`;
  if (entry.status === 'error') return `<li class="dc-tree-note form-error">${esc(entry.error)}</li>`;
  return entry.items.map(c => `<li class="dc-tree-leaf"><span class="dc-row">${dcIcon.column}<span>${esc(c.name)}</span>${typeLabel(c.type)}</span></li>`).join('');
}
const caret = (key, label, open) => `<button class="icon-btn dc-caret" data-a="dcNode" data-value="${esc(key)}" aria-expanded="${open}" aria-label="${open ? phrase('Collapse') : phrase('Expand')} ${esc(label)}">${open ? dcIcon.chevronDown : dcIcon.chevronRight}</button>`;
function tables(o, schema) {
  const entry = o.tables[schema.name], open = key => o.expanded.has(key);
  if (!entry || entry.status === 'loading') return `<li class="dc-tree-note">${spin} ${phrase`Loading…`}</li>`;
  if (entry.status === 'error') return `<li class="dc-tree-note form-error">${esc(entry.error)}</li>`;
  const group = (key, label, count, body) => `<li><div class="dc-row">${caret(key, label, open(key))}<span>${label} (${count})</span></div>${open(key) ? `<ul role="group">${body}</ul>` : ''}</li>`;
  const rows = entry.items.map(t => { const k = `t:${t.id}`; return `<li><div class="dc-row">${caret(k, t.name, open(k))}${dcIcon.table}<span>${esc(t.name)}</span></div>${open(k) ? `<ul role="group">${columns(o, t)}</ul>` : ''}</li>`; }).join('');
  return group(`g:${schema.name}:tables`, phrase('Tables'), entry.items.length, rows) + group(`g:${schema.name}:functions`, 'Functions', (entry.functions || []).length, (entry.functions || []).map(f => `<li class="dc-tree-leaf"><span class="dc-row"><span>${esc(f.name)}</span></span></li>`).join(''));
}
function tree(o) {
  if (o.schemaStatus === 'loading') return `<p class="catalog-form-help" role="status">${spin} ${phrase`Loading schemas…`}</p>`;
  if (!o.schemas.length) return `<p class="catalog-form-help">${phrase`This catalog has no schemas to scan.`}</p>`;
  return `<ul class="dc-tree" role="tree" aria-label="${phrase`Schemas to scan`}">${o.schemas.map(s => { const k = `s:${s.name}`, open = o.expanded.has(k);
    return `<li role="treeitem" aria-expanded="${open}"><div class="dc-row dc-row-schema">${caret(k, s.name, open)}<label class="dc-check"><input type="checkbox" data-in="dcSchemaCheck" data-id="${esc(s.name)}" ${o.draft.checked.has(s.name) ? 'checked' : ''} ${o.saving ? 'disabled' : ''} aria-label="${phrase`Scan schema ${esc(s.name)}`}">${dcIcon.schema}<span>${esc(s.name)}</span></label>${card(o, s)}</div>${open ? `<ul role="group">${tables(o, s)}</ul>` : ''}</li>`; }).join('')}</ul>`;
}
export function dcCatalogDialog(o) {
  const d = o.draft, busy = o.saving;
  let body;
  if (o.status === 'loading') body = `<p class="catalog-form-help" role="status">${spin} ${phrase`Loading…`}</p>`;
  else if (o.status === 'error') body = `<p class="form-error" role="alert">${esc(o.error)}</p>`;
  else body = `<div class="dc-card"><div class="dc-card-head"><strong>Data Classification</strong><button type="button" class="dc-switch" role="switch" aria-checked="${d.enabled}" aria-label="Data Classification" data-a="dcDialogEnabled" ${busy ? 'disabled' : ''}><span></span></button></div><p>${dcIcon.sparkle} ${phrase`Automatically detect sensitive data with AI-powered classification. Intelligently scans new or changed data after the first scan, ensuring efficiency while capturing new PII. ${learn} ↗`}</p></div>${d.enabled
    ? `<div class="dc-field"><label for="dc-scope">${phrase`Schemas to scan:`}</label><select id="dc-scope" data-in="dcScope" data-focus="dc-scope" ${busy ? 'disabled' : ''}>${Object.entries(SCHEMAS_TO_SCAN).map(([v, l]) => `<option value="${v}" ${d.scope === v ? 'selected' : ''}>${l}</option>`).join('')}</select><p class="dc-help">${d.scope === 'all' ? phrase('Automatically scans new schemas to catch new sensitive data. Optionally exclude a few schemas.') : phrase('Only scans the schemas you selected. New schemas won\'t be scanned until you include them in the list.')}</p></div>${tree(o)}`
    : `<div class="dc-warning" role="alert">${phrase`Disabling this feature stops Data Classification scans on all tables in this catalog and deletes existing classification settings. This action cannot be undone.`}</div>`}`;
  const disabled = busy || o.status !== 'ready' || !canSaveConfig(d);
  return `<div class="modal-wrap" data-modal-root><section class="modal dc-dialog" role="dialog" aria-modal="true" aria-labelledby="dc-title"><header><h2 id="dc-title">Data Classification</h2><button type="button" class="icon-btn" data-a="dcClose" aria-label="${phrase`Close`}" ${busy ? 'disabled' : ''}>${dcIcon.close}</button></header><div class="dc-dialog-body">${body}</div>${o.saveError ? `<div class="form-error" role="alert">${esc(o.saveError)}</div>` : ''}<footer><button type="button" class="btn primary" data-a="dcCatalogSave" ${disabled ? 'disabled' : ''} ${busy ? 'aria-busy="true"' : ''}>${busy ? phrase('Saving…') : phrase('Save')}</button></footer></section></div>`;
}
