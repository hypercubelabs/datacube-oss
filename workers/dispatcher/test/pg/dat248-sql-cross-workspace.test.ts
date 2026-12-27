// DAT-248 (6a-2, ADR-28). Test SELECT across workspaces in one account using in-process S3 and Polaris and a DuckDB test double.
// Resolve catalog.schema.table in the source workspace for an open or linked catalog. Check the source bindings and grants
// before the server reads any pages or sends data to the engine. The consuming workspace cannot see an isolated catalog
// without a link. Without SELECT permission, the user cannot even save the query.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Denied, createFunctionsService, unwrap } from '../../../../platform/catalog/src/index.ts';
import { Refusal } from '../../../../platform/contracts-ts/src/index.ts';
import type { ResultPage } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { grantMembership } from '../../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { createQueriesService } from '../../../../platform/queries/src/index.ts';
import { registerArtifact } from '../../../../platform/runs/src/index.ts';
import { adminContext, seedDuckdbEngine } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { fakeBackend } from '../support/fake-backend.ts';
import { A, WS, buildTableWorld, inputSchema, typedRow, vendas } from '../support/tabelas.ts';
import type { TableWorld } from '../support/tabelas.ts';

const MiB = 1024 ** 2;
const B = 'ws-b';
const budget = { cpuMillis: 20_000, memoryBytes: 256 * MiB, timeoutSeconds: 60, inputBytes: 1024, outputBytes: 262_144, egressHosts: [], maxCalls: 0 };
const cells = (page: ResultPage): string[][] => page.rows.map(row => row.map(cell => String(cell.value)));
const bia = () => identityOf(A, 'bia', { workspaceId: B, groups: ['users'] });
const caio = () => identityOf(A, 'caio', { workspaceId: B, groups: ['users'] });
const countSql = (table: string): string => `SELECT regiao, count(*) AS n FROM ${table} GROUP BY regiao ORDER BY regiao`;

let w: TableWorld;
before(async () => {
  w = await buildTableWorld(await fakeBackend());
  await w.app.withTenant(A, async s => {
    // Consumer Workspace B: bia and caio are ONLY B (B user group); DuckDB engine and pool in B; own consultations in B.
    for (const subjectId of ['bia', 'caio']) await grantMembership(s, adminContext(A, B), { workspaceId: B, subjectId, subjectKind: 'human', groups: ['users'] });
    await seedDuckdbEngine(s, adminContext(A, B), B, { maxConcurrentRuns: 10, maxQueuedRuns: 50 });
    await publishPolicy(s, adminContext(A, B), { policyId: 'b-users-queries', workspaceId: B, subject: { kind: 'group', id: 'users' }, resource: { kind: 'query' }, operations: ['create', 'read', 'execute'] });
  });
}, { timeout: 180_000 });
after(async () => { if (w) await w.close(); });

const queries = () => createQueriesService({ runs: w.runs.runs, catalog: w.catalog, policy: { versionKey: w.runs.policyKey, now: () => w.clock.current }, now: () => w.clock.current });

/** Catalogue in A (origin) with the `default` scheme and the `vendas` table (five lines); DIRETOS grants in A for bia (SELECT in two columns) and caio (only USE). */
async function seedCatalog(catalog: string, mode: 'open' | 'isolated', bindings: Array<{ workspaceId: string; access: 'read_only' | 'read_write' }> = []) {
  const dataset = await w.dataset(`${catalog}-vendas`, { schema: inputSchema, rows: vendas.map(([regiao, valor]) => typedRow(regiao, valor)) });
  await w.app.withTenant(A, async s => {
    await s.query('INSERT INTO dados.catalogs (tenant_id, workspace_id, catalog_name, owner_subject_id, created_at) VALUES ($1,$2,$3,$4,clock_timestamp())', [A, WS, catalog, 'svc-seed']);
    await s.query('UPDATE dados.catalogs SET isolation_mode=$3 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$4', [A, WS, mode, catalog]);
    await s.query('INSERT INTO dados.schemas (tenant_id, workspace_id, catalog_name, schema_name, owner_subject_id, created_at) VALUES ($1,$2,$3,$4,$5,clock_timestamp())', [A, WS, catalog, 'default', 'svc-seed']);
    await s.query('INSERT INTO dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name, dataset_id, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp())', [A, WS, catalog, 'default', 'vendas', dataset.id, 'svc-seed']);
    for (const b of bindings) await s.query('INSERT INTO dados.catalog_workspace_bindings (tenant_id, catalog_id, consumer_workspace_id, access, updated_by) SELECT tenant_id, catalog_id, $3, $4, $5 FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$6', [A, WS, b.workspaceId, b.access, 'svc-seed', catalog]);
    const grant = (policyId: string, subject: string, resource: { kind: string; id?: string }, operations: string[], allowedColumns?: string[]) =>
      publishPolicy(s, adminContext(A, WS), { policyId: `${catalog}-${policyId}`, workspaceId: WS, subject: { kind: 'human', id: subject }, resource, operations, ...(allowedColumns ? { allowedColumns } : {}) });
    for (const who of ['bia', 'caio']) {
      await grant(`${who}-use-catalog`, who, { kind: 'catalog', id: catalog }, ['use_catalog']);
      await grant(`${who}-use-schema`, who, { kind: 'schema', id: `${catalog}.default` }, ['use_schema']);
    }
    await grant('bia-select', 'bia', { kind: 'dataset', id: dataset.id }, ['read'], ['regiao', 'valor']);
  });
  return dataset;
}

const save = (who: ReturnType<typeof bia>, queryId: string, sql: string) => w.app.withTenant(A, s => queries().save(s, who, { queryId, sql, dialect: 'duckdb', parameters: null, datasets: [] }, `save-${queryId}`, { requestId: `req-${queryId}` }));
const execute = async (who: ReturnType<typeof bia>, queryId: string, sql: string): Promise<{ runId: string; page: ResultPage }> => {
  const saved = unwrap(await save(who, queryId, sql));
  const outcome = await w.app.withTenant(A, s => queries().run(s, who, { query: saved.ref, parameters: {}, budget }, `run-${queryId}`, { requestId: `run-${queryId}` }));
  assert.ok(outcome.ok, outcome.ok ? '' : `${outcome.refusal.status} ${outcome.refusal.code}`);
  const runId = outcome.value.run.ref.id;
  await w.dispatcher.tick();
  await w.dispatcher.idle();
  const state = (await w.runs.testDb.admin.query('SELECT state, failure FROM fundacao.runs WHERE run_id = $1', [runId])).rows[0]!;
  assert.equal(state.state, 'succeeded', JSON.stringify([state.failure, w.events]));
  const page = await w.app.withTenant(A, async s => unwrap(await w.catalog.readResult(s, who, runId, {}, { requestId: 'req-read' })));
  return { runId, page };
};
const refused = async (who: ReturnType<typeof bia>, queryId: string, sql: string): Promise<number> => {
  const result = await save(who, queryId, sql);
  assert.ok(result instanceof Denied, `Expected refusal, came ${JSON.stringify(result)}`);
  return result.refusal.status;
};

test('Open catalogue of A: bia (only B, with direct SELECT recorded in A) reads the A lines by name; caio without SELECT does not save the query', { timeout: 180_000 }, async () => {
  const dataset = await seedCatalog('shared_open', 'open');
  const { page } = await execute(bia(), 'xws-open', countSql('shared_open.default.vendas'));
  assert.deepEqual(page.schema.columns.map(column => column.name), ['regiao', 'n']);
  assert.deepEqual(cells(page), [['leste', '1'], ['norte', '2'], ['sul', '2']]);
  // The engine received the lines of ORIGEM (dataset of A), only with columns granted to bia.
  const seen = w.backend.sandbox.seen.at(-1)!;
  const received = (seen.inputs as Record<string, { schema: { columns: Array<{ name: string }> }; rows: unknown[] }>)[dataset.id]!;
  assert.ok(received, 'the engine input is the dataset of A');
  assert.deepEqual(received.schema.columns.map(column => column.name), ['regiao', 'valor']);
  assert.equal(received.rows.length, 5);
  // The query saved in B declares the dataset at the address of A (workspace of origin), never a copy in B.
  const saved = (await w.runs.testDb.admin.query("SELECT datasets FROM transformacao.queries WHERE query_id = 'xws-open' AND workspace_id = $1", [B])).rows[0]!;
  assert.deepEqual(saved.datasets.map((d: { workspaceId: string; id: string }) => [d.workspaceId, d.id]), [[WS, dataset.id]]);
  assert.equal(await refused(caio(), 'xws-open-caio', countSql('shared_open.default.vendas')), 404, 'without SELECT table does not exist for fall');
});

test('Insulated catalogue without B link: table does not exist for B, even with direct SELECT', { timeout: 180_000 }, async () => {
  await seedCatalog('private_a', 'isolated');
  assert.equal(await refused(bia(), 'xws-isolated', countSql('private_a.default.vendas')), 404);
});

test('A catalog function used in SQL from B (6a-2c): with direct EXECUTE recorded in A query is saved in open, read_only and read_write; without EXECUTE routine does not exist', { timeout: 180_000 }, async () => {
  // Revision (P2): EXECUTE is read and passes also on the read_only bond.
  for (const [catalog, mode, bindings] of [['fn_open', 'open', []], ['fn_ro', 'isolated', [{ workspaceId: B, access: 'read_only' }]], ['fn_rw', 'isolated', [{ workspaceId: B, access: 'read_write' }]]] as const) {
    await seedCatalog(catalog, mode, [...bindings]);
    const owner = identityOf(A, 'owner', { groups: [] });
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: `${catalog}-owner-catalog`, workspaceId: WS, subject: { kind: 'human', id: 'owner' }, resource: { kind: 'catalog', id: catalog }, operations: ['use_catalog', 'use_schema'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: `${catalog}-owner-schema`, workspaceId: WS, subject: { kind: 'human', id: 'owner' }, resource: { kind: 'schema', id: `${catalog}.default` }, operations: ['use_schema', 'create_function'] });
      const functions = createFunctionsService({ policy: { versionKey: w.runs.policyKey }, register: (session, input) => registerArtifact(session, adminContext(A, WS), { manifest: input.manifest, content: input.content }) });
      await functions.save(s, owner, catalog, 'default', 'is_sul', { language: 'sql', parameters: [{ name: 'r', type: 'string' }], returnType: 'boolean', body: "r = 'sul'", deterministic: true }, null, `fn-is-sul-${catalog}`, { requestId: 'seed-fn' });
      await publishPolicy(s, adminContext(A, WS), { policyId: `${catalog}-bia-execute`, workspaceId: WS, subject: { kind: 'human', id: 'bia' }, resource: { kind: 'function', id: `${catalog}.default.is_sul` }, operations: ['execute'] });
    });
    const sql = `SELECT regiao, count(*) AS n FROM ${catalog}.default.vendas WHERE ${catalog}.default.is_sul(regiao) GROUP BY regiao ORDER BY regiao`;
    const saved = await save(bia(), `xws-fn-bia-${catalog}`, sql);
    assert.ok(!(saved instanceof Denied), `${catalog}: bia with EXECUTE saves query: ${JSON.stringify(saved)}`);
    // The query saved in B declares the table at the address of A; the call of the function was validated at source (EXECUTE of bia recorded in A).
    const stored = (await w.runs.testDb.admin.query('SELECT datasets FROM transformacao.queries WHERE query_id = $1 AND workspace_id = $2', [`xws-fn-bia-${catalog}`, B])).rows[0]!;
    assert.deepEqual(stored.datasets.map((d: { workspaceId: string }) => d.workspaceId), [WS]);
    await assert.rejects(save(caio(), `xws-fn-caio-${catalog}`, sql), (error: unknown) => error instanceof Refusal && error.status === 404, `${catalog}: sem EXECUTE a rotina não existe para caio`);
  }
});

test('link read_only and read_write: reading passes through privileges in both; lines come from A', { timeout: 180_000 }, async () => {
  await seedCatalog('bound_ro', 'isolated', [{ workspaceId: B, access: 'read_only' }]);
  await seedCatalog('bound_rw', 'isolated', [{ workspaceId: B, access: 'read_write' }]);
  for (const catalog of ['bound_ro', 'bound_rw']) {
    const { page } = await execute(bia(), `xws-${catalog}`, countSql(`${catalog}.default.vendas`));
    assert.deepEqual(cells(page), [['leste', '1'], ['norte', '2'], ['sul', '2']], catalog);
    assert.equal(await refused(caio(), `xws-${catalog}-caio`, countSql(`${catalog}.default.vendas`)), 404, `${catalog}: no SELECT`);
  }
});
