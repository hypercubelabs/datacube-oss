// Catalog > table > Create > AI Search index through the real API: /v1/semantic-indexes (the index, Triggered sync) and
// /v1/ai-search/endpoints (where the index is served). The server decides access, limits and state; nothing is kept in the browser.
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment} from '../real/api.js';

const KEY_TYPES = new Set(['string', 'integer', 'decimal', 'date', 'timestamp', 'boolean', 'double']);
const STATE = {queued: phrase('Syncing'), building: phrase('Syncing'), ready: phrase('Ready'), failed: phrase('Failed'), stale: phrase('Out of date')};
const REASON = {
  source_access_denied: phrase('You no longer have access to the source table.'), invalid_key: phrase('The primary key column has null or duplicate values.'),
  invalid_source: phrase('The table or its columns are not valid for an index.'), limit: phrase('The table is larger than an index accepts.'),
  timeout: phrase('The sync took too long.'), unavailable: phrase('The indexing service is not available.'), stale: phrase('The table changed and the index is out of date.'), failed: phrase('The sync failed.'),
};

export const isKeyColumn = column => KEY_TYPES.has(String(column?.type || '').toLowerCase());
export const isTextColumn = column => String(column?.type || '').toLowerCase() === 'string';

export function project(row, etag = null) {
  if (!row?.ref?.id || typeof row.name !== 'string') throw new Error(phrase('The server returned an incompatible AI Search index.'));
  const table = (row.sources || []).find(source => source.kind === 'table') || null;
  return {
    id: row.ref.id, name: row.name, revision: row.revision, etag: etag || `"${row.revision}"`, state: row.state, status: STATE[row.state] || phrase('Unknown'),
    syncMode: 'Triggered', lastSyncedAt: row.lastSyncedAt || null, rowCount: row.rowCount ?? null, chunkCount: row.chunkCount ?? 0,
    table: table && {name: table.table, primaryKey: table.primaryKey, textColumn: table.textColumn, columns: table.columns || []},
    error: row.error ? {code: row.error, message: row.errorMessage || REASON[row.error] || REASON.failed} : null,
  };
}

export function indexError(error) {
  if (!error || typeof error.status !== 'number') return error instanceof Error ? error : new Error(phrase('The server did not confirm the action.'));
  const text = {
    400: phrase('The index settings are not valid. Check the primary key and the text column.'), 403: phrase('You do not have permission to create AI Search indexes.'),
    404: phrase('The table or the endpoint was not found or is not available to you.'), 409: phrase('This index changed in the meantime. Reload and try again.'),
    503: phrase('AI Search is not available in this installation right now.'),
  }[error.status];
  const server = error.serverMessage && !(text || '').includes(error.serverMessage) ? ' ' + error.serverMessage : '';
  return Object.assign(new Error(text ? text + server : error.message), {status: error.status});
}

export const aiSearchIndex = {
  async endpoints({signal} = {}) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 20; page++) {
      const body = (await request(pagePath('/v1/ai-search/endpoints', cursor, 100), {signal})).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
      items.push(...body.items.map(row => ({id: row.ref.id, name: row.name})));
      cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
    }
    return items;
  },
  // The endpoints that serve this index (an index in use cannot be deleted until it leaves them).
  async endpointsHolding(id, {signal} = {}) {
    const found = [];
    let cursor = null;
    for (let page = 0; page < 20; page++) {
      const body = (await request(pagePath('/v1/ai-search/endpoints', cursor, 100), {signal})).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
      for (const row of body.items) if ((row.indexes || []).some(index => index?.ref?.id === id)) found.push({id: row.ref.id, name: row.name, revision: row.revision, indexIds: row.indexes.map(index => index.ref.id)});
      cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
    }
    return found;
  },
  // Delete: the index leaves the endpoints that serve it, then is deleted with the revision just read.
  async remove(id, {signal} = {}) {
    try {
      for (const endpoint of await this.endpointsHolding(id, {signal})) {
        await change('/v1/ai-search/endpoints/' + segment(endpoint.id), {method: 'PATCH', body: {indexIds: endpoint.indexIds.filter(other => other !== id)}, etag: `"${endpoint.revision}"`, signal});
      }
      const fresh = await request('/v1/semantic-indexes/' + segment(id), {signal});
      await change('/v1/semantic-indexes/' + segment(id), {method: 'DELETE', etag: fresh.etag || `"${fresh.body.revision}"`, signal});
    } catch (error) { throw indexError(error); }
  },
  async get(id, {signal} = {}) {
    try { const result = await request('/v1/semantic-indexes/' + segment(id), {signal}); return project(result.body, result.etag); }
    catch (error) { throw indexError(error); }
  },
  // One call: the server creates the index (the first sync starts at once) and adds it to the chosen endpoint in the same transaction.
  async create({endpointId, name, table, primaryKey, textColumn, columns = []}, {signal} = {}) {
    if (!endpointId) throw new Error(phrase('Choose an endpoint.'));
    if (!name) throw new Error(phrase('Name is required.'));
    if (!primaryKey) throw new Error(phrase('Choose the primary key column.'));
    if (!textColumn) throw new Error(phrase('Choose the text column to embed.'));
    try {
      const made = await change('/v1/semantic-indexes', {method: 'POST', body: {name, endpointId, sources: [{kind: 'table', table, primaryKey, textColumn, columns, syncMode: 'triggered'}]}, signal});
      return project(made.body);
    } catch (error) { throw indexError(error); }
  },
  // Sync now: rebuild from the table with the revision the person saw.
  async syncNow(id, etag, {signal} = {}) {
    try { const result = await change('/v1/semantic-indexes/' + segment(id) + '/rebuild', {method: 'POST', body: {}, etag, signal}); return project(result.body, result.etag); }
    catch (error) { throw indexError(error); }
  },
};
