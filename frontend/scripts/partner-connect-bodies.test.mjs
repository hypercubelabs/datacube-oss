// Partner Connect (DAT-248, CON-16): the body of "Connect" matches the PartnerConnectionRequest contract; the wizard shows the token once (only
// in the creation response) and never in the existing connection; the link "Connect to <partner>" only accepts https without token; The cards are grouped by category.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {connectBody, partnerGroups, partnerKey, safeConnectUrl, DEFAULT_TOKEN_DAYS} from '../src/services/partner-connect-api.js';
import {partnerConnectDialog} from '../src/components/partner-connect.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };

const item = {id: 'partner-fivetran-integration', name: 'Fivetran', vendor: 'Fivetran', category: 'Data ingestion', ingestion: true, privileges: ['USE CATALOG', 'USE SCHEMA', 'SELECT', 'CREATE TABLE'], site: 'https://fivetran.com/signup', connected: false, connection: null};
const connection = {id: 'pc-7f2e4a1c-5b3d-4e6f-8a9b-0c1d2e3f4a5b', partner: item.id, partnerName: 'Fivetran', servicePrincipal: {id: 'svc-1', name: 'FIVETRAN_USER'}, tokenId: '2c7a9f3e-1b4d-4c8e-9f0a-6d5b4c3a2e1f', tokenExpiresAt: '2027-02-08T12:00:00Z', catalog: 'workspace', schema: 'default', computePool: 'pool-duckdb', computePoolCreated: false, privileges: item.privileges, state: 'connected', endpoint: {serverHostname: 'datacube.example.invalid', port: 443, httpPath: '/v1/compute-pools/pool-duckdb/sql', jdbcUrl: 'jdbc:hive2://datacube.example.invalid:443/default;transportMode=http;httpPath=v1/compute-pools/pool-duckdb/sql;cookieAuth=false;ssl=true', zerobusPath: '/zerobus/v1/tables/{table}/insert'}, connectUrl: 'https://fivetran.com/signup?source=datacube&host=datacube.example.invalid&catalog=workspace&schema=default&principal=FIVETRAN_USER', createdBy: 'ana', createdAt: '2026-11-10T12:00:00Z', disconnectedAt: null, revision: 1, etag: '"' + 'a'.repeat(64) + '"'};
const SECRET = 'dcpat.dGVuYW50LWE.2c7a9f3e-1b4d-4c8e-9f0a-6d5b4c3a2e1f.credential-synthetic-value';

test('connect body: catalog, schema, warehouse (or none = create <PARTNER>_ENDPOINT) and lifetime in days, as the contract wants', () => {
  const body = connectBody({partner: item.id, catalog: 'workspace', schema: 'default', computePool: 'pool-duckdb', tokenLifetimeDays: '90'});
  valid('PartnerConnectionRequest', body);
  assert.deepEqual(body, {partner: item.id, catalog: 'workspace', schema: 'default', computePool: 'pool-duckdb', tokenLifetimeDays: 90});
  valid('PartnerConnectionRequest', connectBody({partner: item.id, catalog: 'workspace', schema: 'default', computePool: '', tokenLifetimeDays: DEFAULT_TOKEN_DAYS}));
  assert.equal(connectBody({partner: item.id, catalog: 'workspace', schema: 'default', computePool: '', tokenLifetimeDays: 30}).computePool, null);
  assert.throws(() => connectBody({partner: item.id, catalog: '', schema: 'default', tokenLifetimeDays: 90}), /catalog/);
  assert.throws(() => connectBody({partner: item.id, catalog: 'workspace', schema: 'default', tokenLifetimeDays: 0}), /between 1 and 366/);
  assert.throws(() => connectBody({partner: item.id, catalog: 'workspace', schema: 'default', tokenLifetimeDays: 1.5}), /whole number/);
});

test('the token is shown once: only the creation result renders it; the existing connection, the loading and the form never do', () => {
  const shown = partnerConnectDialog({item, status: 'ready', result: {connection, secret: SECRET, replayed: false}});
  assert.equal(shown.split(SECRET).length - 1, 1, 'exactly one occurrence, in the read-only field');
  assert.match(shown, /data-a="marketplacePartnerCopy"/);
  assert.match(shown, /FIVETRAN_USER/);
  assert.match(shown, /jdbc:hive2:/);
  const replayed = partnerConnectDialog({item, status: 'ready', result: {connection, replayed: true}});
  assert.ok(!replayed.includes('dcpat') && !replayed.includes('marketplacePartnerCopy'));
  for (const state of [{item, status: 'loading'}, {item, status: 'ready', connection, draft: {}}, {item, status: 'ready', draft: {catalog: 'workspace', schema: 'default'}, catalogs: [{name: 'workspace'}], schemas: [{name: 'default'}], pools: []}])
    assert.ok(!partnerConnectDialog(state).includes('dcpat'), JSON.stringify(state.status));
  const existing = partnerConnectDialog({item: {...item, connected: true}, status: 'ready', connection});
  assert.match(existing, /data-a="marketplacePartnerDisconnectAsk"/);
  assert.ok(!existing.includes(connection.tokenId), 'the credential id is not public either');
  const confirm = partnerConnectDialog({item: {...item, connected: true}, status: 'ready', connection, confirmDisconnect: true});
  assert.match(confirm, /role="alertdialog"/);
  assert.match(confirm, /data-a="marketplacePartnerDisconnect"/);
});

test('"Connect to partner" opens the partner site with public parameters only; a link carrying a token or secret is refused', () => {
  assert.equal(safeConnectUrl(connection.connectUrl), connection.connectUrl);
  assert.match(partnerConnectDialog({item, status: 'ready', result: {connection, secret: SECRET, replayed: false}}), /href="https:\/\/fivetran\.com\/signup\?source=datacube[^"]*" target="_blank" rel="noopener noreferrer"/);
  assert.equal(safeConnectUrl('https://fivetran.com/signup?token=' + SECRET), '');
  assert.equal(safeConnectUrl('https://fivetran.com/signup?x=' + SECRET), '');
  assert.equal(safeConnectUrl('http://fivetran.com/signup'), '');
  assert.ok(!partnerConnectDialog({item, status: 'ready', result: {connection: {...connection, connectUrl: 'https://fivetran.com/signup?secret=' + SECRET}, replayed: true}}).includes('href='));
});

test('the form offers "Create <PARTNER>_ENDPOINT" and names the principal <PARTNER>_USER; partners group by category in the reference order', () => {
  const form = partnerConnectDialog({item, status: 'ready', draft: {catalog: 'workspace', schema: 'default', computePool: '', tokenLifetimeDays: 90}, catalogs: [{name: 'workspace'}], schemas: [{name: 'default'}], pools: [{id: 'pool-duckdb', name: 'Starter Warehouse'}]});
  assert.match(form, /FIVETRAN_ENDPOINT/);
  assert.match(form, /FIVETRAN_USER/);
  assert.match(form, /Starter Warehouse/);
  assert.match(form, /USE CATALOG, USE SCHEMA, SELECT, CREATE TABLE/);
  assert.equal(partnerKey({vendor: 'Informatica Cloud Data Integration'}), 'INFORMATICA');
  assert.equal(partnerKey({vendor: 'Matillion Data Productivity Cloud'}), 'MATILLION');
  assert.equal(partnerKey({vendor: 'Hevo Data'}), 'HEVO_DATA');
  const groups = partnerGroups([{...item, id: 'b', category: 'Data preparation and transformation'}, item]);
  assert.deepEqual(groups.map(g => g.title), ['Data ingestion', 'Data preparation and transformation']);
  assert.equal(groups[0].items[0].badge, 'Partner');
});
