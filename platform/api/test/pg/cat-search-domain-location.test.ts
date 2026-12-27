// DAT-248 (CAT-18): Add filter › Domain and Location of Catalog by search. Domain uses the domain tag (Discover rule); Location is the catalog
// or catalog.schema that contains the object. Filters are only worth what a person can read and enter the cursor link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { identityOf } from '@datacube/runs/pg-world';
import { dat100World, A, B, WS } from './dat100-world.ts';

test('search: domain and location filters of Catalog, with permission and isolation (DAT-248 CAT-18)', async () => {
  const w = await dat100World(), who = identityOf(A, 'ana', { groups: [] }), ctx = { requestId: 'cat18' };
  try {
    const tables: Record<string, string> = {};
    for (const [catalog, schema] of [['loc_a', 'data'], ['loc_a', 'raw'], ['loc_b', 'data']] as const) {
      if (!tables[catalog]) { assert.equal((await w.call('POST', '/v1/catalogs', { name: catalog })).statusCode, 201); tables[catalog] = catalog; }
      assert.equal((await w.call('POST', `/v1/catalogs/${catalog}/schemas`, { name: schema })).statusCode, 201);
    }
    // alpha: domain=ops; beta: domain:finance key; gamma (other catalog): domain=finance; delta: no domain.
    for (const [catalog, schema, name, tags] of [['loc_a', 'data', 'alpha', [{ key: 'domain', value: 'ops' }]], ['loc_a', 'data', 'beta', [{ key: 'domain:finance' }]], ['loc_b', 'data', 'gamma', [{ key: 'domain', value: 'finance' }]], ['loc_a', 'raw', 'delta', [{ key: 'reviewed' }]]] as const) {
      const created = await w.call('POST', '/v1/assets', { kind: 'dataset', name: 'CAT18 ' + name, parent: null, classification: 'internal' }); assert.equal(created.statusCode, 201, created.body);
      const id = created.json().ref.id;
      unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, who, { commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'cat18-' + name, metadataDigest: digest('meta'), runId: 'import-' + name, attemptId: 'a1', fencingToken: 1, idempotencyKey: 'import-' + name, validatedOutputDigest: digest('output') }, schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'binding-' + name, version: '1' } }, ctx)));
      await w.app.withTenant(A, s => w.catalog.registerTable(s, WS, { catalog, schema, table: name, datasetId: id, createdBy: 'ana', now: new Date() }));
      const tagged = await w.call('PUT', `/v1/tags/dataset/${id}`, { tags }, 'ana', { 'if-match': '"1"' }); assert.equal(tagged.statusCode, 200, tagged.body);
    }
    const notebook = await w.notebook('CAT18 notebook');
    assert.equal((await w.call('PUT', `/v1/tags/notebook/${notebook.ref.id}`, { tags: [{ key: 'domain', value: 'finance' }] }, 'ana', { 'if-match': '"1"' })).statusCode, 200);
    const get = (params: string, who = 'ana', tenant = A) => w.call('GET', '/v1/search?' + params, undefined, who, {}, tenant), names = (r: any) => r.json().items.map((x: any) => x.name).sort();

    // Domain: the two forms of the tag; the notebook with domain=finance also enters when the type is not restricted.
    let r = await get('type=table&domain=finance'); assert.equal(r.statusCode, 200, r.body); assert.deepEqual(names(r), ['beta', 'gamma']);
    assert.deepEqual(names(await get('type=table&domain=ops')), ['alpha']);
    assert.deepEqual(names(await get('domain=finance')), ['CAT18 notebook', 'beta', 'gamma']);
    assert.deepEqual(names(await get('type=table&domain=none')), []);
    // Location: The catalog, schemas and tables within it; catalog.schema restricts to schema.
    r = await get('types=catalog,schema,table&location=loc_a'); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(names(r), ['alpha', 'beta', 'data', 'delta', 'loc_a', 'raw']);
    assert.deepEqual(names(await get('type=table&location=loc_a.data')), ['alpha', 'beta']);
    assert.deepEqual(names(await get('types=catalog,schema,table&location=loc_a.data')), ['alpha', 'beta', 'data'], 'catalog is not inside schema');
    assert.deepEqual(names(await get('location=loc_b')).filter((n: string) => n !== 'data'), ['gamma', 'loc_b'], 'notebook outside Catalog does not enter');
    // Both of you together, and the continuation attached to the filters.
    assert.deepEqual(names(await get('type=table&domain=finance&location=loc_a')), ['beta']);
    const grouped='type=table&domains=ops&domains=finance&locations=loc_a.data&locations=loc_b.data';
    assert.deepEqual(names(await get(grouped)),['alpha','beta','gamma']);
    assert.deepEqual(names(await get(grouped+'&domain=finance')),['beta','gamma']);
    assert.deepEqual(names(await get(grouped+'&location=loc_a')),['alpha','beta']);
    assert.deepEqual(names(await get(grouped+'&tagAny='+encodeURIComponent('domain\\:finance'))),['beta'],'literal key with dois-pontos');
    assert.deepEqual(names(await get(grouped+'&tagAny=domain:ops&tagAny=reviewed')),['alpha'],'OR in tags without zooming location');
    assert.deepEqual(names(await get(grouped,'bob')),[]);
    r = await get('type=table&location=loc_a&sort=title&limit=1'); const cursor = r.json().page.nextCursor; assert.ok(cursor);
    assert.equal((await get(`type=table&location=loc_b&sort=title&limit=1&cursor=${encodeURIComponent(cursor)}`)).statusCode, 400, 'cursor of another filter');
    assert.equal((await get(`type=table&location=loc_a&sort=title&limit=1&cursor=${encodeURIComponent(cursor)}`)).statusCode, 200);
    // Permission: Bob reads none of this; another tenant sees nothing. Invalid entries are 400.
    assert.deepEqual(names(await get('type=table&domain=finance', 'bob')), []);
    assert.deepEqual(names(await get('types=catalog,schema,table&location=loc_a', 'bob')), []);
    assert.equal((await get('type=table&domain=finance', 'ana', B)).json().items.length, 0);
    for (const query of ['location=a.b.c', 'location=' + encodeURIComponent('loc a'), 'domain=', 'domain=' + encodeURIComponent('x'.repeat(257))]) assert.equal((await get(query)).statusCode, 400, query);
  } finally { await w.close(); }
});
