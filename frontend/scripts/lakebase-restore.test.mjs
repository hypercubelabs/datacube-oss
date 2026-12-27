// Datacube Database (DAT-248, CMP-05): Backup & Restore screen. The Restore from history dialog validates the window, converts the local zone to UTC with Z and suggests
// the name; the new branch is born CREATING and the screen accompanies it alone until ACTIVE or FAILED; without Can manage the page only reads.
import test from 'node:test';
import assert from 'node:assert/strict';

await import('./loader/register.mjs');
// The actions import modules that connect setInterval on charging (Tess); without unref the test process does not end.
const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const h = realInterval(...args); h.unref?.(); return h; };
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/lakebase'});
const {examples} = await import('../../contracts/src/lakebase.mjs');
const {S} = await import('../src/core/store.js');
const {lakebaseApi, validBranchName, restoreCheck, restoreAtUtc, restoreName, restoreRange, localInput} = await import('../src/services/lakebase.js');
const {pageLakebase, lbState} = await import('../src/pages/lakebase.js');
const {lakebaseOverlay} = await import('../src/overlays/lakebase.js');
const {LBA, LBI, LBS} = await import('../src/actions/lakebase.js');

globalThis.fetch = async path => path === '/auth/state'
  ? {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)}), headers: {get: () => null}}
  : {ok: false, status: 404, json: async () => ({}), headers: {get: () => null}};
await (await import('../src/real/auth.js')).initializeAuth();
S.ui.route = 'lakebase';
const manage = structuredClone(examples.LakebaseProject);
const use = {...structuredClone(manage), access: {canUse: true, canManage: false}};
const win = {restorableFrom: '2026-11-01T12:00:00Z', restorableTo: '2026-11-08T12:30:45Z', retentionDays: 7};
const prod = examples.LakebaseBranchPage.items.find(b => b.isDefault);
const dev = examples.LakebaseBranchPage.items.find(b => !b.isDefault);
const branch = (name, extra = {}) => ({...structuredClone(dev), id: 'b-' + name, name, parent: 'production', state: 'ACTIVE', message: null, origin: null, ...extra});
const sub = (p, rest = '') => 'projects/' + p.id + rest;
const go = sub => { S.ui.params = {sub}; return pageLakebase({sub}); };
const local = iso => localInput(new Date(iso));

function show(project, items, extra = {}) {
  const u = lbState();
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project, projectStatus: 'ready', menu: null, tables: null, sql: {}, restore: {projectId: project.id, status: 'ready', window: win, error: null, errorStatus: 0}, ...extra});
  u.branches = {projectId: project.id, status: 'ready', items, error: null};
  return u;
}

test('window: full minute limits, local zone, UTC with Z and default name', () => {
  const range = restoreRange(win);
  assert.equal(range.min, local('2026-11-01T12:00:00Z'));
  assert.equal(range.max, local('2026-11-08T12:30:00Z'), 'The maximum is the last whole minute inside the window');
  assert.equal(restoreCheck(range.min, win), '');
  assert.equal(restoreCheck(range.max, win), '');
  assert.equal(restoreCheck(local('2026-11-01T11:59:00Z'), win), 'lakebase.restore.error.before');
  assert.equal(restoreCheck(local('2026-11-08T12:31:00Z'), win), 'lakebase.restore.error.after');
  assert.equal(restoreCheck('', win), 'lakebase.restore.error.required');
  assert.equal(restoreCheck('lixo', win), 'lakebase.restore.error.invalid');
  assert.equal(restoreCheck(range.max, {restorableFrom: null, restorableTo: null, retentionDays: 7}), 'lakebase.restore.error.noWindow');
  assert.equal(restoreAtUtc(local('2026-11-05T10:20:00Z')), '2026-11-05T10:20:00Z');
  assert.match(restoreAtUtc('2026-11-05T10:20'), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
  assert.equal(restoreName('production', '2026-11-05T10:20'), 'production-restore-20261105-1020');
  const long = restoreName('x'.repeat(63), '2026-11-05T10:20');
  assert.equal(long.length, 63);
  assert.equal(validBranchName(long), long);
});

test('dialog: source, date and time with limits, default name, new branch notice and two-step confirmation', () => {
  show(manage, [prod, branch('dev'), branch('rest', {state: 'CREATING'})]);
  const range = restoreRange(win);
  let html = lakebaseOverlay({type: 'lbRestore', step: 'form', values: {source: 'production', at: range.max, name: restoreName('production', range.max)}});
  assert.match(html, /<h2 id="lb-dialog-title">Restore from history<\/h2>/);
  assert.match(html, /<select name="source"[\s\S]*<option value="production" selected>production<\/option>/);
  assert.ok(html.includes('<option value="dev">') && !html.includes('value="rest"'), 'ACTIVE branch only serves as source');
  assert.match(html, new RegExp(`type="datetime-local"[^>]*value="${range.max}" min="${range.min}" max="${range.max}"`));
  assert.match(html, /name="name"[^>]*value="production-restore-\d{8}-\d{4}"/);
  assert.match(html, /creates a new branch with the data of production at that moment\. production is not changed\./);
  assert.match(html, />Continue</);
  html = lakebaseOverlay({type: 'lbRestore', step: 'confirm', values: {source: 'dev', at: range.max, name: 'dev-restore-x'}});
  assert.match(html, /Branch dev-restore-x will be created from dev as it was at /);
  assert.match(html, /Sent to the server as \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z \(UTC\)/);
  assert.match(html, /data-a="lbRestoreBack"/);
  assert.match(html, />Restore</);
});

test('Backup & Restore page: window and button for Can manage; read only without Can manage; 503 shows the motif; menu item enabled', () => {
  show(manage, [prod, branch('dev')]);
  let html = go(sub(manage, '/branches/production/restore'));
  assert.match(html, /<h1>Backup &amp; Restore<\/h1>/);
  assert.match(html, /You can restore to any point from .+ to .+\./);
  assert.match(html, /History is kept for 7 days\./);
  assert.match(html, /data-type="lbRestore"/);
  assert.ok(!/data-type="lbRestore"[^>]*disabled/.test(html));
  assert.match(html, /<a class="lb-nav-item sitem active" href="[^"]*\/branches\/production\/restore" aria-current="page"/);
  show(use, [prod]);
  html = go(sub(use, '/branches/production/restore'));
  assert.ok(!html.includes('lbRestore'), 'without Can manage no button');
  assert.match(html, /You need Can manage to restore from history\./);
  assert.match(html, /You can restore to any point from/);
  show(manage, [prod], {restore: {projectId: manage.id, status: 'error', window: null, error: 'WAL archive is not running', errorStatus: 503}});
  html = go(sub(manage, '/branches/production/restore'));
  assert.match(html, /Restore from history is not available<\/strong> WAL archive is not running/);
  assert.match(html, /data-type="lbRestore"[^>]*disabled/);
});

function fakeServer({finish = 'ACTIVE', polls = 2} = {}) {
  const calls = [];
  const items = [structuredClone(prod), branch('dev')];
  let seen = 0, made = null;
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    const method = init.method || 'GET';
    calls.push({path, method, body: init.body ? JSON.parse(init.body) : null});
    const reply = (status, body) => ({ok: true, status, json: async () => body, headers: {get: () => null}});
    if (method === 'POST' && path.endsWith('/branches')) {
      const req = JSON.parse(init.body);
      made = branch(req.name, {parent: req.parent, state: 'CREATING', origin: 'restore@' + req.at});
      items.push(made);
      return reply(202, structuredClone(made));
    }
    if (path.endsWith('/restore-window')) return reply(200, win);
    if (path.endsWith('/branches')) return reply(200, {items: structuredClone(items)});
    if (made && path.endsWith('/branches/' + made.id)) {
      seen += 1;
      const state = seen > polls ? finish : 'CREATING';
      Object.assign(made, {state, message: state === 'FAILED' ? 'pg_restore: disk full' : null});
      return reply(200, structuredClone(made));
    }
    return reply(200, structuredClone(manage));
  };
  return {calls};
}
const until = async (check, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('tempo esgotado'); await new Promise(r => setTimeout(r, 5)); } };

test('restore: validates the window, confirms in two steps, sends UTC with Z and leads to branch that passes from CREATING to ACTIVE', async () => {
  const srv = fakeServer();
  const u = show(manage, [structuredClone(prod), branch('dev')], {restorePollMs: 5});
  go(sub(manage, '/branches/production/restore'));
  LBA.lbDialog({dataset: {type: 'lbRestore'}});
  const o = S.ui.overlay;
  assert.equal(o.type, 'lbRestore');
  assert.equal(o.values.source, 'production');
  assert.equal(o.values.at, restoreRange(win).max, 'opens at the last moment of the window');
  // moment outside the window: nothing is sent and error appears in the field
  LBI.lbOverlayField({name: 'at', value: local('2026-10-30T10:00:00Z'), matches: () => false});
  await LBS.lbRestoreBranch();
  assert.match(o.atError, /before the start of the restore window/);
  assert.equal(srv.calls.filter(c => c.method === 'POST').length, 0);
  // valid moment: the default name follows; the first step only confirms
  const at = local('2026-11-05T10:20:00Z');
  LBI.lbOverlayField({name: 'at', value: at, matches: () => false});
  assert.equal(o.values.name, restoreName('production', at));
  await LBS.lbRestoreBranch();
  assert.equal(o.step, 'confirm');
  assert.equal(srv.calls.filter(c => c.method === 'POST').length, 0, 'confirmation comes before upload');
  await LBS.lbRestoreBranch();
  const post = srv.calls.find(c => c.method === 'POST');
  assert.deepEqual(post.body, {name: restoreName('production', at), parent: 'production', at: '2026-11-05T10:20:00Z'});
  assert.equal(o.error, null);
  assert.match(location.hash, new RegExp('/branches/' + post.body.name + '$'));
  assert.equal(S.ui.overlay, null, 'dialogue closes');
  // CREATING: Restoring... and the screen rereads the branch itself
  assert.match(go(sub(manage, '/branches/' + post.body.name)), /Restoring…/);
  assert.match(go(sub(manage, '/branches')), /Restoring…/);
  await until(() => u.branches.items.find(b => b.name === post.body.name)?.state === 'ACTIVE');
  const gets = srv.calls.filter(c => c.method === 'GET' && c.path.endsWith('/branches/b-' + post.body.name)).length;
  assert.ok(gets >= 3, 'releu até terminar: ' + gets);
  const html = go(sub(manage, '/branches/' + post.body.name));
  assert.ok(!html.includes('Restoring…'));
  assert.match(html, /Restored from production at /);
  await new Promise(r => setTimeout(r, 40));
  const after = srv.calls.length;
  await new Promise(r => setTimeout(r, 40));
  assert.equal(srv.calls.length, after, 'stopped consulting when you finished');
});

test('restore failure: FAILED shows message and Delete; Failed list', async () => {
  const srv = fakeServer({finish: 'FAILED', polls: 1});
  const u = show(manage, [structuredClone(prod), branch('dev')], {restorePollMs: 5});
  go(sub(manage, '/branches/production/restore'));
  LBA.lbDialog({dataset: {type: 'lbRestore'}});
  await LBS.lbRestoreBranch();
  await LBS.lbRestoreBranch();
  const name = srv.calls.find(c => c.method === 'POST').body.name;
  go(sub(manage, '/branches/' + name));
  await until(() => u.branches.items.find(b => b.name === name)?.state === 'FAILED');
  const html = go(sub(manage, '/branches/' + name));
  assert.match(html, /The restore failed<\/strong> pg_restore: disk full/);
  assert.match(html, /data-a="lbBranchAsk"[^>]*data-type="lbDeleteBranch"[^>]*data-id="b-/);
  assert.match(go(sub(manage, '/branches')), /lb-status off"><i><\/i>Failed/);
  assert.match(go(sub(manage, '/branches/' + name + '/sql-editor')), /The restore failed/);
  LBA.lbBranchAsk({dataset: {id: 'b-' + name, type: 'lbDeleteBranch'}});
  assert.equal(S.ui.overlay?.type, 'lbDeleteBranch');
});

test('API: restore-window, branch and restore stay on contract routes', async () => {
  const srv = fakeServer();
  assert.deepEqual(await lakebaseApi.restoreWindow(manage.id), win);
  await lakebaseApi.branch(manage, {id: 'b-x'});
  await lakebaseApi.restoreBranch(manage, 'novo', 'production', '2026-11-05T10:20:00Z');
  assert.deepEqual(srv.calls.map(c => c.method + ' ' + c.path.replace(manage.id, '{id}')), ['GET /v1/lakebase/projects/{id}/restore-window', 'GET /v1/lakebase/projects/{id}/branches/b-x', 'POST /v1/lakebase/projects/{id}/branches']);
});

test('always current window: enter the section again and open the dialog look for the window again; max follows without deleting the typed', async () => {
  let current = win, hits = 0;
  globalThis.fetch = async path => {
    const reply = body => ({ok: true, status: 200, json: async () => body, headers: {get: () => null}});
    if (path.endsWith('/restore-window')) { hits += 1; return reply(structuredClone(current)); }
    if (path.endsWith('/branches')) return reply({items: [structuredClone(prod), branch('dev')]});
    return reply(structuredClone(manage));
  };
  const u = show(manage, [structuredClone(prod), branch('dev')]);
  const route = 'projects/' + manage.id + '/branches/production/restore';
  S.ui.params = {sub: route}; u.active = false;
  const {loadLakebase, cancelLakebase} = await import('../src/actions/lakebase.js');
  loadLakebase(); await until(() => hits === 1);
  cancelLakebase();                       // exits page
  current = {...win, restorableTo: '2026-11-08T12:35:10Z'};
  loadLakebase(); await until(() => hits === 2);   // returns to the same address
  await until(() => u.restore?.window?.restorableTo === current.restorableTo);
  assert.equal(restoreRange(u.restore.window).max, local('2026-11-08T12:35:00Z'));
  // opens the dialogue: search again and updates the max; the entered instant stays
  current = {...win, restorableTo: '2026-11-08T12:40:20Z'};
  LBA.lbDialog({dataset: {type: 'lbRestore'}});
  const o = S.ui.overlay;
  assert.equal(o.values.at, local('2026-11-08T12:35:00Z'));
  LBI.lbOverlayField({name: 'at', value: local('2026-11-05T10:20:00Z'), matches: () => false});
  await until(() => hits === 3);
  await until(() => restoreRange(u.restore.window).max === local('2026-11-08T12:40:00Z'));
  assert.equal(o.values.at, local('2026-11-05T10:20:00Z'), 'what the person has entered is not deleted');
  assert.match(lakebaseOverlay(o), new RegExp('max="' + local('2026-11-08T12:40:00Z') + '"'));
  cancelLakebase();
});
