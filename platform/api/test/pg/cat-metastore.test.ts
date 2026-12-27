// DAT-248 (CAT-10): installation metastore. One by tenant, created at first reading with admin group as owner and local region;
// any member reads, only one metastore admin changes name and owner (If-Match + Idempotency-Key), and the new owner starts administering the metastore.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dat100World, A, B, WS } from './dat100-world.ts';

const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

test('metastore: read by any member, editable owner only by admin, If-Match and audit (DAT-248 CAT-10)', async () => {
  const w = await dat100World();
  try {
    assert.equal((await w.call('GET', '/v1/metastore', undefined, null)).statusCode, 401);
    let r = await w.call('GET', '/v1/metastore', undefined, 'bob');
    assert.equal(r.statusCode, 200, r.body);
    const first = r.json();
    assert.equal(first.name, 'metastore_local'); assert.equal(first.region, 'local'); assert.equal(first.revision, 1);
    assert.deepEqual(first.owner, { kind: 'group', id: 'admin' });
    assert.equal(first.createdBy, 'bob', 'created at first reading');
    assert.deepEqual(first.admins, [{ kind: 'group', id: 'admin' }, { kind: 'human', id: 'admin' }]);
    assert.equal(r.headers.etag, '"1"');
    assert.equal((await w.call('GET', '/v1/metastore', undefined, 'ana')).json().metastoreId, first.metastoreId, 'one per installation only');

    // bob and ana do not administer: 403. No If-Match: 400.
    assert.equal((await w.call('PATCH', '/v1/metastore', { name: 'main_store' }, 'bob', { 'if-match': '"1"' })).statusCode, 403);
    assert.equal((await w.call('PATCH', '/v1/metastore', { name: 'main_store' }, 'ana', { 'if-match': '"1"' })).statusCode, 403);
    assert.equal((await w.call('PATCH', '/v1/metastore', { name: 'main_store' }, 'admin')).statusCode, 400);
    assert.equal((await w.call('PATCH', '/v1/metastore', {}, 'admin', { 'if-match': '"1"' })).statusCode, 400, 'empty body');
    assert.equal((await w.call('PATCH', '/v1/metastore', { region: 'us-east-1' }, 'admin', { 'if-match': '"1"' })).statusCode, 400, 'region is fixed');
    assert.equal((await w.call('PATCH', '/v1/metastore', { owner: { kind: 'human', id: 'nobody' } }, 'admin', { 'if-match': '"1"' })).statusCode, 400, 'dono inexistente');
    const lake = { name: 'lake', purpose: 'storage', type: 'aws_iam_role', roleArn: 'arn:aws:iam::123456789012:role/lake' };
    assert.equal((await w.call('POST', '/v1/storage-credentials', lake, 'ana')).statusCode, 403, 'the ana has not yet administered');

    // The admin renames and passes the owner to the ana; replay returns the same result; old If-Match is 409.
    r = await w.call('PATCH', '/v1/metastore', { name: 'main_store', owner: { kind: 'human', id: 'ana' } }, 'admin', { 'if-match': '"1"', 'idempotency-key': 'meta-1' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().name, 'main_store'); assert.deepEqual(r.json().owner, { kind: 'human', id: 'ana' }); assert.equal(r.headers.etag, '"2"');
    assert.deepEqual(r.json().admins, [{ kind: 'human', id: 'ana' }, { kind: 'group', id: 'admin' }, { kind: 'human', id: 'admin' }]);
    assert.equal((await w.call('PATCH', '/v1/metastore', { name: 'main_store', owner: { kind: 'human', id: 'ana' } }, 'admin', { 'if-match': '"1"', 'idempotency-key': 'meta-1' })).json().revision, 2, 'replay');
    assert.equal((await w.call('PATCH', '/v1/metastore', { name: 'other' }, 'admin', { 'if-match': '"1"' })).statusCode, 409);

    // The ana, now owner, manages the metastore: creates storage credentials and changes the name. The admin group continues to administer.
    r = await w.call('POST', '/v1/storage-credentials', lake, 'ana');
    assert.equal(r.statusCode, 201, r.body);
    r = await w.call('PATCH', '/v1/metastore', { name: 'ana_store' }, 'ana', { 'if-match': '"2"' });
    assert.equal(r.statusCode, 200, r.body);
    r = await w.call('PATCH', '/v1/metastore', { owner: { kind: 'group', id: 'admin' } }, 'admin', { 'if-match': '"3"' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await w.call('PATCH', '/v1/metastore', { name: 'again' }, 'ana', { 'if-match': '"4"' })).statusCode, 403, 'the ana is no longer an owner');

    // Another tenant has his own metastore; audit guard the changes.
    r = await w.call('GET', '/v1/metastore', undefined, 'ana', {}, B, WS);
    assert.equal(r.statusCode, 200, r.body); assert.notEqual(r.json().metastoreId, first.metastoreId); assert.equal(r.json().name, 'metastore_local');
    const audited = await w.app.withTenant(A, async s => (await s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation='metastore.update'", [A])).rows[0]!.n);
    assert.equal(audited, 3);
  } finally { await w.close(); }
});

test('metastore: OpenSharing and token deadline only change by admin, with review and audit (DAT-248 ACC-02)', async () => {
  const w = await dat100World();
  try {
    let r = await w.call('GET', '/v1/metastore', undefined, 'bob');
    assert.equal(r.statusCode, 200, r.body);
    const body = { externalSharingEnabled: true, recipientTokenLifetimeSeconds: 7200 };
    assert.equal((await w.call('PATCH', '/v1/metastore', body, 'bob', { 'if-match': r.headers.etag as string, 'idempotency-key': 'share-0' })).statusCode, 403, 'not admin');
    r = await w.call('PATCH', '/v1/metastore', body, 'admin', { 'if-match': r.headers.etag as string, 'idempotency-key': 'share-1' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().revision, 2); assert.equal(r.json().externalSharingEnabled, true); assert.equal(r.json().recipientTokenLifetimeSeconds, 7200);
    assert.equal((await w.call('PATCH', '/v1/metastore', { recipientTokenLifetimeSeconds: 0 }, 'admin', { 'if-match': '"2"', 'idempotency-key': 'share-2' })).statusCode, 400, 'off limits');
    const audited = await w.app.withTenant(A, async s => (await s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation='metastore.update'", [A])).rows[0]!.n);
    assert.equal(audited, 1);
  } finally { await w.close(); }
});
