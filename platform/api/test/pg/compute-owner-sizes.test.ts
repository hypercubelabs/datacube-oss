// DAT-279 (CMP-07, CMP-08, CMP-09): SQL warehouse's SQL and "Assign new owner" form sizes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { adminContext } from '@datacube/runs/testing';
import { isValid } from '@datacube/contracts-ts';
import { A, WS, buildRunsWorld } from './runs-world.ts';

test('SQL warehouse: Installation sizes, recorded tags and channel and owner swaps only by owner or administrator', async (t) => {
  process.env.DATACUBE_COMPUTE_MEMORY_BYTES = String(512 * 1024 ** 2);
  process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS = '2';
  process.env.DATACUBE_MAX_PARALLEL = '2';
  const w = await buildRunsWorld();
  t.after(() => w.close());
  const ctx = adminContext(A, WS);
  await w.app.withTenant(A, async s => {
    await grantMembership(s, { actor: ctx.actor, requestId: 'seed' }, { workspaceId: WS, subjectId: 'dora', subjectKind: 'human', groups: ['admin'] });
    await publishPolicy(s, ctx, { policyId: 'create-pool', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'compute_pool', id: 'create' }, operations: ['create'] });
  });
  const ana = await w.user('ana'), bob = await w.user('bob'), carol = await w.user('carol'), dora = await w.user('dora');
  const headers = (key: string, match?: string) => ({ 'idempotency-key': key, ...(match ? { 'if-match': match } : {}) });

  // CMP-07: The size table is from the server; each one says if the installation accepts and, if not, what limit bar.
  const sizes = await w.req('GET', '/v1/engines/python-sandbox/sizes', ana);
  assert.equal(sizes.status, 200, sizes.raw);
  assert.ok(isValid('ComputeSizePage', sizes.body));
  assert.deepEqual(sizes.body.items.map((i: any) => i.name), ['2X-Small', 'X-Small', 'Small', 'Medium', 'Large', 'X-Large', '2X-Large', '3X-Large', '4X-Large', '5X-Large']);
  const size = (name: string) => sizes.body.items.find((i: any) => i.name === name);
  // 512 MiB for 2 queries at the same time: 256 MiB per query; Python engine accepts up to 2 GiB.
  assert.deepEqual([size('2X-Small').available, size('2X-Small').limit], [true, null]);
  assert.deepEqual([size('X-Small').available, size('X-Small').limit], [false, 'installation']);
  assert.deepEqual([size('Medium').available, size('Medium').limit], [false, 'installation']);
  assert.deepEqual([size('Large').available, size('Large').limit], [false, 'engine']);
  assert.equal(sizes.body.maxMemoryBytes, 256 * 1024 ** 2);
  // With more capacity, the same route offers more sizes.
  process.env.DATACUBE_COMPUTE_MEMORY_BYTES = String(4 * 1024 ** 3);
  const larger = await w.req('GET', '/v1/engines/python-sandbox/sizes', ana);
  assert.deepEqual(larger.body.items.filter((i: any) => i.available).map((i: any) => i.name), ['2X-Small', 'X-Small', 'Small', 'Medium']);
  process.env.DATACUBE_COMPUTE_MEMORY_BYTES = String(512 * 1024 ** 2);
  // Anyone who doesn't read the engine doesn't find out it exists.
  assert.equal((await w.req('GET', '/v1/engines/python-sandbox/sizes', bob)).status, 404);
  assert.equal((await w.req('GET', '/v1/engines/nao-existe/sizes', ana)).status, 404);
  assert.equal((await w.req('GET', '/v1/engines/python-sandbox/sizes', null)).status, 401);

  // CMP-08: Tags return in reading. An engine outside the SQL family cannot turn Preview.
  const base = { engineId: 'python-sandbox', name: 'SQL com tags', profile: { memoryBytes: 128 * 1024 ** 2, cpuMillis: 10000, timeoutSeconds: 60 }, maxConcurrentRuns: 1, maxQueuedRuns: 10, autoStopMinutes: 10 };
  const unsupported = await w.req('POST', '/v1/compute-pools', ana, { body: { ...base, channel: 'CHANNEL_NAME_PREVIEW' }, headers: headers('unsupported-channel') });
  assert.equal(unsupported.status, 422, unsupported.raw);
  const created = await w.req('POST', '/v1/compute-pools', ana, { body: { ...base, tags: [{ key: 'equipe', value: 'acervo' }] }, headers: headers('tags-create') });
  assert.equal(created.status, 201, created.raw);
  assert.deepEqual(created.body.tags, [{ key: 'equipe', value: 'acervo' }]);
  assert.equal(created.body.channel, 'CHANNEL_NAME_CURRENT');
  assert.deepEqual(created.body.owner, { kind: 'human', id: 'ana' });
  const url = '/v1/compute-pools/' + created.body.ref.id;
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.compute_pools SET channel='CHANNEL_NAME_PREVIEW' WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3", [A, WS, created.body.ref.id]));
  assert.equal((await w.req('GET', url, ana)).body.channel, 'CHANNEL_NAME_CURRENT', 'legacy metadata does not alter the real runtime');
  const plain = await w.req('POST', '/v1/compute-pools', ana, { body: { ...base, name: 'sem tags' }, headers: headers('plain-create') });
  assert.deepEqual([plain.body.tags, plain.body.channel], [[], 'CHANNEL_NAME_CURRENT']);
  let current = await w.req('GET', url, ana);
  assert.equal((await w.req('PATCH', url, ana, { body: { tags: [{ key: 'a', value: '1' }, { key: 'a', value: '2' }] }, headers: headers('dup-tags', current.headers.etag) })).status, 400);
  assert.equal((await w.req('PATCH', url, ana, { body: { tags: [{ key: ' a', value: '1' }] }, headers: headers('space-tag', current.headers.etag) })).status, 400);
  assert.equal((await w.req('PATCH', url, ana, { body: { channel: 'CHANNEL_NAME_BETA' }, headers: headers('bad-channel', current.headers.etag) })).status, 400);
  const edited = await w.req('PATCH', url, ana, { body: { tags: [{ key: 'equipe', value: 'acervo' }, { key: 'custo', value: '' }], channel: 'CHANNEL_NAME_CURRENT' }, headers: headers('tags-edit', current.headers.etag) });
  assert.equal(edited.status, 200, edited.raw);
  current = await w.req('GET', url, ana);
  assert.deepEqual(current.body.tags, [{ key: 'equipe', value: 'acervo' }, { key: 'custo', value: '' }]);
  assert.equal(current.body.channel, 'CHANNEL_NAME_CURRENT');
  // Those who only read the pool (carol, by the analytics group) do not change the tags.
  assert.equal((await w.req('PATCH', url, carol, { body: { tags: [] }, headers: headers('carol-tags', current.headers.etag) })).status, 403);

  // CMP-09: Assign new owner.
  const owner = url + '/owner';
  const to = (kind: string, id: string) => ({ owner: { kind, id } });
  // Without reading: 404; with reading and without being owner or administrator: 403 (audited), nothing changes.
  assert.equal((await w.req('PUT', owner, bob, { body: to('human', 'bob'), headers: headers('bob-takes', current.headers.etag) })).status, 404);
  assert.equal((await w.req('PUT', owner, carol, { body: to('human', 'carol'), headers: headers('carol-takes', current.headers.etag) })).status, 403);
  const denied = await w.testDb.admin.query("SELECT subject_id FROM fundacao.audit WHERE operation='compute_pool.owner' AND decision='denied'");
  assert.deepEqual(denied.rows.map(r => r.subject_id), ['carol']);
  // If-Match and Idempotency-Key are mandatory; old revision is conflict; group, outside person and open body are refused.
  assert.equal((await w.req('PUT', owner, ana, { body: to('human', 'bob'), headers: { 'idempotency-key': 'no-match' } })).status, 400);
  assert.equal((await w.req('PUT', owner, ana, { body: to('human', 'bob'), headers: headers('old-match', '"1"') })).status, 409);
  assert.equal((await w.req('PUT', owner, ana, { body: to('group', 'analysts'), headers: headers('group-owner', current.headers.etag) })).status, 400);
  assert.equal((await w.req('PUT', owner, ana, { body: to('human', 'zed'), headers: headers('outsider', current.headers.etag) })).status, 400);
  assert.equal((await w.req('PUT', owner, ana, { body: { ...to('human', 'bob'), extra: true }, headers: headers('open-body', current.headers.etag) })).status, 400);
  assert.deepEqual((await w.req('GET', url, ana)).body.owner, { kind: 'human', id: 'ana' });
  // Owner passes the warehouse to bob: whoever created it continues in createdBy, the manager of the owner goes to bob.
  const moved = await w.req('PUT', owner, ana, { body: to('human', 'bob'), headers: headers('ana-gives', current.headers.etag) });
  assert.equal(moved.status, 200, moved.raw);
  assert.ok(isValid('ComputePool', moved.body));
  assert.deepEqual([moved.body.owner, moved.body.createdBy], [{ kind: 'human', id: 'bob' }, 'ana']);
  assert.equal(moved.headers.etag, `"${moved.body.revision}"`);
  const replay = await w.req('PUT', owner, ana, { body: to('human', 'bob'), headers: headers('ana-gives', current.headers.etag) });
  assert.deepEqual([replay.status, replay.body.revision], [200, moved.body.revision]);
  const permissions = await w.req('GET', '/v1/permissions/compute_pool/' + created.body.ref.id, bob);
  assert.equal(permissions.status, 200, permissions.raw);
  assert.equal(permissions.body.ownerSubjectId, 'bob');
  assert.ok(permissions.body.grants.some((g: any) => g.owner && g.principal.id === 'bob'));
  // The other rules remain: carol continues reading by the group; ana stopped managing (still reads by the group analytics).
  assert.equal((await w.req('GET', url, carol)).status, 200);
  current = await w.req('GET', url, bob);
  assert.equal(current.status, 200);
  // Editing the warehouse also asks for engine reading (the rule that already existed); bob gets only this reading.
  await w.app.withTenant(A, s => publishPolicy(s, ctx, { policyId: 'bob-read-engine', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'engine' }, operations: ['read'] }));
  assert.equal((await w.req('PATCH', url, ana, { body: { name: 'de ana' }, headers: headers('ana-after', current.headers.etag) })).status, 403);
  const bobEdit = await w.req('PATCH', url, bob, { body: { name: 'de bob' }, headers: headers('bob-after', current.headers.etag) });
  assert.equal(bobEdit.status, 200, bobEdit.raw);
  // The workspace administrator exchanges the owner of any warehouse, including a service account.
  const admin = await w.req('PUT', owner, dora, { body: to('service', 'svc-other'), headers: headers('admin-moves', bobEdit.headers.etag) });
  assert.equal(admin.status, 200, admin.raw);
  assert.deepEqual(admin.body.owner, { kind: 'service', id: 'svc-other' });
  // Bob only read by the rules of the owner, which went to the service account: the warehouse goes away for him.
  assert.equal((await w.req('PUT', owner, bob, { body: to('human', 'bob'), headers: headers('bob-back', admin.headers.etag) })).status, 404);
  assert.equal((await w.req('GET', url, bob)).status, 404);
  const audit = await w.testDb.admin.query("SELECT subject_id, resource_id FROM fundacao.audit WHERE operation='compute_pool.owner' AND decision='allowed' ORDER BY occurred_at");
  assert.deepEqual(audit.rows.map(r => [r.subject_id, r.resource_id]), [['ana', created.body.ref.id], ['dora', created.body.ref.id]]);
  assert.deepEqual(w.unexpected, []);
});
