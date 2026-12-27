// Focal check (CAT-15): Catalog > table > Create > AI Search index. The dialog offers the endpoints, the key and the text
// column; the body matches the v1 contract; the endpoint receives the new index; the page shows state and Sync now.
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
const sent = [];
let reply = () => ({status: 200, body: {}});
globalThis.window = {addEventListener() {}, dispatchEvent() {}};
globalThis.fetch = async (path, init = {}) => {
  if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  sent.push({path, init, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined});
  const {status, body, etag} = reply(path, init);
  return {ok: status < 400, status, headers: new Headers(etag ? {etag} : {}), json: async () => body};
};
await (await import('../src/real/auth.js')).initializeAuth();
const {aiSearchIndex, project} = await import('../src/services/ai-search-index.js');
const {catalogDialog} = await import('../src/overlays/catalog-dialogs.js');
const {pageAiIndex} = await import('../src/pages/ai-search-index.js');
const {S} = await import('../src/core/store.js');

const ref = id => ({tenantId: 't', workspaceId: 'w', kind: 'semantic-index', id, version: '1'});
const source = {kind: 'table', table: 'main.default.recipes', primaryKey: 'id', textColumn: 'body', columns: ['title'], syncMode: 'triggered'};
const indexRow = (over = {}) => ({ref: ref('si-1'), name: 'recipes_index', revision: 1, generation: 0, state: 'queued', modelDigest: 'sha256:' + 'a'.repeat(64), createdAt: '2026-11-08T10:00:00.000Z', updatedAt: '2026-11-08T10:00:00.000Z', error: null,
  errorMessage: null, sources: [source], syncMode: 'triggered', lastSyncedAt: null, rowCount: null, chunkCount: 0, ...over});
const dialog = (over = {}) => ({type: 'catalogAiIndex', saving: false, error: null, status: 'ready', endpoints: [{id: 'e1', name: 'docs'}], endpointId: '', name: 'recipes_index', primaryKey: '', textColumn: '', columns: [],
  table: {fullName: 'main.default.recipes', columns: [{name: 'id', type: 'integer'}, {name: 'title', type: 'string'}, {name: 'body', type: 'string'}, {name: 'payload', type: 'binary'}]}, ...over});

test('bodies match the v1 schemas', () => {
  valid('SemanticIndex', indexRow());
  valid('SemanticIndex', indexRow({state: 'failed', error: 'source_access_denied', errorMessage: 'No access', lastSyncedAt: '2026-11-08T10:01:00.000Z', rowCount: 3, chunkCount: 3}));
  valid('SemanticIndexRequest', {name: 'recipes_index', endpointId: 'e1', sources: [source]});
});
test('dialog lists endpoints, key columns and text columns, and enables Create only when complete', () => {
  const empty = catalogDialog(dialog());
  assert.match(empty, /Create AI Search index/); assert.match(empty, /<option value="e1" >docs/);
  assert.match(empty, /value="id"/);
  const keySelect = empty.split('Primary key*')[1].split('</select>')[0];
  assert.ok(!keySelect.includes('payload'), 'binary is not a key');
  assert.match(empty, /type="submit" disabled/);
  const full = catalogDialog(dialog({endpointId: 'e1', primaryKey: 'id', textColumn: 'body', columns: ['title']}));
  assert.ok(!/type="submit" disabled/.test(full)); assert.match(full, /data-id="title" checked/);
  assert.match(catalogDialog(dialog({error: 'The index settings are not valid.'})), /role="alert"/);
});
test('create is one call with the endpoint, and a refusal leaves nothing behind', async () => {
  sent.length = 0;
  reply = () => ({status: 202, body: indexRow()});
  const index = await aiSearchIndex.create({endpointId: 'e1', name: 'recipes_index', table: 'main.default.recipes', primaryKey: 'id', textColumn: 'body', columns: ['title']});
  assert.equal(index.id, 'si-1');
  const post = sent.find(call => call.method === 'POST');
  assert.equal(post.path, '/v1/semantic-indexes'); valid('SemanticIndexRequest', post.body);
  assert.equal(post.body.endpointId, 'e1'); assert.deepEqual(post.body.sources[0], source);
  assert.equal(sent.length, 1, 'no second call that could leave an orphan index');
  sent.length = 0; reply = () => ({status: 404, body: {code: 'not_found'}});
  await assert.rejects(aiSearchIndex.create({endpointId: 'e1', name: 'x', table: 'a.b.c', primaryKey: 'id', textColumn: 'body'}), /not found/);
  assert.equal(sent.length, 1);
  await assert.rejects(aiSearchIndex.create({endpointId: '', name: 'x', table: 'a.b.c', primaryKey: 'id', textColumn: 'body'}), /endpoint/i);
});
test('Sync now sends the revision and refusals are shown in words', async () => {
  sent.length = 0; reply = () => ({status: 202, body: indexRow({revision: 2})});
  await aiSearchIndex.syncNow('si-1', '"1"');
  assert.equal(sent.at(-1).path, '/v1/semantic-indexes/si-1/rebuild'); assert.equal(sent.at(-1).init.headers['If-Match'], '"1"');
  reply = () => ({status: 404, body: {code: 'not_found'}});
  await assert.rejects(aiSearchIndex.create({endpointId: 'e1', name: 'x', table: 'a.b.c', primaryKey: 'id', textColumn: 'body'}), /not found or is not available/);
});
test('page shows status, last sync, rows and Sync now; a lost access is explained', () => {
  S.ui.aiIndex = {id: 'si-1', status: 'ready', error: null, syncing: false, index: project(indexRow({state: 'ready', lastSyncedAt: '2026-11-08T10:01:00.000Z', rowCount: 3, chunkCount: 3}))};
  let html = pageAiIndex();
  assert.match(html, /<dt>Status<\/dt><dd><span class="status-badge" role="status">Ready/); assert.match(html, /Indexed rows<\/dt><dd>3/); assert.match(html, /main\.default\.recipes/); assert.match(html, /Sync now/);
  S.ui.aiIndex.index = project(indexRow({state: 'failed', error: 'source_access_denied'}));
  html = pageAiIndex(); assert.match(html, /no longer have access/); assert.match(html, /Failed/);
  S.ui.aiIndex.index = project(indexRow({state: 'building'})); assert.match(pageAiIndex(), /disabled aria-busy/);
});
