// DAT-264 (CAT-26): the routes of external volume files by the actual API (IdP test, PostgreSQL with RLS). Here is what the API decides before the
// isolated machine: 202 with Location and Idempotency-Key, READ VOLUME to list and download, WRITE VOLUME to send and delete, operation only of whom
// requested, path out of volume, credential without S3 server, managed volume and other tenant. The actual execution (S3 function with SigV4, gateway
// and safe) is in platform/ingestion/test/pg/r3a-external-volume.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { registerArtifact, registerComputePool, registerEngine } from '@datacube/runs';
import { adminContext, manifestFor, poolCeiling, refOf } from '@datacube/runs/testing';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { unwrap } from '@datacube/catalog';
import { identityOf } from '@datacube/runs/pg-world';
import type { S3Client } from '@datacube/storage';
import { createVolumesService } from '@datacube/volumes';
import { dat100World, A, B, WS } from './dat100-world.ts';

const saved = { workspace: process.env.DATACUBE_DEFAULT_WORKSPACE, connectors: process.env.DATACUBE_DATABASE_CONNECTORS };
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
process.env.DATACUBE_DATABASE_CONNECTORS = 'on';
test.after(() => {
  for (const [name, value] of [['DATACUBE_DEFAULT_WORKSPACE', saved.workspace], ['DATACUBE_DATABASE_CONNECTORS', saved.connectors]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

test('external volume file routes: 202 with Location, READ/WRITE VOLUME, operation of who requested and refusals', async () => {
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const w = await dat100World({ secrets });
  try {
    const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
    for (const tenant of [A, B]) await w.app.withTenant(tenant, async s => {
      const seed = adminContext(tenant, WS);
      await grantMembership(s, seed, { workspaceId: WS, subjectId: 'cris', subjectKind: 'human', groups: [] });
      await registerEngine(s, seed, WS, adapter.engine);
      await registerComputePool(s, seed, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 20, budget: poolCeiling });
      await registerArtifact(s, seed, { manifest: manifestFor(refOf(tenant, WS, 'runtime', 'database-python'), 'runtime', adapter.engine.runtimeDigest) });
      for (const kind of ['catalog', 'schema']) await publishPolicy(s, seed, { policyId: `xr-admin-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind }, operations: ['create', 'read', 'write', 'create_volume'] });
      for (const who of ['ana', 'bob', 'cris']) await publishPolicy(s, seed, { policyId: `xr-${who}-pool`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind: 'compute_pool' }, operations: ['read', 'execute'] });
    });
    // Two key credentials: one with the S3 server (endpoint and region) and the other only registered, no server.
    let r = await w.call('POST', '/v1/storage-credentials', { name: 'lake_keys', purpose: 'storage', type: 'access_key', accessKeyId: 'AKIAEXEMPLO0000000', secretAccessKey: 'segredo-de-teste-r3a', endpoint: 'http://127.0.0.1:9', region: 'us-east-1', pathStyle: true }, 'admin');
    assert.equal(r.statusCode, 201, r.body);
    assert.deepEqual([r.json().endpoint, r.json().region, r.json().pathStyle], ['http://127.0.0.1:9', 'us-east-1', true]);
    r = await w.call('POST', '/v1/storage-credentials', { name: 'plain_keys', purpose: 'storage', type: 'access_key', accessKeyId: 'AKIAEXEMPLO0000001', secretAccessKey: 'segredo-de-teste-r3a-2' }, 'admin');
    assert.equal(r.statusCode, 201, r.body);
    assert.deepEqual([r.json().endpoint, r.json().region, r.json().pathStyle], [null, null, false]);
    assert.equal((await w.call('POST', '/v1/storage-credentials', { name: 'half_keys', purpose: 'storage', type: 'access_key', accessKeyId: 'AKIAEXEMPLO0000002', secretAccessKey: 'x', endpoint: 'http://127.0.0.1:9' }, 'admin')).statusCode, 400, 'endpoint without region');
    const locations: Record<string, string> = {};
    for (const [name, url, credential] of [['lake', 's3://lake-bucket/landing', 'lake_keys'], ['plain', 's3://plain-bucket/landing', 'plain_keys']] as const) {
      r = await w.call('POST', '/v1/external-locations', { name, url, credential }, 'admin');
      assert.equal(r.statusCode, 201, r.body);
      locations[name] = r.json().ref.id;
      await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: `xr-admin-${name}`, workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'external-location', id: locations[name]! }, operations: ['read', 'use'] }));
    }
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'ext' }, 'admin')).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/ext/schemas', { name: 'raw' }, 'admin')).statusCode, 201);
    // This world does not have internal storage (volume managed routes respond 503): volumes are born through the service door, which
    // external volume does not use (internal S3 is never called).
    const volumes = createVolumesService({ catalog: w.catalog, policy: w.policy, s3: new Proxy({}, { get: () => () => { throw new Error('armazenamento interno chamado'); } }) as unknown as S3Client });
    const admin = identityOf(A, 'admin', { groups: ['admin'] });
    const volume = (name: string, storageLocation?: string) => w.app.withTenant(A, async s => unwrap(await volumes.create(s, admin, 'ext', 'raw', storageLocation ? { name, volumeType: 'EXTERNAL', storageLocation } : { name }, { requestId: 'xr', key: `xr-${name}` })).ref.id);
    const files = await volume('files', 's3://lake-bucket/landing/files'), plain = await volume('plain_files', 's3://plain-bucket/landing/files'), managed = await volume('managed');
    // ana: READ and WRITE VOLUME; bob: only READ VOLUME; chrys: nothing in volume.
    await w.app.withTenant(A, async s => {
      for (const kind of ['catalog', 'schema']) for (const who of ['ana', 'bob', 'cris']) await publishPolicy(s, adminContext(A, WS), { policyId: `xr-${who}-${kind}-read`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind }, operations: ['read'] });
      for (const id of [files, plain, managed]) await publishPolicy(s, adminContext(A, WS), { policyId: `xr-ana-${id}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'volume', id }, operations: ['read', 'write'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'xr-bob-files', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'volume', id: files }, operations: ['read'] });
    });
    const base = `/v1/volumes/${files}/external-operations`;

    // No token: 401 before reading the body.
    assert.equal((await w.call('POST', base, { kind: 'list' }, null)).statusCode, 401);
    // year list: 202, Location of operation, queued; GET returns the same operation; content only exists for read completed (404).
    r = await w.call('POST', base, { kind: 'list', path: 'dir' }, 'ana', { 'idempotency-key': 'xr-list-1' });
    assert.equal(r.statusCode, 202, r.body);
    const listed = r.json();
    assert.deepEqual([listed.kind, listed.path, listed.state, listed.outcome, listed.volume.id], ['list', 'dir', 'queued', null, files]);
    assert.equal(r.headers.location, `${base}/${listed.ref.id}`);
    const again = await w.call('POST', base, { kind: 'list', path: 'dir' }, 'ana', { 'idempotency-key': 'xr-list-1' });
    assert.deepEqual([again.statusCode, again.json().ref.id], [202, listed.ref.id], 'the same Idempotency-Key returns the same operation');
    assert.equal((await w.call('POST', base, { kind: 'list', path: 'outro' }, 'ana', { 'idempotency-key': 'xr-list-1' })).statusCode, 409, 'the same key with another request is conflict');
    r = await w.call('GET', `${base}/${listed.ref.id}`, undefined, 'ana');
    assert.deepEqual([r.statusCode, r.json().ref.id, r.json().state, r.headers['cache-control']], [200, listed.ref.id, 'queued', 'no-store']);
    assert.equal((await w.call('GET', `${base}/${listed.ref.id}/content`, undefined, 'ana')).statusCode, 404);
    // Upload: abstract matches the bytes; the text of the file does not return in response.
    const bytes = Buffer.from('id,region\n1,sul\n'), sha = createHash('sha256').update(bytes).digest('hex');
    r = await w.call('POST', base, { kind: 'write', path: 'dir/new.csv', content: bytes.toString('base64'), sha256: sha }, 'ana');
    assert.equal(r.statusCode, 202, r.body);
    assert.ok(!r.body.includes(bytes.toString('base64')), 'the content sent does not return');
    assert.equal((await w.call('POST', base, { kind: 'write', path: 'dir/bad.csv', content: bytes.toString('base64'), sha256: '0'.repeat(64) }, 'ana')).statusCode, 400);

    // bob (READ VOLUME): list and drop; send and delete are 403; do not see the operation of the ana (404).
    assert.equal((await w.call('POST', base, { kind: 'read', path: 'dir/notes.txt' }, 'bob')).statusCode, 202);
    assert.equal((await w.call('POST', base, { kind: 'write', path: 'b.csv', content: bytes.toString('base64'), sha256: sha }, 'bob')).statusCode, 403);
    assert.equal((await w.call('POST', base, { kind: 'delete', path: 'dir/notes.txt' }, 'bob')).statusCode, 403);
    // R4D (CAT-26): Create and delete folder changes the buffer: WRITE VOLUME (bob, 403; chris, 404); ana creates folder by the same route (202).
    for (const kind of ['create_directory', 'delete_directory']) {
      assert.equal((await w.call('POST', base, { kind, path: 'pasta-do-bob' }, 'bob')).statusCode, 403, kind);
      assert.equal((await w.call('POST', base, { kind, path: 'pasta-da-cris' }, 'cris')).statusCode, 404, kind);
      assert.equal((await w.call('POST', base, { kind, path: 'dir/' }, 'ana')).statusCode, 400, kind);
    }
    r = await w.call('POST', base, { kind: 'create_directory', path: 'dir/novos' }, 'ana', { 'idempotency-key': 'xr-mkdir-1' });
    assert.deepEqual([r.statusCode, r.json().kind, r.json().path, r.json().state], [202, 'create_directory', 'dir/novos', 'queued'], r.body);
    assert.equal((await w.call('GET', `${base}/${listed.ref.id}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', `${base}/${listed.ref.id}/content`, undefined, 'bob')).statusCode, 404);
    // Cris does not see the volume: 404, as if it did not exist.
    assert.equal((await w.call('POST', base, { kind: 'list' }, 'cris')).statusCode, 404);
    assert.equal((await w.call('GET', `${base}/${listed.ref.id}`, undefined, 'cris')).statusCode, 404);

    // Path outside the volume: absolute, with .., with %, with bar at end or empty.
    for (const path of ['../other/x.csv', '/landing/other/x.csv', 'dir/../../x.csv', 'dir/%2e%2e/x', 'dir/', ''])
      assert.equal((await w.call('POST', base, { kind: 'read', path }, 'ana')).statusCode, 400, path);
    assert.equal((await w.call('POST', base, { kind: 'move', path: 'a' }, 'ana')).statusCode, 400);
    // Credential without S3 server and managed volume: 422, no execution.
    r = await w.call('POST', `/v1/volumes/${plain}/external-operations`, { kind: 'list' }, 'ana');
    assert.deepEqual([r.statusCode, r.json().details?.[0]?.field], [422, 'credential']);
    assert.equal((await w.call('POST', `/v1/volumes/${managed}/external-operations`, { kind: 'list' }, 'ana')).statusCode, 422);
    // Another tenant: the same volume and the same operation do not exist there.
    assert.equal((await w.call('POST', base, { kind: 'list' }, 'ana', {}, B)).statusCode, 404);
    assert.equal((await w.call('GET', `${base}/${listed.ref.id}`, undefined, 'ana', {}, B)).statusCode, 404);

    // Only accepted operations were recorded (list, upload, bob read, ana folder), each with its execution; no secret in them.
    const rows = await w.app.withTenant(A, s => s.query<{ kind: string; who: string; run: boolean }>("SELECT kind, principal->>'subjectId' AS who, run_id IS NOT NULL AS run FROM dados.external_volume_operations ORDER BY created_at, kind"));
    assert.deepEqual(rows.rows.map(row => [row.kind, row.who, row.run]).sort(), [['create_directory', 'ana', true], ['list', 'ana', true], ['read', 'bob', true], ['write', 'ana', true]]);
    assert.equal((await w.db.admin.query("SELECT 1 FROM dados.external_volume_operations t WHERE to_jsonb(t)::text LIKE '%segredo-de-teste-r3a%'")).rowCount, 0);
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT 1 FROM dados.external_volume_operations'))).rowCount, 0);
  } finally { await w.close(); }
});
