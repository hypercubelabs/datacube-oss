// DAT-91: replay, commit and read revalidate the metric view under current policy.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { ExecutionSpec, SnapshotCommit, SnapshotRef } from '@datacube/contracts-ts';
import { Denied, unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema, worker } from './world.ts';
import type { QueriesWorld } from './world.ts';

const MiB = 1024 ** 2;
const metricId = 'sales_metrics';
const queryId = 'metric_totals';
const ana = () => identityOf(A, 'ana', { groups: ['analysts'] });
let w: QueriesWorld;
let orders: { id: string; snapshot: SnapshotRef };
const definition = { version: '0.1', source: 'workspace.default.orders', dimensions: [], measures: [{ name: 'total', expr: 'SUM(amount)' }] };

async function refusalOf(promise: Promise<unknown>): Promise<[number, string]> {
  try {
    const value = await promise;
    if (value instanceof Denied) return [value.refusal.status, value.refusal.code];
    if (value && typeof value === 'object' && 'ok' in value && !(value as { ok: boolean }).ok) {
      const refusal = (value as unknown as { refusal: Refusal }).refusal;
      return [refusal.status, refusal.code];
    }
  } catch (error) {
    if (error instanceof Refusal) return [error.status, error.code];
    throw error;
  }
  throw new Error('I was hoping you\'d say no.');
}

async function startRun(key: string) {
  const request = { query: { tenantId: A, workspaceId: WS, kind: 'query', id: queryId, version: '1' }, parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } };
  const outcome = await w.app.withTenant(A, session => w.queries.run(session, ana(), request, key, ctx));
  assert.ok(outcome.ok);
  const runId = outcome.value.run.ref.id;
  const claim = (await w.runs.claim(A, worker))!;
  assert.equal(claim.run.ref.id, runId);
  await w.app.withTenant(A, session => w.runs.runs.heartbeat(session, worker, WS, runId, claim.attempt.lease));
  const commit = (validated: string): SnapshotCommit => ({ dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: validated, runId, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: validated });
  const send = (body: SnapshotCommit, attachment?: unknown) => w.app.withTenant(A, session => w.runs.runs.commit(session, worker, WS, runId, body, { key: body.idempotencyKey, requestId: 'metric-security-commit', ...(attachment === undefined ? {} : { attachment }) }));
  return { request, runId, commit, send };
}

before(async () => {
  w = await buildWorld();
  orders = await w.dataset(A, 'Pedidos', ordersSchema);
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
  await w.app.withTenant(A, async session => {
    const admin = adminContext(A, WS, ctx.requestId);
    await w.catalog.ensureDefaultNamespaces(session, WS, { principal: admin.actor, requestId: ctx.requestId });
    await w.catalog.registerTable(session, WS, { catalog: 'workspace', schema: 'default', table: 'orders', datasetId: orders.id, createdBy: 'admin', now: w.clock.current });
    await session.query(`INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,$3,$4,$5::jsonb,1,1,'published','ana')`, [A, WS, metricId, 'metric_orders', JSON.stringify(definition)]);
    await session.query(`INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,$3,1,$4::jsonb,'ana')`, [A, WS, metricId, JSON.stringify(definition)]);
    await publishPolicy(session, admin, { policyId: 'analysts-read-metric', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'metric_view', id: metricId }, operations: ['read'] });
    unwrap(await w.queries.save(session, ana(), { queryId, sql: 'SELECT MEASURE(total) FROM metric_orders', dialect: 'duckdb', parameters: null, datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: orders.id, version: 'current' }] }, 'metric-save', ctx));
  });
});
after(async () => { await w.close(); });

test('revocation blocks replay, commit and read without exposing previous result', async () => {
  const attachment = { columns: [{ name: 'total', type: 'decimal', nullable: true, precision: 38, scale: 2 }], rows: [['8.00']] };
  const completed = await startRun('metric-replay');
  assert.equal((await completed.send(completed.commit(digest(attachment)), attachment)).run.state, 'succeeded');
  assert.deepEqual(unwrap(await w.app.withTenant(A, session => w.catalog.readResult(session, ana(), completed.runId, {}, ctx))).rows[0]!.map(cell => cell.value), ['8.00']);
  // The common Runs port receives the same original definition, but the
  // builder's digest is server-only context. Its replay needs to go
  // through the guard, not just the Queries compiler.
  const prior = await w.app.withTenant(A, session => session.query<{ spec: ExecutionSpec }>('SELECT spec FROM fundacao.runs WHERE run_id=$1', [completed.runId]));
  const spec = prior.rows[0]!.spec;
  const directRequest = { definition: { tenantId: A, workspaceId: WS, kind: 'query', id: queryId, version: '1' }, runtime: spec.runtime, inputs: spec.inputs, parameters: spec.parameters, budget: spec.budget };
  const directContext = { key: 'metric-replay', requestId: 'metric-direct-replay', compiledDefinitionDigest: spec.definitionDigest };
  const direct = await w.app.withTenant(A, session => w.runs.runs.submit(session, ana(), directRequest, directContext));
  assert.ok(direct.ok);
  assert.equal(direct.value.replay, true, 'Replay proof does not admit a second run in line');
  const pending = await startRun('metric-commit-revoked');
  await w.app.withTenant(A, session => publishPolicy(session, adminContext(A, WS, ctx.requestId), { policyId: 'analysts-read-metric', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'metric_view', id: metricId }, operations: ['read'], expiresAt: new Date(w.clock.current.getTime() - 1) }));
  assert.deepEqual(await refusalOf(w.app.withTenant(A, session => w.queries.run(session, ana(), completed.request, 'metric-replay', ctx))), [404, 'not_found']);
  assert.deepEqual(await refusalOf(w.app.withTenant(A, session => w.runs.runs.submit(session, ana(), directRequest, directContext))), [404, 'not_found']);
  assert.deepEqual(await refusalOf(w.app.withTenant(A, session => w.runs.runs.submit(session, ana(), directRequest, { key: 'direct-without-override', requestId: 'direct-without-override' }))), [404, 'not_found']);
  assert.deepEqual(await refusalOf(w.app.withTenant(A, session => w.catalog.readResult(session, ana(), completed.runId, {}, ctx))), [404, 'not_found']);
  assert.deepEqual(await refusalOf(pending.send(pending.commit(digest(attachment)), attachment)), [404, 'not_found']);
  const stored = await w.app.withTenant(A, session => session.query('SELECT count(*)::int AS n FROM dados.results WHERE result_id=$1', [pending.runId]));
  assert.equal(stored.rows[0]!.n, 0);
});
