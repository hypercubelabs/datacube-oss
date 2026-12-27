// DAT-264 (CAT-19): Storage location of Create schema, by routes (the External volume, CAT-26, is in catalog/test/pg/r2b-external-volume.test.ts). The path is below a live external location;
// without `read` in location responds as nonexistent (400 in the field), with `read` and without `use` is 403. Read-only location does not receive managed
// storage, external volume paths do not overlap, location in use does not exit, external volume files respond 422 and other tenant does not see anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

test('CAT-19: managed location of schema validated against external locations, with refusal of permission, location in use and other tenant', async () => {
  const w = await dat100World();
  try {
    const field = (r: { json(): { details?: Array<{ field: string }> } }) => r.json().details?.[0]?.field;
    let r = await w.call('POST', '/v1/storage-credentials', { name: 'landing_role', purpose: 'storage', type: 'aws_iam_role', roleArn: 'arn:aws:iam::123456789012:role/landing' }, 'admin');
    assert.equal(r.statusCode, 201, r.body);
    r = await w.call('POST', '/v1/external-locations', { name: 'landing', url: 's3://landing-bucket/raw', credential: 'landing_role' }, 'admin');
    assert.equal(r.statusCode, 201, r.body);
    const landing = r.json();
    r = await w.call('POST', '/v1/external-locations', { name: 'archive', url: 's3://archive-bucket', credential: 'landing_role', readOnly: true }, 'admin');
    assert.equal(r.statusCode, 201, r.body);
    const archive = r.json();
    // ana creates catalogs and schemas (world politics) and uses the two locations; bob creates schemas but has nothing in locations.
    await w.app.withTenant(A, async s => {
      for (const location of [landing, archive]) await publishPolicy(s, adminContext(A, WS), { policyId: `r2b-ana-${location.name}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'external-location', id: location.ref.id }, operations: ['read', 'use'] });
      for (const kind of ['catalog', 'schema']) await publishPolicy(s, adminContext(A, WS), { policyId: `r2b-bob-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind }, operations: ['create', 'read', 'write', 'use'] });
    });
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'ext' })).statusCode, 201);

    // Schema with managed location below location: saved and returned (no final bar).
    r = await w.call('POST', '/v1/catalogs/ext/schemas', { name: 's1', storageRoot: 's3://landing-bucket/raw/s1/' });
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().storageRoot, 's3://landing-bucket/raw/s1');
    assert.equal((await w.call('GET', '/v1/catalogs/ext/schemas/s1')).json().storageRoot, 's3://landing-bucket/raw/s1');
    assert.equal((await w.call('POST', '/v1/catalogs/ext/schemas', { name: 'plain' })).json().storageRoot, undefined, 'without location follows the catalog pattern');
    assert.equal((await w.call('POST', '/v1/catalogs/ext/schemas', { name: 's2', storageRoot: 's3://landing-bucket/raw/s1' })).statusCode, 201, 'two schemas can divide the managed location');
    // Outside of any location, read-only location, prefix which is not path (raw2) and ".." refuse in the field; URL which is not s3:// refusal in the contract.
    for (const storageRoot of ['s3://other-bucket/x', 's3://archive-bucket/x', 's3://landing-bucket/raw2', 's3://landing-bucket/raw/../x', 'https://landing-bucket/raw']) {
      r = await w.call('POST', '/v1/catalogs/ext/schemas', { name: 'bad', storageRoot });
      assert.equal(r.statusCode, 400, storageRoot);
      if (storageRoot.startsWith('s3://')) assert.equal(field(r), 'body.storageRoot', storageRoot);
    }
    assert.equal((await w.call('GET', '/v1/catalogs/ext/schemas/bad')).statusCode, 404, 'the refusal does not leave schema in half');

    // Permission: bob creates schema without location; without `read` in location the path responds as nonexistent (400); with `read` and without `use`, 403.
    assert.equal((await w.call('POST', '/v1/catalogs/ext/schemas', { name: 'bob_plain' }, 'bob')).statusCode, 201);
    r = await w.call('POST', '/v1/catalogs/ext/schemas', { name: 'bob1', storageRoot: 's3://landing-bucket/raw/bob' }, 'bob');
    assert.equal(r.statusCode, 400, r.body); assert.equal(field(r), 'body.storageRoot');
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'r2b-bob-reads-landing', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'external-location', id: landing.ref.id }, operations: ['read'] }));
    assert.equal((await w.call('POST', '/v1/catalogs/ext/schemas', { name: 'bob1', storageRoot: 's3://landing-bucket/raw/bob' }, 'bob')).statusCode, 403);
    assert.equal((await w.call('POST', '/v1/catalogs/ext/schemas', { name: 'bob2', storageRoot: 's3://landing-bucket/raw/bob' }, null)).statusCode, 401);

    // The location in use does not come out; the one that no one uses comes out.
    r = await w.call('DELETE', '/v1/external-locations/landing', undefined, 'admin', { 'if-match': '"1"' });
    assert.equal(r.statusCode, 409, r.body); assert.equal(field(r), 'usedBy');
    assert.equal((await w.call('DELETE', '/v1/external-locations/archive', undefined, 'admin', { 'if-match': '"1"' })).statusCode, 204);

    // Another tenant: A location does not exist there.
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'ext' }, 'ana', {}, B, WS)).statusCode, 201);
    r = await w.call('POST', '/v1/catalogs/ext/schemas', { name: 's1', storageRoot: 's3://landing-bucket/raw/s1' }, 'ana', {}, B, WS);
    assert.equal(r.statusCode, 400); assert.equal(field(r), 'body.storageRoot');

    // At the database, the location you authorized is guarded with the path.
    const rows = await w.app.withTenant(A, async s => (await s.query<{ name: string; id: string | null }>("SELECT schema_name AS name, storage_location_id AS id FROM dados.schemas WHERE tenant_id=$1 AND catalog_name='ext' AND storage_root IS NOT NULL ORDER BY 1", [A])).rows);
    assert.deepEqual(rows.map(row => [row.name, row.id]), [['s1', landing.ref.id], ['s2', landing.ref.id]]);
  } finally { await w.close(); }
});
