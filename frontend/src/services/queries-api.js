import {phrase} from '../core/i18n.js';
import {personLabel} from './people.js';
// Saved queries through the real API. Name (the query's Workspace file), owner, update time, tags and favorite come with each list item.
import {request, pagePath} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';
import {filterParams, metaOf} from './list-meta.js';
export const queryRow = value => {
  const meta = metaOf(value), me = sessionInfo.get();
  return {id:value.ref.id, name:value.name || value.ref.id, version:value.ref.version, state:value.state, dialect:value.dialect, datasets:value.datasets.length, ...meta, owner: meta.ownerId && !value.ownerDisplay ? personLabel(meta.ownerId) : meta.owner, modified: value.updatedAt ?? null};
};
export const queriesApi = {
  // filters: {owner:'me', tag, modifiedSince, sort}. The API sorts and filters; the page only shows the answer.
  async list(cursor, limit = 25, signal, filters = {}) {
    const body = (await request(pagePath('/v1/queries', cursor, limit) + filterParams(filters), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible query page.'));
    return {items:body.items.map(queryRow), nextCursor:typeof body.nextCursor === 'string' ? body.nextCursor : null};
  },
};
