// Object Explorer explorations and saved lists, personal folders and search around a set, by the actual API (DAT-248, EXP front):
//   GET/POST /v1/object-explorations, PUT/DELETE /v1/object-explorations/{id} (If-Match = revision)
//   GET/POST /v1/object-exploration-folders, PUT/DELETE /v1/object-exploration-folders/{id}
//   POST /v1/objects:around
// Sharing is the usual permission dialog (kind `exploration`). Bodies are pure functions: tests validate them in the v1 contract.
import {request, change, pagePath, segment} from '../real/api.js';
import {t} from '../core/i18n.js';

/** Objects of a set (list, Search around, export and comparison): the same as the server analysis. */
export const MAX_SET = 10000;
const MAX_PAGES = 100;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const METRIC = /^(count|sum:[A-Za-z0-9][A-Za-z0-9_.:-]{0,127})$/;
const OPS = new Set(['is', 'is not', 'contains', '=', '>', '<', 'between', 'on', 'before', 'after', 'in month']);
const uniq = values => [...new Set(values.map(String))];

/** State of operation in the form of the contract (ObjectExplorationState): search, mode, filters, graphics and the set of departure. */
export function stateBody(st = {}) {
  const base = st.base && Array.isArray(st.base.ids) ? {ids: uniq(st.base.ids).slice(0, MAX_SET), label: String(st.base.label || '').slice(0, 512), from: ID.test(String(st.base.from || '')) ? st.base.from : null} : null;
  return {
    q: String(st.q || '').slice(0, 256),
    mode: st.mode === 'results' ? 'results' : 'explore',
    filters: (st.filters || []).filter(f => ID.test(String(f.prop)) && OPS.has(f.op)).slice(0, 50).map(f => ({id: String(f.id || 'f').slice(0, 64), prop: f.prop, op: f.op, value: String(f.value ?? '').slice(0, 512)})),
    charts: (st.charts || []).filter(c => ID.test(String(c.prop)) && METRIC.test(String(c.metric || 'count'))).slice(0, 8).map(c => ({prop: c.prop, metric: c.metric || 'count'})),
    base,
  };
}
/** Body of POST and PUT (ObjectExplorationRequest). The list takes the objects (server ids); exploration, none. */
export function explorationBody({kind, name, typeId, folderId = null, state, objectIds = []}) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error(t('explorer.nameRequired'));
  if (clean.length > 120) throw new Error(t('explorer.nameTooLong'));
  if (!['exploration', 'list'].includes(kind) || !ID.test(String(typeId))) throw new Error(t('explorer.chooseType'));
  const ids = kind === 'list' ? uniq(objectIds) : [];
  if (kind === 'list' && !ids.length) throw new Error(t('explorer.listEmpty'));
  if (ids.length > MAX_SET) throw new Error(t('explorer.setTooLarge', {count: MAX_SET}));
  return {kind, name: clean, typeId, folderId: folderId || null, state: stateBody(state), objectIds: ids};
}
/** The same record with something else changed (name, folder, state or objects), for the PUT that requires the whole body. */
export const changedBody = (saved, patch) => explorationBody({kind: saved.kind, name: saved.name, typeId: saved.typeId, folderId: saved.folderId, state: saved.state, objectIds: saved.objectIds, ...patch});
export function folderBody(name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error(t('explorer.nameRequired'));
  if (clean.length > 120) throw new Error(t('explorer.nameTooLong'));
  return {name: clean};
}
/** Search around: the type (current version) and starting objects, without repetition and inside the limit. */
export function aroundBody(typeRef, objectIds) {
  const ids = uniq(objectIds).slice(0, MAX_SET);
  if (!ids.length) throw new Error(t('explorer.aroundEmpty'));
  return {type: {tenantId: typeRef.tenantId, workspaceId: typeRef.workspaceId, kind: 'object-type', id: typeRef.id, version: 'current'}, objectIds: ids};
}
/** Search around set key: type and objects, in the order of the screen. */
export const setKey = (typeId, ids) => `${typeId}\n${ids.length}\n${ids.join('\n')}`;
/**
 * * Adds search around the links of the type as the screen knows them (dx-real: {id, key, from, to}): a target by link and meaning, with the objects
 * on the other side. Link of the type with itself stays out (the exploration would be replaced by the starting one).
 */
export function aroundTargets(typeId, links, result) {
  const out = [];
  for (const link of links) {
    for (const direction of ['outgoing', 'incoming']) {
      const other = direction === 'outgoing' ? link.to : link.from;
      if ((direction === 'outgoing' ? link.from : link.to) !== typeId || other === typeId) continue;
      const found = (result?.links || []).find(entry => entry.relationType === link.key && entry.direction === direction && entry.typeId === other);
      if (found) out.push({link, direction, typeId: other, ids: found.objectIds, truncated: !!found.truncated});
    }
  }
  return out;
}

async function allPages(path, what, signal) {
  const items = [];
  let cursor = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const {body} = await request(pagePath(path, cursor, 100), {signal});
    if (!body || !Array.isArray(body.items)) throw new Error(t('explorer.badAnswer', {what}));
    items.push(...body.items);
    cursor = body.nextCursor;
    if (!cursor) break;
  }
  return items;
}
const one = (body, what) => { if (!body || typeof body.id !== 'string') throw new Error(t('explorer.badAnswer', {what})); return body; };
const explorationPath = id => `/v1/object-explorations/${segment(id)}`, folderPath = id => `/v1/object-exploration-folders/${segment(id)}`;
const revision = value => `"${Number(value)}"`;

export const explorationsApi = {
  list: signal => allPages('/v1/object-explorations', 'explorations', signal),
  folders: signal => allPages('/v1/object-exploration-folders', 'folders', signal),
  async create(body) { return one((await change('/v1/object-explorations', {method: 'POST', body})).body, 'exploration'); },
  async update(id, body, rev) { return one((await change(explorationPath(id), {method: 'PUT', body, etag: revision(rev)})).body, 'exploration'); },
  async remove(id, rev) { await change(explorationPath(id), {method: 'DELETE', etag: revision(rev)}); },
  async createFolder(name) { return one((await change('/v1/object-exploration-folders', {method: 'POST', body: folderBody(name)})).body, 'folder'); },
  async renameFolder(id, name, rev) { return one((await change(folderPath(id), {method: 'PUT', body: folderBody(name), etag: revision(rev)})).body, 'folder'); },
  async removeFolder(id, rev) { await change(folderPath(id), {method: 'DELETE', etag: revision(rev)}); },
  async around(typeRef, objectIds, signal) {
    const {body} = await request('/v1/objects:around', {method: 'POST', body: aroundBody(typeRef, objectIds), signal});
    if (!body || !Array.isArray(body.links)) throw new Error(t('explorer.badAnswer', {what: 'search around'}));
    return body;
  },
};
