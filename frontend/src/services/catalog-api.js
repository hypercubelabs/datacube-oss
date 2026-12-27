// Catalog through the real API: catalogs, schemas, tables, table overview and sample rows. Nothing is invented
// locally. Every request and every response shape of the catalog lives in this file, so a contract change is a
// one-file fix. Pages are flat cursor pages: {items, nextCursor}; items carry `name`.
import {request, change, mutate, pagePath, segment} from '../real/api.js';
import {runsApi} from './runs-api.js';
import {checkpointGate} from '../components/checkpoint-gate.js';
import {CHECKPOINT_TEXT} from './checkpoints-api.js';
import {runFailureText} from '../real/run-errors.js';
import {personLabel, loadPeople} from './people.js';
import {volumesApi} from './volumes-api.js';
import {functions as functionsApi} from './governance-api.js';
import {phrase, intlLocale} from '../core/i18n.js';
import {metricViews} from './metric-views.js';
import {aiUsageApi} from './ai-usage-api.js';
import {foreignCatalogsApi} from './foreign-catalogs.js';
import {openSharingApi} from './open-sharing-api.js';

const MAX_PAGES = 20;
// Allow the server's 60 s execution budget plus time to queue and fetch the result.
const SAMPLE_DEADLINE_MS = 75000;
const SAMPLE_BUSY_RETRIES = 6;
const SAMPLE_BUSY_WAIT_MS = 2500;
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const done = () => { clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', done); resolve(); }, ms);
  signal?.addEventListener('abort', done, {once: true});
});
async function all(path, signal) {
  const items = [];
  let cursor;
  for (let n = 0; n < MAX_PAGES; n++) {
    const body = (await request(pagePath(path, cursor, 100), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible catalog page.'));
    items.push(...body.items);
    cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null;
    if (!cursor) break;
  }
  return items;
}
const nameOf = item => String(item?.name ?? item?.ref?.id ?? '');
const dateOf = item => item?.createdAt ?? item?.updatedAt ?? null;
// The API only brings the subject from the owner; when it is the one logged in, it shows the e-mail of the session instead of the opaque id.
const owner = item => { const id = item?.owner?.name ?? item?.owner?.id ?? item?.owner ?? item?.ownerSubjectId ?? null; return id ? (/^system(-|$)/i.test(String(id)) ? phrase('System user') : personLabel(id)) : null; };

// Destination of a new table (contract TableDestination). Names follow the Datacube Catalog rule: lowercase letters, digits and _.
export const TABLE_NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
export const destinationFields = ({catalog, schema, table, mode = 'create'}) => ({destination: {catalog, schema, table, mode}});

const certOf = item => ['certified', 'deprecated'].includes(item?.certification) ? item.certification : null;
const ownerId = item => item?.ownerSubjectId ?? null;
const catalogRow = item => ({id: nameOf(item), name: nameOf(item), type: 'Catalog', owner: owner(item), ownerId: ownerId(item), createdBy: item.createdBy ? personLabel(item.createdBy) : null, updatedBy: item.updatedBy ? personLabel(item.updatedBy) : null, updatedAt: item.updatedAt ?? null, refId: item.ref?.id ?? null, storageRoot: item.storageRoot ?? null, storageWorkspaceId: item.storageWorkspaceId ?? item.ref?.workspaceId ?? null, certification: certOf(item), createdAt: dateOf(item), state: item.state, description: item.description ?? item.comment ?? '', metadataRevision: item.metadataRevision ?? null, metadataWritable: item.tableType !== 'foreign', readOnly: item.tableType === 'foreign', ...(item.tableType === 'foreign' ? {tableType: 'Foreign'} : {})});
const schemaRow = (catalog, item) => ({id: `${catalog}.${nameOf(item)}`, name: nameOf(item), type: 'Schema', catalog, catalogName: catalog, owner: owner(item), ownerId: ownerId(item), createdBy: item.createdBy ? personLabel(item.createdBy) : null, updatedBy: item.updatedBy ? personLabel(item.updatedBy) : null, updatedAt: item.updatedAt ?? null, refId: item.ref?.id ?? null, storageRoot: item.storageRoot ?? null, certification: certOf(item), createdAt: dateOf(item), comment: item.comment ?? item.description ?? '', description: item.description ?? '', metadataRevision: item.metadataRevision ?? null, metadataWritable: true, readOnly: false});
const tableRow = (catalog, schema, item) => ({id: `${catalog}.${schema}.${nameOf(item)}`, name: nameOf(item), type: 'Table', catalog, schema, schemaName: schema, catalogName: catalog, owner: owner(item), ownerId: ownerId(item), certification: certOf(item), createdAt: dateOf(item), datasetId: item.dataset?.id ?? null, datasetRef: item.dataset?.kind === 'dataset' ? item.dataset : null, readOnly: false});
const textOrNull = value => { const text = String(value ?? '').trim(); return text ? text : null; };
const split = id => String(id).split('.');

const columnRow = (column, meta) => ({name: String(column.name), type: column.type === 'decimal' && column.precision != null ? `decimal(${column.precision},${column.scale ?? 0})` : String(column.type ?? '—'), comment: meta?.comment ?? column.comment ?? column.description ?? '', tags: meta?.tags ?? [], revision: meta?.revision ?? 1, mask: column.mask ?? meta?.mask ?? null});
function tableDetail(catalog, schema, body, etag) {
  const metas = new Map((body.columnMetadata ?? []).map(m => [m.name, m]));
  const columns = (body.columns ?? body.schema?.columns ?? []).map(column => columnRow(column, metas.get(column.name)));
  return {
    ...tableRow(catalog, schema, body), fullName: `${catalog}.${schema}.${nameOf(body)}`, columns, columnsObserved: true,
    state: body.quality ? phrase`Quality ${body.quality}` : '', tableType: body.tableType ?? 'Table', dataSource: body.format ?? body.dataSource ?? '',
    description: body.description ?? body.comment ?? '', tags: body.tags ?? [], rowFilter: body.rowFilter ?? null, createdBy: body.createdBy ? personLabel(body.createdBy) : null, updatedBy: body.updatedBy ? personLabel(body.updatedBy) : null, metadataRevision: body.metadataRevision ?? null, etag, metadataWritable: true, updatedAt: body.updatedAt ?? body.modifiedAt ?? null, raw: body,
  };
}
const fmt = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : null;
export const tableAbout = table => {
  const raw = table.raw ?? {};
  // Reference fields. Without the value in the API, the field does not appear.
  const rows = [[phrase('Created at'), fmt(table.createdAt)], [phrase('Created by'), raw.createdBy ? personLabel(raw.createdBy) : table.owner], [phrase('Storage location'), raw.storageLocation ?? '—'], [phrase('Table ID'), raw.tableId ?? raw.dataset?.id ?? table.datasetId ?? null], [phrase('Type'), phrase(table.tableType || 'Table')], [phrase('Updated at'), fmt(table.updatedAt)], [phrase('Updated by'), raw.updatedBy ? personLabel(raw.updatedBy) : table.owner]];
  return rows.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([label, value]) => ({label, value}));
};
// Table properties, with the keys the API returns.
export const tableProperties = table => {
  const raw = table.raw ?? {};
  if (raw.properties && typeof raw.properties === 'object' && Object.keys(raw.properties).length) return {Properties: Object.fromEntries(Object.entries(raw.properties).map(([k, v]) => [k, String(v)]))};
  const entries = [['format', raw.format], ['schemaVersion', raw.schemaVersion], ['classification', raw.classification], ['quality', raw.quality], ['version', raw.version], ['snapshot', raw.snapshot?.snapshotId], ['columns', table.columns?.length]].filter(([, v]) => v !== null && v !== undefined && v !== '');
  return entries.length ? {Properties: Object.fromEntries(entries.map(([k, v]) => [k, String(v)]))} : null;
};

const cell = value => value && typeof value === 'object' && 'type' in value && 'value' in value ? (value.type === 'null' ? null : value.value) : value;
function sampleRows(body, columns) {
  const names = (body.schema?.columns ?? columns).map(c => c.name);
  return (body.rows ?? []).map(row => Array.isArray(row) ? Object.fromEntries(names.map((n, i) => [n, cell(row[i])])) : Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cell(v)])));
}

// History and insights of a table's dataset (contract: GET /v1/datasets/{id}/history and /insights). The shapes stay here.
const historyRow = item => ({version: item.version, committedAt: item.committedAt, operation: item.operation ?? null, actor: item.actor ? personLabel(item.actor) : null, snapshot: item.snapshot?.snapshotId ?? null, rowCount: item.rowCount ?? null, byteCount: item.byteCount ?? null, producerRun: item.producerRun?.id ?? null});
export const popularityOf = insights => Number.isFinite(insights?.popularity) ? Math.max(0, Math.min(100, insights.popularity)) : null;
// System catalog (DAT-248, CON-12): tables that Datacube itself maintains (system.ai.gateway_usage). It comes from GET /v1/system-tables and only appears for those who can read
// them (workspace admin or admin metastore); the empty list goes away with the catalog. They're just reading: no editable metadata.
const systemTables = async signal => { try { return await aiUsageApi.tables(signal); } catch (error) { if (error?.name === 'AbortError') throw error; return []; } };
const systemTableBody = item => ({name: item.name, description: item.comment, columns: item.columns, tableType: 'System', owner: null});
const systemDetail = item => ({...tableDetail(item.catalog, item.schema, systemTableBody(item), null), tableType: 'System', metadataWritable: false, readOnly: true});
// Foreign table (DAT-248, CON-05, Warehouse Federation): detail of GET /v1/foreign-catalogs/{c}/tables/{s}/{t}; read only, origin = schema.tabela in external database.
const foreignTables = new Set();
const foreignDetail = body => ({...tableDetail(body.catalog, body.schema, {name: body.name, columns: body.columns, tableType: 'Foreign', ownerSubjectId: body.ownerSubjectId, createdAt: body.createdAt, dataset: body.dataset, dataSource: `${body.sourceSchema}.${body.sourceTable}`}, null), tableType: 'Foreign', metadataWritable: false, readOnly: true});
export const catalogApi = {
  // Explorer independent browser: one real page at a time, without truncate browsing.
  async assetPage({path = [], cursor = '', signal, asset = 'table'} = {}) {
    if(path.length>2||!path.every(part=>TABLE_NAME.test(part)))throw new Error(phrase('Invalid catalog path'));
    const [catalog,schema]=path;
    if(schema&&asset==='volume')return volumesApi.selectionPage(catalog,schema,{cursor,signal});
    const route=!catalog?'/v1/catalogs':!schema?`/v1/catalogs/${segment(catalog)}/schemas`:`/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}/tables`;
    const {body}=await request(pagePath(route,cursor,100),{signal});
    if(!body||!Array.isArray(body.items))throw new Error(phrase('The server returned an incompatible catalog page.'));
    return {items:body.items.map(item=>!catalog?catalogRow(item):!schema?schemaRow(catalog,item):tableRow(catalog,schema,item)),nextCursor:typeof body.nextCursor==='string'?body.nextCursor:''};
  },
  // Methadata only: the choice of a link does not open physical reading checkpoint.
  async selectionTable(catalog,schema,table,signal){
    try{const {body}=await request(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(table)}`,{signal});return tableRow(catalog,schema,body);}
    catch(error){if(error?.status===404)return null;throw error;}
  },
  // Metadata for suggestions: does not open dialogue or ask for physical data; the server reauthorizes and writes columns.
  async completionColumns(catalog,schema,table,signal){const {body}=await request(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(table)}`,{signal});return (body.columns??body.schema?.columns??[]).map(c=>({name:c.name,type:c.type}));},
  async history(datasetId, {cursor, limit = 50, signal} = {}) {
    await loadPeople(signal);
    const body = (await request(pagePath(`/v1/datasets/${segment(datasetId)}/history`, cursor, limit), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible history page.'));
    return {items: body.items.map(historyRow), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
  },
  async insights(datasetId, {signal} = {}) {
    const body = (await request(`/v1/datasets/${segment(datasetId)}/insights`, {signal})).body;
    if (!body || !Array.isArray(body.dailyReads)) throw new Error(phrase('The server returned incompatible insights.'));
    await loadPeople(signal);
    // The contract gives the saved query as a reference: the screen shows its name and opens it in the SQL Editor.
    const recentQueries = (body.recentQueries ?? []).slice(0, 10).map(item => ({run: item.run?.id ?? null, queryId: item.query?.id ?? null, subjectId: personLabel(item.subjectId), createdAt: item.createdAt}));
    return {recentQueries, frequentUsers: (body.frequentUsers ?? []).map(u => ({...u, subjectId: personLabel(u.subjectId)})), topUsers: (body.topUsers ?? body.frequentUsers ?? []).map(u => ({subjectId: personLabel(u.subjectId), queries: u.queries ?? u.reads ?? 0})), dailyReads: body.dailyReads, popularity: popularityOf(body), truncated: body.truncated === true};
  },
  async createCatalog(name) { return (await mutate('/v1/catalogs', {name})).body; },
  async listCatalogs({signal} = {}) {
    const rows = (await all('/v1/catalogs', signal)).map(catalogRow);
    return rows.some(row => row.name === 'system') || !(await systemTables(signal)).length ? rows : [...rows, {...catalogRow({name: 'system'}), readOnly: true}];
  },
  async listSchemas(catalog, signal) {
    if (catalog === 'system') { const items = await systemTables(signal); return [...new Set(items.map(item => item.schema))].map(name => ({...schemaRow('system', {name}), readOnly: true})); }
    return (await all(`/v1/catalogs/${segment(catalog)}/schemas`, signal)).map(item => schemaRow(catalog, item)); },
  async listTables(catalog, schema, signal) {
    if (catalog === 'system') return (await systemTables(signal)).filter(item => item.schema === schema).map(item => ({...tableRow('system', schema, {name: item.name}), tableType: 'System', readOnly: true}));
    return (await all(`/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}/tables`, signal)).map(item => { const row = tableRow(catalog, schema, item); if (row.readOnly && row.tableType === 'Foreign') foreignTables.add(row.id); return row; }); },
  // Children of a tree node. Catalog -> schemas; schema -> tables.
  async listChildren(id, {signal} = {}) {
    const [catalog, schema, table] = split(id);
    if (table) { const detail = await this.getTable(id, {signal}); return detail.columns.map(column => ({id: `${id}#${column.name}`, name: column.name, type: 'Column', dataType: column.type, readOnly: true})); }
    if (!schema) return this.listSchemas(catalog, signal);
    // Volumes of the schema; a refusal to list them never hides the tables.
    const quiet = error => { if (error?.name === 'AbortError') throw error; return []; };
    // Metric views of schema (DAT-248, R6A): the same source as the editor, search and queries (/v1/metric-views).
    const [tables, volumes, fns, metrics] = await Promise.all([this.listTables(catalog, schema, signal), volumesApi.list(catalog, schema, signal).catch(quiet), functionsApi.list(catalog, schema, signal).catch(quiet), metricViews.listInSchema(catalog, schema, {signal}).catch(quiet)]);
    return [...tables, ...volumes, ...fns.map(f => ({id: f.id, name: f.name, type: 'Function', catalog, schema, readOnly: true})), ...metrics];
  },
  async getObject(id, {signal} = {}) {
    const [catalog, schema] = split(id);
    const path = schema ? `/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}` : `/v1/catalogs/${segment(catalog)}`;
    try {
      const found = await request(path, {signal});
      return {...(schema ? schemaRow(catalog, found.body) : catalogRow(found.body)), etag: found.etag};
    } catch (error) { if (error?.status === 404) return null; throw error; }
  },
  // Creates a schema (POST /v1/catalogs/{catalog}/schemes, only the name); the comment then goes in the description.
  async createSchema(catalog, name, comment = '', {storageRoot = null} = {}) {
    const done = await mutate(`/v1/catalogs/${segment(catalog)}/schemas`, {name, ...(storageRoot ? {storageRoot} : {})});
    const created = schemaRow(catalog, done.body);
    if (comment) { const fresh = await this.getObject(created.id); await this.setNamespaceDescription(created.id, comment, fresh?.etag); }
    return created;
  },
  async getTable(id, {signal} = {}) {
    const [catalog, schema, table] = split(id);
    if (!table) throw new Error(phrase('Invalid table identifier.'));
    if (catalog === 'system') {
      const found = (await systemTables(signal)).find(item => item.schema === schema && item.name === table);
      if (!found) throw Object.assign(new Error(phrase('Table not found.')), {status: 404});
      return systemDetail(found);
    }
    // DAT-124: protected tables ask for a justification before they open; the server refuses without one.
    if (!(await checkpointGate('dataset', id, 'view'))) throw new Error(CHECKPOINT_TEXT.cancelled);
    if (foreignTables.has(id)) { const body = await foreignCatalogsApi.table(catalog, schema, table, signal).catch(() => null); if (body) return foreignDetail(body); }
    try {
      const found = await request(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(table)}`, {signal});
      return tableDetail(catalog, schema, found.body, found.etag);
    } catch (error) {
      // Opened by the address, before the list marks the table as foreign: the foreign detail is the second attempt.
      if (error?.status !== 404) throw error;
      const body = await foreignCatalogsApi.table(catalog, schema, table, signal).catch(() => null);
      if (body) { foreignTables.add(id); return foreignDetail(body); }
      // Shared table (DAT-248, CON-06): catalog created from a OpenSharing share; read only, source = share.schema.tabela in the provider.
      const shared = await openSharingApi.sharedTable(catalog, schema, table, signal).catch(() => null);
      if (!shared) throw error;
      foreignTables.add(id);
      return {...tableDetail(catalog, schema, {name: shared.name, columns: shared.columns, tableType: 'Shared', ownerSubjectId: shared.ownerSubjectId, createdAt: shared.createdAt, dataset: shared.dataset, dataSource: `${shared.share}.${shared.shareSchema}.${shared.shareTable}`}, null), tableType: 'Shared', metadataWritable: false, readOnly: true};
    }
  },
  // Descriptions, comments and tags (contract: NamespaceMetadataRequest, TableMetadataRequest, TableColumnMetadataRequest). Empty text is sent as null.
  async setNamespaceDescription(id, description, etag) {
    const [catalog, schema] = split(id);
    const path = schema ? `/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}` : `/v1/catalogs/${segment(catalog)}`;
    const done = await request(path, {method: 'PUT', body: {description: textOrNull(description)}, etag, key: crypto.randomUUID()});
    return schema ? schemaRow(catalog, done.body) : catalogRow(done.body);
  },
  async setTableMetadata(id, {description, tags}, etag) {
    const [catalog, schema, table] = split(id);
    const done = await request(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(table)}`, {method: 'PUT', body: {description: textOrNull(description), tags}, etag, key: crypto.randomUUID()});
    return tableDetail(catalog, schema, done.body, done.etag);
  },
  async setColumnMetadata(id, column, {comment, tags}, revision) {
    const [catalog, schema, table] = split(id);
    const done = await request(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(table)}/columns/${segment(column)}`, {method: 'PUT', body: {comment: textOrNull(comment), tags}, etag: `"${revision}"`, key: crypto.randomUUID()});
    return done.body;
  },
  // 200 carries rows; 202 carries a run whose result is read from /v1/results/{run}.
  async sample(table, {limit = 50, signal} = {}) {
    // Total sample time (DAT-146): never stays on the skeleton forever; when bursting, it becomes friendly phrase with "Try again".
    const deadline = new AbortController(), cut = setTimeout(() => deadline.abort(), SAMPLE_DEADLINE_MS);
    const forward = () => deadline.abort();
    signal?.addEventListener('abort', forward, {once: true});
    try {
      const [catalog, schema, name] = split(table.id);
      // DAT-153: 429 here means the compute is making room for the sample (an idle pool is being released). Retry quietly inside the deadline.
      let found;
      for (let attempt = 0; ; attempt++) {
        try { found = await request(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(name)}/sample?limit=${limit}`, {signal: deadline.signal}); break; }
        catch (error) {
          if (error?.status !== 429 || attempt >= SAMPLE_BUSY_RETRIES) throw error.status === 429 ? new Error(phrase('The compute is busy making room for the sample. Try again in a moment.')) : error;
          await wait(SAMPLE_BUSY_WAIT_MS, deadline.signal);
        }
      }
      if (found.status !== 202) return {rows: sampleRows(found.body, table.columns)};
      let run = found.body.run ?? found.body;
      const id = run?.ref?.id;
      if (!id) throw new Error(phrase('The server returned an incompatible sample response.'));
      while (!['succeeded', 'failed', 'canceled', 'expired'].includes(run.state)) {
        await wait(1000, deadline.signal);
        run = (await runsApi.get(id, deadline.signal)).run;
      }
      if (run.state !== 'succeeded') throw new Error(runFailureText(run, 'sample'));
      return {rows: sampleRows(await runsApi.result(id, undefined, deadline.signal), table.columns), runId: id};
    } catch (error) {
      if (signal?.aborted) throw error;
      if (deadline.signal.aborted) throw new Error(phrase('The sample is taking longer than expected. Try again in a moment.'));
      throw error;
    } finally {
      clearTimeout(cut);
      signal?.removeEventListener('abort', forward);
    }
  },
};

// DROP TABLE. Deleting needs the ETag of the table's GET.
catalogApi.deleteTable = async function (table) {
  if (!table?.etag) throw new Error(phrase('Reload the table before deleting it.'));
  const [catalog, schema, name] = split(table.id);
  await change(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(name)}`, {method: 'DELETE', etag: table.etag});
};
