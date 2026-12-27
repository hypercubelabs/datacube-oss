// SQL (DAT-39) query routes: POST /v1/queries:save, POST /v1/queries/{id}/versions, GET /v1/queries/{id} and POST /v1/queries. Token before body (401),
// Server main, headers (Idempotency-Key, If-Match), ETag, Location and Problem; run is born `queued` and reads in /v1/runs/{id}.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createCatalogService, ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createJobsService } from '@datacube/jobs';
import { createQueriesService } from '@datacube/queries';
import { createPipelinesService } from '@datacube/pipelines';
import { createRunsService, registerArtifact, registerComputePool, registerEngine, registerRuntimeVersion } from '@datacube/runs';
import { digest } from '@datacube/contracts-ts';
import { readFileSync } from 'node:fs';
import { adminContext, grantUsersUse, loadDuckdbAdapter, manifestFor, poolCeiling, refOf, seedDuckdbEngine, testBudget } from '@datacube/runs/testing';
import { buildApp } from '../../src/index.ts';
import type { FastifyInstance } from 'fastify';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws-1';
const MiB = 1024 ** 2;
let testDb: TestDb;
let app: Database;
let idp: TestIdp;
let fastify: FastifyInstance;
let ordersId: string;
let ordersSnapshot: unknown;
let otherSnapshot: unknown;
const unexpected: unknown[] = [];

before(async () => {
  testDb = await createTestDb();
  app = testDb.openApp(8);
  idp = await TestIdp.start();
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher() });
  const runs = createRunsService({ policy: { versionKey: policyKey }, config: { tenantMaxPendingRuns: 50 } });
  const policy = { versionKey: policyKey };
  const jobs = createJobsService({ policy, runs, catalog, queries: createQueriesService({ policy, runs, catalog }), pipelines: createPipelinesService({ policy, runs, catalog }) });
  fastify = buildApp({
    context: { readiness: [], db: app, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policyKey }), policy, catalog }, runs, jobs },
    onError: error => unexpected.push(error),
  });
  for (const tenant of [A, B]) {
    await app.withTenant(tenant, async s => {
      const ctx = adminContext(tenant, WS);
      const grant = (subjectId: string, groups: string[] = []) => grantMembership(s, { actor: ctx.actor, requestId: 'seed' }, { workspaceId: WS, subjectId, subjectKind: 'human', groups });
      await grant('ana', ['analysts']);
      await grant('bob');
      await grant('admin', ['admins']);
      await seedDuckdbEngine(s, ctx, WS);
      await publishPolicy(s, ctx, { policyId: 'admins-datasets', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'region'] });
      await publishPolicy(s, ctx, { policyId: 'svc-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'region'] });
    });
  }
  const principal = (subject: string, kind: 'human' | 'service', groups: string[]) => ({
    principal: { tenantId: A, workspaceId: WS, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
    delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
  });
  const make = async (name: string, snapshotId: string) => {
    const asset = await app.withTenant(A, async s => unwrap(await catalog.createAsset(s, principal('admin', 'human', ['admins']) as never, { parent: null, kind: 'dataset', name, classification: 'internal' }, `k-${name}`, { requestId: 'seed' })));
    const receipt = await app.withTenant(A, async s => unwrap(await catalog.commitSnapshot(s, principal('svc-writer', 'service', []) as never, {
      commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: asset.ref.id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest: `sha256:${'1'.repeat(64)}`, runId: `seed-${name}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `commit-${name}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
      schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `b-${name}`, version: 'v1' },
    }, { requestId: 'seed' })));
    return { id: asset.ref.id, snapshot: receipt.outputs[0]! };
  };
  const orders = await make('Pedidos', 's1');
  const other = await make('Outros', 's2');
  ordersId = orders.id;
  ordersSnapshot = orders.snapshot;
  otherSnapshot = other.snapshot;
  await app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    await publishPolicy(s, ctx, { policyId: 'analysts-queries', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'query' }, operations: ['create', 'write', 'read', 'execute'] });
    for (const id of [orders.id, other.id]) await publishPolicy(s, ctx, { policyId: `analysts-${id}`, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id }, operations: ['read'], allowedColumns: ['id', 'region'] });
  });
});
after(async () => {
  await fastify.close();
  await idp.stop();
  await testDb.drop();
  assert.deepEqual(unexpected, []);
});

const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, token: string | null, options: { body?: unknown; headers?: Record<string, string> } = {}) => {
  const response = await fastify.inject({
    method, url,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, headers: response.headers as Record<string, any> };
};
const user = (sub: string, tenant = A) => idp.token({ sub, tenant, scope: 'datacube.read' });
const saveBody = (extra: Record<string, unknown> = {}) => ({
  queryId: 'por-regiao', sql: `SELECT region, count(*) AS n FROM "${ordersId}" GROUP BY region`, dialect: 'duckdb', parameters: null,
  datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: ordersId, version: 'current' }], ...extra,
});
const runBody = (extra: Record<string, unknown> = {}) => ({
  query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'por-regiao', version: '1' }, parameters: {}, inputs: [ordersSnapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 }, ...extra,
});

test('without token is 401 on all routes, before reading the body; without Idempotency-Key is 400', async () => {
  for (const [method, url] of [['POST', '/v1/queries:save'], ['POST', '/v1/queries/x/versions'], ['GET', '/v1/queries/x'], ['POST', '/v1/queries']] as const) {
    assert.equal((await call(method, url, null, { body: method === 'POST' ? {} : undefined })).status, 401, url);
  }
  const token = await user('ana');
  assert.equal((await call('POST', '/v1/queries:save', token, { body: saveBody() })).status, 400);
  assert.equal((await call('POST', '/v1/queries', token, { body: runBody() })).status, 400);
});

test('save: 201 with ETag and Location; read returns the same; version by query string; Problem for the rest', async () => {
  const token = await user('ana');
  const created = await call('POST', '/v1/queries:save', token, { body: saveBody(), headers: { 'idempotency-key': 'k-save-1' } });
  assert.equal(created.status, 201);
  assert.equal(created.headers.etag, '"1"');
  assert.equal(created.headers.location, '/v1/queries/por-regiao');
  assert.deepEqual([created.body.ref.kind, created.body.ref.version, created.body.revision, created.body.state], ['query', '1', 1, 'published']);
  const replay = await call('POST', '/v1/queries:save', token, { body: saveBody(), headers: { 'idempotency-key': 'k-save-1' } });
  assert.deepEqual([replay.status, replay.body.ref.id], [201, 'por-regiao']);
  assert.equal((await call('POST', '/v1/queries:save', token, { body: saveBody(), headers: { 'idempotency-key': 'k-save-2' } })).status, 409);
  const read = await call('GET', '/v1/queries/por-regiao', token);
  assert.deepEqual([read.status, read.headers.etag, read.body], [200, '"1"', created.body]);
  assert.equal((await call('GET', '/v1/queries/por-regiao?version=1', token)).status, 200);
  assert.equal((await call('GET', '/v1/queries/por-regiao?version=2', token)).status, 404);
  assert.equal((await call('GET', '/v1/queries/por-regiao?version=abc', token)).status, 400);
  assert.equal((await call('GET', '/v1/queries/nao-existe', token)).status, 404);
  assert.equal((await call('POST', '/v1/queries:save', token, { body: { ...saveBody({ queryId: 'ruim' }), extra: 1 }, headers: { 'idempotency-key': 'k-bad' } })).status, 400);
  assert.equal((await call('POST', '/v1/queries:save', token, { body: saveBody({ queryId: 'dialeto', dialect: 'ansi-sql' }), headers: { 'idempotency-key': 'k-dia' } })).status, 422);
});

test('New version requires If-Match with current version: 201 with ETag "2", 409 with old, 400 without header', async () => {
  const token = await user('ana');
  const next = saveBody({ sql: `SELECT count(*) AS n FROM "${ordersId}"` });
  const headers = (key: string, match?: string) => ({ 'idempotency-key': key, ...(match ? { 'if-match': match } : {}) });
  assert.equal((await call('POST', '/v1/queries/por-regiao/versions', token, { body: next, headers: headers('k-v2') })).status, 400);
  const created = await call('POST', '/v1/queries/por-regiao/versions', token, { body: next, headers: headers('k-v2', '"1"') });
  assert.deepEqual([created.status, created.headers.etag, created.body.ref.version], [201, '"2"', '2']);
  assert.equal(created.headers.location, '/v1/queries/por-regiao?version=2');
  assert.equal((await call('POST', '/v1/queries/por-regiao/versions', token, { body: next, headers: headers('k-v3', '"1"') })).status, 409);
  assert.equal((await call('GET', '/v1/queries/por-regiao', token)).body.ref.version, '2');
  assert.equal((await call('GET', '/v1/queries/por-regiao?version=1', token)).body.sql.includes('GROUP BY'), true);
});

test('who has no rule does not create or read (403 and 404); another tenant does not see', async () => {
  const bob = await user('bob');
  assert.equal((await call('POST', '/v1/queries:save', bob, { body: saveBody({ queryId: 'do-bob' }), headers: { 'idempotency-key': 'k-bob' } })).status, 403);
  assert.equal((await call('GET', '/v1/queries/por-regiao', bob)).status, 404);
  assert.equal((await call('GET', '/v1/queries/por-regiao', await user('ana', B))).status, 404);
});

test('POST /v1/queries: 202 with Run Queued and Location; /v1/runs/{id} reads to the owner and not to others; repeat returns the same run', async () => {
  const token = await user('ana');
  const accepted = await call('POST', '/v1/queries', token, { body: runBody(), headers: { 'idempotency-key': 'k-run-1' } });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.body.state, 'queued');
  assert.equal(accepted.headers.location, `/v1/runs/${accepted.body.ref.id}`);
  assert.ok(accepted.headers.etag);
  const monitor = await call('GET', accepted.headers.location, token);
  assert.deepEqual([monitor.status, monitor.body.ref.id], [200, accepted.body.ref.id]);
  assert.equal((await call('GET', accepted.headers.location, await user('bob'))).status, 404);
  const replay = await call('POST', '/v1/queries', token, { body: runBody(), headers: { 'idempotency-key': 'k-run-1' } });
  assert.deepEqual([replay.status, replay.body.ref.id], [202, accepted.body.ref.id]);
  const spec = (await app.withTenant(A, s => s.query('SELECT spec, engine_id FROM fundacao.runs WHERE run_id = $1', [accepted.body.ref.id]))).rows[0]!;
  assert.deepEqual([spec.engine_id, spec.spec.engineCapability, spec.spec.principal.subjectId, spec.spec.outputs], ['duckdb', 'duckdb', 'ana', []]);
});

test('POST /v1/queries: undeclared dataset = 422; parameter outside the contract = 400; memory below 256 MiB = 400; no execution rule = 403', async () => {
  const token = await user('ana');
  const post = (body: unknown, key: string, who = token) => call('POST', '/v1/queries', who, { body, headers: { 'idempotency-key': key } });
  assert.equal((await post(runBody({ inputs: [otherSnapshot] }), 'k-r2')).status, 422);
  assert.equal((await post(runBody({ parameters: { x: { type: 'string', value: 'y' } } }), 'k-r3')).status, 400);
  assert.equal((await post(runBody({ budget: { ...testBudget, memoryBytes: 128 * MiB } }), 'k-r4')).status, 400);
  assert.equal((await post(runBody(), 'k-r5', await user('bob'))).status, 403);
  assert.equal((await post(runBody({ query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'por-regiao', version: '9' } }), 'k-r6')).status, 404);
  assert.equal((await post({ ...runBody(), extra: 1 }, 'k-r7')).status, 400);
});

test('GET /v1/queries and GET /v1/runs (DAT-55): pages with cursor, same object of GET per id, visibility by policy, 400 and 401', async () => {
  const ana = await user('ana');
  for (const queryId of ['lista-a', 'lista-b', 'lista-c']) {
    assert.equal((await call('POST', '/v1/queries:save', ana, { body: saveBody({ queryId }), headers: { 'idempotency-key': `k-list-${queryId}` } })).status, 201);
  }
  // New version of lista-a: the list shows only current (2) and the query rises to the top.
  assert.equal((await call('POST', '/v1/queries/lista-a/versions', ana, { body: saveBody({ queryId: 'lista-a' }), headers: { 'idempotency-key': 'k-list-a2', 'if-match': '"1"' } })).status, 201);
  const all = await call('GET', '/v1/queries?limit=200', ana);
  assert.equal(all.status, 200);
  const ids: string[] = all.body.items.map((item: any) => item.ref.id);
  assert.deepEqual(ids.slice(0, 3), ['lista-a', 'lista-c', 'lista-b']);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(all.body.nextCursor, null);
  const { name, ownerSubjectId, ownerDisplay, updatedAt, tags, favorite, tagsRevision, ...queryDocument } = all.body.items[0];
  assert.deepEqual(queryDocument, (await call('GET', '/v1/queries/lista-a', ana)).body);
  assert.equal(name, 'lista-a', 'without renaming, Workspace file has the identifier as its name');
  assert.deepEqual([ownerSubjectId, ownerDisplay, tags, favorite, tagsRevision], ['ana', null, [], false, 1]);
  assert.ok(Date.parse(updatedAt));
  const walked: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 20; guard += 1) {
    const page: any = await call('GET', `/v1/queries?limit=2${cursor ? `&cursor=${cursor}` : ''}`, ana);
    assert.equal(page.status, 200);
    assert.ok(page.body.items.length <= 2);
    walked.push(...page.body.items.map((item: any) => item.ref.id));
    cursor = page.body.nextCursor;
    if (cursor === null) break;
  }
  assert.deepEqual(walked, ids);
  // Those who do not have reading rule receive empty page; another tenant also; bad cursor and bad limit are 400; without token is 401.
  assert.deepEqual((await call('GET', '/v1/queries', await user('bob'))).body, { items: [], nextCursor: null });
  assert.deepEqual((await call('GET', '/v1/queries', await user('ana', B))).body, { items: [], nextCursor: null });
  assert.equal((await call('GET', '/v1/queries?cursor=%%%', ana)).status, 400);
  assert.equal((await call('GET', '/v1/queries?cursor=abc', ana)).status, 400);
  assert.equal((await call('GET', '/v1/queries?limit=0', ana)).status, 400);
  assert.equal((await call('GET', '/v1/queries?limit=201', ana)).status, 400);
  assert.equal((await call('GET', '/v1/queries?outro=1', ana)).status, 400);
  assert.equal((await call('GET', '/v1/queries', null)).status, 401);
  // The list name is the file name in Workspace (fundacao.assets, single source): renamed there, the list shows the new name, not the identifier.
  // Here the query is at the root (without Home), so the name changes directly in the file; PATCH /v1/assets has its tests (dat100-mutable).
  await app.withTenant(A, s => s.query("UPDATE fundacao.assets SET name='Pedidos por região' WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id='lista-c'", [A, WS]));
  const afterRename = (await call('GET', '/v1/queries?limit=200', ana)).body.items.find((item: any) => item.ref.id === 'lista-c');
  assert.equal(afterRename.name, 'Pedidos por região');

  const created: string[] = [];
  for (const key of ['k-list-run-1', 'k-list-run-2', 'k-list-run-3']) {
    const accepted = await call('POST', '/v1/queries', ana, { body: runBody({ query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'lista-b', version: '1' } }), headers: { 'idempotency-key': key } });
    assert.equal(accepted.status, 202);
    created.push(accepted.body.ref.id);
  }
  const runs = await call('GET', '/v1/runs?limit=200', ana);
  assert.equal(runs.status, 200);
  const runIds: string[] = runs.body.items.map((item: any) => item.ref.id);
  for (const id of created) assert.ok(runIds.includes(id));
  assert.deepEqual(runIds.filter(id => created.includes(id)), [...created].reverse());
  const one = runs.body.items.find((item: any) => item.ref.id === created[0]);
  assert.deepEqual(one, (await call('GET', `/v1/runs/${created[0]}`, ana)).body);
  const walkedRuns: string[] = [];
  cursor = null;
  for (let guard = 0; guard < 50; guard += 1) {
    const page: any = await call('GET', `/v1/runs?limit=2${cursor ? `&cursor=${cursor}` : ''}`, ana);
    assert.equal(page.status, 200);
    walkedRuns.push(...page.body.items.map((item: any) => item.ref.id));
    cursor = page.body.nextCursor;
    if (cursor === null) break;
  }
  assert.deepEqual(walkedRuns, runIds);
  const queued = await call('GET', '/v1/runs?status=queued&limit=200', ana);
  assert.ok(queued.body.items.length >= 3 && queued.body.items.every((item: any) => item.state === 'queued'));
  assert.deepEqual((await call('GET', '/v1/runs?status=failed', ana)).body, { items: [], nextCursor: null });
  assert.equal((await call('GET', '/v1/runs?status=nope', ana)).status, 400);
  assert.equal((await call('GET', '/v1/runs?limit=0', ana)).status, 400);
  assert.equal((await call('GET', '/v1/runs?cursor=abc', ana)).status, 400);
  // The run is ana: bob and the other tenant see nothing.
  assert.deepEqual((await call('GET', '/v1/runs', await user('bob'))).body, { items: [], nextCursor: null });
  assert.deepEqual((await call('GET', '/v1/runs', await user('ana', B))).body, { items: [], nextCursor: null });
  assert.equal((await call('GET', '/v1/runs', null)).status, 401);
});

test('DAT-67: metadata, cursor-linked filters, private bookmarks and CAS/idempotence/permission tags', async () => {
  const ana = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now()/1000) } }); const bob = await user('bob');
  await app.withTenant(A, async s => {
    await s.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id) VALUES ($1,$2,$3,$4)', [A,'ana@example.invalid','ana','ana']);
    await publishPolicy(s, adminContext(A,WS), { policyId: 'bob-queries-list', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'query' }, operations: ['read'] });
  });
  const list = (who = ana, suffix = '') => call('GET', `/v1/queries${suffix}`, who);
  const find = async (who = ana) => { const response = await list(who); assert.equal(response.status,200,JSON.stringify(response.body)); return response.body.items.find((x: any) => x.ref.id === 'lista-a'); };
  const initial = await find();
  assert.equal(initial.ownerSubjectId, 'ana'); assert.equal(initial.ownerDisplay, 'ana@example.invalid');
  assert.equal((await find(bob)).ownerDisplay, null);
  assert.deepEqual((await list(bob,'?owner=me')).body.items, []);
  const put = (key: string, revision: number, tags = ['financeiro'], who = ana) => call('PUT','/v1/queries/lista-a/tags',who,{ body: { tags }, headers: { 'if-match': `"${revision}"`, 'idempotency-key': key } });
  assert.equal((await call('PUT','/v1/queries/lista-a/tags',null,{ body: {} })).status,401);
  for (const headers of [{}, { 'idempotency-key': 'missing-match' }, { 'if-match': '"1"' }] as Array<Record<string,string>>) assert.equal((await call('PUT','/v1/queries/lista-a/tags',ana,{ body: { tags: [] },headers })).status,400);
  assert.equal((await put('reader-tags',initial.tagsRevision,['financeiro'],bob)).status,404);
  assert.equal((await call('PUT','/v1/queries/no-such/tags',bob,{ body: { tags: [] },headers: { 'if-match': '"1"','idempotency-key': 'missing-tags' } })).status,404);
  const changed = await put('tags-1',initial.tagsRevision);
  assert.equal(changed.status,200,JSON.stringify(changed.body)); assert.equal(changed.headers.etag,`"${initial.tagsRevision+1}"`);
  assert.deepEqual((await put('tags-1',initial.tagsRevision)).body,changed.body);
  assert.equal((await put('tags-1',initial.tagsRevision,['outro'])).body.code,'idempotency_conflict');
  assert.equal((await put('tags-stale',initial.tagsRevision)).body.code,'revision_conflict');
  // Contract limits AssetTagsRequest from DAT-101: up to 50 tags up to 256 characters.
  assert.equal((await put('tags-over',changed.body.revision,Array.from({ length:51 },(_,i)=>`${i}`))).status,400);
  assert.equal((await put('tags-long',changed.body.revision,['x'.repeat(257)])).status,400);
  assert.equal((await put('tags-dup',changed.body.revision,['a','a'])).status,400);
  const tagged = await find();
  assert.deepEqual(tagged.tags,['financeiro']); assert.equal(tagged.ref.version,initial.ref.version);
  assert.ok(Date.parse(tagged.updatedAt)>=Date.parse(initial.updatedAt));
  assert.deepEqual((await list(ana,'?owner=me&tag=financeiro&sort=name')).body.items.map((x:any)=>x.ref.id),['lista-a']);
  assert.deepEqual((await list(ana,'?tag=Financeiro')).body.items,[]);
  assert.deepEqual((await list(ana,'?modifiedSince=2099-01-01T00:00:00Z')).body.items,[]);
  assert.ok((await list(ana,`?tag=financeiro&modifiedSince=${encodeURIComponent(tagged.updatedAt)}`)).body.items.length===1);
  for (const suffix of ['?owner=ana','?modifiedSince=ontem','?modifiedSince=2026-02-30T00:00:00Z','?sort=sql']) assert.equal((await list(ana,suffix)).status,400);
  const first = await list(ana,'?limit=1&sort=name'); assert.ok(first.body.nextCursor);
  assert.equal((await list(ana,`?limit=1&sort=modified&cursor=${encodeURIComponent(first.body.nextCursor)}`)).status,400);
  assert.equal((await list(bob,`?limit=1&sort=name&cursor=${encodeURIComponent(first.body.nextCursor)}`)).status,400);
  assert.equal((await call('PUT','/v1/favorites/query/lista-a',ana)).status,200);
  assert.equal((await find()).favorite,true); assert.equal((await find(bob)).favorite,false);
  assert.equal((await list(ana,'?sort=relevance')).body.items[0].ref.id,'lista-a');
  // Created at (DAT-263): The query created last comes first, by creating the file and not by the last edition.
  await testDb.admin.query("UPDATE fundacao.assets SET created_at = created_at - interval '1 day' WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id='lista-a'", [A, WS]);
  const created = await list(ana,'?sort=created&limit=200'); assert.equal(created.status,200,JSON.stringify(created.body));
  assert.ok(created.body.items.length > 1); assert.equal(created.body.items.at(-1).ref.id,'lista-a');
  assert.deepEqual((await list(await user('ana',B),'?tag=financeiro')).body.items,[]);
  await app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'bob-owner-display',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'identity',id:'ana'},operations:['read'],allowedColumns:['email']}));
  assert.equal((await find(bob)).ownerDisplay,'ana@example.invalid');
  await app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'bob-owner-display',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'identity',id:'ana'},operations:['read'],allowedColumns:['name']}));
  assert.equal((await find(bob)).ownerDisplay,null,'allow name does not disclose email');
  const concurrent = await Promise.all([put('concurrent-1',tagged.tagsRevision,['a']),put('concurrent-2',tagged.tagsRevision,['b'])]);
  assert.deepEqual(concurrent.map(x=>x.status).sort(),[200,409]);
  await app.withTenant(A, s=>publishPolicy(s,adminContext(A,WS),{ policyId:'analysts-queries',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'query'},operations:['read'] }));
  assert.equal((await put('tags-1',initial.tagsRevision)).status,404,'replay revalidates current permission');
});

test('DAT-275 (SQL-19, SQL-20): Search, Favorited, Shared with me and Location from Queries list, with each permission', async () => {
  // Carol's a workspace guy, and there's no rule about queries.
  await app.withTenant(A, s => grantMembership(s, { actor: adminContext(A, WS).actor, requestId: 'seed' }, { workspaceId: WS, subjectId: 'carol', subjectKind: 'human', groups: [] }));
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'analysts-queries', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'query' }, operations: ['create', 'write', 'read', 'execute'] }));
  // As in the previous test: Ana's session was closed before, the new token brings the authentication schedule.
  const ana = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } }), bob = await user('bob'), outsider = await user('carol');
  const ids = async (who: string, suffix: string) => { const r = await call('GET', `/v1/queries${suffix}`, who); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.items.map((x: any) => x.ref.id).sort(); };
  // Search: part of the name, without differentiating box; nothing outside what one reads.
  assert.deepEqual(await ids(ana, '?q=LISTA-&limit=200'), ['lista-a', 'lista-b'], 'lista-c has been renamed "Requested by Region"');
  assert.deepEqual(await ids(ana, `?q=${encodeURIComponent('PEDIDOS por')}`), ['lista-c'], 'search is by file name');
  assert.deepEqual(await ids(ana, '?q=sta-b'), ['lista-b']);
  assert.deepEqual(await ids(ana, '?q=nada-assim'), []);
  assert.deepEqual(await ids(outsider, '?q=lista'), [], 'without reading rule the search finds nothing');
  assert.deepEqual(await ids(await user('ana', B), '?q=lista'), [], 'another tenant finds nothing');
  // Favorite: the favorite is of each person (Ana scored lista-a in the previous test).
  assert.deepEqual(await ids(ana, '?favorite=true'), ['lista-a']);
  assert.deepEqual(await ids(bob, '?favorite=true'), []);
  assert.deepEqual(await ids(ana, '?favorite=true&q=lista-b'), []);
  // Shared with me: the whole type read rule (bob-queries-list) is not sharing; a rule with the query id is.
  assert.deepEqual(await ids(bob, '?shared=true'), []);
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'share-lista-b-bob', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'query', id: 'lista-b' }, operations: ['read'] }));
  assert.deepEqual(await ids(bob, '?shared=true'), ['lista-b']);
  assert.deepEqual(await ids(ana, '?shared=true'), [], 'what the person is owner is not shared with him');
  assert.deepEqual(await ids(outsider, '?shared=true'), []);
  // Location: Only what is in the folder (and subfolders); folder that the person does not read gives empty list.
  // Ana's Home and Ana's folder rule (Bob doesn't read the folders).
  await app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    await ensureWorkspaceHome(s, WS, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: ctx.actor, requestId: 'seed' });
    await publishPolicy(s, ctx, { policyId: 'analysts-folders', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'folder' }, operations: ['create', 'write', 'read'] });
  });
  const tree = await call('GET', '/v1/workspace', ana); assert.equal(tree.status, 200, JSON.stringify(tree.body)); const home = tree.body.home.ref;
  const folder = await call('POST', '/v1/folders', ana, { body: { parent: home, name: 'Relatórios SQL' }, headers: { 'idempotency-key': 'sql-275-folder' } });
  assert.equal(folder.status, 201, JSON.stringify(folder.body));
  const sub = await call('POST', '/v1/folders', ana, { body: { parent: folder.body.ref, name: 'Mensal' }, headers: { 'idempotency-key': 'sql-275-sub' } });
  assert.equal(sub.status, 201, JSON.stringify(sub.body));
  const move = async (id: string, parent: unknown) => {
    const entry = await call('GET', `/v1/assets/${id}`, ana); assert.equal(entry.status, 200, JSON.stringify(entry.body));
    const r = await fastify.inject({ method: 'PATCH', url: `/v1/assets/${id}`, headers: { authorization: `Bearer ${ana}`, 'content-type': 'application/json', 'if-match': entry.headers.etag }, payload: JSON.stringify({ parent }) });
    assert.equal(r.statusCode, 200, r.body);
  };
  await move('lista-c', folder.body.ref);
  await move('lista-a', sub.body.ref);
  assert.deepEqual(await ids(ana, `?parentId=${folder.body.ref.id}`), ['lista-a', 'lista-c']);
  assert.deepEqual(await ids(ana, `?parentId=${sub.body.ref.id}`), ['lista-a']);
  assert.deepEqual(await ids(ana, `?parentId=${sub.body.ref.id}&favorite=true&q=A`), ['lista-a']);
  assert.deepEqual(await ids(bob, `?parentId=${folder.body.ref.id}`), [], 'Bob reads the queries but not Ana\'s folder');
  assert.deepEqual(await ids(ana, '?parentId=nao-existe'), []);
  assert.deepEqual(await ids(ana, '?parentId=lista-b'), [], 'a query is not folder');
  // The cursor is stuck to the filters.
  const first = await call('GET', '/v1/queries?q=lista&limit=1', ana); assert.ok(first.body.nextCursor);
  assert.equal((await call('GET', `/v1/queries?q=list&limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`, ana)).status, 400);
  for (const suffix of ['?q=', `?q=${'a'.repeat(129)}`, '?q=a%0A', '?favorite=sim', '?shared=1', '?parentId=../x', '?outro=1']) assert.equal((await call('GET', `/v1/queries${suffix}`, ana)).status, 400, suffix);
  assert.equal((await call('GET', '/v1/queries?q=lista', null)).status, 401);
});

test('DAT-275 (SQL-04): Run selected and Run all states run a stretch of SQL save as internal query of who runs', async () => {
  const ana = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } });
  // Runs are queued (no executor in the test): the pool queue grows to fit those of this test.
  await app.withTenant(A, s => s.query('UPDATE fundacao.compute_pools SET max_queued_runs = 40 WHERE tenant_id = $1 AND workspace_id = $2', [A, WS]));
  const first = `SELECT region FROM "${ordersId}"`, second = `SELECT count(*) AS n FROM "${ordersId}"`;
  const saved = await call('POST', '/v1/queries:save', ana, { body: saveBody({ queryId: 'duas-instrucoes', sql: `${first};\n${second};` }), headers: { 'idempotency-key': 'k-duas' } });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const query = { tenantId: A, workspaceId: WS, kind: 'query', id: 'duas-instrucoes', version: '1' };
  const run = async (who: string, statement: unknown, key: string) => call('POST', '/v1/queries', who, { body: runBody({ query, statement }), headers: { 'idempotency-key': key } });
  const definition = async (response: { status: number; body: any }) => {
    assert.equal(response.status, 202, JSON.stringify(response.body));
    const row = await app.withTenant(A, s => s.query('SELECT definition_ref FROM fundacao.runs WHERE run_id = $1', [response.body.ref.id]));
    return row.rows[0]!.definition_ref.id as string;
  };
  // Run selected: the excerpt becomes an internal consultation of Ana; the same excerpt reuses the same internal consultation.
  const selected = await definition(await run(ana, { sql: `  ${second}  `, context: { catalog: 'workspace', schema: 'default' } }, 'k-st-1'));
  assert.match(selected, /^sample-editor-[0-9a-f]{48}$/);
  assert.equal(await definition(await run(ana, { sql: second, context: { catalog: 'workspace', schema: 'default' } }, 'k-st-2')), selected);
  const other = await definition(await run(ana, { sql: first }, 'k-st-3'));
  assert.notEqual(other, selected, 'another excerpt, another internal consultation');
  const internal = await app.withTenant(A, s => s.query('SELECT sql_text, created_by FROM transformacao.queries WHERE tenant_id=$1 AND query_id=$2', [A, selected]));
  assert.deepEqual(internal.rows, [{ sql_text: second, created_by: 'ana' }]);
  // The whole text runs the query saved; the snippet must be in the version text.
  assert.equal(await definition(await run(ana, { sql: `${first};\n${second};` }, 'k-st-4')), 'duas-instrucoes');
  for (const [sql, key] of [['SELECT 1', 'k-st-5'], [`${first} WHERE 1=1`, 'k-st-6'], ['   ', 'k-st-7']] as const) {
    const refused = await run(ana, { sql }, key);
    assert.equal(refused.status, 400, `${sql}: ${JSON.stringify(refused.body)}`);
  }
  assert.equal((await run(ana, { sql: second, extra: 1 }, 'k-st-8')).status, 400, 'corpo fechado');
  // The internal query does not turn to file, does not appear in the list and only who created it executes it.
  assert.ok(!(await call('GET', '/v1/queries?limit=200', ana)).body.items.some((item: any) => item.ref.id.startsWith('sample-')));
  assert.equal((await call('POST', '/v1/queries', await user('bob'), { body: runBody({ query: { ...query, id: selected } }), headers: { 'idempotency-key': 'k-st-9' } })).status, 404);
  // Permission: Bob reads the queries but does not perform (403); Carol reads nothing (404, without revealing if the excerpt exists); another tenant does not see.
  assert.equal((await run(await user('bob'), { sql: second }, 'k-st-10')).status, 403);
  assert.equal((await run(await user('carol'), { sql: second }, 'k-st-11')).status, 404);
  assert.equal((await run(await user('carol'), { sql: 'SELECT 1' }, 'k-st-12')).status, 404);
  assert.equal((await run(await user('ana', B), { sql: second }, 'k-st-13')).status, 404);
  assert.equal((await call('POST', '/v1/queries', null, { body: runBody({ query, statement: { sql: second } }) })).status, 401);
  // Query History (SQL-04): As in the reference, every execution of the editor appears, including that of the excerpt: with the SQL of the passage and, in Source,
  // the name and reference of the query saves where it came from. The excerpt is from who rotated it: another person and another tenant do not see it.
  const history = await call('GET', '/v1/query-history?limit=50', ana);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  const whole = history.body.items.find((item: any) => item.query.id === 'duas-instrucoes');
  assert.ok(whole && whole.originQuery === undefined, 'the whole consultation continues with the reference itself');
  const snippets = history.body.items.filter((item: any) => item.query.id.startsWith('sample-editor-'));
  assert.deepEqual(snippets.map((item: any) => [item.sql, item.originQuery?.id, item.originQuery?.version, item.queryName, item.source, item.statementType]),
    [[first, 'duas-instrucoes', '1', whole.queryName, 'query', 'SELECT'], [second, 'duas-instrucoes', '1', whole.queryName, 'query', 'SELECT'], [second, 'duas-instrucoes', '1', whole.queryName, 'query', 'SELECT']]);
  assert.deepEqual(new Set(snippets.map((item: any) => item.query.id)), new Set([selected, other]));
  const snippetRun = snippets[0].run.id;
  assert.deepEqual((await call('GET', `/v1/query-history?statementId=${snippetRun}`, ana)).body.items.map((item: any) => item.run.id), [snippetRun]);
  assert.equal((await call('GET', '/v1/query-history?sources=query&limit=50', ana)).body.items.filter((item: any) => item.query.id.startsWith('sample-editor-')).length, 3);
  for (const who of [await user('bob'), await user('carol'), await user('admin')]) {
    const seen = await call('GET', '/v1/query-history?user=all&limit=200', who);
    assert.equal(seen.status, 200);
    assert.ok(!seen.body.items.some((item: any) => item.query.id.startsWith('sample-editor-')), 'The stretch is only from who turned it');
  }
  assert.deepEqual((await call('GET', `/v1/query-history?user=all&statementId=${snippetRun}`, await user('ana', B))).body.items, []);
  assert.equal((await call('GET', '/v1/query-history', null)).status, 401);
});

test('DAT-248 (M3 navigation): GET /v1/runs/{id} of a physical execution says the file name, type and who rotated, with each reading', async () => {
  const ana = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } });
  await app.withTenant(A, s => s.query('UPDATE fundacao.compute_pools SET max_queued_runs = 60 WHERE tenant_id = $1 AND workspace_id = $2', [A, WS]));
  const first = `SELECT region FROM "${ordersId}"`, second = `SELECT region, count(*) AS n FROM "${ordersId}" GROUP BY region`, sql = `${first};\n${second};`;
  assert.equal((await call('POST', '/v1/queries:save', ana, { body: saveBody({ queryId: 'm3-consulta', sql }), headers: { 'idempotency-key': 'k-m3-save' } })).status, 201);
  const query = { tenantId: A, workspaceId: WS, kind: 'query', id: 'm3-consulta', version: '1' };
  // The entire text runs the query saved; a section (Run selected) runs Ana's internal query.
  const whole = await call('POST', '/v1/queries', ana, { body: runBody({ query, statement: { sql } }), headers: { 'idempotency-key': 'k-m3-run' } });
  const part = await call('POST', '/v1/queries', ana, { body: runBody({ query, statement: { sql: second } }), headers: { 'idempotency-key': 'k-m3-part' } });
  assert.deepEqual([whole.status, part.status], [202, 202], JSON.stringify([whole.body, part.body]));
  const defined = await app.withTenant(A, s => s.query<{ run_id: string; id: string }>("SELECT run_id, definition_ref->>'id' AS id FROM fundacao.runs WHERE run_id = ANY($1::text[])", [[whole.body.ref.id, part.body.ref.id]]));
  assert.deepEqual(new Map(defined.rows.map(row => [row.run_id, row.id.startsWith('sample-editor-') ? 'trecho' : row.id])), new Map([[whole.body.ref.id, 'm3-consulta'], [part.body.ref.id, 'trecho']]));
  const name = (await app.withTenant(A, s => s.query<{ name: string }>("SELECT name FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id='m3-consulta'", [A, WS]))).rows[0]!.name;
  assert.ok(name);
  const read = (id: string, token: string | null) => call('GET', `/v1/runs/${id}`, token);
  // Dona: name of the query, type and Run as; the editor's excerpt takes the name of the query from where it came out. The body follows the Run contract without `type` (which is job and pipeline).
  for (const id of [whole.body.ref.id, part.body.ref.id]) {
    const own = await read(id, ana);
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual([own.body.name, own.body.definitionKind, own.body.runAs, 'type' in own.body], [name, 'query', 'ana', false]);
    assert.equal(own.headers['cache-control'], 'no-store');
  }
  // The list returns the same object of GET by id (RunPage), with the same description.
  const listed = (await call('GET', '/v1/runs?limit=200', ana)).body.items.filter((item: any) => [whole.body.ref.id, part.body.ref.id].includes(item.ref.id));
  assert.deepEqual(listed, [(await read(part.body.ref.id, ana)).body, (await read(whole.body.ref.id, ana)).body]);
  // Dora (member without any rule) does not read the run: 404. With run reading but without reading the query: sees the run and who rotated, never the filename.
  await app.withTenant(A, s => grantMembership(s, { actor: adminContext(A, WS).actor, requestId: 'seed' }, { workspaceId: WS, subjectId: 'dora', subjectKind: 'human', groups: [] }));
  const dora = await user('dora');
  assert.equal((await read(whole.body.ref.id, dora)).status, 404);
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'm3-dora-runs', workspaceId: WS, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'run' }, operations: ['read'] }));
  for (const id of [whole.body.ref.id, part.body.ref.id]) {
    const seen = await read(id, dora);
    assert.equal(seen.status, 200, JSON.stringify(seen.body));
    assert.deepEqual([seen.body.name, seen.body.definitionKind, seen.body.runAs], [null, 'query', 'ana']);
  }
  // With reading the query, Dora sees the name of the entire run; the passage remains unnamed (the origin of the excerpt is only from those who rotated it).
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'm3-dora-query', workspaceId: WS, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'query', id: 'm3-consulta' }, operations: ['read'] }));
  assert.equal((await read(whole.body.ref.id, dora)).body.name, name);
  assert.equal((await read(part.body.ref.id, dora)).body.name, null);
  // Another tenant, no token and no scope.
  assert.equal((await read(whole.body.ref.id, await user('ana', B))).status, 404);
  assert.equal((await read(whole.body.ref.id, null)).status, 401);
  const noScope = await read(whole.body.ref.id, await idp.token({ sub: 'ana', tenant: A, scope: 'openid', claims: { auth_time: Math.floor(Date.now() / 1000) } }));
  assert.equal(noScope.status, 403, JSON.stringify(noScope.body));
});

test('DAT-275 (SQL-18): SQL Editor runs the SQL warehouse chosen in the session; admission confers reading and execution in the pool', async () => {
  const adapter = loadDuckdbAdapter();
  await app.withTenant(A, async s => {
    const ctx = adminContext(A, WS), budget = { ...poolCeiling, memoryBytes: adapter.sandbox.maxMemoryBytes };
    for (const poolId of ['pool-sql-b', 'pool-sql-restrito']) await registerComputePool(s, ctx, WS, { poolId, engineId: adapter.engine.id, state: 'ready', maxConcurrentRuns: 2, maxQueuedRuns: 40, budget });
    await grantUsersUse(s, ctx, WS, 'pool-sql-b');
    // Runs are queued (no executor in the test): the row of each pool is the one that fits this test.
    await s.query('UPDATE fundacao.compute_pools SET max_queued_runs = 40 WHERE tenant_id = $1 AND workspace_id = $2', [A, WS]);
  });
  const ana = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } });
  const post = (computePoolId: unknown, key: string, who: string | null = ana) => call('POST', '/v1/queries', who, { body: runBody(computePoolId === undefined ? {} : { computePoolId }), headers: { 'idempotency-key': key } });
  const poolOf = async (response: { status: number; body: any }) => {
    assert.equal(response.status, 202, JSON.stringify(response.body));
    return (await app.withTenant(A, s => s.query('SELECT pool_id FROM fundacao.runs WHERE run_id = $1', [response.body.ref.id]))).rows[0]!.pool_id as string;
  };
  assert.equal(await poolOf(await post('pool-sql-b', 'k-pool-1')), 'pool-sql-b', 'Run goes to the pool chosen');
  assert.equal(await poolOf(await post('pool-duckdb', 'k-pool-2')), 'pool-duckdb');
  // The same key with another pool is another request (409); the exact repetition returns the same run.
  assert.equal((await post('pool-duckdb', 'k-pool-1')).status, 409);
  assert.equal(await poolOf(await post('pool-sql-b', 'k-pool-1')), 'pool-sql-b');
  // No rule in the pool or pool missing = 404, without revealing which one; malformed id = 400.
  assert.equal((await post('pool-sql-restrito', 'k-pool-4')).status, 404);
  assert.equal((await post('nao-existe', 'k-pool-5')).status, 404);
  assert.equal((await post('x y', 'k-pool-6')).status, 400);
  // Choosing the pool does not change who performs the query: without execution rule it continues 403 (as without pool), another tenant 404 and without token 401.
  assert.equal((await post('pool-sql-b', 'k-pool-7', await user('bob'))).status, 403);
  const carol = await user('carol');
  assert.equal((await post('pool-sql-b', 'k-pool-8', carol)).status, (await post(undefined, 'k-pool-8b', carol)).status);
  assert.equal((await post('pool-sql-b', 'k-pool-9', await user('ana', B))).status, 404);
  assert.equal((await post('pool-sql-b', 'k-pool-10', null)).status, 401);
  // The Query History shows the pool every run has been on.
  const history = await call('GET', '/v1/query-history?compute=pool-sql-b', ana);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  assert.ok(history.body.items.length >= 1 && history.body.items.every((item: any) => item.computePoolId === 'pool-sql-b'));
});

test('SQL warehouse: Runtime change only in stopped and empty pool, with replay and original engine history', async t => {
  const env = { DATACUBE_COMPUTE_MEMORY_BYTES: String(8 * 1024 * MiB), DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS: '8', DATACUBE_MAX_PARALLEL: '8' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const ctx = adminContext(A, WS);
  await app.withTenant(A, async s => {
    for (const [kind, id, operations] of [['compute_pool', 'create', ['create']], ['engine', undefined, ['read']]] as const) {
      await publishPolicy(s, ctx, { policyId: 'warehouse-channel-' + kind, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind, ...(id ? { id } : {}) }, operations: [...operations] });
    }
  });
  const token = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } });
  const headers = (key: string, etag?: string) => ({ 'idempotency-key': 'warehouse-channel-' + key, ...(etag ? { 'if-match': etag } : {}) });
  const base = { engineId: 'duckdb', name: 'Channel proof', profile: { memoryBytes: 256 * MiB, cpuMillis: 10000, timeoutSeconds: 60 }, maxConcurrentRuns: 1, maxQueuedRuns: 10, autoStopMinutes: 0, minProcesses: 0 };
  const preview = { channel: 'CHANNEL_NAME_PREVIEW' }, current = { channel: 'CHANNEL_NAME_CURRENT' };
  const create = (key: string, patch = {}) => call('POST', '/v1/compute-pools', token, { body: { ...base, ...patch }, headers: headers(key) });
  const missing = await create('missing', preview);
  assert.equal(missing.status, 422, JSON.stringify(missing.body));
  const created = await create('create');
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const poolId = created.body.ref.id;
  const poolUrl = '/v1/compute-pools/' + poolId;
  const patch = (key: string, etag: string, body: object) => call('PATCH', poolUrl, token, { body, headers: headers(key, etag) });
  const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/duckdb-preview/adapter.json', import.meta.url), 'utf8'));
  const { id: engineId, runtimeDigest } = adapter.engine;
  await app.withTenant(A, async s => {
    await registerEngine(s, ctx, WS, adapter.engine);
    await registerArtifact(s, ctx, { manifest: manifestFor(refOf(A, WS, 'runtime', engineId), 'runtime', runtimeDigest) });
    const libraries = [{ name: adapter.runtime.libs.package, version: adapter.runtime.libs.version }];
    await registerRuntimeVersion(s, ctx, { name: engineId, version: '1', language: 'sql', image: adapter.runtime.image, engineId, digest: runtimeDigest, libraries, librariesDigest: digest(libraries) });
  });
  const direct = await create('direct', { engineId });
  assert.equal(direct.status, 422, JSON.stringify(direct.body));
  const bornPreview = await create('preview-create', preview);
  assert.equal(bornPreview.status, 201, JSON.stringify(bornPreview.body));
  assert.equal(bornPreview.body.engine.id, engineId);
  const query = await call('POST', '/v1/queries:save', token, { body: { queryId: 'warehouse-channel', sql: 'SELECT version() AS engine_version', dialect: 'duckdb', parameters: null, datasets: [] }, headers: headers('save') });
  assert.equal(query.status, 201, JSON.stringify(query.body));
  const run = (key: string, selectedPool = poolId) => call('POST', '/v1/queries', token, { body: { query: query.body.ref, computePoolId: selectedPool, parameters: {}, use_cached_result: false, budget: { ...testBudget, memoryBytes: 256 * MiB } }, headers: headers(key) });
  const before = await run('run-current');
  assert.equal(before.status, 202, JSON.stringify(before.body));
  const active = await call('GET', poolUrl, token);
  assert.equal((await patch('active', active.headers.etag, preview)).status, 409);
  const canceled = await call('POST', '/v1/runs/' + before.body.ref.id + '/cancel', token, { body: { reason: 'user', expectedRevision: before.body.revision }, headers: headers('cancel', before.headers.etag) });
  assert.equal(canceled.status, 202, JSON.stringify(canceled.body));
  const stopped = await call('POST', poolUrl + '/stop', token, { headers: headers('stop', active.headers.etag) });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  const idle = await call('GET', poolUrl, token);
  assert.equal(idle.body.state, 'stopped');
  const changed = await patch('switch', idle.headers.etag, preview);
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.deepEqual([changed.body.ref.id, changed.body.engine.id, changed.body.channel, changed.body.owner], [poolId, engineId, preview.channel, created.body.owner]);
  assert.deepEqual((await patch('switch', idle.headers.etag, preview)).body, changed.body);
  assert.equal((await run('run-current')).body.ref.id, before.body.ref.id);
  const after = await run('run-preview');
  assert.equal(after.status, 202, JSON.stringify(after.body));
  const rows = (await app.withTenant(A, s => s.query("SELECT engine_id, pool_id, spec->'runtime'->>'id' AS runtime, spec->>'runtimeDigest' AS digest FROM fundacao.runs WHERE run_id=ANY($1)", [[before.body.ref.id, after.body.ref.id]]))).rows;
  assert.deepEqual(rows.sort((a, b) => a.engine_id.localeCompare(b.engine_id)), [
    { engine_id: 'duckdb', pool_id: poolId, runtime: 'duckdb', digest: loadDuckdbAdapter().engine.runtimeDigest },
    { engine_id: engineId, pool_id: poolId, runtime: engineId, digest: runtimeDigest },
  ]);
  const latest = await call('GET', poolUrl, token);
  assert.equal((await patch('switch-back-active', latest.headers.etag, current)).status, 409);

  const task = { id: 'sql', kind: 'query', query: query.body.ref, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * MiB } };
  const job = { name: 'Channel job', schedule: null, compute: { kind: 'pool', poolId }, tasks: [task] };
  const createJob = (key: string, body: object) => call('POST', '/v1/jobs', token, { body, headers: headers(key) });
  const startJob = (key: string, definition: Awaited<ReturnType<typeof createJob>>) =>
    call('POST', '/v1/jobs/' + definition.body.ref.id + '/runs', token, { headers: headers(key, definition.headers.etag) });
  const follows = await createJob('job-create', job);
  assert.equal(follows.status, 201, JSON.stringify(follows.body));
  assert.equal(follows.body.tasks[0].runtime, undefined);
  const executed = await startJob('job-run', follows);
  assert.equal(executed.status, 202, JSON.stringify(executed.body));
  assert.equal(executed.body.state, 'running', JSON.stringify(executed.body));
  const executionId = executed.body.tasks[0].execution.id;
  const jobRuntime = (await app.withTenant(A, s => s.query("SELECT engine_id, pool_id, spec->>'runtimeDigest' AS digest FROM fundacao.runs WHERE run_id=$1", [executionId]))).rows[0];
  assert.deepEqual(jobRuntime, { engine_id: engineId, pool_id: poolId, digest: runtimeDigest });
  const explicit = await createJob('pinned-create', { ...job, name: 'Pinned job', tasks: [{ ...task, runtime: { name: 'duckdb', version: '1' } }] });
  assert.equal(explicit.status, 201, JSON.stringify(explicit.body));
  assert.deepEqual(explicit.body.tasks[0].runtime, { name: 'duckdb', version: '1' });
  const conflict = await startJob('pinned-run', explicit);
  assert.equal(conflict.status, 202, JSON.stringify(conflict.body));
  assert.deepEqual([conflict.body.state, conflict.body.failureCode], ['failed', 'capability_unsupported']);
});
