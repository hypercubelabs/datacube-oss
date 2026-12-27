// DAT-248 (SRH-03): Each type that Datacube has and appears in the Recents of the reference saves the opening with the right
// type, and the Type filter returns only that type. Folder, visual preparation, Workshop module, Quiver analysis, panel and intake pipeline
// (connector) enter here; those who do not read the item receive 404 equal to the nonexistent.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
before(async () => {
  process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
  w = await dat100World();
  await w.app.withTenant(A, async s => {
    const admin = adminContext(A, WS);
    await publishPolicy(s, admin, { workspaceId: WS, policyId: 'dat248-pipeline', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'pipeline' }, operations: ['create', 'read', 'write', 'execute'], allowedColumns: ['id'] });
    await w.catalog.ensureDefaultNamespaces(s, WS, { principal: admin.actor, requestId: 'dat248' });
  });
});
after(async () => { await w?.close(); if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });
const ref = (kind: string, id: string) => ({ tenantId: A, workspaceId: WS, kind, id, version: 'current' });
const home = ref('folder', '');

async function app(name: string, kind: 'dashboard' | 'operational' | 'analysis') {
  const created = await w.call('POST', '/v1/assets', { name, kind: 'app', parent: { ...home, id: w.home }, classification: 'internal' });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().ref.id as string;
  await w.db.admin.query('INSERT INTO aplicacoes.applications(tenant_id,workspace_id,app_id,revision,draft) VALUES($1,$2,$3,1,$4)', [A, WS, id, JSON.stringify({ kind, title: name })]);
  return id;
}

test('Recents: folder, visual preparation, module, analysis, panel and connector record the right type and filter separates', async () => {
  const folder = await w.call('POST', '/v1/folders', { parent: { ...home, id: w.home }, name: 'Pasta dos recentes' });
  assert.equal(folder.statusCode, 201, folder.body);
  const prep = await w.call('POST', '/v1/visual-preparations', { name: 'Limpeza recente', document: { nodes: [{ id: 's', type: 'source', name: 'Source', config: { sample: 'local-sample' }, position: { x: 0, y: 0 } }, { id: 'o', type: 'output', name: 'Output', config: { destination: 'workspace.default.recente_limpo' }, position: { x: 260, y: 0 } }], edges: [{ id: 'e', source: 's', target: 'o' }] } });
  assert.equal(prep.statusCode, 201, prep.body);
  assert.equal((await w.call('POST', '/v1/catalogs', { name: 'dat248r' })).statusCode, 201);
  assert.equal((await w.call('POST', '/v1/catalogs/dat248r/schemas', { name: 'public' })).statusCode, 201);
  const connector = await w.call('POST', '/v1/connectors', { name: 'Entrada recente', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] }, destination: { catalog: 'dat248r', schema: 'public', table: 'entrada' } });
  assert.equal(connector.statusCode, 201, connector.body);
  const module = await app('Módulo recente', 'operational'), analysis = await app('Análise recente', 'analysis'), dashboard = await app('Painel recente', 'dashboard');
  const items: Array<[string, string, string]> = [
    ['folder', folder.json().ref.id, 'folder'], ['pipeline', prep.json().id, 'visual_preparation'], ['connector', connector.json().ref.id, 'connector'],
    ['app', module, 'app'], ['app', analysis, 'analysis'], ['app', dashboard, 'dashboard'],
  ];
  for (const [resource, id, kind] of items) {
    const opened = await w.call('POST', '/v1/recents', { resource: ref(resource, id) });
    assert.equal(opened.statusCode, 201, `${kind}: ${opened.body}`);
    assert.equal(opened.json().kind, kind);
    assert.equal((await w.call('POST', '/v1/recents', { resource: ref(resource, id) }, 'bob')).statusCode, 404, `${kind} without reading`);
  }
  // Type filter is valid over the type of item: each type returns only the resource itself.
  for (const [, id, kind] of items) assert.deepEqual((await w.call('GET', `/v1/recents?kind=${kind}`)).json().items.map((item: { resource: { id: string } }) => item.resource.id), [id], kind);
  assert.deepEqual((await w.call('GET', '/v1/recents?kind=folder&kind=connector')).json().items.map((item: { kind: string }) => item.kind).sort(), ['connector', 'folder']);
  assert.deepEqual((await w.call('GET', '/v1/recents', undefined, 'bob')).json().items, []);
});
