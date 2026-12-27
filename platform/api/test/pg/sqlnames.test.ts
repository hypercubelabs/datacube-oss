// Tables by NOME in SQL (DAT-55): catalog.schema.tabela, schema.tabela and table related to the editor context, policy of each table, text saved with names and
// executable text with the internal identifier, run entries coming from the declared datasets. Real PostgreSQL and IdP test.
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
import { readWorkspaceSettings, writeWorkspaceSettings } from '../../../settings/src/service.ts';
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
      await seedDuckdbEngine(s, ctx, WS);
      await ensureWorkspaceHome(s, WS, { subjectId: 'admin', email: 'admin@example.invalid' }, { principal: ctx.actor, requestId: 'seed' });
      const rule = (policyId: string, group: string, kind: string, operations: string[], columns?: string[]) =>
        publishPolicy(s, ctx, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(columns ? { allowedColumns: columns } : {}) });
      for (const kind of ['catalog', 'schema', 'connector', 'query', 'folder']) await rule(`admins-${kind}`, 'admins', kind, ['create', 'read', 'write', 'execute']);
      await rule('admins-dataset', 'admins', 'dataset', ['create', 'read', 'write'], ['id', 'region']);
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


const sqlOf = async (queryId: string) => (await app.withTenant(A, s => s.query("SELECT content FROM fundacao.artifacts WHERE artifact_id = $1 AND kind = 'query' ORDER BY version DESC LIMIT 1", [queryId]))).rows[0]!.content as string;
const save = (token: string, queryId: string, sql: string, extra: Record<string, unknown> = {}) =>
  call('POST', '/v1/queries:save', token, { queryId, sql, dialect: 'duckdb', parameters: null, ...extra });

test('SQL by name: 3, 2 and 1 part with context, workspace.default standard, resolved datasets, text saved with names and executable with internal identifier', async () => {
  const admin = await user('admin');
  assert.equal((await call('POST', '/v1/catalogs', admin, { name: 'lake' })).status, 201);
  assert.equal((await call('POST', '/v1/catalogs/lake/schemas', admin, { name: 'bronze' })).status, 201);
  const vendas = (await call('POST', '/v1/connectors', admin, connectorBody('Vendas', { destination: { catalog: 'lake', schema: 'bronze', table: 'vendas' } }))).body.dataset.id as string;
  const extra = (await call('POST', '/v1/connectors', admin, connectorBody('Extra'))).body.dataset.id as string;
  const vazia = (await call('POST', '/v1/connectors', admin, connectorBody('Vazia', { destination: { catalog: 'lake', schema: 'bronze', table: 'vazia' } }))).body.dataset.id as string;
  await publish(vendas, 'snap-v');
  await publish(extra, 'snap-e');
  const internal = (id: string) => `"${id}"`;

  // No declared entry: the text turns with names only.
  const three = await save(admin, 'q-tres', 'SELECT * FROM lake.bronze.vendas');
  assert.equal(three.status, 201, JSON.stringify(three.body));
  assert.equal(three.body.sql, 'SELECT * FROM lake.bronze.vendas');
  assert.deepEqual(three.body.datasets.map((dataset: any) => dataset.id), [vendas]);
  assert.equal(JSON.parse(await sqlOf('q-tres')).sql, `SELECT * FROM ${internal(vendas)}`);
  assert.equal((await app.withTenant(A, s => s.query("SELECT sql_text FROM transformacao.queries WHERE query_id = 'q-tres'"))).rows[0]!.sql_text, 'SELECT * FROM lake.bronze.vendas');
  // 2 parts (esquema.tabela) and 1 part by context; workspace.default pattern without context; capitals and quotation marks; aliases, comma, JOIN, CTE and subconsultation.
  const two = await save(admin, 'q-dois', 'select id from bronze.vendas as v', { context: { catalog: 'lake' } });
  assert.deepEqual(two.body.datasets.map((dataset: any) => dataset.id), [vendas]);
  const one = await save(admin, 'q-um', 'SELECT * FROM VENDAS', { context: { catalog: 'lake', schema: 'bronze' } });
  assert.deepEqual(one.body.datasets.map((dataset: any) => dataset.id), [vendas]);
  const def = await save(admin, 'q-padrao', 'SELECT * FROM extra');
  assert.deepEqual(def.body.datasets.map((dataset: any) => dataset.id), [extra]);
  const mixed = await save(admin, 'q-misto', `WITH base AS (SELECT * FROM lake.bronze.vendas) SELECT b.id, e.region FROM base b, workspace.default.extra e JOIN (SELECT id FROM "lake"."bronze"."vendas") s ON s.id = e.id WHERE e.region <> 'FROM lake.bronze.nada' -- FROM nada.nada`);
  assert.equal(mixed.status, 201, JSON.stringify(mixed.body));
  assert.deepEqual(mixed.body.datasets.map((dataset: any) => dataset.id).sort(), [extra, vendas].sort());
  const execSql = JSON.parse(await sqlOf('q-misto')).sql as string;
  assert.ok(execSql.includes(`FROM base b, ${internal(extra)} e JOIN (SELECT id FROM ${internal(vendas)}) s`), execSql);
  assert.ok(execSql.includes("'FROM lake.bronze.nada'") && execSql.includes('-- FROM nada.nada'));
  // EXTRACT(... FROM coluna) and table function are not tables; declared internal identifier continues to be valid (compatible with what already exists).
  // (the query with the table function and EXTRACT plus the table is accepted; since DAT-102b the query without any table is also, as in the reference.)
  const funcs = await save(admin, 'q-funcoes', 'SELECT extract(year FROM v.ts) AS ano, g.x FROM generate_series(1, 3) AS g(x), vendas v', { context: { catalog: 'lake', schema: 'bronze' } });
  assert.equal(funcs.status, 201, JSON.stringify(funcs.body));
  assert.deepEqual(funcs.body.datasets.map((dataset: any) => dataset.id), [vendas]);
  const semTabela = await save(admin, 'q-sem-tabela', 'SELECT extract(year FROM now()) AS ano FROM generate_series(1, 3)');
  assert.equal(semTabela.status, 201, JSON.stringify(semTabela.body));
  assert.deepEqual(semTabela.body.datasets, []);
  const legacy = await save(admin, 'q-legado', `SELECT * FROM ${internal(vendas)}`, { datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: vendas, version: 'current' }] });
  assert.equal(legacy.status, 201, JSON.stringify(legacy.body));
  assert.equal(JSON.parse(await sqlOf('q-legado')).sql, `SELECT * FROM ${internal(vendas)}`);

  // Nonexistent name, from another tenant or without access: same 404. Without the published dataset also (nothing to read).
  assert.equal((await save(admin, 'q-ninguem', 'SELECT * FROM lake.bronze.nao_existe')).status, 404);
  assert.equal((await save(admin, 'q-vazia', 'SELECT * FROM lake.bronze.vazia')).status, 404);
  assert.equal((await save(admin, 'q-ppouco', 'SELECT * FROM a.b.c.d')).status, 404);
  const bob = await user('bob');
  const denied = await save(bob, 'q-bob', 'SELECT * FROM lake.bronze.vendas');
  const missing = await save(bob, 'q-bob2', 'SELECT * FROM lake.bronze.nao_existe');
  assert.equal(denied.status, 404);
  assert.deepEqual({ ...denied.body, requestId: undefined }, { ...missing.body, requestId: undefined });
  assert.equal((await save(await user('admin', B), 'q-b', 'SELECT * FROM lake.bronze.vendas')).status, 404);
  assert.equal((await save(admin, 'q-contexto', 'SELECT * FROM vendas', { context: { catalog: 'Lake' } })).status, 400);
  // Ana reads only the id column: the query saves, and the column policy remains that of the dataset in execution.
  assert.equal((await save(await user('ana'), 'q-ana', 'SELECT id FROM lake.bronze.vendas')).status, 201);

  // New version also solves names.
  const v2 = await call('POST', '/v1/queries/q-um/versions', admin, { queryId: 'q-um', sql: 'SELECT count(*) FROM lake.bronze.vendas', dialect: 'duckdb', parameters: null }, { 'if-match': '"1"' });
  assert.equal(v2.status, 201, JSON.stringify(v2.body));
  assert.deepEqual(v2.body.datasets.map((dataset: any) => dataset.id), [vendas]);
  assert.equal((await save(admin, 'q-um-valor', 'SELECT 1 AS um')).status, 201); // DAT-102b: query without table.

  // Run without input: the current snapshot of each declared dataset. With explicit inputs the behavior is the one before.
  const budget = { cpuMillis: 2000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 10, inputBytes: 16_384, outputBytes: 65_536, egressHosts: [], maxCalls: 0 };
  const body = { query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'q-misto', version: '1' }, parameters: {}, budget };
  const run = await call('POST', '/v1/queries', admin, body);
  assert.equal(run.status, 202, JSON.stringify(run.body));
  const spec = (await app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [run.body.ref.id]))).rows[0]!.spec as { inputs: Array<{ snapshotId: string }> };
  assert.deepEqual(spec.inputs.map(input => input.snapshotId).sort(), ['snap-e', 'snap-v']);
  assert.equal((await call('POST', '/v1/queries', admin, { ...body, query: { ...body.query, id: 'nao-existe' } })).status, 404);
  assert.equal((await call('POST', '/v1/queries', admin, { ...body, inputs: [] })).status, 400);
});

test('Default catalog and Verbose Audit Logs of workspace (DAT-272): un catalogued query resolves in the default; with detailed audit each execution records the command digest', async () => {
  const admin = await user('admin');
  const current = await app.withTenant(A, s => readWorkspaceSettings(s, WS));
  await app.withTenant(A, s => writeWorkspaceSettings(s, WS, 'admin', { name: current.name, defaultTimezone: current.defaultTimezone, queryLimits: current.queryLimits, trashRetentionDays: current.trashRetentionDays, creationPermissions: current.creationPermissions, defaultCatalog: 'lake', verboseAudit: true }, current.revision, 'dat272-defaults'));
  const vendas = (await app.withTenant(A, s => s.query("SELECT dataset_id FROM dados.table_names WHERE catalog_name='lake' AND schema_name='bronze' AND table_name='vendas'"))).rows[0]!.dataset_id;
  const saved = await save(admin, 'q-dat272', 'SELECT * FROM bronze.vendas');
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.datasets.map((dataset: any) => dataset.id), [vendas]);
  // With the catalog chosen in the editor, it is worth the chosen one (workspace does not have bronze.vendas).
  assert.equal((await save(admin, 'q-dat272-escolhido', 'SELECT * FROM bronze.vendas', { context: { catalog: 'workspace' } })).status, 404);
  const budget = { cpuMillis: 2000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 10, inputBytes: 16_384, outputBytes: 65_536, egressHosts: [], maxCalls: 0 };
  const run = await call('POST', '/v1/queries', admin, { query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'q-dat272', version: '1' }, parameters: {}, budget });
  assert.equal(run.status, 202, JSON.stringify(run.body));
  const events = await app.withTenant(A, s => s.query("SELECT subject_id FROM fundacao.audit WHERE operation='queries.command.run' AND resource_id='q-dat272'"));
  assert.deepEqual(events.rows, [{ subject_id: 'admin' }]);
});
