// Catalog > table > Create > Synced table (CAT-16) and the notice that replaces "Online table". Pure renderers;
// actions/catalog-synced-table.js owns the state. Same modal frame and fields as the other Catalog dialogs.
import {standardModal} from '../components/modal-standard.js';
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';

const frame = (o, title, body) => standardModal({id: 'catalog-dialog-title', title, body, className: 'catalog-create-dialog catalog-synced', closeAction: 'catalogCloseCreate', closeDisabled: !!o.saving});
const text = (o, label, field, value, extra = '') => `<label class="form-field">${esc(label)}<input name="${field}" aria-label="${esc(label)}" data-in="syncedField" data-field="${field}" value="${esc(value)}" autocomplete="off" ${extra}></label>`;

export function syncedDialog(o) {
  if (o.status === 'loading') return frame(o, t('synced.dialogTitle'), `<p class="catalog-form-help" role="status">${esc(t('synced.loadingProjects'))}</p>`);
  const d = o.draft, off = o.saving ? 'disabled' : '', projects = o.projects;
  const project = `<label class="form-field">${esc(t('synced.project'))}<select name="projectId" aria-label="${esc(t('synced.project'))}" data-in="syncedField" data-field="projectId" ${off}><option value="">${esc(t(projects.length ? 'synced.pickProject' : 'synced.noProjects'))}</option>${projects.map(p => `<option value="${esc(p.id)}" ${p.id === d.projectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`;
  const keys = o.columns.length ? o.columns.map(c => `<label class="catalog-choice"><input type="checkbox" data-in="syncedKey" data-id="${esc(c.name)}" ${d.primaryKey.includes(c.name) ? 'checked' : ''}> ${esc(c.name)} <small>${esc(c.type || '')}</small></label>`).join('') : `<p class="catalog-form-help">${esc(t('synced.noColumns'))}</p>`;
  const mode = `<fieldset ${off}><legend>${esc(t('synced.syncMode'))}</legend>
   <label class="catalog-choice"><input type="radio" name="mode" value="SNAPSHOT" checked> ${esc(t('synced.snapshot'))}</label>
   <label class="catalog-choice"><input type="radio" name="mode" value="TRIGGERED" disabled aria-disabled="true"> ${esc(t('synced.triggered'))} <small>${esc(t('synced.comingLater'))}</small></label>
   <label class="catalog-choice"><input type="radio" name="mode" value="CONTINUOUS" disabled aria-disabled="true"> ${esc(t('synced.continuous'))} <small>${esc(t('synced.comingLater'))}</small></label></fieldset>`;
  const errors = o.errors?.length ? `<div class="form-error" role="alert"><ul>${o.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '';
  const server = o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : '';
  const foot = `${errors}${server}<footer><button class="btn" type="button" data-a="catalogCloseCreate" ${off}>${esc(t('synced.cancel'))}</button><button class="btn primary" type="submit" ${o.saving || !projects.length ? 'disabled' : ''} ${o.saving ? 'aria-busy="true"' : ''}>${o.saving ? spinner() : ''}${esc(t(o.saving ? 'synced.creating' : 'synced.create'))}</button></footer>`;
  return frame(o, t('synced.dialogTitle'), `<form data-submit="syncedSave" novalidate><p class="catalog-form-help">${esc(t('synced.source'))}: <strong>${esc(o.sourceName)}</strong>. ${esc(t('synced.help'))}</p>
   ${project}${text(o, t('synced.branch'), 'branch', d.branch, off)}
   ${text(o, t('synced.destSchema'), 'schema', d.source.schema, 'disabled readonly')}${text(o, t('synced.destName'), 'name', d.source.table, 'disabled readonly')}
   <p class="catalog-form-help">${esc(t('synced.destHelp'))}</p>
   <fieldset ${off}><legend>${esc(t('synced.primaryKey'))}</legend>${keys}</fieldset>${mode}${foot}</form>`);
}

export function onlineNoticeDialog(o) {
  return frame(o, t('synced.onlineTitle'), `<p class="catalog-form-help">${esc(t('synced.onlineBody'))}</p><footer><button class="btn" type="button" data-a="catalogCloseCreate">${esc(t('synced.close'))}</button><button class="btn primary" type="button" data-a="syncedOpenFromNotice">${esc(t('synced.openSynced'))}</button></footer>`);
}
