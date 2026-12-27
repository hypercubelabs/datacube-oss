// DAT-248 (SRH-02, SRH-03): New Search and Recent types, always read by the owner.
// Search: the visual preparation (pipeline marked by the owner) appears as "visual-prep" and the Pipelines filter does not mix it; function of the Catalog by the index.
// Recents: MLflow experiment, registered model and function enter the list and Type filter; those who do not read the item receive 404 equal to nonexistent.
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
type Found = { kind: string; resource: { id: string; kind: string } };
const search = async (query: string, who = 'ana') => {
  const found = await w.call('GET', '/v1/search?' + query, undefined, who);
  assert.equal(found.statusCode, 200, found.body);
  return found.json().items as Found[];
};

test('Search: visual preparation with its own type, separated from Pipelines, and invisible to those who do not read', async () => {
  const doc = { name: 'Limpeza do acervo', document: { nodes: [{ id: 's', type: 'source', name: 'Source', config: { sample: 'local-sample' }, position: { x: 0, y: 0 } }, { id: 'o', type: 'output', name: 'Output', config: { destination: 'workspace.default.acervo_limpo' }, position: { x: 260, y: 0 } }], edges: [{ id: 'e', source: 's', target: 'o' }] } };
  const saved = await w.call('POST', '/v1/visual-preparations', doc);
  assert.equal(saved.statusCode, 201, saved.body);
  const id = saved.json().id as string;
  const all = await search('q=Limpeza&mode=prefix');
  assert.deepEqual(all.filter(item => item.resource.id === id).map(item => [item.kind, item.resource.kind]), [['visual-prep', 'pipeline']]);
  assert.ok((await search('q=Limpeza&mode=prefix&types=visual-prep')).some(item => item.resource.id === id));
  assert.ok(!(await search('q=Limpeza&mode=prefix&types=pipeline')).some(item => item.resource.id === id), 'Pipelines filter does not bring visual preparation');
  assert.ok(!(await search('q=Limpeza&mode=prefix', 'bob')).some(item => item.resource.id === id), 'without reading, the visual preparation does not appear');
});

test('Recents: experiment, registered model and function, with Type filter and 404 for those who do not read', async () => {
  const experiment = await w.call('POST', '/v1/tracking/experiments', { name: 'Vazao do rio' });
  assert.equal(experiment.statusCode, 201, experiment.body);
  assert.equal((await w.call('POST', '/v1/catalogs', { name: 'dat248c' })).statusCode, 201);
  assert.equal((await w.call('POST', '/v1/catalogs/dat248c/schemas', { name: 's' })).statusCode, 201);
  // DAT-248 (E6-23): the model lives in Catalog.
  const model = await w.call('POST', '/v1/registered-models', { registry: 'catalog', name: 'dat248c.s.vazao' });
  assert.equal(model.statusCode, 201, model.body);
  // CREATE FUNCTION is of administration (as in dat102-governance); the one who opens the function is who reads it.
  const fn = await w.call('PUT', '/v1/functions/dat248c/s/soma', { parameters: [{ name: 'v', type: 'string' }], returnType: 'string', language: 'sql', body: "concat('x',v)", comment: 'soma um' }, 'admin');
  assert.equal(fn.statusCode, 201, fn.body);
  const items: Array<[string, string, string, string]> = [['experiment', experiment.json().ref.id, 'Vazao do rio', 'ana'], ['model', model.json().ref.id, 'vazao', 'ana'], ['function', 'dat248c.s.soma', 'soma', 'admin']];
  for (const [kind, id, name, who] of items) {
    const opened = await w.call('POST', '/v1/recents', { resource: ref(kind, id) }, who);
    assert.equal(opened.statusCode, 201, opened.body);
    assert.equal(opened.json().kind, kind);
    assert.equal(opened.json().name, name);
    // No reading: 404 when registering the opening and the bookmark, equal to the nonexistent.
    assert.equal((await w.call('POST', '/v1/recents', { resource: ref(kind, id) }, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', `/v1/favorites/${kind}/${id}`, undefined, 'bob')).statusCode, 404);
  }
  assert.equal((await w.call('GET', '/v1/recents?kind=function', undefined, 'admin')).json().items[0].path, 'dat248c.s');
  for (const [kind, id, , who] of items) assert.deepEqual((await w.call('GET', `/v1/recents?kind=${kind}`, undefined, who)).json().items.map((item: { resource: { id: string } }) => item.resource.id), [id]);
  const favorite = await w.call('PUT', `/v1/favorites/model/${items[1]![1]}`);
  assert.equal(favorite.statusCode, 200, favorite.body);
  assert.equal(favorite.json().kind, 'model');
  assert.deepEqual((await w.call('GET', '/v1/recents', undefined, 'bob')).json().items, []);
  // Search › Functions: The index reconstructed by the Catalog (rebuildSearchIndex) has the function again, read by the rule of the Catalog.
  await w.app.withTenant(A, async s => {
    assert.equal((await s.query("DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind='function'", [A])).rowCount, 1);
    await w.catalog.rebuildSearchIndex(s, WS);
  });
  const functions = await search('q=soma&mode=prefix&types=function', 'admin');
  assert.deepEqual(functions.map(item => [item.kind, item.resource.id]), [['function', 'dat248c.s.soma']]);
  assert.deepEqual(await search('q=soma&mode=prefix&types=function', 'bob'), []);
  assert.equal((await w.call('POST', '/v1/recents', { resource: ref('experiment', 'inexistente') })).statusCode, 404);
});
