// Partner Connect (DAT-248, CON-16): the seven partners of Marketplace › Partner Connect integrations and the workspace's connections.
// Connecting creations a dedicated main service, a minimal-scope token and the grants on the choice catalog and schema; the token comes back once,
// in the creation response, and is never kept in the page state after the dialogue closes. No responsibility carriages it again.
import {phrase} from '../core/i18n.js';
import { change, mutate, request, segment } from '../real/api.js';

const partners = '/v1/partner-connect/partners';
const connections = '/v1/partner-connections';
export const DEFAULT_TOKEN_DAYS = 90;
export const partnerConnectApi = {
  // { enabled, items:[{ id, name, vendor, category, ingestion, privileges, site, docs, connected, connection }] }
  partners: async signal => (await request(partners, { signal })).body,
  list: async signal => (await request(connections, { signal })).body,
  get: async (id, signal) => (await request(`${connections}/${segment(id)}`, { signal })).body,
  // {connection, secret, replayed:false } the first time; a replay of the same key brings no secret.
  connect: async body => (await mutate(connections, body, { fresh: true })).body,
  disconnect: async (id, etag) => (await change(`${connections}/${segment(id)}`, { method: 'DELETE', etag, fresh: true })).body,
};
// Body of POST /v1/partner-connections, as the contract PartnerConnectionRequest wants it. computePool '' means "create <PARTNER>_ENDPOINT".
export function connectBody({ partner, catalog, schema, computePool, tokenLifetimeDays }) {
  const days = Number(tokenLifetimeDays);
  if (!partner || !catalog || !schema) throw new Error(phrase('Choose the catalog and the schema the partner will use.'));
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error(phrase('The token lifetime is a whole number of days between 1 and 366.'));
  return { partner, catalog, schema, computePool: computePool ? String(computePool) : null, tokenLifetimeDays: days };
}
// The integrations page groups the partners by category, in the order the reference page uses.
export const CATEGORY_ORDER = ['Data ingestion', 'Data preparation and transformation'];
export function partnerGroups(items = []) {
  const categories = [...new Set([...CATEGORY_ORDER, ...items.map(item => item.category)])];
  return categories.map(title => ({ title, items: items.filter(item => item.category === title).map(item => ({ ...item, badge: 'Partner' })) })).filter(group => group.items.length);
}
// Name the Partner Connect gives the service principal and the warehouse: the key is derived here only for the screen text; the server decides.
export const partnerKey = item => String(item?.vendor || item?.name || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_(CLOUD_DATA_INTEGRATION|DATA_PRODUCTIVITY_CLOUD)$/, '');
// Public parameters only: the link to the partner must never carry the token, the credential id or the service principal id.
export const safeConnectUrl = url => {
  const text = String(url || '');
  if (!/^https:\/\//.test(text) || /dcpat\.|[?&](token|secret|pat)=/i.test(text)) return '';
  return text;
};
