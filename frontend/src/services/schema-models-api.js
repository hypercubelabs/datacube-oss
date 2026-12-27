// Models of one Catalog schema (DAT-248, CAT-21): GET /v1/registered-models?registry=catalog&schema=catalog.schema, page by page.
import {modelRequest} from './models-api.js';

const MAX_PAGES = 10;
/** Path of the list call for one schema (catalog.schema). */
export function schemaModelsPath(schemaId, cursor = null) {
  const query = new URLSearchParams({registry: 'catalog', schema: schemaId, sort: 'name', limit: '100'});
  if (cursor) query.set('cursor', cursor);
  return `/v1/registered-models?${query}`;
}
export async function listSchemaModels(schemaId) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const {body} = await modelRequest(schemaModelsPath(schemaId, cursor));
    items.push(...body.items);
    if (!body.nextCursor) break;
    cursor = body.nextCursor;
  }
  return items;
}
