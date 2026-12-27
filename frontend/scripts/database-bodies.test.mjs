// Focal check: the bodies of the PostgreSQL and MySQL connector screens match the v1 schemas (DatabaseConnectionRequest,
// DatabaseTestRequest, DatabaseIngestionRequest) and what the server answers is read as the screens expect. The password is
// typed once and sent as text (or as a SecretRef); it is never read back.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {connectionBody, ingestionBody, suggestedName, watermarkColumns, connectorUnavailable, connectorError, operationEnded, opLabel, failureText, driverNotice, updateBody, DRIVERS, SOURCE_IDS, FEDERATION_DRIVERS} from '../src/services/database-connections.js';
import {odataConnectionBody} from '../src/services/odata-connections.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };
const fields = {name:' Vendas ', driver:'postgresql', host:' db.internal ', port:'5432', database:'sales', username:'reader', secret:{provider:'local', id:'source-sales', revision:'1'}};

test('Data sends explicit endpoint and TLS in the contract, without a URL credential', () => {
  const input={name:' Orders ',endpoint:'https://odata.internal/odata/',username:'reader',password:'synthetic-local-test'};
  const body=odataConnectionBody(input);ok('ODataConnectionRequest',body);
  assert.equal(body.tls,true);assert.equal(body.port,443);assert.equal(body.path,'/odata/');assert.equal(body.name,'Orders');
  for(const endpoint of ['https://reader:secret@odata.internal/odata/','https://odata.internal/odata/?secret=value','https://odata.internal/odata/#secret','file:///odata/','https://odata.internal/odata'])assert.throws(()=>odataConnectionBody({...input,endpoint}));
  ok('ODataIngestionRequest',ingestionBody({schema:'Local',table:'Sales',target:{catalog:'workspace',schema:'default',table:'sales'},mode:'incremental',watermarkColumn:'ID'}));
});

test('creating a connection sends a body that matches DatabaseConnectionRequest, with a secret reference', () => {
  const body = connectionBody(fields);
  ok('DatabaseConnectionRequest', body);
  assert.deepEqual(body.password, {provider:'local', id:'source-sales', revision:'1'});
  assert.equal(body.host, 'db.internal');
  assert.equal(body.port, 5432);
  ok('DatabaseConnectionRequest', connectionBody({...fields, driver:'mysql', port:3306}));
  ok('DatabaseConnectionRequest', connectionBody({...fields, driver:'sqlserver', port:1433}));
  ok('DatabaseConnectionRequest', connectionBody({...fields, driver:'oracle', port:1521}));
  assert.ok(!JSON.stringify(body).includes('"password":"'));
});
test('the form refuses what the server would refuse', () => {
  assert.throws(() => connectionBody({...fields, driver:'unsupported'}));
  assert.throws(() => connectionBody({...fields, name:'  '}));
  assert.throws(() => connectionBody({...fields, host:'DB.Internal'}));
  assert.throws(() => connectionBody({...fields, host:'bad host'}));
  assert.throws(() => connectionBody({...fields, port:'0'}));
  assert.throws(() => connectionBody({...fields, port:'70000'}));
  assert.throws(() => connectionBody({...fields, database:''}));
  assert.throws(() => connectionBody({...fields, secret:{provider:'', id:'x', revision:'1'}}));
  assert.throws(() => connectionBody({...fields, secret:'plain text'}));
});
test('testing a connection sends an empty body', () => { ok('DatabaseTestRequest', {}); });
test('an ingestion sends a body that matches DatabaseIngestionRequest', () => {
  const target = {catalog:'workspace', schema:'default', table:'sales'};
  ok('DatabaseIngestionRequest', ingestionBody({schema:'public', table:'sales', target, mode:'full'}));
  const incremental = ingestionBody({schema:'public', table:'sales', target, mode:'incremental', watermarkColumn:'id'});
  ok('DatabaseIngestionRequest', incremental);
  assert.equal(incremental.watermarkColumn, 'id');
  assert.ok(!('watermarkColumn' in ingestionBody({schema:'public', table:'sales', target, mode:'full', watermarkColumn:'id'})));
  assert.throws(() => ingestionBody({schema:'public', table:'sales', target, mode:'incremental'}));
  assert.throws(() => ingestionBody({schema:'public', table:'sales', target:{...target, table:'1x'}, mode:'full'}));
  assert.throws(() => ingestionBody({schema:'public', table:'', target, mode:'full'}));
  assert.throws(() => ingestionBody({schema:'public', table:'sales', target, mode:'cdc'}));
});
test('what the server answers is read as the screens expect', () => {
  const ref = {tenantId:'t', workspaceId:'w', kind:'database-operation', id:'op1', version:'1'};
  const connection = {...ref, kind:'database-connection', id:'c1'};
  const operation = {ref, connection, kind:'ingestion', state:'succeeded', run:{...ref, kind:'run', id:'r1'}, revision:2, target:null, snapshot:null, watermark:null, rows:3, failureCode:null, createdAt:'2026-10-24T00:00:00.000Z'};
  ok('DatabaseOperation', operation);
  ok('DatabaseSchemaPage', {items:['public'], nextCursor:null});
  ok('DatabaseTablePage', {items:[{schema:'public', name:'sales', columns:[{name:'id', type:'integer', nullable:false}, {name:'total', type:'string', nullable:true}]}], nextCursor:null});
  const table = {columns:[{name:'id', type:'integer', nullable:false}, {name:'at', type:'timestamp', nullable:true}, {name:'n', type:'decimal', nullable:false}, {name:'s', type:'string', nullable:false}]};
  assert.deepEqual(watermarkColumns(table).map(c => c.name), ['id', 'n']);
  assert.equal(suggestedName('Order Items'), 'order_items');
  assert.equal(suggestedName('2024'), 't_2024');
  assert.ok(operationEnded(operation) && !operationEnded({state:'running'}) && !operationEnded({state:'queued'}));
  assert.equal(opLabel('queued'), 'Queued');
  assert.match(failureText('snapshot_unconfirmed'), /not confirmed/);
});
test('a refusal is explained and a connector that is off is shown as unavailable', () => {
  assert.ok(connectorUnavailable({status:503}) && connectorUnavailable({status:404}) && !connectorUnavailable({status:403}));
  assert.match(connectorError({status:403, details:[{field:'host', reason:'denied'}]}), /DATACUBE_DATABASE_DESTINATIONS/);
  assert.match(connectorError({status:409, code:'revision_conflict'}), /changed/);
  assert.match(connectorError({status:409}), /test the connection/);
});

import {passwordBody} from '../src/services/database-connections.js';
test('the password typed in the form goes as text, and changing it matches DatabaseConnectionPasswordRequest', () => {
  const {secret, ...rest} = fields;
  const body = connectionBody({...rest, password: 's3cr3t'});
  assert.equal(body.password, 's3cr3t');
  ok('DatabaseConnectionRequest', body);
  ok('DatabaseConnectionPasswordRequest', passwordBody('nova-senha'));
  assert.throws(() => passwordBody(''));
  assert.throws(() => connectionBody({...rest, password: ''}));
});

test('Teradata: body with host, TLS port and user matches DatabaseConnectionRequest; the card maps to the driver', () => {
  assert.equal(SOURCE_IDS['datacube-teradata'], 'teradata'); assert.ok(FEDERATION_DRIVERS.includes('teradata')); assert.equal(DRIVERS.teradata.port, 443); assert.equal(DRIVERS.teradata.vendor, true);
  const body = connectionBody({...fields, name: 'Vendas Teradata', driver: 'teradata', host: 'td.example.com', port: '443', password: 'senha-sintetica-teradata'});
  ok('DatabaseConnectionRequest', body);
  assert.deepEqual([body.driver, body.host, body.port, body.database], ['teradata', 'td.example.com', 443, 'sales']);
  assert.throws(() => connectionBody({...fields, driver: 'teradata', host: 'Bad Host', port: '443', password: 'x'}));
  assert.throws(() => connectionBody({...fields, driver: 'teradata', host: 'td.example.com', port: '70000', password: 'x'}));
});

test('Teradata driver card: unavailable with the reason and the administrator step until the driver is installed', () => {
  const accepted = [{version: '20.0.0.75', file: 'teradatasql-20.0.0.75-py3-none-any.whl', wheelSha256: '3ebc30d317564a09702569869ecbf00872d12802a5c746c05e7937260f14ce01'}];
  assert.equal(driverNotice({driver: 'teradata', state: 'installed', version: '20.0.0.75', reason: null, accepted}), null);
  assert.equal(driverNotice(null), null);
  for (const reason of ['not_configured', 'not_installed', 'unknown_version', 'files_modified']) {
    const notice = driverNotice({driver: 'teradata', state: reason === 'not_installed' || reason === 'not_configured' ? 'not_installed' : 'invalid', version: null, reason, accepted});
    assert.ok(notice && notice.reason.length > 20 && !notice.reason.includes('.reason.'), reason);
    assert.ok(notice.step.includes('install_vendor_driver.py') && notice.step.includes('20.0.0.75') && notice.step.includes(accepted[0].wheelSha256) && !notice.step.includes('{versions}'), reason);
  }
  assert.match(failureText('driver_unavailable'), /not installed/);
});

test('classic database failures: one clear sentence per closed class, naming what to check, never the server text', () => {
  const connection = {host: 'db.acme.com', port: 5432, database: 'sales', username: 'reader'};
  assert.match(failureText('credential_rejected', connection), /rejected the user or password/);
  assert.match(failureText('database_not_found', connection), /database sales does not exist on this server/);
  assert.match(failureText('provider_unreachable', connection), /did not answer at db\.acme\.com:5432.*running and reachable/);
  assert.match(failureText('egress_denied', connection), /db\.acme\.com:5432 is not an approved destination/);
  assert.match(failureText('tls_failed', connection), /TLS handshake failed/);
  assert.match(failureText('tls_required', connection), /requires TLS or does not offer it/);
  for (const code of ['credential_rejected', 'database_not_found', 'provider_unreachable', 'egress_denied', 'tls_failed', 'tls_required']) {
    const text = failureText(code, connection);
    assert.ok(!text.includes('{') && !text.includes('dbc.fail') && !text.includes('reader'), code);
  }
  assert.equal(failureText('credential_rejected'), 'The provider rejected the credential.');
  for (const code of ['database_not_found', 'tls_failed', 'tls_required']) assert.doesNotMatch(failureText(code), /\{|undefined|at\s*\.|database\s{2}/, code + ' without the connection shows a generic sentence, no empty blanks');
});

test('editing a connection: same checks as creating; a blank password is left out (keeps the saved one) and a typed one is sent once', () => {
  const fields = {name: ' Sales ', driver: 'postgresql', host: 'db.acme.com', port: '5433', database: 'sales', username: 'reader', password: ''};
  assert.deepEqual(updateBody(fields), {name: 'Sales', host: 'db.acme.com', port: 5433, database: 'sales', username: 'reader'});
  assert.deepEqual(updateBody({...fields, password: 'new-secret'}), {name: 'Sales', host: 'db.acme.com', port: 5433, database: 'sales', username: 'reader', password: 'new-secret'});
  assert.ok(!('driver' in updateBody(fields)));
  assert.throws(() => updateBody({...fields, host: 'Bad Host'}), /host/);
  assert.throws(() => updateBody({...fields, port: '70000'}), /port/);
  assert.throws(() => updateBody({...fields, username: ''}), /user/);
});
