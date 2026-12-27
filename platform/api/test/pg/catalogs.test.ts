// Catalog, schemas and tables (DAT-55) by the actual API: Datacube Catalog type names, workspace.default standard, destination of intake (409 in existing name,
// use_existing), detail with columns filtered by policy, list only what the person reads and the sample as run (202). Actual PostgreSQL, IdP test, no storage.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createCatalogService, unwrap } from '@datacube/catalog';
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
      const rule = (policyId: string, group: string, kind: string, operations: string[], columns?: string[]) =>
        publishPolicy(s, ctx, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(columns ? { allowedColumns: columns } : {}) });
      for (const kind of ['catalog', 'schema', 'connector', 'query']) await rule(`admins-${kind}`, 'admins', kind, ['create', 'read', 'write', 'execute']);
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
const call = async (method: 'GET' | 'POST', url: string, token: string | null, body?: unknown) => {
  const response = await fastify.inject({
    method, url,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method === 'POST' ? { 'idempotency-key': `k-${++keys}` } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  let parsed: any;
  try { parsed = JSON.parse(response.body); } catch { parsed = undefined; }
  return { status: response.statusCode, body: parsed, headers: response.headers as Record<string, any> };
};
const user = (sub: string, tenant = A) => idp.token({ sub, tenant, workspace: WS, scope: 'datacube.read' });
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

test('without token is 401; names outside the rule are 400; catalog and schema: create, repeat (409), read and page', async () => {
  for (const [method, url] of [['GET', '/v1/catalogs'], ['POST', '/v1/catalogs'], ['GET', '/v1/catalogs/x/schemas'], ['GET', '/v1/tables/a/b/c'], ['GET', '/v1/tables/a/b/c/sample']] as const) assert.equal((await call(method, url, null, method === 'POST' ? {} : undefined)).status, 401, url);
  const admin = await user('admin');
  for (const name of ['Maiusculas', 'com-hifen', 'com espaco', '', 'a'.repeat(64)]) assert.equal((await call('POST', '/v1/catalogs', admin, { name })).status, 400, name);
  assert.equal((await call('POST', '/v1/catalogs', admin, { name: 'lake', extra: 1 })).status, 400);
  const created = await call('POST', '/v1/catalogs', admin, { name: 'lake' });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'lake');
  assert.equal(created.body.ownerSubjectId, 'admin');
  assert.equal((await call('POST', '/v1/catalogs', admin, { name: 'lake' })).status, 409);
  assert.equal((await call('POST', '/v1/catalogs', await user('ana'), { name: 'outro' })).status, 403);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'bronze' })).status, 201);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'bronze' })).status, 409);
  assert.equal((await call('POST', '/v1/catalogs/nao_existe/schemas', admin, { name: 'x' })).status, 404);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', await user('ana'), { name: 'prata' })).status, 403);
  const commented = await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'commented', comment: 'Comentário criado atomicamente', storageRoot: null });
  assert.equal(commented.status, 201);
  assert.equal(commented.body.description, 'Comentário criado atomicamente');
  assert.equal(commented.body.metadataRevision, 1);
  const schemaPage = await call('GET', '/v1/catalogs/lake/schemas', admin);
  assert.equal(schemaPage.body.items.find((item: any) => item.name === 'commented')?.description, 'Comentário criado atomicamente');
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'information_schema' })).status, 400);
  // Since DAT-264 (CAT-19) the managed location needs to be below an external location that the person reads; without any, it is 400 in the field.
  const uncovered = await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'external', storageRoot: 's3://example/schema/' });
  assert.equal(uncovered.status, 400);
  assert.equal(uncovered.body.code, 'invalid_schema');
  assert.match(uncovered.body.message, /external location/);
  assert.equal((await call('GET', '/v1/catalogs/lake/schemas', admin)).body.items.some((item: any) => ['external', 'information_schema'].includes(item.name)), false);
  await call('POST', '/v1/catalogs', admin, { name: 'zeta' });
  const walked: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 10; guard += 1) {
    const page: any = await call('GET', `/v1/catalogs?limit=1${cursor ? `&cursor=${cursor}` : ''}`, admin);
    assert.equal(page.status, 200);
    walked.push(...page.body.items.map((item: any) => item.name));
    cursor = page.body.nextCursor;
    if (cursor === null) break;
  }
  assert.deepEqual(walked, ['lake', 'zeta']);
  assert.equal((await call('GET', '/v1/catalogs?cursor=%%%', admin)).status, 400);
  assert.equal((await call('GET', '/v1/catalogs?limit=0', admin)).status, 400);
  // Those who have no reading rule see nothing; the nonexistent scheme is 404; another tenant does not see.
  assert.deepEqual((await call('GET', '/v1/catalogs', await user('bob'))).body, { items: [], nextCursor: null });
  assert.equal((await call('GET', '/v1/catalogs/lake/schemas', await user('bob'))).status, 404);
  assert.equal((await call('GET', '/v1/catalogs/lake/schemas', await user('admin', B))).status, 404);
  const schemas = await call('GET', '/v1/catalogs/lake/schemas', await user('ana'));
  assert.deepEqual(schemas.body.items.map((item: any) => `${item.catalog}.${item.name}`), ['lake.bronze', 'lake.commented']);
});

test('destination of ingestion: standard workspace.default.<name> (with suffix if repeated), 409 in explicit destination and use_existing', async () => {
  const admin = await user('admin');
  const first = await call('POST', '/v1/connectors', admin, connectorBody('Pedidos de Março'));
  assert.equal(first.status, 201);
  assert.deepEqual(first.body.destination, { catalog: 'workspace', schema: 'default', table: 'pedidos_de_marco' });
  // The pattern was born together: workspace catalog and default scheme exist.
  assert.ok((await call('GET', '/v1/catalogs', admin)).body.items.some((item: any) => item.name === 'workspace'));
  assert.deepEqual((await call('GET', '/v1/catalogs/workspace/schemas', admin)).body.items.map((item: any) => item.name), ['default']);
  // Without destination, repeated normalized name wins suffix (the person did not choose the name); with explicit repeated destination is 409 (below).
  const second = await call('POST', '/v1/connectors', admin, connectorBody('pedidos de marco'));
  assert.equal(second.status, 201);
  assert.deepEqual(second.body.destination, { catalog: 'workspace', schema: 'default', table: 'pedidos_de_marco_2' });
  // Explicit destination in existing scheme.
  const explicit = await call('POST', '/v1/connectors', admin, connectorBody('Vendas', { destination: { catalog: 'lake', schema: 'bronze', table: 'vendas' } }));
  assert.equal(explicit.status, 201);
  assert.deepEqual(explicit.body.destination, { catalog: 'lake', schema: 'bronze', table: 'vendas' });
  // DAT-150: The table only exists by the connector of this person who has never received data; try again with the same rating reuse the connector (even dataset).
  const retried = await call('POST', '/v1/connectors', admin, connectorBody('Vendas 2', { destination: { catalog: 'lake', schema: 'bronze', table: 'vendas', mode: 'create' } }));
  assert.equal(retried.status, 201);
  assert.equal(retried.body.dataset.id, explicit.body.dataset.id);
  // Outside this case (here, another classification) the existing explicit destination continues 409.
  assert.equal((await call('POST', '/v1/connectors', admin, connectorBody('Vendas 2', { classification: 'restricted', destination: { catalog: 'lake', schema: 'bronze', table: 'vendas', mode: 'create' } }))).status, 409);
  assert.equal((await call('POST', '/v1/connectors', admin, connectorBody('Vendas 3', { destination: { catalog: 'lake', schema: 'prata', table: 'vendas' } }))).status, 404);
  assert.equal((await call('POST', '/v1/connectors', admin, connectorBody('Vendas 4', { destination: { catalog: 'lake', schema: 'bronze', table: 'Vendas' } }))).status, 400);
  // use_existing adds to the existing table: the new connector points to the same dataset; table that does not exist is 404.
  const again = await call('POST', '/v1/connectors', admin, connectorBody('Vendas de abril', { destination: { catalog: 'lake', schema: 'bronze', table: 'vendas', mode: 'use_existing' } }));
  assert.equal(again.status, 201);
  assert.equal(again.body.dataset.id, explicit.body.dataset.id);
  assert.deepEqual(again.body.destination, { catalog: 'lake', schema: 'bronze', table: 'vendas' });
  assert.equal((await call('POST', '/v1/connectors', admin, connectorBody('Fantasma', { destination: { catalog: 'lake', schema: 'bronze', table: 'fantasma', mode: 'use_existing' } }))).status, 404);
  // No deduplication key (like creating table in reference): Missing or empty dedupeKeys is accepted and returned empty; repeated or missing key continues 400.
  const { dedupeKeys: _omitted, ...semChave } = connectorBody('Sem chave');
  const noKey = await call('POST', '/v1/connectors', admin, semChave);
  assert.equal(noKey.status, 201);
  assert.deepEqual(noKey.body.dedupeKeys, []);
  assert.equal((await call('POST', '/v1/connectors', admin, connectorBody('Chave vazia', { dedupeKeys: [] }))).status, 201);
  assert.equal((await call('POST', '/v1/connectors', admin, connectorBody('Chave torta', { dedupeKeys: ['nao_existe'] }))).status, 400);
  // Without `create` in the scheme, explicit destination is 403.
  assert.equal((await call('POST', '/v1/connectors', await user('ana'), connectorBody('Da Ana', { destination: { catalog: 'lake', schema: 'bronze', table: 'da_ana' } }))).status, 403);
});

test('tables: list only what has version and the person reads; detail with columns allowed; sample is a run 202', async () => {
  const admin = await user('admin');
  const ana = await user('ana');
  const bob = await user('bob');
  const tables = async (token: string) => (await call('GET', '/v1/catalogs/lake/schemas/bronze/tables', token)).body;
  // Reserved by the connector, still without published version: does not appear.
  assert.deepEqual(await tables(admin), { items: [], nextCursor: null });
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas', admin)).status, 404);
  const datasetId = (await app.withTenant(A, s => s.query("SELECT dataset_id FROM dados.table_names WHERE table_name = 'vendas'"))).rows[0]!.dataset_id as string;
  await publish(datasetId, 'snap-vendas');
  const listed = await tables(admin);
  assert.equal(listed.items.length, 1);
  const {catalogId,...summary}=listed.items[0];
  assert.match(catalogId,/^cat:[a-f0-9]{32}$/);
  assert.deepEqual({ ...summary, updatedAt: undefined }, { catalog: 'lake', schema: 'bronze', name: 'vendas', dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'v1' }, version: 1, ownerSubjectId: 'admin', updatedAt: undefined, certification: null });
  const detail = await call('GET', '/v1/tables/lake/bronze/vendas', admin);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.columns.map((column: any) => column.name), ['id', 'region']);
  assert.equal(detail.body.snapshot.snapshotId, 'snap-vendas');
  assert.equal(detail.body.version, 1);
  assert.equal(detail.body.format, 'iceberg');
  assert.match(detail.body.tableId,/^tbl:[a-f0-9-]{36}$/);
  assert.equal(detail.body.createdBy,'admin');
  assert.equal(detail.body.updatedBy,'svc-writer');
  assert.equal(detail.body.storageLocation,null);
  assert.equal(detail.body.properties,null);
  // Column that policy does not allow to disappear from detail; those who do not read the dataset receive 404 (as if it did not exist).
  assert.deepEqual((await call('GET', '/v1/tables/lake/bronze/vendas', ana)).body.columns.map((column: any) => column.name), ['id']);
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas', bob)).status, 404);
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas', await user('admin', B))).status, 404);
  assert.equal((await call('GET', '/v1/tables/lake/bronze/nao_existe', admin)).status, 404);
  assert.equal((await call('GET', '/v1/tables/Lake/bronze/vendas', admin)).status, 400);
  assert.equal((await call('GET', '/v1/catalogs/lake/schemas/bronze/tables', bob)).status, 404);
  assert.equal((await tables(ana)).items.length, 1);
  // Sample: 202 with the run of the truckdb engine, Location of run and Link to the lines; the same order at the same minute returns the same run.
  const sample = await call('GET', '/v1/tables/lake/bronze/vendas/sample?limit=25', admin);
  assert.equal(sample.status, 202);
  assert.equal(sample.body.state, 'queued');
  assert.equal(sample.headers.location, `/v1/runs/${sample.body.ref.id}`);
  assert.equal(sample.headers.link, `</v1/results/${sample.body.ref.id}?limit=25>; rel="results"`);
  assert.equal((await call('GET', sample.headers.location, admin)).status, 200);
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas/sample?limit=25', admin)).body.ref.id, sample.body.ref.id);
  for (const bad of ['limit=0', 'limit=101', 'limit=x', 'outro=1']) assert.equal((await call('GET', `/v1/tables/lake/bronze/vendas/sample?${bad}`, admin)).status, 400, bad);
  // Without query permission (create/execute in query) the sample does not break; without reading the table is 404.
  assert.ok([403, 404].includes((await call('GET', '/v1/tables/lake/bronze/vendas/sample', ana)).status));
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas/sample', bob)).status, 404);
});

test('DROP TABLE: exige escrita e If-Match; some do Catalog e da amostra; dependentes falham com table_not_found; UNDROP na janela; purge vence e limpa em segundo plano', async () => {
  const admin = await user('admin'), ana = await user('ana'), bob = await user('bob');
  const send = async (method: 'DELETE' | 'POST', url: string, token: string, headers: Record<string, string> = {}) => {
    const response = await fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'idempotency-key': `d-${++keys}`, ...headers } });
    return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null, headers: response.headers as Record<string, any> };
  };
  const detail = await call('GET', '/v1/tables/lake/bronze/vendas', admin);
  const etag = detail.headers.etag as string;
  const datasetId = detail.body.dataset.id as string;
  // Without writing: the only one who reads (ana) is 403, who doesn't even read (bob) is 404; without If-Match is 400; old If-Match is 409.
  assert.equal((await send('DELETE', '/v1/tables/lake/bronze/vendas', ana, { 'if-match': etag })).status, 403);
  assert.equal((await send('DELETE', '/v1/tables/lake/bronze/vendas', bob, { 'if-match': etag })).status, 404);
  assert.equal((await send('DELETE', '/v1/tables/lake/bronze/vendas', admin)).status, 400);
  assert.equal((await send('DELETE', '/v1/tables/lake/bronze/vendas', admin, { 'if-match': '"99"' })).status, 409);
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas', admin)).status, 200);
  const key = 'drop-vendas';
  const dropped = await send('DELETE', '/v1/tables/lake/bronze/vendas', admin, { 'if-match': etag, 'idempotency-key': key });
  assert.equal(dropped.status, 204);
  // Repeating with the same key is the same result; without equal key, the table no longer exists.
  assert.equal((await send('DELETE', '/v1/tables/lake/bronze/vendas', admin, { 'if-match': etag, 'idempotency-key': key })).status, 204);
  assert.equal((await send('DELETE', '/v1/tables/lake/bronze/vendas', admin, { 'if-match': etag })).status, 404);
  // Add up on Catalog, list, search and Sample Data.
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas', admin)).status, 404);
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas/sample', admin)).status, 404);
  assert.deepEqual((await call('GET', '/v1/catalogs/lake/schemas/bronze/tables', admin)).body.items.map((item: any) => item.name), []);
  assert.equal((await app.withTenant(A, s => s.query('SELECT 1 FROM fundacao.search_index WHERE resource_id=$1', [datasetId]).catch(() => ({ rowCount: 0 })))).rowCount, 0);
  // Dependents (see, alert, job...) read the dataset by id: 404 table_not_found with errorClass catalog; full name only for owner and who deleted.
  const owner = await app.withTenant(A, s => catalog.datasetAccess(s, principal('admin', 'human', ['admins']), datasetId, { requestId: 'dep' }));
  const stranger = await app.withTenant(A, s => catalog.datasetAccess(s, principal('ana', 'human', ['readers']), datasetId, { requestId: 'dep' }));
  for (const found of [owner, stranger]) { assert.ok('refusal' in found); assert.deepEqual([found.refusal.status, found.refusal.code, found.refusal.extras?.errorClass], [404, 'table_not_found', 'catalog']); }
  assert.match((owner as any).refusal.extras.message, /lake\.bronze\.vendas/);
  assert.doesNotMatch((stranger as any).refusal.extras.message, /vendas/);
  // The name is free for another table; the deleted list shows the original only to whom it has deleted.
  const listed = await call('GET', '/v1/dropped-tables', admin);
  assert.deepEqual(listed.body.items.map((item: any) => [item.name, item.droppedBy, item.dataset.id]), [['vendas', 'admin', datasetId]]);
  assert.deepEqual((await call('GET', '/v1/dropped-tables', bob)).body.items, []);
  assert.equal((await send('POST', `/v1/dropped-tables/${datasetId}/restore`, bob)).status, 404);
  // UNDROP: Returns with the same name, version and snapshot.
  const restored = await send('POST', `/v1/dropped-tables/${datasetId}/restore`, admin);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.tableId,detail.body.tableId);
  assert.equal(restored.body.createdAt,detail.body.createdAt);
  assert.equal(restored.body.createdBy,detail.body.createdBy);
  assert.equal(restored.body.updatedBy,'admin');
  assert.deepEqual([restored.body.name, restored.body.snapshot.snapshotId, restored.body.dataset.id], ['vendas', 'snap-vendas', datasetId]);
  assert.equal((await call('GET', '/v1/tables/lake/bronze/vendas', admin)).status, 200);
  assert.equal((await send('POST', `/v1/dropped-tables/${datasetId}/restore`, admin)).status, 404);
  // Deletes again; after 30 days the purge records the ledger, no longer restores and the physical cleaning runs in the background (failure keeps in line).
  assert.equal((await send('DELETE', '/v1/tables/lake/bronze/vendas', admin, { 'if-match': (await call('GET', '/v1/tables/lake/bronze/vendas', admin)).headers.etag })).status, 204);
  const later = new Date(Date.now() + 31 * 86_400_000);
  const actor = { principal: (principal('admin', 'human', ['admins']) as { principal: never }).principal, requestId: 'purge' };
  const { purgeExpiredDroppedTables, drainTableCleanup } = await import('@datacube/catalog');
  assert.deepEqual(await app.withTenant(A, s => purgeExpiredDroppedTables(s, WS, actor, later)), [datasetId]);
  assert.deepEqual(await app.withTenant(A, s => purgeExpiredDroppedTables(s, WS, actor, later)), []);
  assert.equal((await app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='dataset' AND resource_id=$1", [datasetId]))).rowCount, 1);
  const calls: string[] = [];
  let failing = true;
  const cleaner = { async dropTable(d: { id: string }) { if (failing) throw new Error('Out of the air'); calls.push(`drop:${d.id}`); }, async purgeFiles(d: { id: string }) { calls.push(`files:${d.id}`); return 1; } };
  assert.deepEqual(await app.withTenant(A, s => drainTableCleanup(s, WS, cleaner, later)), []);
  failing = false;
  assert.deepEqual(await app.withTenant(A, s => drainTableCleanup(s, WS, cleaner, later)), [datasetId]);
  assert.deepEqual(await app.withTenant(A, s => drainTableCleanup(s, WS, cleaner, later)), []);
  assert.deepEqual(calls, [`drop:${datasetId}`, `files:${datasetId}`]);
  assert.equal((await send('POST', `/v1/dropped-tables/${datasetId}/restore`, admin)).status, 404);
});
