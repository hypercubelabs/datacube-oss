// USE CATALOG and USE SCHEMA as in Datacube Catalog, by the actual API, with disposable PostgreSQL and IdP test. Common actual user: only group
// `users` that every member receives, with the Home itself, without administrator rule or joke rule. Read a table asks USE CATALOG in the catalog, USE
// SCHEMA in the scheme and SELECT in the table: before concession, refuses; with the three, reads by sample and SQL; Revoking takes out access.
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
import { adminContext, seedDuckdbEngine, testBudget } from '@datacube/runs/testing';
import { buildApp } from '../../src/index.ts';
import type { FastifyInstance } from 'fastify';

const A = 'tenant-a';
const WS = 'ws-1';
const MiB = 1024 ** 2;
let testDb: TestDb;
let app: Database;
let idp: TestIdp;
let fastify: FastifyInstance;
let catalog: CatalogService;
let datasetId = '';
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
  await app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    const grant = (subjectId: string, groups: string[]) => grantMembership(s, { actor: ctx.actor, requestId: 'seed' }, { workspaceId: WS, subjectId, subjectKind: 'human', groups });
    await grant('admin', ['admins']);
    await grant('cur', ['users']);
    // The engine pool has Can use for `users`, as the installation leaves.
    await seedDuckdbEngine(s, ctx, WS);
    for (const kind of ['catalog', 'schema', 'connector', 'query']) await publishPolicy(s, ctx, { policyId: `admins-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind }, operations: ['create', 'read', 'write', 'execute'] });
    await publishPolicy(s, ctx, { policyId: 'admins-dataset', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'region'] });
    await publishPolicy(s, ctx, { policyId: 'svc-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'region'] });
    await ensureWorkspaceHome(s, WS, { subjectId: 'cur', email: 'cur@example.invalid' }, { principal: ctx.actor, requestId: 'seed' });
  });
});
after(async () => {
  await fastify.close();
  await idp.stop();
  await testDb.drop();
  assert.deepEqual(unexpected, []);
});

let keys = 0;
const call = async (method: 'GET' | 'POST' | 'PUT', url: string, who: string, body?: unknown, headers: Record<string, string> = {}) => {
  const token = await idp.token({ sub: who, tenant: A, workspace: WS, scope: 'datacube.read' });
  const response = await fastify.inject({
    method, url,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'idempotency-key': `k-${++keys}` } : {}), ...headers },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  let parsed: any;
  try { parsed = JSON.parse(response.body); } catch { parsed = undefined; }
  return { status: response.statusCode, body: parsed, raw: response.body, headers: response.headers as Record<string, any> };
};
const service = { tenantId: A, workspaceId: WS, subjectId: 'svc-writer', subjectKind: 'service', groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
const publish = async (id: string, snapshotId: string) => app.withTenant(A, async s => unwrap(await catalog.commitSnapshot(s, { principal: service, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } } as never, {
  commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest: `sha256:${'1'.repeat(64)}`, runId: `seed-${snapshotId}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `commit-${snapshotId}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
  schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `b-${snapshotId}`, version: 'v1' },
}, { requestId: 'seed' })));

/** Grant (level) or revoke (null) by the same route as the Permissions tab, with If-Match. */
async function grantTo(kind: string, id: string, level: string, revoke = false) {
  const current = await call('GET', `/v1/permissions/${kind}/${encodeURIComponent(id)}`, 'admin');
  assert.equal(current.status, 200, current.raw);
  const row = current.body.grants.find((g: any) => g.principal.kind === 'human' && g.principal.id === 'cur' && g.level === level && !g.inheritedFrom);
  const change = revoke ? { principal: { kind: 'human', id: 'cur' }, level: null, policyId: row.policyId } : { principal: { kind: 'human', id: 'cur' }, level };
  const changed = await call('PUT', `/v1/permissions/${kind}/${encodeURIComponent(id)}`, 'admin', { changes: [change] }, { 'if-match': current.headers.etag });
  assert.equal(changed.status, 200, changed.raw);
  return changed.body;
}
const missing = (privilege: string, securable: string, name: string) => `[INSUFFICIENT_PERMISSIONS] Insufficient privileges: User does not have ${privilege} on ${securable} '${name}'. SQLSTATE: 42501`;
const sample = () => call('GET', '/v1/tables/lake/bronze/vendas/sample?limit=10', 'cur');
const names = async (url: string) => { const r = await call('GET', url, 'cur'); return r.status === 200 ? r.body.items.map((item: any) => item.name) : r.status; };
const runBody = (id: string) => ({ query: { tenantId: A, workspaceId: WS, kind: 'query', id, version: '1' }, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } });

test('USE CATALOG, USE SCHEMA and SELECT: refuses before, 403 which says what is missing, sample and SQL then, revoke strip', async () => {
  assert.equal((await call('POST', '/v1/catalogs', 'admin', { name: 'lake' })).status, 201);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', 'admin', { name: 'bronze' })).status, 201);
  const connector = await call('POST', '/v1/connectors', 'admin', {
    name: 'Vendas', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', destination: { catalog: 'lake', schema: 'bronze', table: 'vendas' },
    file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }, { column: { name: 'region', type: 'string', nullable: false } }] },
  });
  assert.equal(connector.status, 201, connector.raw);
  datasetId = connector.body.dataset.id;
  await publish(datasetId, 'snap-vendas');

  // Before any concession: the tree shows nothing and the table does not exist for it.
  assert.deepEqual(await names('/v1/catalogs'), []);
  assert.equal((await call('GET', '/v1/catalogs/lake/schemas', 'cur')).status, 404);
  assert.equal((await sample()).status, 404);
  assert.equal((await call('POST', '/v1/queries:save', 'cur', { queryId: 'q-antes', sql: 'SELECT * FROM lake.bronze.vendas', dialect: 'duckdb', parameters: null })).status, 404);

  // Only SELECT (the case of the trial): the refusal says USE CATALOG is missing.
  await grantTo('dataset', datasetId, 'SELECT');
  const onlySelect = await sample();
  assert.equal(onlySelect.status, 403, onlySelect.raw);
  assert.equal(onlySelect.body.message, missing('USE CATALOG', 'Catalog', 'lake'));
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas', 'cur')).body.message, missing('USE CATALOG', 'Catalog', 'lake'));

  // USE CATALOG awarded in the Permissions tab of the catalog: the catalogue appears; missing USE SCHEMA.
  const catalogGrants = await grantTo('catalog', 'lake', 'USE CATALOG');
  assert.ok(catalogGrants.grants.some((g: any) => g.principal.id === 'cur' && g.level === 'USE CATALOG' && g.operations.includes('use_catalog')));
  assert.deepEqual(await names('/v1/catalogs'), ['lake']);
  assert.deepEqual(await names('/v1/catalogs/lake/schemas'), []);
  assert.equal((await call('GET', '/v1/catalogs/lake', 'cur')).status, 200);
  const noSchema = await sample();
  assert.equal(noSchema.status, 403, noSchema.raw);
  assert.equal(noSchema.body.message, missing('USE SCHEMA', 'Schema', 'lake.bronze'));
  const sqlRefused = await call('POST', '/v1/queries:save', 'cur', { queryId: 'q-sem-esquema', sql: 'SELECT * FROM lake.bronze.vendas', dialect: 'duckdb', parameters: null });
  assert.equal(sqlRefused.status, 403, sqlRefused.raw);
  assert.equal(sqlRefused.body.message, missing('USE SCHEMA', 'Schema', 'lake.bronze'));
  // USE CATALOG only exists in the catalogue.
  const current = await call('GET', '/v1/permissions/schema/lake.bronze', 'admin');
  assert.equal((await call('PUT', '/v1/permissions/schema/lake.bronze', 'admin', { changes: [{ principal: { kind: 'human', id: 'cur' }, level: 'USE CATALOG' }] }, { 'if-match': current.headers.etag })).status, 400);

  // USE SCHEMA in the schema: the tree shows scheme and table; sample and SQL work (the query goes to her Home, without `query` type rule).
  await grantTo('schema', 'lake.bronze', 'USE SCHEMA');
  assert.deepEqual(await names('/v1/catalogs/lake/schemas'), ['bronze']);
  assert.deepEqual(await names('/v1/catalogs/lake/schemas/bronze/tables'), ['vendas']);
  assert.equal((await call('GET', '/v1/catalogs/lake/schemas/bronze', 'cur')).status, 200);
  const read = await sample();
  assert.equal(read.status, 202, read.raw);
  assert.equal((await call('GET', read.headers.location, 'cur')).status, 200);
  const saved = await call('POST', '/v1/queries:save', 'cur', { queryId: 'q-cur', sql: 'SELECT region, COUNT(*) AS n FROM lake.bronze.vendas GROUP BY region', dialect: 'duckdb', parameters: null });
  assert.equal(saved.status, 201, saved.raw);
  const run = await call('POST', '/v1/queries', 'cur', runBody('q-cur'));
  assert.equal(run.status, 202, run.raw);
  // She's the owner of the consultation she created and no one else sees her.
  assert.equal((await call('GET', '/v1/queries/q-cur', 'cur')).status, 200);

  // Repeal USE SCHEMA removes access, also from the already saved query.
  await grantTo('schema', 'lake.bronze', 'USE SCHEMA', true);
  assert.equal((await sample()).body.message, missing('USE SCHEMA', 'Schema', 'lake.bronze'));
  const runRevoked = await call('POST', '/v1/queries', 'cur', runBody('q-cur'));
  assert.equal(runRevoked.status, 403, runRevoked.raw);
  assert.equal(runRevoked.body.message, missing('USE SCHEMA', 'Schema', 'lake.bronze'));
  assert.deepEqual(await names('/v1/catalogs/lake/schemas'), []);

  // USE SCHEMA in the catalog is for all his schematics.
  await grantTo('catalog', 'lake', 'USE SCHEMA');
  assert.deepEqual(await names('/v1/catalogs/lake/schemas'), ['bronze']);
  assert.equal((await sample()).status, 202);

  // Repeal SELECT: the table does not exist for it again; revoke USE CATALOG with the catalog.
  await grantTo('dataset', datasetId, 'SELECT', true);
  assert.equal((await sample()).status, 404);
  assert.equal((await call('POST', '/v1/queries', 'cur', runBody('q-cur'))).status, 404);
  assert.deepEqual(await names('/v1/catalogs/lake/schemas/bronze/tables'), []);
  await grantTo('catalog', 'lake', 'USE CATALOG', true);
  assert.deepEqual(await names('/v1/catalogs'), []);
});
