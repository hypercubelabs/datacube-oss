// Ontology branches on the real API (DAT-131). The chosen branch lives in this tab only (session storage); the server keeps the drafts.
import {phrase} from '../core/i18n.js';
import {request, change, mutate} from '../real/api.js';
import {listPath, branchPath, resourcePath} from './ontology-branches-bodies.js';
const KEY = 'datacube.ontology.branch';
let active = null;
try { active = sessionStorage.getItem(KEY) || null; } catch { active = null; }
export const activeBranch = () => active;
export function setActiveBranch(id) {
  active = id || null;
  try { if (id) sessionStorage.setItem(KEY, id); else sessionStorage.removeItem(KEY); } catch { /* the choice just does not survive a reload */ }
}
const page = body => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items, nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
};
export const branchApi = {
  async list(filters = {}, signal) { return page((await request(listPath(filters), {signal})).body); },
  async get(id, signal) { return (await request(branchPath(id), {signal})).body; },
  async settings(id, body) { return (await change(branchPath(id, '/settings'), {method: 'PUT', body})).body; },
  async create(body) { return (await mutate('/v1/ontology-branches', body)).body; },
  async diff(id, signal) { return (await request(branchPath(id, '/diff'), {signal})).body; },
  async types(id, signal) { return (await request(branchPath(id, '/object-types'), {signal})).body; },
  async type(id, typeId, signal) { return (await request(branchPath(id, `/object-types/${encodeURIComponent(typeId)}`), {signal})).body; },
  async resource(id, kind, resourceId, signal) { return (await request(resourcePath(id, kind, resourceId), {signal})).body; },
  async put(id, kind, resourceId, draft) { return (await change(resourcePath(id, kind, resourceId), {method: 'PUT', body: draft})).body; },
  async revert(id, kind, resourceId) { return (await change(resourcePath(id, kind, resourceId), {method: 'DELETE'})).body; },
  async preview(id, body, signal) { return (await request(branchPath(id, '/preview'), {method: 'POST', body, signal})).body; },
  async rebase(id, body) { return (await mutate(branchPath(id, '/rebase'), body)).body; },
  async propose(id, body) { return (await mutate(branchPath(id, '/proposal'), body)).body; },
  async review(id, body) { return (await mutate(branchPath(id, '/reviews'), body)).body; },
  async activity(id, signal) { return page((await request(branchPath(id, '/activity') + '?limit=100', {signal})).body); },
  async comment(id, body) { return (await mutate(branchPath(id, '/activity'), body)).body; },
  async merge(id) { return (await change(branchPath(id, '/merge'), {method: 'POST', fresh: true})).body; },
  async discard(id) { return (await change(branchPath(id, '/discard'), {method: 'POST', fresh: true})).body; },
};
