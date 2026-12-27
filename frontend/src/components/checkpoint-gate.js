// The checkpoint gate: before protected data is shown or exported, ask for a justification and record it on the server.
// Self-contained dialog (plain DOM, no re-render of the app) so any loader can wait it. The server still refuses without a valid justification.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {checkpointsApi, checkpointError, CHECKPOINT_TEXT as T} from '../services/checkpoints-api.js';

function field(req) {
  if (req.promptType === 'reasons') {
    return `<label class="form-field">${esc(T.reasonLabel)}<select name="reason" required><option value="" disabled selected>${phrase`Choose a reason`}</option>${req.reasons.map(r => `<option>${esc(r)}</option>`).join('')}</select></label><label class="form-field">${esc(T.noteLabel)}<textarea name="text" maxlength="1000" rows="3"></textarea></label>`;
  }
  return `<label class="form-field">${esc(T.textLabel)}<textarea name="text" required minlength="10" maxlength="1000" rows="4" placeholder="${esc(T.textHint)}"></textarea></label>`;
}

function ask(kind, id, action, req) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap'; wrap.dataset.modalRoot = '';
    wrap.innerHTML = `<section class="modal checkpoint-dialog" role="dialog" aria-modal="true" aria-labelledby="ckp-title"><header><h2 id="ckp-title">${esc(T.title[action])}</h2></header><form><p class="ingestion-help">${esc(T.intro[action])}</p>${field(req)}<p class="ingestion-help">${esc(T.validity(req.validityMinutes))}</p><p class="form-error" role="alert" hidden></p><footer><button type="button" class="btn" data-ckp="cancel">${esc(T.cancel)}</button><button type="submit" class="btn primary">${esc(T.submit)}</button></footer></form></section>`;
    const previous = document.activeElement;
    const close = value => { wrap.remove(); previous?.focus?.(); resolve(value); };
    const form = wrap.querySelector('form'), error = wrap.querySelector('.form-error');
    wrap.querySelector('[data-ckp="cancel"]').addEventListener('click', () => close(false));
    wrap.addEventListener('keydown', event => { if (event.key === 'Escape') close(false); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(form), submit = form.querySelector('[type="submit"]');
      submit.disabled = true; error.hidden = true;
      try {
        const text = String(data.get('text') || '').trim(), reason = String(data.get('reason') || '');
        await checkpointsApi.justify({kind, id, action, ...(text ? {text} : {}), ...(reason ? {reason} : {})});
        close(true);
      } catch (e) { error.textContent = checkpointError(e); error.hidden = false; submit.disabled = false; }
    });
    document.body.appendChild(wrap);
    wrap.querySelector('select,textarea').focus();
  });
}

/**
 * * Solves true when the person may go on: no checkpoint applications, a justification is valid, or they just gave
 * one. Solves false when they cancel. When the requirement cannot be read (not found, offline, demo), it solves true and the server decides.
 */
export async function checkpointGate(kind, id, action = 'view') {
  let req;
  try { req = await checkpointsApi.requirement(kind, id, action); } catch { return true; }
  if (!req?.required) return true;
  if (!req.satisfied && !(await ask(kind, id, action, req))) return false;
  if (action === 'export') { try { await checkpointsApi.access({kind, id, action}); } catch { return false; } }
  return true;
}
