// Synced table (CAT-16): the dialog (defaults, validation, body), the automatic refresh until ONLINE or FAILED, Sync now,
// Delete with confirmation, the read-only view, the Datacube Database read-only mark and the Online table notice.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv); ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const fn = ajv.getSchema('datacube#/$defs/' + name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };

// Importing the Catalog actions pulls the whole shell, whose intervals (notebook-tess) would keep Node alive: they must not hold the process.
const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const id = realInterval(...args); id?.unref?.(); return id; };
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/catalog'});
const {examples} = await import('../../contracts/src/synced-tables.mjs');
const {examples: lbExamples} = await import('../../contracts/src/lakebase.mjs');
const sent = [];
let reply = () => ({status: 200, body: {}});
globalThis.fetch = async (path, init = {}) => {
  if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  const method = init.method || 'GET';
  sent.push({path, method, body: init.body ? JSON.parse(init.body) : undefined, etag: init.headers?.['If-Match'], key: init.headers?.['Idempotency-Key']});
  const {status, body} = reply(path, method);
  return {ok: status < 400, status, headers: new Headers(), json: async () => body};
};
await (await import('../src/real/auth.js')).initializeAuth();
const timers = [];
globalThis.setTimeout = (fn, ms) => { timers.push({fn, ms}); return timers.length; };
globalThis.clearTimeout = id => { if (timers[id - 1]) timers[id - 1].fn = null; };
const settle = () => new Promise(resolve => setImmediate(resolve));

await import('../src/actions/catalog.js');
const {S} = await import('../src/core/store.js');
const {validateDraft, requestBody} = await import('../src/services/synced-tables.js');
const {catalogDialog} = await import('../src/overlays/catalog-dialogs.js');
const {syncedPanel, syncedTarget} = await import('../src/components/synced-table-panel.js');
const {SYA, SYI, SYS, loadSyncedForTable, cancelSynced} = await import('../src/actions/catalog-synced-table.js');

const base = examples.SyncedTable;
const item = (over = {}) => ({...structuredClone(base), ...over});
const project = {...structuredClone(lbExamples.LakebaseProject), access: {canUse: true, canManage: true}};
const table = {id: 'lake.bronze.vendas', fullName: 'lake.bronze.vendas', name: 'vendas', columns: [{name: 'id', type: 'int', primaryKey: true}, {name: 'valor', type: 'decimal'}]};
const source = {catalog: 'lake', schema: 'bronze', table: 'vendas'};
const KEY = 'lake.bronze.vendas';
const draft = (over = {}) => ({source, projectId: base.target.projectId, branch: 'production', primaryKey: ['id'], ...over});
const cols = ['id', 'valor'];
const route = rows => (path, method) => {
  if (path.startsWith('/v1/lakebase/projects') && method === 'GET') return {status: 200, body: {...lbExamples.LakebaseProjectPage, items: [project, {...project, id: 'other', name: 'sem-acesso', access: {canUse: true, canManage: false}}]}};
  return rows(path, method);
};
const openDialog = async () => {
  S.ui.catalog = {table, tab: 'Overview'}; S.ui.synced = null;
  reply = route(() => ({status: 200, body: {items: []}}));
  await SYA.syncedOpen({dataset: {}});
  return S.ui.overlay;
};

test('contract examples are valid and the body is a Snapshot request', () => {
  valid('SyncedTable', base);
  valid('SyncedTableCreateRequest', requestBody(draft()));
  assert.equal(requestBody(draft({branch: ' production '})).branch, 'production');
});

test('validation names what is missing before anything is sent', () => {
  assert.deepEqual(validateDraft(draft(), cols), []);
  assert.equal(validateDraft(draft({projectId: ''}), cols).length, 1);
  assert.equal(validateDraft(draft({branch: 'Bad Branch'}), cols).length, 1);
  assert.equal(validateDraft(draft({primaryKey: []}), cols).length, 1);
  assert.equal(validateDraft(draft({primaryKey: ['nope']}), cols).length, 1);
});

test('dialog: only projects with Can manage, production, source names, catalog key, Snapshot only', async () => {
  const o = await openDialog();
  assert.equal(o.type, 'catalogSynced'); assert.equal(o.projects.length, 1);
  assert.equal(o.draft.branch, 'production'); assert.deepEqual(o.draft.primaryKey, ['id']);
  const html = catalogDialog(o);
  assert.match(html, /Datacube Database project/); assert.ok(!html.includes('sem-acesso'));
  assert.match(html, /name="schema"[^>]*value="bronze"[^>]*disabled/); assert.match(html, /name="name"[^>]*value="vendas"[^>]*disabled/);
  assert.match(html, /data-id="id" checked/);
  assert.match(html, /value="SNAPSHOT" checked/);
  assert.match(html, /value="TRIGGERED" disabled/); assert.match(html, /value="CONTINUOUS" disabled/); assert.match(html, /Coming later/);
});

test('submit: validation blocks, server error shows, success sends one POST and opens the view', async () => {
  const o = await openDialog();
  o.draft.primaryKey = []; sent.length = 0;
  await SYS.syncedSave();
  assert.equal(sent.length, 0); assert.match(catalogDialog(o), /at least one primary key/);
  SYI.syncedKey({checked: true, dataset: {id: 'id'}});
  reply = () => ({status: 422, body: {code: 'unprocessable', message: 'row filter on the source'}});
  await SYS.syncedSave();
  assert.match(catalogDialog(S.ui.overlay), /row filter on the source/); assert.equal(S.ui.overlay.saving, false);
  reply = () => ({status: 202, body: item({state: 'PROVISIONING', lastSyncedAt: null, rowCount: null})});
  sent.length = 0;
  await SYS.syncedSave();
  const post = sent.find(call => call.method === 'POST');
  assert.equal(post.path, '/v1/synced-tables'); valid('SyncedTableCreateRequest', post.body); assert.equal(typeof post.key, 'string');
  assert.ok(!S.ui.overlay);
  assert.equal(S.ui.synced.items[0].state, 'PROVISIONING');
  assert.match(syncedPanel(S.ui.synced, 'source', KEY), /Provisioning/);
  cancelSynced();
});

test('auto refresh while PROVISIONING or SYNCING stops at ONLINE and at FAILED, and on leaving', async () => {
  for (const [final, extra] of [['ONLINE', {message: null}], ['FAILED', {message: 'Table too large'}]]) {
    timers.length = 0;
    const states = ['PROVISIONING', 'SYNCING', final]; let n = 0;
    reply = route(() => ({status: 200, body: {items: [item({state: states[Math.min(n++, 2)], ...extra})]}}));
    await loadSyncedForTable(table);
    const live = () => timers.filter(x => x.fn && x.ms === 2000);
    assert.equal(S.ui.synced.items[0].state, 'PROVISIONING'); assert.equal(live().length, 1);
    live().at(-1).fn(); await settle();
    assert.equal(S.ui.synced.items[0].state, 'SYNCING'); assert.equal(live().length, 1);
    live().at(-1).fn(); await settle();
    assert.equal(S.ui.synced.items[0].state, final);
    assert.equal(live().length, 0, 'no timer in a final state');
    if (final === 'FAILED') assert.match(syncedPanel(S.ui.synced, 'source', KEY), /Table too large/);
  }
  reply = route(() => ({status: 200, body: {items: [item({state: 'SYNCING'})]}}));
  timers.length = 0; await loadSyncedForTable(table);
  assert.equal(timers.filter(x => x.fn).length, 1); cancelSynced();
  assert.equal(timers.filter(x => x.fn).length, 0, 'leaving stops the timer');
});

test('Sync now sends If-Match and an Idempotency-Key; Delete asks first and says Postgres', async () => {
  reply = route((path, method) => method === 'GET' ? {status: 200, body: {items: [item()]}} : method === 'POST' ? {status: 202, body: item({state: 'SYNCING', revision: 2})} : {status: 204, body: null});
  await loadSyncedForTable(table);
  sent.length = 0;
  await SYA.syncedSyncNow({dataset: {id: base.id}});
  const post = sent.find(call => call.method === 'POST');
  assert.equal(post.path, `/v1/synced-tables/${base.id}/sync`); assert.equal(post.etag, '"1"'); assert.equal(typeof post.key, 'string');
  assert.equal(S.ui.synced.items[0].state, 'SYNCING');
  assert.match(syncedPanel(S.ui.synced, 'source', KEY), /data-a="syncedSyncNow"[^>]*disabled/);
  SYA.syncedDeleteAsk({dataset: {id: base.id}});
  assert.match(syncedPanel(S.ui.synced, 'source', KEY), /table bronze\.vendas in Postgres/);
  SYA.syncedDeleteCancel(); assert.ok(!/in Postgres/.test(syncedPanel(S.ui.synced, 'source', KEY)));
  assert.equal(sent.filter(call => call.method === 'DELETE').length, 0);
  SYA.syncedDeleteAsk({dataset: {id: base.id}}); sent.length = 0;
  await SYA.syncedDeleteConfirm({dataset: {id: base.id}});
  const del = sent.find(call => call.method === 'DELETE'); assert.equal(del.path, `/v1/synced-tables/${base.id}`); assert.equal(del.etag, '"2"');
  assert.equal(S.ui.synced.items.length, 0); cancelSynced();
});

test('without Can manage the view is read-only', () => {
  const ui = {kind: 'source', key: KEY, status: 'ready', items: [item()], managed: {[base.target.projectId]: false}};
  const html = syncedPanel(ui, 'source', KEY);
  assert.ok(!html.includes('data-a="syncedSyncNow"') && !html.includes('data-a="syncedDeleteAsk"'));
  assert.match(html, /Read-only/); assert.match(html, /Online/);
});

test('Datacube Database target: the synced Postgres table is marked read-only', () => {
  const ui = {kind: 'target', key: `${base.target.projectId}/production`, status: 'ready', items: [item()], managed: {}};
  const p = {id: base.target.projectId};
  assert.ok(syncedTarget(ui, p, 'production', 'bronze', 'vendas'));
  assert.equal(syncedTarget(ui, p, 'production', 'bronze', 'outra'), null);
  assert.equal(syncedTarget(ui, p, 'dev', 'bronze', 'vendas'), null);
});

test('Datacube Database page: Preview of a synced table says Read-only and disables Add row', async () => {
  const lbSrc = readFileSync(new URL('../src/pages/lakebase.js', import.meta.url), 'utf8');
  assert.equal((lbSrc.match(/syncedBlock\(project,br,(?:item|selected),/g) || []).length, 3); assert.match(lbSrc, /return 'synced\.readOnlyTable'/);
  const {t} = await import('../src/core/i18n.js');
  assert.equal(t('synced.readOnlyTable'), 'Read-only: synced table');
});

test('menu: Synced table and Online table are enabled; Online table shows a notice with a button to the dialog', () => {
  const menus = readFileSync(new URL('../src/overlays/catalog-menus.js', import.meta.url), 'utf8');
  assert.ok(menus.includes("item(phrase('Synced table'),{value:'Synced table',a:'catalogTableCreateItem'}),item(phrase('Online table'),{value:'Online table',a:'catalogTableCreateItem'})"));
  sent.length = 0;
  SYA.onlineTableNotice({dataset: {}});
  const html = catalogDialog(S.ui.overlay);
  assert.match(html, /replaced by Synced tables/); assert.match(html, /data-a="syncedOpenFromNotice"/);
  assert.equal(sent.filter(call => call.method === 'POST').length, 0, 'no resource is created');
});


test('leaving the view before the answer: no state, no timer and no render afterwards', async () => {
  let release;
  reply = route((path, method) => method === 'GET' ? {status: 200, body: {items: [item()]}} : {status: 202, body: item({state: 'SYNCING', revision: 2})});
  await loadSyncedForTable(table);
  const ui = S.ui.synced; timers.length = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const before = globalThis.fetch;
  globalThis.fetch = async (...args) => { if ((args[1]?.method || 'GET') === 'POST') await gate; return before(...args); };
  const pending = SYA.syncedSyncNow({dataset: {id: base.id}});
  await settle(); cancelSynced();
  assert.equal(S.ui.synced, null);
  release(); await pending; await settle();
  globalThis.fetch = before;
  assert.equal(S.ui.synced, null, 'a late answer does not bring the state back');
  assert.equal(timers.filter(x => x.fn).length, 0, 'no timer is armed after leaving');
  assert.equal(ui.items[0].state, 'ONLINE', 'the old state was not written to');
});

test('Datacube Database reload keeps the synced items, and Create reloads every synced table of the source', async () => {
  const {loadSyncedForProject} = await import('../src/actions/catalog-synced-table.js');
  const other = item({id: '11111111-4e5f-4a6b-8c7d-0e1f2a3b4c5d', target: {...base.target, table: 'outra'}});
  reply = route(() => ({status: 200, body: {items: [item()]}}));
  await loadSyncedForProject(project, 'production');
  const first = S.ui.synced;
  assert.equal(first.items.length, 1);
  const again = loadSyncedForProject(project, 'production');
  assert.equal(S.ui.synced, first); assert.equal(first.items.length, 1, 'items stay while it reloads'); await again;
  cancelSynced();
  const o = await openDialog(); o.draft.projectId = base.target.projectId;
  reply = route((path, method) => method === 'POST' ? {status: 202, body: item({state: 'PROVISIONING'})} : {status: 200, body: {items: [item({state: 'PROVISIONING'}), other]}});
  await SYS.syncedSave(); await settle(); await settle();
  assert.equal(S.ui.synced.items.length, 2); cancelSynced();
});
