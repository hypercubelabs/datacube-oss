// Catalog > Clean Rooms dialogs (CAT-08, part 1): create, add asset, change owner and one confirmation (delete, leave, decline, remove asset).
// Pure renderers; actions/catalog-clean-rooms.js owns the state. Same modal frame and fields as the other Catalog dialogs.
import {standardModal} from '../components/modal-standard.js';
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {MAX_COLLABORATORS} from '../services/clean-rooms.js';
import {editorHost} from '../pages/clean-rooms-notebooks.js';

const footer = (o, label, busy, danger = false) => `${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="catalogCloseCreate" ${o.saving ? 'disabled' : ''}>${esc(t('cleanRooms.cancel'))}</button><button class="btn primary${danger ? ' danger' : ''}" type="submit" ${o.saving ? 'disabled aria-busy="true"' : ''}>${o.saving ? spinner() : ''}${esc(o.saving ? busy : label)}</button></footer>`;
const frame = (o, title, body) => standardModal({id: 'catalog-dialog-title', title, body, className: 'catalog-create-dialog clean-rooms-dialog', closeAction: 'catalogCloseCreate', closeDisabled: !!o.saving});
const input = (o, label, field, value, extra = '') => `<label class="form-field">${esc(label)}<input name="${field}" maxlength="256" aria-label="${esc(label.replace('*', '').trim())}" data-in="cleanRoomField" data-field="${field}" value="${esc(value)}" autocomplete="off" ${extra} ${o.saving ? 'disabled' : ''}></label>`;
const select = (o, label, field, items, value, empty, disabled = false) => `<label class="form-field">${esc(label)}<select name="${field}" aria-label="${esc(label)}" data-in="cleanRoomField" data-field="${field}" ${o.saving || disabled ? 'disabled' : ''}><option value="">${esc(empty)}</option>${items.map(name => `<option value="${esc(name)}" ${name === value ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>`;

export function cleanRoomCreateDialog(o) {
  const rows = o.collaborators.map((c, i) => `<div class="clean-rooms-collab"><label class="form-field">${esc(t('cleanRooms.collabIdentifier'))}<input aria-label="${esc(t('cleanRooms.collabIdentifier'))} ${i + 1}" data-in="cleanRoomCollab" data-index="${i}" data-field="sharingIdentifier" value="${esc(c.sharingIdentifier)}" maxlength="80" autocomplete="off" ${o.saving ? 'disabled' : ''}></label>
   <label class="form-field">${esc(t('cleanRooms.collabAlias'))}<input aria-label="${esc(t('cleanRooms.collabAlias'))} ${i + 1}" data-in="cleanRoomCollab" data-index="${i}" data-field="alias" value="${esc(c.alias)}" maxlength="63" autocomplete="off" ${o.saving ? 'disabled' : ''}></label>
   <button class="btn" type="button" data-a="cleanRoomCollabRemove" data-index="${i}" aria-label="${esc(t('cleanRooms.collabRemove'))} ${i + 1}" ${o.saving ? 'disabled' : ''}>${esc(t('cleanRooms.remove'))}</button></div>`).join('');
  return frame(o, t('cleanRooms.createTitle'), `<form data-submit="cleanRoomCreateSave">
   ${input(o, t('cleanRooms.nameLabel') + ' *', 'name', o.name, 'required')}<p class="catalog-form-help">${esc(t('cleanRooms.nameHelp'))}</p>
   ${input(o, t('cleanRooms.yourAlias') + ' *', 'alias', o.alias, 'required')}
   <fieldset ${o.saving ? 'disabled' : ''}><legend>${esc(t('cleanRooms.collaborators'))}</legend><p class="catalog-form-help">${esc(t('cleanRooms.collabHelp', {max: MAX_COLLABORATORS}))}</p>${rows}
    <button class="btn" type="button" data-a="cleanRoomCollabAdd" ${o.collaborators.length >= MAX_COLLABORATORS ? 'disabled' : ''}>${esc(t('cleanRooms.collabAdd'))}</button>
    ${(o.workspaces || []).length ? `<div class="clean-rooms-collab"><label class="form-field">${esc(t('cleanRooms.workspacePick'))}<select name="workspacePick" aria-label="${esc(t('cleanRooms.workspacePick'))}" data-in="cleanRoomField" data-field="workspacePick" ${o.saving ? 'disabled' : ''}><option value="">${esc(t('cleanRooms.workspacePickEmpty'))}</option>${o.workspaces.map(w => `<option value="${esc(w.workspaceId)}" ${w.workspaceId === o.workspacePick ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label>
     <button class="btn" type="button" data-a="cleanRoomWorkspaceAdd" ${o.workspacePick && o.collaborators.length < MAX_COLLABORATORS ? '' : 'disabled'}>${esc(t('cleanRooms.workspaceAdd'))}</button></div><p class="catalog-form-help">${esc(t('cleanRooms.workspaceHelp'))}</p>` : ''}</fieldset>
   ${footer(o, t('cleanRooms.createBtn'), t('cleanRooms.creating'))}</form>`);
}

export function cleanRoomAssetDialog(o) {
  const names = list => list.map(item => item.name);
  return frame(o, t('cleanRooms.addAsset'), `<form data-submit="cleanRoomAssetSave"><p class="catalog-form-help">${esc(t('cleanRooms.assetsHelp'))}</p>
   ${o.loading ? `<p class="catalog-form-help" role="status">${spinner('inline')}${esc(t('cleanRooms.loading'))}</p>` : ''}
   ${select(o, t('cleanRooms.catalog'), 'catalog', names(o.catalogs), o.catalog, t('cleanRooms.pickCatalog'))}
   ${select(o, t('cleanRooms.schema'), 'schema', names(o.schemas), o.schema, t('cleanRooms.pickSchema'), !o.catalog)}
   ${select(o, t('cleanRooms.table'), 'table', names(o.tables), o.table, t('cleanRooms.pickTable'), !o.schema)}
   ${input(o, t('cleanRooms.assetAlias') + ' *', 'alias', o.alias, 'required')}
   <fieldset ${o.saving ? 'disabled' : ''}><legend>${esc(t('cleanRooms.partitionLegend'))}</legend><p class="catalog-form-help">${esc(t('cleanRooms.partitionHelp'))}</p>
    ${input(o, t('cleanRooms.partitionColumn'), 'partitionColumn', o.partitionColumn)}${input(o, t('cleanRooms.partitionValue'), 'partitionValue', o.partitionValue)}</fieldset>
   ${footer(o, t('cleanRooms.add'), t('cleanRooms.adding'))}</form>`);
}

export function cleanRoomNotebookDialog(o) {
  return frame(o, t('cleanRooms.addNotebook'), `<form data-submit="cleanRoomNotebookSave"><p class="catalog-form-help">${esc(t('cleanRooms.notebookDialogHelp'))}</p>
   ${input(o, t('cleanRooms.nameLabel') + ' *', 'name', o.name, 'required')}
   ${select(o, t('cleanRooms.col.language'), 'language', ['sql', 'python'], o.language, t('cleanRooms.pickLanguage'))}
   ${select(o, t('cleanRooms.col.executor'), 'executorAlias', o.options, o.executorAlias, t('cleanRooms.pickExecutor'))}
   <div class="form-field"><span>${esc(t('cleanRooms.code'))} *</span>${editorHost('dialog', 'cleanroom:new:code', t('cleanRooms.code'), o.content)}</div>
   <p class="catalog-form-help">${esc(o.language === 'python' ? t('cleanRooms.pythonHelp') : t('cleanRooms.sqlHelp'))}</p>
   ${footer(o, t('cleanRooms.add'), t('cleanRooms.adding'))}</form>`);
}

export function cleanRoomOwnerDialog(o) {
  return frame(o, t('cleanRooms.changeOwner'), `<form data-submit="cleanRoomOwnerSave"><p>${esc(t('cleanRooms.ownerHelp'))}</p>
   ${select(o, t('cleanRooms.newOwner'), 'ownerAlias', o.options, o.ownerAlias, t('cleanRooms.pickOwner'), !o.options.length)}${o.options.length ? '' : `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.noOwnerChoice'))}</p>`}
   ${footer(o, t('cleanRooms.changeOwnerBtn'), t('cleanRooms.saving'))}</form>`);
}

export function cleanRoomConfirmDialog(o) {
  const k = o.kind, labels = {delete: 'deleteBtn', leave: 'leaveBtn', decline: 'declineBtn', removeAsset: 'removeBtn', removeNotebook: 'deleteNotebookBtn', newVersion: 'newVersionBtn', cancelRun: 'cancelRunBtn'}, busy = {delete: 'deleting', leave: 'leaving', decline: 'leaving', removeAsset: 'removing', removeNotebook: 'deleting', newVersion: 'saving', cancelRun: 'canceling'};
  return frame(o, t('cleanRooms.confirm.' + k + '.title'), `<form data-submit="cleanRoomConfirmSave"><p>${esc(t('cleanRooms.confirm.' + k + '.body', {name: o.name}))}</p>${footer(o, t('cleanRooms.' + labels[k]), t('cleanRooms.' + busy[k]), true)}</form>`);
}
