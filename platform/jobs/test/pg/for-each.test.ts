// DAT-278 (JOB-03): Loop over this task in the actual PG. Only physical publication of the result is double (as in jobs.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import type { JobCreateRequest } from '@datacube/contracts-ts';
import { grantMembership } from '@datacube/identity';
import { createPipelinesService } from '@datacube/pipelines';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, identityOf, ordersSchema, worker } from '../../../queries/test/pg/world.ts';
import { must } from '../../../runs/test/pg/world.ts';
import { createJobsService } from '../../src/index.ts';

const ctx = { requestId: 'job-for-each' }, D = `sha256:${'a'.repeat(64)}`;
test('JOB-03: a value execution, {input}} in parameters, concurrency, failure, cancellation and permission', async () => {
  const w = await buildWorld();
  const policy = { versionKey: w.policyKey, now: () => w.clock.current };
  const runs = createRunsService({ policy, now: () => w.clock.current, config: { tenantMaxPendingRuns: 100, tenantMaxActiveRuns: 10 }, outputs: { head: (s, ws, id) => w.catalog.datasetHead(s, ws, id) }, publisher: {
    async publish(_session, input) { return { outputs: input.run.spec.outputs.map(output => ({ resource: { ...output.resource, version: 'v1' }, snapshotId: input.commit.newSnapshotId, digest: D })), outputChecksums: input.run.spec.outputs.map(() => D) }; },
  } });
  const queries = createQueriesService({ policy, runs, catalog: w.catalog, now: () => w.clock.current });
  const pipelines = createPipelinesService({ policy, runs, catalog: w.catalog, now: () => w.clock.current });
  const jobs = createJobsService({ policy, runs, queries, pipelines, now: () => w.clock.current });
  const run = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
  const ana = identityOf(A, 'ana', { groups: ['analysts', 'admin', 'users'] }), bob = identityOf(A, 'bob');
  const tick = () => run(s => jobs.tick(s, ctx));
  // Finishes next queue execution: successfully, or without commit (fail) when fail is true.
  const finish = async (fail = false) => {
    const claim = await run(s => runs.claim(s, worker, ctx)); assert.ok(claim);
    await run(s => runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
    if (fail) { await run(s => runs.finish(s, worker, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, outcome: 'user_error', reason: 'missing_output' }, ctx)); return claim; }
    const result = { columns: [{ name: 'id', type: 'string', nullable: false }], rows: [['1']] };
    const output = claim.spec.outputs[0];
    const commit = { dataset: output?.resource ?? claim.run.ref, expectedSnapshotId: output?.expectedSnapshot ?? null, newSnapshotId: `snapshot-${claim.attempt.id}`, metadataDigest: digest(result), runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: digest(result) };
    await run(s => runs.commit(s, worker, WS, claim.run.ref.id, commit, { ...ctx, key: commit.idempotencyKey, attachment: result }));
    return claim;
  };
  try {
    await run(async s => { for (const [subjectId, groups] of [['ana', ['analysts', 'admin']], ['bob', ['analysts']]] as const) await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId, subjectKind: 'human', groups: [...groups] }); });
    const ds = await w.dataset(A, 'loop-orders', ordersSchema); await w.allow(A, [{ id: ds.id, columns: ['id', 'region', 'amount'] }]);
    const schema = { schemaVersion: 'v1', columns: [{ name: 'region', type: 'string', nullable: false }] };
    const query = await run(async s => unwrap(await queries.save(s, ana, { queryId: 'loop-query', sql: `SELECT id FROM "${ds.id}" WHERE region=:region`, dialect: 'duckdb', parameters: { schema, schemaDigest: digest(schema) }, datasets: [ds.snapshot.resource] }, 'loop-query', ctx)));
    const task = { id: 'by-region', kind: 'query' as const, query: query.ref as never, parameters: { region: { type: 'string' as const, value: '{{input}}' } }, budget: { ...testBudget, memoryBytes: 268435456 }, forEach: { inputs: ['BR', 'US', 'AR'], concurrency: 2 } };
    const body: JobCreateRequest = { name: 'Por região', schedule: null, tasks: [task] };
    // Loop on a pipeline task is refused with motive.
    const refused = await run(s => jobs.create(s, ana, { ...body, tasks: [{ id: 'p', kind: 'pipeline', pipeline: { pipelineId: 'qualquer', fullRefresh: false }, forEach: { inputs: ['a'] } }] }, 'loop-pipeline', ctx));
    assert.equal(refused.ok, false); assert.equal(!refused.ok && refused.refusal.status, 422);
    const job = must(await run(s => jobs.create(s, ana, body, 'loop', ctx)));
    assert.deepEqual(job.tasks[0]!.forEach, { inputs: ['BR', 'US', 'AR'], concurrency: 2 });
    // Permission denied: anyone who does not see the job does not loop.
    assert.equal((await run(s => jobs.start(s, bob, job.ref.id, 1, 'bob-loop', ctx))).ok, false);
    const started = must(await run(s => jobs.start(s, ana, job.ref.id, 1, 'loop-1', ctx)));
    const its = () => run(async s => must(await jobs.getRun(s, ana, job.ref.id, started.ref.id, ctx)).tasks[0]!.iterations!);
    let now = await its();
    assert.deepEqual(now.map(it => [it.input, it.state]), [['BR', 'running'], ['US', 'running'], ['AR', 'pending']], 'concurrency 2');
    const region = async (id: string) => (await run(s => s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1', [id]))).rows[0]!.spec.parameters.region.value;
    assert.equal(await region(now[0]!.execution!.id), 'BR'); assert.equal(await region(now[1]!.execution!.id), 'US');
    await finish(); await tick();
    now = await its();
    assert.equal(now.filter(it => it.state === 'succeeded').length, 1); assert.equal(now[2]!.state, 'running', 'the third begins when one finishes');
    assert.equal(await region(now[2]!.execution!.id), 'AR');
    await finish(); await finish(); await tick();
    const done = must(await run(s => jobs.getRun(s, ana, job.ref.id, started.ref.id, ctx)));
    assert.equal(done.state, 'succeeded'); assert.equal(done.tasks[0]!.state, 'succeeded'); assert.ok(done.tasks[0]!.iterations!.every(it => it.state === 'succeeded'));
    // A failure iteration makes the task fail after the others finish.
    const second = must(await run(s => jobs.start(s, ana, job.ref.id, 1, 'loop-2', ctx)));
    await finish(true); await tick(); await finish(); await tick(); await finish(); await tick();
    const failed = must(await run(s => jobs.getRun(s, ana, job.ref.id, second.ref.id, ctx)));
    assert.equal(failed.state, 'failed'); assert.equal(failed.tasks[0]!.iterations!.filter(it => it.state === 'failed').length, 1);
    assert.equal(failed.tasks[0]!.iterations!.filter(it => it.state === 'succeeded').length, 2);
    // Cancel execution cancels live iterations; pending does not start.
    const third = must(await run(s => jobs.start(s, ana, job.ref.id, 1, 'loop-3', ctx)));
    must(await run(s => jobs.cancelRun(s, ana, job.ref.id, third.ref.id, 1, 'loop-cancel', ctx)));
    for (let n = 0; n < 3; n++) await tick();
    const canceled = must(await run(s => jobs.getRun(s, ana, job.ref.id, third.ref.id, ctx)));
    assert.equal(canceled.state, 'canceled'); assert.ok(canceled.tasks[0]!.iterations!.every(it => it.state === 'canceled'), JSON.stringify(canceled.tasks[0]));
  } finally { await w.close(); }
});
