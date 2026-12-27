// Secrets of the Catalog through the real API (contract: CatalogSecretRequest, CatalogSecret, CatalogSecretPage). A secret lives in a
// schema (catalog.schema.name); its value is typed in the form and sent once, the server keeps it in the vault and only a reference comes back.
import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';

export const SECRET_NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
const MAX_PAGES = 20;
export function secretBody({catalog, schema, name, value, comment}) {
  if (!SECRET_NAME.test(String(catalog ?? '')) || !SECRET_NAME.test(String(schema ?? ''))) throw new Error(phrase('Choose the catalog and the schema of the secret.'));
  const title = String(name ?? '').trim();
  if (!SECRET_NAME.test(title)) throw new Error(phrase('Enter the secret name in lowercase letters, numbers and underscores, starting with a letter or number (up to 63 characters).'));
  const text = String(value ?? '');
  if (!text || text.length > 65536) throw new Error(phrase('Enter the secret value (up to 65536 characters).'));
  const note = String(comment ?? '').trim();
  if (note.length > 1024) throw new Error(phrase('The comment can have up to 1024 characters.'));
  return {catalog, schema, name: title, value: text, comment: note || null};
}
export function secretError(error) {
  const field = error?.details?.[0]?.field;
  if (error?.status === 403) return phrase('You do not have permission to create secrets in this schema.');
  if (error?.status === 404) return phrase('The schema or the secret no longer exists, or you do not have access to it.');
  if (error?.status === 409 && field === 'name') return phrase('A secret with this name already exists in this schema.');
  if (error?.status === 409) return phrase('It changed since you opened it. Reload and try again.');
  if (error?.status === 503) return phrase('The secrets vault of this installation is not configured, so the secret cannot be stored.');
  return error?.message || phrase('The request failed.');
}
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const idSegment = id => { if (!ID.test(String(id ?? ''))) throw new Error(phrase('Invalid secret.')); return id; };
export function secretsListPath(catalog, schema, cursor = null) {
  const query = new URLSearchParams({catalog, schema, limit: '200'});
  if (cursor) query.set('cursor', cursor);
  return `/v1/catalog-secrets?${query}`;
}
export const catalogSecretsApi = {
  async list(catalog, schema) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const {body} = await request(secretsListPath(catalog, schema, cursor));
      items.push(...body.items);
      if (!body.nextCursor) return items;
      cursor = body.nextCursor;
    }
    return items;
  },
  async get(id) { const {body, etag} = await request(`/v1/catalog-secrets/${idSegment(id)}`); return {...body, etag: etag || `"${body.revision}"`}; },
  // key: one Idempotency-Key per dialog, so a retry after an interrupted connection never creates twice.
  async create(body, key) { const {body: created, etag} = await request('/v1/catalog-secrets', {method: 'POST', body, key}); return {...created, etag: etag || `"${created.revision}"`}; },
  async remove(item, key) { await request(`/v1/catalog-secrets/${idSegment(item.ref.id)}`, {method: 'DELETE', key, etag: item.etag || `"${item.revision}"`}); },
};
