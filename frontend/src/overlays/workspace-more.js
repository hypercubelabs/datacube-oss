// Dialogs of the Workspace second round: Clone (6 piece) and Import (7 part). Their state lives in core/workspace-dialog-state.js.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {dialogState, ACCEPTED_FORMATS} from '../core/workspace-dialog-state.js';
import {workspaceState} from '../actions/workspace.js';
import {displayName} from '../services/workspace-api.js';
import '../styles/components/workspace-dialogs.css';

const frame = (title, body, id = 'ws-dialog-title') => `<div class="modal-wrap" data-modal-root><section class="modal ws-dialog" role="dialog" aria-modal="true" aria-labelledby="${id}"><header><h2 id="${id}">${esc(title)}</h2><button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${ic('close')}</button></header>${body}</section></div>`;
const folderPath = id => { const folder = workspaceState().rows.get(id); return folder ? (folder.path || displayName(folder)) : ''; };

function cloneDialog() {
  const c = dialogState.clone;
  if (!c) return `<p role="alert">${phrase`This item is unavailable.`}</p>`;
  const notebook = c.target.kind === 'notebook';
  return frame(phrase`Clone "${c.target.name}"`, `<form data-submit="workspaceCloneForm" class="ws-dialog-form">
<label class="form-field">${phrase`New name`}*<input id="clone-name" name="name" maxlength="256" autocomplete="off" data-in="cloneName" value="${esc(c.name)}" ${c.saving ? 'disabled' : ''}></label>
<div class="form-field"><span id="clone-to-label">${phrase`Clone to`}</span><div class="ws-dialog-row"><input readonly aria-labelledby="clone-to-label" value="${esc(folderPath(c.dest))}"><button class="btn" type="button" data-a="cloneBrowse" ${c.saving ? 'disabled' : ''}>${phrase`Browse`}</button></div></div>
${notebook ? `<label class="ws-dialog-check"><input type="checkbox" name="includeOutputs" data-in="cloneOutputs" ${c.includeOutputs ? 'checked' : ''} ${c.saving ? 'disabled' : ''}> ${phrase`Include outputs`}</label>` : ''}
${c.error ? `<div class="form-error" role="alert" data-clone-error>${esc(c.error)}</div>` : ''}
<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn primary" type="submit" data-clone-submit ${c.saving || !c.name.trim() ? 'disabled' : ''}>${c.saving ? phrase('Cloning...') : phrase('Clone')}</button></footer></form>`, 'ws-clone-title');
}

function importDialog() {
  const i = dialogState.import;
  if (!i) return `<p role="alert">${phrase`This folder is unavailable.`}</p>`;
  const url = i.mode === 'url', ready = !i.saving && (url ? !!i.url.trim() : !!i.file);
  const source = url
    ? `<label class="form-field">URL<input type="url" name="url" autocomplete="off" maxlength="4096" data-in="importUrl" value="${esc(i.url)}" ${i.saving ? 'disabled' : ''}></label><p class="ws-dialog-hint">${phrase`Accepted formats: ${ACCEPTED_FORMATS}`}</p>`
    : `<div class="ws-import-drop" data-import-drop data-over="false">${i.file ? `<span class="ws-import-file">${ic('Notebook')}<span>${esc(i.file.name)}</span><button type="button" class="icon-btn" data-a="importRemoveFile" aria-label="${phrase`Remove file`}" ${i.saving ? 'disabled' : ''}>${ic('close')}</button></span>` : `<span>${phrase`Drop one file here, or`} <button type="button" class="text-link" data-a="importBrowse" ${i.saving ? 'disabled' : ''}>${phrase`browse`}</button></span>`}<input type="file" class="sr-only" tabindex="-1" aria-label="${phrase`Choose a file to import`}" accept=".dbc,.scala,.py,.sql,.r,.ipynb,.rmd,.html,.zip" data-import-file data-in="importFile"></div>`;
  return frame(phrase('Import'), `<form data-submit="workspaceImportForm" class="ws-dialog-form">
<fieldset class="ws-import-from"><legend>${phrase`Import from:`}</legend><label><input type="radio" name="mode" value="file" data-in="importMode" ${url ? '' : 'checked'} ${i.saving ? 'disabled' : ''}> ${phrase`File`}</label><label><input type="radio" name="mode" value="url" data-in="importMode" ${url ? 'checked' : ''} ${i.saving ? 'disabled' : ''}> URL</label></fieldset>
<p class="ws-dialog-target">${phrase`Target folder:`} <b>${esc(i.folderPath)}</b></p>
${source}
${i.error ? `<div class="form-error" role="alert" data-import-error>${esc(i.error)}</div>` : ''}
<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Close`}</button><button class="btn primary" type="submit" data-import-submit ${ready ? '' : 'disabled'}>${i.saving ? phrase('Importing...') : phrase('Import')}</button></footer></form>`, 'ws-import-title');
}

export const workspaceMoreDialog = operation => operation === 'clone' ? cloneDialog() : operation === 'import' ? importDialog() : null;
