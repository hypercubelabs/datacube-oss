// R3A front of DAT-248 (round 3): bodies and calls of the External Metadata lineage conferred against the contract, and screen proof.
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
const valid = (name, body) => { const fn = ajv.getSchema('datacube#/$defs/' + name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };

test('External metadata line: dialogue body and calls match the contract', async () => {
  const {lineageBody, lineageApi, lineageError} = await import('../src/services/external-data-api.js');
  const up = lineageBody({direction: 'upstream', kind: 'table', table: ' xl.data.orders ', columnMappings: 'id, id\nregion -> region\n', properties: '{"refresh":"daily"}'});
  assert.deepEqual(up, {direction: 'upstream', target: {kind: 'table', name: 'xl.data.orders'}, columnMappings: [{source: 'id', target: 'id'}, {source: 'region', target: 'region'}], properties: {refresh: 'daily'}});
  valid('ExternalLineageRequest', up);
  valid('ExternalLineageRequest', lineageBody({direction: 'downstream', kind: 'external_metadata', metadata: 'orders_topic'}));
  assert.throws(() => lineageBody({direction: 'sideways', kind: 'table', table: 'a.b.c'}));
  assert.throws(() => lineageBody({direction: 'upstream', kind: 'table', table: 'a.b'}));
  assert.throws(() => lineageBody({direction: 'upstream', kind: 'model', table: 'a.b.c'}));
  assert.throws(() => lineageBody({direction: 'upstream', kind: 'table', table: 'a.b.c', columnMappings: 'only_one'}));
  assert.throws(() => lineageBody({direction: 'upstream', kind: 'table', table: 'a.b.c', properties: '{"n":1}'}));
  assert.throws(() => lineageBody({direction: 'upstream', kind: 'table', table: 'a.b.c', properties: '[1]'}));
  const sent = [];
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    sent.push({path, init}); return {ok: true, status: init.method === 'DELETE' ? 204 : init.method === 'POST' ? 201 : 200, headers: new Headers(), json: async () => init.method === 'DELETE' ? null : init.method === 'POST' ? {...JSON.parse(init.body), id: '00000000-0000-4000-8000-000000000001', externalMetadata: 'sales_dashboard', columnMappings: [], properties: {}, createdBy: 'ana', createdAt: '2026-11-02T10:00:00Z'} : {items: []}}; };
  await (await import('../src/real/auth.js')).initializeAuth();
  const created = await lineageApi.create('sales_dashboard', up, 'xl-key');
  assert.equal(sent.at(-1).path, '/v1/external-metadata/sales_dashboard/lineage'); assert.equal(new Headers(sent.at(-1).init.headers).get('idempotency-key'), 'xl-key');
  valid('ExternalLineageRequest', JSON.parse(sent.at(-1).init.body)); valid('ExternalLineage', {...created, columnMappings: up.columnMappings, properties: up.properties});
  assert.deepEqual(await lineageApi.list('sales_dashboard'), []); assert.equal(sent.at(-1).path, '/v1/external-metadata/sales_dashboard/lineage');
  await lineageApi.remove('sales_dashboard', created.id, 'xl-del');
  assert.equal(sent.at(-1).path, `/v1/external-metadata/sales_dashboard/lineage/${created.id}`); assert.equal(sent.at(-1).init.method, 'DELETE');
  for (const [method, path] of [['get', '/v1/external-metadata/{name}/lineage'], ['post', '/v1/external-metadata/{name}/lineage'], ['delete', '/v1/external-metadata/{name}/lineage/{id}']]) assert.ok(openapi.paths[path]?.[method], `${method} ${path} in contract`);
  assert.ok(openapi.paths['/v1/external-metadata/{name}/lineage'].post.parameters.some(p => p.$ref?.endsWith('/IdempotencyKey')));
  assert.match(lineageError({status: 400, details: [{field: 'target'}]}), /cannot read/);
  // The graph node accepts the External Metadata.
  assert.ok(schema.$defs.LineageGraphNode.properties.kind.enum.includes('external'));
});

test('tela: aba Lineage, Create lineage relationship e o External metadata no grafo (R3A)', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./r3a-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('GOV-01: Git folders and Metric views ask for the index type, label and open on the right screen', async () => {
  const {searchParams, hrefFor, typeLabel, supportedType} = await import('../src/services/search-api.js');
  const {discoverKinds} = await import('../src/services/discover-api.js');
  assert.equal(searchParams({types: ['Git folder', 'Metric view']}).get('types'), 'git-folder,metric_view');
  assert.deepEqual(discoverKinds(['Git folders', 'Metric views']), {types: ['Git folder', 'Metric view'], kinds: []});
  for (const type of ['Git folder', 'Metric view']) assert.equal(supportedType(type), true, type);
  for (const type of ['Connection', 'Endpoint', 'Library', 'Legacy alert', 'Marketplace', 'Partner', 'Skill', 'Service']) assert.equal(supportedType(type), false, type);
  assert.equal(hrefFor({kind: 'git-folder', name: 'repo', resource: {kind: 'folder', id: 'f1'}}), '#/workspace?folder=f1');
  assert.equal(hrefFor({kind: 'metric_view', name: 'revenue', resource: {kind: 'metric_view', id: 'mv.revenue'}}), '#/catalog?metric=mv.revenue');
  assert.equal(typeLabel('git-folder'), 'Git folder'); assert.equal(typeLabel('metric_view'), 'Metric view');
});

test('CAT-26: External volume files by operations (list, download, send, delete) checked against contract', async () => {
  const api = await import('../src/services/volumes-api.js');
  const {externalOperationBody, toBase64, volumesApi, volumeError, ExternalOperationError, EXTERNAL_MAX_WRITE, EXTERNAL_MAX_READ} = api;
  assert.equal(EXTERNAL_MAX_WRITE, 512 * 1024); assert.equal(EXTERNAL_MAX_READ, 8 * 1024 * 1024);
  valid('ExternalVolumeOperationRequest', externalOperationBody('list'));
  valid('ExternalVolumeOperationRequest', externalOperationBody('list', {path: 'dir', continuationToken: 'next-1'}));
  valid('ExternalVolumeOperationRequest', externalOperationBody('read', {path: 'dir/notes.txt'}));
  valid('ExternalVolumeOperationRequest', externalOperationBody('delete', {path: 'orders.csv'}));
  const bytes = Buffer.from('id,region\n1,sul\n');
  assert.equal(toBase64(bytes), bytes.toString('base64'));
  valid('ExternalVolumeOperationRequest', externalOperationBody('write', {path: 'dir/new.csv', content: toBase64(bytes), sha256: await api.sha256Hex(bytes)}));
  assert.throws(() => externalOperationBody('read', {path: ''}));
  assert.throws(() => externalOperationBody('move', {path: 'a'}));
  // False server: 202 with the operation in queue; GET responds running and then the end. Each answer checks with ExternalVolumeOperation.
  const now = '2026-11-02T10:00:00Z', ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: '1'});
  const op = (id, body, extra) => ({ref: ref('external-volume-operation', id), volume: ref('volume', 'v-1'), kind: body.kind, path: body.path ?? '', state: 'queued', outcome: null, listing: null, file: null, createdAt: now, revision: 1, ...extra});
  const finals = {
    list: body => ({state: 'succeeded', outcome: 'ok', listing: {path: body.path ?? '', folders: ['dir'], files: [{path: 'orders.csv', name: 'orders.csv', size: 24, lastModified: now}], nextToken: 'next-1'}}),
    read: body => ({state: 'succeeded', outcome: 'ok', file: {path: body.path, size: bytes.length, sha256: '0'.repeat(64)}}),
    write: body => ({state: 'succeeded', outcome: 'ok', file: {path: body.path, size: bytes.length, sha256: body.sha256}}),
    delete: body => body.path === 'missing.csv' ? {state: 'failed', outcome: 'not_found'} : {state: 'succeeded', outcome: 'ok'},
    create_directory: body => body.path === 'orders.csv' ? {state: 'failed', outcome: 'already_exists'} : {state: 'succeeded', outcome: 'ok'},
    delete_directory: body => body.path === 'dir' ? {state: 'failed', outcome: 'not_empty'} : {state: 'succeeded', outcome: 'ok'},
  };
  const sent = [], ops = new Map();
  let n = 0;
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    sent.push({path, init});
    const reply = (status, body, headers = {}) => ({ok: status < 400, status, headers: new Headers(headers), json: async () => body, blob: async () => new Blob([bytes])});
    if (init.method === 'POST' && path === '/v1/volumes/v-1/external-operations') {
      const body = JSON.parse(init.body); valid('ExternalVolumeOperationRequest', body);
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, queued = op(id, body);
      ops.set(id, {body, polls: 0}); valid('ExternalVolumeOperation', queued);
      return reply(202, queued, {location: `${path}/${id}`});
    }
    const content = /^\/v1\/volumes\/v-1\/external-operations\/([0-9a-f-]{36})\/content$/.exec(path);
    if (content) return reply(200, null, {'content-disposition': "attachment; filename*=UTF-8''notes.txt"});
    const one = /^\/v1\/volumes\/v-1\/external-operations\/([0-9a-f-]{36})$/.exec(path);
    if (one) {
      const entry = ops.get(one[1]), body = entry.body, now2 = entry.polls++ === 0 ? op(one[1], body, {state: 'running'}) : op(one[1], body, finals[body.kind](body));
      valid('ExternalVolumeOperation', now2);
      return reply(200, now2);
    }
    return reply(404, {code: 'not_found'});
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  const page = await volumesApi.externalEntries('v-1', '');
  assert.deepEqual(page.items.map(i => [i.kind, i.path, i.name, i.sizeBytes]), [['directory', 'dir', 'dir', null], ['file', 'orders.csv', 'orders.csv', 24]]);
  assert.equal(page.nextCursor, 'next-1');
  const post = sent.find(s => s.init.method === 'POST');
  assert.ok(new Headers(post.init.headers).get('idempotency-key') && new Headers(post.init.headers).get('x-datacube-csrf'), 'request with Idempotency-Key and CSRF');
  const next = await volumesApi.externalEntries('v-1', 'dir', {cursor: 'next-1'});
  assert.deepEqual(JSON.parse(sent.filter(s => s.init.method === 'POST').at(-1).init.body), {kind: 'list', path: 'dir', continuationToken: 'next-1'});
  assert.equal(next.items.length, 2);
  const file = await volumesApi.externalRead('v-1', 'dir/notes.txt');
  assert.equal(file.filename, 'notes.txt'); assert.equal(Buffer.from(await file.blob.arrayBuffer()).toString(), bytes.toString());
  assert.match(sent.at(-1).path, /\/content$/);
  const progress = [];
  const written = await volumesApi.externalUpload('v-1', {file: new Blob([bytes]), path: 'dir/new.csv', onProgress: (a, b) => progress.push([a, b])});
  const writeBody = JSON.parse(sent.filter(s => s.init.method === 'POST').at(-1).init.body);
  assert.deepEqual([writeBody.kind, writeBody.path, Buffer.from(writeBody.content, 'base64').toString(), writeBody.sha256], ['write', 'dir/new.csv', bytes.toString(), await api.sha256Hex(bytes)]);
  assert.deepEqual([written.path, written.sizeBytes, progress], ['dir/new.csv', bytes.length, [[bytes.length, bytes.length]]]);
  const posts = sent.filter(s => s.init.method === 'POST').length;
  await assert.rejects(volumesApi.externalUpload('v-1', {file: new Blob([new Uint8Array(EXTERNAL_MAX_WRITE + 1)]), path: 'big.bin'}), /512 KiB/);
  assert.equal(sent.filter(s => s.init.method === 'POST').length, posts, 'Too big file doesn\'t even leave the browser');
  await volumesApi.externalRemove('v-1', 'orders.csv');
  const missing = await volumesApi.externalRemove('v-1', 'missing.csv').catch(error => error);
  assert.ok(missing instanceof ExternalOperationError && missing.outcome === 'not_found');
  assert.match(volumeError(missing), /not found in the bucket/);
  // R4D (CAT-26): Create directory saves the folder to the bucket and Delete deletes the empty folder by operations of the same path.
  valid('ExternalVolumeOperationRequest', externalOperationBody('create_directory', {path: 'dir/novos'}));
  valid('ExternalVolumeOperationRequest', externalOperationBody('delete_directory', {path: 'dir/novos'}));
  assert.throws(() => externalOperationBody('create_directory', {path: ''}));
  const created = await volumesApi.externalMakeDirectory('v-1', 'dir/novos');
  assert.deepEqual(JSON.parse(sent.filter(s => s.init.method === 'POST').at(-1).init.body), {kind: 'create_directory', path: 'dir/novos'});
  assert.deepEqual([created.kind, created.path, created.name], ['directory', 'dir/novos', 'novos']);
  await volumesApi.externalRemoveDirectory('v-1', 'dir/novos');
  assert.deepEqual(JSON.parse(sent.filter(s => s.init.method === 'POST').at(-1).init.body), {kind: 'delete_directory', path: 'dir/novos'});
  const full = await volumesApi.externalRemoveDirectory('v-1', 'dir').catch(error => error);
  assert.ok(full instanceof ExternalOperationError && full.outcome === 'not_empty');
  assert.match(volumeError(full), /not empty/);
  const clash = await volumesApi.externalMakeDirectory('v-1', 'orders.csv').catch(error => error);
  assert.ok(clash instanceof ExternalOperationError && clash.outcome === 'already_exists');
  assert.match(volumeError(clash), /already exists/);
  assert.match(volumeError({status: 422, code: 'capability_unsupported', details: [{field: 'credential', reason: 'unsupported'}]}), /no S3 endpoint/);
  assert.match(volumeError({status: 503, code: 'dependency_unavailable'}), /not turned on/);
  for (const outcome of ['access_denied', 'bucket_not_found', 'endpoint_unreachable', 'tls_failed', 'bad_response', 'not_found', 'too_large', 'already_exists', 'not_empty']) assert.doesNotMatch(new ExternalOperationError({outcome}).message, /externalStorage/, outcome);
  // The contract has all three routes, the creation with Idempotency-Key.
  for (const [method, path] of [['post', '/v1/volumes/{id}/external-operations'], ['get', '/v1/volumes/{id}/external-operations/{operationId}'], ['get', '/v1/volumes/{id}/external-operations/{operationId}/content']]) assert.ok(openapi.paths[path]?.[method], `${method} ${path} in contract`);
  assert.ok(openapi.paths['/v1/volumes/{id}/external-operations'].post.parameters.some(p => p.$ref?.endsWith('/IdempotencyKey')));
});

test('CAT-26: Key credentials with S3 server (endpoint, region, path-style) check with StorageCredentialRequest', async () => {
  const {credentialBody} = await import('../src/services/external-data-api.js');
  const base = {name: 'lake_keys', type: 'access_key', accessKeyId: 'AKIAEXEMPLO0000000', secretAccessKey: 'segredo-de-teste'};
  const full = credentialBody({...base, endpoint: ' HTTPS://S3.US-EAST-1.AMAZONAWS.COM/ ', region: ' us-east-1 ', pathStyle: true});
  assert.deepEqual([full.endpoint, full.region, full.pathStyle], ['https://s3.us-east-1.amazonaws.com', 'us-east-1', true]);
  valid('StorageCredentialRequest', full);
  const local = credentialBody({...base, endpoint: 'http://127.0.0.1:9000', region: 'us-east-1'});
  assert.equal(local.pathStyle, false); valid('StorageCredentialRequest', local);
  const plain = credentialBody(base);
  assert.ok(!('endpoint' in plain) && !('region' in plain) && !('pathStyle' in plain)); valid('StorageCredentialRequest', plain);
  const role = credentialBody({name: 'lake_role', type: 'aws_iam_role', roleArn: 'arn:aws:iam::123456789012:role/lake', endpoint: 'https://s3.example.com', region: 'us-east-1'});
  assert.ok(!('endpoint' in role)); valid('StorageCredentialRequest', role);
  assert.throws(() => credentialBody({...base, endpoint: 'https://s3.example.com'}), /region/);
  assert.throws(() => credentialBody({...base, region: 'us-east-1'}), /endpoint/);
  assert.throws(() => credentialBody({...base, endpoint: 'https://s3.example.com/bucket', region: 'us-east-1'}), /endpoint/);
  assert.throws(() => credentialBody({...base, endpoint: 'ftp://s3.example.com', region: 'us-east-1'}), /endpoint/);
});
