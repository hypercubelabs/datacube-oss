// Screen check (CAT-15, DAT-248): the AI Search index page sits in the Catalog layout (tree + breadcrumb + header + Overview), refreshes itself
// while the index syncs and stops when it settles, deletes with a confirmation and If-Match, and the create dialog keeps its values.
import test from 'node:test';
import assert from 'node:assert/strict';

const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const id = realInterval(...args); id?.unref?.(); return id; };
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/catalog?aiIndex=si-1'});
const sent = [];
let reply = () => ({status: 200, body: {}});
globalThis.fetch = async (path, init = {}) => {
  if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  const method = init.method || 'GET';
  sent.push({path, method, body: init.body ? JSON.parse(init.body) : undefined, etag: init.headers?.['If-Match'], signal: init.signal});
  const {status, body, etag} = reply(path, method);
  return {ok: status < 400, status, headers: new Headers(etag ? {etag} : {}), json: async () => body};
};
await (await import('../src/real/auth.js')).initializeAuth();
const timers = [];
globalThis.setTimeout = (fn, ms) => { timers.push({fn, ms}); return timers.length; };
globalThis.clearTimeout = id => { if (timers[id - 1]) timers[id - 1].fn = null; };
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const pending = () => timers.filter(timer => timer.fn);

const {C, CI} = await import('../src/actions/catalog.js');
const {S} = await import('../src/core/store.js');
const {pageCatalog} = await import('../src/pages/catalog.js');
const {catalogDialog} = await import('../src/overlays/catalog-dialogs.js');
const {loadAiIndex, CAA, CAS, POLL_MS} = await import('../src/actions/catalog-ai-index.js');
const {CATALOG_MENU_RE} = await import('../src/overlays/catalog-menus.js');

const ref = id => ({tenantId: 't', workspaceId: 'w', kind: 'semantic-index', id, version: '1'});
const source = {kind: 'table', table: 'main.default.recipes', primaryKey: 'id', textColumn: 'body', columns: ['title'], syncMode: 'triggered'};
const row = (over = {}) => ({ref: ref('si-1'), name: 'recipes_index', revision: 1, generation: 0, state: 'building', error: null, errorMessage: null, sources: [source], syncMode: 'triggered', lastSyncedAt: null, rowCount: null, chunkCount: 0, ...over});
const endpoint = {ref: {...ref('e1'), kind: 'ai-search-endpoint'}, name: 'docs', revision: 3, indexes: [row()]};
S.ui.route = 'catalog'; S.ui.params = {aiIndex: 'si-1'};
S.ui.catalog = {catalogs: [], children: {}, expanded: new Set(), status: 'success', focus: true, panelOpen: false, tableUi: {}};

test('page uses the Catalog layout: tree, breadcrumb, header with actions and an Overview list', async () => {
  reply = path => path.startsWith('/v1/ai-search/endpoints') ? {status: 200, body: {items: [endpoint]}} : {status: 200, body: row({state: 'ready', lastSyncedAt: '2026-11-08T10:01:00.000Z', rowCount: 3}), etag: '"1"'};
  await loadAiIndex(); await settle();
  const html = pageCatalog();
  assert.match(html, /class="catalog-page/); assert.match(html, /<main class="catalog-content"/); assert.match(html, /catalog-tree|aria-label="Catalog/i);
  assert.match(html, /<nav class="catalog-breadcrumbs"/); assert.match(html, /href="#\/catalog\?table=main\.default\.recipes"/);
  assert.match(html, /<header><div class="catalog-page-header">/); assert.match(html, /data-menu="catalogAiIndexActions"/); assert.match(html, /Sync now/);
  assert.match(html, /class="catalog-details-kv"/); assert.match(html, /<dt>Endpoint<\/dt><dd>docs<\/dd>/); assert.match(html, /Indexed rows<\/dt><dd>3/);
  assert.ok(CATALOG_MENU_RE.test('catalogAiIndexActions'));
});

test('polls every 5 s while syncing, stops when ready, aborts the old request and leaves quietly', async () => {
  timers.length = 0; sent.length = 0;
  let current = row({state: 'building'});
  reply = path => path.startsWith('/v1/ai-search/endpoints') ? {status: 200, body: {items: []}} : {status: 200, body: current, etag: '"1"'};
  await loadAiIndex(); await settle();
  assert.equal(pending().length, 1); assert.equal(pending()[0].ms, POLL_MS); assert.equal(POLL_MS, 5000);
  current = row({state: 'ready', rowCount: 3, lastSyncedAt: '2026-11-08T10:01:00.000Z'});
  pending()[0].fn(); await settle();
  assert.equal(S.ui.aiIndex.index.state, 'ready'); assert.equal(pending().length, 0, 'stops once the state settles');
  current = row({state: 'building'}); await loadAiIndex(true); await settle();
  const firstSignal = sent.filter(call => call.path === '/v1/semantic-indexes/si-1').at(-1).signal;
  await loadAiIndex(true); assert.ok(firstSignal.aborted, 'previous request aborted');
  await settle(); C.cancelCatalog(); assert.equal(pending().length, 0, 'leaving the page stops the polling');
});

test('Delete asks first, leaves the endpoint, sends If-Match and returns to the source table', async () => {
  timers.length = 0; sent.length = 0;
  reply = (path, method) => {
    if (path.startsWith('/v1/ai-search/endpoints/e1') && method === 'PATCH') return {status: 200, body: {...endpoint, indexes: []}};
    if (path.startsWith('/v1/ai-search/endpoints') && method === 'GET') return {status: 200, body: {items: [endpoint]}};
    if (method === 'DELETE') return {status: 204, body: null};
    return {status: 200, body: row({state: 'ready'}), etag: '"4"'};
  };
  await loadAiIndex(); await settle();
  CAA.catalogAiIndexDeleteAsk({dataset: {}});
  const dialog = catalogDialog(S.ui.overlay);
  assert.match(dialog, /Delete AI Search index/); assert.match(dialog, /cannot be undone/); assert.match(dialog, /docs/);
  assert.ok(!sent.some(call => call.method === 'DELETE'), 'nothing is deleted before the confirmation');
  sent.length = 0; await CAS.catalogAiIndexDeleteSave(); await settle();
  const patch = sent.find(call => call.method === 'PATCH'), del = sent.find(call => call.method === 'DELETE');
  assert.deepEqual(patch.body, {indexIds: []}); assert.equal(patch.etag, '"3"');
  assert.equal(del.path, '/v1/semantic-indexes/si-1'); assert.equal(del.etag, '"4"');
  assert.ok(sent.indexOf(patch) < sent.indexOf(del));
  assert.equal(globalThis.location.hash, '#/catalog?table=main.default.recipes');
});

test('create dialog keeps the key and the text column when the endpoint changes', () => {
  S.ui.overlay = {type: 'catalogAiIndex', saving: false, error: null, status: 'ready', endpoints: [{id: 'e1', name: 'docs'}, {id: 'e2', name: 'faq'}], endpointId: '', name: 'recipes_index', primaryKey: '', textColumn: '', columns: [],
    table: {fullName: 'main.default.recipes', columns: [{name: 'id', type: 'integer'}, {name: 'title', type: 'string'}, {name: 'body', type: 'string'}]}};
  const pick = (field, value) => CI.catalogAiIndexField({dataset: {field}, value});
  pick('endpointId', 'e1'); pick('primaryKey', 'id'); pick('textColumn', 'body'); pick('endpointId', 'e2');
  const html = catalogDialog(S.ui.overlay);
  assert.match(html, /<option value="e2" selected>/); assert.match(html, /<option value="id" selected>/); assert.match(html, /<option value="body" selected>/);
  assert.ok(!/type="submit" disabled/.test(html), 'Create stays enabled');
});
