// Platform configuration through the real API (installation administrator only; the server answers 403 to anyone else).
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {setBody, revokeBody, rollbackBody} from './platform-config-bodies.js';

const base = '/v1/platform-config';
const field = value => {
  if (!value || typeof value.key !== 'string' || typeof value.version !== 'number') throw new Error(phrase('The server returned an incompatible configuration.'));
  return value;
};
export const platformConfigApi = {
  async list(signal) {
    const body = (await request(base, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible configuration.'));
    return body.items.map(field);
  },
  async set(item, raw) { return field((await change(`${base}/${segment(item.key)}`, {method: 'PUT', body: setBody(item, raw, item.version)})).body); },
  async revoke(item) { return field((await change(`${base}/${segment(item.key)}/revoke`, {method: 'POST', body: revokeBody(item.version)})).body); },
  async rollback(item, toVersion) { return field((await change(`${base}/${segment(item.key)}/rollback`, {method: 'POST', body: rollbackBody(toVersion, item.version)})).body); },
  async history(key, signal) {
    const body = (await request(`${base}/${segment(key)}/history`, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible history.'));
    return body.items;
  },
};
