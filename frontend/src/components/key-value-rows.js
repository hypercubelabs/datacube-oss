// Key / Value rows shared by every dialog that edits pairs: job parameters, job tags, task parameters, Run now with different settings and Repair run.
// Pure renderer. The three actions are named by the caller; the defaults belong to the job page.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';

export const JOB_ROW_ACTIONS = Object.freeze({add: 'jobDetailAddParameter', remove: 'jobDetailRemoveParameter', input: 'jobDetailParameter'});
const text = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/**
 * rows: [{key|name, value}]. scope tells the action which list the row belongs to.
 * options: disabled, keyLabel/valueLabel (placeholders), addLabel (empty hides the button), actions, keyList (id of a <datalist> of known keys),
 * keyReadonly (a row of the original job parameters keeps its key).
 */
export function keyValueRows(rows, scope, {disabled = false, keyLabel = phrase('Key'), valueLabel = phrase('Value'), addLabel = phrase('Add parameter'), actions = JOB_ROW_ACTIONS, keyList = '', keyReadonly = false} = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const off = disabled ? 'disabled' : '';
  const head = list.length ? `<div class="job-detail-pair job-detail-pair-head" aria-hidden="true"><span>${esc(keyLabel)}</span><span>${esc(valueLabel)}</span><span></span></div>` : '';
  const row = (item, index) => `<div class="job-detail-pair"><label><input class="form-control" name="${scope}Key${index}" aria-label="${esc(keyLabel)} ${index + 1}" value="${esc(text(item?.key ?? item?.name))}" ${keyList ? `list="${esc(keyList)}"` : ''} data-in="${actions.input}" data-scope="${scope}" data-index="${index}" data-field="key" ${keyReadonly && item?.fixed ? 'readonly' : ''} ${off}></label><label><input class="form-control" name="${scope}Value${index}" aria-label="${esc(valueLabel)} ${index + 1}" value="${esc(text(item?.value))}" data-in="${actions.input}" data-scope="${scope}" data-index="${index}" data-field="value" ${off}></label><button type="button" class="icon-btn" data-a="${actions.remove}" data-scope="${scope}" data-index="${index}" aria-label="${phrase`Remove ${index + 1}`}" ${off}>${ic('close')}</button></div>`;
  return `<div class="job-detail-pairs">${head}${list.map(row).join('')}${addLabel ? `<button type="button" class="text-link" data-a="${actions.add}" data-scope="${scope}" ${off}>${esc(addLabel)}</button>` : ''}</div>`;
}
