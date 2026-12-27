// Admission of SQL (DAT-39) query with PostgreSQL: `query` artifact runs on the duckdb engine; every entry is a dataset that the query declares read, the Main needs to
// be able to read it, the parameters marry the contract and the budget respects the DuckDB memory floor. The attachment of the commit reaches the publisher.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import { updateComputePool } from '../../src/index.ts';
import type { CommitPublisher } from '../../src/index.ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS, buildWorld, identityOf, must, refused, worker } from './world.ts';
import type { World } from './world.ts';
import { adminContext, loadDuckdbAdapter, poolCeiling, publishFunction, publishQuery, requestFor, seedDuckdbEngine } from '../../src/testing.ts';
import type { SeededEngine } from '../../src/testing.ts';
import type { ResourceRef, SnapshotRef } from '@datacube/contracts-ts';

const published: Array<{ attachment: unknown; runId: string }> = [];
const publisher: CommitPublisher = {
  async publish(_session, input) {
    published.push({ attachment: input.attachment, runId: input.run.run_id });
    return { outputs: [], outputChecksums: [] };
  },
};

let w: World;
let duck: SeededEngine;
let totals: ResourceRef;
let withParams: ResourceRef;
let nothing: ResourceRef;
const MiB = 1024 ** 2;
const snapshot = (dataset: string): SnapshotRef => ({ resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id: dataset, version: 'v1' }, snapshotId: 'snap-1', digest: `sha256:${'a'.repeat(64)}` });
const ana = () => identityOf(A, 'ana');

before(async () => {
  w = await buildWorld({ publisher });
  await w.app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    duck = await seedDuckdbEngine(s, ctx, WS);
    totals = await publishQuery(s, ctx, WS, { id: 'totais', sql: 'SELECT count(*) AS n FROM "pedidos"', datasets: ['pedidos', 'clientes'] });
    withParams = await publishQuery(s, ctx, WS, { id: 'filtrada', sql: 'SELECT count(*) AS n FROM "pedidos" WHERE valor > $minimo', datasets: ['pedidos'], parameters: [{ name: 'minimo', type: 'decimal', nullable: false, precision: 18, scale: 2 }, { name: 'ate', type: 'date', nullable: true }] });
    nothing = await publishFunction(s, ctx, WS, { id: 'fn-python', source: 'def main(p, s):\n    return 1\n' });
    await publishPolicy(s, ctx, { policyId: 'analysts-execute-queries', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'query' }, operations: ['execute'] });
    await publishPolicy(s, ctx, { policyId: 'analysts-read-pedidos', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: 'pedidos' }, operations: ['read'], allowedColumns: ['id', 'valor'] });
    await publishPolicy(s, ctx, { policyId: 'analysts-read-clientes', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: 'clientes' }, operations: ['read'], allowedColumns: ['id'] });
  });
});
after(async () => { await w.close(); });

const request = (definition: ResourceRef, extra: Parameters<typeof requestFor>[2] & { inputs?: SnapshotRef[] } = {}) => {
  const { inputs, ...rest } = extra;
  return { ...requestFor(definition, duck.runtime, { ...rest, budget: { memoryBytes: 256 * MiB, outputBytes: 65_536, ...rest.budget } }), inputs: inputs ?? [snapshot('pedidos')] };
};
const submit = (key: string, definition: ResourceRef, extra: Parameters<typeof request>[1] = {}, who = ana()) => w.submit(A, key, request(definition, extra), who);

// First, on purpose: the clan removes the oldest run from the tenant's queue, and here only his exists.
test('the attachment of the engine reaches the publisher in the commit transaction (and only the dispatcher, in process, delivery)', async () => {
  const run = must(await submit('q-commit', totals)).run;
  const claim = (await w.claim(A, worker))!;
  assert.equal(claim.run.ref.id, run.ref.id);
  await w.app.withTenant(A, s => w.runs.heartbeat(s, worker, WS, run.ref.id, claim.attempt.lease));
  const result = { columns: [{ name: 'n', type: 'integer', nullable: true }], rows: [['3']] };
  const commit = {
    dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: run.ref.id, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: digest(result),
    runId: run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: digest(result),
  };
  const done = await w.app.withTenant(A, s => w.runs.commit(s, worker, WS, run.ref.id, commit, { key: commit.idempotencyKey, requestId: 'req-commit', attachment: result }));
  assert.equal(done.run.state, 'succeeded');
  assert.deepEqual(published.find(entry => entry.runId === run.ref.id), { attachment: result, runId: run.ref.id });
});

test('the query runs on the duckdb engine: spec with the dialect, the digest of the compound runtime and the inputs, without exit in table', async () => {
  const run = must(await submit('q-1', totals, { inputs: [snapshot('pedidos'), snapshot('clientes')] })).run;
  assert.ok(isValid('Run', run));
  assert.equal(run.state, 'queued');
  const row = (await w.app.withTenant(A, s => s.query('SELECT spec, engine_id, pool_id FROM fundacao.runs WHERE run_id = $1', [run.ref.id]))).rows[0]!;
  assert.deepEqual([row.engine_id, row.pool_id, row.spec.engineCapability], ['duckdb', 'pool-duckdb', 'duckdb']);
  assert.equal(row.spec.runtimeDigest, loadDuckdbAdapter().engine.runtimeDigest);
  assert.deepEqual(row.spec.outputs, []);
  assert.deepEqual(row.spec.inputs.map((input: SnapshotRef) => input.resource.id), ['pedidos', 'clientes']);
  const artifact = (await w.app.withTenant(A, s => s.query("SELECT manifest ->> 'digest' AS d FROM fundacao.artifacts WHERE artifact_id = 'totais'"))).rows[0]!;
  assert.equal(row.spec.definitionDigest, artifact.d);
});

test('read on the declared assets only: dataset which the query does not declare, any input or other kind of resource = 422', async () => {
  await refused(submit('q-undeclared', totals, { inputs: [snapshot('financeiro')] }), 422, 'capability_unsupported');
  await refused(submit('q-mixed', totals, { inputs: [snapshot('pedidos'), snapshot('financeiro')] }), 422, 'capability_unsupported');
  await refused(submit('q-none', totals, { inputs: [] }), 422, 'capability_unsupported');
  const notDataset = { ...snapshot('pedidos'), resource: { ...snapshot('pedidos').resource, kind: 'object-type' } };
  await refused(submit('q-kind', totals, { inputs: [notDataset] }), 422, 'capability_unsupported');
});

test('Main needs to be able to read each entry (read policy per dataset)', async () => {
  const stranger = identityOf(A, 'bob', { groups: ['outsiders'] });
  await refused(submit('q-stranger', totals, {}, stranger), 403, 'forbidden');
  // Ana reads requests and customers but not "financial": a consultation that declares it flawed in politics, not in the statement.
  const finance = await w.app.withTenant(A, s => publishQuery(s, adminContext(A, WS), WS, { id: 'financeira', sql: 'SELECT 1 AS um FROM "financeiro"', datasets: ['financeiro'] }));
  await refused(submit('q-finance', finance, { inputs: [snapshot('financeiro')] }), 403, 'forbidden');
});

test('parameters: exactly the contract, each type of column; query without parameters does not accept any', async () => {
  const ok = { minimo: { type: 'decimal' as const, value: '10.50' }, ate: { type: 'null' as const, value: null } };
  must(await submit('q-params-ok', withParams, { parameters: ok }));
  await refused(submit('q-params-missing', withParams, { parameters: { minimo: ok.minimo } }), 400, 'invalid_schema');
  await refused(submit('q-params-type', withParams, { parameters: { minimo: { type: 'integer', value: '1' }, ate: ok.ate } }), 400, 'invalid_schema');
  await refused(submit('q-params-null', withParams, { parameters: { minimo: { type: 'null', value: null }, ate: ok.ate } }), 400, 'invalid_schema');
  await refused(submit('q-params-extra', withParams, { parameters: { ...ok, extra: { type: 'string', value: 'x' } } }), 400, 'invalid_schema');
  await refused(submit('q-noparams-extra', totals, { parameters: { a: { type: 'string', value: 'x' } }, inputs: [snapshot('pedidos')] }), 400, 'invalid_schema');
});

test('budget: DuckDB does not rise with less than 256 MiB and pool limit (512 MiB) is worth', async () => {
  await refused(submit('q-mem-low', totals, { budget: { memoryBytes: 255 * MiB } }), 400, 'invalid_schema');
  must(await submit('q-mem-ok', totals, { budget: { memoryBytes: 256 * MiB } }));
  must(await submit('q-mem-max', totals, { budget: { memoryBytes: 512 * MiB } }));
  await refused(submit('q-mem-high', totals, { budget: { memoryBytes: 513 * MiB } }), 429, 'quota_exceeded');
});

test('the memory limit is the smallest between the pool and the engine: loose pool does not pass what the proxy would refuse (no infrastructure failure x3).', async () => {
  await w.app.withTenant(A, s => updateComputePool(s, adminContext(A, WS), WS, duck.poolId, { budget: { ...poolCeiling, memoryBytes: 2 * 1024 * MiB } }));
  try {
    must(await submit('q-ceiling-ok', totals, { budget: { memoryBytes: 512 * MiB } }));
    await refused(submit('q-ceiling-high', totals, { budget: { memoryBytes: 600 * MiB } }), 429, 'quota_exceeded');
    await refused(submit('q-ceiling-gib', totals, { budget: { memoryBytes: 1024 * MiB } }), 429, 'quota_exceeded');
  } finally {
    await w.app.withTenant(A, s => updateComputePool(s, adminContext(A, WS), WS, duck.poolId, { budget: { ...poolCeiling, memoryBytes: 512 * MiB } }));
  }
});

test('artifact with id of another type: clean conflict error (409), non-double database key', async () => {
  const functionSource = ['def main(p, s):', '    return 1', ''].join(String.fromCharCode(10));
  await w.app.withTenant(A, s => publishFunction(s, adminContext(A, WS), WS, { id: 'colide', source: functionSource }));
  await assert.rejects(w.app.withTenant(A, s => publishQuery(s, adminContext(A, WS), WS, { id: 'colide', sql: 'SELECT 1 AS um', datasets: ['pedidos'] })), (error: any) => error instanceof Refusal && error.status === 409 && error.code === 'revision_conflict');
  // The same rule applies to the same query published twice in the same version.
  await w.app.withTenant(A, s => publishQuery(s, adminContext(A, WS), WS, { id: 'repetida', sql: 'SELECT 1 AS um', datasets: ['pedidos'] }));
  await assert.rejects(w.app.withTenant(A, s => publishQuery(s, adminContext(A, WS), WS, { id: 'repetida', sql: 'SELECT 2 AS dois', datasets: ['pedidos'] })), (error: any) => error instanceof Refusal && error.status === 409);
});

test('query only runs on the duckdb runtime and Python function only on python-sandbox', async () => {
  const python = w.tenants[A]!.seeded.runtime;
  await refused(w.submit(A, 'q-wrong-runtime', { ...request(totals), runtime: python }), 422, 'capability_unsupported');
  await refused(w.submit(A, 'fn-on-duckdb', { ...request(nothing), runtime: duck.runtime, inputs: [] }), 422, 'capability_unsupported');
});

test('another tenant does not see the consultation or runtime', async () => {
  await refused(w.submit(B, 'q-other-tenant', request(totals), identityOf(B, 'ana')), 403, 'forbidden');
});
