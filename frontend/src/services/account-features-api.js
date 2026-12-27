// Feature enablement of account (GET/PUT /v1/account/features). Anyone reads; only Account admin saves (If-Match + Idempotency-Key).
// Reading is in a short cache so that screens and buttons know, without waiting, what the account has turned off. No response, it is worth the pattern: on.
import {phrase} from '../core/i18n.js';
import {request, change} from '../real/api.js';

const TTL = 60000;
let cache = null, checkedAt = 0, inflight = null;
const listeners = new Set();
const etagOf = result => result.etag || `"${result.body.revision}"`;
const valid = body => body && Number.isInteger(body.revision) && Array.isArray(body.items);
const remember = body => { cache = body; checkedAt = Date.now(); listeners.forEach(fn => fn(body)); };

export const accountFeatures = {
  /** Just a feature that the account actually turned off counts as off. */
  isOff: key => cache?.items.some(item => item.key === key && item.available && item.enabled === false) ?? false,
  onChange: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  async get({force = false, signal} = {}) {
    if (!force && cache && Date.now() - checkedAt < TTL) return {...cache, etag: `"${cache.revision}"`};
    const result = await request('/v1/account/features', {signal});
    if (!valid(result.body)) throw new Error(phrase('The server returned incompatible account features.'));
    remember(result.body);
    return {...result.body, etag: etagOf(result)};
  },
  /** Read without launching error: the screen follows the pattern if the server does not respond. */
  async refresh(options) { try { await this.get(options); } catch { /* default */ } return cache; },
  async set(key, enabled, etag, signal) {
    const result = await change('/v1/account/features', {method: 'PUT', body: {key, enabled}, etag, signal, fresh: true});
    if (!valid(result.body)) throw new Error(phrase('The server returned incompatible account features.'));
    remember(result.body);
    return {...result.body, etag: etagOf(result)};
  },
};
