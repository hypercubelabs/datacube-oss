// Screen test (Node with DOM minimum) front R3A: Lineage tab and external metadata "Create lineage relationship" dialogue,
// External methadata as lineage graph node, and external volume (CAT-26) files. Rounded by r3a-bodies.test.mjs; It comes out with code different from zero on the first failure.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/catalog'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const {connectionsState, connectionsPage, CCA, CCI, externalDataRoute, loadExternalDataRoute} = await import(base + 'actions/catalog-connections.js');
const {metadataApi, lineageApi} = await import(base + 'services/external-data-api.js');
const {dataModel, hrefOf} = await import(base + 'services/dx-lineage.js');
const {lineageRows} = await import(base + 'services/lineage-assets.js');

S.ui.route = 'catalog'; S.ui.params = {};
S.ui.catalog.destination = 'Connections';
const u = connectionsState();
const item = {ref: {id: 'xm-1'}, name: 'sales_dashboard', systemType: 'tableau', entityType: 'Dashboard', url: null, description: null, columns: ['id'], ownerSubjectId: 'admin', createdBy: 'admin', createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z', revision: 1, etag: '"1"'};
Object.assign(u, {tab: 'metadata', metadata: {status: 'ready', items: [item, {...item, name: 'orders_topic', ref: {id: 'xm-2'}}], error: null}});
u.detail = {kind: 'metadata', name: 'sales_dashboard', status: 'ready', error: null, item, tab: 'overview', lineage: {status: 'ready', error: null, items: [
  {id: 'l-1', externalMetadata: 'sales_dashboard', direction: 'upstream', target: {kind: 'table', name: 'xl.data.orders'}, columnMappings: [{source: 'id', target: 'id'}], properties: {}, createdBy: 'ana', createdAt: '2026-11-02T10:00:00Z'},
  {id: 'l-2', externalMetadata: 'sales_dashboard', direction: 'downstream', target: {kind: 'external_metadata', name: 'orders_topic'}, columnMappings: [], properties: {}, createdBy: 'ana', createdAt: '2026-11-02T10:00:00Z'},
]}};
let html = connectionsPage();
expect(/data-a="xdLineageOpen"/.test(html) && !/disabled[^>]*data-a="xdLineageOpen"/.test(html), 'Create lineage relationship linked to External Metadata page');
expect(/data-a="xdDetailTab" data-value="lineage"/.test(html), 'Lineage tab on page');
CCA.xdDetailTab({dataset: {value: 'lineage'}});
expect(location.hash === '#/catalog?externalMetadata=sales_dashboard&tab=Lineage', 'Lineage tab save destination at address');
// The DOM stub does not dispatch hashchange: hydrate the route through the same loader the Catalog calls.
const originalGet = metadataApi.get, originalLineage = lineageApi.list, relationships = u.detail.lineage.items;
metadataApi.get = async () => item; lineageApi.list = async () => relationships;
S.ui.params = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1]));
await loadExternalDataRoute(externalDataRoute(S.ui.params));
await CCA.xdLineageReload();
html = connectionsPage();
expect(html.includes('href="#/catalog?table=xl.data.orders"'), 'table line opens table');
expect(html.includes('href="#/catalog?externalMetadata=orders_topic"'), 'line of the other External metadata opens the record');
expect(/data-a="xdLineageDeleteOpen" data-id="l-1"/.test(html), 'Each connection has Delete');
expect(html.includes('id → id'), 'column mapping in list');
await CCA.xdLineageOpen();
html = connectionsPage();
expect(/data-submit="xdLineageCreate"/.test(html) && /name="direction" value="upstream"/.test(html) && /name="direction" value="downstream"/.test(html), 'Upstream and Downstream dialogue');
expect(/<select name="kind"[^>]*>.*value="table".*value="external_metadata"/s.test(html), 'Object type: Table e External metadata');
expect(/name="table"/.test(html), 'Table asks for full name');
CCI.xdLineageField({dataset: {name: 'kind'}, value: 'external_metadata'});
html = connectionsPage();
expect(/<select name="metadata"/.test(html) && html.includes('value="orders_topic"') && !/value="sales_dashboard"/.test(html.slice(html.indexOf('name="metadata"'))), 'External metadata lists other records without itself');
expect(/<details class="cc-advanced"/.test(html) && /name="columnMappings"/.test(html) && /name="properties"/.test(html), 'Advanced with columns and properties');
CCA.xdLineageClose();
CCA.xdLineageDeleteOpen({dataset: {id: 'l-2'}});
expect(/data-submit="xdLineageDelete"/.test(connectionsPage()), 'Delete confirmation');
CCA.xdLineageDeleteClose();
metadataApi.get = originalGet; lineageApi.list = originalLineage;

// Graph: External metadata that only feeds the table is Source; what gets from it is Application; the link opens the Lineage tab.
const graph = {nodes: [
  {id: 'dataset:d1', kind: 'dataset', resourceId: 'd1', workspaceId: 'w', name: 'xl.data.orders', catalog: 'xl', schema: 'data', table: 'orders'},
  {id: 'external:x1', kind: 'external', resourceId: 'x1', workspaceId: 'w', name: 'orders_topic', adapter: 'kafka'},
  {id: 'external:x2', kind: 'external', resourceId: 'x2', workspaceId: 'w', name: 'sales_dashboard', adapter: 'tableau'},
], edges: [{from: 'external:x1', to: 'dataset:d1', relation: 'dependency'}, {from: 'dataset:d1', to: 'external:x2', relation: 'dependency'}], truncated: false};
const g = dataModel(graph);
expect(g.byId['external:x1']?.cat === 'source' && g.byId['external:x2']?.cat === 'app', 'External methadata categories in graph');
expect(g.byId['external:x2']?.sub.includes('Tableau'), 'External metadat system in node');
expect(hrefOf(graph.nodes[2]) === '#/catalog?externalMetadata=sales_dashboard&tab=Lineage', 'node opens the record in Lineage tab');
const rows = lineageRows(graph, {kind: 'dataset', id: 'd1'}).rows.map(r => `${r.direction}:${r.node.name}`).sort();
expect(JSON.stringify(rows) === JSON.stringify(['downstream:sales_dashboard', 'upstream:orders_topic']), 'aba Lineage da tabela mostra os dois External metadata: ' + JSON.stringify(rows));

// CAT-26: Accredital with S3 server (endpoint, region, path-style) and external volume page by operations.
u.detail = null; u.tab = 'credentials'; u.credentials = {status: 'ready', items: [], error: null};
u.create = {kind: 'credential', busy: false, error: null, key: 'k', draft: {type: 'access_key', purpose: 'storage', readOnly: false}};
html = connectionsPage();
expect(/name="endpoint"/.test(html) && /name="region"/.test(html) && /data-name="pathStyle"/.test(html), 'key credentials asks endpoint, region and path-style');
u.create.draft.type = 'aws_iam_role';
expect(!/name="endpoint"/.test(connectionsPage()), 'IAM role does not request S3 server');
u.create = null;
const {catalogVolume} = await import(base + 'components/catalog-volume.js');
const {volumesOverlay} = await import(base + 'actions/volumes.js');
const volume = {id: 'ext.raw.files', name: 'files', catalog: 'ext', schema: 'raw', fullName: 'ext.raw.files', volumeId: 'v-1', volumeType: 'External volume', external: true, storageLocation: 's3://ext-bucket/landing/files', owner: 'admin', comment: ''};
const page = catalogVolume({volume, path: '', status: 'success', entries: [{path: 'dir', name: 'dir', kind: 'directory', sizeBytes: null, updatedAt: null}, {path: 'orders.csv', name: 'orders.csv', kind: 'file', sizeBytes: 24, updatedAt: '2026-11-02T10:00:00Z'}], query: '', nextCursor: null, tab: 'Overview'});
expect(/data-a="volumeDownload" data-path="orders.csv"/.test(page) && /data-a="volumeDeleteAsk" data-path="orders.csv"/.test(page), 'External file volume low and delete');
// R4D (CAT-26): the buffer folder opens and has Delete, as in the reference (only empty directory; the server answers not_empty).
expect(/data-a="volumeDeleteAsk" data-path="dir" data-kind="directory"/.test(page) && /data-a="volumeOpenDir" data-path="dir"/.test(page), 'Bucket folder opens and has Delete');
expect(/data-a="volumeUploadOpen"/.test(page) && /data-a="volumeMkdirOpen"/.test(page), 'send and create folder continue on the page');
expect(volumesOverlay({type: 'volumeUpload', volume, parent: '', files: [], error: null, busy: false}).includes('512 KiB'), 'sending external volume shows the limit of 512 KiB');
expect(volumesOverlay({type: 'volumeMkdir', volume, parent: '', name: '', error: null, busy: false}).includes('created in the bucket'), 'creating folder says the folder is saved to the buffer');
expect(/A directory with files cannot be deleted/.test(volumesOverlay({type: 'volumeDelete', volume, target: {kind: 'directory', name: 'dir', path: 'dir'}, error: null, busy: false})), 'delete folder asks empty folder');
// Create directory and Delete folder call external volume create_directory and delete_directory operations (not just open prefix).
const {VS} = await import(base + 'actions/volumes.js');
const {volumesApi} = await import(base + 'services/volumes-api.js');
const volumeCalls = [];
Object.assign(volumesApi, {
  async externalMakeDirectory(id, path) { volumeCalls.push(['mkdir', id, path]); return {path, name: path, kind: 'directory'}; },
  async externalRemoveDirectory(id, path) { volumeCalls.push(['rmdir', id, path]); },
  async externalRemove(id, path) { volumeCalls.push(['rm', id, path]); },
  async makeDirectory() { volumeCalls.push(['managed-mkdir']); },
});
S.ui.overlay = {type: 'volumeMkdir', volume, parent: 'dir', name: 'novos', error: null, busy: false};
await VS.volumeMkdirSubmit();
S.ui.overlay = {type: 'volumeDelete', volume, target: {kind: 'directory', name: 'novos', path: 'dir/novos'}, error: null, busy: false};
await VS.volumeDeleteSubmit();
S.ui.overlay = {type: 'volumeDelete', volume, target: {kind: 'file', name: 'orders.csv', path: 'orders.csv'}, error: null, busy: false};
await VS.volumeDeleteSubmit();
expect(JSON.stringify(volumeCalls) === JSON.stringify([['mkdir', 'v-1', 'dir/novos'], ['rmdir', 'v-1', 'dir/novos'], ['rm', 'v-1', 'orders.csv']]), 'operações de pasta e arquivo: ' + JSON.stringify(volumeCalls));

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(JSON.stringify({ok: true}));
process.exit(0);
