// Catalog governance calls: owner, name, certification, delete (PUT/DELETE with If-Match on the object), access request destinations
// (GET/PUT /v1/access-request-destinations/{kind}/{id}) and workspace binding (GET/PUT /v1/catalogs/{c}/workspaces).
// Routes the server has not delivered yet answer 404/501: the callers show that error and the screen keeps working.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {tessApi} from './tess-api.js';

export const OBJECT_NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
// Assign certification; noun dialog options is catalog, schema, table, notebook or dashboard.
export const certificationOptions = noun => [['certified', phrase('Certified'), phrase`Confirm that this ${noun} meets your quality criteria`], ['deprecated', phrase('Deprecated'), phrase`Flag this ${noun} for replacement and warn others to avoid it`], [null, phrase('None'), '']];
// Workspace objects (notebook, dashboard) record the certification by common route; catalog, schema and table by PUT of the object.
export const WORKSPACE_CERTIFIABLE = ['notebook', 'dashboard'];
// Catalog function: Certification also goes by common route (GET/PUT /v1/certification/function/{catalog.schema.fn}).
export const certificationApi = {
  set: (target, certification) => change(`/v1/certification/${segment(target.kind)}/${segment(target.id)}`, {method: 'PUT', body: {certification: certification || null}, etag: target.etag}),
  async get(kind, id, signal) { const found = await request(`/v1/certification/${segment(kind)}/${segment(id)}`, {signal}); return {certification: found.body?.certification ?? null, etag: found.etag}; },
};
const split = id => String(id).split('.');
// Path of an object row of the Catalog ({type, id}); a table is catalog.schema.table.
export function objectPath(target) {
  const [catalog, schema, table] = split(target.id);
  if (target.type === 'Catalog') return `/v1/catalogs/${segment(catalog)}`;
  if (target.type === 'Schema') return `/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}`;
  if (target.type === 'Table') return `/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(table)}`;
  throw new Error(phrase('This kind of object cannot be changed here.'));
}
// The PUT keeps the fields the contract already requires (description, and the tags of a table) and adds the changed ones.
export const putBody = (target, patch) => ({description: String(target.description ?? '').trim() || null, ...(target.type === 'Table' ? {tags: (target.tags || []).map(tag => typeof tag === 'string' ? tag : tag.key)} : {}), ...patch});
const kindOf = target => target.type === 'Catalog' ? 'catalog' : target.type === 'Schema' ? 'schema' : target.type === 'Function' ? 'function' : 'dataset';
const idOf = target => target.type === 'Table' ? target.datasetId : target.id;
const put = (target, patch) => change(objectPath(target), {method: 'PUT', body: putBody(target, patch), etag: target.etag});

export const catalogMeta = {
  setOwner: (target, owner) => put(target, {owner}),
  rename: (target, name) => { if (!OBJECT_NAME.test(name)) throw new Error(phrase('Use lowercase letters, digits and _, starting with a letter or digit (up to 63 characters).')); return put(target, {name}); },
  setCertification: (target, certification) => put(target, {certification: certification || null}),
  // Catalog and schema: ?force=true deletes what is inside too (CASCADE); without it a non-empty one answers 409.
  remove: (target, {force = false} = {}) => change(objectPath(target) + (force ? '?force=true' : ''), {method: 'DELETE', etag: target.etag}),
  kindOf, idOf,
  // Description suggested by Tess for a catalog or a schema (nothing is saved).
  async describe(target, signal) { return (await tessApi.describeObject({kind: target.type === 'Catalog' ? 'catalog' : 'schema', id: target.id}, {signal})).payload; },
};

const destPath = (kind, id) => `/v1/access-request-destinations/${kind}/${segment(id)}`;
export const destinationsApi = {
  async get(target, signal) {
    const result = await request(destPath(kindOf(target), idOf(target)), {signal}), body = result.body;
    if (!body || !Array.isArray(body.destinations)) throw new Error(phrase('The server returned incompatible destinations.'));
    return {destinations: body.destinations, effective: body.effective ?? null, source: body.source ?? null, inheritedFrom: body.inheritedFrom ?? null, etag: result.etag};
  },
  async put(target, destinations, etag) {
    const redirect = destinations.filter(item => item.type === 'redirect_url');
    if (redirect.length > 1 || redirect.length && destinations.length > 1) throw new Error(phrase('A redirect URL cannot be combined with other destinations.'));
    return (await change(destPath(kindOf(target), idOf(target)), {method: 'PUT', body: {destinations}, etag})).body;
  },
};

const wsPath = catalog => `/v1/catalogs/${segment(catalog)}/workspaces`;
export const workspacesApi = {
  async get(catalog, signal) {
    const result = await request(wsPath(catalog), {signal}), body = result.body;
    if (!body || !Array.isArray(body.workspaces) || !['open', 'isolated'].includes(body.mode)) throw new Error(phrase('The server returned incompatible workspace access.'));
    // editable (DAT-248, 6a): the server says who may change the bindings (catalog owner, metastore admin or MANAGE on the catalog); absent means an older server, which still refuses the PUT.
    return {mode: body.mode, workspaces: body.workspaces, editable: body.editable !== false, available: Array.isArray(body.available) ? body.available : null, etag: result.etag};
  },
  // Workspaces a catalog can be assigned to (DAT-248, 6a): the account registry (GET /v1/account/workspaces, Account admin only) or, when the
  // server refuses that list (403), the workspaces the person belongs to (`fallback`, from the session).
  async directory(fallback) {
    let items;
    try { items = (await request('/v1/account/workspaces')).body?.items; }
    catch (error) { if (error?.status !== 403) throw error; return fallback(); }
    if (!Array.isArray(items)) throw new Error(phrase('The server returned incompatible workspaces.'));
    return items.filter(item => item && typeof item.workspaceId === 'string' && (!item.state || item.state === 'active')).map(item => ({id: item.workspaceId, name: typeof item.name === 'string' && item.name ? item.name : item.workspaceId}));
  },
  async put(catalog, {mode, workspaces}, etag) {
    return (await change(wsPath(catalog), {method: 'PUT', body: {mode, workspaces: workspaces.map(item => ({id: item.id, name: item.name, access: item.access === 'read_only' ? 'read_only' : 'read_write'}))}, etag})).body;
  },
};
