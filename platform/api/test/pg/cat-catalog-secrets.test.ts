// DAT-248 (CAT-02): the secret of Catalog in schema. The value goes to the vault and never returns; those who do not read schema receive 404, those who read but do
// not write receive 403; renaming schema takes the secret; erasing schema requires force and repealing the review in the vault.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

const VALUE = 'valor-de-teste-' + randomBytes(8).toString('hex');
const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

test('secret of Catalog: safe, 404/403, schema list, rename and delete of schema (DAT-248 CAT-02)', async () => {
  const w = await dat100World({ secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }) });
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'vault' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/vault/schemas', { name: 'apps' })).statusCode, 201);
    const body = { catalog: 'vault', schema: 'apps', name: 'api_token', value: VALUE, comment: 'Token do parceiro' };
    assert.equal((await w.call('POST', '/v1/catalog-secrets', body, 'bob')).statusCode, 404, 'no schema reading');
    let r = await w.call('POST', '/v1/catalog-secrets', body, 'ana', { 'idempotency-key': 'sec-1' });
    assert.equal(r.statusCode, 201, r.body); assert.ok(!r.body.includes(VALUE), 'value does not return');
    const secret = r.json();
    assert.equal(secret.fullName, 'vault.apps.api_token'); assert.equal(secret.value.id, `catalog-secret-${secret.ref.id}`);
    assert.equal((await w.call('POST', '/v1/catalog-secrets', body, 'ana', { 'idempotency-key': 'sec-1' })).json().ref.id, secret.ref.id, 'replay');
    assert.equal((await w.call('POST', '/v1/catalog-secrets', body, 'ana')).statusCode, 409, 'repeated name in schema');
    assert.equal((await w.call('POST', '/v1/catalog-secrets', { ...body, value: '' }, 'ana')).statusCode, 400);
    const leaks = await w.app.withTenant(A, async s => ({
      vault: (await s.query('SELECT 1 FROM fundacao.secrets WHERE tenant_id=$1 AND secret_id=$2', [A, secret.value.id])).rowCount,
      row: (await s.query("SELECT 1 FROM dados.catalog_secrets c WHERE tenant_id=$1 AND row_to_json(c)::text LIKE '%'||$2||'%'", [A, VALUE])).rowCount,
      receipts: (await s.query("SELECT 1 FROM fundacao.idempotency WHERE tenant_id=$1 AND receipt::text LIKE '%'||$2||'%'", [A, VALUE])).rowCount,
    }));
    assert.deepEqual(leaks, { vault: 1, row: 0, receipts: 0 });

    // Reading: the owner sees; bob, without reading schema, sees nothing.
    r = await w.call('GET', '/v1/catalog-secrets?catalog=vault&schema=apps', undefined, 'ana');
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().items.map((x: any) => x.name), ['api_token']);
    assert.deepEqual((await w.call('GET', '/v1/catalog-secrets?catalog=vault&schema=apps', undefined, 'bob')).json().items, []);
    assert.equal((await w.call('GET', `/v1/catalog-secrets/${secret.ref.id}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', '/v1/catalog-secrets?catalog=vault', undefined, 'ana')).statusCode, 400, 'compulsory schema');
    // bob goes on to read catalog and schema: creating in schema is 403; the secret of the ana remains invisible to him.
    await w.app.withTenant(A, async s => { for (const kind of ['catalog', 'schema']) await publishPolicy(s, adminContext(A, WS), { policyId: `bob-reads-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind }, operations: ['read', 'use_catalog', 'use_schema'] }); });
    assert.equal((await w.call('POST', '/v1/catalog-secrets', { ...body, name: 'bob_token' }, 'bob')).statusCode, 403);
    assert.deepEqual((await w.call('GET', '/v1/catalog-secrets?catalog=vault&schema=apps', undefined, 'bob')).json().items, []);
    assert.equal((await w.call('DELETE', `/v1/catalog-secrets/${secret.ref.id}`, undefined, 'bob', { 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await w.call('GET', '/v1/catalog-secrets?catalog=vault&schema=apps', undefined, 'ana', {}, B, WS)).json().items.length, 0, 'other tenant');

    // Rename schema takes the secret with it.
    const schema = await w.call('GET', '/v1/catalogs/vault/schemas/apps', undefined, 'ana');
    r = await w.call('PUT', '/v1/catalogs/vault/schemas/apps', { name: 'services' }, 'ana', { 'if-match': String(schema.headers.etag) });
    assert.equal(r.statusCode, 200, r.body);
    const moved = await w.call('GET', `/v1/catalog-secrets/${secret.ref.id}`, undefined, 'ana');
    assert.equal(moved.statusCode, 200, moved.body); assert.equal(moved.json().fullName, 'vault.services.api_token');
    assert.deepEqual((await w.call('GET', '/v1/catalog-secrets?catalog=vault&schema=services', undefined, 'ana')).json().items.map((x: any) => x.name), ['api_token']);
    assert.deepEqual((await w.call('GET', '/v1/catalog-secrets?catalog=vault&schema=apps', undefined, 'ana')).json().items, []);

    // Delete by the owner with If-Match; another secret disappears along with the schema (force) and the vault revokes both revisions.
    assert.equal((await w.call('DELETE', `/v1/catalog-secrets/${secret.ref.id}`, undefined, 'ana', { 'if-match': '"1"' })).statusCode, 409, 'old review after rename');
    assert.equal((await w.call('DELETE', `/v1/catalog-secrets/${secret.ref.id}`, undefined, 'ana', { 'if-match': `"${moved.json().revision}"` })).statusCode, 204);
    assert.equal((await w.call('GET', `/v1/catalog-secrets/${secret.ref.id}`, undefined, 'ana')).statusCode, 404);
    const other = (await w.call('POST', '/v1/catalog-secrets', { ...body, schema: 'services', name: 'db_password' }, 'ana')).json();
    const current = await w.call('GET', '/v1/catalogs/vault/schemas/services', undefined, 'ana');
    assert.equal((await w.call('DELETE', '/v1/catalogs/vault/schemas/services', undefined, 'ana', { 'if-match': String(current.headers.etag) })).statusCode, 409, 'schema with secret requires force');
    assert.equal((await w.call('DELETE', '/v1/catalogs/vault/schemas/services?force=true', undefined, 'ana', { 'if-match': String(current.headers.etag) })).statusCode, 204);
    const revoked = await w.app.withTenant(A, async s => (await s.query('SELECT secret_id FROM fundacao.secrets WHERE tenant_id=$1 AND secret_id = ANY($2::text[]) AND revoked_at IS NOT NULL ORDER BY secret_id', [A, [secret.value.id, other.value.id]])).rows.length);
    assert.equal(revoked, 2, 'the two reviews revoked');
  } finally { await w.close(); }
});

test('secret of Catalog with closed safe responds 503 (DAT-248 CAT-02)', async () => {
  const w = await dat100World();
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'closed' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/closed/schemas', { name: 'apps' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalog-secrets', { catalog: 'closed', schema: 'apps', name: 'token', value: 'x' }, 'ana')).statusCode, 503);
  } finally { await w.close(); }
});
