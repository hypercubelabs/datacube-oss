// Focal check: Compute > AI Search talks to /v1/ai-search/endpoints with the headers the contract asks for and shows the
// server's refusals; Storage optimized and Target QPS stay visible and disabled.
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
const row = (over = {}) => ({ref: {tenantId: 't', workspaceId: 'w', kind: 'ai-search-endpoint', id: 'e1', version: '2'}, name: 'docs', endpointType: 'STANDARD', ownerSubjectId: 'ana', indexes: [], state: 'empty', revision: 2, createdAt: '2026-11-07T12:00:00Z', updatedAt: '2026-11-07T12:00:00Z', ...over});
const sent = [];
let reply = () => ({status: 200, body: {items: [row()], nextCursor: null}});
globalThis.window = {addEventListener() {}, dispatchEvent() {}};
globalThis.fetch = async (path, init = {}) => {
  if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  sent.push({path, init, method: init.method || 'GET'});
  const {status, body, etag} = reply(path, init);
  return {ok: status < 400, status, headers: new Headers(etag ? {etag} : {}), json: async () => body};
};
await (await import('../src/real/auth.js')).initializeAuth();
const {sessionInfo} = await import('../src/core/session-info.js');
sessionInfo.set({email: 'ana@x.y', principal: {tenantId: 't', workspaceId: 'w', subjectId: 'ana', groups: ['users']}, logout() {}});
const {aiSearch} = await import('../src/services/compute-ai-search.js');
const {aiSearchEndpointForm} = await import('../src/components/compute-ai-search-form.js');

test('bodies match the v1 schemas and the sample endpoint is valid', () => {
  valid('AiSearchEndpoint', row()); valid('AiSearchEndpointCreateRequest', {name: 'docs', endpointType: 'STANDARD'}); valid('AiSearchEndpointUpdateRequest', {name: 'docs2'});
});
test('list reads the server, maps state and index count, and the owner may edit', async () => {
  reply = () => ({status: 200, body: {items: [row(), row({ref: {...row().ref, id: 'e2'}, name: 'live', state: 'online', ownerSubjectId: 'bob', indexes: [{}, {}]})], nextCursor: null}});
  const items = await aiSearch.list();
  assert.equal(sent.at(-1).method, 'GET'); assert.match(sent.at(-1).path, /^\/v1\/ai-search\/endpoints/);
  assert.deepEqual(items.map(i => [i.name, i.status, i.indexes, i.canEdit]), [['docs', 'Empty', 0, true], ['live', 'Online', 2, false]]);
  assert.equal((await aiSearch.list({owned: true})).length, 1);
  assert.equal((await aiSearch.list({emptyOnly: true})).length, 1);
});
test('a long list is flagged as truncated and a non-owner admin cannot edit', async () => {
  sessionInfo.set({email: 'a@x.y', principal: {tenantId: 't', workspaceId: 'w', subjectId: 'adm', groups: ['admin']}, logout() {}});
  reply = () => ({status: 200, body: {items: [row()], nextCursor: 'more'}});
  const items = await aiSearch.list();
  assert.equal(items.truncated, true); assert.equal(items[0].canEdit, false);
  assert.equal(sent.filter(c => c.path.startsWith('/v1/ai-search/endpoints?') || c.path === '/v1/ai-search/endpoints').length >= 20, true);
  sessionInfo.set({email: 'ana@x.y', principal: {tenantId: 't', workspaceId: 'w', subjectId: 'ana', groups: ['users']}, logout() {}});
});
test('create is a POST with Idempotency-Key and no targetQps', async () => {
  reply = () => ({status: 201, body: row({name: 'novo'}), etag: '"1"'});
  const saved = await aiSearch.save({name: 'novo', type: 'STANDARD', targetQps: '5'});
  const call = sent.at(-1);
  assert.equal(call.method, 'POST'); assert.equal(call.path, '/v1/ai-search/endpoints');
  assert.ok(call.init.headers['Idempotency-Key']); assert.equal(call.init.headers['If-Match'], undefined);
  assert.deepEqual(JSON.parse(call.init.body), {name: 'novo', endpointType: 'STANDARD'});
  assert.equal(saved.name, 'novo');
});
test('edit is a PATCH with If-Match and delete is a DELETE with If-Match', async () => {
  reply = () => ({status: 200, body: row({name: 'novo2', revision: 3}), etag: '"3"'});
  await aiSearch.save({name: 'novo2'}, {id: 'e1', etag: '"2"'});
  let call = sent.at(-1);
  assert.equal(call.method, 'PATCH'); assert.equal(call.path, '/v1/ai-search/endpoints/e1'); assert.equal(call.init.headers['If-Match'], '"2"'); assert.ok(call.init.headers['Idempotency-Key']);
  assert.deepEqual(JSON.parse(call.init.body), {name: 'novo2'});
  reply = () => ({status: 204, body: null});
  await aiSearch.remove('e1', {etag: '"3"'});
  call = sent.at(-1);
  assert.equal(call.method, 'DELETE'); assert.equal(call.init.headers['If-Match'], '"3"');
});
test('the server refusals reach the person: 409 with indexes, 422 and a name that is taken', async () => {
  reply = () => ({status: 409, body: {code: 'invalid_transition', message: 'invalid transition', details: [{field: 'indexIds', reason: 'conflict'}]}});
  await assert.rejects(aiSearch.remove('e1', {etag: '"3"'}), /still has indexes/);
  reply = () => ({status: 422, body: {code: 'unsupported', message: 'targetQps is not supported'}});
  await assert.rejects(aiSearch.save({name: 'x'}), /does not support that setting yet/);
  reply = () => ({status: 409, body: {code: 'revision_conflict', details: [{field: 'name', reason: 'conflict'}]}});
  await assert.rejects(aiSearch.save({name: 'docs'}), /already exists/);
  await assert.rejects(aiSearch.save({name: 'Bad Name'}), /lowercase/);
});
test('the form keeps Storage optimized and Target QPS visible but disabled, Standard selected', () => {
  const html = aiSearchEndpointForm({draft: {name: 'a', type: 'STANDARD'}, advanced: true});
  assert.match(html, /value="STANDARD" [^>]*checked/);
  assert.match(html, /value="STORAGE_OPTIMIZED"[^>]*disabled/);
  assert.match(html, /id="compute-ai-form-qps"[^>]*disabled/);
  assert.ok(html.includes('Not available in this installation yet'));
  assert.ok(!aiSearchEndpointForm({draft: {name: 'a'}}).includes('data-a="computeAiDeleteAsk"'));
  assert.ok(aiSearchEndpointForm({draft: {name: 'a'}, id: 'e1'}).includes('data-a="computeAiDeleteAsk"'));
});
