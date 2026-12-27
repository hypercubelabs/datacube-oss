// Datacube Database CDF (DAT-248, CMP-05): the "Datacube Database CDF" tab of the branch Overview on the real API: empty list, Start (dialog, 404 and 409 in the dialog),
// table states (Skipped with the instruction), Disable with confirmation, read-only and the refresh that stops on leaving.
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

// The shell's intervals must not hold the process.
const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const id = realInterval(...args); id?.unref?.(); return id; };
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/lakebase'});
const {examples} = await import('../../contracts/src/lakebase-cdf.mjs');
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

const {S} = await import('../src/core/store.js');
const {lbState, pageLakebase} = await import('../src/pages/lakebase.js');
const {lakebaseOverlay} = await import('../src/overlays/lakebase.js');
const {loadCdf, cancelCdf, CDFA, CDFI, CDFS} = await import('../src/actions/lakebase-cdf.js');
const {cdfDraftError, CDF_POLL_MS} = await import('../src/services/lakebase-cdf.js');
const {LBA} = await import('../src/actions/lakebase.js');

const feed = (over = {}) => ({...structuredClone(examples.LakebaseCdfFeed), ...over});
const tableOf = (over = {}) => ({...structuredClone(examples.LakebaseCdfTable), ...over});
const manage = {...structuredClone(lbExamples.LakebaseProject), access: {canUse: true, canManage: true}};
const use = {...structuredClone(manage), access: {canUse: true, canManage: false}};
const branches = structuredClone(lbExamples.LakebaseBranchPage.items);

function show(project) {
  cancelCdf();
  S.ui.route = 'lakebase'; S.ui.overlay = null; S.ui.params = {sub: `projects/${project.id}/branches/production`};
  const u = lbState();
  Object.assign(u, {status: 'ready', data: structuredClone(lbExamples.LakebaseProjectPage), project, projectStatus: 'ready', menu: null, branchTab: 'cdf', cdf: null,
    path: {projectId: project.id, area: 'branch', branchId: 'production', section: 'overview'}});
  u.branches = {projectId: project.id, status: 'ready', items: branches, error: null};
  return u;
}
const html = () => pageLakebase({sub: `projects/${manage.id}/branches/production`});
const live = () => timers.filter(x => x.fn && x.ms === CDF_POLL_MS);
const feeds = (list, tables = {}) => (path) => {
  if (path.startsWith('/v1/lakebase-cdf-feeds?')) return {status: 200, body: {items: list}};
  const m = path.match(/^\/v1\/lakebase-cdf-feeds\/([^/]+)\/tables$/);
  if (m) return {status: 200, body: {items: tables[m[1]] ?? [tableOf()]}};
  return {status: 404, body: {}};
};
const dialogReply = extra => (path, method) => {
  if (path === '/v1/catalogs') return {status: 200, body: {items: [{name: 'lake'}, {name: 'main'}]}};
  if (path === '/v1/catalogs/lake/schemas') return {status: 200, body: {items: [{name: 'cdf'}, {name: 'raw'}]}};
  return extra(path, method);
};
const fill = async (o, values) => {
  for (const [name, value] of Object.entries(values)) { CDFI.lbCdfField({name, value}); await settle(); }
  assert.equal(o, S.ui.overlay);
};

test('contract examples are valid and the form names what is missing before anything is sent', () => {
  valid('LakebaseCdfFeed', examples.LakebaseCdfFeed); valid('LakebaseCdfTable', examples.LakebaseCdfTable);
  valid('LakebaseCdfFeedCreateRequest', examples.LakebaseCdfFeedCreateRequest);
  assert.equal(cdfDraftError({sourceSchema: 'public', targetCatalog: 'lake', targetSchema: 'cdf'}), '');
  assert.match(cdfDraftError({sourceSchema: ' ', targetCatalog: 'lake', targetSchema: 'cdf'}), /source schema/);
  assert.match(cdfDraftError({sourceSchema: 'public', targetCatalog: '', targetSchema: 'cdf'}), /catalog/);
  assert.match(cdfDraftError({sourceSchema: 'public', targetCatalog: 'lake', targetSchema: 'Bad'}), /schema/);
});

test('the tab is enabled and an empty list offers Start', async () => {
  show(manage); reply = feeds([]);
  loadCdf(); await settle();
  const page = html();
  assert.match(page, /data-a="lbBranchTab" data-value="cdf"/);
  assert.ok(!/<button[^>]*disabled[^>]*>Datacube Database CDF/.test(page));
  assert.match(page, /No change data feed in this branch yet/); assert.match(page, /data-a="lbCdfStart"/);
  const get = sent.find(c => c.path.startsWith('/v1/lakebase-cdf-feeds?'));
  assert.match(get.path, new RegExp(`projectId=${manage.id}&branch=production`));
  assert.equal(live().length, 0, 'nothing active, nothing to refresh');
  cancelCdf();
});

test('Start: dialog with catalogs and schemas, one POST with Idempotency-Key, the feed appears', async () => {
  show(manage); reply = feeds([]);
  loadCdf(); await settle();
  reply = dialogReply(feeds([]));
  await CDFA.lbCdfStart({dataset: {}});
  const o = S.ui.overlay;
  assert.equal(o.type, 'lbCdfStart');
  const dialog = lakebaseOverlay(o);
  assert.match(dialog, /name="sourceSchema"[^>]*value="public"|value="public"[^>]*name="sourceSchema"/); assert.match(dialog, /<option value="lake"/); assert.match(dialog, /Destination catalog/);
  sent.length = 0;
  await CDFS.lbCdfStartSubmit();
  assert.equal(sent.length, 0); assert.match(lakebaseOverlay(S.ui.overlay), /Select the destination catalog/);
  await fill(o, {targetCatalog: 'lake'});
  assert.match(lakebaseOverlay(o), /<option value="cdf"/);
  await fill(o, {targetSchema: 'cdf'});
  let created = false;
  reply = dialogReply((path, method) => {
    if (method === 'POST') { created = true; return {status: 202, body: feed({state: 'STARTING', committedLsn: null, lastUpdate: null})}; }
    return feeds(created ? [feed({state: 'SNAPSHOTTING'})] : [])(path, method);
  });
  sent.length = 0;
  await CDFS.lbCdfStartSubmit(); await settle();
  const post = sent.find(c => c.method === 'POST');
  assert.equal(post.path, '/v1/lakebase-cdf-feeds'); valid('LakebaseCdfFeedCreateRequest', post.body);
  assert.deepEqual(post.body, {projectId: manage.id, branch: 'production', sourceSchema: 'public', targetCatalog: 'lake', targetSchema: 'cdf'});
  assert.equal(typeof post.key, 'string'); assert.ok(!S.ui.overlay);
  const page = html();
  assert.match(page, /data-cdf="5a1c2b3a/); assert.match(page, /Snapshotting/);
  assert.equal(live().length, 1, 'a feed in progress refreshes by itself');
  cancelCdf();
});

test('Start: 404 and 409 from the server stay in the dialog, with the same Idempotency-Key for a retry', async () => {
  show(manage); reply = feeds([]);
  loadCdf(); await settle();
  reply = dialogReply(feeds([]));
  await CDFA.lbCdfStart({dataset: {}});
  const o = S.ui.overlay;
  await fill(o, {targetCatalog: 'lake'}); await fill(o, {targetSchema: 'cdf'});
  const keys = [];
  for (const [status, message] of [[404, 'Catalog lake was not found'], [409, 'This schema already has a feed']]) {
    reply = dialogReply((path, method) => method === 'POST' ? {status, body: {code: 'x', message}} : feeds([])(path, method));
    sent.length = 0;
    await CDFS.lbCdfStartSubmit();
    keys.push(sent.find(c => c.method === 'POST').key);
    assert.equal(S.ui.overlay, o, 'the dialog stays open');
    assert.match(lakebaseOverlay(o), new RegExp(message)); assert.equal(o.busy, false);
  }
  assert.equal(keys[0], keys[1]);
  S.ui.overlay = null; cancelCdf();
});

test('table states: Snapshotting, Streaming, Failed and Skipped with the server message; FAILED feed shows the message', async () => {
  show(manage);
  const f = feed({state: 'FAILED', message: 'Replication slot was dropped'});
  reply = feeds([f], {[f.id]: [
    tableOf({sourceTable: 'pedidos', state: 'Snapshotting', rowCount: '1200', lsn: null}),
    tableOf({sourceTable: 'itens', state: 'Streaming', targetName: 'lake.cdf.lb_itens_history'}),
    tableOf({sourceTable: 'logs', state: 'Failed', message: 'Column name not accepted'}),
    tableOf({sourceTable: 'clientes', state: 'Skipped', targetName: null, targetTable: null, message: 'Table needs REPLICA IDENTITY FULL'}),
  ]});
  loadCdf(); await settle();
  const page = html();
  assert.match(page, /Replication slot was dropped/);
  assert.match(page, /data-cdf-table="pedidos"[\s\S]*?Snapshotting[\s\S]*?1,200/);
  assert.match(page, /data-cdf-table="itens"[\s\S]*?lake\.cdf\.lb_itens_history[\s\S]*?Streaming/);
  assert.match(page, /Column name not accepted/);
  assert.match(page, /data-cdf-table="clientes"[\s\S]*?Skipped[\s\S]*?Table needs REPLICA IDENTITY FULL/);
  assert.equal((page.match(/REPLICA IDENTITY FULL/g) || []).length, 1, 'the server message only, no duplicate instruction');
  assert.ok(!/run ALTER TABLE on it/.test(page));
  assert.match(page, /Committed LSN/); assert.match(page, /Last update/);
  assert.equal(live().length, 0, 'FAILED is final');
  cancelCdf();
});

test('disabled feeds are hidden by default, a toggle shows them with the count, and their tables read Stopped', async () => {
  show(manage);
  const live1 = feed({state: 'STREAMING'});
  const off1 = feed({id: '11111111-1111-4111-8111-111111111111', state: 'DISABLED'});
  const off2 = feed({id: '22222222-2222-4222-8222-222222222222', state: 'DISABLED'});
  reply = feeds([live1, off1, off2], {[off1.id]: [tableOf({sourceTable: 'pedidos', state: 'Streaming'}), tableOf({sourceTable: 'bad', state: 'Failed', message: 'x'})], [off2.id]: [tableOf()]});
  loadCdf(); await settle();
  let page = html();
  assert.match(page, new RegExp(`data-cdf="${live1.id}"`)); assert.ok(!page.includes(`data-cdf="${off1.id}"`));
  assert.match(page, /Show disabled feeds \(2\)/);
  CDFA.lbCdfShowDisabled(); page = html();
  assert.ok(page.includes(`data-cdf="${off1.id}"`)); assert.ok(page.includes(`data-cdf="${off2.id}"`));
  assert.match(page, /Hide disabled feeds \(2\)/);
  assert.match(page, /data-cdf-table="pedidos"[\s\S]*?Stopped/);
  assert.match(page, /data-cdf-table="bad"[\s\S]*?Failed/);
  cancelCdf();
  show(manage); reply = feeds([off1]);
  loadCdf(); await settle();
  page = html();
  assert.match(page, /No change data feed in this branch yet/); assert.match(page, /Show disabled feeds \(1\)/);
  cancelCdf();
});

test('Skipped without a server message falls back to a short text', async () => {
  show(manage);
  const f = feed({state: 'STREAMING'});
  reply = feeds([f], {[f.id]: [tableOf({sourceTable: 'clientes', state: 'Skipped', targetName: null, targetTable: null, message: null})]});
  loadCdf(); await settle();
  assert.match(html(), /Needs REPLICA IDENTITY FULL\./);
  cancelCdf();
});

test('Disable asks first, then sends If-Match and an Idempotency-Key; the history stays in the Catalog', async () => {
  show(manage);
  let state = 'STREAMING';
  reply = (path, method) => method === 'POST' ? {status: 200, body: feed({state: 'DISABLED', revision: 2})} : feeds([feed({state, revision: state === 'DISABLED' ? 2 : 1})])(path, method);
  loadCdf(); await settle();
  sent.length = 0;
  CDFA.lbCdfDisableAsk({dataset: {id: examples.LakebaseCdfFeed.id}});
  assert.equal(sent.length, 0); assert.equal(S.ui.overlay.type, 'lbCdfDisable');
  assert.match(lakebaseOverlay(S.ui.overlay), /stays in the Catalog in lake\.cdf/);
  state = 'DISABLED';
  await CDFS.lbCdfDisableSubmit(); await settle();
  const post = sent.find(c => c.method === 'POST');
  assert.equal(post.path, `/v1/lakebase-cdf-feeds/${examples.LakebaseCdfFeed.id}/disable`); assert.equal(post.etag, '"1"'); assert.equal(typeof post.key, 'string');
  assert.ok(!S.ui.overlay);
  let page = html();
  assert.ok(!/data-cdf-state="DISABLED"/.test(page), 'the disabled feed leaves the list'); assert.match(page, /Show disabled feeds \(1\)/);
  CDFA.lbCdfShowDisabled(); page = html();
  assert.match(page, /data-cdf-state="DISABLED"/); assert.ok(!/data-a="lbCdfDisableAsk"/.test(page));
  assert.equal(live().length, 0);
  cancelCdf();
});

test('read-only: Can use sees the list without Start and Disable; a 403 also turns it read-only', async () => {
  show(use); reply = feeds([feed()]);
  loadCdf(); await settle();
  let page = html();
  assert.match(page, /data-cdf=/); assert.match(page, /only people with Can manage/);
  assert.ok(!/data-a="lbCdfStart"/.test(page)); assert.ok(!/data-a="lbCdfDisableAsk"/.test(page));
  await CDFA.lbCdfStart({dataset: {}}); assert.ok(!S.ui.overlay);
  cancelCdf();
  show(manage); reply = feeds([feed()]);
  loadCdf(); await settle();
  assert.match(html(), /data-a="lbCdfStart"/);
  reply = dialogReply((path, method) => method === 'POST' ? {status: 403, body: {code: 'forbidden', message: 'You need Can manage'}} : feeds([feed()])(path, method));
  await CDFA.lbCdfStart({dataset: {}});
  const o = S.ui.overlay; await fill(o, {targetCatalog: 'lake'}); await fill(o, {targetSchema: 'cdf'});
  await CDFS.lbCdfStartSubmit();
  assert.match(lakebaseOverlay(o), /You need Can manage/);
  S.ui.overlay = null;
  page = html();
  assert.ok(!/data-a="lbCdfStart"/.test(page)); assert.ok(!/data-a="lbCdfDisableAsk"/.test(page));
  cancelCdf();
});

test('refresh every few seconds while in progress, and it stops when the tab or the page is left', async () => {
  show(manage);
  let n = 0;
  reply = (path, method) => feeds([feed({state: n ? 'STREAMING' : 'SNAPSHOTTING'})])(path, method);
  timers.length = 0;
  loadCdf(); await settle();
  assert.equal(live().length, 1); assert.ok(CDF_POLL_MS >= 5000 && CDF_POLL_MS <= 10000);
  n = 1; live().at(-1).fn(); await settle();
  assert.match(html(), /data-cdf-state="STREAMING"/);
  assert.equal(live().length, 1, 'STREAMING keeps refreshing');
  LBA.lbBranchTab({dataset: {value: 'computes'}});
  assert.equal(live().length, 0); assert.equal(lbState().cdf, null);
  LBA.lbBranchTab({dataset: {value: 'cdf'}}); await settle(); await settle();
  assert.equal(live().length, 1);
  cancelCdf(); assert.equal(live().length, 0);
  const calls = sent.length;
  await settle(); assert.equal(sent.length, calls, 'no read after leaving');
});
