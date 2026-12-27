// Search index always in day (DAT-248, round 3): API, when rising after installation update, rebuilds the index once per generation.
// What already existed and was not in the back index; a second climb does not rebuild again; another tenant is not touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rebuildSearchOnce, searchIndexGeneration } from '../../src/search-rebuild.ts';
import { dat100World, A, B, WS } from './dat100-world.ts';

test('rebuildSearchOnce: rebuilds once per generation, per tenant', async () => {
  const w = await dat100World();
  try {
    const notebook = await w.notebook('Reconstruída');
    const indexed = (tenant: string) => w.app.withTenant(tenant, async s => (await s.query('SELECT 1 FROM fundacao.search_index WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4', [tenant, WS, 'notebook', notebook.ref.id])).rowCount);
    const drop = () => w.app.withTenant(A, s => s.query('DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND resource_id=$2', [A, notebook.ref.id]));
    assert.equal(await indexed(A), 1, 'the writer already indexed');
    // Old installation: the item exists, but is not in the index (indexed only after it existed).
    await drop();
    assert.equal(await indexed(A), 0);
    const first = await rebuildSearchOnce(w.app, A, w.catalog);
    assert.ok(first && first.workspaces.includes(WS) && first.workspaces.includes('ws-2'), JSON.stringify(first));
    assert.equal(await indexed(A), 1, 'reconstruction returns item to search');
    const found = await w.call('GET', '/v1/search?q=' + encodeURIComponent('Reconstruída'), undefined, 'ana');
    assert.ok(JSON.stringify(found.json().items).includes(notebook.ref.id), found.body);
    const stored = await w.app.withTenant(A, async s => (await s.query<{ generation: number }>('SELECT generation FROM fundacao.search_index_generations WHERE tenant_id=$1', [A])).rows);
    assert.deepEqual(stored, [{ generation: searchIndexGeneration }]);
    // Second climb in the same generation: nothing is rebuilt.
    await drop();
    assert.equal(await rebuildSearchOnce(w.app, A, w.catalog), null);
    assert.equal(await indexed(A), 0, 'once per generation');
    // New generation in code: rebuilds again.
    assert.ok(await rebuildSearchOnce(w.app, A, w.catalog, searchIndexGeneration + 1));
    assert.equal(await indexed(A), 1);
    // Another tenant: His generation is his, and the reconstruction of A records nothing in B.
    assert.deepEqual(await w.app.withTenant(B, async s => (await s.query('SELECT tenant_id FROM fundacao.search_index_generations')).rows), []);
    // Two climbs at the same time: one rebuilds, the other waits for the lock and does nothing.
    const both = await Promise.all([rebuildSearchOnce(w.app, B, w.catalog), rebuildSearchOnce(w.app, B, w.catalog)]);
    assert.equal(both.filter(Boolean).length, 1);
  } finally { await w.close(); }
});
