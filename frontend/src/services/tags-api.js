import {phrase} from '../core/i18n.js';
import {CATALOG_PANEL_TEXT as T} from '../core/catalog-panel-strings.js';
// Tags of any object through the shared route: GET/PUT /v1/tags/{kind}/{id} and GET /v1/tags/keys?prefix=.
/** Domains named by tag keys (GET /v1/tags/keys?prefix=domain): tag domain with a value, or key domain:X / domain=X, as the server reads them. */
export function domainNames(items) {
  const names = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const key = String(item?.key ?? '');
    if (key.toLowerCase() === 'domain') for (const value of item.values || []) { const name = String(value).trim(); if (name) names.add(name); }
    const named = /^domain[:=](.+)$/i.exec(key)?.[1]?.trim(); if (named) names.add(named);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}
// kind: catalog, schema, dataset (table; id = dataset id), column (id = catalog.schema.table.column), volume, view, function, model,
// job, pipeline, compute, notebook, dashboard. Pure helpers are exported so the tests can check bodies and limits.
import {request, change, segment, pagePath} from '../real/api.js';

// file, alert, tess_agent: items of the Workspace (DAT-248, WSP-11). query: the tags of the saved query itself (PUT /v1/queries/{id}/tags),
// the same ones the Queries list shows; a query tag is a plain text, shown as a key without value.
export const TAG_KINDS = ['catalog', 'schema', 'dataset', 'column', 'volume', 'view', 'function', 'model', 'job', 'pipeline', 'compute', 'notebook', 'dashboard', 'file', 'alert', 'tess_agent', 'query'];
export const TAG_LIMITS = Object.freeze({perObject: 50, length: 256});
const FORBIDDEN = /[.=<>%&?\\*/]/, CONTROL = /[\u0000-\u001f\u007f]/;

// rows: [{key, value}] as typed. Blank rows (no key and no value) are ignored. Returns {tags, error}.
export function validateTags(rows) {
  const tags = [], seen = new Set();
  for (const row of rows ?? []) {
    const key = String(row?.key ?? ''), value = String(row?.value ?? '');
    if (!key && !value) continue;
    if (!key) return {tags: [], error: phrase('Every tag needs a key.')};
    if (key !== key.trim()) return {tags: [], error: phrase`The key "${key.trim()}" cannot start or end with a space.`};
    if (key.length > TAG_LIMITS.length) return {tags: [], error: phrase`A key has at most ${TAG_LIMITS.length} characters.`};
    if (FORBIDDEN.test(key) || CONTROL.test(key)) return {tags: [], error: 'Tag key cannot include . = < > % & ? \\ or leading/trailing spaces'};
    if (value.length > TAG_LIMITS.length) return {tags: [], error: phrase`A value has at most ${TAG_LIMITS.length} characters.`};
    if (CONTROL.test(value)) return {tags: [], error: phrase('A value cannot contain control characters.')};
    if (seen.has(key)) return {tags: [], error: phrase`The key "${key}" is used more than once.`};
    seen.add(key);
    tags.push(value ? {key, value} : {key});
  }
  if (tags.length > TAG_LIMITS.perObject) return {tags: [], error: phrase`An object has at most ${TAG_LIMITS.perObject} tags.`};
  return {tags, error: null};
}
export const tagsBody = tags => ({tags: tags.map(tag => ({key: tag.key, ...(tag.value ? {value: tag.value} : {})}))});

const path = (kind, id) => {
  if (!TAG_KINDS.includes(kind)) throw new Error(phrase('This kind of object has no tags.'));
  if(typeof id!=='string'||!id.length||id.length>512||/[\u0000-\u001f\u007f]/.test(id))throw new Error(T.tagId);
  return `/v1/tags/${kind}/${encodeURIComponent(id)}`;
};
const view = ({body, etag}) => {
  if (!body || !Array.isArray(body.tags)) throw new Error(phrase('The server returned incompatible tags.'));
  return {tags: body.tags.map(tag => ({key: tag.key, value: tag.value ?? '', governed: tag.governed === true, system: tag.system === true})), revision: body.revision, etag: etag || `"${body.revision}"`};
};
// Saved query: read from its item of GET /v1/queries (tags and tagsRevision, the revision PUT asks in If-Match).
const QUERY_PAGES = 20;
const queryView = (tags, revision) => ({tags: tags.map(key => ({key, value: '', governed: false, system: false})), revision, etag: `"${revision}"`});
export const queryTagsBody = tags => ({tags: tags.map(tag => tag.value ? `${tag.key}:${tag.value}` : tag.key)});
async function queryTags(id, signal) {
  let cursor;
  for (let n = 0; n < QUERY_PAGES; n++) {
    const body = (await request(pagePath('/v1/queries', cursor, 200), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned incompatible tags.'));
    const found = body.items.find(item => item?.ref?.id === id);
    if (found) return queryView(Array.isArray(found.tags) ? found.tags : [], found.tagsRevision);
    cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null;
    if (!cursor) break;
  }
  throw Object.assign(new Error(phrase('This query is not available.')), {status: 404});
}
export const tagsApi = {
  async get(kind, id, signal) { if (kind === 'query') { path(kind, id); return queryTags(id, signal); } return view(await request(path(kind, id), {signal})); },
  // etag: the one of the last GET. System tags stay untouched on the server.
  async put(kind, id, tags, etag) {
    if (kind === 'query') { path(kind, id); const body = (await change(`/v1/queries/${segment(id)}/tags`, {method: 'PUT', body: queryTagsBody(tags), etag})).body; if (!body || !Array.isArray(body.tags)) throw new Error(phrase('The server returned incompatible tags.')); return queryView(body.tags, body.revision); }
    return view(await change(path(kind, id), {method: 'PUT', body: tagsBody(tags), etag}));
  },
  async keys(prefix = '', signal, valuePrefix) {
    const text=String(prefix).slice(0,256),params=new URLSearchParams();
    if(text)params.set('prefix',text);
    if(valuePrefix!==undefined)params.set('valuePrefix',String(valuePrefix).slice(0,256));
    const result=await request('/v1/tags/keys'+(params.size?'?'+params:''),{signal});
    if (!result.body || !Array.isArray(result.body.items)) throw new Error(phrase('The server returned incompatible tag keys.'));
    return result.body.items;
  },
};
