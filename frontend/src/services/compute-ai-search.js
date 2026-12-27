// Compute > AI Search endpoints through the real API (/v1/ai-search/endpoints). The server decides everything: names,
// ownership, revisions and the state of each endpoint. Nothing is stored in this browser.
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment} from '../real/api.js';
import {loadPeople, personLabel} from './people.js';
import {sessionInfo} from '../core/session-info.js';

const MAX_PAGES = 20, PAGE = 100;
const TYPES = new Set(['STANDARD', 'STORAGE_OPTIMIZED']);
const TYPE_LABEL = {STANDARD: phrase('Standard'), STORAGE_OPTIMIZED: phrase('Storage Optimized')};
const STATE_LABEL = {online: phrase('Online'), unavailable: phrase('Unavailable'), empty: phrase('Empty')};
const NAME_RULE = /^[a-z0-9_.-]+$/;
const path = id => '/v1/ai-search/endpoints/' + segment(id);

// The server only publishes the owner's policy for an endpoint, so only the owner may change it here. The server still decides each writer.
const canManage = row => !!row.ownerSubjectId && row.ownerSubjectId === sessionInfo.get().subjectId;

export function project(row, etag = null) {
  if (!row?.ref?.id || typeof row.name !== 'string') throw new Error(phrase('The server returned an incompatible AI Search endpoint.'));
  const indexes = Array.isArray(row.indexes) ? row.indexes.length : 0;
  return {
    id: row.ref.id, name: row.name, status: STATE_LABEL[row.state] || phrase('Unavailable'), state: row.state || null,
    type: TYPE_LABEL[row.endpointType] || phrase('Unknown'), endpointType: row.endpointType || null, indexes,
    ownerSubjectId: row.ownerSubjectId || null, creator: personLabel(row.ownerSubjectId),
    revision: row.revision ?? null, etag: etag || (Number.isInteger(row.revision) ? `"${row.revision}"` : null),
    canEdit: canManage(row), targetQps: null, usagePolicy: 'None',
  };
}

// The words of a refused request. The server's own sentence follows when it wrote one.
export function endpointError(error, action = 'save') {
  if (!error || typeof error.status !== 'number') return error instanceof Error ? error : new Error(phrase('The server did not confirm the action.'));
  const text = {
    403: phrase('You do not have permission to change this AI Search endpoint.'),
    404: phrase('This AI Search endpoint was not found or is not available to you.'),
    409: action === 'delete' && error.code === 'invalid_transition' ? phrase('This endpoint still has indexes. Remove them before deleting the endpoint.')
      : error.details?.some(item => item.field === 'name') ? phrase('An endpoint with this name already exists.')
      : phrase('This AI Search endpoint changed in the meantime. Close the form and try again.'),
    412: phrase('This AI Search endpoint changed in the meantime. Close the form and try again.'),
    422: phrase('This installation does not support that setting yet. Only Standard endpoints without a target QPS are available.'),
    503: phrase('AI Search is not available in this installation right now.'),
  }[error.status];
  const server = error.serverMessage && !(text || '').includes(error.serverMessage) ? ' ' + error.serverMessage : '';
  return Object.assign(new Error(text ? text + server : error.message), {status: error.status, code: error.code});
}

export function validName(name) {
  if (!name) throw new Error(phrase('Name is required'));
  if (name.length > 50) throw new Error(phrase('Name must have at most 50 characters'));
  if (!NAME_RULE.test(name)) throw new Error(phrase('Name must contain only lowercase letters, numbers, underscores (_), hyphens (-), and periods (.)'));
}

export const aiSearch = {
  async list({query = '', owned = false, emptyOnly = false, types = [], signal} = {}) {
    await loadPeople(signal);
    const items = [];
    let cursor = null, truncated = false;
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = (await request(pagePath('/v1/ai-search/endpoints', cursor, PAGE), {signal}).catch(error => { throw endpointError(error, 'list'); })).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
      items.push(...body.items);
      cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
      if (n === MAX_PAGES - 1) truncated = true;
    }
    const me = sessionInfo.get().subjectId, needle = String(query).toLowerCase(), selected = types.filter(type => TYPES.has(type));
    const shown = items.map(row => project(row)).filter(row => (!needle || row.name.toLowerCase().includes(needle))
      && (!owned || row.ownerSubjectId === me) && (!emptyOnly || row.indexes === 0) && (!selected.length || selected.includes(row.endpointType)));
    shown.truncated = truncated;
    return shown;
  },
  async get(id, {signal} = {}) {
    await loadPeople(signal);
    try { const result = await request(path(id), {signal}); return project(result.body, result.etag); }
    catch (error) { throw endpointError(error, 'get'); }
  },
  // Create: POST with an Idempotency-Key. Edit: PATCH with If-Match for the revision the person saw; only the name changes here.
  async save(draft, {id, etag, signal} = {}) {
    const name = typeof draft?.name === 'string' ? draft.name : '';
    validName(name);
    try {
      if (!id) return project((await change('/v1/ai-search/endpoints', {method: 'POST', body: {name, endpointType: 'STANDARD'}, signal})).body);
      const result = await change(path(id), {method: 'PATCH', body: {name}, etag, signal});
      return project(result.body, result.etag);
    } catch (error) { throw endpointError(error, id ? 'update' : 'create'); }
  },
  async remove(id, {etag, signal} = {}) {
    try { await change(path(id), {method: 'DELETE', etag, signal}); }
    catch (error) { throw endpointError(error, 'delete'); }
  },
};
