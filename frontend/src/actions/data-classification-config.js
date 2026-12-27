// Data Classification settings of each catalog (GET /v1/catalogs/{catalog}/data-classification), cached for the Overview aside and the
// Details > Advanced row of the Catalog; the dialog and the Manage catalogs panel refresh it after saving.
import {dataClassificationApi} from '../services/data-classification-api.js';
import {render} from '../shell/render.js';

const cache = new Map();
export function dcConfig(catalog) {
  let entry = cache.get(catalog);
  if (!entry) { entry = {status: 'loading', config: null, etag: null, error: null}; cache.set(catalog, entry); queueMicrotask(() => loadDcConfig(catalog)); }
  return entry;
}
export async function loadDcConfig(catalog) {
  const entry = cache.get(catalog) ?? {}; cache.set(catalog, entry);
  Object.assign(entry, {status: 'loading', error: null});
  try { const {config, etag} = await dataClassificationApi.config(catalog); Object.assign(entry, {status: 'ready', config, etag}); }
  catch (error) { Object.assign(entry, {status: 'error', error: error.message}); }
  render();
  return entry;
}
export const setDcConfig = (catalog, config, etag) => { cache.set(catalog, {status: 'ready', config, etag, error: null}); };
export const dropDcConfig = catalog => cache.delete(catalog);
export const clearDcConfig = () => cache.clear();
