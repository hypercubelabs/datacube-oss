// Focal check: Workspace sidebar. The Workspace root order (Users, Repos, Shared) shared by the tree and the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import {withRepos} from '../src/components/workspace-order.js';
test('the Workspace root lists Users, Repos (disabled) and Shared in that order', () => {
  const rows = withRepos([{id: 'a', role: 'shared'}, {id: 'b', role: 'users'}], {role: 'root'});
  assert.deepEqual(rows.map(row => row.role || row.virtual), ['users', 'repos', 'shared']);
  assert.equal(rows[1].disabled, true);
  assert.deepEqual(withRepos([{id: 'x'}], {role: 'home'}).map(row => row.id), ['x']);
});
// Trash of queries and dashboards: Move to Trash goes to the asset route (a folder keeps its own), and Trash lists the right type for each kind.
test('Move to Trash posts to the asset route and Trash shows Query and Dashboard types', async () => {
  const {workspaceApi} = await import('../src/services/workspace-api.js');
  const calls = [];
  const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: 'r2'});
  const trashPage = {items: [
    {resource: ref('query', 'q1'), kind: 'query', name: 'q1', path: '/Users/a@x', ownerSubjectId: 'a', deletedAt: '2026-10-23T12:00:00Z', contains: 1},
    {resource: ref('app', 'd1'), kind: 'app', appKind: 'dashboard', name: 'Painel', path: '/Users/a@x', ownerSubjectId: 'a', deletedAt: '2026-10-23T12:01:00Z', contains: 1},
    {resource: ref('notebook', 'n1'), kind: 'notebook', name: 'Analise', path: '/Users/a@x', ownerSubjectId: 'a', deletedAt: '2026-10-23T12:03:00Z', contains: 1},
    {resource: ref('folder', 'f1'), kind: 'folder', name: 'Pasta', path: '/Users/a@x', ownerSubjectId: 'a', deletedAt: '2026-10-23T12:02:00Z', contains: 3},
  ], nextCursor: null};
  globalThis.window = globalThis.window || {dispatchEvent() {}};
  globalThis.document = globalThis.document || {cookie: ''};
  globalThis.fetch = async (path, init) => {
    if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    calls.push({path, method: init.method, key: init.headers['Idempotency-Key'] ?? null, etag: init.headers['If-Match'] ?? null});
    const body = path.startsWith('/v1/trash') ? trashPage : null;
    return {ok: true, status: body ? 200 : 204, json: async () => body, headers: {get: () => null}};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  await workspaceApi.trashItem('q1');
  assert.deepEqual([calls[0].path, calls[0].method, typeof calls[0].key], ['/v1/assets/q1/trash', 'POST', 'string']);
  await workspaceApi.trashItem({id: 'n1', revision: 4});
  assert.deepEqual([calls[1].path, calls[1].method, calls[1].etag], ['/v1/assets/n1/trash', 'POST', '"4"']);
  const rows = await workspaceApi.trash();
  assert.deepEqual(rows.map(row => [row.type, row.kind, row.appKind]), [['Query', 'query', null], ['Dashboard', 'app', 'dashboard'], ['Notebook', 'notebook', null], ['Folder', 'folder', null]]);
});
// DAT-248 (WSP): Create › Visual data prep and MLflow experiment, Sort / More actions / Tree panel view SQL Editor,
// favorite, tags and Share of Workspace types and opening of Workshop and Quiver apps (screen proof with minimum DOM).
test('Workspace: items connected to the server on DAT-248 (WSP)', async () => {
  const {spawnSync} = await import('node:child_process');
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./workspace-items-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
test('query tags go to your own query and app bookmarks open in Workshop and Quiver', async () => {
  const {queryTagsBody, TAG_KINDS} = await import('../src/services/tags-api.js');
  for (const kind of ['file', 'alert', 'tess_agent', 'query']) assert.ok(TAG_KINDS.includes(kind), kind);
  assert.deepEqual(queryTagsBody([{key: 'acervo'}, {key: 'tema', value: 'fotografia'}]), {tags: ['acervo', 'tema:fotografia']});
  const {destination, row} = await import('../src/services/activity-api.js');
  const item = (kind, id) => ({resource: {tenantId: 't', workspaceId: 'w', kind: 'app', id, version: 'current'}, kind, title: id, name: id, path: null, favorite: true, at: '2026-11-02T10:00:00.000Z'});
  assert.equal(destination(item('app', 'm1')), '#/workshop?mode=app&id=m1');
  assert.equal(destination(item('analysis', 'a1')), '#/quiver?open=a1');
  assert.deepEqual([row(item('app', 'm1')).resource.type, row(item('analysis', 'a1')).resource.type], ['Application', 'Analysis']);
});
