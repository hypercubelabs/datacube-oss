// Screen proof (Node with the DOM minimum) of front items CAT (DAT-248): Catalog menus linked to screens
// owners, tree menu in editor, favorite and function certification and "Create notebook" of a policy code.
// Rounded by catalog-cat-bodies.test.mjs; exits with code different from zero on the first failure.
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
const {catalogMenuContent} = await import(base + 'overlays/catalog-menus.js');
const {treeMenuName, treeMenuHref} = await import(base + 'overlays/editor.js');
const {CA} = await import(base + 'actions/catalog.js');
const {FA, functionPage} = await import(base + 'actions/functions.js');
const {PA, policyNotebookContent} = await import(base + 'actions/policies.js');
const {gov} = await import(base + 'actions/governance-core.js');
const {catalogObject} = await import(base + 'components/catalog-object.js');

const enabled = (html, action) => new RegExp(`<button[^>]*data-a="${action}"`).test(html) && !new RegExp(`disabled[^>]*data-a="${action}"`).test(html);
// Open in and Create table: Visual data prep opens a new preparation with the table as Source.
expect(enabled(catalogMenuContent({type: 'catalogTableOpen'}), 'catalogVisualPrep'), 'Open in › Visual prep data connected');
expect(enabled(catalogMenuContent({type: 'catalogTableCreate'}), 'catalogVisualPrep'), 'Create › Visual prep data connected');
// Create of schema: Table, Function and Model lead to the owner screen with catalog and schema.
const schemaCreate = catalogMenuContent({type: 'catalogSchemaCreate'});
for (const kind of ['Table', 'Function', 'Model']) expect(new RegExp(`data-a="catalogSchemaNew" data-value="${kind}"`).test(schemaCreate), `Create › ${kind} of schema connected`);
// Add filter: Tag connected, with the server's read tag keys; Domain and Location follow without server.
S.ui.catalog.tagKeys = {status: 'ready', items: ['pii']};
const filterHtml = catalogMenuContent({type: 'catalogAddFilter', section: 'Tag'});
expect(/data-a="catalogFilterSection" data-value="Tag"/.test(filterHtml), 'Add filter › Tag ligado');
expect(/data-in="catalogFilterToggle" data-group="tags" data-value="pii"/.test(filterHtml), 'Tag lists server keys');
expect(/data-a="catalogFilterSection" data-value="Domain"/.test(filterHtml) && /data-a="catalogFilterSection" data-value="Location"/.test(filterHtml), 'Add filter › Domain e Location ligados');
S.ui.catalog.tagKeys = null;
// Domain lists the domains of tags; Location lists catalogs and schemas loaded into the tree (CAT-18).
S.ui.catalog.domainKeys = {status: 'ready', items: ['finance']};
expect(/data-in="catalogFilterToggle" data-group="domains" data-value="finance"/.test(catalogMenuContent({type: 'catalogAddFilter', section: 'Domain'})), 'Domain lists server domains');
const savedTree = {catalogs: S.ui.catalog.catalogs, children: S.ui.catalog.children};
S.ui.catalog.catalogs = [{id: 'loc_a', name: 'loc_a', type: 'Catalog'}]; S.ui.catalog.children = {loc_a: [{id: 'loc_a.data', name: 'data', type: 'Schema'}]};
const locationHtml = catalogMenuContent({type: 'catalogAddFilter', section: 'Location'});
expect(/data-group="locations" data-value="loc_a"/.test(locationHtml) && /data-group="locations" data-value="loc_a.data"/.test(locationHtml), 'Location catalogue list and schema');
Object.assign(S.ui.catalog, savedTree, {domainKeys: null});
// Function menu . .: Common route access and certification request destinations (data-target="function").
const fnMenu = catalogMenuContent({type: 'catalogFunctionActions'});
expect(/data-a="catalogDestinationsOpen"[^>]*data-target="function"/.test(fnMenu), 'Manage access request destinations of function connected');
expect(/data-a="catalogCertifyOpen"[^>]*data-target="function"/.test(fnMenu), 'Assign certification of function on');
for (const name of ['catalogVisualPrep', 'catalogSchemaNew', 'catalogBiTools', 'catalogOpenBiTool']) expect(typeof CA[name] === 'function', `${name} action registered`);

// Tree menu in the editor: Insert in editor, Copy name and Open in Catalog Explorer for each node type.
expect(treeMenuName({kind: 'Column', id: 'c.s.t#amount', name: 'amount'}) === 'amount', 'column name');
expect(treeMenuName({kind: 'Function', id: 'c.s.mask'}) === 'c.s.mask', 'function name');
expect(treeMenuHref({kind: 'Column', id: 'c.s.t#amount'}) === '#/catalog?table=c.s.t&tab=Overview', 'column opens table');
expect(treeMenuHref({kind: 'Schema', id: 'c.s'}) === '#/catalog?schema=c.s', 'schema abre o schema');
expect(treeMenuHref({kind: 'Function', id: 'c.s.mask'}) === '#/catalog?function=c.s.mask', 'function opens function');
expect(treeMenuHref({kind: 'Volume', id: 'c.s.v'}) === '#/catalog?volume=c.s.v', 'volume abre o volume');

// Function page: bookmark on and read server certification seal.
S.ui.route = 'catalog'; S.ui.params = {function: 'c.s.mask'};
gov().fn.page = {id: 'c.s.mask', status: 'ready', favorite: true, fn: {id: 'c.s.mask', catalog: 'c', schema: 's', name: 'mask', parameters: [], returnType: 'string', language: 'sql', body: 'v', deterministic: true, certification: 'certified', revision: 1}};
const page = functionPage();
expect(enabled(page, 'gvFnFavorite'), 'function favorite on');
expect(/aria-label="Remove from favorites"|>Remove from favorites</.test(page) || page.includes('Remove from favorites'), 'bookmark marked Show Remove from favors');
expect(page.includes('catalog-cert-certified'), 'Certified seal on function');
expect(typeof FA.gvFnFavorite === 'function', 'gvFnFavorite action registered');

// Policy code: Create notebook creates SQL notebook on the server (the body is checked in the contract test).
expect(typeof PA.gvPolCodeNotebook === 'function', 'gvPolCodeNotebook action registered');
// Open Schema: Use with BI tools leads to SQL warehouse connection data.
S.ui.params = {schema: 'c.s'};
const schemaPage = catalogObject({type: 'Schema', id: 'c.s', name: 's', fullName: 'c.s', catalog: 'c', owner: 'ana', ownerId: 'ana'}, {status: 'ready', items: []});
expect(enabled(schemaPage, 'catalogBiTools'), 'Use with BI tools ligado');

// Schema: Models type on; the list comes from /v1/registered-models of schema and opens the model in Models.
S.ui.catalog.objectKind = 'Models';
S.ui.schemaModels = {key: 'c.s', status: 'ready', error: null, items: [{ref: {id: 'rm-1'}, name: 'churn', ownerSubjectId: 'ana', createdAt: '2026-11-02T10:00:00Z', description: 'Churn model'}]};
const modelsPage = catalogObject({type: 'Schema', id: 'c.s', name: 's', fullName: 'c.s', catalog: 'c', owner: 'ana', ownerId: 'ana'}, {status: 'success', items: [], kind: 'Models'});
expect(/<button role="radio" aria-checked="true" data-a="catalogObjectKind" data-value="Models">Models 1<\/button>/.test(modelsPage), 'Models type connected with count');
expect(modelsPage.includes('href="#/models?registry=catalog&amp;id=rm-1"') || modelsPage.includes('href="#/models?registry=catalog&id=rm-1"'), 'template opens page in Models');
// Schema: Secrets type with server list; Create a new secret dialog with value only in the password field.
S.ui.catalog.objectKind = 'Secrets';
S.ui.schemaSecrets = {key: 'c.s', status: 'ready', error: null, items: [{ref: {id: 'x'}, name: 'api_token', ownerSubjectId: 'ana', createdAt: '2026-11-02T10:00:00Z', comment: 'Partner token'}]};
const secretsPage = catalogObject({type: 'Schema', id: 'c.s', name: 's', fullName: 'c.s', catalog: 'c', owner: 'ana', ownerId: 'ana'}, {status: 'success', items: [], kind: 'Secrets'});
expect(/data-value="Secrets">Secrets 1<\/button>/.test(secretsPage) && secretsPage.includes('api_token') && secretsPage.includes('Partner token'), 'Secrets type connected to the list');
const {catalogSecretDialog, CSEA, CSES} = await import(base + 'actions/catalog-secrets.js');
const secretDialog = catalogSecretDialog({draft: {catalog: 'c', schema: 's', name: '', value: '', comment: ''}, catalogs: ['c'], schemas: ['s'], busy: false, error: null});
expect(secretDialog.includes('Create a new secret') && /name="value" type="password"/.test(secretDialog) && secretDialog.includes('data-submit="catalogSecretSubmit"'), 'Create a new secret dialog');
expect(typeof CSEA.catalogSecretCreateOpen === 'function' && typeof CSES.catalogSecretSubmit === 'function', 'secret actions recorded');
S.ui.catalog.objectKind = null;
// Schema: Sort on; sort the list by the columns shown (Name, Owner, Created at, Popularity).
const {sortObjects} = await import(base + 'components/catalog-object.js');
const sortRows = [{name: 'b', owner: 'zoe', createdAt: '2026-11-01T10:00:00Z', popularity: 1}, {name: 'a', owner: 'ana', createdAt: '2026-11-02T10:00:00Z', popularity: 5}, {name: 'c', owner: 'bob', createdAt: '2026-10-01T10:00:00Z'}];
expect(sortObjects(sortRows, 'name').map(r => r.name).join() === 'a,b,c' && sortObjects(sortRows, 'created').map(r => r.name).join() === 'a,b,c' && sortObjects(sortRows, 'popularity').map(r => r.name).join() === 'a,b,c' && sortObjects(sortRows, 'owner').map(r => r.name).join() === 'a,c,b' && sortObjects(sortRows, '').map(r => r.name).join() === 'b,a,c', 'Sort by name, date, popularity and owner');
S.ui.catalog.objectSort = 'name';
const sortedPage = catalogObject({type: 'Schema', id: 'c.s', name: 's', fullName: 'c.s', catalog: 'c', owner: 'ana', ownerId: 'ana'}, {status: 'success', kind: 'Tables', items: [{id: 'c.s.zeta', name: 'zeta', type: 'Table'}, {id: 'c.s.alpha', name: 'alpha', type: 'Table'}]});
expect(/<select class="catalog-object-sort" aria-label="Sort" data-in="catalogObjectSort">/.test(sortedPage) && /<option value="name" selected>Name<\/option>/.test(sortedPage), 'Schema sort on');
expect(sortedPage.indexOf('>alpha<') > 0 && sortedPage.indexOf('>alpha<') < sortedPage.indexOf('>zeta<'), 'schema list sorted by name');
expect(/<button role="radio"[^>]*data-value="Services">Services <\/button>/.test(sortedPage), 'Services type on, no number before the list arrives');
expect(/aria-disabled="true" disabled[^>]*>Connections 0</.test(sortedPage), 'Connections is still off');
S.ui.catalog.objectSort = '';

// Catalogue: Policies › New policy opens the creation of policy with the catalog as scope.
S.ui.params = {catalog: 'c'};
const catalogPage = catalogObject({type: 'Catalog', id: 'c', name: 'c', fullName: 'c', owner: 'ana', ownerId: 'ana', metadataWritable: true}, {status: 'ready', items: []});
expect(/<a class="btn catalog-mini-btn" href="#\/catalog\?govern=policy-create&entity=c">New policy<\/a>/.test(catalogPage), 'New online catalog policy');

// Volume. Edit owner and Add tags appear under About. Rename and Change owner appear in the overflow menu.
const {catalogVolume} = await import(base + 'components/catalog-volume.js');
const {volumesOverlay} = await import(base + 'actions/volumes.js');
const volume = {id: 'c.s.landing', volumeId: 'vol-1', name: 'landing', catalog: 'c', schema: 's', fullName: 'c.s.landing', owner: 'ana', ownerId: 'ana', volumeType: 'Managed volume', comment: ''};
const volumePage = catalogVolume({volume, path: '', entries: [], status: 'success', tab: 'Overview'});
expect(/data-a="catalogOwnerOpen" data-target="volume" aria-label="Edit owner"/.test(volumePage), 'Edit owner of connected volume');
expect(/data-tags="volume:vol-1"|data-tags="[^"]*vol-1"/.test(volumePage) && !/disabled[^>]*>Add tags/.test(volumePage), 'Volume tags by common section');
const volumeMenu = volumesOverlay({type: 'volumeActions'});
expect(enabled(volumeMenu, 'catalogRenameOpen') && /data-a="catalogRenameOpen" data-target="volume"/.test(volumeMenu), 'Rename of connected volume');
expect(/data-a="catalogOwnerOpen" data-target="volume">Change owner/.test(volumeMenu), 'Change the connected volume owner');

// External Data (CAT-01, CAT-03, CAT-09): Create, Connect and Settings lead to External Locations and Credentials tabs; External Metadata goes on without a server.
const create = catalogMenuContent({type: 'catalogCreate'});
expect(/data-a="xdCreateOpen" data-value="location"/.test(create) && enabled(create, 'xdCreateOpen'), 'Create an external location ligado');
expect(/data-a="xdCreateOpen" data-value="credential"/.test(create), 'Create the credential on');
expect(/data-a="catalogSecretCreateOpen"/.test(create) && enabled(create, 'catalogSecretCreateOpen'), 'Create a secret on');
expect(/data-a="xdCreateOpen" data-value="service"/.test(create), 'Create a service on (service credentials)');
for (const menu of ['catalogConnect', 'catalogSettings']) {
  const html = catalogMenuContent({type: menu});
  expect(/data-a="xdOpen" data-value="locations"/.test(html) && /data-a="xdOpen" data-value="credentials"/.test(html), `${menu}: External locations e Credentials ligados`);
}
const {CCA, CCI, CCS, connectionsPage, connectionsState} = await import(base + 'actions/catalog-connections.js');
for (const name of ['xdOpen', 'xdTab', 'xdCreateOpen', 'xdCreateClose']) expect(typeof CCA[name] === 'function', `${name} action registered`);
expect(typeof CCI.xdField === 'function' && typeof CCS.xdCreate === 'function', 'field and sending the registered dialogue');
const xd = connectionsState();
Object.assign(xd, {tab: 'locations', locations: {status: 'ready', error: null, items: [{name: 'archive', url: 's3://archive-bucket/raw', credential: 'archive_keys', comment: null, ownerSubjectId: 'ana', createdAt: '2026-11-02T10:00:00Z', revision: 1}]}, credentials: {status: 'ready', error: null, items: [{name: 'archive_keys', purpose: 'storage', type: 'access_key', usedBy: 1, ownerSubjectId: 'admin', createdAt: '2026-11-02T10:00:00Z', revision: 1}]}});
xd.create = {kind: 'location', busy: false, error: null, key: 'k', draft: {readOnly: false}};
let xdPage = connectionsPage();
expect(/data-a="xdTab" data-value="locations"/.test(xdPage) && /data-a="xdTab" data-value="credentials"/.test(xdPage) && /data-a="xdTab" data-value="connections"/.test(xdPage), 'abas External Locations, Credentials e Connections ligadas');
expect(/data-a="xdTab" data-value="metadata">External Metadata</.test(xdPage), 'External Metadata tab on');
expect(/data-a="xdOpen" data-value="metadata"/.test(catalogMenuContent({type: 'catalogConnect'})) && enabled(catalogMenuContent({type: 'catalogConnect'}), 'xdOpen'), 'Connect › External methadata on');
expect(xdPage.includes('s3://archive-bucket/raw') && xdPage.includes('>archive<'), 'list of external locations');
expect(xdPage.includes('Create a new external location') && /<option value="archive_keys"/.test(xdPage) && xdPage.includes('data-submit="xdCreate"'), 'external location dialogue with storage credentials');
xd.tab = 'credentials'; xd.create = {kind: 'credential', busy: false, error: null, key: 'k', draft: {type: 'access_key', purpose: 'storage', readOnly: false}};
xdPage = connectionsPage();
expect(xdPage.includes('>archive_keys<') && xdPage.includes('Access key'), 'list of credentials');
expect(xdPage.includes('Create a new credential') && /name="secretAccessKey" type="password"/.test(xdPage) && /name="accessKeyId"/.test(xdPage), 'pass dialog with access key');
xd.create.draft = {type: 'aws_iam_role', purpose: 'storage'};
expect(/name="roleArn"/.test(connectionsPage()) && !/name="secretAccessKey"/.test(connectionsPage()), 'IAM role asks only ARN');
// Detail page: List name opens the page; menu
xd.create = null; xd.tab = 'locations';
expect(/data-a="xdDetail" data-kind="locations" data-name="archive"/.test(connectionsPage()), 'external location name opens page');
xd.detail = {kind: 'locations', name: 'archive', status: 'ready', item: {...xd.locations.items[0], etag: '"1"', readOnly: false, createdBy: 'ana', updatedAt: '2026-11-02T10:00:00Z'}};
let detailHtml = connectionsPage();
expect(/data-menu="catalogExternalActions"/.test(detailHtml) && !/data-menu="catalogExternalActions"[^>]*disabled/.test(detailHtml), 'external location menu on');
expect(detailHtml.includes('s3://archive-bucket/raw') && detailHtml.includes('archive_keys'), 'URL & credential overview');
expect(/data-a="xdDeleteOpen"/.test(catalogMenuContent({type: 'catalogExternalActions'})) && enabled(catalogMenuContent({type: 'catalogExternalActions'}), 'xdDeleteOpen'), 'Delete no menu ⋮');
xd.remove = {busy: false, error: null, key: 'k'};
detailHtml = connectionsPage();
expect(detailHtml.includes('Delete external location') && detailHtml.includes('Are you sure you want to delete &quot;archive&quot;') && detailHtml.includes('data-submit="xdDelete"'), 'external location Delete confirmation');
xd.detail = {kind: 'credentials', name: 'archive_keys', status: 'ready', item: {...xd.credentials.items[0], etag: '"1"', accessKeyId: 'AKIATESTE000000', readOnly: true, createdBy: 'admin', updatedAt: '2026-11-02T10:00:00Z'}};
expect(connectionsPage().includes('Delete credential') && connectionsPage().includes('AKIATESTE000000'), 'Delete page and confirmation of the credentials');
for (const name of ['xdDetail', 'xdDetailClose', 'xdDeleteOpen', 'xdDeleteClose']) expect(typeof CCA[name] === 'function', `${name} action registered`);
expect(typeof CCS.xdDelete === 'function', 'Delete sent registered');
// External Metadata (CAT-09): List, dialog with system type and page with Delete.
xd.detail = null; xd.remove = null; xd.tab = 'metadata';
xd.metadata = {status: 'ready', error: null, items: [{name: 'sales_dashboard', systemType: 'tableau', entityType: 'Dashboard', url: 'https://bi.example.invalid/views/sales', description: 'Painel', columns: ['region'], ownerSubjectId: 'admin', createdBy: 'admin', createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z', revision: 1}]};
let xmPage = connectionsPage();
expect(xmPage.includes('>Tableau<') && xmPage.includes('>Dashboard<') && /data-a="xdDetail" data-kind="metadata" data-name="sales_dashboard"/.test(xmPage) && /data-a="xdCreateOpen" data-value="metadata"/.test(xmPage), 'external metadat list');
xd.create = {kind: 'metadata', busy: false, error: null, key: 'k', draft: {}};
xmPage = connectionsPage();
expect(xmPage.includes('Create external metadata') && /name="systemType"/.test(xmPage) && /<option value="power_bi" >Power BI<\/option>/.test(xmPage) && /name="entityType"/.test(xmPage) && /name="columns"/.test(xmPage), 'Create external metadata dialog');
xd.create = null;
xd.detail = {kind: 'metadata', name: 'sales_dashboard', status: 'ready', item: {...xd.metadata.items[0], etag: '"1"'}}; xd.remove = {busy: false, error: null, key: 'k'};
xmPage = connectionsPage();
expect(xmPage.includes('https://bi.example.invalid/views/sales') && xmPage.includes('Delete external metadata') && /data-menu="catalogExternalActions"/.test(xmPage), 'External Metadata page with Delete');
xd.detail = null; xd.remove = null; xd.tab = 'connections';

// Settings › Metastore (CAT-10): item connected to the read metastore page of the server; Edit owner opens the common set owner (data-target="metastore").
const {CMA, metastorePage, metastoreState, metastoreTarget} = await import(base + 'actions/catalog-metastore.js');
expect(enabled(catalogMenuContent({type: 'catalogSettings'}), 'catalogMetastoreOpen'), 'Settings › Metastore ligado');
const meta = metastoreState();
Object.assign(meta, {status: 'ready', error: null, item: {metastoreId: '4f6c1a2e-1111-4222-8333-444455556666', name: 'metastore_local', region: 'local', storageRoot: 's3://datacube', owner: {kind: 'group', id: 'admin'}, admins: [{kind: 'group', id: 'admin'}, {kind: 'human', id: 'ana'}], createdBy: 'ana', createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z', revision: 1, etag: '"1"'}});
const metaHtml = metastorePage();
expect(metaHtml.includes('<h1>metastore_local</h1>') && metaHtml.includes('4f6c1a2e-1111-4222-8333-444455556666') && metaHtml.includes('s3://datacube') && metaHtml.includes('>local<'), 'metastore page with name, ID, region and root');
expect(metaHtml.includes('Metastore admins') && /data-a="catalogOwnerOpen" data-target="metastore"/.test(metaHtml), 'editable owner and admins');
expect(catalogMenuContent({type: 'catalogSettings'}).includes('metastore_local'), 'menu shows the name of the metastore');
expect(metastoreTarget()?.type === 'Metastore' && metastoreTarget().etag === '"1"', 'Set owner target is the metastore with the review');
meta.item = {...meta.item, storageRoot: null};
expect(metastorePage().includes('No storage root'), 'no storage configured does not invent root');
expect(typeof CMA.catalogMetastoreOpen === 'function' && typeof CMA.catalogMetastoreReload === 'function', 'Metastore actions recorded');
Object.assign(meta, {status: 'error', error: 'falhou', item: null});
expect(metastorePage().includes('data-a="catalogMetastoreReload"'), 'Metastore error with Try again');

// Catalog Compute (CAT-30): The button opens the SQL warehouses list; the choice is valid for the session and for Use with BI tools.
const {CLA} = await import(base + 'actions/catalog-links.js');
const {catalogTree} = await import(base + 'components/catalog-tree.js');
const treeHtml = catalogTree();
expect(/class="catalog-warehouse" data-a="catalogMenu" data-menu="catalogCompute"/.test(treeHtml) && !/class="catalog-warehouse"[^>]*disabled/.test(treeHtml), 'Catalog computer swap on');
expect(!treeHtml.includes('Switching compute is not available'), 'without the exchange notice unavailable');
expect(typeof CLA.catalogComputePick === 'function', 'catalogComputePick action registered');
const computeMenu = catalogMenuContent({type: 'catalogCompute'});
expect(/No SQL warehouses available to you/.test(computeMenu) || /data-a="catalogComputePick"/.test(computeMenu), 'compute menu with pools or none warning');

// CAT-19 and CAT-26 (DAT-264): Storage location and Access requests from Create schema; External volume of Create volume.
{
  const menus = await import(base + 'actions/catalog-menus.js');
  const {schemaForm} = await import(base + 'overlays/catalog-menus.js');
  const {locationsApi} = await import(base + 'services/external-data-api.js');
  const {notificationsApi} = await import(base + 'services/notifications-api.js');
  const {destinationsApi} = await import(base + 'services/catalog-meta-api.js');
  const {catalogApi} = await import(base + 'services/catalog-api.js');
  const volumes = await import(base + 'actions/volumes.js');
  const {volumesApi} = await import(base + 'services/volumes-api.js');
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  locationsApi.list = async () => [{name: 'landing', url: 's3://landing-bucket/raw'}];
  notificationsApi.list = async () => [{id: 'dest-1', name: 'Data team Slack'}];
  const sent = [];
  catalogApi.createSchema = async (catalog, name, comment, options) => { sent.push(['schema', catalog, name, options]); return {id: `${catalog}.${name}`}; };
  destinationsApi.get = async target => ({destinations: [], etag: '"1"', target});
  destinationsApi.put = async (target, destinations, etag) => { sent.push(['destinations', target.id, destinations, etag]); return {}; };
  S.ui.catalog = {...(S.ui.catalog || {}), object: {type: 'Catalog', id: 'ext', name: 'ext'}};
  menus.CMA.catalogSchemaCreateOpen({tagName: 'BUTTON', dataset: {}});
  await settle();
  const o = S.ui.overlay;
  let html = schemaForm(o);
  expect(/<select name="location" data-in="catalogSchemaDraft"/.test(html) && html.includes('landing (s3://landing-bucket/raw)') && !/Storage location<select disabled/.test(html), 'Storage location lists the external locations: ' + html.slice(0, 200));
  expect(/<select name="access" data-in="catalogSchemaDraft"/.test(html) && html.includes('Data team Slack') && html.includes('Inherit from the catalog'), 'Access requests lists the destinations');
  for (const [name, value] of [['name', 'raw'], ['location', 'landing'], ['subpath', '2026/raw'], ['access', 'dest:dest-1']]) menus.CMI.catalogSchemaDraft?.({name, value}) ?? menus.CMA.catalogSchemaDraft?.({name, value});
  html = schemaForm(o);
  expect(html.includes('name="subpath"'), 'choosing a location shows the path in it');
  await menus.CMS.catalogSchemaCreate();
  expect(JSON.stringify(sent[0]) === JSON.stringify(['schema', 'ext', 'raw', {storageRoot: 's3://landing-bucket/raw/2026/raw'}]), 'Create schema sends the managed location: ' + JSON.stringify(sent[0]));
  expect(JSON.stringify(sent[1]) === JSON.stringify(['destinations', 'ext.raw', [{type: 'notification_destination', value: 'dest-1'}], '"1"']), 'the access request destination is saved on the new schema: ' + JSON.stringify(sent[1]));

  // Create volume › External volume: the radio is live, the location list loads, and the body carries the path.
  S.ui.catalog = {...S.ui.catalog, object: {type: 'Schema', id: 'ext.raw', name: 'raw', catalog: 'ext'}, catalogs: [{name: 'ext'}], children: {}, expanded: new Set()};
  catalogApi.listSchemas = async () => [{name: 'raw'}];
  let created = null;
  volumesApi.create = async (catalog, schema, fields) => { created = [catalog, schema, fields]; return {id: 'ext.raw.files', name: 'files', catalog, schema, volumeId: 'vol-1'}; };
  await volumes.openVolumeCreate({tagName: 'BUTTON', dataset: {}});
  const v = S.ui.overlay;
  expect(!/name="volumeType"[^>]*disabled/.test(volumes.volumesOverlay(v)), 'External volume is still disabled');
  for (const [name, value] of [['name', 'files'], ['volumeType', 'EXTERNAL']]) await volumes.VI.volumeCreateDraft({name, value});
  await settle();
  expect(volumes.volumesOverlay(v).includes('landing (s3://landing-bucket/raw)'), 'External volume does not list the external locations');
  for (const [name, value] of [['location', 'landing'], ['subpath', 'files']]) await volumes.VI.volumeCreateDraft({name, value});
  expect(volumes.volumesOverlay(v).includes('<code>s3://landing-bucket/raw/files</code>'), 'External volume does not show the path');
  await volumes.VS.volumeCreateSubmit();
  expect(created && created[2].volumeType === 'EXTERNAL' && created[2].location?.name === 'landing' && created[2].subpath === 'files', 'Create volume does not send the external path: ' + JSON.stringify(created));
  S.ui.overlay = null;
}

// Open in › Tableau Desktop and Power BI Desktop (DAT-264): download the connection file (.tds and .pbids) from the open table,
// with actual SQL library details of Catalog (GET /v1/compute-pools/{id}/connection). Cloud and workspace follow out.
const openMenu = catalogMenuContent({type: 'catalogTableOpen'});
expect(/data-a="catalogOpenBiTool" data-value="Tableau"/.test(openMenu) && /data-a="catalogOpenBiTool" data-value="Power BI"/.test(openMenu) && enabled(openMenu, 'catalogOpenBiTool'), 'Open in › Tableau Desktop e Power BI Desktop ligados');
expect(/data-a="catalogOpenBiCloud" data-value="Tableau"/.test(openMenu) && /data-a="catalogOpenBiCloud" data-value="Power BI"/.test(openMenu) && enabled(openMenu, 'catalogOpenBiCloud'), 'Tableau Cloud e Power BI workspace ligados');
{
  const {sessionCompute} = await import(base + 'services/session-compute.js');
  const fetched = [], saved = [], blobs = new Map(), current = sessionCompute.current, createElement = document.createElement, createObjectURL = URL.createObjectURL;
  const answer = (status, body) => ({ok: status < 400, status, headers: {get: () => null}, json: async () => body, text: async () => JSON.stringify(body)});
  globalThis.fetch = async url => { fetched.push(String(url)); return String(url) === '/v1/compute-pools/pool-1/connection' ? answer(200, {serverHostname: 'dc.example.test', port: 443, httpPath: '/sql/hs2/pool-1', jdbcUrl: 'jdbc:hive2://dc.example.test:443/default;transportMode=http;httpPath=sql/hs2/pool-1;ssl=true'}) : answer(404, {code: 'not_found'}); };
  URL.createObjectURL = blob => { const id = 'blob:probe-' + blobs.size; blobs.set(id, blob); return id; };
  document.createElement = () => ({click() { saved.push({name: this.download, blob: blobs.get(this.href)}); }, remove() {}}); document.body.append = () => {};
  S.ui.catalog.table = {id: 'main.sales.orders', fullName: 'main.sales.orders', name: 'orders', catalog: 'main', schema: 'sales'};
  sessionCompute.current = () => null;
  await CA.catalogOpenBiTool({dataset: {value: 'Tableau'}});
  expect(!saved.length && !fetched.length, 'no SQL warehouse no file or request');
  sessionCompute.current = () => ({id: 'pool-1', name: 'Warehouse'});
  await CA.catalogOpenBiTool({dataset: {value: 'Tableau'}});
  await CA.catalogOpenBiTool({dataset: {value: 'Power BI'}});
  expect(fetched.filter(u => u === '/v1/compute-pools/pool-1/connection').length === 2, 'read the Catalog\'s warehouse connection details');
  const [tds, pbids] = saved;
  const tdsText = tds ? await tds.blob.text() : '', pbidsText = pbids ? await pbids.blob.text() : '';
  expect(tds?.name === 'orders.tds' && tdsText.includes("jdbcurl='jdbc:hive2://dc.example.test:443/main.sales;transportMode=http;httpPath=sql/hs2/pool-1;ssl=true'") && tdsText.includes("table='[sales].[orders]'"), 'Tableau Desktop Download orders.tds with Table');
  expect(pbids?.name === 'orders.pbids' && JSON.parse(pbidsText || '{}').connections?.[0]?.details.address.options.Schema === 'main.sales', 'Power BI Desktop Download orders.pbids in table schema');
  S.ui.catalog.table = {id: 'x', fullName: 'orders', name: 'orders'};
  const before = saved.length; await CA.catalogOpenBiTool({dataset: {value: 'Tableau'}});
  expect(saved.length === before, 'no Catalog table no file');
  Object.assign(sessionCompute, {current}); document.createElement = createElement; URL.createObjectURL = createObjectURL; S.ui.catalog.table = null;
}

// Open in › Tableau Cloud / Power BI workspace (CAT-13): Values dialog, PAT in Developer, partner's website without secret.
{
  const {sessionCompute} = await import(base + 'services/session-compute.js');
  const {renderOverlay: _r} = await import(base + 'shell/render.js');
  const {catalogOverlay} = await import(base + 'overlays/catalog.js');
  const current = sessionCompute.current, opened = [], copied = [], origOpen = globalThis.window?.open;
  globalThis.fetch = async url => ({ok: true, status: 200, headers: {get: () => null}, json: async () => ({serverHostname: 'dc.example.test', port: 443, httpPath: '/sql/hs2/pool-1', jdbcUrl: 'jdbc:hive2://dc.example.test:443/default;transportMode=http;httpPath=sql/hs2/pool-1;ssl=true'}), text: async () => ''});
  S.ui.catalog.table = {id: 'main.sales.orders', fullName: 'main.sales.orders', name: 'orders', catalog: 'main', schema: 'sales'};
  sessionCompute.current = () => ({id: 'pool-1', name: 'Warehouse'});
  await CA.catalogOpenBiCloud({dataset: {value: 'Power BI'}});
  const dialog = catalogOverlay(S.ui.overlay) || '';
  expect(S.ui.overlay?.type === 'catalogBiCloud' && dialog.includes('Open in Power BI workspace') && dialog.includes('dc.example.test') && dialog.includes('/sql/hs2/pool-1') && dialog.includes('>main<') && dialog.includes('>sales<') && dialog.includes('>orders<'), 'Power BI workspace: dialog with host, HTTP path, catalog, schema and table');
  expect(/data-a="catalogBiCloudOpen"/.test(dialog) && /data-a="catalogBiCloudToken"/.test(dialog) && !/dcpat|Bearer |token=|password=/i.test(dialog), 'Partner and PAT buttons, no secret in dialogue');
  window.open = (url, ...rest) => opened.push([url, ...rest]);
  CA.catalogBiCloudOpen();
  expect(opened.length === 1 && opened[0][0] === 'https://app.powerbi.com/' && !opened[0][0].includes('?') && opened[0][2] === 'noopener,noreferrer', 'Opens Power BI service without secret in URL');
  await CA.catalogOpenBiCloud({dataset: {value: 'Tableau'}});
  const tableau = catalogOverlay(S.ui.overlay) || '';
  expect(tableau.includes('Open in Tableau Cloud') && tableau.includes('jdbc:hive2://dc.example.test:443/default') , 'Tableau Cloud: dialogue with the JDBC URL');
  CA.catalogBiCloudOpen();
  expect(opened[1]?.[0] === 'https://online.tableau.com/', 'abre o Tableau Cloud');
  CA.catalogBiCloudToken();
  expect(!S.ui.overlay && location.hash === '#/settings?section=developer&view=access-tokens', 'PAT is created in Developer');
  sessionCompute.current = () => null; S.ui.overlay = null;
  await CA.catalogOpenBiCloud({dataset: {value: 'Tableau'}});
  expect(!S.ui.overlay, 'without SQL warehouse does not open the dialog');
  Object.assign(sessionCompute, {current}); window.open = origOpen; S.ui.catalog.table = null; S.ui.overlay = null;
}

// Secret: the destination folder must remain linked to the chosen catalog when the answers arrive out of order.
{
  const {catalogApi} = await import(base + 'services/catalog-api.js');
  const {CSEI, CSES, openSecretCreate, catalogSecretDialog} = await import(base + 'actions/catalog-secrets.js');
  const {catalogSecretsApi} = await import(base + 'services/catalog-secrets-api.js');
  const originalList = catalogApi.listSchemas, originalCreate = catalogSecretsApi.create;
  const pending = new Map();
  catalogApi.listSchemas = catalog => new Promise((resolve, reject) => pending.set(catalog, {resolve, reject}));
  S.ui.route = 'catalog'; S.ui.params = {};
  S.ui.catalog = {...S.ui.catalog, object: null, catalogs: [{name: 'source_a'}, {name: 'source_b'}]};
  const opening = openSecretCreate({tagName: 'BUTTON', dataset: {}}), o = S.ui.overlay;
  const switching = CSEI.catalogSecretDraft({name: 'catalog', value: 'source_b'});
  pending.get('source_b').resolve([{name: 'private_b'}]); await switching;
  pending.get('source_a').resolve([{name: 'private_a'}]); await opening;
  expect(o.draft.catalog === 'source_b' && o.draft.schema === 'private_b' && o.schemas.join() === 'private_b', 'Ancient response changed the fate of secret');

  const older = CSEI.catalogSecretDraft({name: 'catalog', value: 'source_a'});
  const latest = CSEI.catalogSecretDraft({name: 'catalog', value: 'source_b'});
  pending.get('source_b').resolve([{name: 'private_b'}]); await latest;
  pending.get('source_a').reject(new Error('old catalogue failed')); await older;
  expect(o.draft.catalog === 'source_b' && o.draft.schema === 'private_b' && !o.error, 'old fault contaminated current secret catalog');

  const oldA = CSEI.catalogSecretDraft({name: 'catalog', value: 'source_a'}), oldAnswer = pending.get('source_a');
  const between = CSEI.catalogSecretDraft({name: 'catalog', value: 'source_b'});
  const newA = CSEI.catalogSecretDraft({name: 'catalog', value: 'source_a'});
  pending.get('source_a').resolve([{name: 'latest_a'}]); await newA;
  pending.get('source_b').resolve([{name: 'private_b'}]); await between;
  oldAnswer.resolve([{name: 'obsolete_a'}]); await oldA;
  expect(o.draft.catalog === 'source_a' && o.draft.schema === 'latest_a' && o.schemas.join() === 'latest_a', 'return to the same catalog accepted a reply from a previous choice');

  const loading = CSEI.catalogSecretDraft({name: 'catalog', value: 'source_a'});
  Object.assign(o.draft, {schema: 'private_a', name: 'token', value: 'test-only-value'});
  let submitted = false;
  catalogSecretsApi.create = async () => { submitted = true; throw new Error('must not submit while destination is loading'); };
  expect(/<select name="schema"[^>]*disabled/.test(catalogSecretDialog(o)) && /type="submit"[^>]*disabled/.test(catalogSecretDialog(o)), 'destination or upload enabled before resolving the catalog');
  await CSES.catalogSecretSubmit();
  expect(!submitted, 'Secret sent while fate was being carried');
  S.ui.overlay = null;
  pending.get('source_a').resolve([{name: 'private_a'}]); await loading;
  Object.assign(catalogApi, {listSchemas: originalList}); Object.assign(catalogSecretsApi, {create: originalCreate});
}

// Favorites of tree objects keep the owner's kind/id; a volume's display path is not its native id.
{
  const {C: catalogController} = await import(base + 'actions/catalog.js');
  const {catalogApi} = await import(base + 'services/catalog-api.js');
  const {activityApi} = await import(base + 'services/activity-api.js');
  const {catalogLanding} = await import(base + 'components/catalog-landing.js');
  const saved = {catalog: S.ui.catalog, params: S.ui.params, list: catalogApi.listCatalogs, recents: activityApi.recents, favorites: activityApi.favorites, set: activityApi.setFavorite};
  const rows = [
    {id: 'probe.data.mask', name: 'mask', fullName: 'probe.data.mask', type: 'Function', catalog: 'probe', schema: 'data'},
    {id: 'probe.data.files', name: 'files', fullName: 'probe.data.files', volumeId: 'volume-native-id', type: 'Volume', catalog: 'probe', schema: 'data'},
    {id: 'metric-native-id', name: 'sales', fullName: 'probe.data.sales', type: 'Metric view', catalog: 'probe', schema: 'data'},
  ];
  const kinds = ['function', 'volume', 'metric_view'], ids = ['probe.data.mask', 'volume-native-id', 'metric-native-id'];
  const entries = rows.map((r, i) => ({resource: {tenantId: 't', workspaceId: 'w', kind: kinds[i], id: ids[i], version: '1'}, kind: kinds[i], name: r.name, path: 'probe.data', title: r.fullName, favorite: true, at: '2026-11-05T03:00:00Z'}));
  catalogApi.listCatalogs = async () => []; activityApi.recents = async () => []; activityApi.favorites = async () => entries;
  const writes = []; activityApi.setFavorite = async (...args) => { writes.push(args); };
  S.ui.route = 'catalog'; S.ui.params = {}; S.ui.catalog = catalogController.catalogState();
  await catalogController.loadCatalog();
  S.ui.catalog.children = {'probe.data': rows}; S.ui.catalog.landing = 'favorites';
  expect(S.ui.catalog.activity.favorites.length === 3, 'tree bookmarks lost server supported types');
  const landing = catalogLanding();
  expect(landing.includes('href="#/catalog?function=probe.data.mask"') && landing.includes('href="#/catalog?volume=probe.data.files"'), 'Catalogue bookmarks do not open on the owner screen');
  for (const r of rows) {
    CA.catalogRowMenu({dataset: {id: r.id}});
    const html = catalogMenuContent(S.ui.overlay);
    expect(S.ui.overlay.favoritable && S.ui.overlay.favorite, 'favorito da árvore desabilitado ou sem estado: ' + r.type);
    expect(html.includes('data-value="' + r.fullName + '"'), 'Copy path enviou id interno em vez do caminho: ' + r.type);
    await CA.catalogRowFavorite({dataset: {value: r.id}});
  }
  expect(JSON.stringify(writes) === JSON.stringify(kinds.map((kind, i) => [kind, ids[i], false])), 'tree bookmarks sent incorrect tipo/id/estado');
  const unavailable = {id: 'probe.data.unavailable', name: 'unavailable', type: 'Volume'};
  S.ui.catalog.children['probe.data'].push(unavailable);
  CA.catalogRowMenu({dataset: {id: unavailable.id}});
  expect(!S.ui.overlay.favoritable, 'volume without native reference cannot be favorited by the way');
  await CA.catalogRowFavorite({dataset: {value: unavailable.id}});
  expect(writes.length === 3, 'volume without native reference sent a manufactured identifier');
  S.ui.catalog.children['probe.data'].unshift({id: 'probe.data.mask', name: 'mask', type: 'Table', datasetId: 'table-native-id'});
  CA.catalogRowMenu({dataset: {id: 'probe.data.mask', kind: 'Function'}});
  expect(S.ui.overlay.kind === 'function', 'function menu chose table with the same path');
  CA.catalogRowMenu({dataset: {id: 'probe.data.mask', kind: 'Table'}});
  expect(S.ui.overlay?.kind === 'table', 'swap the guy with the same path closed the menu instead of changing the target');
  CA.catalogRowMenu({dataset: {id: 'probe.data.mask', kind: 'Function'}});
  await CA.catalogRowFavorite({dataset: {value: 'probe.data.mask', kind: 'Function'}});
  expect(JSON.stringify(writes.at(-1)) === JSON.stringify(['function', 'probe.data.mask', true]), 'Favorite wrote in the wrong guy when the path collided');
  for (const [param, id] of [['function', 'probe.data.mask'], ['schema', 'probe.data']]) {
    CA.catalogOpen({dataset: {id}, href: 'http://localhost/#/catalog?' + param + '=' + id}, {preventDefault() {}});
    expect(new URLSearchParams(location.hash.split('?')[1]).get(param) === id, 'favorito abriu o destino errado: ' + param);
  }
  S.ui.overlay = null; S.ui.catalog = saved.catalog; S.ui.params = saved.params;
  catalogApi.listCatalogs = saved.list; Object.assign(activityApi, {recents: saved.recents, favorites: saved.favorites, setFavorite: saved.set});
}

// A late metadata response must not become the visible object under another route or after leaving Catalog.
{
  const {metadataApi} = await import(base + 'services/external-data-api.js');
  const {CCA, connectionsState} = await import(base + 'actions/catalog-connections.js');
  const {C} = await import(base + 'actions/catalog.js');
  const originalGet = metadataApi.get;
  let answer;
  metadataApi.get = () => new Promise(resolve => { answer = resolve; });
  S.ui.route = 'catalog'; S.ui.params = {externalMetadata: 'old_dashboard'};
  S.ui.catalog.destination = 'Connections';
  const old = CCA.xdDetail({dataset: {kind: 'metadata', name: 'old_dashboard'}}, {navigate: false});
  const stale = connectionsState().detail;
  S.ui.params = {externalMetadata: 'new_dashboard'};
  answer({name: 'old_dashboard', systemType: 'tableau', entityType: 'Dashboard', columns: []}); await old;
  expect(stale.item === null && stale.status !== 'ready', 'old metadata response was accepted under another route');

  S.ui.params = {externalMetadata: 'old_dashboard'}; S.ui.catalog.destination = 'Connections';
  const leaving = CCA.xdDetail({dataset: {kind: 'metadata', name: 'old_dashboard'}}, {navigate: false});
  S.ui.route = 'home'; C.cancelCatalog();
  answer({name: 'old_dashboard', systemType: 'tableau', entityType: 'Dashboard', columns: []}); await leaving;
  expect(connectionsState().detail === null, 'exit the Catalog kept a pending external detail');
  metadataApi.get = originalGet;
}

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
// Body the Create notebook sends, checked against the contract by the test running this evidence.
console.log(JSON.stringify({policyNotebook: policyNotebookContent('Only BR', 'CREATE POLICY only_br ON SCHEMA c.s ROW FILTER c.s.f TO `account users` FOR TABLES')}));
process.exit(0);
