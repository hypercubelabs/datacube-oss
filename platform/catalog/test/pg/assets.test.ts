// Workspace assets and versions: creation, reading, change, exclusion, idempotence, search index in the same transaction and
// isolation between tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { WorkspaceAsset } from '@datacube/contracts-ts';
import { Denied, unwrap } from '../../src/index.ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS, buildWorld, ctx, digestOf, human, identityOf, principal, refusalOf } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) {
    await w.rule(tenant, { policyId: 'ana-read', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id'] });
    await w.rule(tenant, { policyId: 'ana-read-folders', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'folder' }, operations: ['read'] });
  }
});
after(async () => { await w.close(); });

const ana = human('ana');
const admin = human('admin', A, ['admins']);
const titles = async (q: string, who = ana, tenant = A) => (await w.run(tenant, s => w.search.query(s, who, { q }, ctx))).items.map(item => item.title);
const body = (name: string, extra: Record<string, unknown> = {}) => ({ parent: null, kind: 'dataset', name, classification: 'internal', ...extra });
const create = (name: string, key: string, who = admin, tenant = A, extra: Record<string, unknown> = {}) => w.run(tenant, s => w.catalog.createAsset(s, who, body(name, extra), key, ctx));
const rows = async (sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;

test('creates a valid asset (ref, owner coming from server, revision 1) and it enters the search for the same transaction', async () => {
  const asset = unwrap(await create('Vendas mensais do catálogo', 'k-1')) as WorkspaceAsset;
  assert.ok(isValid('WorkspaceAsset', asset));
  assert.equal(asset.revision, 1);
  assert.equal(asset.ownerSubjectId, 'admin');
  assert.deepEqual([asset.ref.tenantId, asset.ref.workspaceId, asset.ref.kind, asset.ref.version], [A, WS, 'dataset', 'r1']);
  assert.equal(asset.parent, null);
  assert.ok((await titles('catálogo')).includes('Vendas mensais do catálogo'));
  // The index was recorded in the same transaction as the creation: there is no asset without input or entry without asset.
  const indexed = await rows("SELECT resource_version, source_revision FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2", [A, asset.ref.id]);
  assert.deepEqual(indexed, [{ resource_version: 'r1', source_revision: '1' }]);
});

test('the body does not choose owner, tenant or revision: extra fields and invalid name are 400 and nothing is recorded', async () => {
  const before = (await rows('SELECT count(*)::int AS n FROM fundacao.assets'))[0].n;
  for (const bad of [body('x', { ownerSubjectId: 'outro' }), body('x', { tenantId: B }), body('x', { revision: 9 }), body('', {}), body('a\u0000b'), body('x', { kind: 'segredo' }), body('x', { classification: 'secret' }), null, 'texto']) {
    const refusal = await refusalOf(w.run(A, s => w.catalog.createAsset(s, admin, bad, `k-bad-${Math.random()}`, ctx)));
    assert.equal(refusal.status, 400, JSON.stringify(bad));
  }
  assert.equal((await rows('SELECT count(*)::int AS n FROM fundacao.assets'))[0].n, before);
});

test('without rule of creation politics denies (403) and the path of denial survives', async () => {
  const outcome = await w.run(A, s => w.catalog.createAsset(s, ana, body('Proibido'), 'k-deny', ctx));
  assert.ok(outcome instanceof Denied);
  assert.equal(outcome.refusal.status, 403);
  assert.deepEqual(await rows("SELECT count(*)::int AS n FROM fundacao.assets WHERE name = 'Proibido'"), [{ n: 0 }]);
  const trail = await rows("SELECT decision, operation FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = 'ana' AND decision = 'denied'", [A]);
  assert.ok(trail.some(row => row.operation === 'policy.check'));
});

test('parent folder: the child points to the folder; nonexistent parent, other tenant or non-paste is refused', async () => {
  const folder = unwrap(await create('Projeto', 'k-folder', admin, A, { kind: 'folder' })) as WorkspaceAsset;
  const child = unwrap(await create('Dentro da pasta', 'k-child', admin, A, { parent: folder.ref })) as WorkspaceAsset;
  assert.equal(child.parent?.id, folder.ref.id);
  const missing = await refusalOf(create('Órfão', 'k-orphan', admin, A, { parent: { ...folder.ref, id: 'nao-existe' } }));
  assert.equal(missing.status, 404);
  const notFolder = await refusalOf(create('Filho de dataset', 'k-nf', admin, A, { parent: { ...child.ref, kind: 'dataset' } }));
  assert.equal(notFolder.status, 400);
  const crossTenant = await refusalOf(create('Filho cruzado', 'k-cross', admin, A, { parent: { ...folder.ref, tenantId: B } }));
  assert.equal(crossTenant.status, 403);
  // Tenant B folder referenced from the tenant A: id does not exist in A (RLS), never becomes child.
  const folderB = unwrap(await create('Pasta de B', 'k-folder-b', human('admin', B, ['admins']), B, { kind: 'folder' })) as WorkspaceAsset;
  const viaB = await refusalOf(create('Filho da pasta de B', 'k-viab', admin, A, { parent: { ...folderB.ref, tenantId: A } }));
  assert.equal(viaB.status, 404);
});

test('Idempotency-Key: same key and same body return the same asset; different body is 409; other subject has another scope', async () => {
  const first = unwrap(await create('Idempotente', 'k-idem')) as WorkspaceAsset;
  const again = unwrap(await create('Idempotente', 'k-idem')) as WorkspaceAsset;
  assert.deepEqual(again, first);
  assert.deepEqual(await rows("SELECT count(*)::int AS n FROM fundacao.assets WHERE name = 'Idempotente'"), [{ n: 1 }]);
  const conflict = await refusalOf(create('Idempotente (outro)', 'k-idem'));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, 'idempotency_conflict');
  const other = unwrap(await create('Idempotente', 'k-idem', human('admin2', A, ['admins']))) as WorkspaceAsset;
  assert.notEqual(other.ref.id, first.ref.id);
});

test('reading by id: policy first; denied and nonexistent respond equal (404)', async () => {
  const asset = unwrap(await create('Leitura', 'k-read')) as WorkspaceAsset;
  const read = unwrap(await w.run(A, s => w.catalog.getAsset(s, ana, asset.ref.id, ctx)));
  assert.deepEqual(read, asset);
  const denied = await refusalOf(w.run(A, s => w.catalog.getAsset(s, human('bob'), asset.ref.id, ctx)));
  const missing = await refusalOf(w.run(A, s => w.catalog.getAsset(s, human('bob'), 'nao-existe', ctx)));
  assert.deepEqual([denied.status, denied.code, denied.details], [404, 'not_found', []]);
  assert.deepEqual([missing.status, missing.code, missing.details], [404, 'not_found', []]);
  // The decision denied was on the trail.
  assert.ok((await rows("SELECT 1 FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = 'bob' AND resource_id = $2 AND decision = 'denied'", [A, asset.ref.id])).length >= 1);
});

test('tenant B does not see the tenant\'s asset A: neither by id, nor in search; the same id in B does not exist', async () => {
  const asset = unwrap(await create('Segredo do tenant A', 'k-tenant')) as WorkspaceAsset;
  const zed = human('ana', B);
  const byId = await refusalOf(w.run(B, s => w.catalog.getAsset(s, zed, asset.ref.id, ctx)));
  assert.equal(byId.status, 404);
  assert.deepEqual(await titles('Segredo', zed, B), []);
  // And by version: the asset of A does not accept version coming from B.
  const version = await refusalOf(w.run(B, s => w.catalog.createVersion(s, human('admin', B, ['admins']), asset.ref.id, { branch: 'main', parent: null, manifestDigest: digestOf('a'), publish: false }, 1, 'k-b-version', ctx)));
  assert.equal(version.status, 404);
});

test('change the asset: CAS by revision, reindexing in the same transaction and old revision does not overwrite the new', async () => {
  const asset = unwrap(await create('Nome antigo', 'k-update')) as WorkspaceAsset;
  const renamed = unwrap(await w.run(A, s => w.catalog.updateAsset(s, admin, asset.ref.id, { name: 'Nome novo' }, 1, ctx))) as WorkspaceAsset;
  assert.deepEqual([renamed.name, renamed.revision, renamed.ref.version], ['Nome novo', 2, 'r2']);
  assert.deepEqual(await titles('novo'), ['Nome novo']);
  assert.deepEqual(await titles('antigo'), []);
  // Ancient base (revision 1) = 409 and nothing changes.
  const stale = await refusalOf(w.run(A, s => w.catalog.updateAsset(s, admin, asset.ref.id, { name: 'Perdido' }, 1, ctx)));
  assert.deepEqual([stale.status, stale.code], [409, 'revision_conflict']);
  assert.deepEqual(await rows("SELECT name, revision FROM fundacao.assets WHERE asset_id = $1", [asset.ref.id]), [{ name: 'Nome novo', revision: 2 }]);
  // Those who cannot write receive 404 and nothing is changed.
  const denied = await refusalOf(w.run(A, s => w.catalog.updateAsset(s, ana, asset.ref.id, { name: 'Invasor' }, 2, ctx)));
  assert.equal(denied.status, 404);
  // Empty body, invalid name and invalid revision are 400.
  for (const [change, revision] of [[{}, 2], [{ name: '' }, 2], [{ name: 'a\u0000' }, 2], [{ classification: 'x' as never }, 2], [{ name: 'ok' }, 0]] as const) {
    assert.equal((await refusalOf(w.run(A, s => w.catalog.updateAsset(s, admin, asset.ref.id, change, revision, ctx)))).status, 400);
  }
});

test('logical exclusion: no reading and search, enter the ledger and review rises', async () => {
  const asset = unwrap(await create('Para excluir', 'k-delete')) as WorkspaceAsset;
  assert.deepEqual(await titles('excluir'), ['Para excluir']);
  const result = unwrap(await w.run(A, s => w.catalog.tombstoneAsset(s, admin, asset.ref.id, 'user_request', ctx)));
  assert.equal(result.revision, 2);
  assert.deepEqual(await titles('excluir'), []);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.getAsset(s, ana, asset.ref.id, ctx)))).status, 404);
  assert.deepEqual(await rows("SELECT reason FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2", [A, asset.ref.id]), [{ reason: 'user_request' }]);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.tombstoneAsset(s, admin, asset.ref.id, 'user_request', ctx)))).status, 404);
});

test('versions: branch with CAS by parent, If-Match by asset review, published with digest and immutable', async () => {
  const asset = unwrap(await create('Com versões', 'k-versions', admin, A, { kind: 'pipeline' })) as WorkspaceAsset;
  const request = (extra: Record<string, unknown> = {}) => ({ branch: 'main', parent: null, manifestDigest: digestOf('a'), publish: true, ...extra });
  const v1 = unwrap(await w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request(), 1, 'k-v1', ctx)));
  assert.ok(isValid('Version', v1));
  assert.deepEqual([v1.ref.kind, v1.ref.id, v1.ref.version, v1.state, v1.parent, v1.digest, v1.branch], ['version', asset.ref.id, 'v1', 'published', null, digestOf('a'), 'main']);
  assert.ok(v1.publishedAt);
  // The asset has risen to revision 2 (and the index has followed).
  assert.deepEqual(await rows("SELECT revision FROM fundacao.assets WHERE asset_id = $1", [asset.ref.id]), [{ revision: 2 }]);
  assert.deepEqual(await rows("SELECT resource_version FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2", [A, asset.ref.id]), [{ resource_version: 'r2' }]);
  // If-Match velho: 409.
  const staleMatch = await refusalOf(w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ parent: v1.ref }), 1, 'k-v2-old', ctx)));
  assert.deepEqual([staleMatch.status, staleMatch.code], [409, 'revision_conflict']);
  // Wrong parent (bramo main already has v1): 409. No parent in an existing branch: 409.
  const noParent = await refusalOf(w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ manifestDigest: digestOf('b') }), 2, 'k-v2-nop', ctx)));
  assert.deepEqual([noParent.status, noParent.code], [409, 'revision_conflict']);
  const v2 = unwrap(await w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ parent: v1.ref, manifestDigest: digestOf('b'), publish: false }), 2, 'k-v2', ctx)));
  assert.deepEqual([v2.ref.version, v2.state, v2.parent?.version, v2.publishedAt], ['v2', 'draft', 'v1', undefined]);
  // New branch from v1; nonexistent parent and other asset are refused.
  const fork = unwrap(await w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ branch: 'feature', parent: v1.ref }), 3, 'k-fork', ctx)));
  assert.deepEqual([fork.branch, fork.parent?.version, fork.ref.version], ['feature', 'v1', 'v3']);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ branch: 'outro', parent: { ...v1.ref, version: 'v99' } }), 4, 'k-bad-parent', ctx)))).status, 404);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ branch: 'outro2', parent: { ...v1.ref, id: 'outro-ativo' } }), 4, 'k-other-asset', ctx)))).status, 400);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ branch: 'outro3', parent: { ...v1.ref, tenantId: B } }), 4, 'k-cross-parent', ctx)))).status, 403);
  // Label reading; nonexistent or malformed label is 404.
  assert.deepEqual(unwrap(await w.run(A, s => w.catalog.getVersion(s, admin, asset.ref.id, 'v2', ctx))), v2);
  for (const label of ['v99', 'v0', 'abc', 'v01']) assert.equal((await refusalOf(w.run(A, s => w.catalog.getVersion(s, admin, asset.ref.id, label, ctx)))).status, 404, label);
  // Repeating a completed request returns the same result even with the old If-Match.
  const replay = unwrap(await w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request({ parent: v1.ref, manifestDigest: digestOf('b'), publish: false }), 2, 'k-v2', ctx)));
  assert.deepEqual(replay, v2);
  assert.deepEqual(await rows("SELECT count(*)::int AS n FROM fundacao.versions WHERE asset_id = $1", [asset.ref.id]), [{ n: 3 }]);
  // Two simultaneous creations with the same If-Match: only one pass (the other is 409), never two versions on the same end.
  const race = await Promise.allSettled([0, 1].map(i => w.run(A, async s => unwrap(await w.catalog.createVersion(s, admin, asset.ref.id, request({ parent: v2.ref, manifestDigest: digestOf('c'), publish: false }), 4, `k-race-${i}`, ctx)))));
  assert.deepEqual(race.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  const lost = race.find(r => r.status === 'rejected') as PromiseRejectedResult;
  assert.ok(lost.reason instanceof Refusal && lost.reason.status === 409);
  // Who cannot write: 404; manifestDigest and branch invalids: 400.
  assert.equal((await refusalOf(w.run(A, s => w.catalog.createVersion(s, ana, asset.ref.id, request(), 5, 'k-denied', ctx)))).status, 404);
  for (const bad of [{ manifestDigest: 'sha256:xyz' }, { branch: '' }, { publish: 'sim' }, { extra: 1 }]) {
    assert.equal((await refusalOf(w.run(A, s => w.catalog.createVersion(s, admin, asset.ref.id, request(bad), 5, `k-bad-${Math.random()}`, ctx)))).status, 400, JSON.stringify(bad));
  }
});

test('the idempotence key does not cross workspaces: the same key and the same body in another workspace is 409 and never returns the first one\'s asset', async () => {
  const first = unwrap(await create('Ativo do ws-1', 'k-ws')) as WorkspaceAsset;
  const ws2 = identityOf({ ...principal('admin', A, 'human', ['admins']), workspaceId: 'ws2' });
  await w.run(A, s => publishPolicy(s, { actor: { ...principal('system-installer', A, 'service'), workspaceId: 'ws2' }, requestId: 'seed-ws2' }, { policyId: 'admins-ws2', workspaceId: 'ws2', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create'] }));
  const refusal = await refusalOf(w.run(A, s => w.catalog.createAsset(s, ws2, body('Ativo do ws-1'), 'k-ws', ctx)));
  assert.deepEqual([refusal.status, refusal.code], [409, 'idempotency_conflict']);
  assert.deepEqual(await rows("SELECT count(*)::int AS n FROM fundacao.assets WHERE workspace_id = 'ws2'"), [{ n: 0 }]);
  // With another key the asset is born in the right workspace, and the repetition in ws-1 continues to return the first.
  const second = unwrap(await w.run(A, s => w.catalog.createAsset(s, ws2, body('Ativo do ws-1'), 'k-ws-2', ctx))) as WorkspaceAsset;
  assert.deepEqual([second.ref.workspaceId, second.ref.id === first.ref.id], ['ws2', false]);
  assert.deepEqual(unwrap(await create('Ativo do ws-1', 'k-ws')), first);
});
