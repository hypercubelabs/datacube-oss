import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createCatalogService, unwrap } from '@datacube/catalog';
import { isValid } from '@datacube/contracts-ts';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createRunsService, registerArtifact } from '@datacube/runs';
import { adminContext, manifestFor, refOf } from '@datacube/runs/testing';
import { createSearchService } from '@datacube/search';
import { identityOf } from '../../../runs/test/pg/world.ts';
import { buildApp } from '../../src/index.ts';

test('HTTP pipelines: CAS draft, authorized flat lists and missing capabilities refused', async () => {
  const db = await createTestDb();
  const idp = await TestIdp.start();
  const appDb = db.openApp(2);
  const policy = { versionKey: randomBytes(32) };
  const catalog = createCatalogService({ cursorKey: randomBytes(32), policy });
  const unexpected: unknown[] = [];
  const app = buildApp({ context: { readiness: [], db: appDb, security: {
    identity: createIdentityService({ config: idp.config() }), catalog, policy,
    search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policy.versionKey }),
  }, runs: createRunsService({ policy }) }, onError: e => unexpected.push(e) });
  try {
    const tenant = 'tenant-a', workspaceId = 'ws-1';
    const asset = await appDb.withTenant(tenant, async s => {
      const admin = adminContext(tenant, workspaceId);
      await grantMembership(s, { actor: admin.actor, requestId: 'seed' }, { workspaceId, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      await grantMembership(s, { actor: admin.actor, requestId: 'seed' }, { workspaceId, subjectId: 'bob', subjectKind: 'human', groups: [] });
      // Since the draft fixes runtime (bindRuntimeReference), it needs to exist: a legacy runtime registered only as an artifact, without engine or
      // version in the catalog, so publishing continues without capacity (503).
      await registerArtifact(s, admin, { manifest: manifestFor(refOf(tenant, workspaceId, 'runtime', 'runtime-1'), 'runtime', `sha256:${'b'.repeat(64)}`) });
      await publishPolicy(s, admin, { workspaceId, policyId: 'pipelines', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'pipeline' }, operations: ['create', 'read', 'write', 'publish', 'execute'] });
      return unwrap(await catalog.createAsset(s, identityOf(tenant, 'ana'), { parent: null, kind: 'pipeline', name: 'Pedidos em risco', classification: 'internal' }, 'asset', { requestId: 'seed' }));
    });
    const token = await idp.token({ tenant, sub: 'ana', scope: 'datacube.read' });
    const headers = { authorization: `Bearer ${token}`, 'idempotency-key': 'draft' };
    const ref = (kind: string) => ({ tenantId: tenant, workspaceId, kind, id: `${kind}-1`, version: 'v1' });
    const draft = { pipelineId: asset.ref.id, runtime: { ...ref('runtime'), version: '1' }, steps: [{ id: 'normalize', kind: 'sql', definition: ref('query'), dependsOn: [], inputs: [], outputSchema: { schemaVersion: '1', columns: [{ name: 'id', type: 'string', nullable: false }] } }] };
    assert.equal((await app.inject({ method: 'GET', url: '/v1/pipelines' })).statusCode, 401);
    const created = await app.inject({ method: 'POST', url: '/v1/pipelines', headers, payload: draft });
    assert.equal(created.statusCode, 201, created.body);
    assert.ok(isValid('PipelineVersion', created.json()));
    for (const [key, step, status] of [
      ['cycle', { ...draft.steps[0]!, dependsOn: ['normalize'] }, 400],
      ['unknown-step', { ...draft.steps[0]!, dependsOn: ['absent'] }, 400],
      ['foreign-input', { ...draft.steps[0]!, inputs: [{ resource: { ...ref('dataset'), tenantId: 'tenant-b' }, snapshotId: 'snapshot', digest: `sha256:${'a'.repeat(64)}` }] }, 403],
    ] as const) {
      const refused = await app.inject({ method: 'POST', url: '/v1/pipelines', headers: { ...headers, 'idempotency-key': key }, payload: { ...draft, steps: [step] } });
      assert.equal(refused.statusCode, status, refused.body);
      assert.ok(isValid('Problem', refused.json()));
    }
    const location = created.headers.location!;
    const version = await app.inject({ method: 'GET', url: location, headers });
    assert.equal(version.headers.etag, created.headers.etag);
    const edited = await app.inject({ method: 'POST', url: location, headers: { ...headers, 'if-match': created.headers.etag!, 'idempotency-key': 'edit' }, payload: draft });
    assert.equal(edited.statusCode, 201, edited.body);
    assert.equal((await app.inject({ method: 'POST', url: location, headers: { ...headers, 'if-match': created.headers.etag!, 'idempotency-key': 'stale' }, payload: draft })).statusCode, 409);
    const page = await app.inject({ method: 'GET', url: '/v1/pipelines?limit=1', headers });
    assert.equal(page.statusCode, 200, page.body);
    assert.ok(isValid('PipelinePage', page.json()));
    assert.deepEqual(Object.keys(page.json()).sort(), ['items', 'nextCursor']);
    assert.equal(page.json().items[0].ref.id, asset.ref.id);
    const history = await app.inject({ method: 'GET', url: `/v1/pipelines/${asset.ref.id}/runs`, headers });
    assert.equal(history.statusCode, 200, history.body);
    assert.deepEqual(history.json(), { items: [], nextCursor: null });
    for (const url of ['/v1/pipelines?limit=101', '/v1/pipelines?cursor=tampered', `/v1/pipelines/${asset.ref.id}/runs?limit=0`]) {
      const refused = await app.inject({ method: 'GET', url, headers });
      assert.equal(refused.statusCode, 400, refused.body);
      assert.ok(isValid('Problem', refused.json()));
    }
    const bob = await idp.token({ tenant, sub: 'bob', scope: 'datacube.read' });
    assert.deepEqual((await app.inject({ method: 'GET', url: '/v1/pipelines', headers: { authorization: `Bearer ${bob}` } })).json(), { items: [], nextCursor: null });
    const refused = await app.inject({ method: 'POST', url: `${location}/publish`, headers: { ...headers, 'if-match': edited.headers.etag!, 'idempotency-key': 'publish' }, payload: {} });
    assert.equal(refused.statusCode, 503, refused.body);
    assert.equal((await app.inject({ method: 'GET', url: location, headers })).json().state, 'draft');
    assert.deepEqual(unexpected, []);
  } finally {
    await app.close();
    await idp.stop();
    await db.drop();
  }
});
