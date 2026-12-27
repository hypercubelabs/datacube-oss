// Focal check: the bodies of the SQL warehouse screens match the v1 schemas (ComputePoolCreateRequest, ComputePoolUpdateRequest,
// PermissionsRequest) and the pools read from the server are shown as the reference screens expect.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {computePools, poolProjection, poolStatus, capabilitiesFrom} from '../src/services/compute-pools-api.js';
import {updateBody, validate, tagsOf} from '../src/services/compute-warehouses.js';
import {sizeOptions, sizeOfProfile} from '../src/services/compute-sizes.js';
import {computeWarehouseForm} from '../src/components/compute-warehouse-form.js';
import {warehousePermissions} from '../src/components/warehouse-permissions.js';
import {changesFor, rowOf} from '../src/services/warehouse-permissions.js';
import {permissionsRequest} from '../src/services/permissions-api.js';
import {sessionInfo} from '../src/core/session-info.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const ok = (name, body) => assert.ok(check(name)(body), JSON.stringify(check(name).errors));
const pool = (over = {}) => ({ref:{kind:'compute_pool', id:'p1', version:'1'}, engine:{kind:'engine', id:'duckdb', version:'1'}, state:'ready', name:'teste-pool', maxConcurrentRuns:1, maxQueuedRuns:10, createdBy:'sub-1', revision:3, autoStopMinutes:30, startedAt:null, stoppedReason:null, profile:{memoryBytes:268435456, cpuMillis:60000, timeoutSeconds:120}, liveState:'ready', runningRuns:0, queuedRuns:0, ...over});
sessionInfo.set({email:'a@b.c', principal:{tenantId:'t', workspaceId:'w', subjectId:'sub-1', groups:['users']}, logout() {}});
// The detailed screen imports JSON art: the test loader (scripts/loader) lets Node read it, as the screen probes do.
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash:'#/compute?tab=sql-warehouses'});
const {connectToolDialog, connectToolCode, computeWarehouseDetail} = await import('../src/components/compute-warehouse-detail.js');
const files = await import('../src/services/compute-connect-code.js');
const MiB = 1048576;
// What GET /v1/engines/{id}/sizes answers with 512 MiB for 2 queries at a time on an engine that accepts up to 2 GiB per query.
const computeSizePage = {engineId:'duckdb', minMemoryBytes:256 * MiB, maxMemoryBytes:256 * MiB, items:['2X-Small', 'X-Small', 'Small', 'Medium', 'Large', 'X-Large', '2X-Large', '3X-Large', '4X-Large', '5X-Large'].map((name, i) => ({name, memoryBytes:256 * MiB * 2 ** i, available:i === 0, limit:i === 0 ? null : i < 4 ? 'installation' : 'engine'}))};
const conn = {hostname:'dc.example.invalid', port:'443', httpPath:'/v1/compute-pools/p1/sql', jdbcUrl:'jdbc:hive2://dc.example.invalid:443/default;transportMode=http;httpPath=v1/compute-pools/p1/sql;ssl=true', odbcUrl:'', oauthUrl:''};

test('creating a warehouse sends a body that matches ComputePoolCreateRequest', () => {
  const body = computePools.createBody({name:'teste-pool', size:'X-Small', autoStopMinutes:15, maxConcurrentRuns:1}, 'duckdb');
  ok('ComputePoolCreateRequest', body);
  assert.equal(body.profile.memoryBytes, 536870912);
  assert.equal(body.maxQueuedRuns, 10);
});
test('editing sends only what changed, matching ComputePoolUpdateRequest', () => {
  const row = poolProjection(pool());
  const fields = {name:'teste-pool', size:'2X-Small', autoStopEnabled:true, autoStopMinutes:30, maxClusters:1};
  assert.deepEqual(updateBody(fields, row), {});
  const body = updateBody({...fields, name:'teste-pool2', size:'Small', autoStopEnabled:false, maxClusters:1, autoStopMinutes:30}, row);
  assert.deepEqual(Object.keys(body).sort(), ['autoStopMinutes', 'name', 'profile']);
  assert.equal(body.autoStopMinutes, 0);
  ok('ComputePoolUpdateRequest', body);
});
test('the form refuses what the server would refuse', () => {
  assert.throws(() => validate({name:'  ', size:'Small', maxClusters:1, autoStopMinutes:10}));
  // The size table is the server's (GET /v1/engines/{id}/sizes): a size it does not accept is refused with its reason.
  const sizes = sizeOptions(computeSizePage);
  assert.throws(() => validate({name:'a', size:'Large', maxClusters:1, autoStopMinutes:10}, sizes), /engine/);
  assert.throws(() => validate({name:'a', size:'Medium', maxClusters:1, autoStopMinutes:10}, sizes), /installation/);
  assert.throws(() => validate({name:'a', size:'Huge', maxClusters:1, autoStopMinutes:10}));
  assert.throws(() => validate({name:'a', size:'Small', maxClusters:1, autoStopMinutes:10, tags:[{key:'k', value:'1'}, {key:'k', value:'2'}]}), /only once/);
  assert.throws(() => validate({name:'a', size:'Small', maxClusters:1, autoStopMinutes:10, tags:[{key:'', value:'só valor'}]}));
  assert.throws(() => validate({name:'a', size:'Small', maxClusters:1, autoStopMinutes:10, channel:'CHANNEL_NAME_BETA'}));
  assert.throws(() => validate({name:'a', size:'Small', maxClusters:0, autoStopMinutes:10}));
  assert.throws(() => validate({name:'a', size:'Small', maxClusters:1, autoStopMinutes:2}));
  assert.equal(validate({name:' a ', size:'Small', maxClusters:2, autoStopEnabled:false, autoStopMinutes:2}).autoStopMinutes, 0);
});
test('a pool is shown with its name, creator, size, auto stop and status', () => {
  const row = poolProjection(pool());
  assert.equal(row.name, 'teste-pool');
  assert.equal(row.size, '2X-Small');
  assert.equal(row.autoStop, 'After 30 minutes of inactivity');
  assert.equal(row.status, 'Running');
  assert.equal(poolProjection(pool({createdBy:'installation-cli'})).creator, 'Datacube installation');
  assert.equal(poolProjection(pool({autoStopMinutes:0})).autoStop, 'Disabled');
  assert.equal(poolStatus(pool({liveState:'unavailable', startedAt:new Date().toISOString()})), 'Starting');
  assert.equal(poolStatus(pool({liveState:'unavailable', startedAt:'2020-01-01T00:00:00.000Z'})), 'Stopped');
  assert.equal(poolStatus(pool({state:'stopped'})), 'Stopped');
  assert.equal(poolStatus(pool({state:'draining'})), 'Stopping');
});
test('permissions: Can use is run, Can manage is manage, and only changed rows are sent', () => {
  const me = {kind:'human', id:'sub-1', displayName:'a@b.c'}, users = {kind:'group', id:'users', displayName:'users'};
  const grants = [
    {policyId:'adm', principal:{kind:'group', id:'admin', displayName:'admin'}, level:null, operations:['read', 'write'], allowedColumns:[], rowFilterDigest:null, purpose:null, inheritedFrom:{kind:'compute_pool', id:null}, owner:false, editable:false},
    {policyId:'u1', principal:users, level:'run', operations:['execute', 'read'], allowedColumns:[], rowFilterDigest:null, purpose:null, inheritedFrom:null, owner:false, editable:true}];
  const before = grants.map(rowOf);
  assert.deepEqual(before.map(r => r.permission), ['CAN_MANAGE', 'CAN_USE']);
  assert.equal(before[0].canEdit, false);
  const after = [before[0], {...before[1], permission:'CAN_MANAGE'}, {principal:'a@b.c', kind:'human', principalId:me.id, permission:'CAN_VIEW'}];
  const changes = changesFor(before, after);
  assert.deepEqual(changes, [{principal:{kind:'group', id:'users'}, level:'manage', policyId:'u1'}, {principal:{kind:'human', id:'sub-1'}, level:'view'}]);
  ok('PermissionsRequest', permissionsRequest('compute_pool', changes));
  assert.deepEqual(changesFor(before, [before[0]]), [{principal:{kind:'group', id:'users'}, level:null, policyId:'u1'}]);
  ok('PermissionsRequest', permissionsRequest('compute_pool', changesFor(before, [before[0]])));
});
test('what a person may do comes from the grandparents that name them or their groups', () => {
  const grant = (principal, level, operations = ['read']) => ({principal, level, operations});
  assert.equal(capabilitiesFrom([grant({kind:'group', id:'users'}, 'run', ['execute', 'read'])]).canStart, false);
  assert.equal(capabilitiesFrom([grant({kind:'group', id:'users'}, 'run', ['execute', 'read'])]).canUse, true);
  assert.equal(capabilitiesFrom([grant({kind:'human', id:'sub-1'}, 'manage', ['read', 'write'])]).canStart, true);
  assert.equal(capabilitiesFrom([grant({kind:'human', id:'other'}, 'manage', ['read', 'write'])]).canEdit, false);
});

// DAT-279 (CMP-07, CMP-08, CMP-09): sizes, Tags and Channel from the server and Assign new owner.
test('sizes come from the server page and the form disables what it does not accept, with the reason', () => {
  ok('ComputeSizePage', computeSizePage);
  const sizes = sizeOptions(computeSizePage);
  assert.deepEqual(sizes.filter(size => size.available).map(size => size.value), ['2X-Small']);
  assert.equal(sizeOfProfile({memoryBytes:4096 * MiB}), 'Large');
  const html = computeWarehouseForm({draft:{name:'w', size:'2X-Small'}, sizes, sizeOpen:true});
  assert.match(html, /data-value="Large"><span class="compute-wh-size-name">Large<\/span><span class="compute-wh-rate">4 GiB/);
  assert.match(html, /aria-disabled="true" title="The engine of this warehouse does not accept this much memory for one query\."/);
  assert.match(html, /aria-disabled="true" title="This installation does not have this much memory for one query\."/);
  assert.doesNotMatch(html, /Not available in this installation yet/);
  // Without the server page every size is offered; the server decides on save.
  assert.doesNotMatch(computeWarehouseForm({draft:{name:'w', size:'2X-Small'}, sizeOpen:true}), /aria-disabled/);
});
test('Tags and Channel are editable and go in the create and update bodies', () => {
  const html = computeWarehouseForm({draft:{name:'w', size:'2X-Small', tags:[{key:'equipe', value:'acervo'}, {key:'', value:''}], channel:'CHANNEL_NAME_PREVIEW'}, advanced:true});
  assert.match(html, /name="tagKey0"[^>]*value="equipe"/);
  assert.doesNotMatch(html, /name="tagKey\d"[^>]*disabled/);
  assert.match(html, /value="CHANNEL_NAME_PREVIEW"[^>]*checked/);
  assert.doesNotMatch(html, /name="channel"[^>]*disabled/);
  assert.deepEqual(tagsOf([{key:' equipe ', value:'acervo'}, {key:'', value:''}]), [{key:'equipe', value:'acervo'}]);
  const valid = validate({name:'a', size:'2X-Small', maxClusters:1, autoStopMinutes:10, tags:[{key:'equipe', value:'acervo'}, {key:'', value:''}], channel:'CHANNEL_NAME_PREVIEW'}, sizeOptions(computeSizePage));
  const create = computePools.createBody({name:'a', size:'2X-Small', autoStopMinutes:10, maxConcurrentRuns:1, tags:valid.tags, channel:valid.channel}, 'duckdb');
  ok('ComputePoolCreateRequest', create);
  assert.deepEqual([create.tags, create.channel], [[{key:'equipe', value:'acervo'}], 'CHANNEL_NAME_PREVIEW']);
  const row = poolProjection(pool({tags:[{key:'equipe', value:'acervo'}], channel:'CHANNEL_NAME_CURRENT', owner:{kind:'human', id:'sub-1'}}));
  assert.deepEqual([row.channel, row.channelName, row.owner], ['Current', 'CHANNEL_NAME_CURRENT', {kind:'human', id:'sub-1'}]);
  const fields = {name:'teste-pool', size:'2X-Small', autoStopEnabled:true, autoStopMinutes:30, maxClusters:1};
  assert.deepEqual(updateBody({...fields, tags:[{key:'equipe', value:'acervo'}, {key:'', value:''}], channel:'CHANNEL_NAME_CURRENT'}, row), {});
  const body = updateBody({...fields, tags:[{key:'custo', value:'1'}], channel:'CHANNEL_NAME_PREVIEW'}, row);
  assert.deepEqual(body, {tags:[{key:'custo', value:'1'}], channel:'CHANNEL_NAME_PREVIEW'});
  ok('ComputePoolUpdateRequest', body);
  assert.match(computeWarehouseDetail({warehouse:row, ui:{tab:'overview'}}), /<dt>Channel<\/dt><dd>Current<\/dd>/);
});
test('Connection details: the token link opens Access tokens and the tools show proven code or the values', () => {
  const html = computeWarehouseDetail({warehouse:{id:'p1', name:'w', status:'Running'}, ui:{tab:'connection', connection:{status:'success', data:conn}}});
  assert.match(html, /<a class="text-link" href="#\/settings\?section=developer&view=access-tokens"[^>]*>Create a personal access token<\/a>/);
  assert.doesNotMatch(html, /computeWarehouseTokenInfo/);
  assert.match(html, /data-a="computeWarehouseConnectTool" data-value="Python"(?![^>]*disabled)/);
  const java = connectToolDialog({tool:'Java', conn});
  assert.match(java, /DriverManager\.getConnection\(url, &quot;token&quot;, System\.getenv\(&quot;DATACUBE_TOKEN&quot;\)\)/);
  assert.ok(connectToolCode('Java', conn).includes(JSON.stringify(conn.jdbcUrl)));
  assert.match(java, />Copy code</);
  const node = connectToolCode('Node.js', conn);
  assert.match(node, /host: "dc\.example\.invalid", port: 443, options: \{ path: "\/v1\/compute-pools\/p1\/sql", https: true \}/);
  assert.match(connectToolCode('Node.js', {...conn, hostname:'127.0.0.1'}), /https: false/);
  // DAT-279 (CMP-02): Python, Go and dbt get the code of the module the gateway test runs against impyla, gohive and dbt-hive.
  const python = connectToolCode('Python', conn);
  assert.match(python, /^# pip install impyla==0\.24\.0$/m);
  assert.match(python, /host="dc\.example\.invalid",\n {4}port=443,\n {4}use_http_transport=True,\n {4}http_path="v1\/compute-pools\/p1\/sql",\n {4}use_ssl=True,\n {4}verify_cert=True,/);
  assert.match(python, /user="token",\n {4}password=os\.environ\["DATACUBE_TOKEN"\]/);
  assert.match(connectToolCode('Python', {...conn, hostname:'127.0.0.1', port:'8470'}), /port=8470,[\s\S]*use_ssl=False,(?![\s\S]*verify_cert)/);
  const go = connectToolCode('Go', conn);
  assert.match(go, /^\/\/ go get github\.com\/beltran\/gohive@v1\.8\.1$/m);
  assert.match(go, /configuration\.HTTPPath = "v1\/compute-pools\/p1\/sql"/);
  assert.match(go, /configuration\.TLSConfig = &tls\.Config\{\}/);
  assert.match(go, /gohive\.Connect\("dc\.example\.invalid", 443, "NONE", configuration\)/);
  assert.match(go, /configuration\.Password = os\.Getenv\("DATACUBE_TOKEN"\)/);
  assert.doesNotMatch(connectToolCode('Go', {...conn, hostname:'localhost'}), /crypto\/tls|TLSConfig/);
  const dbt = connectToolCode('dbt', conn);
  assert.match(dbt, /^# pip install dbt-hive==1\.11\.2$/m);
  assert.match(dbt, /^ {6}type: hive\n {6}auth_type: ldap\n {6}host: "dc\.example\.invalid"\n {6}port: 443\n {6}use_http_transport: true\n {6}http_path: "v1\/compute-pools\/p1\/sql"\n {6}use_ssl: true\n {6}schema: default$/m);
  assert.match(dbt, /username: token\n {6}password: "\{\{ env_var\('DATACUBE_TOKEN'\) \}\}"/);
  for (const [tool, step] of [['Python', /Install impyla 0\.24\.0/], ['Go', /gohive v1\.8\.1/], ['dbt', /Install dbt-hive 1\.11\.2/]]) {
    const dialog = connectToolDialog({tool, conn});
    assert.match(dialog, step);
    assert.match(dialog, /<pre class="warehouse-connect-code"[^>]* aria-label="Connection code for [^"]+"[^>]*><code>/);
    assert.match(dialog, /data-a="computeWarehouseToolCopy" >Copy code</);
    assert.doesNotMatch(dialog, /computeWarehouseToolDownload/);
  }
  for (const code of [python, go, dbt, connectToolCode('Java', conn), node]) assert.doesNotMatch(code, /dcpat\.|Bearer /, 'no token in the code');
  // More tools has no code: the values, the authentication and the clients tested.
  assert.equal(connectToolCode('More tools', conn), '');
  const other = connectToolDialog({tool:'More tools', conn});
  assert.match(other, /<dt>HTTP path<\/dt><dd>\/v1\/compute-pools\/p1\/sql<\/dd>/);
  assert.match(other, /<dt>User name<\/dt><dd>token<\/dd>/);
  assert.match(other, />Copy values</);
  assert.match(other, /Apache Hive JDBC 4\.0\.1, impyla 0\.24\.0, gohive v1\.8\.1, dbt-hive 1\.11\.2 and hive-driver 0\.3\.0/);
});
// A small XML reader for the .tds: well-formed nesting and the attributes of each element.
function xmlTree(text) {
  assert.match(text, /^<\?xml version='1\.0' encoding='utf-8' \?>\n/);
  const root = {children:[]}, stack = [root];
  for (const [, close, name, attrs, self] of text.replace(/^<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+='[^'<]*')*)\s*(\/?)>/g)) {
    if (close) { assert.equal(stack.pop().name, name, `closing ${name}`); continue; }
    const node = {name, attrs:Object.fromEntries([...attrs.matchAll(/([\w:.-]+)='([^']*)'/g)].map(([, k, v]) => [k, v.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')])), children:[]};
    stack.at(-1).children.push(node);
    if (!self) stack.push(node);
  }
  assert.equal(stack.length, 1, 'every element is closed');
  assert.equal(root.children.length, 1, 'one root element');
  return root.children[0];
}
test('Connection files: the Tableau .tds and the Power BI .pbids follow the public formats and carry no credential', () => {
  const {connectionFile, FILE_TOOLS, ODBC_DRIVER} = files;
  assert.deepEqual([...FILE_TOOLS], ['Tableau', 'Power BI']);
  assert.equal(connectionFile('Python', conn), null);
  assert.equal(connectionFile('Tableau', null), null);
  // Tableau data source (.tds): <datasource> with a federated connection and one named connection of the
  // Other Databases (JDBC) connector (class genericjdbc), the attributes Tableau Desktop writes for it.
  const tds = connectionFile('Tableau', conn, 'Sales warehouse');
  assert.deepEqual([tds.name, tds.type], ['Sales-warehouse.tds', 'application/xml']);
  const datasource = xmlTree(tds.content);
  assert.equal(datasource.name, 'datasource');
  assert.deepEqual(Object.keys(datasource.attrs).sort(), ['formatted-name', 'inline', 'version', 'xmlns:user']);
  assert.equal(datasource.attrs.inline, 'true');
  const [federated] = datasource.children;
  assert.deepEqual([federated.name, federated.attrs.class, datasource.children.length], ['connection', 'federated', 1]);
  const [named] = federated.children[0].children;
  assert.deepEqual([federated.children[0].name, named.name, named.attrs.name], ['named-connections', 'named-connection', 'genericjdbc.datacube']);
  const jdbc = named.children[0];
  assert.equal(jdbc.name, 'connection');
  assert.deepEqual(Object.keys(jdbc.attrs).sort(), ['class', 'dbname', 'dialect', 'jdbcproperties', 'jdbcurl', 'port', 'schema', 'server', 'username', 'warehouse']);
  assert.deepEqual([jdbc.attrs.class, jdbc.attrs.dialect, jdbc.attrs.jdbcurl, jdbc.attrs.server, jdbc.attrs.port, jdbc.attrs.username, jdbc.attrs.schema], ['genericjdbc', 'genericjdbc', conn.jdbcUrl, 'dc.example.invalid', '443', 'token', 'default']);
  assert.doesNotMatch(tds.content, /password/i);
  const odd = xmlTree(connectionFile('Tableau', {...conn, jdbcUrl:"jdbc:hive2://h:443/default;a='x'&b=<y>"}, "O'Neil & <Co>").content);
  assert.equal(odd.children[0].children[0].children[0].children[0].attrs.jdbcurl, "jdbc:hive2://h:443/default;a='x'&b=<y>");
  assert.equal(odd.attrs['formatted-name'], "O'Neil & <Co> (dc.example.invalid)");
  // Power BI data source (.pbids): version 0.1, exactly one connection, details.protocol and details.address of the
  // ODBC connector, options and mode. The keys are these of a HiveServer2 ODBC driver; user name only, no password.
  const pbids = connectionFile('Power BI', conn, 'Sales warehouse');
  assert.deepEqual([pbids.name, pbids.type], ['Sales-warehouse.pbids', 'application/json']);
  const data = JSON.parse(pbids.content);
  assert.deepEqual(Object.keys(data), ['version', 'connections']);
  assert.equal(data.version, '0.1');
  assert.equal(data.connections.length, 1);
  const [connection] = data.connections;
  assert.deepEqual(Object.keys(connection).sort(), ['details', 'mode', 'options']);
  assert.ok(['DirectQuery', 'Import'].includes(connection.mode));
  assert.equal(connection.details.protocol, 'odbc');
  assert.deepEqual(connection.details.address, {options:{Driver:ODBC_DRIVER, Host:'dc.example.invalid', Port:'443', Schema:'default', HiveServerType:'2', ThriftTransport:'2', HTTPPath:'v1/compute-pools/p1/sql', SSL:'1', AuthMech:'3', UID:'token'}});
  assert.equal(JSON.parse(connectionFile('Power BI', {...conn, hostname:'127.0.0.1'}).content).connections[0].details.address.options.SSL, '0');
  assert.doesNotMatch(pbids.content, /PWD|password/i);
  // The dialog: Tableau shows the JDBC URL, Power BI the host values; both offer the file.
  for (const [tool, value] of [['Tableau', /<dt>JDBC URL<\/dt>/], ['Power BI', /<dt>HTTP path<\/dt><dd>\/v1\/compute-pools\/p1\/sql<\/dd>/]]) {
    const dialog = connectToolDialog({tool, conn});
    assert.match(dialog, value);
    assert.match(dialog, /<dt>User name<\/dt><dd>token<\/dd>/);
    assert.match(dialog, /<button class="btn primary" data-a="computeWarehouseToolDownload" >Download connection file<\/button>/);
    assert.match(dialog, /<button class="btn" data-a="computeWarehouseToolCopy" >Copy values</);
    assert.match(dialog, /Download the connection file and open it/);
  }
  assert.match(connectToolDialog({tool:'Tableau'}), /data-a="computeWarehouseToolDownload" disabled/);
});
// Catalog › Open in › Tableau Desktop / Power BI Desktop (DAT-264): the same files, pointed at the open table.
test('Connection files of a Catalog table: the session database is catalog.schema and Tableau gets the table relation', () => {
  const {connectionFile, tableOf, ODBC_DRIVER} = files;
  assert.deepEqual(tableOf({fullName:'main.sales.orders'}), {catalog:'main', schema:'sales', name:'orders'});
  assert.deepEqual(tableOf({catalog:'main', schema:'sales', name:'orders'}), {catalog:'main', schema:'sales', name:'orders'});
  for (const bad of [null, {fullName:'orders'}, {fullName:'main.sales'}, {fullName:"main.sales.o'rders"}, {fullName:'main.sa les.orders'}, {fullName:'a.b.c.d'}]) assert.equal(tableOf(bad), null, JSON.stringify(bad));
  const table = tableOf({fullName:'main.sales.orders'});
  const tds = connectionFile('Tableau', conn, 'Sales warehouse', table);
  assert.deepEqual([tds.name, tds.type], ['orders.tds', 'application/xml']);
  const datasource = xmlTree(tds.content), [federated] = datasource.children;
  assert.equal(datasource.attrs['formatted-name'], 'main.sales.orders (dc.example.invalid)');
  assert.deepEqual(federated.children.map(c => c.name), ['named-connections', 'relation']);
  const jdbc = federated.children[0].children[0].children[0];
  assert.equal(jdbc.attrs.jdbcurl, 'jdbc:hive2://dc.example.invalid:443/main.sales;transportMode=http;httpPath=v1/compute-pools/p1/sql;ssl=true');
  assert.deepEqual([jdbc.attrs.dbname, jdbc.attrs.schema, jdbc.attrs.username], ['main.sales', 'sales', 'token']);
  assert.deepEqual(federated.children[1].attrs, {connection:'genericjdbc.datacube', name:'orders', table:'[sales].[orders]', type:'table'});
  assert.doesNotMatch(tds.content, /password/i);
  const pbids = connectionFile('Power BI', conn, 'Sales warehouse', table);
  assert.deepEqual([pbids.name, pbids.type], ['orders.pbids', 'application/json']);
  const data = JSON.parse(pbids.content);
  assert.deepEqual(Object.keys(data), ['version', 'connections']);
  assert.deepEqual(data.connections[0].details.address, {options:{Driver:ODBC_DRIVER, Host:'dc.example.invalid', Port:'443', Schema:'main.sales', HiveServerType:'2', ThriftTransport:'2', HTTPPath:'v1/compute-pools/p1/sql', SSL:'1', AuthMech:'3', UID:'token'}});
  assert.doesNotMatch(pbids.content, /PWD|password/i);
  // With the table, the warehouse files stay as they were; a JDBC URL in another shape gives in Tableau file of the table
  // (Power BI does not use the JDBC URL).
  assert.equal(connectionFile('Tableau', conn, 'W', null).content, connectionFile('Tableau', conn, 'W').content);
  assert.equal(connectionFile('Tableau', {...conn, jdbcUrl:'odbc:x'}, 'W', table), null);
  assert.equal(JSON.parse(connectionFile('Power BI', {...conn, jdbcUrl:''}, 'W', table).content).connections[0].details.address.options.Schema, 'main.sales');
});
test('Assign new owner: the bear follows who may do it and the PUT body matches ComputePoolOwnerRequest', async () => {
  const base = {id:'p1', name:'w', status:'success', canEdit:true, grants:[{principal:'a@b.c', kind:'human', principalId:'sub-1', permission:'IS_OWNER', canEdit:false}]};
  assert.match(warehousePermissions({...base, canAssignOwner:true}), /data-a="warehousePermissionSettings"[^>]*data-focus="warehouse-permission-settings" >/);
  assert.match(warehousePermissions({...base, canAssignOwner:false}), /data-focus="warehouse-permission-settings" disabled title="Only the owner of this SQL warehouse or a workspace admin can assign a new owner\."/);
  const owner = warehousePermissions({...base, canAssignOwner:true, ownerMode:true, ownerPrincipal:'a@b.c', owners:['a@b.c', 'bia@x.y', 'svc-relatorios'], ownerSubject:'bia@x.y'});
  assert.deepEqual([...owner.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]), ['bia@x.y', 'svc-relatorios']);
  assert.match(owner, /data-a="warehousePermissionOwnerConfirm" >/);
  const calls = [];
  globalThis.window = globalThis.window || {dispatchEvent() {}};
  globalThis.document = globalThis.document || {cookie: ''};
  globalThis.fetch = async (path, init) => {
    if (path === '/auth/state') return {ok:true, status:200, json:async () => ({authenticated:false, setupRequired:false, recoveryRequired:false, csrfToken:'c'.repeat(40)})};
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({path, method:init.method || 'GET', body, key:init.headers?.['Idempotency-Key'] ?? null, etag:init.headers?.['If-Match'] ?? null});
    const answer = path.startsWith('/v1/engines/') ? computeSizePage : pool({revision:path.endsWith('/owner') ? 4 : 3, owner:path.endsWith('/owner') ? body.owner : {kind:'human', id:'sub-1'}});
    return {ok:true, status:200, json:async () => answer, headers:{get:name => name.toLowerCase() === 'etag' ? `"${answer.revision ?? 3}"` : null}};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  const moved = await computePools.assignOwner('p1', {kind:'service', id:'svc-relatorios', displayName:'svc-relatorios'});
  const put = calls.find(call => call.method === 'PUT');
  assert.equal(put.path, '/v1/compute-pools/p1/owner');
  ok('ComputePoolOwnerRequest', put.body);
  assert.deepEqual(put.body, {owner:{kind:'service', id:'svc-relatorios'}});
  assert.deepEqual([put.etag, typeof put.key], ['"3"', 'string']);
  assert.deepEqual(moved.owner, {kind:'service', id:'svc-relatorios'});
  const page = await computePools.sizes('duckdb');
  assert.equal(calls.at(-1).path, '/v1/engines/duckdb/sizes');
  assert.deepEqual(sizeOptions(page).map(size => size.available), [true, false, false, false, false, false, false, false, false, false]);
});
// CMP-03 / CAT-13: the warehouse file and table file open as valid XML and JSON, with host, port and HTTP path, without token and with the right type.
test('Connection files (warehouse and table): valid content, host, port and HTTP path, MIME type and no token', () => {
  const {connectionFile, tableOf} = files, secret = 'dcpat.' + 'x'.repeat(24);
  const withToken = {...conn, jdbcUrl: conn.jdbcUrl};
  for (const table of [null, tableOf({fullName: 'main.sales.orders'})]) {
    const tds = connectionFile('Tableau', withToken, 'Sales', table), pbids = connectionFile('Power BI', withToken, 'Sales', table);
    assert.match(tds.name, /\.tds$/); assert.equal(tds.type, 'application/xml');
    assert.match(pbids.name, /\.pbids$/); assert.equal(pbids.type, 'application/json');
    const jdbc = xmlTree(tds.content).children[0].children[0].children[0].children[0].attrs;
    assert.deepEqual([jdbc.server, jdbc.port], ['dc.example.invalid', '443']);
    assert.ok(jdbc.jdbcurl.includes('httpPath=v1/compute-pools/p1/sql'), 'HTTP path in the JDBC URL');
    const options = JSON.parse(pbids.content).connections[0].details.address.options;
    assert.deepEqual([options.Host, options.Port, options.HTTPPath], ['dc.example.invalid', '443', 'v1/compute-pools/p1/sql']);
    for (const file of [tds, pbids]) {
      assert.ok(!file.content.includes(secret) && !/dcpat\.|Bearer |password|PWD|token=/i.test(file.content.replace(/username='token'|"UID": "token"/g, '')), 'no token or password in ' + file.name);
      assert.ok(!file.name.includes('dcpat'), 'no token in the name');
    }
  }
});
