// DAT-264 (CAT-24): Volume policies tab. /v1/policies accepts the volume scope only to list what is worth in it: DENY policies ... FOR VOLUMES
// inherited from schema, catalog and metastore. Policy is not created in volume (as in reference); the refusal of management is valid on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { abacDeniesAccessControl } from '@datacube/policy';
import { createVolumesService } from '@datacube/volumes';
import type { S3Client } from '@datacube/storage';
import { createCatalogService, createDataPoliciesService, unwrap } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, human, refusalOf } from './world.ts';

test('CAT-24: Volume policies lists only inherited volume policies; read and write refused outside the owner', async () => {
  const w = await buildWorld(), owner = human('admin', A, ['admins']), bob = human('bob'), carol = human('carol');
  const options = { cursorKey: w.cursorKey, policy: { versionKey: w.policyKey }, publisher: w.publisher };
  const cat = createCatalogService(options), policies = createDataPoliciesService({ policy: options.policy });
  try {
    for (const kind of ['catalog', 'schema']) await w.rule(A, { policyId: 'owner-' + kind, subject: { kind: 'human', id: 'admin' }, resource: { kind }, operations: ['create', 'read', 'write', 'create_volume'] });
    unwrap(await w.run(A, s => cat.createCatalog(s, owner, { name: 'vp' }, 'catalog', ctx)));
    unwrap(await w.run(A, s => cat.createSchema(s, owner, 'vp', { name: 's' }, 'schema', ctx)));
    const volumes = createVolumesService({ catalog: cat, policy: options.policy, s3: {} as unknown as S3Client });
    const volume = unwrap(await w.run(A, s => volumes.create(s, owner, 'vp', 's', { name: 'files' }, { ...ctx, key: 'volume' })));
    const securable = 'volume:' + volume.ref.id;

    // No policy: empty list, with and without inheritance.
    assert.deepEqual(await w.run(A, s => policies.list(s, owner, securable, true, undefined, ctx)), { items: [] });
    await w.run(A, s => policies.save(s, owner, null, { name: 'Sem gestao de volumes', type: 'deny', securable: 'schema:vp.s', forType: 'volume', toPrincipals: ['bob'] }, null, 'deny-volume', ctx));
    await w.run(A, s => policies.save(s, owner, null, { name: 'Sem gestao de tabelas', type: 'deny', securable: 'catalog:vp', forType: 'table', toPrincipals: ['bob'] }, null, 'deny-table', ctx));

    // In the volume appears only the volume, marked as inherited from schema; the table (in the catalogue) does not apply to volume.
    const listed = await w.run(A, s => policies.list(s, owner, securable, true, undefined, ctx));
    assert.deepEqual(listed.items.map(p => [p.name, p.inheritedFrom]), [['Sem gestao de volumes', 'schema:vp.s']]);
    assert.deepEqual(await w.run(A, s => policies.list(s, owner, securable, false, undefined, ctx)), { items: [] });
    assert.deepEqual((await w.run(A, s => policies.list(s, owner, securable, true, 'row_filter', ctx))).items, []);
    // In schema the two continue (the table is inherited from the catalog): the filter is only of volume scope.
    assert.deepEqual((await w.run(A, s => policies.list(s, owner, 'schema:vp.s', true, undefined, ctx))).items.map(p => p.name).sort(), ['Sem gestao de tabelas', 'Sem gestao de volumes']);

    // The policy is valid on the server: bob does not generate volume access; carol (outside TO) is not affected.
    assert.equal(await w.run(A, s => abacDeniesAccessControl(s, bob, WS, 'volume', volume.ref.id)), true);
    assert.equal(await w.run(A, s => abacDeniesAccessControl(s, carol, WS, 'volume', volume.ref.id)), false);

    // Without READ METADATA or MANAGE in volume: 404 (does not distinguish from "does not exist"). Another tenant: 404. Missing volume: 404.
    assert.equal((await refusalOf(w.run(A, s => policies.list(s, bob, securable, true, undefined, ctx)))).status, 404);
    assert.equal((await refusalOf(w.run(B, s => policies.list(s, human('admin', B, ['admins']), securable, true, undefined, ctx)))).status, 404);
    assert.equal((await refusalOf(w.run(A, s => policies.list(s, owner, 'volume:00000000-0000-4000-8000-000000000000', true, undefined, ctx)))).status, 404);
    // Policy is not created in volume: the scope is catalog, schema or table.
    assert.equal((await refusalOf(w.run(A, s => policies.save(s, owner, null, { name: 'No volume', type: 'deny', securable, forType: 'volume', toPrincipals: ['bob'] }, null, 'deny-on-volume', ctx)))).status, 400);
    assert.equal((await w.run(A, s => s.query("SELECT count(*)::int AS n FROM dados.data_policies WHERE securable_kind='volume'"))).rows[0]?.n, 0);
  } finally { await w.close(); }
});
