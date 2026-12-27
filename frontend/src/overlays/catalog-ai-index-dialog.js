// Create > AI Search index (CAT-15): a Delta Sync index over this table with a Triggered sync. Pure renderer;
// actions/catalog-ai-index.js owns the state. Same modal frame and fields as the other Catalog dialogs.
import {standardModal} from '../components/modal-standard.js';
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {isKeyColumn, isTextColumn} from '../services/ai-search-index.js';

const select = (o, label, field, items, value, empty) => `<label class="form-field">${esc(label)}<select name="${field}" aria-label="${esc(label.replace('*', ''))}" data-in="catalogAiIndexField" data-field="${field}" ${o.saving ? 'disabled' : ''}><option value="">${esc(empty)}</option>${items.map(item => `<option value="${esc(item.id ?? item.name)}" ${(item.id ?? item.name) === value ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>`;
const footer = (o, disabled) => `${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="catalogCloseCreate" ${o.saving ? 'disabled' : ''}>${esc(t('aiIndex.cancel'))}</button><button class="btn primary" type="submit" ${o.saving || disabled ? 'disabled' : ''} ${o.saving ? 'aria-busy="true"' : ''}>${o.saving ? spinner() : ''}${esc(t(o.saving ? 'aiIndex.creating' : 'aiIndex.create'))}</button></footer>`;
const frame = (o, body) => standardModal({id: 'catalog-dialog-title', title: t('aiIndex.title'), body, className: 'catalog-create-dialog catalog-ai-index', closeAction: 'catalogCloseCreate', closeDisabled: !!o.saving});

export function aiIndexDialog(o) {
  if (o.status === 'loading') return frame(o, `<p class="catalog-form-help" role="status">${esc(t('aiIndex.loading'))}</p>`);
  const cols = o.table.columns || [], keys = cols.filter(isKeyColumn), texts = cols.filter(isTextColumn);
  const extras = cols.filter(c => c.name !== o.primaryKey && c.name !== o.textColumn);
  const ready = o.endpointId && o.name.trim() && o.primaryKey && o.textColumn;
  return frame(o, `<form data-submit="catalogAiIndexSave"><p class="catalog-form-help">${esc(t('aiIndex.source'))} <strong>${esc(o.table.fullName)}</strong>. ${esc(t('aiIndex.sourceHelp'))}</p>
   ${select(o, t('aiIndex.endpoint'), 'endpointId', o.endpoints, o.endpointId, t(o.endpoints.length ? 'aiIndex.pickEndpoint' : 'aiIndex.noEndpoints'))}
   <label class="form-field">${esc(t('aiIndex.name'))}<input name="name" required maxlength="160" aria-label="${esc(t('aiIndex.nameLabel'))}" data-in="catalogAiIndexField" data-field="name" value="${esc(o.name)}" autocomplete="off" ${o.saving ? 'disabled' : ''}></label>
   ${select(o, t('aiIndex.primaryKey'), 'primaryKey', keys, o.primaryKey, t('aiIndex.pickColumn'))}
   ${select(o, t('aiIndex.textColumn'), 'textColumn', texts, o.textColumn, t(texts.length ? 'aiIndex.pickColumn' : 'aiIndex.noText'))}
   <fieldset ${o.saving ? 'disabled' : ''}><legend>${esc(t('aiIndex.returned'))}</legend>${extras.length ? extras.map(c => `<label class="catalog-choice"><input type="checkbox" data-in="catalogAiIndexColumn" data-id="${esc(c.name)}" ${o.columns.includes(c.name) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('') : `<p class="catalog-form-help">${esc(t('aiIndex.noOthers'))}</p>`}</fieldset>
   <p class="catalog-form-help">${esc(t('aiIndex.syncHelp'))}</p>${footer(o, !ready)}</form>`);
}

// Delete: the same confirmation as the other Catalog objects; the index leaves its endpoints first, then is deleted.
export function aiIndexDeleteDialog(o) {
  const named = o.endpoints?.length ? `<p>${esc(t('aiIndex.deleteDetach', {endpoints: o.endpoints.map(endpoint => endpoint.name).join(', ')}))}</p>` : '';
  return standardModal({id: 'catalog-dialog-title', title: t('aiIndex.deleteTitle'), className: 'catalog-create-dialog', closeAction: 'catalogCloseCreate', closeDisabled: !!o.saving,
    body: `<form data-submit="catalogAiIndexDeleteSave"><p>${esc(t('aiIndex.deleteBody', {name: o.name}))}</p>${named}${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="catalogCloseCreate" ${o.saving ? 'disabled' : ''}>${esc(t('aiIndex.cancel'))}</button><button class="btn primary danger" type="submit" ${o.saving ? 'disabled aria-busy="true"' : ''}>${o.saving ? spinner() : ''}${esc(t(o.saving ? 'aiIndex.deleting' : 'aiIndex.delete'))}</button></footer></form>`});
}
