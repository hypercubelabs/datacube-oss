// Persist query results in dados.results when the run succeeds (DAT-39). Retrieve them with GET /v1/results/{runId}.
// only by those who requested the run and until the input policy decreases. No attachment, adulterated annex, out of shape or policy changed since the
// Admission: commit is refused, run does NOT complete and no results exist.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { ResultPage, SnapshotCommit, SnapshotRef } from '@datacube/contracts-ts';
import { Denied, unwrap } from '@datacube/catalog';
import { testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema, worker } from './world.ts';
import type { QueriesWorld } from './world.ts';

let w: QueriesWorld;
let orders: { id: string; snapshot: SnapshotRef };
const MiB = 1024 ** 2;
const ana = () => identityOf(A, 'ana');
const bia = () => identityOf(A, 'bia');
const result = (rows: Array<Array<string | boolean | null>> = [['norte', '2', '8.00'], ['sul', '5', '30.75']]) => ({
  columns: [{ name: 'regiao', type: 'string', nullable: true }, { name: 'n', type: 'integer', nullable: true }, { name: 'total', type: 'decimal', nullable: true, precision: 38, scale: 2 }],
  rows,
});

before(async () => {
  w = await buildWorld();
  orders = await w.dataset(A, 'Pedidos', ordersSchema);
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region'] }], 'readers');
  await w.app.withTenant(A, async s => unwrap(await w.queries.save(s, ana(), {
    queryId: 'totais', sql: `SELECT region AS regiao, count(*) AS n, sum(amount) AS total FROM "${orders.id}" GROUP BY region`, dialect: 'duckdb', parameters: null,
    datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: orders.id, version: 'current' }],
  }, 'k-save', ctx)));
});
after(async () => { await w.close(); });

/** Admit the query run and take it to the commit moment (remove the attempt and renew the lease), like the dispatcher. */
async function startRun(key: string, who = ana()) {
  // These cases prove the worker commit (including invalid attachment):
  // require new calculation using public control of DAT-92 bypasses.
  const request = { query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'totais', version: '1' }, use_cached_result: false, parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } };
  const outcome = await w.app.withTenant(A, s => w.queries.run(s, who, request, key, ctx));
  assert.ok(outcome.ok);
  const runId = outcome.value.run.ref.id;
  const claim = (await w.runs.claim(A, worker))!;
  assert.equal(claim.run.ref.id, runId);
  await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, runId, claim.attempt.lease));
  const commit = (validated: string): SnapshotCommit => ({
    dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: validated,
    runId, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: validated,
  });
  const send = (body: SnapshotCommit, attachment?: unknown) =>
    w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, runId, body, { key: body.idempotencyKey, requestId: 'req-commit', ...(attachment !== undefined ? { attachment } : {}) }));
  return { runId, commit, send };
}
const readResult = (id: string, who = ana(), query = {}) => w.app.withTenant(A, async s => unwrap(await w.catalog.readResult(s, who, id, query, ctx)) as ResultPage);
async function status(runId: string): Promise<string> {
  return (await w.app.withTenant(A, s => s.query('SELECT state FROM fundacao.runs WHERE run_id = $1', [runId]))).rows[0]!.state;
}
const resultRows = async (runId: string): Promise<number> => (await w.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM dados.results WHERE result_id = $1', [runId]))).rows[0]!.n;
async function refusal(promise: Promise<unknown>): Promise<[number, string]> {
  try {
    const value = await promise;
    if (value instanceof Denied) return [value.refusal.status, value.refusal.code];
  } catch (error) {
    if (error instanceof Refusal) return [error.status, error.code];
    throw error;
  }
  throw new Error('I was hoping for a refusal.');
}

test('commit saves the result in the same transaction; GET /v1/results/{id run} reads with filter, order and pagination on the calculated columns', async () => {
  const run = await startRun('r-ok');
  const attachment = result([['norte', '2', '8.00'], ['sul', '5', '30.75'], ['leste', '1', '0.50']]);
  const done = await run.send(run.commit(digest(attachment)), attachment);
  assert.equal(done.run.state, 'succeeded');
  assert.deepEqual([done.receipt.outputs, done.receipt.outputChecksums], [[], [digest(attachment)]]);
  const page = await readResult(run.runId);
  assert.ok(isValid('ResultPage', page));
  assert.deepEqual(page.schema.columns.map(column => column.name), ['regiao', 'n', 'total']);
  assert.equal(page.run.id, run.runId);
  assert.equal(page.snapshot.snapshotId, orders.snapshot.snapshotId);
  assert.deepEqual(page.rows.map(row => row.map(cell => cell.value)), [['norte', '2', '8.00'], ['sul', '5', '30.75'], ['leste', '1', '0.50']]);
  const ordered = await readResult(run.runId, ana(), { order: 'n:desc', limit: 2 });
  assert.deepEqual(ordered.rows.map(row => row[0]!.value), ['sul', 'norte']);
  assert.ok(ordered.page.nextCursor);
  assert.deepEqual((await readResult(run.runId, ana(), { filter: ['n~gte~2'], order: 'n:asc' })).rows.map(row => row[0]!.value), ['norte', 'sul']);
  // Whoever did not ask for the run does not read the result (even with the same permission in the entries): it responds as nonexistent.
  assert.deepEqual(await refusal(readResult(run.runId, bia())), [404, 'not_found']);
  // The result is the tenant: another tenant does not see him.
  assert.deepEqual(await refusal(w.app.withTenant('tenant-b', s => w.catalog.readResult(s, identityOf('tenant-b', 'ana'), run.runId, {}, ctx))), [404, 'not_found']);
});

test('post commit policy: result turns 403 policy_revoked (turn again)', async () => {
  const run = await startRun('r-revoked');
  const attachment = result();
  await run.send(run.commit(digest(attachment)), attachment);
  assert.equal((await readResult(run.runId)).rows.length, 2);
  await w.allow(A, [{ id: orders.id, columns: ['id'] }], 'outros');
  assert.deepEqual(await refusal(readResult(run.runId)), [403, 'policy_revoked']);
});

test('commit without attachment, with adulterated or out of shape annex: refused, run does not complete and no results exist', async () => {
  const none = await startRun('r-none');
  assert.deepEqual(await refusal(none.send(none.commit(digest(result())))), [403, 'forbidden']);
  assert.equal(await status(none.runId), 'running');
  assert.equal(await resultRows(none.runId), 0);

  const tampered = await startRun('r-tampered');
  assert.deepEqual(await refusal(tampered.send(tampered.commit(digest(result())), result([['norte', '9999', '1.00']]))), [403, 'forbidden']);
  assert.equal(await status(tampered.runId), 'running');
  assert.equal(await resultRows(tampered.runId), 0);

  const malformed = { columns: [{ name: 'x', type: 'float', nullable: true }], rows: [['1.5']] };
  const shape = await startRun('r-shape');
  assert.deepEqual(await refusal(shape.send(shape.commit(digest(malformed)), malformed)), [422, 'invalid_schema']);
  assert.equal(await status(shape.runId), 'running');
  assert.equal(await resultRows(shape.runId), 0);

  // Text with NUL: refused with clean error of out-of-form result (422), not raw database error, and run did not complete or become ambiguous.
  const withNul = { columns: [{ name: 't', type: 'string', nullable: true }], rows: [['a' + String.fromCharCode(0) + 'b']] };
  const nul = await startRun('r-nul');
  assert.deepEqual(await refusal(nul.send(nul.commit(digest(withNul)), withNul)), [422, 'invalid_schema']);
  assert.equal(await status(nul.runId), 'running');
  assert.equal(await resultRows(nul.runId), 0);

  // Value that the catalog does not accept (nonexistent date) also drops the entire commit.
  const badDate = { columns: [{ name: 'd', type: 'date', nullable: true }], rows: [['2026-02-30']] };
  const date = await startRun('r-date');
  assert.deepEqual(await refusal(date.send(date.commit(digest(badDate)), badDate)), [422, 'invalid_schema']);
  assert.equal(await status(date.runId), 'running');
  assert.equal(await resultRows(date.runId), 0);
});

test('the policy changed between admission and commit: the result is not recorded (403 policy_revoked) and run does not conclude', async () => {
  const run = await startRun('r-stale');
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }], 'mais-um');
  const attachment = result();
  assert.deepEqual(await refusal(run.send(run.commit(digest(attachment)), attachment)), [403, 'policy_revoked']);
  assert.equal(await status(run.runId), 'running');
  assert.equal(await resultRows(run.runId), 0);
});

test('the result is from who asked for the run (the main of spec), even if someone else has the same permission', async () => {
  const rita = identityOf(A, 'rita', { groups: ['analysts'] });
  const run = await startRun('r-rita', rita);
  const attachment = result();
  const done = await run.send(run.commit(digest(attachment)), attachment);
  assert.equal(done.run.state, 'succeeded');
  assert.equal((await readResult(run.runId, rita)).rows.length, 2);
  assert.deepEqual(await refusal(readResult(run.runId, ana())), [404, 'not_found']);
});

test('query without table (SELECT 1) saves, executes and the result is read by the requested person (DAT-102b)', async () => {
  await w.app.withTenant(A, async s => unwrap(await w.queries.save(s, ana(), { queryId: 'sem-tabela', sql: 'SELECT 1 AS um', dialect: 'duckdb', parameters: null, datasets: [] }, 'k-save-nt', ctx)));
  const request = { query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'sem-tabela', version: '1' }, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } };
  const outcome = await w.app.withTenant(A, s => w.queries.run(s, ana(), request as never, 'k-run-nt', ctx));
  assert.ok(outcome.ok);
  const runId = outcome.value.run.ref.id;
  const claim = (await w.runs.claim(A, worker))!;
  await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, runId, claim.attempt.lease));
  const attachment = { columns: [{ name: 'um', type: 'integer', nullable: true }], rows: [['1']] };
  const validated = digest(attachment);
  const body: SnapshotCommit = {
    dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: validated,
    runId, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: validated,
  };
  await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, runId, body, { key: body.idempotencyKey, requestId: 'req-commit', attachment }));
  const page = await readResult(runId);
  assert.deepEqual(page.rows, [[{ type: 'integer', value: '1' }]]);
  assert.deepEqual(await refusal(readResult(runId, bia())), [404, 'not_found']);
});
