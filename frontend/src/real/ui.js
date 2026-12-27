import {phrase} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
export const $ = (selector, parent = document) => parent.querySelector(selector);
export const count = value => value === null || value === undefined ? phrase('Not available') : String(value);
export function table(headers, rows) {
  return `<div class="table-scroll"><table><thead><tr>${headers.map(h => `<th scope="col">${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
export const cells = values => `<tr>${values.map(value => `<td>${escape(value)}</td>`).join('')}</tr>`;
export const detail = (title, value) => `<div class="fact"><dt>${escape(title)}</dt><dd>${escape(value ?? phrase('Not available'))}</dd></div>`;
const friendly = error => {
  if (!error?.status) return error?.message && !/^[a-z_]+$/.test(error.message) ? error.message : phrase('We could not reach Datacube. Check your connection and try again.');
  if (error.status >= 500) return phrase('Datacube is temporarily unavailable. Please try again in a moment.');
  if (error.status === 401) return phrase('Your session has ended. Please sign in again.');
  if (error.status === 403) return phrase('You do not have permission to do this.');
  if (error.status === 429) return phrase('Too many attempts. Please wait a moment and try again.');
  return error.message || phrase('Something went wrong. Please try again.');
};
export function showProblem(error) {
  const box = $('#notice');
  box.className = 'notice error';
  // Message for the person, without technical code: what happened and what to do.
  box.textContent = friendly(error);
  box.hidden = false;
  box.focus();
}
export function notice(text) {
  const box = $('#notice'); box.className = 'notice'; box.textContent = text; box.hidden = false;
}
export async function busy(action) {
  if (document.body.dataset.busy === 'true') return;
  document.body.dataset.busy = 'true';
  const surface = $('#surface');
  // As in the reference: the small hexagon rotates within the clicked button, never at the center of the screen.
  const focus = document.activeElement;
  const trigger = focus?.closest?.('button') || focus?.form?.querySelector('button[type=submit],button:not([type])');
  let indicator = null;
  if (trigger && surface.contains(trigger)) { trigger.insertAdjacentHTML('afterbegin', spinner('inline')); indicator = trigger.firstElementChild; }
  surface.inert = true;
  const disabled = [...document.querySelectorAll('button')].map(element => [element, element.disabled]);
  disabled.forEach(([element]) => { element.disabled = true; });
  $('#notice').hidden = true;
  try { await action(); } catch (error) { showProblem(error); }
  finally {
    indicator?.remove();
    disabled.forEach(([element, previous]) => { if (element.isConnected) element.disabled = previous; });
    document.body.dataset.busy = 'false';
    surface.inert = false;
  }
}
