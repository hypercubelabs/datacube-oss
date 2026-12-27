// Standard Concessions of the `workspace` catalog, as in the reference, by the actual API with disposable PostgreSQL and IdP test. Tenant and workspace
// are the installation ones, and it is the actual bootstrap (installation/src/catalog-names.ts) that grants it, as in each `datacube up`.
// Common real user: only the `users` group that every member receives. Patterns give USE CATALOG in `workspace` and USE SCHEMA, CREATE TABLE, CREATE VOLUME
// and CREATE FUNCTION in `workspace.default`, never SELECT: without concession in the table it does not exist (404); with SELECT in it, reads without
// need nothing else; in a catalog created later, it continues to ask for USE CATALOG and USE SCHEMA.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createCatalogService, ensureDefaultNamespaces, ensureWorkspaceHome, unwrap, workspaceCatalogDefaults } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { decide, operationsFor, publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { bootstrapCatalog } from '../../../installation/src/catalog-names.ts';
import { buildApp } from '../../src/index.ts';
import type { FastifyInstance } from 'fastify';

const I = 'installation';
const WS = 'default';
let testDb: TestDb;
let app: Database;
let idp: TestIdp;
let fastify: FastifyInstance;
let catalog: CatalogService;
let policyKey: Buffer;
const unexpected: unknown[] = [];

before(async () => {
  testDb = await createTestDb();
  app = testDb.openApp(8);
  idp = await TestIdp.start();
  policyKey = randomBytes(32);
  catalog = createCatalogService({ cursorKey: randomBytes(32), policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher() });
  const runs = createRunsService({ policy: { versionKey: policyKey }, config: { tenantMaxPendingRuns: 50 } });
  fastify = buildApp({
    context: { readiness: [], db: app, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policyKey }), policy: { versionKey: policyKey }, catalog }, runs },
    onError: error => unexpected.push(error),
  });
  await app.withTenant(I, async s => {
    const ctx = adminContext(I, WS);
    const grant = (subjectId: string, groups: string[]) => grantMembership(s, { actor: ctx.actor, requestId: 'seed' }, { workspaceId: WS, subjectId, subjectKind: 'human', groups });
    await grant('admin', ['admins']);
    await grant('cur', []);
    await seedDuckdbEngine(s, ctx, WS);
    // Who manages the catalog in this test: creates and manages the access (the Permissions tab) of catalogues, schemas and tables.
    for (const kind of ['catalog', 'schema'] as const) await publishPolicy(s, ctx, { policyId: `admins-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind }, operations: ['create', ...operationsFor(kind, 'manage')], allowedColumns: ['id', 'region'] });
    await publishPolicy(s, ctx, { policyId: 'admins-connector', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'connector' }, operations: ['create', 'read', 'write', 'execute'] });
    await publishPolicy(s, ctx, { policyId: 'admins-dataset', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', ...operationsFor('dataset', 'manage')], allowedColumns: ['id', 'region'] });
    await publishPolicy(s, ctx, { policyId: 'svc-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'region'] });
    await ensureWorkspaceHome(s, WS, { subjectId: 'cur', email: 'cur@example.invalid' }, { principal: ctx.actor, requestId: 'seed' });
    // Installation of before this version: catalog and standard scheme exist without concession.
    await ensureDefaultNamespaces(s, WS, { principal: ctx.actor, requestId: 'seed' });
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
  const token = await idp.token({ sub: who, tenant: I, workspace: WS, scope: 'datacube.read' });
  const response = await fastify.inject({
    method, url,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'idempotency-key': `k-${++keys}` } : {}), ...headers },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  let parsed: any;
  try { parsed = JSON.parse(response.body); } catch { parsed = undefined; }
  return { status: response.statusCode, body: parsed, raw: response.body, headers: response.headers as Record<string, any> };
};
const service = { tenantId: I, workspaceId: WS, subjectId: 'svc-writer', subjectKind: 'service', groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
const publish = async (id: string, snapshotId: string) => app.withTenant(I, async s => unwrap(await catalog.commitSnapshot(s, { principal: service, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } } as never, {
  commit: { dataset: { tenantId: I, workspaceId: WS, kind: 'dataset', id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest: `sha256:${'1'.repeat(64)}`, runId: `seed-${snapshotId}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `commit-${snapshotId}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
  schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: I, workspaceId: WS, kind: 'iceberg-binding', id: `b-${snapshotId}`, version: 'v1' },
}, { requestId: 'seed' })));
const table = async (catalogName: string, schema: string, name: string) => {
  const connector = await call('POST', '/v1/connectors', 'admin', {
    name, adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', destination: { catalog: catalogName, schema, table: name },
    file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }, { column: { name: 'region', type: 'string', nullable: false } }] },
  });
  assert.equal(connector.status, 201, connector.raw);
  await publish(connector.body.dataset.id, `snap-${name}`);
  return connector.body.dataset.id as string;
};
/** Grant (level) or revoke (null) by the same route as the Permissions tab, with If-Match. */
async function change(kind: string, id: string, principal: { kind: 'human' | 'group'; id: string }, level: string | null) {
  const current = await call('GET', `/v1/permissions/${kind}/${encodeURIComponent(id)}`, 'admin');
  assert.equal(current.status, 200, current.raw);
  const body = level === null
    ? { changes: current.body.grants.filter((g: any) => g.principal.kind === principal.kind && g.principal.id === principal.id && !g.inheritedFrom && !g.owner).map((g: any) => ({ principal, level: null, policyId: g.policyId })) }
    : { changes: [{ principal, level }] };
  const changed = await call('PUT', `/v1/permissions/${kind}/${encodeURIComponent(id)}`, 'admin', body, { 'if-match': current.headers.etag });
  assert.equal(changed.status, 200, changed.raw);
  return changed.body;
}
const cur = { kind: 'human' as const, id: 'cur' };
const missing = (privilege: string, securable: string, name: string) => `[INSUFFICIENT_PERMISSIONS] Insufficient privileges: User does not have ${privilege} on ${securable} '${name}'. SQLSTATE: 42501`;
const names = async (url: string) => { const r = await call('GET', url, 'cur'); return r.status === 200 ? r.body.items.map((item: any) => item.name) : r.status; };
const usersRules = () => app.withTenant(I, async s => (await s.query<{ policy_id: string; resource_kind: string; resource_id: string; operations: string[]; versions: number; revoked: boolean }>(
  "SELECT policy_id, resource_kind, resource_id, operations, expires_at IS NOT NULL AS revoked, (SELECT count(*)::int FROM fundacao.policies q WHERE q.tenant_id=p.tenant_id AND q.workspace_id=p.workspace_id AND q.policy_id=p.policy_id) AS versions FROM fundacao.effective_policies p WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='group' AND subject_id='users' AND resource_kind IN ('catalog','schema') ORDER BY resource_kind, operations",
  [I, WS])).rows);
const sql = (statement: string, who = 'cur') => call('POST', '/v1/sql-commands', who, { statement });

test('workspace catalog patterns: Bootstrap grants the group users what the reference grants, never SELECT, and only once', async () => {
  const sales = await table('workspace', 'default', 'vendas');
  // Before the update step (old installation): the ordinary person does not see the catalog.
  assert.deepEqual(await usersRules(), []);
  assert.deepEqual(await names('/v1/catalogs'), []);
  assert.equal((await sql('CREATE TABLE workspace.default.antes (id BIGINT)')).status, 403);

  await app.withTenant(I, s => bootstrapCatalog(s));
  const rules = await usersRules();
  assert.deepEqual(rules.map(r => [r.resource_kind, r.resource_id, r.operations.join()]), [
    ['catalog', 'workspace', 'use_catalog'],
    ['schema', 'workspace.default', 'create'],
    ['schema', 'workspace.default', 'create_function'],
    ['schema', 'workspace.default', 'create_volume'],
    ['schema', 'workspace.default', 'use_schema'],
  ]);
  assert.ok(rules.every(r => !r.operations.includes('read') && r.policy_id.startsWith('share-')));
  assert.equal(workspaceCatalogDefaults.length, 5);
  // By the normal path: audited publication, on behalf of the installer.
  const audits = (await testDb.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation='policy.publish' AND subject_id='system-installer' AND resource_kind='policy' AND resource_id=ANY($2::text[])", [I, rules.map(r => r.policy_id)])).rows[0]!.n;
  assert.equal(audits, 5);

  // In the Permissions tab, the lines are from the users group, direct and editable, with the name of privilege.
  const catalogView = await call('GET', '/v1/permissions/catalog/workspace', 'admin');
  assert.deepEqual(catalogView.body.grants.filter((g: any) => g.principal.id === 'users').map((g: any) => [g.level, g.editable, g.inheritedFrom]), [['USE CATALOG', true, null]]);
  const schemaView = await call('GET', '/v1/permissions/schema/workspace.default', 'admin');
  assert.deepEqual(schemaView.body.grants.filter((g: any) => g.principal.id === 'users').map((g: any) => g.level).sort(), ['CREATE FUNCTION', 'CREATE TABLE', 'CREATE VOLUME', 'USE SCHEMA']);

  // Without concession in the table, it does not exist for the person: it is missing from the list and reading is 404.
  assert.deepEqual(await names('/v1/catalogs'), ['workspace']);
  assert.deepEqual(await names('/v1/catalogs/workspace/schemas'), ['default']);
  assert.deepEqual(await names('/v1/catalogs/workspace/schemas/default/tables'), []);
  assert.equal((await call('GET', '/v1/tables/workspace/default/vendas/sample?limit=10', 'cur')).status, 404);
  assert.equal((await call('GET', '/v1/tables/workspace/default/vendas', 'cur')).status, 404);
  // With SELECT on the table, you read without needing anything else.
  await change('dataset', sales, cur, 'SELECT');
  const read = await call('GET', '/v1/tables/workspace/default/vendas/sample?limit=10', 'cur');
  assert.equal(read.status, 202, read.raw);
  assert.equal((await call('GET', read.headers.location, 'cur')).status, 200);
  assert.deepEqual(await names('/v1/catalogs/workspace/schemas/default/tables'), ['vendas']);

  // The privileges of creation are truly worth in the standard scheme, and only in it.
  const identity = { principal: { tenantId: I, workspaceId: WS, subjectId: 'cur', subjectKind: 'human', groups: ['users'], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }, delegate: null } as unknown as ResolvedIdentity;
  const allows = (kind: string, id: string, operation: string) => app.withTenant(I, async s => (await decide(s, identity, { resource: { tenantId: I, workspaceId: WS, kind, id, version: 'current' }, operation, purpose: 'interactive' }, { versionKey: policyKey })).allow);
  assert.deepEqual(await Promise.all([['use_schema'], ['create'], ['create_volume'], ['create_function']].map(([op]) => allows('schema', 'workspace.default', op!))), [true, true, true, true]);
  assert.deepEqual([await allows('schema', 'workspace.default', 'read'), await allows('catalog', 'workspace', 'read'), await allows('catalog', 'workspace', 'create')], [false, false, false]);
  const created = await sql('CREATE TABLE workspace.default.notas (id BIGINT NOT NULL, texto STRING)');
  assert.equal(created.status, 200, created.raw);
  assert.equal(created.body.kind, 'create_table');
  const fn = await sql("CREATE FUNCTION workspace.default.oculta(v STRING) RETURNS STRING RETURN '***'");
  assert.equal(fn.status, 200, fn.raw);

  // A catalog created after does not earn anything: it continues to ask USE CATALOG and USE SCHEMA, and create table in it is refused.
  assert.equal((await call('POST', '/v1/catalogs', 'admin', { name: 'lake' })).status, 201);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', 'admin', { name: 'bronze' })).status, 201);
  const raw = await table('lake', 'bronze', 'eventos');
  await change('dataset', raw, cur, 'SELECT');
  const sample = () => call('GET', '/v1/tables/lake/bronze/eventos/sample?limit=10', 'cur');
  assert.equal((await sample()).body.message, missing('USE CATALOG', 'Catalog', 'lake'));
  await change('catalog', 'lake', cur, 'USE CATALOG');
  assert.equal((await sample()).body.message, missing('USE SCHEMA', 'Schema', 'lake.bronze'));
  assert.ok([403, 404].includes((await sql('CREATE TABLE lake.bronze.intruso (id BIGINT)')).status));
  assert.equal(await app.withTenant(I, s => catalog.tableExists(s, WS, { catalog: 'lake', schema: 'bronze', table: 'intruso' })), false);

  // A new `datacube up` doesn't publish anything new.
  await app.withTenant(I, s => bootstrapCatalog(s));
  assert.deepEqual((await usersRules()).map(r => [r.versions, r.revoked]), [[1, false], [1, false], [1, false], [1, false], [1, false]]);

  // Repealed by the Permissions tab, it's still revoked after the next bootstrap.
  await change('catalog', 'workspace', { kind: 'group', id: 'users' }, null);
  assert.deepEqual(await names('/v1/catalogs'), ['lake']);
  assert.equal((await call('GET', '/v1/tables/workspace/default/vendas/sample?limit=10', 'cur')).body.message, missing('USE CATALOG', 'Catalog', 'workspace'));
  await app.withTenant(I, s => bootstrapCatalog(s));
  assert.deepEqual(await names('/v1/catalogs'), ['lake']);
  assert.deepEqual((await usersRules()).map(r => [r.resource_kind, r.versions, r.revoked]), [['catalog', 2, true], ['schema', 1, false], ['schema', 1, false], ['schema', 1, false], ['schema', 1, false]]);
});

test('CREATE TABLE is scoped to the schema and the Permissions tab records a create operation', async () => {
  const current = await call('GET', '/v1/permissions/catalog/lake', 'admin');
  assert.equal((await call('PUT', '/v1/permissions/catalog/lake', 'admin', { changes: [{ principal: cur, level: 'CREATE TABLE' }] }, { 'if-match': current.headers.etag })).status, 400);
  const granted = await change('schema', 'lake.bronze', cur, 'CREATE TABLE');
  assert.deepEqual(granted.grants.filter((g: any) => g.principal.id === 'cur').map((g: any) => [g.level, g.operations.join()]), [['CREATE TABLE', 'create']]);
  // With USE SCHEMA and CREATE TABLE in the scheme, the common person creates the table on it.
  await change('schema', 'lake.bronze', cur, 'USE SCHEMA');
  const created = await sql('CREATE TABLE lake.bronze.minha (id BIGINT)');
  assert.equal(created.status, 200, created.raw);
  await change('schema', 'lake.bronze', cur, null);
  assert.equal((await sql('CREATE TABLE lake.bronze.outra (id BIGINT)')).status, 403);
});
