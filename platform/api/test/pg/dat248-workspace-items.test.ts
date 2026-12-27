// DAT-248 (WSP-10, WSP-11): Workspace items that didn't have any bookmarks or tags yet.
// App favor that is not panel (C Workshop module and Quiver analysis) and file tags by common route /v1/tags/{kind}/{id};
// those who do not read the item receive 404 equal to nonexistent.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());

async function app(name: string, kind: 'dashboard' | 'operational' | 'analysis') {
  const created = await w.call('POST', '/v1/assets', { name, kind: 'app', parent: { tenantId: A, workspaceId: WS, kind: 'folder', id: w.home, version: 'current' }, classification: 'internal' });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().ref.id as string;
  // Owner Document Applications: Only the app type matters here.
  await w.db.admin.query('INSERT INTO aplicacoes.applications(tenant_id,workspace_id,app_id,revision,draft) VALUES($1,$2,$3,1,$4)', [A, WS, id, JSON.stringify({ kind, title: name })]);
  return id;
}

test('favorite Workshop module and Quiver analysis: own type, filter by described type and 404 for those who do not read', async () => {
  const module = await app('Módulo de empréstimos', 'operational'), analysis = await app('Análise do acervo', 'analysis'), dashboard = await app('Painel', 'dashboard');
  for (const id of [module, analysis, dashboard]) assert.equal((await w.call('PUT', `/v1/favorites/app/${id}`)).statusCode, 200);
  const all = (await w.call('GET', '/v1/favorites')).json().items as Array<{ resource: { id: string }; kind: string }>;
  const kindOf = new Map(all.map(item => [item.resource.id, item.kind]));
  assert.equal(kindOf.get(module), 'app');
  assert.equal(kindOf.get(analysis), 'analysis');
  assert.equal(kindOf.get(dashboard), 'dashboard');
  // The Type filter is valid over the type of the item, not only about the feature type (the three are "app" in the database).
  assert.deepEqual((await w.call('GET', '/v1/favorites?kind=dashboard')).json().items.map((item: { resource: { id: string } }) => item.resource.id), [dashboard]);
  assert.deepEqual((await w.call('GET', '/v1/favorites?kind=app')).json().items.map((item: { resource: { id: string } }) => item.resource.id), [module]);
  assert.deepEqual((await w.call('GET', '/v1/favorites?kind=analysis')).json().items.map((item: { resource: { id: string } }) => item.resource.id), [analysis]);
  const opened = await w.call('POST', '/v1/recents', { resource: { tenantId: A, workspaceId: WS, kind: 'app', id: module, version: 'current' } });
  assert.equal(opened.statusCode, 201, opened.body);
  assert.equal(opened.json().kind, 'app');
  // No reading: 404 to the bookmark and when registering the opening.
  assert.equal((await w.call('PUT', `/v1/favorites/app/${module}`, undefined, 'bob')).statusCode, 404);
  assert.equal((await w.call('POST', '/v1/recents', { resource: { tenantId: A, workspaceId: WS, kind: 'app', id: analysis, version: 'current' } }, 'bob')).statusCode, 404);
});

test('Workspace file tags by common route, with If-Match, and 404 for those who do not read', async () => {
  const file = await w.call('POST', '/v1/files', { name: 'Notas.md', parentId: w.home, content: '# Notas' });
  assert.equal(file.statusCode, 201, file.body);
  const id = file.json().ref.id as string;
  const read = await w.call('GET', `/v1/tags/file/${id}`);
  assert.equal(read.statusCode, 200, read.body);
  assert.deepEqual(read.json().tags, []);
  const saved = await w.call('PUT', `/v1/tags/file/${id}`, { tags: [{ key: 'acervo', value: 'fotografia' }, { key: 'revisado' }] }, 'ana', { 'if-match': `"${read.json().revision}"` });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual((await w.call('GET', `/v1/tags/file/${id}`)).json().tags.map((tag: { key: string; value?: string }) => [tag.key, tag.value ?? null]), [['acervo', 'fotografia'], ['revisado', null]]);
  assert.equal((await w.call('GET', `/v1/tags/file/${id}`, undefined, 'bob')).statusCode, 404);
  assert.equal((await w.call('PUT', `/v1/tags/file/${id}`, { tags: [] }, 'bob', { 'if-match': '"2"' })).statusCode, 404);
  assert.equal((await w.call('GET', '/v1/tags/file/inexistente')).statusCode, 404);
});
