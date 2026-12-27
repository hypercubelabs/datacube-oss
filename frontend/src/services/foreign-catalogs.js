// Foreign catalogs (DAT-248, CON-05, Warehouse Federation) through the real API (contract: ForeignCatalogRequest, ForeignCatalog, ForeignTable).
// A foreign catalog is created over a tested database connection; its tables appear in the Catalog Explorer as read-only and are queried in the
// SQL editor (the server pushes the SELECT down to the external database through the database worker). Nothing is invented locally.
import {request, change, segment} from '../real/api.js';
import {t} from '../core/i18n.js';

const collection = '/v1/foreign-catalogs';
const row = body => ({id: body.ref.id, ref: body.ref, name: body.name, connection: body.connection, driver: body.driver, database: body.database, ownerSubjectId: body.ownerSubjectId, schemas: body.schemas, tables: body.tables, revision: body.revision, createdAt: body.createdAt});
export const foreignCatalogsApi = {
  async list(signal) { const body = (await request(`${collection}?limit=100`, {signal})).body; return (body?.items ?? []).map(row); },
  async get(name, signal) { const found = await request(`${collection}/${segment(name)}`, {signal}); return {...row(found.body), etag: found.etag}; },
  async create({name, connection}) { const done = await change(collection, {body: {name, connection}}); return {...row(done.body), etag: done.etag}; },
  async tables(name, schema, signal) { const body = (await request(`${collection}/${segment(name)}/tables?limit=100${schema ? `&schema=${encodeURIComponent(schema)}` : ''}`, {signal})).body; return body?.items ?? []; },
  async table(catalog, schema, table, signal) { return (await request(`${collection}/${segment(catalog)}/tables/${segment(schema)}/${segment(table)}`, {signal})).body; },
};
export function foreignCatalogError(error) {
  if (error?.status === 409 && error.code === 'invalid_transition') return t('externalData.foreignCatalog.needsTest');
  if (error?.status === 409) return t('externalData.foreignCatalog.nameTaken');
  if (error?.status === 403) return t('externalData.foreignCatalog.forbidden');
  if (error?.status === 404) return t('externalData.foreignCatalog.needsTest');
  return error?.message || t('externalData.foreignCatalog.forbidden');
}
