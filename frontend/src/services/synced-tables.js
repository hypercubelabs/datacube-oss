// Synced tables (CAT-16): a Catalog table copied to a Datacube Database Postgres table through /v1/synced-tables (Snapshot mode only).
// The server decides access, limits and state; nothing is kept in the browser.
import {request, segment} from '../real/api.js';
import {t} from '../core/i18n.js';

export const ACTIVE_STATES = ['PROVISIONING', 'SYNCING'];
export const isActive = state => ACTIVE_STATES.includes(state);
export const stateLabel = state => t('synced.state.' + state);
const UC_NAME = /^[a-z0-9][a-z0-9_]{0,62}$/, BRANCH = /^[a-z0-9-]{1,63}$/;
const quoted = revision => `"${revision}"`;
const bad = () => { throw new Error(t('synced.error.incompatible')); };
const one = body => (body && typeof body.id === 'string' && body.target && body.source && Array.isArray(body.primaryKey) && typeof body.state === 'string' ? body : bad());
const items = body => (Array.isArray(body?.items) ? body.items.map(one) : bad());

/** Splits catalog.schema.table; null when the name is not three parts. */
export function splitSource(table) {
  const parts = String(table?.fullName || table?.id || '').split('.');
  return parts.length === 3 && parts.every(Boolean) ? {catalog: parts[0], schema: parts[1], table: parts[2]} : null;
}
/** Errors the person can fix, in the order they appear in the dialog; [] = ready to send. */
export function validateDraft(draft, columnNames = []) {
  const errors = [];
  if (!draft.projectId) errors.push(t('synced.error.project'));
  if (!BRANCH.test(String(draft.branch || '').trim())) errors.push(t('synced.error.branch'));
  if (!UC_NAME.test(draft.source?.schema || '') || !UC_NAME.test(draft.source?.table || '')) errors.push(t('synced.error.name'));
  const key = draft.primaryKey || [];
  if (!key.length) errors.push(t('synced.error.key'));
  else if (key.some(name => !columnNames.includes(name))) errors.push(t('synced.error.keyColumn'));
  return errors;
}
export const requestBody = draft => ({source: {catalog: draft.source.catalog, schema: draft.source.schema, table: draft.source.table}, projectId: draft.projectId, branch: String(draft.branch).trim(), primaryKey: [...draft.primaryKey], mode: 'SNAPSHOT'});

export function syncedError(error) {
  if (!error || typeof error.status !== 'number') return error instanceof Error ? error : new Error(t('synced.error.unconfirmed'));
  const text = {403: t('synced.error.forbidden'), 409: t('synced.error.conflict'), 422: t('synced.error.unprocessable')}[error.status];
  const server = error.serverMessage && !(text || '').includes(error.serverMessage) ? ' ' + error.serverMessage : '';
  return Object.assign(new Error(text ? text + server : error.message + server), {status: error.status});
}

export const syncedTables = {
  async forProject(projectId, {signal} = {}) { return items((await request(`/v1/synced-tables?projectId=${segment(projectId)}`, {signal})).body); },
  async forSource(source, {signal} = {}) {
    const q = new URLSearchParams({catalog: source.catalog, schema: source.schema, table: source.table});
    return items((await request(`/v1/synced-tables?${q}`, {signal})).body);
  },
  async get(id, {signal} = {}) { return one((await request(`/v1/synced-tables/${segment(id)}`, {signal})).body); },
  async create(draft) { return one((await request('/v1/synced-tables', {method: 'POST', body: requestBody(draft), key: crypto.randomUUID()})).body); },
  async syncNow(item) { return one((await request(`/v1/synced-tables/${segment(item.id)}/sync`, {method: 'POST', body: {}, etag: quoted(item.revision), key: crypto.randomUUID()})).body); },
  async remove(item) { await request(`/v1/synced-tables/${segment(item.id)}`, {method: 'DELETE', etag: quoted(item.revision), timeout: 120000}); },
};
