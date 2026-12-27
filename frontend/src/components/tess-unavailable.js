// What Tess shows when it cannot answer, and what a Tess button looks like when Tess is off. The model is set in
// Settings > Workspace admin > Advanced: an admin gets a link there, everyone else is told to ask an admin.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {UNAVAILABLE, PROVIDER_FAILED, MISCONFIGURED} from '../services/tess-api.js';
import {tessStatus} from '../services/tess-status.js';
import {sessionInfo} from '../core/session-info.js';
import {tessCube} from '../core/brand.js';

export const TESS_SETTINGS = '#/settings?section=workspace-tess';
export const ADMIN_TEXT = phrase('Tess is not set up in this installation.');
export const isUnavailable = text => text === UNAVAILABLE;
const link = `<a href="${TESS_SETTINGS}">${phrase`Settings › Workspace admin › Tess`}</a>`;
// The text of a Tess message as HTML: the setup sentences change by who reads them; any other text is only escaped.
export function tessMessage(text) {
  const admin = sessionInfo.isAdmin();
  if (text === UNAVAILABLE) return admin ? phrase`${esc(ADMIN_TEXT)} Choose its model in ${link}.` : esc(UNAVAILABLE);
  if (text === MISCONFIGURED) return admin ? phrase`${esc(MISCONFIGURED)} Check it with Test connection in ${link}.` : phrase`${esc(MISCONFIGURED)} Ask a workspace admin to check it.`;
  if (text === PROVIDER_FAILED && admin) return phrase`${esc(PROVIDER_FAILED)} If it keeps failing, check the connection in ${link}.`;
  return esc(text).split(String.fromCharCode(10)).join('<br>');
}
// The tip of a Tess button while Tess is off (plain text, for a title).
export const offTip = () => sessionInfo.isAdmin() ? phrase('Tess is turned off. Turn it on in Settings › Workspace admin › Tess.') : phrase('Tess is turned off. Ask a workspace admin to turn it on in Settings › Workspace admin › Tess.');
// Attributes for a Tess button: disabled with the tip while Tess is off, otherwise `title` (if any) and nothing else.
export function tessAttrs({disabled = false, title = ''} = {}) {
  if (tessStatus.isOff()) return ` disabled aria-disabled="true" title="${esc(offTip())}"`;
  return `${disabled ? ' disabled' : ''}${title ? ` title="${esc(title)}"` : ''}`;
}
// The waiting state: the Tess cube turning (the official "think" motion) and what Tess is doing. `steps` marks each finished step with a check.
export function tessThinking(label, steps = [], done = 0) {
  const list = steps.length ? `<ul class="tess-steps">${steps.map((step, i) => `<li class="${i < done ? 'done' : i === done ? 'now' : ''}"><span aria-hidden="true">${i < done ? '✓' : ''}</span>${esc(step)}</li>`).join('')}</ul>` : '';
  return `<div class="tess-thinking" role="status" aria-live="polite">${tessCube('think', 'tess-think-cube')}<div><span class="tess-thinking-label">${esc(label)}</span>${list}</div></div>`;
}
