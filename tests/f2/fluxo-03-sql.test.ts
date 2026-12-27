// F2-FLUXO-03 · step 3: SQL query saved and executed by the DuckDB engine (result read by the F1 results route).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../f1/support/config.ts';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { ensure, sqlBudget, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 2); });
after(async () => { await t.close(); });

const finish = async (token: string, runId: string): Promise<string> =>
  until(async () => { const state = (await t.api.get(`/v1/runs/${runId}`, { token })).body?.state; return ['succeeded', 'failed', 'canceled', 'expired'].includes(state) ? (state as string) : undefined; }, 180_000, 1000);

test('F2-FLUXO-03 query returns the 4 late orders and the result is paged by the result route', async () => {
  assert.equal(w.queryRows, 4);
  const page = await t.api.get(`/v1/results/${w.queryRunId}?limit=2`, { token: tokenOf(t, w, 'carol') });
  assert.equal(page.status, 200, page.raw);
  assert.equal(page.body.rows.length, 2);
});

test('F2-FLUXO-03 the same query in the same snapshot gives the same result (other run, same lines)', async () => {
  const carol = tokenOf(t, w, 'carol');
  const saved = await t.api.get(`/v1/queries/${w.queryId}`, { token: carol });
  assert.equal(saved.status, 200, saved.raw);
  const run = await t.api.post('/v1/queries', { token: carol, body: { query: saved.body.ref, parameters: {}, inputs: [w.datasets.orders!.snapshot], budget: sqlBudget }, headers: { 'idempotency-key': `f2-${w.round}-repete` } });
  assert.equal(run.status, 202, run.raw);
  assert.equal(await finish(carol, run.body.ref.id), 'succeeded');
  const first = (await t.api.get(`/v1/results/${w.queryRunId}`, { token: carol })).body.rows;
  assert.deepEqual((await t.api.get(`/v1/results/${run.body.ref.id}`, { token: carol })).body.rows, first);
});

test('F2-FLUXO-03 who has no rule does not see query or result (404); read sandbox, ATTACH, INSTALL file and network do not run', async () => {
  const bob = tokenOf(t, w, 'bob');
  assertProblem(await t.api.get(`/v1/queries/${w.queryId}`, { token: bob }), 404, 'not_found');
  assertProblem(await t.api.get(`/v1/results/${w.queryRunId}`, { token: bob }), 404, 'not_found');
  const carol = tokenOf(t, w, 'carol');
  const hostile = ["SELECT * FROM read_text('/etc/passwd')", "ATTACH '/tmp/x.db' AS x", 'INSTALL httpfs', "SELECT * FROM read_csv('http://evil.invalid/x.csv')"];
  for (const [index, sql] of hostile.entries()) {
    const saved = await t.api.post('/v1/queries:save', { token: carol, body: { queryId: `hostil-${index}-${w.round}`, sql, dialect: 'duckdb', parameters: null, datasets: [] }, headers: { 'idempotency-key': `f2-${w.round}-h${index}` } });
    if (saved.status !== 201) { assert.ok(saved.status >= 400 && saved.status < 500, `SQL hostil respondeu ${saved.status}`); continue; }
    const run = await t.api.post('/v1/queries', { token: carol, body: { query: saved.body.ref, parameters: {}, inputs: [w.datasets.orders!.snapshot], budget: sqlBudget }, headers: { 'idempotency-key': `f2-${w.round}-hr${index}` } });
    if (run.status !== 202) { assert.ok(run.status >= 400 && run.status < 500, run.raw); continue; }
    assert.notEqual(await finish(carol, run.body.ref.id), 'succeeded', `SQL hostil executou: ${sql}`);
  }
});
