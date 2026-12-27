// DAT-248 (SRH-02, GOV-01): models registered in global search and Discover, by the same metric views index. Owner indexes when creating, changing,
// sending to Trash and restoring; the model port checks, at the time of search, the readable schema and the rule of the model, such as GET.
// Discover (domain, Certified and local) read the tags and schema of the model itself. The index reconstruction returns the live models.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rebuildSearchWorkspace } from '../../src/search-rebuild.ts';
import { dat100World, A, B, WS } from './dat100-world.ts';

const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

type Found = { kind: string; title: string; path?: string | null; resource: { id: string; kind: string } };

test('search: registered model with its own type, only for those who read the schema, out of the index in Trash and with Discover filters', async () => {
  const w = await dat100World();
  const search = async (query: string, who = 'ana', tenant = A) => {
    const r = await w.call('GET', '/v1/search?' + query, undefined, who, {}, tenant);
    assert.equal(r.statusCode, 200, r.body);
    return r.json().items as Found[];
  };
  const command = async (id: string, revision: number, body: unknown) => {
    const r = await w.call('POST', `/v1/registered-models/${id}/commands`, body, 'ana', { 'if-match': `"${revision}"` });
    assert.equal(r.statusCode, 200, r.body);
    return r.json() as { revision: number };
  };
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'r5b' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/r5b/schemas', { name: 'ml' })).statusCode, 201);
    let r = await w.call('POST', '/v1/registered-models', { registry: 'catalog', name: 'r5b.ml.vazao_rio' });
    assert.equal(r.statusCode, 201, r.body);
    const id = r.json().ref.id as string;

    // Create index: model, title and location type; another type does not bring the template.
    let found = await search('q=vazao&mode=prefix&types=model');
    assert.deepEqual(found.map(i => [i.kind, i.title, i.resource.kind, i.resource.id]), [['model', 'vazao_rio', 'model', id]]);
    assert.ok(!(await search('q=vazao&mode=prefix&types=table')).some(i => i.resource.id === id), 'other filter does not bring the model');
    assert.ok((await search('q=vazao&mode=prefix')).some(i => i.resource.id === id), 'without type filter the model appears');
    // Those who do not read schema do not find (the GET also answers 404); another tenant does not.
    assert.equal((await w.call('GET', `/v1/registered-models/${id}`, undefined, 'bob')).statusCode, 404);
    assert.deepEqual(await search('q=vazao&mode=prefix&types=model', 'bob'), []);
    assert.deepEqual(await search('q=vazao&mode=prefix&types=model', 'ana', B), [], 'another tenant doesn\'t think');

    // Rename refresh the index; model tags respond to Discover filters.
    let revision = (await command(id, 1, { op: 'update', name: 'vazao_previsao', tags: [{ key: 'domain', value: 'Water' }] })).revision;
    assert.deepEqual((await search('q=previsao&mode=prefix&types=model')).map(i => i.title), ['vazao_previsao']);
    assert.deepEqual(await search('q=rio&mode=prefix&types=model'), []);
    assert.deepEqual((await search('types=model&domain=Water')).map(i => i.resource.id), [id], 'domain by template domain tag');
    assert.deepEqual(await search('types=model&domain=Energy'), []);
    assert.deepEqual((await search('types=model&location=r5b.ml')).map(i => i.resource.id), [id], 'location by model schema');
    assert.deepEqual(await search('types=model&location=workspace'), []);
    assert.deepEqual(await search('types=model&certification=certified'), [], 'without the certification tag');

    // Certified by the system.certification_status system tag of the model itself: Discover's Certified filter brings the model.
    await w.app.withTenant(A, s => s.query(`UPDATE tess.registered_models SET tags=tags||'[{"key":"system.certification_status","value":"certified"}]'::jsonb WHERE tenant_id=$1 AND model_id=$2`, [A, id]));
    assert.deepEqual((await search('types=model&certification=certified')).map(i => i.resource.id), [id]);
    assert.deepEqual(await search('types=model&certification=deprecated'), []);

    // Trash takes it out of the index; restore returns.
    revision = (await command(id, revision, { op: 'trash' })).revision;
    assert.deepEqual(await search('q=vazao&mode=prefix&types=model'), []);
    assert.equal((await w.app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind='model'", [A]))).rowCount, 0, 'Trash exits index');
    revision = (await command(id, revision, { op: 'restore' })).revision;
    assert.deepEqual((await search('q=vazao&mode=prefix&types=model')).map(i => i.resource.id), [id]);

    // The index reconstruction returns the live model (what existed before the indexer enters this way).
    await w.app.withTenant(A, async s => {
      assert.equal((await s.query("DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind='model'", [A])).rowCount, 1);
      assert.equal((await rebuildSearchWorkspace(s, WS, w.catalog)).models, 1);
    });
    assert.deepEqual((await search('q=vazao&mode=prefix&types=model')).map(i => i.resource.id), [id]);

    // Rename schema takes the model together and the location of the index changes.
    r = await w.call('PUT', '/v1/catalogs/r5b/schemas/ml', { name: 'ml2' }, 'ana', { 'if-match': '"1"' });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual((await search('types=model&location=r5b.ml2')).map(i => i.resource.id), [id]);
    assert.deepEqual(await search('types=model&location=r5b.ml'), []);
    assert.equal((await w.app.withTenant(A, s => s.query("SELECT resource_path FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind='model'", [A]))).rows[0]?.resource_path, 'r5b.ml2', 'the site of the index follows schema');
  } finally { await w.close(); }
});
