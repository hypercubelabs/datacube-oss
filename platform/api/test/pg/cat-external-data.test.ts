// DAT-248 (CAT-01, CAT-03, CAT-09): Catalog credentials and external locations stored on the server with permission. The secret key goes to the vault and never returns
// in text; those who cannot read the object receive 404, those who read but do not manage receive 403, and each tenant only sees their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

const SECRET = 'segredo-de-teste-' + randomBytes(8).toString('hex');
const keyCredential = { name: 'archive_keys', purpose: 'storage', type: 'access_key', accessKeyId: 'AKIATESTE000000', secretAccessKey: SECRET, comment: 'Arquivo', readOnly: true };
const roleCredential = { name: 'landing_role', purpose: 'storage', type: 'aws_iam_role', roleArn: 'arn:aws:iam::123456789012:role/landing' };
// Metastore admin is the default workspace admin group.
const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

test('credentials and external locations: safe, owner, 403/404, If-Match, in use and tenant (DAT-248 CAT-01/CAT-03)', async () => {
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const w = await dat100World({ secrets });
  try {
    // Creating credentials is from the metastore admin.
    let r = await w.call('POST', '/v1/storage-credentials', keyCredential, 'ana');
    assert.equal(r.statusCode, 403, r.body);
    r = await w.call('POST', '/v1/storage-credentials', { ...keyCredential, roleArn: roleCredential.roleArn }, 'admin');
    assert.equal(r.statusCode, 400, 'IAM scroll and access key together');
    const field = (x: { json(): { details?: Array<{ field: string }> } }) => x.json().details?.map(d => d.field);
    assert.deepEqual(field(r), ['roleArn'], 'ARN access key points to field');
    for (const [bad, expected] of [[{ ...keyCredential, name: 'Archive' }, 'name'], [{ ...roleCredential, roleArn: 'arn:ruim' }, 'roleArn'], [{ ...roleCredential, accessKeyId: 'AKIATESTE000000' }, 'accessKeyId'], [{ ...keyCredential, secretAccessKey: undefined }, 'secretAccessKey'], [{ ...keyCredential, purpose: 'x' }, 'purpose'], [{ ...keyCredential, type: 'x' }, 'type'], [{ ...keyCredential, endpoint: 'https://s3.example.com/bucket', region: 'us-east-1' }, 'endpoint'], [{ ...keyCredential, endpoint: 'https://s3.example.com', region: '_x' }, 'region'], [{ ...keyCredential, endpoint: 'https://s3.example.com', region: 'us-east-1', readOnly: 'sim' }, 'readOnly'], [{ ...keyCredential, comment: 'c'.repeat(1025) }, 'comment'], [{ ...keyCredential, extra_chave: 1 }, 'body'], [{ ...keyCredential, secretAccessKey: SECRET + 'x'.repeat(5000) }, 'secretAccessKey']] as const) {
      const bad400 = await w.call('POST', '/v1/storage-credentials', bad, 'admin');
      assert.equal(bad400.statusCode, 400); assert.deepEqual(field(bad400), [expected]);
      assert.ok(bad400.json().details[0].reason);
      assert.ok(!bad400.body.includes('extra_chave') && !bad400.body.includes(SECRET), 'Extra key name and secret do not return');
    }
    r = await w.call('POST', '/v1/storage-credentials', keyCredential, 'admin', { 'idempotency-key': 'cred-1' });
    assert.equal(r.statusCode, 201, r.body);
    assert.ok(!r.body.includes(SECRET), 'the secret doesn\'t come back in the answer');
    const credential = r.json();
    assert.equal(credential.secretAccessKey.id, `storage-credential-${credential.ref.id}`); assert.equal(credential.usedBy, 0); assert.equal(r.headers.etag, '"1"');
    const replay = await w.call('POST', '/v1/storage-credentials', keyCredential, 'admin', { 'idempotency-key': 'cred-1' });
    assert.equal(replay.statusCode, 201); assert.equal(replay.json().ref.id, credential.ref.id, 'same key returns the same credential');
    assert.equal((await w.call('POST', '/v1/storage-credentials', keyCredential, 'admin')).statusCode, 409, 'name repeated');
    r = await w.call('POST', '/v1/storage-credentials', roleCredential, 'admin');
    assert.equal(r.statusCode, 201, r.body); assert.equal(r.json().secretAccessKey, null);
    const stored = await w.app.withTenant(A, async s => ({
      secrets: (await s.query('SELECT secret_id FROM fundacao.secrets WHERE tenant_id=$1 AND secret_id=$2', [A, credential.secretAccessKey.id])).rowCount,
      receipts: (await s.query("SELECT 1 FROM fundacao.idempotency WHERE tenant_id=$1 AND receipt::text LIKE '%'||$2||'%'", [A, SECRET])).rowCount,
      row: (await s.query("SELECT 1 FROM dados.storage_credentials WHERE tenant_id=$1 AND row_to_json(storage_credentials)::text LIKE '%'||$2||'%'", [A, SECRET])).rowCount,
    }));
    assert.deepEqual(stored, { secrets: 1, receipts: 0, row: 0 }, 'secret only in the vault, encrypted');

    // Reading: admin sees everything; those who are not allowed do not see anything (404, empty list).
    r = await w.call('GET', '/v1/storage-credentials?limit=1', undefined, 'admin');
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().items.map((c: any) => c.name), ['archive_keys']); assert.ok(r.json().nextCursor);
    r = await w.call('GET', `/v1/storage-credentials?limit=1&cursor=${r.json().nextCursor}`, undefined, 'admin');
    assert.deepEqual(r.json().items.map((c: any) => c.name), ['landing_role']); assert.equal(r.json().nextCursor, null);
    assert.equal((await w.call('GET', '/v1/storage-credentials/archive_keys', undefined, 'bob')).statusCode, 404);
    assert.deepEqual((await w.call('GET', '/v1/storage-credentials', undefined, 'bob')).json().items, []);

    // External location: an accreditation that the person does not see is refused in the field; with read+use in the credentials, creates and becomes owner.
    const location = { name: 'archive', url: 's3://archive-bucket/raw', credential: 'archive_keys', comment: null, readOnly: false };
    r = await w.call('POST', '/v1/external-locations', location, 'ana');
    assert.equal(r.statusCode, 400, r.body); assert.equal(r.json().errors?.[0]?.field ?? r.json().details?.[0]?.field, 'credential');
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-reads-archive-keys', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'storage-credential', id: credential.ref.id }, operations: ['read'] }));
    assert.equal((await w.call('POST', '/v1/external-locations', location, 'ana')).statusCode, 403, 'reading the credentials is not enough to use it');
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-reads-archive-keys', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'storage-credential', id: credential.ref.id }, operations: ['read', 'use'] }));
    r = await w.call('POST', '/v1/external-locations', location, 'ana');
    assert.equal(r.statusCode, 201, r.body); assert.equal(r.json().credential, 'archive_keys'); assert.equal(r.json().ownerSubjectId, 'ana');
    assert.equal((await w.call('POST', '/v1/external-locations', { ...location, name: 'archive_two' }, 'ana')).statusCode, 409, 'URL repetida');
    for (const [bad, expected] of [[{ ...location, url: 'https://archive-bucket/raw' }, 'url'], [{ ...location, name: 'Archive' }, 'name'], [{ ...location, name: 'other', url: 's3://other-bucket/x', credential: 'inexistente' }, 'credential']] as const) {
      const bad400 = await w.call('POST', '/v1/external-locations', bad, 'ana');
      assert.equal(bad400.statusCode, 400); assert.deepEqual(bad400.json().details.map((d: { field: string }) => d.field), [expected]);
    }
    assert.deepEqual((await w.call('POST', '/v1/external-locations', { ...location, name: 'archive_two' }, 'ana')).json().details, [{ field: 'url', reason: 'conflict' }]);
    assert.deepEqual((await w.call('POST', '/v1/external-locations', { ...location, url: 's3://other-bucket/x' }, 'ana')).json().details, [{ field: 'name', reason: 'conflict' }]);
    assert.equal((await w.call('GET', '/v1/external-locations/archive', undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('DELETE', '/v1/external-locations/archive', undefined, 'bob', { 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await w.call('GET', '/v1/storage-credentials/archive_keys', undefined, 'admin')).json().usedBy, 1);

    // The credentials in use do not leave; ana reads the credentials but does not administer (403).
    assert.equal((await w.call('DELETE', '/v1/storage-credentials/archive_keys', undefined, 'ana', { 'if-match': '"1"' })).statusCode, 403);
    assert.equal((await w.call('DELETE', '/v1/storage-credentials/archive_keys', undefined, 'admin', { 'if-match': '"1"' })).statusCode, 409, 'em uso');

    // Another tenant can't see a thing.
    assert.deepEqual((await w.call('GET', '/v1/external-locations', undefined, 'admin', {}, B, WS)).json().items, []);
    assert.equal((await w.call('GET', '/v1/storage-credentials/archive_keys', undefined, 'admin', {}, B, WS)).statusCode, 404);

    // Delete with If-Match: no header 400, old revision 409; then disappear and the secret is revoked.
    assert.equal((await w.call('DELETE', '/v1/external-locations/archive', undefined, 'ana')).statusCode, 400);
    assert.equal((await w.call('DELETE', '/v1/external-locations/archive', undefined, 'ana', { 'if-match': '"7"' })).statusCode, 409);
    assert.equal((await w.call('DELETE', '/v1/external-locations/archive', undefined, 'ana', { 'if-match': '"1"' })).statusCode, 204);
    assert.equal((await w.call('GET', '/v1/external-locations/archive', undefined, 'ana')).statusCode, 404);
    assert.equal((await w.call('DELETE', '/v1/storage-credentials/archive_keys', undefined, 'admin', { 'if-match': '"1"' })).statusCode, 204);
    const revoked = await w.app.withTenant(A, async s => (await s.query('SELECT revoked_at IS NOT NULL AS revoked FROM fundacao.secrets WHERE tenant_id=$1 AND secret_id=$2', [A, credential.secretAccessKey.id])).rows[0]?.revoked);
    assert.equal(revoked, true, 'secret revoked when deleting the credentials');
    assert.deepEqual((await w.call('GET', '/v1/storage-credentials', undefined, 'admin')).json().items.map((c: any) => c.name), ['landing_role']);
    const audited = await w.app.withTenant(A, async s => (await s.query("SELECT operation FROM fundacao.audit WHERE tenant_id=$1 AND operation IN ('storage-credential.create','storage-credential.delete','external-location.create','external-location.delete') AND decision='allowed' ORDER BY operation", [A])).rows.map(row => row.operation));
    assert.deepEqual(audited, ['external-location.create', 'external-location.delete', 'storage-credential.create', 'storage-credential.create', 'storage-credential.delete']);
  } finally { await w.close(); }
});

test('Locked safe: access key passerkey answers 503 and nothing is recorded (DAT-248 CAT-03)', async () => {
  const w = await dat100World();
  try {
    assert.equal((await w.call('POST', '/v1/storage-credentials', keyCredential, 'admin')).statusCode, 503);
    assert.equal((await w.call('POST', '/v1/storage-credentials', roleCredential, 'admin')).statusCode, 201, 'IAM role does not need the safe');
    assert.deepEqual((await w.call('GET', '/v1/storage-credentials', undefined, 'admin')).json().items.map((c: any) => c.name), ['landing_role']);
  } finally { await w.close(); }
});
