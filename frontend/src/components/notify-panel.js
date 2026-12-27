// "Notifications" section of an alert and of a job: choose a destination and send the notification through
// POST /v1/notification-deliveries. Pure renderer; src/actions/notify.js owns the state.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {typeLabel, errorText} from '../services/notifications-bodies.js';
import {lastError, hostMemory} from '../services/notifications-api.js';

let loader = null;
export const setNotifyLoader = fn => { loader = fn; };
export function notifyPanel(n, kind, id) {
  if (id && (!n || n.kind !== kind || n.id !== id) && loader) queueMicrotask(() => loader(kind, id));
  if (!id) return `<p class="notify-note">${phrase`Save it first to choose a notification destination.`}</p>`;
  if (!n || n.kind !== kind || n.id !== id || n.status === 'loading' || n.status === 'idle') return `<p class="notify-note" role="status">${phrase`Loading destinations…`}</p>`;
  if (n.status === 'error') return `<p class="settings-error" role="alert">${esc(n.error)}</p><button type="button" class="btn" data-a="notifyReload">${phrase`Try again`}</button>`;
  if (!n.destinations.length) return `<p class="notify-note">${phrase`No notification destination is available to you. A workspace admin creates them in Settings › Workspace admin › Notifications.`}</p>`;
  const d = n.delivery, code = d ? lastError(d) : null, selected = n.destinations.find(item => item.id === n.selected);
  const result = !d ? '' : d.state === 'delivered' ? `<p class="notify-ok" role="status">${phrase`Notification delivered.`}</p>`
    : d.state === 'failed' ? `<p class="${code === 'destination_denied' ? 'settings-warning' : 'settings-error'}" role="alert">${esc(errorText(code, hostMemory.get(d.destinationId)))}</p>`
    : `<p class="notify-note" role="status">${phrase`Sending…`}</p>`;
  const log = d?.attemptLog?.length ? `<ol class="notify-log" aria-label="${phrase`Delivery attempts`}">${d.attemptLog.map(a => `<li>${phrase`Attempt ${a.number}: ${esc(a.state)}`}${a.errorCode ? ' (' + esc(a.errorCode) + ')' : ''}</li>`).join('')}</ol>` : '';
  const chip = kind === 'alert' && selected ? `<div class="notify-chips"><span class="notify-chip"><span>${esc(selected.name)}</span><button type="button" class="notify-chip-x" data-a="notifyClear" aria-label="${phrase`Remove ${esc(selected.name)}`}"${n.sending ? ' disabled' : ''}>×</button></span></div>` : '';
  return `${chip}<label class="notify-field"><span class="sr-only">${phrase`Notification destination`}</span><select name="destination" aria-label="${phrase`Search to add users or destinations`}" class="alert-notify" data-in="notifyPick"${n.sending ? ' disabled' : ''}><option value="">${kind === 'alert' ? phrase('Search to add users or destinations') : phrase('Select a destination')}</option>${n.destinations.map(item => `<option value="${esc(item.id)}"${item.id === n.selected ? ' selected' : ''}>${esc(item.name)} · ${esc(typeLabel(item.type))}</option>`).join('')}</select></label><button type="button" class="btn" data-a="notifySend" title="${phrase`The destination is used for this send only: saving it in the alert is not available yet`}"${selected && !n.sending ? '' : ' disabled'}>${n.sending ? phrase('Sending…') : phrase('Send notification')}</button>${result}${log}${n.error ? `<p class="settings-error" role="alert">${esc(n.error)}</p>` : ''}`;
}
