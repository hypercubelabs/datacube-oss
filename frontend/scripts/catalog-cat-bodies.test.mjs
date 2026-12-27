// Front CAT (DAT-248): what the Catalog items send and read matches with the contract v1 — Visual prep date from the table,
// Create schema, certification, destinations and function favorite, and the notebook of a policy code.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const openapi = JSON.parse(readFileSync(new URL('../../contracts/v1/openapi.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const valid = (name, body) => { const fn = check(name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };
const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: '1'});
const kinds = (path, method) => openapi.paths[path][method].parameters.find(p => p.name === 'kind').schema.enum;

const {visualPrepFromTable, schemaCreateHref} = await import('../src/services/catalog-destinations.js');

test('Visual prep date of the table: document with the table as Source, accepted by the contract', () => {
  const document = visualPrepFromTable({fullName: 'main.sales.orders', name: 'orders'});
  valid('VisualPrepRequest', {name: 'orders prep', document});
  assert.equal(document.nodes[0].type, 'source'); assert.equal(document.nodes[0].config.sample, 'main.sales.orders'); assert.deepEqual(document.edges, []);
  assert.throws(() => visualPrepFromTable(null), /authorized table/);
  assert.throws(() => visualPrepFromTable({fullName: 'orders'}), /authorized table/);
});

test('Create of schema: Table, Function and Model open the owner screen with catalog and schema', () => {
  const object = {type: 'Schema', id: 'main.sales'};
  const params = href => new URLSearchParams(href.split('?')[1]);
  const table = schemaCreateHref('Table', object);
  assert.match(table, /^#\/data-ingestion\?/); assert.equal(params(table).get('source'), 'files-create-or-modify-table'); assert.equal(params(table).get('catalog'), 'main'); assert.equal(params(table).get('schema'), 'sales');
  const fn = schemaCreateHref('Function', object);
  assert.match(fn, /^#\/sql-editor\?/); assert.equal(params(fn).get('new'), '1'); assert.match(params(fn).get('sql'), /^CREATE FUNCTION main\.sales\.function_name\(value STRING\)\nRETURNS STRING/);
  const model = schemaCreateHref('Model', object);
  assert.match(model, /^#\/models\?/); assert.equal(params(model).get('registry'), 'catalog'); assert.equal(params(model).get('name'), 'main.sales.');
  assert.throws(() => schemaCreateHref('Table', {id: 'main'}), /schema/);
  assert.throws(() => schemaCreateHref('Volume', object), /Table, Function or Model/);
});

test('catalog function: certification, destinations and favorite by common routes with kind=function', () => {
  assert.ok(kinds('/v1/certification/{kind}/{id}', 'put').includes('function'));
  assert.ok(kinds('/v1/access-request-destinations/{kind}/{id}', 'put').includes('function'));
  valid('CertificationRequest', {certification: 'certified'}); valid('CertificationRequest', {certification: null});
  valid('ObjectCertification', {kind: 'function', id: 'main.sales.mask', certification: 'certified', revision: 2});
  valid('AccessRequestDestinationsRequest', {destinations: [{type: 'email', value: 'owner@example.invalid'}]});
  valid('ActivityItem', {resource: ref('function', 'main.sales.mask'), kind: 'function', title: 'mask', name: 'mask', path: 'main.sales', favorite: true, at: '2026-11-02T10:00:00Z'});
});

test('Function certificationApi: GET and PUT in /v1/certification/function/{id} with If-Match', async () => {
  const sent = [];
  globalThis.window = {addEventListener() {}, dispatchEvent() {}};
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    sent.push({path, init});
    return {ok: true, status: 200, headers: new Headers({etag: '"3"'}), json: async () => ({kind: 'function', id: 'main.sales.mask', certification: 'certified', revision: 3})};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  const {certificationApi} = await import('../src/services/catalog-meta-api.js');
  const found = await certificationApi.get('function', 'main.sales.mask');
  assert.deepEqual(found, {certification: 'certified', etag: '"3"'});
  assert.equal(sent.at(-1).path, '/v1/certification/function/main.sales.mask');
  await certificationApi.set({kind: 'function', id: 'main.sales.mask', etag: '"3"'}, 'deprecated');
  const put = sent.at(-1), headers = new Headers(put.init.headers);
  assert.equal(put.path, '/v1/certification/function/main.sales.mask'); assert.equal(put.init.method, 'PUT'); assert.equal(headers.get('if-match'), '"3"');
  valid('CertificationRequest', JSON.parse(put.init.body));
});

test('volume: Rename and Change owner send PATCH /v1/volumes/{id} with If-Match and contract body', async () => {
  const sent = [];
  const volume = {ref: ref('volume', 'vol-1'), catalog: 'main', schema: 'sales', name: 'landing', comment: null, ownerSubjectId: 'ana', revision: 4, createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z'};
  valid('Volume', volume);
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    sent.push({path, init});
    const body = path === '/v1/principals' ? {items: [], truncated: false} : init.method === 'PATCH' ? {...volume, ...JSON.parse(init.body).name ? {name: JSON.parse(init.body).name} : {}, revision: 5} : volume;
    return {ok: true, status: 200, headers: new Headers({etag: `"${body.revision ?? 1}"`}), json: async () => body};
  };
  const {volumesApi} = await import('../src/services/volumes-api.js');
  const renamed = await volumesApi.update('vol-1', {name: 'landing_raw'});
  const patch = sent.findLast(item => item.init.method === 'PATCH'), headers = new Headers(patch.init.headers);
  assert.equal(patch.path, '/v1/volumes/vol-1'); assert.equal(headers.get('if-match'), '"4"'); assert.ok(headers.get('idempotency-key'));
  valid('VolumeUpdateRequest', JSON.parse(patch.init.body)); assert.deepEqual(JSON.parse(patch.init.body), {name: 'landing_raw'});
  assert.equal(renamed.name, 'landing_raw'); assert.equal(renamed.volumeId, 'vol-1');
  await volumesApi.update('vol-1', {owner: {kind: 'group', id: 'data_engineers', displayName: 'Data engineers'}});
  const owner = JSON.parse(sent.findLast(item => item.init.method === 'PATCH').init.body);
  valid('VolumeUpdateRequest', owner); assert.deepEqual(owner, {owner: {kind: 'group', id: 'data_engineers'}});
  await assert.rejects(volumesApi.update('vol-1', {name: 'Landing'}), /lowercase/);
  assert.equal(check('VolumeUpdateRequest')({}), false, 'empty body is refused');
  assert.ok(openapi.paths['/v1/volumes/{id}'].patch, 'PATCH no contrato');
});

test('accreditation and external location: form bodies and calls match the contract (CAT-01, CAT-03, CAT-09)', async () => {
  const {credentialBody, locationBody, credentialsApi, locationsApi, externalDataError} = await import('../src/services/external-data-api.js');
  const role = credentialBody({name: 'landing_role', type: 'aws_iam_role', purpose: 'storage', roleArn: 'arn:aws:iam::123456789012:role/landing', accessKeyId: 'ignored', comment: '  ', readOnly: false});
  valid('StorageCredentialRequest', role); assert.equal(role.accessKeyId, undefined); assert.equal(role.comment, null);
  const key = credentialBody({name: 'archive_keys', type: 'access_key', purpose: 'storage', accessKeyId: 'AKIATESTE000000', secretAccessKey: 'x'.repeat(40), roleArn: 'ignored', readOnly: true});
  valid('StorageCredentialRequest', key); assert.equal(key.roleArn, undefined);
  assert.equal(check('StorageCredentialRequest')({...key, roleArn: role.roleArn}), false, 'the contract does not accept IAM role and key together');
  assert.throws(() => credentialBody({name: 'Archive', type: 'aws_iam_role', roleArn: role.roleArn}), /lowercase/);
  assert.throws(() => credentialBody({name: 'archive', type: 'access_key', accessKeyId: 'AKIATESTE000000'}), /secret access key/);
  const location = locationBody({name: 'archive', url: 's3://archive-bucket/raw', credential: 'archive_keys', comment: 'Raw files'});
  valid('ExternalLocationRequest', location);
  assert.throws(() => locationBody({name: 'archive', url: 'https://archive-bucket/raw', credential: 'archive_keys'}), /s3:\/\//);
  assert.throws(() => locationBody({name: 'archive', url: 's3://archive-bucket/raw', credential: ''}), /storage credential/);
  const sent = [], now = '2026-11-02T10:00:00Z';
  const credential = {ref: ref('storage-credential', 'cred-1'), name: 'archive_keys', purpose: 'storage', type: 'access_key', roleArn: null, accessKeyId: 'AKIATESTE000000', secretAccessKey: {provider: 'local', id: 'storage-credential-cred-1', revision: '1'}, endpoint: null, region: null, pathStyle: false, comment: null, readOnly: true, ownerSubjectId: 'admin', createdBy: 'admin', createdAt: now, updatedAt: now, revision: 1, usedBy: 0};
  const external = {ref: ref('external-location', 'loc-1'), ...location, readOnly: false, ownerSubjectId: 'ana', createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1};
  valid('StorageCredential', credential); valid('ExternalLocation', external);
  globalThis.fetch = async (path, init = {}) => {
    sent.push({path, init});
    const page = path.startsWith('/v1/storage-credentials?') ? (path.includes('cursor=') ? {items: [{...credential, name: 'other_keys'}], nextCursor: null} : {items: [credential], nextCursor: 'b3RoZXI'}) : null;
    const body = page ?? (init.method === 'DELETE' ? null : path.startsWith('/v1/external-locations') ? external : credential);
    return {ok: true, status: init.method === 'DELETE' ? 204 : init.method === 'POST' ? 201 : 200, headers: new Headers({etag: '"1"'}), json: async () => body};
  };
  const items = await credentialsApi.list();
  assert.deepEqual(items.map(item => item.name), ['archive_keys', 'other_keys']); assert.match(sent[1].path, /cursor=b3RoZXI/);
  for (const page of sent.slice(0, 2)) valid('StorageCredentialPage', page.path.includes('cursor=') ? {items: [{...credential, name: 'other_keys'}], nextCursor: null} : {items: [credential], nextCursor: 'b3RoZXI'});
  await credentialsApi.create(key, 'dialog-key-1');
  const post = sent.at(-1), headers = new Headers(post.init.headers);
  assert.equal(post.path, '/v1/storage-credentials'); assert.equal(post.init.method, 'POST'); assert.equal(headers.get('idempotency-key'), 'dialog-key-1');
  valid('StorageCredentialRequest', JSON.parse(post.init.body));
  const created = await locationsApi.create(location, 'dialog-key-2');
  assert.equal(sent.at(-1).path, '/v1/external-locations'); valid('ExternalLocationRequest', JSON.parse(sent.at(-1).init.body)); assert.equal(created.etag, '"1"');
  await locationsApi.remove(created, 'delete-key');
  const del = sent.at(-1), delHeaders = new Headers(del.init.headers);
  assert.equal(del.path, '/v1/external-locations/archive'); assert.equal(del.init.method, 'DELETE'); assert.equal(delHeaders.get('if-match'), '"1"'); assert.equal(delHeaders.get('idempotency-key'), 'delete-key');
  assert.ok(openapi.paths['/v1/external-locations/{name}'].delete.parameters.some(p => p.$ref?.endsWith('/IfMatch')), 'DELETE com If-Match no contrato');
  await credentialsApi.remove({...credential, etag: '"3"'}, 'delete-cred');
  const delCred = sent.at(-1), credHeaders = new Headers(delCred.init.headers);
  assert.equal(delCred.path, '/v1/storage-credentials/archive_keys'); assert.equal(delCred.init.method, 'DELETE'); assert.equal(credHeaders.get('if-match'), '"3"');
  assert.ok(openapi.paths['/v1/storage-credentials/{name}'].delete.parameters.some(p => p.$ref?.endsWith('/IdempotencyKey')), 'DELETE com Idempotency-Key no contrato');
  assert.match(externalDataError({status: 409, details: [{field: 'usedBy', reason: 'conflict'}]}), /still in use: an external location uses this credential, or a schema or an external volume uses this location/);
  assert.match(externalDataError({status: 503, details: []}), /vault/);
});

test('external methadata: dialogue body, system types and calls match the contract (CAT-09)', async () => {
  const {metadataBody, metadataApi, SYSTEM_TYPES} = await import('../src/services/external-data-api.js');
  assert.deepEqual(Object.keys(SYSTEM_TYPES).sort(), [...schema.$defs.ExternalMetadataRequest.properties.systemType.enum].sort(), 'same types of contract system');
  const body = metadataBody({name: ' sales_dashboard ', systemType: 'tableau', entityType: ' Dashboard ', url: 'https://bi.example.invalid/views/sales', description: '', columns: 'region\nrevenue, region\n'});
  valid('ExternalMetadataRequest', body); assert.deepEqual(body.columns, ['region', 'revenue']); assert.equal(body.description, null); assert.equal(body.entityType, 'Dashboard');
  valid('ExternalMetadataRequest', metadataBody({name: 'orders_topic', systemType: 'kafka', entityType: 'Topic'}));
  assert.throws(() => metadataBody({name: 'x', systemType: 'excel', entityType: 'Sheet'}), /system type/);
  assert.throws(() => metadataBody({name: 'x', systemType: 'tableau', entityType: ' '}), /entity type/);
  assert.throws(() => metadataBody({name: 'x', systemType: 'tableau', entityType: 'Dashboard', url: 'javascript:alert(1)'}), /http/);
  const sent = [];
  globalThis.fetch = async (path, init = {}) => { sent.push({path, init}); return {ok: true, status: init.method === 'DELETE' ? 204 : 201, headers: new Headers({etag: '"1"'}), json: async () => init.method === 'DELETE' ? null : {...body, ref: ref('external-metadata', 'xm-1'), ownerSubjectId: 'admin', createdBy: 'admin', createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z', revision: 1}}; };
  const created = await metadataApi.create(body, 'xm-key');
  assert.equal(sent.at(-1).path, '/v1/external-metadata'); assert.equal(new Headers(sent.at(-1).init.headers).get('idempotency-key'), 'xm-key'); valid('ExternalMetadataRequest', JSON.parse(sent.at(-1).init.body));
  const {etag, ...view} = created; valid('ExternalMetadata', view);
  await metadataApi.remove(created, 'xm-del');
  const del = sent.at(-1); assert.equal(del.path, '/v1/external-metadata/sales_dashboard'); assert.equal(new Headers(del.init.headers).get('if-match'), '"1"');
  assert.ok(openapi.paths['/v1/external-metadata/{name}'].delete.parameters.some(p => p.$ref?.endsWith('/IfMatch')), 'DELETE com If-Match no contrato');
});

test('session compute: choose saved in session only between the pools listed, and return to default when pool disappears (CAT-30)', async () => {
  const {createSessionCompute} = await import('../src/services/session-compute.js');
  let pools = [{id: 'pool-a', name: 'Starter', status: 'Stopped'}, {id: 'pool-b', name: 'Analytics', status: 'Running'}];
  const saved = new Map(), store = {getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k)};
  const source = {cachedList: () => pools, list: async () => pools};
  const session = createSessionCompute(source, () => store), heard = [];
  session.subscribe(id => heard.push(id));
  assert.equal(session.current().id, 'pool-b', 'no choice: the first running'); assert.equal(session.poolId(), null, 'no choice the server decides');
  session.select('pool-a');
  assert.equal(session.current().id, 'pool-a'); assert.equal(session.poolId(), 'pool-a'); assert.deepEqual(heard, ['pool-a']);
  assert.equal(createSessionCompute(source, () => store).current().id, 'pool-a', 'the choice is valid for the entire session (other screen reads the same)');
  assert.throws(() => session.select('pool-x'), /not available/);
  pools = [pools[1]]; await session.refresh();
  assert.equal(session.poolId(), null); assert.equal(session.current().id, 'pool-b', 'The pool that\'s gone is no longer the choice'); assert.equal(saved.size, 0);
  const broken = createSessionCompute(source, () => { throw new Error('without sessionStorage'); });
  broken.select('pool-b'); assert.equal(broken.poolId(), 'pool-b', 'without storage the choice stays in memory');
});

test('Schema models: GET /v1/registered-models with registration=catalog and schema=catalogue.schema of the contract (CAT-21)', async () => {
  const {schemaModelsPath} = await import('../src/services/schema-models-api.js');
  const path = schemaModelsPath('main.sales'), query = new URLSearchParams(path.split('?')[1]);
  assert.match(path, /^\/v1\/registered-models\?/);
  assert.equal(query.get('registry'), 'catalog'); assert.equal(query.get('schema'), 'main.sales'); assert.equal(query.get('sort'), 'name');
  const params = openapi.paths['/v1/registered-models'].get.parameters, schemaParam = params.find(p => p.name === 'schema');
  assert.ok(schemaParam, 'schema parameter in contract');
  assert.match('main.sales', new RegExp(schemaParam.schema.pattern)); assert.doesNotMatch('main', new RegExp(schemaParam.schema.pattern));
  for (const [name, value] of query) if (name !== 'cursor') { const param = params.find(p => p.name === name); assert.ok(param, name); if (param.schema.enum) assert.ok(param.schema.enum.includes(value), name); }
  assert.equal(new URLSearchParams(schemaModelsPath('main.sales', 'abc').split('?')[1]).get('cursor'), 'abc');
});

test('Add filter › Tag: Tree search sends repeatable tag as /v1/search contract (CAT-18)', async () => {
  const {searchParams} = await import('../src/services/search-api.js');
  const params = searchParams({types: ['Table'], tags: ['pii', 'domain:finance', '', 'x'.repeat(600)], limit: 200});
  assert.deepEqual(params.getAll('tag'), ['pii', 'domain:finance'], 'valid tags only, one per parameter');
  const tag = openapi.paths['/v1/search'].get.parameters.find(p => p.name === 'tag');
  assert.equal(tag.schema.type, 'array'); assert.equal(tag.explode, true);
  for (const value of params.getAll('tag')) assert.ok(value.length >= tag.schema.items.minLength && value.length <= tag.schema.items.maxLength);
  assert.equal(searchParams({}).getAll('tag').length, 0);
  assert.ok(openapi.paths['/v1/tags/keys'].get, 'Tag keys in contract');
});

test('Add filter › Domain and Location: domain and location of the search match with /v1/search (CAT-18) contract', async () => {
  const {searchParams} = await import('../src/services/search-api.js');
  const {domainNames} = await import('../src/services/tags-api.js');
  const params = openapi.paths['/v1/search'].get.parameters, domain = params.find(p => p.name === 'domain'), location = params.find(p => p.name === 'location');
  assert.ok(domain && location, 'domain e location no contrato');
  const sent = searchParams({types: ['Table'], domain: ' finance ', location: 'main.sales'});
  assert.equal(sent.get('domain'), 'finance'); assert.equal(sent.get('location'), 'main.sales');
  assert.match(sent.get('location'), new RegExp(location.schema.pattern)); assert.ok(sent.get('domain').length <= domain.schema.maxLength);
  assert.equal(searchParams({location: 'a.b.c'}).get('location'), null, 'invalid location will not'); assert.equal(searchParams({domain: '  '}).get('domain'), null);
  assert.doesNotMatch('a.b.c', new RegExp(location.schema.pattern));
  // Same server rule: domain tag with value, or domain:X key / domain=X.
  assert.deepEqual(domainNames([{key: 'domain', values: ['ops', ' finance ']}, {key: 'domain:sales', values: []}, {key: 'domain=hr'}, {key: 'domains', values: ['x']}]), ['finance', 'hr', 'ops', 'sales']);
});

test('Catalog secret: body, schema list and Delete match the contract (CAT-02)', async () => {
  const {secretBody, secretsListPath, catalogSecretsApi, secretError} = await import('../src/services/catalog-secrets-api.js');
  const body = secretBody({catalog: 'main', schema: 'apps', name: ' api_token ', value: 's3cr3t', comment: ''});
  valid('CatalogSecretRequest', body); assert.equal(body.name, 'api_token'); assert.equal(body.comment, null);
  assert.throws(() => secretBody({catalog: 'main', schema: 'apps', name: 'Token', value: 'x'}), /lowercase/);
  assert.throws(() => secretBody({catalog: 'main', schema: 'apps', name: 'token', value: ''}), /value/);
  assert.throws(() => secretBody({catalog: '', schema: 'apps', name: 'token', value: 'x'}), /catalog and the schema/);
  const query = new URLSearchParams(secretsListPath('main', 'apps', 'abc').split('?')[1]);
  const params = openapi.paths['/v1/catalog-secrets'].get.parameters;
  for (const name of ['catalog', 'schema']) assert.ok(params.find(p => p.name === name)?.required, name + ' obrigatório no contrato');
  assert.equal(query.get('catalog'), 'main'); assert.equal(query.get('schema'), 'apps'); assert.equal(query.get('cursor'), 'abc'); assert.ok(Number(query.get('limit')) <= 200);
  const now = '2026-11-02T10:00:00Z', secret = {ref: ref('catalog-secret', '0b6f2c1e-1111-4222-8333-444455556666'), catalog: 'main', schema: 'apps', name: 'api_token', fullName: 'main.apps.api_token', value: {provider: 'local', id: 'catalog-secret-x', revision: '1'}, comment: null, ownerSubjectId: 'ana', createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1};
  valid('CatalogSecret', secret); assert.equal(check('CatalogSecret')({...secret, value: 's3cr3t'}), false, 'contract does not accept text value');
  const sent = [];
  globalThis.fetch = async (path, init = {}) => { sent.push({path, init}); return {ok: true, status: init.method === 'DELETE' ? 204 : 201, headers: new Headers({etag: '"1"'}), json: async () => init.method === 'DELETE' ? null : path.includes('?') ? {items: [secret], nextCursor: null} : secret}; };
  await catalogSecretsApi.create(body, 'secret-key');
  const post = sent.at(-1); assert.equal(post.path, '/v1/catalog-secrets'); assert.equal(new Headers(post.init.headers).get('idempotency-key'), 'secret-key'); valid('CatalogSecretRequest', JSON.parse(post.init.body));
  assert.deepEqual((await catalogSecretsApi.list('main', 'apps')).map(s => s.name), ['api_token']);
  await catalogSecretsApi.remove({...secret, etag: '"1"'}, 'del');
  const del = sent.at(-1); assert.equal(del.path, `/v1/catalog-secrets/${secret.ref.id}`); assert.equal(new Headers(del.init.headers).get('if-match'), '"1"');
  assert.match(secretError({status: 409, details: [{field: 'name', reason: 'conflict'}]}), /already exists/);
});

test('metastore: read and exchange of owner match the contract, with If-Match and Idempotency-Key (CAT-10)', async () => {
  const {metastoreApi, metastoreError} = await import('../src/services/metastore-api.js');
  const now = '2026-11-02T10:00:00Z', item = {ref: ref('metastore', '4f6c1a2e-1111-4222-8333-444455556666'), metastoreId: '4f6c1a2e-1111-4222-8333-444455556666', name: 'metastore_local', region: 'local', storageRoot: 's3://datacube', owner: {kind: 'group', id: 'admin'}, admins: [{kind: 'group', id: 'admin'}], createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1};
  valid('Metastore', item); valid('Metastore', {...item, storageRoot: null});
  assert.equal(check('Metastore')({...item, region: 'us-east-1'}), false, 'fixed region in location');
  const sent = [];
  globalThis.fetch = async (path, init = {}) => { sent.push({path, init}); return {ok: true, status: 200, headers: new Headers({etag: init.method === 'PATCH' ? '"2"' : '"1"'}), json: async () => init.method === 'PATCH' ? {...item, owner: JSON.parse(init.body).owner, revision: 2} : item}; };
  const got = await metastoreApi.get();
  assert.equal(sent.at(-1).path, '/v1/metastore'); assert.equal(got.etag, '"1"');
  const changed = await metastoreApi.update(got, {owner: {kind: 'human', id: 'ana'}}, 'owner-key');
  const patch = sent.at(-1), headers = new Headers(patch.init.headers);
  assert.equal(patch.path, '/v1/metastore'); assert.equal(patch.init.method, 'PATCH'); assert.equal(headers.get('if-match'), '"1"'); assert.equal(headers.get('idempotency-key'), 'owner-key');
  valid('MetastoreUpdateRequest', JSON.parse(patch.init.body)); assert.equal(changed.etag, '"2"');
  assert.equal(check('MetastoreUpdateRequest')({}), false, 'empty body refused');
  const op = openapi.paths['/v1/metastore'].patch.parameters;
  assert.ok(op.some(p => p.$ref?.endsWith('/IfMatch')) && op.some(p => p.$ref?.endsWith('/IdempotencyKey')), 'PATCH with If-Match and Idempotency-Key in the contract');
  assert.match(metastoreError({status: 403}), /metastore admin/); assert.match(metastoreError({status: 400, details: [{field: 'owner', reason: 'invalid'}]}), /not a member/);
});

test('screen: Catalog menus connected, tree menu in the editor, function and Create notebook policy', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./catalog-cat-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const {policyNotebook} = JSON.parse(run.stdout.trim().split('\n').at(-1));
  valid('NotebookCreateRequest', {...policyNotebook, parentId: 'home-folder'});
  assert.equal(policyNotebook.language, 'sql'); assert.equal(policyNotebook.cells[0].language, 'sql');
});

test('Create skill: body sent checks with SkillRequest and invalid folders are refused before upload', async () => {
  const {skillBody, skillFilesFromPicked, skillsListPath} = await import('../src/services/catalog-skills-api.js');
  const md = '---\nname: weekly\ndescription: Relatório\n---\ntexto\n';
  const files = skillFilesFromPicked([{path: 'weekly/SKILL.md', content: md}, {path: 'weekly/refs/a.md', content: 'x'}]);
  assert.deepEqual(files.map(f => f.path), ['SKILL.md', 'refs/a.md']);
  const body = skillBody({catalog: 'main', schema: 'agents', name: 'weekly-report', comment: ' nota ', files});
  valid('SkillRequest', body);
  assert.equal(body.comment, 'nota');
  assert.throws(() => skillBody({catalog: 'main', schema: 'agents', name: 'Weekly', files}), /skill name/);
  assert.throws(() => skillBody({catalog: 'main', schema: 'agents', name: 'x', files: []}), /SKILL\.md/);
  assert.throws(() => skillBody({catalog: 'main', schema: 'agents', name: 'x', files: [{path: 'a.md', content: 'x'}]}), /SKILL\.md/);
  assert.throws(() => skillBody({catalog: 'main', schema: 'agents', name: 'x', files: [{path: '../SKILL.md', content: md}]}), /path/);
  assert.equal(skillsListPath({catalog: 'main', schema: 'agents', owner: 'me'}), '/v1/skills?limit=200&catalog=main&schema=agents&owner=me');
  assert.ok(openapi.paths['/v1/skills'].post && openapi.paths['/v1/skills/{id}/files'].put);
});
