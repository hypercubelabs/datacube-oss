// Notification destinations and deliveries through the real API.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {destinationBody, deliveryBody, hostOf} from './notifications-bodies.js';
export {destinationBody, deliveryBody};

const etagOf = (result, body) => result.etag || `"${body.revision}"`;
const withEtag = result => ({...result.body, etag: etagOf(result, result.body)});
const base = '/v1/notification-destinations';
const hosts = new Map();
export const hostMemory = {set: (id, host) => host ? hosts.set(id, host) : hosts.delete(id), get: id => hosts.get(id) || ''};
export const notificationsApi = {
  // Settings › Notifications: every destination of the workspace (notification admins only).
  async list(signal, {usable = false} = {}) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 20; page++) {
      const result = await request(base + '?limit=100' + (usable ? '&usable=true' : '') + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), {signal});
      if (!result.body || !Array.isArray(result.body.items)) throw new Error(phrase('The server returned an incompatible destination list.'));
      items.push(...result.body.items.map(item => ({...item, etag: `"${item.revision}"`})));
      cursor = result.body.nextCursor || result.body.page?.nextCursor || null;
      if (!cursor) break;
    }
    return items;
  },
  // The pickers of alerts, jobs, query schedules and dashboard subscriptions: the destinations the person can use (any member), as in the reference product.
  usable(signal) { return this.list(signal, {usable: true}); },
  async get(id, signal) { return withEtag(await request(`${base}/${segment(id)}`, {signal})); },
  async create(form) { const value = withEtag(await change(base, {method: 'POST', body: destinationBody(form)})); hostMemory.set(value.id, hostOf(form)); return value; },
  async update(item, form) { const result = await change(`${base}/${segment(item.id)}`, {method: 'PUT', body: destinationBody(form), etag: item.etag}); hostMemory.set(item.id, hostOf(form)); return withEtag(result); },
  async remove(item) { await change(`${base}/${segment(item.id)}`, {method: 'DELETE', etag: item.etag}); hostMemory.set(item.id, ''); },
  async test(item) { return (await change(`${base}/${segment(item.id)}/test`, {method: 'POST', etag: item.etag})).body; },
  async send(destinationId, kind, id) { return (await change('/v1/notification-deliveries', {method: 'POST', body: deliveryBody(destinationId, kind, id)})).body; },
  async delivery(id, signal) { return (await request(`/v1/notification-deliveries/${segment(id)}`, {signal})).body; },
  // Follows a delivery until it ends (delivered or failed), at most about 40 seconds.
  async follow(delivery, onStep) {
    let value = delivery;
    for (let i = 0; i < 20 && ['queued', 'sending'].includes(value.state); i++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      value = await this.delivery(delivery.id); onStep?.(value);
    }
    return value;
  },
};
export const lastError = delivery => [...(delivery?.attemptLog || [])].reverse().find(item => item.errorCode)?.errorCode || null;
