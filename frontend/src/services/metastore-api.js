// Metastore of the installation through the real API (contract: Metastore, MetastoreUpdateRequest). One per installation: name, ID,
// region "local", storage root, owner and admins. Any member reads it; a metastore admin changes the owner (If-Match + Idempotency-Key).
import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';

export function metastoreError(error) {
  if (error?.status === 403) return phrase('Only a metastore admin can change the metastore.');
  if (error?.status === 409) return phrase('The metastore changed since you opened it. Reload and try again.');
  if (error?.status === 400 && error?.details?.[0]?.field === 'owner') return phrase('The new owner is not a member of this installation.');
  return error?.message || phrase('The request failed.');
}
export const metastoreApi = {
  async get() { const {body, etag} = await request('/v1/metastore'); return {...body, etag: etag || `"${body.revision}"`}; },
  // change: {name} and/or {owner: {kind, id}}; item is the metastore shown, so a change made elsewhere answers 409.
  async update(item, change, key) { const {body, etag} = await request('/v1/metastore', {method: 'PATCH', body: change, key, etag: item.etag || `"${item.revision}"`}); return {...body, etag: etag || `"${body.revision}"`}; },
};
