// Global search through GET /v1/search. The server returns only what the signed-in subject may read.
// Pure helpers (params, type mapping, links) are exported so the tests can check them without a browser.
import {request} from '../real/api.js';
import {personLabel, loadPeople} from './people.js';
import {sessionInfo} from '../core/session-info.js';
import {catalogApi} from './catalog-api.js';
import {objectHref, objectKeyOf} from './object-links.js';
import {ontologyApi} from './ontology-api.js';
import {objectLabel} from './object-label.js';
import {phrase, t} from '../core/i18n.js';

// Screen label of a type <-> type the server filters by. Types the server does not index are not listed here.
export const TYPES = [
  ['Table', 'table'], ['Schema', 'schema'], ['Catalog', 'catalog'], ['Query', 'query'], ['Dashboard', 'dashboard'], ['Alert', 'alert'],
  ['Job', 'job'], ['Notebook', 'notebook'], ['Volume', 'volume'], ['Folder', 'folder'], ['Object type', 'object-type'], ['Action type', 'action-type'],
  // DAT-248 (SRH-02): types that the index already has and that open on a Datacube screen (visual preparation is a pipeline that the owner brand).
  ['File', 'file'], ['Function', 'function'], ['Pipeline', 'pipeline'], ['Visual data prep', 'visual-prep'], ['Tess Agent', 'tess_agent'],
  // DAT-248 (GOV-01): the folder linked to a repository (the owner marks metadata.kind 'git-folder') and the metric view.
  ['Git folder', 'git-folder'], ['Metric view', 'metric_view'],
  // DAT-248 (SRH-02, GOV-01): the registered model of Catalog, which opens in Models.
  ['Model', 'model'], ['Migration Project', 'migration-project'],
  // DAT-248 (SRH-02): Hosted Apps (PR #687); Workshop and Quiver continue to appear as an unfiltered App.
  ['App', 'hosted_app'],
];
export const SERVER_TYPES = TYPES.map(([, server]) => server);
export const supportedType = label => TYPES.some(([name]) => name === label);
// app = Workshop module and analysis = Quiver analysis (the server separates by type from the document); the search continues to call both App.
const LABEL = {table: 'Table', dataset: 'Table', schema: 'Schema', catalog: 'Catalog', query: 'Query', dashboard: 'Dashboard', app: 'App', analysis: 'App', hosted_app: 'App', alert: 'Alert', job: 'Job', notebook: 'Notebook', volume: 'Volume', folder: 'Folder', 'object-type': 'Object type', object: 'Object', action: 'Action type', 'action-type': 'Action type', 'object-interface': 'Interface', automation: 'Automation', file: 'File', function: 'Function', pipeline: 'Pipeline', 'visual-prep': 'Visual data prep', 'git-folder': 'Git folder', metric_view: 'Metric view', model: 'Model', 'migration-project': 'Migration Project', tess_agent: 'Tess Agent'};
export const typeLabel = kind => LABEL[kind] || kind;
export const serverTypes = labels => [...new Set(labels.map(label => TYPES.find(([name]) => name === label)?.[1]).filter(Boolean))];

// The request: types and dates are only sent when chosen; q only when there is text (an empty search lists the person's recents first).
// kinds: server types ordered directly, without screen label (Object Explorer asks only 'object').
const LOCATION = /^[A-Za-z_][A-Za-z0-9_]{0,119}(\.[A-Za-z_][A-Za-z0-9_]{0,119})?$/;
export function searchParams({scope = '', query = '', types = [], kinds = [], owner = '', after = '', before = '', mode = 'fulltext', sort = 'relevance', cursor = '', limit = 20, certification = '', queryableOnly = false, tags = [], domain = '', location = '',owners=[],certifications=[],domains=[],locations=[],tagAny=[]} = {}) {
  const q = String(query).trim();
  if (scope && !['current', 'all'].includes(scope)) throw new Error(phrase('Unknown search scope.'));
  if (q.length > 256) throw new Error(phrase('Use up to 256 characters.'));
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  const server = [...new Set([...serverTypes(types), ...kinds.filter(kind => /^[a-z][a-z_-]{0,63}$/.test(kind))])];
  if (server.length) params.set('types', server.join(','));
  if (owner) params.set('owner', owner);
  if (['certified', 'deprecated'].includes(certification)) params.set('certification', certification);
  if (queryableOnly) params.set('queryableOnly', 'true');
  // tag: key or key:value; every tag sent must match the current metadata of the object (DAT-248, CAT-18).
  for (const tag of tags.slice(0, 50)) if (typeof tag === 'string' && tag.length >= 1 && tag.length <= 513) params.append('tag', tag);
  // domain: the domain tag of the object (same rule as Discover); location: the catalog or catalog.schema that holds it (CAT-18).
  const domainText = String(domain ?? '').trim();
  if (domainText && domainText.length <= 256) params.set('domain', domainText);
  if (LOCATION.test(String(location ?? ''))) params.set('location', location);
  for(const [name,values,maxLength,maxItems] of [['owners',owners,128,20],['certifications',certifications,20,20],['domains',domains,256,20],['locations',locations,241,20],['tagAny',tagAny,1025,50]]){
    if(!Array.isArray(values)||values.length>maxItems||values.some(value=>typeof value!=='string'||!value||value.length>maxLength||value.includes('\u0000')))throw new Error(t('assetFilters.invalid'));
    for(const value of values)params.append(name,value);
  }
  const day = (value, end) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : '';
  if (day(after)) params.set('updatedAfter', day(after));
  if (day(before, true)) params.set('updatedBefore', day(before, true));
  // DAT-248 (GOV-06): only sent when chosen; the server decides which workspaces the person may see (default all).
  if (scope) params.set('scope', scope);
  params.set('mode', mode === 'prefix' ? 'prefix' : 'fulltext');
  params.set('sort', sort === 'title' ? 'title' : 'relevance');
  if (cursor) params.set('cursor', cursor);
  params.set('limit', String(Math.max(1, Math.min(Number(limit) || 20, 200))));
  return params;
}

// Where each kind opens. A table is opened by its full name (catalog.schema.table), which the server keeps in path + name.
export function hrefFor(item) {
  const id = encodeURIComponent(item.resource.id), kind = item.kind, name = item.name, path = typeof item.path === 'string' ? item.path : '';
  if (kind === 'table' || kind === 'dataset') {
    const full = path.split('.').length >= 3 ? path : path ? `${path}.${name}` : '';
    return full ? '#/catalog?table=' + encodeURIComponent(full) : '#/catalog';
  }
  if (kind === 'catalog') return '#/catalog?catalog=' + encodeURIComponent(name);
  if (kind === 'schema') return '#/catalog?schema=' + encodeURIComponent(path ? `${path}.${name}` : name);
  if (kind === 'volume') return '#/catalog?volume=' + id;
  if (kind === 'query') return '#/editor?id=' + id;
  if (kind === 'notebook') return '#/editor?id=nb-' + id;
  if (kind === 'dashboard') return '#/dashboards?id=' + id;
  if (kind === 'alert') return '#/alerts?id=' + id;
  if (kind === 'pipeline') return '#/jobs-and-pipelines?pipeline=' + id;
  if (kind === 'visual-prep') return '#/visual-data-prep?id=' + id;
  if (kind === 'function') return '#/catalog?function=' + id;
  if (kind === 'metric_view') return '#/catalog?metric=' + id;
  if (kind === 'migration-project') return '#/migration-project?project=' + id;
  if (kind === 'hosted_app') return '#/apps/' + encodeURIComponent(name);
  if (kind === 'model') return '#/models?id=' + id;
  if (kind === 'tess_agent') return '#/genie-agents?id=' + id;
  if (kind === 'job') return '#/jobs-and-pipelines?id=' + id;
  if (kind === 'folder' || kind === 'git-folder') return '#/workspace?folder=' + id;
  if (kind === 'file') return '#/editor?id=file-' + id;
  if (kind === 'object-type') return '#/ontology?view=type&t=' + id;
  if (kind === 'object') { const [type, ...rest] = item.resource.id.split(':'); return rest.length ? objectHref(type, item.resource.id) : '#/explorer'; }
  if (kind === 'object-interface') return '#/ontology?view=interface&id=' + id;
  if (kind === 'action' || kind === 'action-type') return '#/actions?a=' + id;
  if (kind === 'automation') return '#/automate?id=' + id;
  if (kind === 'app') return '#/workshop?mode=app&id=' + id;
  if (kind === 'analysis') return '#/quiver?open=' + id;
  return '#/home';
}

// When the feature has no description, the index saves the type itself in the snippet, sometimes with the classification ("app internal" on a
// dashboard). This is not a description: the line shows the name of the type as the screen calls it.
const PLACEHOLDER = /^(.+?)(?: (?:public|internal|restricted))?$/;
const spaced = kind => String(kind ?? '').replace(/[_-]/g, ' ');
export function descriptionOf(item) {
  const text = String(item.snippet ?? '').trim(), marker = PLACEHOLDER.exec(text)?.[1];
  // Objects and object types: snippet are technical names for the search to find; the line shows the type (labelOntologyRows swaps by type name).
  if (!text || item.kind === 'object' || item.kind === 'object-type' || text === 'action definition' || marker && [item.kind, item.resource?.kind].some(kind => kind && (kind === marker || spaced(kind) === marker))) return typeLabel(item.kind);
  return text;
}

export function rowOf(item) {
  const modified = item.updatedAt ? new Date(item.updatedAt) : null;
  return {
    id: `${item.resource.kind}:${item.resource.id}`, resourceId: item.resource.id, workspaceId:item.resource.workspaceId, name: item.name || item.title, type: typeLabel(item.kind), kindName: item.kind, path: typeof item.path === 'string' ? item.path : '',
    owner: item.ownerSubjectId ? personLabel(item.ownerSubjectId) : '', ownerId: item.ownerSubjectId || '', modified: modified && !Number.isNaN(modified.getTime()) ? modified.toISOString() : '',
    href: hrefFor(item), resolve: (item.kind === 'table' || item.kind === 'dataset') && !(typeof item.path === 'string' && item.path) ? item.resource.id : '', viewed: null, description: descriptionOf(item), title: item.title, snippet: item.snippet,
    // kind 'listing' makes the original search UI navigate straight to href instead of resolving local resources.
    kind: 'listing',
  };
}

// Objects and object types in the search. The guard index only metadata (the type and key of the object), then the type name and the title of
// the object come from the ontology API, which applies the policy of those who read. What cannot be read stays as the index gave.
export async function labelOntologyRows(rows, signal, api = ontologyApi) {
  const ontology = rows.filter(row => row.kindName === 'object' || row.kindName === 'object-type');
  if (!ontology.length) return rows;
  const typeIdOf = row => row.kindName === 'object-type' ? row.resourceId : row.resourceId.slice(0, row.resourceId.indexOf(':'));
  const types = new Map();
  await Promise.all([...new Set(ontology.map(typeIdOf))].map(async id => {
    try { types.set(id, await api.type(id, {limit: 1, signal})); } catch (error) { if (signal?.aborted) throw error; }
  }));
  const objects = ontology.filter(row => row.kindName === 'object' && types.has(typeIdOf(row)));
  // Few readings at a time: the popup page has 8 lines and the results page, 30.
  for (let at = 0; at < objects.length; at += 6) await Promise.all(objects.slice(at, at + 6).map(async row => {
    const type = types.get(typeIdOf(row)), key = objectKeyOf(type.id, row.resourceId);
    let properties = null;
    try { properties = (await api.object(row.resourceId, signal)).properties; } catch (error) { if (signal?.aborted) throw error; }
    row.name = objectLabel(type, properties, key);
    row.description = type.displayName;
    // Two objects may have the same title: the short line of search says the type and key.
    row.subtitle = String(key) === row.name ? type.displayName : `${type.displayName} · ${key}`;
  }));
  for (const row of ontology) if (row.kindName === 'object-type' && types.has(row.resourceId)) row.name = types.get(row.resourceId).displayName;
  return rows;
}

export const searchApi = {
  // The original screens call list({query,type,mine,recent,limit,signal}); type is a comma list of screen labels.
  async page(options = {}) {
    const {type = '', mine = false, signal} = options;
    const labels = String(type).split(',').map(value => value.trim()).filter(Boolean);
    const owner = options.owner || (mine ? sessionInfo.get().subjectId : '');
    const params = searchParams({...options, types: labels, owner, sort: options.sort || (options.recent ? 'relevance' : 'relevance')});
    const body = (await request('/v1/search?' + params, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible search result.'));
    await loadPeople(signal);
    const items = body.items.map(rowOf);
    if (options.labels !== false) await labelOntologyRows(items, signal);
    return {items, nextCursor: body.page?.nextCursor || null};
  },
  async list(options = {}) { return (await this.page(options)).items; },
};

// A table the index lists without its namespace is found by its dataset id among the catalogs the person can read.
const found = new Map();
export async function resolveDataset(datasetId, signal) {
  if (found.has(datasetId)) return found.get(datasetId);
  for (const catalog of await catalogApi.listCatalogs({signal})) {
    for (const schema of await catalogApi.listSchemas(catalog.id ?? catalog.name, signal)) {
      const table = (await catalogApi.listTables(schema.catalog ?? catalog.name, schema.name, signal)).find(row => row.datasetId === datasetId);
      if (table) { const href = '#/catalog?table=' + encodeURIComponent(table.id); found.set(datasetId, href); return href; }
    }
  }
  return '#/catalog';
}
