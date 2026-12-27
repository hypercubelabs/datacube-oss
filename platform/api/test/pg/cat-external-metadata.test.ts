// DAT-248 (CAT-09): External Catalog metadata. Register is from the metastore admin; those who do not read receive 404 and the empty list;
// the owner erases with If-Match; repeated name is 409; body outside the contract is 400; another tenant sees nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

test('external methadata: admin records, read by permission, delete with If-Match and isolation (DAT-248 CAT-09)', async () => {
  const w = await dat100World();
  try {
    const body = { name: 'sales_dashboard', systemType: 'tableau', entityType: 'Dashboard', url: 'https://bi.example.invalid/views/sales', description: 'Painel de vendas', columns: ['region', 'revenue'] };
    assert.equal((await w.call('POST', '/v1/external-metadata', body, 'ana')).statusCode, 403, 'ana does not administer metastore');
    let r = await w.call('POST', '/v1/external-metadata', body, 'admin', { 'idempotency-key': 'xm-1' });
    assert.equal(r.statusCode, 201, r.body);
    const created = r.json();
    assert.equal(created.systemType, 'tableau'); assert.deepEqual(created.columns, ['region', 'revenue']); assert.equal(created.ownerSubjectId, 'admin'); assert.equal(r.headers.etag, '"1"');
    assert.equal((await w.call('POST', '/v1/external-metadata', body, 'admin', { 'idempotency-key': 'xm-1' })).json().ref.id, created.ref.id, 'replay');
    assert.equal((await w.call('POST', '/v1/external-metadata', body, 'admin')).statusCode, 409, 'name repeated');
    for (const bad of [{ ...body, name: 'x', systemType: 'excel' }, { ...body, name: 'x', url: 'javascript:alert(1)' }, { ...body, name: 'x', entityType: '' }, { name: 'x', systemType: 'kafka' }]) assert.equal((await w.call('POST', '/v1/external-metadata', bad, 'admin')).statusCode, 400, JSON.stringify(bad));
    assert.equal((await w.call('POST', '/v1/external-metadata', { name: 'orders_topic', systemType: 'kafka', entityType: 'Topic' }, 'admin')).statusCode, 201);

    // Reading: admin sees everything; ana sees nothing until he receives read in a record.
    assert.deepEqual((await w.call('GET', '/v1/external-metadata', undefined, 'admin')).json().items.map((x: any) => x.name), ['orders_topic', 'sales_dashboard']);
    assert.deepEqual((await w.call('GET', '/v1/external-metadata', undefined, 'ana')).json().items, []);
    assert.equal((await w.call('GET', '/v1/external-metadata/sales_dashboard', undefined, 'ana')).statusCode, 404);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-reads-dashboard', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'external-metadata', id: created.ref.id }, operations: ['read'] }));
    assert.deepEqual((await w.call('GET', '/v1/external-metadata', undefined, 'ana')).json().items.map((x: any) => x.name), ['sales_dashboard']);
    r = await w.call('GET', '/v1/external-metadata/sales_dashboard', undefined, 'ana');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().url, body.url);
    // Read is not delete: 403 for the old year; If-Match is 409; admin erases with the right revision.
    assert.equal((await w.call('DELETE', '/v1/external-metadata/sales_dashboard', undefined, 'ana', { 'if-match': '"1"' })).statusCode, 403);
    assert.equal((await w.call('DELETE', '/v1/external-metadata/orders_topic', undefined, 'ana', { 'if-match': '"1"' })).statusCode, 404, 'no reading');
    assert.equal((await w.call('DELETE', '/v1/external-metadata/sales_dashboard', undefined, 'admin')).statusCode, 400, 'Mandatory If-Match');
    assert.equal((await w.call('DELETE', '/v1/external-metadata/sales_dashboard', undefined, 'admin', { 'if-match': '"2"' })).statusCode, 409);
    assert.equal((await w.call('DELETE', '/v1/external-metadata/sales_dashboard', undefined, 'admin', { 'if-match': '"1"' })).statusCode, 204);
    assert.equal((await w.call('GET', '/v1/external-metadata/sales_dashboard', undefined, 'admin')).statusCode, 404);
    assert.equal((await w.call('POST', '/v1/external-metadata', body, 'admin')).statusCode, 201, 'name goes back to true after delete');
    // Another tenant: nothing; the audit guard creation and delete.
    assert.deepEqual((await w.call('GET', '/v1/external-metadata', undefined, 'admin', {}, B, WS)).json().items, []);
    const audited = await w.app.withTenant(A, async s => (await s.query("SELECT operation, count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'external-metadata.%' AND decision='allowed' GROUP BY operation ORDER BY operation", [A])).rows);
    assert.deepEqual(audited, [{ operation: 'external-metadata.create', n: 3 }, { operation: 'external-metadata.delete', n: 1 }]);
  } finally { await w.close(); }
});
