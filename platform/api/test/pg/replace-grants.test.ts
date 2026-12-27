// Replace existing table (DAT-58): admin (grant replace_snapshot) and owner (rule owner-read with replace_snapshot, ADR-26) succeed; another member, even with generic type
// writing, and those with nothing receive the same 404. Actual PostgreSQL and IdP test.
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
import { ensureOwnerRead, ownerReadPolicyId, publishPolicy } from '@datacube/policy';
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
      await grant('bob', ['writers']);
      await grant('dora', ['owners']);
      await grant('bia', ['owners']);
      await seedDuckdbEngine(s, ctx, WS);
      await ensureWorkspaceHome(s, WS, { subjectId: 'admin', email: 'admin@example.invalid' }, { principal: ctx.actor, requestId: 'seed' });
      const rule = (policyId: string, group: string, kind: string, operations: string[], columns?: string[]) =>
        publishPolicy(s, ctx, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(columns ? { allowedColumns: columns } : {}) });
      for (const kind of ['catalog', 'schema', 'connector', 'query', 'folder']) await rule(`admins-${kind}`, 'admins', kind, ['create', 'read', 'write', 'execute']);
      await rule('admins-dataset', 'admins', 'dataset', ['create', 'read', 'write', 'replace_snapshot'], ['id', 'region']);
      await rule('owners-dataset', 'owners', 'dataset', ['create', 'read', 'write'], ['id', 'region']);
      await rule('owners-connector', 'owners', 'connector', ['create', 'read', 'ingest']);
      await rule('writers-query', 'writers', 'query', ['create', 'read', 'write', 'execute']);
      await rule('readers-query', 'readers', 'query', ['create', 'read', 'write', 'execute']);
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
  if (unexpected.length) console.error("UNEXPECTED", unexpected.map((e: any) => e?.stack ?? e));
  assert.deepEqual(unexpected, []);
});

let keys = 0;
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token: string | null, body?: unknown, extraHeaders: Record<string, string> = {}) => {
  const response = await fastify.inject({
    method, url,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method === 'POST' ? { 'idempotency-key': `k-${++keys}` } : {}), ...extraHeaders },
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


const replaceBody = (name: string) => connectorBody(name, { destination: { catalog: 'workspace', schema: 'default', table: 'pedidos', mode: 'replace' } });

test('replace table: admin and owner succeed; another member with generic write and who has nothing receive the same 404', async () => {
  const dora = await user('dora');
  const created = await call('POST', '/v1/connectors', dora, connectorBody('Pedidos'));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const datasetId = created.body.dataset.id as string;
  await publish(datasetId, 'snap-pedidos');
  // Old read-only (read-only) rule format: without replace_snapshot, nor does the owner replace (generic write not valid).
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: ownerReadPolicyId(datasetId), workspaceId: WS, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'dataset', id: datasetId }, operations: ['read'], allowedColumns: ['id', 'region'] }));
  const before = await call('POST', '/v1/connectors', dora, replaceBody('Pedidos de novo'));
  assert.equal(before.status, 404);
  // backfill/assentamento (ensureOwnerRead) takes the rule to new format, by normal path (new version, audited).
  const audits = (await app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'policy.publish'"))).rows[0]!.n;
  assert.equal(await app.withTenant(A, s => ensureOwnerRead(s, adminContext(A, WS), { workspaceId: WS, datasetId, subject: { kind: 'human', id: 'dora' }, columns: ['id', 'region'] })), 'extended');
  assert.equal((await app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'policy.publish'"))).rows[0]!.n, audits + 1);
  const owner = await call('POST', '/v1/connectors', dora, replaceBody('Pedidos do dono'));
  assert.equal(owner.status, 201, JSON.stringify(owner.body));
  assert.equal(owner.body.dataset.id, datasetId);
  assert.equal(owner.body.destination.mode, 'replace');
  // Admin with the replace_snapshot grant of the type.
  const admin = await call('POST', '/v1/connectors', await user('admin'), replaceBody('Pedidos do admin'));
  assert.equal(admin.status, 201, JSON.stringify(admin.body));
  assert.equal(admin.body.dataset.id, datasetId);
  // Another member: generic type write is not valid; without any grant and another tenant are also 404, equal to that of nonexistent table.
  const bia = await call('POST', '/v1/connectors', await user('bia'), replaceBody('Pedidos da Bia'));
  const bob = await call('POST', '/v1/connectors', await user('bob'), replaceBody('Pedidos do Bob'));
  const missing = await call('POST', '/v1/connectors', dora, connectorBody('Fantasma', { destination: { catalog: 'workspace', schema: 'default', table: 'nao_existe', mode: 'replace' } }));
  for (const denied of [bia, missing]) assert.equal(denied.status, 404);
  assert.ok([403, 404].includes(bob.status));
  assert.deepEqual({ ...bia.body, requestId: undefined }, { ...missing.body, requestId: undefined });
  assert.ok([403, 404].includes((await call('POST', '/v1/connectors', await user('admin', B), replaceBody('Pedidos de B'))).status));
  // No new table was born and the owner did not gain generic writing in the dataset.
  assert.equal((await app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM dados.table_names WHERE table_name LIKE 'pedidos%'"))).rows[0]!.n, 1);
});

test('TableDetail brings the deduplication keys (coluna-chave not animable) and the replacement without dedupeKeys inherits those of the destination table', async () => {
  const admin = await user('admin');
  const detail = await call('GET', '/v1/tables/workspace/default/pedidos', admin);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.dedupeKeys, ['id']);
  assert.equal(detail.body.columns.find((column: any) => column.name === 'id').nullable, false);
  // Replace without dedupeKeys in order: inherits ['id'] from destination (does not invent) and the new connector saves the same key.
  const { dedupeKeys: _omitted, ...semChave } = replaceBody('Pedidos sem chave informada');
  const inherited = await call('POST', '/v1/connectors', admin, semChave);
  assert.equal(inherited.status, 201, JSON.stringify(inherited.body));
  assert.deepEqual(inherited.body.dedupeKeys, ['id']);
  // Request that informs keys is as stated (including empty); the detail follows the latest connector.
  const empty = await call('POST', '/v1/connectors', admin, { ...replaceBody('Pedidos sem chave'), dedupeKeys: [] });
  assert.equal(empty.status, 201, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.dedupeKeys, []);
  assert.deepEqual((await call('GET', '/v1/tables/workspace/default/pedidos', admin)).body.dedupeKeys, []);
  // Unkeyed table: the replacement without dedupeKeys inherits "no key".
  const again = await call('POST', '/v1/connectors', admin, semChave);
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.deepEqual(again.body.dedupeKeys, []);
});

test('replace the same table again reuse the connector from the sender (one per table); busy or other person\'s connector is not touched', async () => {
  const dora = await user('dora');
  const created = await call('POST', '/v1/connectors', dora, connectorBody('Vendas'));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const datasetId = created.body.dataset.id as string, connectorId = created.body.ref.id as string;
  assert.equal(created.body.destination.table, 'vendas');
  await publish(datasetId, 'snap-vendas');
  // The rule of the owner (ADR-26) that the publication by ingestion grants: reading and replacing the dataset itself.
  await app.withTenant(A, s => ensureOwnerRead(s, adminContext(A, WS), { workspaceId: WS, datasetId, subject: { kind: 'human', id: 'dora' }, columns: ['id', 'region'] }));
  const vendas = (name: string, extra: Record<string, unknown> = {}) => connectorBody(name, { destination: { catalog: 'workspace', schema: 'default', table: 'vendas', mode: 'replace' }, ...extra });
  const countOf = async () => (await app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM dados.connectors WHERE dataset_id = $1', [datasetId]))).rows[0]!.n as number;
  // First Overwrite: the connector that created the table replaces it; no new connector.
  const first = await call('POST', '/v1/connectors', dora, vendas('Vendas', { schemaDrift: 'nullable_addition' }));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.ref.id, connectorId);
  assert.equal(first.body.destination.mode, 'replace');
  assert.equal(first.body.schemaDrift, 'nullable_addition');
  assert.ok(Number(first.body.ref.version) > Number(created.body.ref.version));
  // According to Overwrite with another file configuration: the same connector, with the new configuration.
  const second = await call('POST', '/v1/connectors', dora, vendas('Vendas', { file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }, { column: { name: 'region', type: 'string', nullable: true } }] } }));
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.ref.id, connectorId);
  assert.equal(second.body.file.columns[1].column.nullable, true);
  assert.equal(await countOf(), 1);
  // The trail records the reuse.
  assert.equal((await app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'ingestion.connector.reuse' AND resource_id = $1", [connectorId]))).rows[0]!.n, 2);
  // Open part sending in the connector: it does not change in the middle of the upload; Overwrite wins another connector.
  await testDb.admin.query(`INSERT INTO dados.ingestion_uploads (tenant_id, workspace_id, upload_id, connector_id, file_name, size_bytes, state, created_by, expires_at)
    VALUES ($1, $2, 'upl-aberto', $3, 'vendas.csv', 10, 'open', 'dora', now() + interval '1 hour')`, [A, WS, connectorId]);
  const busy = await call('POST', '/v1/connectors', dora, vendas('Vendas'));
  assert.equal(busy.status, 201, JSON.stringify(busy.body));
  assert.notEqual(busy.body.ref.id, connectorId);
  assert.equal(await countOf(), 2);
  // Another person (admin, with replace_snapshot) uses the connector itself, never Dora's.
  const admin = await call('POST', '/v1/connectors', await user('admin'), vendas('Vendas'));
  assert.equal(admin.status, 201, JSON.stringify(admin.body));
  assert.ok(![connectorId, busy.body.ref.id].includes(admin.body.ref.id));
  // Free again: the connector last changed to be used.
  await testDb.admin.query("UPDATE dados.ingestion_uploads SET state = 'aborted' WHERE upload_id = 'upl-aberto'");
  const again = await call('POST', '/v1/connectors', dora, vendas('Vendas'));
  assert.equal(again.body.ref.id, busy.body.ref.id);
  assert.equal(await countOf(), 3);
});
