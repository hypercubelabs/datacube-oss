// Destination choice and sending for the notification sections of alerts and jobs.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {notificationsApi} from '../services/notifications-api.js';
import {setNotifyLoader} from '../components/notify-panel.js';

let controller;
setNotifyLoader((kind, id) => { void loadNotify(kind, id); });
const state = () => S.ui.notify;
const message = error => error?.status === 403 ? phrase('You do not have permission to use notification destinations.') : error.message;
export async function loadNotify(kind, id, {force = false} = {}) {
  const n = state();
  if (!id || (!force && n && n.kind === kind && n.id === id && n.status !== 'error')) return;
  controller?.abort();
  const mine = controller = new AbortController();
  const saved = n && n.kind === kind && n.id === id ? n.selected : '';
  S.ui.notify = {kind, id, status: 'loading', destinations: [], selected: saved, delivery: null, sending: false, error: null};
  try {
    // Destinations the person can use (Can use), for any member, as in the reference product (R3G; GET /v1/notification-destinations?usable=true).
    const items = await notificationsApi.usable(mine.signal);
    if (mine.signal.aborted) return;
    Object.assign(S.ui.notify, {status: 'ready', destinations: items});
    if (!items.some(item => item.id === S.ui.notify.selected)) S.ui.notify.selected = '';
  } catch (error) {
    if (mine.signal.aborted) return;
    Object.assign(S.ui.notify, {status: 'error', error: message(error)});
  }
  render();
}
export const NA = {
  notifyClear() { const n = state(); if (n && !n.sending) { n.selected = ''; n.delivery = null; render(); } },
  notifyReload() { const n = state(); return n && loadNotify(n.kind, n.id, {force: true}); },
  async notifySend() {
    const n = state(); if (!n || n.sending || !n.selected) return;
    Object.assign(n, {sending: true, error: null, delivery: null}); render();
    try {
      let delivery = await notificationsApi.send(n.selected, n.kind, n.id);
      n.delivery = delivery; render();
      delivery = await notificationsApi.follow(delivery, step => { n.delivery = step; render(); });
      n.delivery = delivery;
      toast(delivery.state === 'delivered' ? phrase('Notification delivered') : phrase('The notification was not delivered'), delivery.state !== 'delivered');
    } catch (error) { n.error = message(error); }
    n.sending = false; render();
  },
};
export const NI = {
  notifyPick(el) { const n = state(); if (!n) return; n.selected = el.value; n.delivery = null; n.error = null; render(); },
};
