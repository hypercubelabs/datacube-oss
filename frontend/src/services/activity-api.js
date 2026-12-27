// Recents and favorites of the signed-in person, through the real API. Items are tables (dataset), saved
// queries and runs; the server checks access item by item and never returns a title without access.
import {phrase} from '../core/i18n.js';
import {request, mutate, pagePath, segment} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';
import {objectHref} from './object-links.js';

// Types the Recents filter lists (the reference product order). Only the ones this installation has are enabled.
export const SUPPORTED_TYPES = Object.freeze(['Metric view', 'Table', 'Query', 'Schema', 'Catalog', 'Folder', 'Run', 'Notebook', 'Job', 'Dashboard', 'Tess Agent', 'Alert', 'Volume', 'ETL Pipeline', 'Ingestion pipeline', 'File', 'Experiment', 'Model', 'Function', 'App', 'Visual data prep', 'Migration Project', 'Serving endpoint']);
export const RECENT_TYPES = Object.freeze([['Metric views', 'Metric view'], ['Notebooks', 'Notebook'], ['Jobs', 'Job'], ['Files', 'File'], ['Queries', 'Query'], ['Tables', 'Table'], ['Dashboards', 'Dashboard'], ['Volumes', 'Volume'], ['Schemas', 'Schema'], ['Catalogs', 'Catalog'], ['Folders', 'Folder'], ['Runs', 'Run'], ['Pipelines', 'ETL Pipeline'], ['Ingestion pipelines', 'Ingestion pipeline'], ['Tess Agents', 'Tess Agent'], ['Apps', 'App'], ['Experiments', 'Experiment'], ['Models', 'Model'], ['Endpoints', 'Serving endpoint'], ['Functions', 'Function'], ['Alerts', 'Alert'], ['Libraries', 'Library'], ['Visual data preps', 'Visual data prep'], ['Migration Projects', 'Migration Project']]);
const KINDS = {metric_view: {type: 'Metric view', resource: 'metric_view'}, table: {type: 'Table', resource: 'dataset'}, query: {type: 'Query', resource: 'query'}, run: {type: 'Run', resource: 'run'}, schema: {type: 'Schema', resource: 'schema'}, catalog: {type: 'Catalog', resource: 'catalog'}, folder: {type: 'Folder', resource: 'folder'}, notebook: {type: 'Notebook', resource: 'notebook'}, dashboard: {type: 'Dashboard', resource: 'app'}, alert: {type: 'Alert', resource: 'alert'}, job: {type: 'Job', resource: 'job'}, genie_agent: {type: 'Tess Agent', resource: 'genie_agent'}, pipeline: {type: 'ETL Pipeline', resource: 'pipeline'}, volume: {type: 'Volume', resource: 'volume'}, file: {type: 'File', resource: 'file'}, function: {type: 'Function', resource: 'function'}, connector: {type: 'Ingestion pipeline', resource: 'connector'}};
const RESOURCE_TO_KIND = {metric_view: 'metric_view', dataset: 'table', query: 'query', run: 'run', notebook: 'notebook', app: 'dashboard', alert: 'alert', job: 'job', genie_agent: 'genie_agent', pipeline: 'pipeline', volume: 'volume', file: 'file', function: 'function', connector: 'connector'};
Object.assign(KINDS, {hosted_app:{type:'App',resource:'hosted_app'}});
RESOURCE_TO_KIND.hosted_app='hosted_app';
// DAT-248 (SRH-03): Server endpoint (AI Gateway model) records the visit when opening the detail and opens in #/ai-gateway?tab=endpoints&id=.
Object.assign(KINDS, {serving_endpoint: {type: 'Serving endpoint', resource: 'serving_endpoint'}});
RESOURCE_TO_KIND.serving_endpoint='serving_endpoint';
// DAT-248 (ONT-03): Favorite object type in Ontology Manager opens on the type page.
Object.assign(KINDS, {object_type: {type: 'Object type', resource: 'object-type'}});
// DAT-248 (OBJ-05): Favorite object on the object page; opens on its page (the type is the server id prefix).
Object.assign(KINDS, {object: {type: 'Object', resource: 'object'}});
// DAT-248 (WSP-10): App that is not a panel: Workshop module (app) and Quiver analysis (analysis), with the types that Workspace shows.
Object.assign(KINDS, {app: {type: 'Application', resource: 'app'}, analysis: {type: 'Analysis', resource: 'app'}});
// DAT-248 (SRH-03): experiment and model registered appear in recent and Type filter (the function has already entered the Catalog).
Object.assign(KINDS, {experiment: {type: 'Experiment', resource: 'experiment'}, model: {type: 'Model', resource: 'model'}, 'migration-project': {type: 'Migration Project', resource: 'migration-project'}});
// DAT-281 (VDP-05): favorite visual preparation (catalogue pipeline) opens in Visual data prep.
Object.assign(KINDS, {visual_preparation: {type: 'Visual data prep', resource: 'pipeline'}});
const MAX_PAGES = 4;

const check = body => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible activity page.'));
  return body;
};
const ago = value => {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000));
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return phrase`${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return phrase`${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return phrase`${days} day${days === 1 ? '' : 's'} ago`;
};
// Short name and gray subtitle of an item. The server sends name and path; older answers only carry the title, which is
// the full table name (catalog.schema.table), a query id or a run id.
export const describeItem = item => {
  const parts = String(item.title ?? '').split('.');
  const name = item.name ?? (item.kind === 'table' ? parts.at(-1) : item.title);
  const path = item.path ?? (item.kind === 'table' ? parts.slice(0, -1).join('.') : '');
  return {name, path};
};
// Where an item opens: tables, schemas and catalogs in the Catalog Explorer, queries in the SQL Editor, folders in Workspace, runs in Runs.
export const destination = item => {
  const {name, path} = describeItem(item), id = encodeURIComponent(item.resource.id);
  if (item.kind === 'object') return objectHref(String(item.resource.id).split(':')[0], item.resource.id);
  if (item.kind === 'metric_view') return '#/catalog?metric=' + id;
  if (item.kind === 'hosted_app') return '#/apps/' + encodeURIComponent(name);
  if (item.kind === 'table') return '#/catalog?table=' + encodeURIComponent(path ? path + '.' + name : item.title) + '&tab=Overview';
  if (item.kind === 'schema') return '#/catalog?schema=' + encodeURIComponent(path ? path + '.' + name : item.resource.id);
  if (item.kind === 'catalog') return '#/catalog?catalog=' + encodeURIComponent(name || item.resource.id);
  if (item.kind === 'folder') return '#/workspace?folder=' + id;
  if (item.kind === 'query') return '#/editor?id=' + id;
  if (item.kind === 'notebook') return '#/editor?id=nb-' + id;
  if (item.kind === 'dashboard') return '#/dashboards?id=' + id;
  if (item.kind === 'alert') return '#/alerts?id=' + id;
  if (item.kind === 'job') return '#/jobs-and-pipelines?id=' + id;
  if (item.kind === 'genie_agent') return '#/genie-agents?id=' + id;
  if (item.kind === 'visual_preparation') return '#/visual-data-prep?id=' + id;
  if (item.kind === 'connector') return '#/data-ingestion?connectors=true&id=' + id;
  if (item.kind === 'pipeline') return '#/jobs-and-pipelines?pipeline=' + id;
  if (item.kind === 'volume') return '#/catalog?volume=' + encodeURIComponent(path ? path + '.' + name : item.title);
  if (item.kind === 'file') return '#/editor?id=file-' + id;
  if (item.kind === 'function') return '#/catalog?function=' + encodeURIComponent(item.resource.id);
  if (item.kind === 'object_type') return '#/ontology?view=type&t=' + id;
  if (item.kind === 'app') return '#/workshop?mode=app&id=' + id;
  if (item.kind === 'analysis') return '#/quiver?open=' + id;
  if (item.kind === 'experiment') return '#/experiments?id=' + id;
  if (item.kind === 'migration-project') return '#/migration-project?project=' + id;
  if (item.kind === 'serving_endpoint') return '#/ai-gateway?tab=endpoints&id=' + id;
  if (item.kind === 'model') return '#/models?id=' + id;
  return '#/runs?id=' + id;
};
export const row = item => { const {name, path} = describeItem(item); return {entry: {at: item.at}, resource: {id: item.resource.id, name, type: KINDS[item.kind]?.type ?? item.kind, favorite: item.favorite, kind: item.resource.kind}, path, destination: destination(item)}; };
const key = (resourceKind, id) => resourceKind + ':' + id;

async function pages(path, signal, {kind, maxPages = MAX_PAGES} = {}) {
  const items = [];
  const seen = new Set();
  let cursor;
  for (let n = 0; n < maxPages; n++) {
    const page = pagePath(path, cursor, 100);
    const url = kind ? page + '&kind=' + segment(kind) : page;
    const body = check((await request(url, {signal})).body);
    items.push(...body.items);
    cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null;
    if (!cursor) break;
    if (seen.has(cursor)) throw new Error(phrase('Repeated activity cursor'));
    seen.add(cursor);
  }
  return items;
}
export const activityApi = {
  recents: signal => pages('/v1/recents', signal),
  favorites: signal => pages('/v1/favorites', signal),
  hostedAppFavorites: signal => pages('/v1/favorites', signal, {kind:'hosted_app',maxPages:Infinity}),
  // The set of favorite items as 'dataset:id' / 'query:id' / 'run:id'.
  async favoriteKeys(signal) { return new Set((await this.favorites(signal)).map(item => key(item.resource.kind, item.resource.id))); },
  // Registers an opening. Never blocks or breaks the screen that was opened; the server is idempotent per minute.
  record(resourceKind, id) {
    const who = sessionInfo.get();
    if (!who.tenantId || !who.workspaceId || !id) return Promise.resolve();
    return mutate('/v1/recents', {resource: {tenantId: who.tenantId, workspaceId: who.workspaceId, kind: resourceKind, id: String(id), version: 'current'}}).then(() => undefined, () => undefined);
  },
  async setFavorite(resourceKind, id, on) {
    const path = `/v1/favorites/${segment(resourceKind)}/${segment(String(id))}`;
    return (await request(path, {method: on ? 'PUT' : 'DELETE'})).body;
  },
};
export const favoriteKey = key;
export const itemKey = item => key(item.resource.kind, item.resource.id);

const MINIMUM = {'1': 86400000, '7': 7 * 86400000};
// The Recents screen: server data, with search, type and period applied to the loaded items.
export const recents = {
  async load({query = '', types = [], period = '', signal} = {}) {
    const items = (await activityApi.recents(signal)).map(row);
    const q = query.trim().toLowerCase(), minimum = MINIMUM[period] ? Date.now() - MINIMUM[period] : 0;
    return items.filter(({resource, entry}) => (!q || resource.name.toLowerCase().includes(q)) && (!types.length || types.includes(resource.type)) && (!minimum || Date.parse(entry.at) >= minimum));
  },
};
// Home: Suggested = what was opened most recently, Favorites = starred items; Popular and What's new have on date.
export async function homeItems(category, signal) {
  if (category !== 'Suggested' && category !== 'Favorites') return [];
  const items = category === 'Suggested' ? await activityApi.recents(signal) : await activityApi.favorites(signal);
  return items.slice(0, 10).map(item => { const {name, path} = describeItem(item); return {id: item.resource.id, name, type: KINDS[item.kind]?.type ?? item.kind, folder: path, viewed: ago(item.at), href: destination(item), resourceKind: item.resource.kind}; });
}
export const resourceKindOf = kind => KINDS[kind]?.resource ?? kind;
export const kindOfResource = resourceKind => RESOURCE_TO_KIND[resourceKind];
