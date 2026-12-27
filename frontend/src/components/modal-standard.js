// Unique frame of common dialogues. The caller preserves the state, fields and actions;
// body/footer/titleHtml are HTML already escaped by content renderer.
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {t} from '../core/i18n.js';

export function standardModal({id, title, titleHtml, body = '', footer = '', afterBody = '', className = '', closeAction = 'closeOverlay', closeLabel = t('dialogs.close'), closeDisabled = false, busy, error = ''}) {
  const heading = titleHtml ?? esc(title);
  const busyState = busy === undefined ? '' : ` aria-busy="${Boolean(busy)}"`;
  return `<div class="modal-wrap" data-modal-root><section class="modal modal-standard ${esc(className)}" role="dialog" aria-modal="true" aria-labelledby="${esc(id)}"${busyState}><header><h2 id="${esc(id)}">${heading}</h2><button type="button" class="icon-btn" data-a="${esc(closeAction)}" aria-label="${esc(closeLabel)}" ${closeDisabled ? 'disabled' : ''}>${ic('close')}</button></header><div class="modal-body">${error ? `<p class="form-error" role="alert">${esc(error)}</p>` : ''}${body}${footer ? `<footer>${footer}</footer>` : ''}</div>${afterBody}</section></div>`;
}
