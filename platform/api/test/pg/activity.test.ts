// Recent and bookmarks (DAT-55) by the actual API: register opening (dempotent per minute), favoritar/desfavoritar, user's own paginated lists, current owner policy at each
// reading (item without access some and does not reveal title), Real PostgreSQL and IdP test.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createCatalogService, ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { buildApp } from '../../src/index.ts';
import type { FastifyInstance } from 'fastify';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws-1';
let testDb: TestDb;
let app: Database;
let idp: TestIdp;
let fastify: FastifyInstance;
let catalog: CatalogService;
const unexpected: unknown[] = [];

before(async () => {
  testDb = await createTestDb();
  app = testDb.openApp(8);
  idp = await TestIdp.start();
  const policyKey = randomBytes(32);
  catalog = createCatalogService({ cursorKey: randomBytes(32), policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher() });
  const runs = createRunsService({ policy: { versionKey: policyKey }, config: { tenantMaxPendingRuns: 50 } });
  fastify = buildApp({
    context: { readiness: [], db: app, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policyKey }), policy: { versionKey: policyKey }, catalog }, runs },
    onError: error => unexpected.push(error),
  });
  for (const tenant of [A, B]) {
    await app.withTenant(tenant, async s => {
      const ctx = adminContext(tenant, WS);
      const grant = (subjectId: string, groups: string[] = []) => grantMembership(s, { actor: ctx.actor, requestId: 'seed' }, { workspaceId: WS, subjectId, subjectKind: 'human', groups });
      await grant('admin', ['admins']);
      await grant('ana', ['readers']);
      await grant('bob');
      await seedDuckdbEngine(s, ctx, WS);
      await ensureWorkspaceHome(s, WS, { subjectId: 'admin', email: 'admin@example.invalid' }, { principal: ctx.actor, requestId: 'seed' });
      const rule = (policyId: string, group: string, kind: string, operations: string[], columns?: string[]) =>
        publishPolicy(s, ctx, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(columns ? { allowedColumns: columns } : {}) });
      for (const kind of ['catalog', 'schema', 'connector', 'query', 'folder']) await rule(`admins-${kind}`, 'admins', kind, ['create', 'read', 'write', 'execute']);
      await rule('admins-dataset', 'admins', 'dataset', ['create', 'read', 'write'], ['id', 'region']);
      await rule('readers-catalog', 'readers', 'catalog', ['read']);
      await rule('readers-schema', 'readers', 'schema', ['read']);
      await rule('readers-dataset', 'readers', 'dataset', ['read'], ['id']);
      await publishPolicy(s, ctx, { policyId: 'svc-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'region'] });
    });
  }
});
after(async () => {
  await fastify.close();
  await idp.stop();
  await testDb.drop();
  assert.deepEqual(unexpected, []);
});

let keys = 0;
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token: string | null, body?: unknown) => {
  const response = await fastify.inject({
    method, url,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method === 'POST' ? { 'idempotency-key': `k-${++keys}` } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  let parsed: any;
  try { parsed = JSON.parse(response.body); } catch { parsed = undefined; }
  return { status: response.statusCode, body: parsed, headers: response.headers as Record<string, any> };
};
const user = (sub: string, tenant = A) => idp.token({ sub, tenant, scope: 'datacube.read' });
const connectorBody = (name: string, extra: Record<string, unknown> = {}) => ({
  name, adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject',
  file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }, { column: { name: 'region', type: 'string', nullable: false } }] }, ...extra,
});
const principal = (subject: string, kind: 'human' | 'service', groups: string[]) => ({
  principal: { tenantId: A, workspaceId: WS, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
}) as never;
const publish = async (datasetId: string, snapshotId: string) => app.withTenant(A, async s => unwrap(await catalog.commitSnapshot(s, principal('svc-writer', 'service', []), {
  commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest: `sha256:${'1'.repeat(64)}`, runId: `seed-${snapshotId}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `commit-${snapshotId}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
  schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `b-${snapshotId}`, version: 'v1' },
}, { requestId: 'seed' })));


const ref = (kind: string, id: string, tenant = A) => ({ tenantId: tenant, workspaceId: WS, kind, id, version: 'current' });
const activityRows = async (subject: string) => (await app.withTenant(A, s => s.query('SELECT activity, resource_kind, resource_id, at FROM fundacao.user_activity WHERE subject_id = $1 ORDER BY resource_kind, resource_id, activity', [subject]))).rows;

test('recent and favourites: open (dempotent per minute), bookmark, user\'s own lists and current policy in each reading', async () => {
  for (const [method, url] of [['GET', '/v1/recents'], ['POST', '/v1/recents'], ['GET', '/v1/favorites'], ['PUT', '/v1/favorites/dataset/x'], ['DELETE', '/v1/favorites/dataset/x'], ['GET', '/v1/favorites-recents']] as const) assert.equal((await call(method, url, null, method === 'POST' ? {} : undefined)).status, 401, url);
  const admin = await user('admin');
  const ana = await user('ana');
  const bob = await user('bob');
  assert.equal((await call('POST', '/v1/catalogs', admin, { name: 'lake' })).status, 201);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'bronze' })).status, 201);
  const vendas = (await call('POST', '/v1/connectors', admin, connectorBody('Vendas', { destination: { catalog: 'lake', schema: 'bronze', table: 'vendas' } }))).body.dataset.id as string;
  const extra = (await call('POST', '/v1/connectors', admin, connectorBody('Extra', { destination: { catalog: 'lake', schema: 'bronze', table: 'extra' } }))).body.dataset.id as string;
  await publish(vendas, 'snap-v');
  assert.equal((await call('POST', '/v1/queries:save', admin, { queryId: 'por-regiao', sql: `SELECT region FROM "${vendas}"`, dialect: 'duckdb', parameters: null, datasets: [ref('dataset', vendas)] })).status, 201);
  const sample = await call('GET', '/v1/tables/lake/bronze/vendas/sample', admin);
  assert.equal(sample.status, 202);
  const runId = sample.body.ref.id as string;

  // Open: owner title (full table name), fake type and bookmark; again in the same minute does not change line; invalid kind is 400; other tenant resource is 404.
  const first = await call('POST', '/v1/recents', admin, { resource: ref('dataset', vendas) });
  assert.equal(first.status, 201);
  assert.deepEqual({ ...first.body, at: undefined }, { resource: ref('dataset', vendas), kind: 'table', title: 'lake.bronze.vendas', name: 'vendas', path: 'lake.bronze', favorite: false, at: undefined });
  const again = await call('POST', '/v1/recents', admin, { resource: ref('dataset', vendas) });
  assert.equal(again.body.at, first.body.at);
  assert.equal((await activityRows('admin')).length, 1);
  assert.equal((await call('POST', '/v1/recents', admin, { resource: ref('query', 'por-regiao') })).body.title, 'por-regiao');
  assert.equal((await call('POST', '/v1/recents', admin, { resource: ref('run', runId) })).body.kind, 'run');
  assert.equal((await call('POST', '/v1/recents', admin, { resource: ref('library', 'x') })).status, 400);
  assert.equal((await call('POST', '/v1/recents', admin, { resource: ref('dataset', vendas, B) })).status, 404);
  assert.equal((await call('POST', '/v1/recents', admin, { resource: ref('dataset', 'nao-existe') })).status, 404);
  assert.equal((await call('POST', '/v1/recents', admin, { extra: 1 })).status, 400);
  // No item reading: 404 and nothing recorded. Ana reads the dataset (columns), but does not consult.
  assert.equal((await call('POST', '/v1/recents', bob, { resource: ref('dataset', vendas) })).status, 404);
  assert.equal((await activityRows('bob')).length, 0);
  assert.equal((await call('POST', '/v1/recents', ana, { resource: ref('dataset', vendas) })).status, 201);
  assert.equal((await call('POST', '/v1/recents', ana, { resource: ref('query', 'por-regiao') })).status, 404);

  // Favor: idempotent, appears in /v1/favorites and marks the recent one; disfavoring is idempotent (204 also when it does not exist).
  const fav = await call('PUT', `/v1/favorites/dataset/${vendas}`, admin);
  assert.equal(fav.status, 200);
  assert.equal(fav.body.favorite, true);
  assert.equal((await call('PUT', `/v1/favorites/dataset/${vendas}`, admin)).body.at, fav.body.at);
  assert.equal((await call('PUT', `/v1/favorites/dataset/${extra}`, admin)).status, 200);
  assert.equal((await call('PUT', '/v1/favorites/library/x', admin)).status, 400);
  assert.equal((await call('PUT', '/v1/favorites/dataset/nao-existe', admin)).status, 404);
  assert.deepEqual((await call('GET', '/v1/favorites', admin)).body.items.map((item: any) => item.title), ['lake.bronze.extra', 'lake.bronze.vendas']);
  const recents = (await call('GET', '/v1/recents', admin)).body;
  assert.deepEqual(recents.items.map((item: any) => item.kind).sort(), ['query', 'run', 'table']);
  assert.equal(recents.items.find((item: any) => item.kind === 'table').favorite, true);
  // Each person sees only his own activity.
  assert.deepEqual((await call('GET', '/v1/favorites', ana)).body, { items: [], nextCursor: null });
  assert.deepEqual((await call('GET', '/v1/recents', ana)).body.items.map((item: any) => item.kind), ['table']);
  assert.equal((await call('DELETE', `/v1/favorites/dataset/${extra}`, admin)).status, 204);
  assert.equal((await call('DELETE', `/v1/favorites/dataset/${extra}`, admin)).status, 204);
  assert.deepEqual((await call('GET', '/v1/favorites', admin)).body.items.map((item: any) => item.title), ['lake.bronze.vendas']);

  // Flat page by cursor, without repeating; bad limit and cursor are 400.
  const walked: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 10; guard += 1) {
    const page: any = await call('GET', `/v1/recents?limit=1${cursor ? `&cursor=${cursor}` : ''}`, admin);
    assert.equal(page.status, 200);
    walked.push(...page.body.items.map((item: any) => item.kind));
    cursor = page.body.nextCursor;
    if (cursor === null) break;
  }
  assert.deepEqual([...walked].sort(), ['query', 'run', 'table']);
  assert.equal((await call('GET', '/v1/recents?limit=0', admin)).status, 400);
  assert.equal((await call('GET', '/v1/recents?cursor=%%%', admin)).status, 400);

  // Lost access: the item goes missing from the list in the reading (and the title does not appear anywhere). Bob lines recorded "before" losing the rule: insert direct.
  await app.withTenant(A, s => s.query("INSERT INTO fundacao.user_activity (tenant_id, workspace_id, subject_id, activity, resource_kind, resource_id) VALUES ($1, $2, 'bob', 'recent', 'dataset', $3), ($1, $2, 'bob', 'favorite', 'dataset', $3)", [A, WS, vendas]));
  assert.deepEqual((await call('GET', '/v1/recents', bob)).body, { items: [], nextCursor: null });
  assert.deepEqual((await call('GET', '/v1/favorites', bob)).body, { items: [], nextCursor: null });
  const summary = await call('GET', '/v1/favorites-recents', bob);
  assert.deepEqual({ ...summary.body, revision: undefined }, { subjectId: 'bob', favorites: [], recents: [], revision: undefined });
  const mine = await call('GET', '/v1/favorites-recents', admin);
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body.favorites, [ref('dataset', vendas)]);
  assert.equal(mine.body.recents.length, 3);
  assert.ok(mine.body.revision >= 1);
  // The guard seat is subject only and reference: no title column.
  const columns = (await app.withTenant(A, s => s.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'fundacao' AND table_name = 'user_activity'"))).rows.map((row: any) => row.column_name).sort();
  assert.deepEqual(columns, ['activity', 'at', 'resource_id', 'resource_kind', 'seq', 'subject_id', 'tenant_id', 'workspace_id']);
});

test('Recents as in the reference: short name and path, catalog, schema and folder, type and period filters; Catalog sample is internal query', async () => {
  const admin = await user('admin');
  const ana = await user('ana');
  const vendas = (await app.withTenant(A, s => s.query("SELECT dataset_id FROM dados.table_names WHERE table_name = 'vendas'"))).rows[0]!.dataset_id as string;
  const item = async (resource: unknown, token = admin) => { const r = await call('POST', '/v1/recents', token, { resource }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
  const shape = (body: any) => ({ kind: body.kind, title: body.title, name: body.name, path: body.path });
  assert.deepEqual(shape(await item(ref('dataset', vendas))), { kind: 'table', title: 'lake.bronze.vendas', name: 'vendas', path: 'lake.bronze' });
  assert.deepEqual(shape(await item(ref('catalog', 'lake'))), { kind: 'catalog', title: 'lake', name: 'lake', path: null });
  assert.deepEqual(shape(await item(ref('schema', 'lake.bronze'))), { kind: 'schema', title: 'lake.bronze', name: 'bronze', path: 'lake' });
  assert.deepEqual(shape(await item(ref('query', 'por-regiao'))), { kind: 'query', title: 'por-regiao', name: 'por-regiao', path: '/Users/admin@example.invalid/Drafts' });
  const home = (await call('GET', '/v1/workspace', admin)).body.home.ref.id as string;
  assert.deepEqual(shape(await item(ref('folder', home))), { kind: 'folder', title: 'admin@example.invalid', name: 'admin@example.invalid', path: '/Users' });
  const made = await call('POST', '/v1/folders', admin, { parent: { ...ref('folder', home), version: 'r1' }, name: 'Projetos' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(shape(await item(ref('folder', made.body.ref.id))), { kind: 'folder', title: 'Projetos', name: 'Projetos', path: '/Users/admin@example.invalid' });
  // Same read check: no rule sees no catalog/folder that does not read; Ana reads the catalog and schema, not the admin folder.
  assert.equal((await call('POST', '/v1/recents', ana, { resource: ref('folder', home) })).status, 404);
  assert.equal((await call('POST', '/v1/recents', ana, { resource: ref('schema', 'lake.bronze') })).status, 201);
  assert.equal((await call('POST', '/v1/recents', ana, { resource: ref('schema', 'lake.nao_existe') })).status, 404);
  assert.equal((await call('POST', '/v1/recents', await user('bob'), { resource: ref('catalog', 'lake') })).status, 404);

  // Filters: type (repeatable) and since (ISO).
  const kindsOf = async (query: string) => { const r = await call('GET', `/v1/recents${query}`, admin); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.items.map((entry: any) => entry.kind).sort(); };
  assert.deepEqual(await kindsOf('?kind=table&kind=query'), ['query', 'table']);
  assert.deepEqual(await kindsOf('?kind=folder'), ['folder', 'folder']);
  assert.deepEqual(await kindsOf('?kind=catalog'), ['catalog']);
  assert.equal((await kindsOf('')).length >= 7, true);
  assert.deepEqual(await kindsOf(`?since=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`), []);
  assert.equal((await kindsOf(`?since=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}`)).length >= 7, true);
  assert.equal((await call('GET', '/v1/recents?kind=bogus', admin)).status, 400);
  assert.equal((await call('GET', '/v1/recents?since=ontem', admin)).status, 400);

  // The Catalog sample saved an internal query: it exists in Transformation, but it is not Workspace file nor appears on a list, Recents or search; the public does not use the prefix.
  const internal = (await app.withTenant(A, s => s.query("SELECT query_id FROM transformacao.queries WHERE query_id LIKE 'sample-%'"))).rows.map((row: any) => row.query_id as string);
  assert.equal(internal.length >= 1, true);
  assert.equal((await app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.assets WHERE asset_id LIKE 'sample-%'"))).rows[0]!.n, 0);
  assert.equal((await call('GET', '/v1/queries?limit=200', admin)).body.items.some((entry: any) => entry.ref.id.startsWith('sample-')), false);
  assert.equal((await call('POST', '/v1/recents', admin, { resource: ref('query', internal[0]!) })).status, 404);
  assert.equal((await call('GET', '/v1/recents', admin)).body.items.some((entry: any) => String(entry.title).startsWith('sample-')), false);
  assert.equal((await call('POST', '/v1/queries:save', admin, { queryId: 'sample-meu', sql: 'SELECT 1', dialect: 'duckdb', parameters: null, datasets: [ref('dataset', vendas)] })).status, 400);
});
