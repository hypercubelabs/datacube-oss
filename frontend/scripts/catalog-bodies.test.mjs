// Focal check: what the Catalog table tabs History and Insights ask and read matches the v1 contract (DatasetHistoryPage, DatasetInsights).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), name + ': ' + JSON.stringify(check.errors)); };
const day = n => new Date(Date.UTC(2026, 9, 24) - n * 86400000).toISOString().slice(0, 10);
const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: '1'});
const history = {items: [{version: 2, committedAt: '2026-10-23T11:42:00Z', operation: 'append', actor: 'u1', snapshot: {resource: ref('dataset', 'd'), snapshotId: 's2', digest: 'sha256:' + 'a'.repeat(64)}, rowCount: 3, byteCount: 120, producerRun: ref('run', 'run-1')}, {version: 1, committedAt: '2026-10-23T11:00:00Z', operation: null, actor: 'u1', snapshot: {resource: ref('dataset', 'd'), snapshotId: 's1', digest: 'sha256:' + 'b'.repeat(64)}, rowCount: null, byteCount: null, producerRun: ref('run', 'run-0')}], nextCursor: null};
const insights = {recentQueries: [{run: ref('run', 'run-1'), query: ref('query', 'q1'), subjectId: 'u1', createdAt: '2026-10-23T11:42:00Z'}], frequentUsers: [{subjectId: 'u1', reads: 2}], dailyReads: Array.from({length: 30}, (_, i) => ({date: day(29 - i), reads: i === 29 ? 2 : 0})), popularity: 12};
const calls = [];
globalThis.window = {addEventListener() {}, dispatchEvent() {}};
globalThis.fetch = async (path, init) => { calls.push(path); return {ok: true, status: 200, headers: new Headers(), json: async () => path.includes('/history') ? history : insights}; };
const {catalogApi, popularityOf} = await import('../src/services/catalog-api.js');
test('history and insights responses match the contract', () => { valid('DatasetHistoryPage', history); valid('DatasetInsights', insights); });
test('the client reads history pages (limit 1..200) and the insights with the popularity', async () => {
  const page = await catalogApi.history('ds-1', {limit: 50});
  assert.equal(page.items.length, 2); assert.equal(page.items[1].operation, null); assert.equal(page.items[0].snapshot, 's2'); assert.equal(page.items[0].producerRun, 'run-1'); assert.match(calls.at(-1), /^\/v1\/datasets\/ds-1\/history\?limit=50$/);
  const data = await catalogApi.insights('ds-1');
  assert.equal(data.dailyReads.length, 30); assert.equal(data.popularity, 12); assert.equal(popularityOf({popularity: 140}), 100); assert.equal(popularityOf({}), null);
});
// Descriptions, comments and tags: the bodies, headers and the readings the screen uses match the contract.
test('metadata writes send contract bodies with If-Match and Idempotency-Key', async () => {
  const sent = [];
  const detail = {catalog: 'c', schema: 's', name: 't', dataset: ref('dataset', 'd'), version: 1, columns: [{name: 'id', type: 'integer', nullable: false}], schemaVersion: '1', format: 'parquet', classification: 'internal', quality: 'unknown', ownerSubjectId: 'u1', createdAt: '2026-10-23T11:00:00Z', updatedAt: '2026-10-23T11:00:00Z', snapshot: {resource: ref('dataset', 'd'), snapshotId: 's1', digest: 'sha256:' + 'a'.repeat(64)}, producerRun: ref('run', 'r1'), description: 'Pedidos', tags: ['pii'], metadataRevision: 3, columnMetadata: [{name: 'id', comment: 'chave', tags: ['pk'], revision: 2}]};
  const namespace = {ref: ref('catalog', 'c'), name: 'c', ownerSubjectId: 'u1', createdAt: '2026-10-23T11:00:00Z', description: null, metadataRevision: 1};
  const columnMeta = {name: 'id', comment: null, tags: [], revision: 3};
  valid('TableDetail', detail); valid('Catalog', namespace); valid('TableColumnMetadata', columnMeta);
  globalThis.window = {addEventListener() {}, dispatchEvent() {}};
  globalThis.fetch = async (path, init = {}) => { if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})}; sent.push({path, init}); const body = path.includes('/columns/') ? columnMeta : path.startsWith('/v1/tables') ? detail : namespace; return {ok: true, status: 200, headers: new Headers({etag: '"4"'}), json: async () => body}; };
  await (await import('../src/real/auth.js')).initializeAuth();
  const {catalogApi: api} = await import('../src/services/catalog-api.js');
  const table = await api.getTable('c.s.t');
  assert.deepEqual(table.tags, ['pii']); assert.equal(table.description, 'Pedidos'); assert.equal(table.etag, '"4"'); assert.equal(table.columns[0].comment, 'chave'); assert.deepEqual(table.columns[0].tags, ['pk']); assert.equal(table.columns[0].revision, 2);
  await api.setTableMetadata('c.s.t', {description: '', tags: ['a', 'b']}, '"4"');
  await api.setColumnMetadata('c.s.t', 'id', {comment: 'novo', tags: []}, 2);
  await api.setNamespaceDescription('c', '  ', '"1"'); await api.setNamespaceDescription('c.s', 'texto', '"1"');
  const puts = sent.filter(call => call.init.method === 'PUT');
  assert.equal(puts.length, 4);
  for (const call of puts) { assert.ok(call.init.headers['If-Match']); assert.match(call.init.headers['Idempotency-Key'], /^[0-9a-f-]{36}$/); }
  const bodies = puts.map(call => JSON.parse(call.init.body));
  const check = (name, body) => valid(name, body);
  check('TableMetadataRequest', bodies[0]); check('TableColumnMetadataRequest', bodies[1]); check('NamespaceMetadataRequest', bodies[2]); check('NamespaceMetadataRequest', bodies[3]);
  assert.equal(bodies[0].description, null); assert.equal(bodies[2].description, null); assert.equal(puts[1].init.headers['If-Match'], '"2"');
  assert.equal(puts[0].path, '/v1/tables/c/s/t'); assert.equal(puts[1].path, '/v1/tables/c/s/t/columns/id'); assert.equal(puts[3].path, '/v1/catalogs/c/schemas/s');
  assert.equal((await api.createCatalog('c')).name, 'c');
  const creation=sent.at(-1);
  assert.equal(creation.path, '/v1/catalogs');
  assert.equal(creation.init.method, 'POST');
  assert.match(creation.init.headers['Idempotency-Key'], /^[0-9a-f-]{36}$/);
  const catalog=JSON.parse(creation.init.body);
  valid('CatalogRequest', catalog);
  assert.deepEqual(catalog, {name:'c'});
});

// Delete (DROP TABLE): a table needs its ETag to be deleted. the reference product has no dropped-tables screen (UNDROP is SQL).
test('deleting a table needs the ETag of the table', async () => {
  const {catalogApi} = await import('../src/services/catalog-api.js');
  await assert.rejects(() => catalogApi.deleteTable({id: 'workspace.default.teste_a'}), /Reload the table/);
});

test('sample data accepts a response after 40 seconds within the server budget', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(globalThis, 'fetch', (_path, {signal}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(new Response(JSON.stringify({rows: [[1]]}))), 44000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, {once: true});
  }));
  const result = catalogApi.sample({id: 'workspace.default.example', columns: [{name: 'id'}]});
  t.mock.timers.tick(44000);
  assert.deepEqual(await result, {rows: [{id: 1}]});
});
