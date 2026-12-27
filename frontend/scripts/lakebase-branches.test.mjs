// Datacube Database (DAT-248, CMP-05, slice 5): Branch screen. Branches Page for Can manage and Can use, selecter in the side menu,
// Monitoring and Data API off the production, SQL body with branch, Tables with ?branch= and Preview without editing.
import test from 'node:test';
import assert from 'node:assert/strict';

await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/lakebase'});
const {examples} = await import('../../contracts/src/lakebase.mjs');
const {lakebaseApi, validBranchName} = await import('../src/services/lakebase.js');
const {pageLakebase, lbState} = await import('../src/pages/lakebase.js');
const {lakebaseOverlay} = await import('../src/overlays/lakebase.js');

const manage = structuredClone(examples.LakebaseProject);
const use = {...structuredClone(manage), access: {canUse: true, canManage: false}};
const items = structuredClone(examples.LakebaseBranchPage.items);
const dev = items.find(b => !b.isDefault);
const base = 'projects/' + manage.id + '/branches';

function show(project, extra = {}) {
  const u = lbState();
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project, projectStatus: 'ready', menu: null, preview: null, tables: null, sql: {}, ...extra});
  u.branches = {projectId: project.id, status: 'ready', items, error: null};
  return u;
}

test('branch name: lowercase, digits and hyphen, 1 to 63', () => {
  for (const bad of ['', 'Dev', 'meu branch', 'a_b', 'x'.repeat(64)]) assert.throws(() => validBranchName(bad), Error, bad);
  assert.equal(validBranchName(' dev-2 '), 'dev-2');
});

test('Branches: Can manage creates and opens the line menu; Can use only reads; production without menu', () => {
  show(manage);
  let html = pageLakebase({sub: base});
  assert.match(html, /data-type="lbCreateBranch"/);
  assert.match(html, />Create branch</);
  assert.match(html, /<th>Parent<\/th>/);
  assert.match(html, /class="lb-badge">Default</);
  assert.equal((html.match(/data-a="lbBranchMenu"/g) || []).length, 1, 'only dev has menu, production does not');
  assert.ok(!/data-a="lbBranchMenu"[^>]*disabled/.test(html));
  show(use);
  html = pageLakebase({sub: base});
  assert.ok(!html.includes('lbCreateBranch'), 'Can use does not see Create branch');
  assert.match(html, /data-a="lbBranchMenu"[^>]*disabled[^>]*title="You need Can manage/);
});

test('modals: Create branch with hint, parent select and warning; Reset and Delete confirm', () => {
  let html = lakebaseOverlay({type: 'lbCreateBranch', values: {name: ''}});
  assert.match(html, /data-submit="lbCreateBranch"/);
  assert.match(html, /Lowercase letters, numbers, and hyphens, from 1 to 63 characters/);
  assert.match(html, /<select name="parent"[^>]*aria-label="Parent branch"[\s\S]*<option value="production" selected>production<\/option>/);
  assert.match(html, /Open connections to the parent branch are closed for a moment while the copy is made\./);
  html = lakebaseOverlay({type: 'lbResetBranch', branchName: 'dev', parentName: 'staging', values: {}});
  assert.match(html, /replaced with the current data of its parent, staging/);
  html = lakebaseOverlay({type: 'lbDeleteBranch', branchName: 'dev', values: {confirm: ''}});
  assert.match(html, /class="lb-btn danger" disabled/);
  html = lakebaseOverlay({type: 'lbDeleteBranch', branchName: 'dev', values: {confirm: 'dev'}});
  assert.ok(!/class="lb-btn danger" disabled/.test(html));
});

test('branch selector lists branches and Monitoring and Data API are turned off outside the production', () => {
  show(manage, {menu: {type: 'branch'}});
  let html = pageLakebase({sub: `${base}/${dev.name}`});
  assert.match(html, /role="listbox" aria-label="Branches"/);
  assert.equal((html.match(/data-a="lbBranchPick"/g) || []).length, 2);
  assert.match(html, /aria-selected="true" class="lb-pop-item on" data-a="lbBranchPick" data-id="dev"/);
  const off = [...html.matchAll(/<span class="lb-nav-item off"[^>]*title="([^"]*)"[^>]*>[\s\S]*?<span>([^<]*)<\/span>/g)].map(m => [m[2], m[1]]);
  assert.deepEqual(off.filter(([label]) => ['Monitoring', 'Data API'].includes(label)), [['Monitoring', 'Available on the production branch only.'], ['Data API', 'Available on the production branch only.']]);
  assert.match(html, /dev/);
  html = pageLakebase({sub: `${base}/${dev.name}/monitoring`});
  assert.match(html, /Available on the production branch only\./);
  show(manage);
  html = pageLakebase({sub: `${base}/production`});
  assert.match(html, /href="#\/lakebase\/projects\/[^"]+\/branches\/production\/monitoring"/);
  assert.match(html, /href="#\/lakebase\/projects\/[^"]+\/branches\/production\/data-api"/);
});

test('real routes: SQL and Connect send branch; Tables uses ?branch=; production does not command; create takes If-Match from project', async () => {
  const calls = [];
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    calls.push({path, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, etag: init.headers?.['If-Match'] ?? null, key: init.headers?.['Idempotency-Key'] ?? null});
    const answer = path.endsWith('/statements') ? examples.LakebaseStatementResult : path.endsWith('/credentials') ? examples.LakebaseCredential : path.includes('/tables') ? examples.LakebaseTablePage : path.endsWith('/branches') && (init.method ?? 'GET') === 'GET' ? examples.LakebaseBranchPage : dev;
    return {ok: true, status: init.method === 'POST' && path.endsWith('/branches') ? 201 : 200, json: async () => answer, headers: {get: () => null}};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  await lakebaseApi.run(manage, 'SELECT 1', 'dev');
  assert.deepEqual(calls.at(-1).body, {sql: 'SELECT 1', branch: 'dev'});
  await lakebaseApi.run(manage, 'SELECT 1', 'production');
  assert.deepEqual(calls.at(-1).body, {sql: 'SELECT 1'});
  await lakebaseApi.run(manage, 'SELECT 1');
  assert.deepEqual(calls.at(-1).body, {sql: 'SELECT 1'});
  await lakebaseApi.credential(manage, 'dev');
  assert.deepEqual(calls.at(-1).body, {role: 'oauth', branch: 'dev'});
  await lakebaseApi.tables(manage.id, undefined, 'dev');
  assert.equal(calls.at(-1).path, `/v1/lakebase/projects/${manage.id}/tables?branch=dev`);
  await lakebaseApi.tables(manage.id, undefined, 'production');
  assert.equal(calls.at(-1).path, `/v1/lakebase/projects/${manage.id}/tables`);
  const page = await lakebaseApi.branches(manage.id);
  assert.equal(page.items.length, 2);
  await lakebaseApi.createBranch(manage, 'dev', 'staging');
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).body, calls.at(-1).etag, typeof calls.at(-1).key], [`/v1/lakebase/projects/${manage.id}/branches`, 'POST', {name: 'dev', parent: 'staging'}, '"1"', 'string']);
  await lakebaseApi.resetBranch(manage, dev);
  assert.deepEqual([calls.at(-1).path.endsWith(`/branches/${dev.id}/reset`), calls.at(-1).etag, typeof calls.at(-1).key], [true, '"' + dev.revision + '"', 'string']);
  await lakebaseApi.removeBranch(manage, dev);
  assert.deepEqual([calls.at(-1).method, calls.at(-1).etag], ['DELETE', '"' + dev.revision + '"']);
  await lakebaseApi.setBranchCompute(manage, dev, 'SUSPENDED');
  assert.ok(calls.at(-1).path.endsWith(`/branches/${dev.id}/suspend`));
  await assert.rejects(lakebaseApi.createBranch(manage, 'Dev'));
});

test('Tables outside the production: Preview without editing and with note; SQL with own draft by branch', () => {
  const item = {schema: 'public', name: 'pedidos', kind: 'table', columnCount: 1, columnsTruncated: false, primaryKey: ['id'], columns: [{name: 'id', dataType: 'integer', position: 1, notNull: true}]};
  const u = show(manage, {tableSelected: 'public/pedidos'});
  u.tables = {projectId: manage.id, branch: dev.name, status: 'ready', error: null, data: {database: dev.database, role: 'r', observedAt: '2026-11-02T12:00:00Z', items: [item], truncated: false}};
  u.preview = {key: `${manage.id}/${dev.name}/public/pedidos`, status: 'ready', error: null, schema: 'public', name: 'pedidos', result: {command: 'SELECT', rowCount: 1, columns: [{name: 'id', type: 'int4'}], rows: [['7']], truncated: false}};
  const html = pageLakebase({sub: `${base}/${dev.name}/tables`});
  assert.match(html, /Editing rows is available on the production branch\./);
  assert.ok(!html.includes('data-dbl="lbCellEdit"') && !html.includes('lbRowDelete'));
  assert.match(html, /data-a="lbAddRow"[^>]*disabled/);
  u.sql = {[`${manage.id}/${dev.name}`]: {value: 'SELECT 42 -- do dev'}, [`${manage.id}/production`]: {value: 'SELECT 1 -- do production'}};
  assert.match(pageLakebase({sub: `${base}/${dev.name}/sql-editor`}), /SELECT 42 -- do dev/);
  assert.match(pageLakebase({sub: `${base}/production/sql-editor`}), /SELECT 1 -- do production/);
});

test('project list shows the number of server branches', () => {
  show(manage);
  lbState().data.items = [{...manage, branchCount: 3}];
  assert.match(pageLakebase({sub: ''}), /<td>3<\/td>/);
});

test('breadcrumb ends on the last item, without separator remaining', () => {
  for (const sub of [base, `${base}/production`, `${base}/${dev.name}`]) {
    show(manage);
    const nav = pageLakebase({sub}).match(/<nav class="lb-crumbs"[\s\S]*?<\/nav>/)[0];
    const seps = (nav.match(/class="lb-crumb-sep"/g) || []).length, items = (nav.match(/<(?:a href="[^"]*"|span)>/g) || []).length;
    assert.ok(items >= 2);
    assert.equal(seps, items - 1, 'a separator between each pair of items and none after the last');
    assert.doesNotMatch(nav, /class="lb-crumb-sep">(?:(?!<\/span>)[\s\S])*<\/span><\/nav>/);
  }
});
