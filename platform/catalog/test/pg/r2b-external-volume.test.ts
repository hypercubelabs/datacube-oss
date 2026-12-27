// DAT-264 (CAT-26): External volume. The path is below an external location; create asks CREATE EXTERNAL VOLUME (the `use` operation of
// the location) and create volume in schema. External volume paths do not overlap with another volume or the managed location of a schema;
// the external volume files stay in the external buffer, then list, create folder and send respond 422 without touching the storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVolumesService } from '@datacube/volumes';
import type { S3Client } from '@datacube/storage';
import { createCatalogService, unwrap } from '../../src/index.ts';
import { A, B, buildWorld, ctx, human, refusalOf } from './world.ts';

test('CAT-26: external volume below external location, with permission, overlay, rejected files and other tenant', async () => {
  const w = await buildWorld(), owner = human('admin', A, ['admins']), bob = human('bob');
  const options = { cursorKey: w.cursorKey, policy: { versionKey: w.policyKey }, publisher: w.publisher };
  const cat = createCatalogService(options);
  // S3 that fails any call: no external volume operation can reach the storage.
  const s3 = new Proxy({}, { get: () => () => { throw new Error('storage cannot be called'); } }) as unknown as S3Client;
  const volumes = createVolumesService({ catalog: cat, policy: options.policy, s3 });
  try {
    for (const kind of ['catalog', 'schema']) await w.rule(A, { policyId: 'owner-' + kind, subject: { kind: 'human', id: 'admin' }, resource: { kind }, operations: ['create', 'read', 'write', 'create_volume'] });
    await w.rule(A, { policyId: 'bob-schema', subject: { kind: 'human', id: 'bob' }, resource: { kind: 'schema' }, operations: ['read', 'create_volume'] });
    await w.rule(A, { policyId: 'bob-catalog', subject: { kind: 'human', id: 'bob' }, resource: { kind: 'catalog' }, operations: ['read'] });
    unwrap(await w.run(A, s => cat.createCatalog(s, owner, { name: 'ev' }, 'catalog', ctx)));
    unwrap(await w.run(A, s => cat.createSchema(s, owner, 'ev', { name: 's' }, 'schema', ctx)));
    // Metastore (CAT-01) credentials and locations enter as lines, with the permission of use given to the owner by policy.
    const location = await w.run(A, async s => {
      await s.query("INSERT INTO dados.storage_credentials(tenant_id,workspace_id,credential_id,name,purpose,credential_type,role_arn,owner_subject_id,owner_kind,created_by) VALUES($1,$2,'cred-1','role','storage','aws_iam_role','arn:aws:iam::123456789012:role/x','admin','human','admin')", [A, owner.principal.workspaceId]);
      await s.query("INSERT INTO dados.external_locations(tenant_id,workspace_id,location_id,name,url,credential_id,owner_subject_id,owner_kind,created_by) VALUES($1,$2,'loc-1','landing','s3://landing-bucket/raw','cred-1','admin','human','admin')", [A, owner.principal.workspaceId]);
      return 'loc-1';
    });
    await w.rule(A, { policyId: 'admin-landing', subject: { kind: 'human', id: 'admin' }, resource: { kind: 'external-location', id: location }, operations: ['read', 'use'] });
    const create = (who: typeof owner, body: unknown, key: string, tenant = A) => w.run(tenant, s => volumes.create(s, who, 'ev', 's', body, { ...ctx, key }));

    const created = unwrap(await create(owner, { name: 'files', volumeType: 'EXTERNAL', storageLocation: 's3://landing-bucket/raw/files/' }, 'v1'));
    assert.deepEqual([created.volumeType, created.storageLocation], ['EXTERNAL', 's3://landing-bucket/raw/files']);
    assert.deepEqual(unwrap(await create(owner, { name: 'files', volumeType: 'EXTERNAL', storageLocation: 's3://landing-bucket/raw/files/' }, 'v1')).ref.id, created.ref.id, 'the same key returns the same volume');
    const managed = unwrap(await create(owner, { name: 'local' }, 'v2'));
    assert.deepEqual([managed.volumeType, managed.storageLocation], ['MANAGED', null]);

    // Overlay (inside, above and equal), outside any location, ".." and tipo/caminho undiscounted.
    for (const [path, status] of [['s3://landing-bucket/raw/files/sub', 409], ['s3://landing-bucket/raw', 409], ['s3://landing-bucket/raw/files', 409], ['s3://other-bucket/x', 400], ['s3://landing-bucket/raw/../x', 400]] as const)
      assert.equal((await refusalOf(create(owner, { name: 'again', volumeType: 'EXTERNAL', storageLocation: path }, 'again-' + path))).status, status, path);
    assert.equal((await refusalOf(create(owner, { name: 'x1', volumeType: 'EXTERNAL' }, 'x1'))).status, 400);
    assert.equal((await refusalOf(create(owner, { name: 'x2', storageLocation: 's3://landing-bucket/raw/x2' }, 'x2'))).status, 400);
    // The managed location of a schema cannot fall into the external volume either.
    assert.equal((await refusalOf(w.run(A, s => cat.createSchema(s, owner, 'ev', { name: 's2', storageRoot: 's3://landing-bucket/raw/files/s2' }, 'schema-2', ctx)))).status, 409);

    // External Volume Files: 422 (capability_unsupported), without calling the storage; managed follows normal.
    for (const call of [
      () => w.run(A, s => volumes.listEntries(s, owner, created.ref.id, '', {}, ctx)),
      () => w.run(A, s => volumes.directory(s, owner, created.ref.id, { path: 'a' }, { ...ctx, key: 'dir', revision: 1 })),
      () => w.run(A, s => volumes.createUpload(s, owner, created.ref.id, { path: 'a.csv', sizeBytes: 3 }, { ...ctx, key: 'up', revision: 1 })),
      () => w.run(A, s => volumes.readFile(s, owner, created.ref.id, 'a.csv', ctx)),
    ]) {
      const refusal = await refusalOf(call());
      assert.deepEqual([refusal.status, refusal.code], [422, 'capability_unsupported']);
    }
    assert.deepEqual(unwrap(await w.run(A, s => volumes.listEntries(s, owner, managed.ref.id, '', {}, ctx))).items, []);

    // bob creates volume in schema, but without `read` in location the path responds as nonexistent (400); with `read` and without `use`, 403.
    assert.equal((await refusalOf(create(bob, { name: 'bob_files', volumeType: 'EXTERNAL', storageLocation: 's3://landing-bucket/raw/bob' }, 'bob-1'))).status, 400);
    await w.rule(A, { policyId: 'bob-landing', subject: { kind: 'human', id: 'bob' }, resource: { kind: 'external-location', id: location }, operations: ['read'] });
    assert.equal((await refusalOf(create(bob, { name: 'bob_files', volumeType: 'EXTERNAL', storageLocation: 's3://landing-bucket/raw/bob' }, 'bob-2'))).status, 403);
    assert.equal((await w.run(A, s => s.query("SELECT count(*)::int AS n FROM dados.volumes WHERE tenant_id=$1 AND name='bob_files'", [A]))).rows[0]?.n, 0);

    // Another tenant: A location does not exist there (nor does schema).
    assert.equal((await refusalOf(create(human('admin', B, ['admins']), { name: 'files', volumeType: 'EXTERNAL', storageLocation: 's3://landing-bucket/raw/b' }, 'b-1', B))).status, 404);
    const stored = (await w.run(A, s => s.query<{ volume_type: string; storage_location: string; external_location_id: string }>('SELECT volume_type, storage_location, external_location_id FROM dados.volumes WHERE tenant_id=$1 AND volume_id=$2', [A, created.ref.id]))).rows[0];
    assert.deepEqual(stored, { volume_type: 'EXTERNAL', storage_location: 's3://landing-bucket/raw/files', external_location_id: location });
  } finally { await w.close(); }
});
