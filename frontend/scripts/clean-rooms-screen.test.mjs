// Screen check (CAT-08, DAT-248, part 1): Clean Rooms sit in the Catalog layout (tree + breadcrumb + header + tabs), list and create rooms,
// show Overview / Assets / Collaborators / Events from the real API, let a guest accept or decline, the owner delete and change owner,
// add and remove assets, show another tenant's asset by schema only, and turn read-only on a 403.
import test from 'node:test';
import assert from 'node:assert/strict';

const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const id = realInterval(...args); id?.unref?.(); return id; };
await import('./loader/register.mjs');
const dom = (await import('./loader/dom-stub.mjs')).installDom({hash: '#/catalog?cleanRooms=1'});
const sent = [];
let reply = () => ({status: 200, body: {}});
globalThis.fetch = async (path, init = {}) => {
  if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  const method = init.method || 'GET';
  sent.push({path, method, body: init.body ? JSON.parse(init.body) : undefined, etag: init.headers?.['If-Match'], key: init.headers?.['Idempotency-Key']});
  const {status, body, etag} = reply(path, method);
  return {ok: status < 400, status, headers: new Headers(etag ? {etag} : {}), json: async () => body};
};
await (await import('../src/real/auth.js')).initializeAuth();
const timers = [];
globalThis.setTimeout = (fn, ms) => { timers.push({fn, ms}); return timers.length; };
globalThis.clearTimeout = id => { if (timers[id - 1]) timers[id - 1].fn = null; };
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };

const {C} = await import('../src/actions/catalog.js');
const {S} = await import('../src/core/store.js');
const {pageCatalog} = await import('../src/pages/catalog.js');
const {catalogDialog} = await import('../src/overlays/catalog-dialogs.js');
const {loadCleanRooms, loadCleanRoom, CRA, CRI, CRS} = await import('../src/actions/catalog-clean-rooms.js');

const ID = '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a10', MINE = 'local:' + 'a'.repeat(64), OTHER = 'local:' + 'b'.repeat(64);
const at = '2026-11-08T10:00:00.000Z';
const collab = (alias, over = {}) => ({alias, role: 'collaborator', state: 'active', sharingIdentifier: OTHER, current: false, createdAt: at, acceptedAt: at, ...over});
const makeRoom = (over = {}) => ({id: ID, name: 'retail_audience', state: 'active', networkPolicy: 'restricted', ownerAlias: 'creator', ownerSubjectId: 'ana', creatorAlias: 'creator',
  collaborators: [collab('creator', {role: 'creator', current: true, sharingIdentifier: MINE}), collab('partner')], revision: 3, createdAt: at, updatedAt: at,
  access: {canBrowse: true, canModify: true, canExecute: true, canManage: true}, ...over});
const cols = [{name: 'id', type: 'integer'}, {name: 'region', type: 'string'}];
const mineAsset = {id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a11', alias: 'sales', kind: 'table', collaboratorAlias: 'creator', partitioned: false, columns: cols, revision: 2, source: {catalog: 'lake', schema: 'bronze', table: 'sales', partition: null}};
const theirAsset = {id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a12', alias: 'visits', kind: 'table', collaboratorAlias: 'partner', partitioned: false, columns: [{name: 'visitor', type: 'string'}], revision: 1, source: null};
const event = {id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a13', kind: 'room_created', actorAlias: 'creator', actorSubjectId: 'ana', target: null, occurredAt: at};
let room = makeRoom(), assets = [mineAsset, theirAsset];
const server = (path, method) => {
  const p = path.split('?')[0];
  if (p === '/v1/clean-rooms/context') return {status: 200, body: {sharingIdentifier: MINE}};
  if (p === '/v1/clean-rooms' && method === 'GET') return {status: 200, body: {items: room ? [room] : []}};
  if (p === '/v1/clean-rooms' && method === 'POST') return {status: 201, body: room, etag: '"3"'};
  if (p === `/v1/clean-rooms/${ID}` && method === 'GET') return {status: 200, body: room, etag: `"${room.revision}"`};
  if (p === `/v1/clean-rooms/${ID}` && method === 'DELETE') return {status: 204, body: null};
  if (p === `/v1/clean-rooms/${ID}/owner`) return {status: 200, body: {...room, ownerAlias: 'partner', revision: 4}, etag: '"4"'};
  if (p === `/v1/clean-rooms/${ID}/accept`) return {status: 200, body: makeRoom({collaborators: [collab('creator', {role: 'creator', sharingIdentifier: MINE}), collab('partner', {current: true, sharingIdentifier: OTHER})]}), etag: '"4"'};
  if (p === `/v1/clean-rooms/${ID}/leave`) return {status: 204, body: null};
  if (p === `/v1/clean-rooms/${ID}/assets` && method === 'GET') return {status: 200, body: {items: assets}};
  if (p === `/v1/clean-rooms/${ID}/assets` && method === 'POST') return {status: 201, body: {...mineAsset, id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a19', alias: 'orders', revision: 1}, etag: '"1"'};
  if (p.startsWith(`/v1/clean-rooms/${ID}/assets/`) && method === 'DELETE') return {status: 204, body: null};
  if (p === `/v1/clean-rooms/${ID}/events`) return {status: 200, body: {items: [event]}};
  if (p === '/v1/catalogs') return {status: 200, body: {items: [{name: 'lake'}]}};
  if (p === '/v1/catalogs/lake/schemas') return {status: 200, body: {items: [{name: 'bronze'}]}};
  if (p === '/v1/catalogs/lake/schemas/bronze/tables') return {status: 200, body: {items: [{name: 'orders'}]}};
  const more = extra(p, method, path); if (more) return more;
  return {status: 404, body: {}};
};
reply = server;
S.ui.route = 'catalog';
S.ui.catalog = {catalogs: [], children: {}, expanded: new Set(), status: 'success', focus: true, panelOpen: false, tableUi: {}};
// ---- Part 2 fixtures: notebooks, versions, reviews, auto-approval, runs and output tables ----
const NB = '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2b01', RUN = '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2b02', DIGEST = 'sha256:' + 'c'.repeat(64);
const XSS = '<script>alert(1)</script>';
let nbState, runBody, auto, failCreate, runFail = 0;
const resetPart2 = () => {
  nbState = {executor: 'creator', approval: 'approved', content: 'SELECT 1', reviews: [], versionNo: 1, rev: 1, name: 'audience'};
  runBody = {id: RUN, notebookId: NB, notebookName: 'audience', versionNo: 1, digest: DIGEST, executorAlias: 'creator', service: 'system-clean-room', state: 'queued', outputReaders: 'executor_and_owner', expiresAt: at, createdAt: at, finishedAt: null, message: null, resultDigest: null, assets: null};
  auto = null; failCreate = false; runFail = 0;
};
resetPart2();
const approvalOf = state => ({state, required: ['partner'], approved: state === 'approved' ? ['partner'] : [], rejected: state === 'rejected' ? ['partner'] : [], pending: state === 'pending' ? ['partner'] : []});
const versionOf = () => ({versionNo: nbState.versionNo, language: 'sql', content: nbState.content, digest: DIGEST, executorAlias: nbState.executor, createdByAlias: 'creator', createdAt: at, current: true, approval: approvalOf(nbState.approval), reviews: nbState.reviews});
const notebookOf = () => ({id: NB, name: nbState.name, authorAlias: 'creator', currentVersion: nbState.versionNo, revision: nbState.rev, createdAt: at, updatedAt: at, version: versionOf()});
const summaryOf = () => ({id: NB, name: nbState.name, authorAlias: 'creator', currentVersion: nbState.versionNo, revision: nbState.rev, executorAlias: nbState.executor, language: 'sql', digest: DIGEST, approval: approvalOf(nbState.approval), createdAt: at, updatedAt: at});
const rowsOf = () => ({columns: [{name: 'segment', type: 'string'}], rows: [[{type: 'string', value: XSS}]], page: {nextCursor: null, limit: 100}});
function extra(p, method) {
  const base = '/v1/clean-rooms/' + ID;
  if (p === base + '/notebooks' && method === 'GET') return {status: 200, body: {items: [summaryOf()]}};
  if (p === base + '/notebooks' && method === 'POST') return failCreate ? {status: 422, body: {message: 'Too many notebooks'}} : {status: 201, body: notebookOf(), etag: '"1"'};
  if (p === base + '/notebooks/' + NB && method === 'GET') return {status: 200, body: notebookOf(), etag: '"' + nbState.rev + '"'};
  if (p === base + '/notebooks/' + NB && method === 'DELETE') return {status: 204, body: null};
  if (p === base + '/notebooks/' + NB + '/versions' && method === 'GET') return {status: 200, body: {items: [versionOf()]}};
  if (p === base + '/notebooks/' + NB + '/versions' && method === 'POST') { nbState.versionNo++; nbState.rev++; nbState.approval = 'pending'; nbState.reviews = []; return {status: 201, body: notebookOf(), etag: '"' + nbState.rev + '"'}; }
  if (p === base + '/notebooks/' + NB + '/versions/1/reviews' && method === 'POST') return {status: 201, body: versionOf()};
  if (p === base + '/notebooks/' + NB + '/runs' && method === 'POST') return {status: 202, body: runBody};
  if (p === base + '/auto-approval' && method === 'GET') return {status: 200, body: {items: auto ? [auto] : []}};
  if (p === base + '/auto-approval' && method === 'PUT') return {status: 200, body: {authorAlias: null, runnerAlias: 'partner', createdAt: at}};
  if (p === base + '/auto-approval' && method === 'DELETE') return {status: 204, body: null};
  if (p === base + '/runs' && method === 'GET') return {status: 200, body: {items: [runBody]}};
  if (p === base + '/runs/' + RUN && method === 'GET') return runFail ? {status: runFail, body: {message: 'Run poll failed'}} : {status: 200, body: runBody};
  if (p === base + '/runs/' + RUN + '/cancel') return {status: 200, body: {...runBody, state: 'canceled', message: 'Canceled'}};
  if (p === base + '/runs/' + RUN + '/result') return {status: 200, body: {runId: RUN, digest: DIGEST, ...rowsOf()}};
  if (p === base + '/runs/' + RUN + '/outputs') return {status: 200, body: {items: [{name: 'segments', catalog: 'c', schema: 's', table: 'segments', fullName: 'c.s.segments', rowCount: 1, bytes: 10, digest: DIGEST, createdAt: at, expiresAt: at}]}};
  if (p === base + '/runs/' + RUN + '/outputs/segments/preview') return {status: 200, body: {runId: RUN, name: 'segments', digest: DIGEST, previewTruncated: false, ...rowsOf()}};
  return null;
}
const pending5s = () => timers.filter(x => x.fn && x.ms === 5000);
const alive = () => timers.filter(x => x.fn && x.ms >= 5000);
const fire5s = async () => { const timer = pending5s().at(-1); assert.ok(timer, 'a poll is scheduled'); const fn = timer.fn; timer.fn = null; fn(); await settle(); };

const open = (params) => { S.ui.params = params; };
const el = (dataset = {}, value) => ({dataset, value});

test('menu: Clean Rooms is enabled in Share and Settings and opens the list', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../src/overlays/catalog-menus.js', import.meta.url), 'utf8');
  assert.ok(!/off\('Clean Rooms'/.test(src));
  assert.equal((src.match(/#\/catalog\?cleanRooms=1/g) || []).length, 2);
});

test('empty list: layout, your sharing identifier and a Create button', async () => {
  room = null; open({cleanRooms: '1'}); await loadCleanRooms(); await settle();
  const html = pageCatalog();
  assert.match(html, /class="catalog-page/); assert.match(html, /<nav class="catalog-breadcrumbs"/); assert.match(html, /<header><div class="catalog-page-header">/);
  assert.match(html, /No clean rooms yet/); assert.match(html, new RegExp(MINE)); assert.match(html, /data-a="cleanRoomCreateOpen"\s*>/);
  assert.ok(!/<table/.test(html));
});

test('list with rooms escapes server text and links to the room', async () => {
  room = makeRoom({name: 'a<b>'}); await loadCleanRooms(); await settle();
  const html = pageCatalog();
  assert.ok(!html.includes('a<b>')); assert.match(html, /a&lt;b&gt;/); assert.match(html, /href="#\/catalog\?cleanRoom=0193/); assert.match(html, /Active/);
});

test('create: validates, sends name and collaborators with an Idempotency-Key, shows the server error and goes to the room', async () => {
  room = makeRoom(); await loadCleanRooms(); await settle();
  CRA.cleanRoomCreateOpen(el());
  let html = catalogDialog(S.ui.overlay);
  assert.match(html, /Create clean room/); assert.match(html, /cannot be changed later/); assert.match(html, /Sharing identifier/);
  CRI.cleanRoomField(el({field: 'name'}, 'retail_audience'));
  CRI.cleanRoomCollab(el({index: '0', field: 'sharingIdentifier'}, 'tenant-b'));
  CRI.cleanRoomCollab(el({index: '0', field: 'alias'}, 'partner'));
  sent.length = 0; await CRS.cleanRoomCreateSave();
  assert.equal(sent.length, 0, 'an invalid identifier never reaches the server'); assert.match(catalogDialog(S.ui.overlay), /64 hexadecimal/);
  CRI.cleanRoomCollab(el({index: '0', field: 'sharingIdentifier'}, OTHER));
  reply = (path, method) => method === 'POST' ? {status: 409, body: {message: 'Alias taken'}} : server(path, method);
  await CRS.cleanRoomCreateSave(); await settle();
  assert.match(catalogDialog(S.ui.overlay), /role="alert"/); assert.match(catalogDialog(S.ui.overlay), /Alias taken/); assert.equal(S.ui.overlay.saving, false, 'the dialog stays with its values');
  reply = server; sent.length = 0; await CRS.cleanRoomCreateSave(); await settle();
  const post = sent.find(call => call.method === 'POST');
  assert.deepEqual(post.body, {name: 'retail_audience', alias: 'creator', collaborators: [{sharingIdentifier: OTHER, alias: 'partner'}]}); assert.ok(post.key);
  assert.equal(globalThis.location.hash, `#/catalog?cleanRoom=${ID}`);
});

test('create: invites a workspace of the same account from the list the server returns', async () => {
  room = makeRoom(); await loadCleanRooms(); await settle();
  const WS_ID = 'local:' + 'd'.repeat(64);
  S.ui.cleanRooms.context = {sharingIdentifier: MINE, workspaces: [{workspaceId: 'ws-vendas', name: 'Vendas Brasil', sharingIdentifier: WS_ID}]};
  CRA.cleanRoomCreateOpen(el());
  let html = catalogDialog(S.ui.overlay);
  assert.match(html, /Workspace of this account/); assert.match(html, /Vendas Brasil/); assert.match(html, /data-a="cleanRoomWorkspaceAdd" disabled/);
  dom.writes.length = 0;
  CRI.cleanRoomField(el({field: 'name'}, 'retail_ws'));
  CRI.cleanRoomField(el({field: 'workspacePick'}, 'ws-vendas'));
  assert.match(dom.writes.at(-1) ?? '', /data-a="cleanRoomWorkspaceAdd" >/, 'choose workspace already enables Add workspace on screen');
  CRA.cleanRoomWorkspaceAdd();
  assert.deepEqual(S.ui.overlay.collaborators, [{sharingIdentifier: WS_ID, alias: 'vendas_brasil'}], 'the empty row is replaced');
  reply = server; sent.length = 0; await CRS.cleanRoomCreateSave(); await settle();
  assert.deepEqual(sent.find(call => call.method === 'POST').body, {name: 'retail_ws', alias: 'creator', collaborators: [{sharingIdentifier: WS_ID, alias: 'vendas_brasil'}]});
});

test('room page: tabs, Overview, Collaborators, Events; Notebooks and Runs are enabled', async () => {
  room = makeRoom(); open({cleanRoom: ID, tab: 'Overview'}); await loadCleanRoom(); await settle();
  let html = pageCatalog();
  assert.match(html, /<h1 id="clean-rooms-title">retail_audience/); assert.match(html, /role="tablist"/);
  assert.ok(!/Coming in the next step/.test(html)); assert.match(html, /tab=Notebooks">Notebooks/); assert.match(html, /tab=Runs">Runs/);
  assert.match(html, /Restricted/); assert.match(html, /Your alias/);
  open({cleanRoom: ID, tab: 'Collaborators'}); S.ui.cleanRoom.tab = 'Collaborators'; html = pageCatalog();
  assert.match(html, /partner/); assert.match(html, /\(you\)/); assert.match(html, /Your sharing identifier/); assert.match(html, /data-a="catalogCopy"/);
  S.ui.cleanRoom.tab = 'Events'; html = pageCatalog(); assert.match(html, /Clean room created/);
});

test('assets: another tenant is seen by schema only; add and remove send the right calls', async () => {
  S.ui.cleanRoom.tab = 'Assets'; let html = pageCatalog();
  assert.match(html, /visits/); assert.match(html, /visitor/); assert.match(html, /Shared by<\/small>|Shared by partner/);
  assert.equal((html.match(/data-a="cleanRoomAssetRemoveAsk"/g) || []).length, 1, 'only my own asset can be removed');
  assert.match(html, /lake\.bronze\.sales/, 'my own asset shows its source');
  // Even if the server ever sent the source of another tenant's asset, the page shows only name, type and columns.
  const leaked = {...theirAsset, partitioned: true, source: {catalog: 'secret_cat', schema: 'secret_sch', table: 'secret_tbl', partition: {column: 'region', value: 'br'}}};
  const kept = S.ui.cleanRoom.assets;
  S.ui.cleanRoom.assets = kept.map(a => a.collaboratorAlias === 'partner' ? leaked : a); const guarded = pageCatalog();
  assert.doesNotMatch(guarded, /secret_cat|secret_sch|secret_tbl|region = br/);
  S.ui.cleanRoom.assets = kept;
  await CRA.cleanRoomAssetAddOpen(el()); await settle();
  assert.match(catalogDialog(S.ui.overlay), /<option value="lake"/);
  CRI.cleanRoomField(el({field: 'catalog'}, 'lake')); await settle();
  CRI.cleanRoomField(el({field: 'schema'}, 'bronze')); await settle();
  CRI.cleanRoomField(el({field: 'table'}, 'orders')); await settle();
  assert.equal(S.ui.overlay.alias, 'orders');
  sent.length = 0; await CRS.cleanRoomAssetSave(); await settle();
  const post = sent.find(call => call.method === 'POST');
  assert.deepEqual(post.body, {kind: 'table', catalog: 'lake', schema: 'bronze', table: 'orders', alias: 'orders'}); assert.ok(post.key);
  assert.ok(S.ui.cleanRoom.assets.some(a => a.alias === 'orders'));
  CRA.cleanRoomAssetRemoveAsk(el({id: mineAsset.id})); assert.match(catalogDialog(S.ui.overlay), /Remove asset/);
  sent.length = 0; await CRS.cleanRoomConfirmSave(); await settle();
  const del = sent.find(call => call.method === 'DELETE'); assert.equal(del.etag, '"2"'); assert.ok(!S.ui.cleanRoom.assets.some(a => a.id === mineAsset.id));
});

test('guest: accept joins; decline leaves and returns to the list', async () => {
  const guest = makeRoom({collaborators: [collab('creator', {role: 'creator', sharingIdentifier: MINE}), collab('partner', {current: true, state: 'invited', acceptedAt: null})], access: {canBrowse: true, canModify: false, canExecute: false, canManage: false}});
  room = guest; open({cleanRoom: ID, tab: 'Overview'}); await loadCleanRoom(); await settle();
  let html = pageCatalog();
  assert.match(html, /data-a="cleanRoomAccept"/); assert.match(html, /data-value="decline"/); assert.ok(!/cleanRoomDeleteAsk/.test(html));
  sent.length = 0; await CRA.cleanRoomAccept(); await settle();
  assert.ok(sent.some(call => call.path.endsWith('/accept') && call.method === 'POST')); assert.equal(S.ui.cleanRoom.room.active, true);
  room = guest; await loadCleanRoom(); await settle();
  CRA.cleanRoomLeaveAsk(el({value: 'decline'})); assert.match(catalogDialog(S.ui.overlay), /Decline invitation/);
  sent.length = 0; await CRS.cleanRoomConfirmSave(); await settle();
  assert.ok(sent.some(call => call.path.endsWith('/leave'))); assert.equal(globalThis.location.hash, '#/catalog?cleanRooms=1');
});

test('owner: change owner sends If-Match; delete asks first, sends If-Match and returns to the list', async () => {
  room = makeRoom(); open({cleanRoom: ID, tab: 'Overview'}); await loadCleanRoom(); await settle();
  assert.ok(!/data-a="cleanRoomLeaveAsk"/.test(pageCatalog()), 'the owner cannot leave');
  CRA.cleanRoomOwnerOpen(el()); assert.match(catalogDialog(S.ui.overlay), /<option value="partner" selected>/);
  sent.length = 0; await CRS.cleanRoomOwnerSave(); await settle();
  const put = sent.find(call => call.method === 'PUT'); assert.deepEqual(put.body, {ownerAlias: 'partner'}); assert.equal(put.etag, '"3"'); assert.equal(S.ui.cleanRoom.room.ownerAlias, 'partner');
  room = makeRoom(); await loadCleanRoom(); await settle();
  CRA.cleanRoomDeleteAsk(el()); assert.match(catalogDialog(S.ui.overlay), /cannot be undone/); assert.ok(!sent.some(call => call.method === 'DELETE'));
  sent.length = 0; await CRS.cleanRoomConfirmSave(); await settle();
  const del = sent.find(call => call.method === 'DELETE'); assert.equal(del.path, `/v1/clean-rooms/${ID}`); assert.equal(del.etag, '"3"'); assert.equal(globalThis.location.hash, '#/catalog?cleanRooms=1');
});

test('read-only: no permission hides the actions; a 403 on a write turns the page read-only', async () => {
  room = makeRoom({access: {canBrowse: true, canModify: false, canExecute: false, canManage: false}}); open({cleanRoom: ID, tab: 'Assets'}); await loadCleanRoom(); await settle();
  let html = pageCatalog(); assert.match(html, /data-a="cleanRoomAssetAddOpen"[^>]*disabled/); assert.ok(!/cleanRoomAssetRemoveAsk/.test(html)); assert.ok(!/cleanRoomDeleteAsk/.test(html));
  room = makeRoom(); await loadCleanRoom(); await settle();
  reply = (path, method) => method === 'POST' || method === 'DELETE' || method === 'PUT' ? {status: 403, body: {}} : server(path, method);
  CRA.cleanRoomDeleteAsk(el()); await CRS.cleanRoomConfirmSave(); await settle();
  assert.match(catalogDialog(S.ui.overlay), /do not have permission/); CRA.catalogCloseCreate?.();
  S.ui.overlay = null; html = pageCatalog();
  assert.match(html, /can view clean rooms but not change them/); assert.match(html, /data-a="cleanRoomDeleteAsk"[^>]*disabled/);
  reply = server;
});

test('list read-only: a 403 on the list shows the message and no data', async () => {
  reply = () => ({status: 403, body: {}}); open({cleanRooms: '1'}); await loadCleanRooms(); await settle();
  assert.match(pageCatalog(), /do not have permission/); reply = server;
  C.cancelCatalog();
});

// ---- Part 2 ----
const room2 = (over = {}) => { room = makeRoom(over); resetPart2(); };
const go = async params => { open({cleanRoom: ID, ...params}); await loadCleanRoom(); await settle(); };

test('notebooks: the list shows each approval state and escapes names', async () => {
  room2(); nbState.name = 'a<b>'; await go({tab: 'Notebooks'});
  const html = pageCatalog();
  assert.match(html, /a&lt;b&gt;/); assert.ok(!html.includes('a<b>')); assert.match(html, /Approved/); assert.match(html, /notebook=0193/);
  for (const [state, label] of [['pending', 'Pending'], ['rejected', 'Rejected'], ['blocked', 'Blocked']]) { nbState.approval = state; await go({tab: 'Notebooks'}); assert.match(pageCatalog(), new RegExp(label)); }
});

test('notebooks: add validates, shows the server error and goes to the notebook', async () => {
  room2(); await go({tab: 'Notebooks'});
  CRA.cleanRoomNotebookAddOpen(el()); assert.match(catalogDialog(S.ui.overlay), /Add notebook/);
  CRI.cleanRoomField(el({field: 'name'}, 'bad name')); CRI.cleanRoomField(el({field: 'content'}, 'SELECT 1'));
  sent.length = 0; await CRS.cleanRoomNotebookSave(); assert.equal(sent.length, 0); assert.match(catalogDialog(S.ui.overlay), /role="alert"/);
  CRI.cleanRoomField(el({field: 'name'}, 'audience')); failCreate = true;
  await CRS.cleanRoomNotebookSave(); await settle(); assert.match(catalogDialog(S.ui.overlay), /Too many notebooks/); assert.equal(S.ui.overlay.saving, false);
  failCreate = false; sent.length = 0; await CRS.cleanRoomNotebookSave(); await settle();
  const post = sent.find(call => call.method === 'POST'); assert.deepEqual(post.body, {name: 'audience', language: 'sql', content: 'SELECT 1', executorAlias: 'creator'}); assert.ok(post.key);
  assert.match(globalThis.location.hash, new RegExp('notebook=' + NB));
});

test('notebook page: a new version clears the reviews and asks first with If-Match', async () => {
  room2(); nbState.reviews = [{versionNo: 1, collaboratorAlias: 'partner', reviewNo: 1, decision: 'approve', comment: 'Looks fine', auto: false, createdAt: at}];
  await go({tab: 'Notebooks', notebook: NB, nbTab: 'Reviews'});
  assert.match(pageCatalog(), /Looks fine/);
  await go({tab: 'Notebooks', notebook: NB, nbTab: 'Code'});
  CRA.cleanRoomVersionAsk(el()); assert.match(pageCatalog(), /Change the code, the language or the executor first/);
  CRI.cleanRoomNbDraft(el({field: 'content'}, 'SELECT 2')); CRA.cleanRoomVersionAsk(el());
  assert.match(catalogDialog(S.ui.overlay), /Create new version/); assert.match(catalogDialog(S.ui.overlay), /Every approval is cleared/);
  sent.length = 0; await CRS.cleanRoomConfirmSave(); await settle();
  const post = sent.find(call => call.method === 'POST' && call.path.endsWith('/versions'));
  assert.equal(post.etag, '"1"'); assert.equal(post.body.content, 'SELECT 2'); assert.ok(post.key);
  S.ui.cleanRoom.nb.sub = 'Reviews'; const html = pageCatalog();
  assert.match(html, /Pending/); assert.ok(!/Looks fine/.test(html)); assert.match(html, /No reviews on this version yet/);
});

test('reviews: approve and reject send the decision and the comment; reject needs a reason', async () => {
  room2(); nbState.approval = 'pending'; await go({tab: 'Notebooks', notebook: NB, nbTab: 'Reviews'});
  await CRA.cleanRoomReview(el({decision: 'reject'})); assert.match(pageCatalog(), /Say why you reject this version/);
  CRI.cleanRoomReviewDraft(el({}, 'Not ok')); sent.length = 0; await CRA.cleanRoomReview(el({decision: 'reject'})); await settle();
  assert.deepEqual(sent.find(call => call.path.endsWith('/reviews')).body, {decision: 'reject', comment: 'Not ok'});
  nbState.approval = 'approved'; CRI.cleanRoomReviewDraft(el({}, 'Fine')); sent.length = 0; await CRA.cleanRoomReview(el({decision: 'approve'})); await settle();
  assert.deepEqual(sent.find(call => call.path.endsWith('/reviews')).body, {decision: 'approve', comment: 'Fine'});
  assert.match(pageCatalog(), /Approved/);
});

test('run button: enabled only when approved and for the executor', async () => {
  room2(); await go({tab: 'Notebooks', notebook: NB});
  assert.match(pageCatalog(), /data-a="cleanRoomRun"\s*>/);
  nbState.approval = 'pending'; await go({tab: 'Notebooks', notebook: NB}); assert.match(pageCatalog(), /data-a="cleanRoomRun"[^>]*disabled/);
  nbState.approval = 'approved'; nbState.executor = 'partner'; await go({tab: 'Notebooks', notebook: NB});
  const html = pageCatalog(); assert.match(html, /data-a="cleanRoomRun"[^>]*disabled/); assert.match(html, /Only the executor \(partner\)/);
  sent.length = 0; await CRA.cleanRoomRun(); assert.equal(sent.length, 0, 'a non-executor never reaches the server');
  nbState.executor = 'creator'; await go({tab: 'Notebooks', notebook: NB});
  sent.length = 0; await CRA.cleanRoomRun(); await settle();
  assert.deepEqual(sent.find(call => call.path.endsWith('/runs')).body, {versionNo: 1}); assert.match(globalThis.location.hash, new RegExp('run=' + RUN));
});

test('run detail: polls every 5 s while queued or running, then stops, with SQL result and output tables', async () => {
  room2(); await go({tab: 'Runs', run: RUN});
  assert.match(pageCatalog(), /Queued/); assert.equal(pending5s().length, 1);
  runBody.state = 'running'; await fire5s(); assert.match(pageCatalog(), /Running/); assert.equal(pending5s().length, 1);
  runBody.state = 'succeeded'; runBody.message = 'Done'; runBody.finishedAt = at; await fire5s();
  const html = pageCatalog();
  assert.match(html, /Succeeded/); assert.match(html, /Done/); assert.equal(pending5s().length, 0, 'polling stopped');
  assert.match(html, /segment<\/th>/); assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/); assert.ok(!html.includes(XSS));
  assert.match(html, /c\.s\.segments/);
  await CRA.cleanRoomOutputPreview(el({name: 'segments'})); await settle();
  const preview = pageCatalog(); assert.match(preview, /Preview of segments/); assert.ok(!preview.includes(XSS)); assert.match(preview, /&lt;script&gt;/);
});

test('run polling stops when the page is left and a late timer does nothing', async () => {
  room2(); await go({tab: 'Runs', run: RUN}); assert.equal(pending5s().length, 1);
  const fn = pending5s()[0].fn; C.cancelCatalog(); assert.equal(pending5s().length, 0);
  sent.length = 0; fn?.(); await settle(); assert.equal(sent.length, 0);
});

test('runs list: state, version, executor and expiry; cancel asks first', async () => {
  room2(); await go({tab: 'Runs'});
  const html = pageCatalog(); assert.match(html, /Queued/); assert.match(html, /v1/); assert.match(html, /creator/); assert.match(html, /Expires/); assert.match(html, /run=0193/);
  assert.equal(pending5s().length, 1);
  await go({tab: 'Runs', run: RUN}); CRA.cleanRoomRunCancelAsk(el()); assert.match(catalogDialog(S.ui.overlay), /Cancel the run of audience/);
  sent.length = 0; await CRS.cleanRoomConfirmSave(); await settle();
  assert.ok(sent.some(call => call.method === 'POST' && call.path.endsWith('/cancel') && call.key)); assert.match(pageCatalog(), /Canceled/);
  runBody.state = 'canceled'; if (pending5s().length) await fire5s();
  assert.equal(pending5s().length, 0);
});

test('auto-approval: save sends the rule, remove deletes it', async () => {
  room2(); await go({tab: 'Notebooks'});
  CRI.cleanRoomAutoDraft(el({field: 'runnerAlias'}, 'partner')); sent.length = 0; await CRA.cleanRoomAutoSave(); await settle();
  assert.deepEqual(sent.find(call => call.method === 'PUT').body, {authorAlias: null, runnerAlias: 'partner'});
  assert.match(pageCatalog(), /are approved for you/);
  sent.length = 0; await CRA.cleanRoomAutoRemove(); await settle(); assert.ok(sent.some(call => call.method === 'DELETE')); assert.match(pageCatalog(), /No auto-approval rule/);
});

test('delete notebook asks first and sends If-Match', async () => {
  room2(); await go({tab: 'Notebooks', notebook: NB});
  CRA.cleanRoomNotebookRemoveAsk(el()); assert.match(catalogDialog(S.ui.overlay), /cannot be undone/);
  sent.length = 0; await CRS.cleanRoomConfirmSave(); await settle();
  const del = sent.find(call => call.method === 'DELETE'); assert.equal(del.etag, '"1"'); assert.ok(del.key);
});

test('read-only: without permission nothing can be changed; a 403 turns the page read-only', async () => {
  room2({access: {canBrowse: true, canModify: false, canExecute: false, canManage: false}}); await go({tab: 'Notebooks'});
  let html = pageCatalog(); assert.match(html, /data-a="cleanRoomNotebookAddOpen"[^>]*disabled/); assert.match(html, /data-a="cleanRoomAutoSave"[^>]*disabled/);
  await go({tab: 'Notebooks', notebook: NB, nbTab: 'Reviews'}); html = pageCatalog(); assert.match(html, /data-decision="approve"[^>]*disabled/); assert.match(html, /data-a="cleanRoomRun"[^>]*disabled/);
  room2(); await go({tab: 'Notebooks', notebook: NB});
  reply = (path, method) => method === 'POST' ? {status: 403, body: {}} : server(path, method);
  await CRA.cleanRoomRun(); await settle(); reply = server;
  assert.equal(S.ui.cleanRoom.readOnly, true); assert.match(pageCatalog(), /can view clean rooms but not change them/); assert.match(pageCatalog(), /data-a="cleanRoomRun"[^>]*disabled/);
});

test('XSS: code, comments and output rows from the server show as text and never as markup', async () => {
  room2({access: {canBrowse: true, canModify: false, canExecute: false, canManage: false}}); nbState.content = XSS; nbState.executor = 'partner';
  nbState.reviews = [{versionNo: 1, collaboratorAlias: 'partner', reviewNo: 1, decision: 'reject', comment: XSS, auto: false, createdAt: at}];
  await go({tab: 'Notebooks', notebook: NB, nbTab: 'Code'});
  let html = pageCatalog(); assert.ok(!html.includes('<script>')); assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  await go({tab: 'Notebooks', notebook: NB, nbTab: 'Reviews'}); html = pageCatalog(); assert.ok(!html.includes('<script>')); assert.match(html, /&lt;script&gt;/);
  room2(); nbState.content = XSS; await go({tab: 'Notebooks', notebook: NB, nbTab: 'Code'});
  html = pageCatalog(); assert.ok(!html.includes('<script>'), 'the editor holds the code as escaped text too');
  runBody.state = 'succeeded'; await go({tab: 'Runs', run: RUN}); html = pageCatalog(); assert.ok(!html.includes('<script>')); assert.match(html, /&lt;script&gt;/);
  C.cancelCatalog();
});

test('polling errors: 404 stops without another timer and says why', async () => {
  room2(); await go({tab: 'Runs', run: RUN}); assert.equal(pending5s().length, 1);
  runFail = 404; await fire5s();
  assert.equal(pending5s().length, 0, 'no new timer'); assert.equal(alive().length, 0, 'no timer alive');
  assert.match(pageCatalog(), /role="alert"/); assert.ok(!/data-a="cleanRoomPollRetry"/.test(pageCatalog()));
  C.cancelCatalog();
});

test('polling errors: 403 stops and turns the page read-only', async () => {
  room2(); await go({tab: 'Runs', run: RUN}); runFail = 403; await fire5s();
  assert.equal(alive().length, 0); assert.equal(S.ui.cleanRoom.readOnly, true);
  C.cancelCatalog();
});

test('polling errors: three 500s in a row back off, stop and offer Retry; Retry reads again', async () => {
  room2(); await go({tab: 'Runs', run: RUN}); runFail = 500;
  await fire5s(); const second = alive(); assert.equal(second.length, 1); assert.equal(second[0].ms, 10000);
  { const timer = second[0], fn = timer.fn; timer.fn = null; fn(); await settle(); }
  const third = alive(); assert.equal(third.length, 1); assert.equal(third[0].ms, 20000);
  { const timer = third[0], fn = timer.fn; timer.fn = null; fn(); await settle(); }
  assert.equal(alive().length, 0, 'no timer alive after three failures');
  const html = pageCatalog(); assert.match(html, /role="alert"/); assert.match(html, /data-a="cleanRoomPollRetry"/);
  runFail = 0; sent.length = 0; CRA.cleanRoomPollRetry(); await settle();
  assert.ok(sent.some(call => call.path.endsWith('/runs/' + RUN))); assert.ok(!/cleanRoomPollRetry/.test(pageCatalog()));
  C.cancelCatalog();
});

test('run detail asks for the result and outputs only when the person is the executor or the owner', async () => {
  room2({ownerAlias: 'partner', collaborators: [collab('creator', {role: 'creator', current: true, sharingIdentifier: MINE}), collab('partner')]});
  runBody.state = 'succeeded'; runBody.executorAlias = 'partner';
  sent.length = 0; await go({tab: 'Runs', run: RUN});
  assert.ok(!sent.some(call => /\/result$|\/outputs$/.test(call.path)), 'no request for result or outputs');
  assert.match(pageCatalog(), /Succeeded/);
  C.cancelCatalog();
});

test('cancel: a late poll answer does not overwrite the canceled state', async () => {
  room2(); await go({tab: 'Runs', run: RUN});
  CRA.cleanRoomRunCancelAsk(el()); await CRS.cleanRoomConfirmSave(); await settle();
  assert.equal(S.ui.cleanRoom.run.data.state, 'canceled');
  assert.equal(pending5s().length, 0, 'no poll after a canceled run');
  C.cancelCatalog();
});

test('visual fixes: run messages, Python digest, one preview title, event labels, running outputs, layout classes', async () => {
  room2(); runBody.state = 'succeeded'; runBody.message = 'Concluído.';
  await go({tab: 'Runs', run: RUN});
  let html = pageCatalog();
  assert.match(html, /Succeeded\./); assert.ok(!html.includes('Concluído.'));
  assert.match(html, /class="catalog-landing-table clean-rooms-outputs"/); assert.match(html, /class="clean-rooms-cut" title="c\.s\.segments"/); assert.match(html, /class="btn clean-rooms-back"/);
  await CRA.cleanRoomOutputPreview(el({name: 'segments'})); await settle(); html = pageCatalog();
  assert.equal((html.match(/Preview of segments/g) || []).length, 1, 'one preview title');
  runBody.message = 'Erro no notebook.'; await go({tab: 'Runs', run: RUN}); assert.match(pageCatalog(), /The notebook failed\./);
  runBody.message = 'Algo novo <b>x</b>'; await go({tab: 'Runs', run: RUN}); html = pageCatalog(); assert.match(html, /Algo novo &lt;b&gt;x&lt;\/b&gt;/);
  // Python: no preview, only the digest, for the executable; other keep the old sentence.
  runBody.message = null; runBody.resultDigest = DIGEST;
  const before = reply; reply = (p, m) => p.includes('/result') ? {status: 404, body: {message: 'no'}} : before(p, m);
  await go({tab: 'Runs', run: RUN}); html = pageCatalog();
  assert.match(html, /Python runs keep only a digest of the result/); assert.ok(html.includes(DIGEST)); assert.ok(!html.includes('Only the executor can see the result'));
  reply = before; runBody.resultDigest = null;
  room2({ownerAlias: 'partner', collaborators: [collab('creator', {role: 'creator', current: true, sharingIdentifier: MINE}), collab('partner')]}); runBody.state = 'succeeded'; runBody.executorAlias = 'partner';
  await go({tab: 'Runs', run: RUN}); assert.match(pageCatalog(), /Only the executor can see the result/);
  room2(); runBody.state = 'running'; await go({tab: 'Runs', run: RUN}); html = pageCatalog();
  assert.match(html, /Output tables appear when the run succeeds/); assert.ok(!html.includes('wrote no output tables'));
  C.cancelCatalog();
});

test('visual fixes: every event kind of the contract has a readable label', async () => {
  const {cleanRoomEventKinds} = await import('../../contracts/src/clean-rooms.mjs');
  const {eventLabel} = await import('../src/pages/clean-rooms.js');
  for (const kind of cleanRoomEventKinds) assert.match(eventLabel(kind), /^[A-Z]/, kind);
  assert.equal(eventLabel('run_started'), 'Run started');
});
