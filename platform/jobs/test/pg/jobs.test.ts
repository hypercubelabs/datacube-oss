// Focal proof: Real PostgreSQL, services and HTTP. Only the physical publication/ engine result is
// an explicit double; it does not climb workers, DuckDB, Iceberg or installation 8470.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { unwrap } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { JobCreateRequest } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership, revokeMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createPipelinesService } from '@datacube/pipelines';
import { publishPolicy } from '@datacube/policy';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { adminContext, publishFunction, testBudget } from '@datacube/runs/testing';
import { createSearchService } from '@datacube/search';
import { buildApp } from '../../../api/src/app.ts';
import jobsModule from '../../../api/src/modules/jobs.ts';
import activityModule from '../../../api/src/modules/activity.ts';
import { A, B, WS, buildWorld, identityOf, ordersSchema, worker } from '../../../queries/test/pg/world.ts';
import { must } from '../../../runs/test/pg/world.ts';
import { createJobScanner, createJobsScheduler, createJobsService } from '../../src/index.ts';

const ctx = { requestId: 'test-jobs' };
const D = `sha256:${'a'.repeat(64)}`;
test('Jobs handle pinned versions, ordering, rollback, restart, concurrency, cron, identity, RLS and HTTP', async () => {
  const w = await buildWorld();
  const idp = await TestIdp.start();
  const scanner = createJobScanner({ connectionString: w.runs.testDb.systemUrl });
  const system = new pg.Pool({ connectionString: w.runs.testDb.systemUrl, max: 1 });
  const policy = { versionKey: w.policyKey, now: () => w.clock.current };
  const errors: unknown[] = [];
  const runs = createRunsService({ policy, now: () => w.clock.current, config: { tenantMaxPendingRuns: 100, tenantMaxActiveRuns: 10 }, outputs: { head: (s, ws, id) => w.catalog.datasetHead(s, ws, id) }, publisher: {
    async publish(_session, input) {
      return { outputs: input.run.spec.outputs.map(output => ({ resource: { ...output.resource, version: 'v1' }, snapshotId: input.commit.newSnapshotId, digest: D })), outputChecksums: input.run.spec.outputs.map(() => D) };
    },
  } });
  const queries = createQueriesService({ policy, runs, catalog: w.catalog, now: () => w.clock.current });
  const pipelines = createPipelinesService({ policy, runs, catalog: w.catalog, now: () => w.clock.current });
  const makeJobs = () => createJobsService({ policy, runs, queries, pipelines, now: () => w.clock.current });
  let jobs = makeJobs();
  const execute = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
  const who = identityOf(A, 'ana');
  const db = w.runs.testDb;
  const fastify = buildApp({ modules: [jobsModule, activityModule], context: { readiness: [], db: w.app, runs, pipelines, jobs,
    security: { identity: createIdentityService({ config: idp.config() }), policy, catalog: w.catalog, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: w.policyKey }) } }, onError: e => errors.push(e) });
  try {
    const dataset = await w.dataset(A, 'Pedidos-job', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    const query = await execute(async s => {
      await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'carol', subjectKind: 'human', groups: ['analysts'] });
      return unwrap(await queries.save(s, who, { queryId: 'job-query', sql: `SELECT id FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [dataset.snapshot.resource] }, 'save-query', ctx));
    });
    const pipeline = await execute(async s => {
      for (const kind of ['pipeline', 'notebook', 'runtime', 'dataset']) await publishPolicy(s, adminContext(A, WS), { workspaceId: WS, policyId: `jobs-${kind}`, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: ['create', 'read', 'write', 'publish', 'execute'], allowedColumns: ['id'] });
      const asset = unwrap(await w.catalog.createAsset(s, identityOf(A,'carol'), { parent: null, kind: 'pipeline', name: 'Pipeline job', classification: 'internal' }, 'pipe-asset', ctx));
      const output = unwrap(await w.catalog.createAsset(s, who, { parent: null, kind: 'dataset', name: 'Saída job', classification: 'internal' }, 'pipe-output', ctx));
      const schema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'string' as const, nullable: false }] };
      const fn = await publishFunction(s, adminContext(A, WS), WS, { id: 'job-notebook', kind: 'notebook', source: 'def main(p,s):\n    return {}\n', outputs: [{ dataset: output.ref.id, schema }] });
      const draft = must(await pipelines.createVersion(s, who, { pipelineId: asset.ref.id, runtime: w.runs.tenants[A]!.seeded.runtime, steps: [{ id: 'step', kind: 'notebook', definition: fn, dependsOn: [], inputs: [], outputSchema: schema }] }, null, 'pipe-version', ctx));
      return must(await pipelines.publish(s, who, asset.ref.id, draft.ref.version, draft.revision!, 'pipe-publish', ctx));
    });
    // Different pipeline owner from job executor: no grant to internal runs.
    const isolatedBody:JobCreateRequest={name:'Pipeline compartilhado',schedule:null,compute:{kind:'pool',poolId:w.runs.tenants[A]!.seeded.poolId},tasks:[{id:'p',kind:'pipeline',pipeline:{...pipeline.ref,kind:'pipeline'},parameters:{},budget:testBudget}]};
    const isolated=must(await execute(s=>jobs.create(s,who,isolatedBody,'shared-job',ctx)));
    assert.equal((await execute(s=>jobs.startModelDeployment(s,identityOf(A,'carol'),isolated.ref.id,'model-one',1,ctx))).ok,false);
    const isolatedRun=must(await execute(s=>jobs.startModelDeployment(s,who,isolated.ref.id,'model-one',1,ctx)));
    assert.equal(must(await execute(s=>jobs.startModelDeployment(s,who,isolated.ref.id,'model-one',1,ctx))).ref.id,isolatedRun.ref.id);
    assert.deepEqual(isolatedRun.parameters,{datacube_model_id:'model-one',datacube_model_version:'1'});
    const invocation=must(await execute(s=>pipelines.getExecution(s,who,isolatedRun.tasks[0]!.execution!.id,ctx)));
    const childId=invocation.steps[0]!.run.id;
    assert.equal((await execute(s=>runs.getRun(s,who,childId,ctx))).ok,false);
    assert.equal((await execute(s=>s.query('SELECT pool_id FROM fundacao.runs WHERE run_id=$1',[childId]))).rows[0]!.pool_id,w.runs.tenants[A]!.seeded.poolId);
    assert.equal(await execute(s=>pipelines.cancelCoordinatedExecution(s,WS,invocation.ref.id,{subjectId:'carol',subjectKind:'human'},ctx)),null);
    await execute(s=>jobs.tick(s,ctx));
    assert.equal(must(await execute(s=>jobs.getRun(s,who,isolated.ref.id,isolatedRun.ref.id,ctx))).state,'running');
    assert.equal(must(await execute(s=>jobs.cancelRun(s,who,isolated.ref.id,isolatedRun.ref.id,1,'shared-cancel',ctx))).state,'canceled');
    assert.equal((await execute(s=>pipelines.advance(s,who,invocation.ref.id,{retryFailed:true},invocation.revision,'after-stop',ctx))).ok,false);
    assert.equal((await execute(s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[childId]))).rows[0]!.state,'canceled');
    const body: JobCreateRequest = { name: 'Consulta e pipeline', maxConcurrentRuns:100, schedule: { cron: '*/5 * * * *', timezone: 'UTC' }, tasks: [
      { id: 'query', kind: 'query', query: { ...query.ref, kind: 'query' }, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 } },
      { id: 'pipeline', kind: 'pipeline', pipeline: { ...pipeline.ref, kind: 'pipeline' }, parameters: {}, budget: testBudget },
    ] };
    const job = must(await execute(s => jobs.create(s, who, body, 'create-job', ctx)));
    assert.ok(isValid('Job', job));
    assert.equal(must(await execute(s => jobs.create(s, who, body, 'create-job', ctx))).ref.id, job.ref.id);
    const unavailableTarget = createJobsService({ policy, runs, pipelines, now: () => w.clock.current,
      queries: { ...queries, async get() { throw new Error('target unavailable'); } } });
    assert.deepEqual(must(await execute(s => unavailableTarget.create(s, who, body, 'create-job', ctx))), job);
    await assert.rejects(execute(s => unavailableTarget.create(s, who, body, 'new-key', ctx)), /alvo indisponível/);
    await assert.rejects(execute(s => jobs.create(s, who, { ...body, tasks: [{ ...body.tasks[0], query: { ...query.ref, version: 'current' } }] }, 'bad-version', ctx)), Refusal);
    assert.equal((await execute(s => jobs.get(s, identityOf(A, 'carol'), job.ref.id, ctx))).ok, false);
    assert.equal((await w.app.withTenant(B, s => jobs.get(s, identityOf(B, 'ana'), job.ref.id, ctx))).ok, false);
    assert.equal((await execute(s => jobs.get(s, identityOf(A, 'ana', { workspaceId: 'other' }), job.ref.id, ctx))).ok, false);
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT * FROM jobs.jobs'))).rowCount, 0);
    // DAT-73 releases only the columns required for revision; the API continues to validate the contract and targets.
    await assert.doesNotReject(execute(s => s.query('UPDATE jobs.jobs SET definition=definition WHERE job_id=$1', [job.ref.id])));
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='jobs' AND c.relkind='r' AND c.relforcerowsecurity")).rows[0].n, 4);
    await assert.rejects(system.query('SELECT definition FROM jobs.jobs'), /permission denied/);

    // Kill before COMMIT: Neither bond nor run escapes the transaction. Retry uses the same key.
    await assert.rejects(execute(async s => { await jobs.start(s, who, job.ref.id, 1, 'manual', ctx); throw new Error('fall before commit'); }), /queda/);
    assert.equal((await execute(s => s.query('SELECT count(*)::int AS n FROM jobs.job_runs WHERE job_id=$1',[job.ref.id]))).rows[0]!.n, 0);
    const starts = await Promise.all([execute(s => jobs.start(s, who, job.ref.id, 1, 'manual', ctx)), execute(s => jobs.start(s, who, job.ref.id, 1, 'manual', ctx))]);
    const first = must(starts[0]!);
    assert.equal(must(starts[1]!).ref.id, first.ref.id);
    assert.equal(first.tasks.length, 1);
    assert.equal(first.tasks[0]!.execution!.kind, 'run');
    // DAT-73: the occurrence persists the definition; edit does not inject task in the execution already initiated.
    const editable = must(await execute(s => jobs.create(s, who, { ...body, name: 'Editar em execução', schedule: null, tasks: [body.tasks[0]!] }, 'editable-create', ctx)));
    const editableRun = must(await execute(s => jobs.start(s, who, editable.ref.id, editable.revision, 'editable-start', ctx)));
    const editedBody: JobCreateRequest = { ...body, name: 'Editado', description: 'nova definição', tags: ['operacao'], schedule: null, tasks: [body.tasks[1]!] };
    const edited = must(await execute(s => jobs.update(s, who, editable.ref.id, editedBody, editable.revision, 'editable-update', ctx)));
    assert.equal(must(await execute(s => jobs.update(s, who, editable.ref.id, editedBody, editable.revision, 'editable-update', ctx))).revision, edited.revision);
    const frozen = (await execute(s => s.query('SELECT definition FROM jobs.job_runs WHERE run_id=$1', [editableRun.ref.id]))).rows[0]!.definition;
    assert.equal(frozen.tasks[0].kind, 'query');
    await execute(s => jobs.cancelRun(s, who, editable.ref.id, editableRun.ref.id, edited.revision, 'editable-cancel', ctx));
    // Cancellation asks the real run and does not allow tick to start the second task.
    const cancellable = must(await execute(s => jobs.create(s, who, { ...body, name: 'Cancelar em execução', schedule: null }, 'cancel-create', ctx)));
    const cancellableRun = must(await execute(s => jobs.start(s, who, cancellable.ref.id, cancellable.revision, 'cancel-start', ctx)));
    const cancelled = must(await execute(s => jobs.cancelRun(s, who, cancellable.ref.id, cancellableRun.ref.id, cancellable.revision, 'cancel-job-run', ctx)));
    assert.equal(cancelled.state, 'canceled');
    assert.equal(must(await execute(s => jobs.getRun(s, who, cancellable.ref.id, cancellableRun.ref.id, ctx))).tasks.length, 1);
    await execute(s => jobs.tick(s, ctx));
    assert.equal((await execute(s => s.query('SELECT jsonb_array_length(tasks) AS n FROM jobs.job_runs WHERE run_id=$1', [cancellableRun.ref.id]))).rows[0]!.n, 1);
    // Tombstone pauses the schedule, hides the item and maintains replay of DELETE for the same dono/chave.
    const deletable = must(await execute(s => jobs.create(s, who, { ...body, name: 'Remover', schedule: null }, 'delete-create', ctx)));
    const deleted = must(await execute(s => jobs.remove(s, who, deletable.ref.id, deletable.revision, 'delete-job', ctx)));
    assert.equal(deleted.scheduleState, 'paused');
    assert.equal((await execute(s => jobs.get(s, who, deletable.ref.id, ctx))).ok, false);
    assert.equal((await execute(s => jobs.start(s, who, deletable.ref.id, deleted.revision, 'deleted-start', ctx))).ok, false);
    assert.equal(must(await execute(s => jobs.remove(s, who, deletable.ref.id, deletable.revision, 'delete-job', ctx))).revision, deleted.revision);
    const otherJob = must(await execute(s => jobs.create(s, who, { ...body, schedule: null }, 'other-job', ctx)));
    const otherRun=must(await execute(s=>jobs.start(s,who,otherJob.ref.id,1,'manual',ctx)));
    assert.notEqual(otherRun.ref.id,first.ref.id,'the key is also linked to the job');
    await execute(s=>jobs.cancelRun(s,who,otherJob.ref.id,otherRun.ref.id,1,'cancel-other-key',ctx));
    const firstSpec = (await execute(s => s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1', [first.tasks[0]!.execution!.id]))).rows[0]!.spec;
    assert.equal(firstSpec.principal.subjectId, 'ana');
    // Posting v2 later does not change the version saved in the job.
    await execute(s => queries.saveVersion(s, who, query.ref.id, { queryId: query.ref.id, sql: `SELECT region FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [dataset.snapshot.resource] }, 1, 'query-v2', ctx));
    jobs = makeJobs(); // new process, no state of coordination in memory.
    const tick = () => execute(s => jobs.tick(s, ctx));
    const finish = async () => {
      const claim = await execute(s => runs.claim(s, worker, ctx)); assert.ok(claim);
      await execute(s => runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
      const result = { columns: [{ name: 'id', type: 'string', nullable: false }], rows: [['1']] };
      const output = claim.spec.outputs[0];
      const commit = { dataset: output?.resource ?? claim.run.ref, expectedSnapshotId: output?.expectedSnapshot ?? null, newSnapshotId: `snapshot-${claim.attempt.id}`, metadataDigest: digest(result), runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: digest(result) };
      await execute(s => runs.commit(s, worker, WS, claim.run.ref.id, commit, { ...ctx, key: commit.idempotencyKey, attachment: result }));
    };
    await finish(); await tick();
    const midway = must(await execute(s => jobs.getRun(s, who, job.ref.id, first.ref.id, ctx)));
    assert.deepEqual(midway.tasks.map(t => [t.taskId, t.state]), [['query', 'succeeded'], ['pipeline', 'running']]);
    await finish(); await tick();
    assert.equal(must(await execute(s => jobs.getRun(s, who, job.ref.id, first.ref.id, ctx))).state, 'succeeded');
    // The delayed tick does not repeat a post that has already finished before the deadline.
    for(const [n,task] of body.tasks.entries()){
      const lateJob=must(await execute(s=>jobs.create(s,who,{...body,schedule:null,tasks:[{...task,timeoutSeconds:1,retries:{max:1,retryOnTimeout:true}}]},`late-${n}`,ctx)));
      const late=must(await execute(s=>jobs.start(s,who,lateJob.ref.id,1,`late-start-${n}`,ctx)));
      await finish();w.clock.current=new Date(w.clock.current.getTime()+2000);await tick();
      const done=must(await execute(s=>jobs.getRun(s,who,lateJob.ref.id,late.ref.id,ctx)));
      assert.equal(done.state,'succeeded');assert.equal(done.tasks[0]!.attempt,1);
    }
    // End cause preserved both from the consultation and one-step pipeline run.
    for (const [index, expectedCause] of [[0, 'quota_exceeded'], [1, 'snapshot_conflict']] as const) {
      const failingJob = must(await execute(s => jobs.create(s, who, { ...body, schedule: null, tasks: [body.tasks[index]!] }, `failure-${index}`, ctx)));
      const failingRun = must(await execute(s => jobs.start(s, who, failingJob.ref.id, 1, `failure-${index}`, ctx)));
      const claim = await execute(s => runs.claim(s, worker, ctx)); assert.ok(claim);
      await execute(s => runs.finish(s, worker, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken,
        outcome: index === 0 ? 'oom' : 'user_error', ...(index === 1 ? { reason: 'base_changed' as const } : {}) }, ctx));
      await tick();
      const failed = must(await execute(s => jobs.getRun(s, who, failingJob.ref.id, failingRun.ref.id, ctx)));
      assert.deepEqual([failed.state, failed.failureCode], ['failed', expectedCause]);
    }
    // Exclusion during execution hides reading, but does not prevent coordinated cleaning.
    const deletedAsset=unwrap(await execute(s=>w.catalog.createAsset(s,who,{parent:null,kind:'pipeline',name:'Excluir durante run',classification:'internal'},'deleted-pipeline',ctx)));
    const original=must(await execute(s=>pipelines.getVersion(s,who,pipeline.ref.id,pipeline.ref.version,ctx)));
    const dd=must(await execute(s=>pipelines.createVersion(s,who,{pipelineId:deletedAsset.ref.id,runtime:original.runtime,steps:original.steps},null,'deleted-draft',ctx)));
    const dp=must(await execute(s=>pipelines.publish(s,who,dd.ref.id,dd.ref.version,dd.revision!,'deleted-publish',ctx)));
    const dj=must(await execute(s=>jobs.create(s,who,{...isolatedBody,tasks:[{...isolatedBody.tasks[0]!,pipeline:dp.ref}]},'deleted-job',ctx)));
    const dr=must(await execute(s=>jobs.start(s,who,dj.ref.id,1,'deleted-run',ctx)));
    const de=must(await execute(s=>pipelines.getExecution(s,who,dr.tasks[0]!.execution!.id,ctx)));
    await execute(s=>publishPolicy(s,adminContext(A,WS),{policyId:'delete-test-pipeline',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'pipeline',id:deletedAsset.ref.id},operations:['delete']}));
    unwrap(await execute(s=>w.catalog.tombstoneAsset(s,who,deletedAsset.ref.id,'user_request',ctx)));
    await execute(s=>jobs.tick(s,ctx));
    assert.equal(must(await execute(s=>jobs.getRun(s,who,dj.ref.id,dr.ref.id,ctx))).state,'failed');
    assert.equal((await execute(s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[de.steps[0]!.run.id]))).rows[0]!.state,'canceled');
    assert.equal((await execute(s=>pipelines.getExecution(s,who,de.ref.id,ctx))).ok,false);
    await db.admin.query('DELETE FROM fundacao.idempotency');
    assert.equal(must(await execute(s => jobs.start(s, who, job.ref.id, 1, 'manual', ctx))).ref.id, first.ref.id);
    // Failed after creating the run but before moving forward schedule also undoes everything.
    w.clock.current = new Date(new Date(job.nextRunAt!).getTime() + 30 * 24 * 3_600_000 + 42_000);
    const latestDue = new Date(Math.floor(w.clock.current.getTime() / 300_000) * 300_000).toISOString();
    await assert.rejects(execute(async s => { await jobs.tick(s, ctx); throw new Error('fall after tick'); }), /queda/);
    assert.equal((await scanner.tenants(w.clock.current)).includes(A), true);
    await Promise.all([tick(), tick()]);
    assert.equal((await execute(s => s.query("SELECT count(*)::int AS n FROM jobs.job_runs WHERE trigger='cron'"))).rows[0]!.n, 1);
    const cron = must(await execute(s => jobs.listRuns(s, who, job.ref.id, {}, ctx))).items.find(r => r.trigger === 'cron')!;
    assert.equal(cron.scheduledFor, latestDue);
    assert.ok(new Date(must(await execute(s => jobs.get(s, who, job.ref.id, ctx))).nextRunAt!) > w.clock.current);
    await tick();
    assert.equal((await execute(s => s.query("SELECT count(*)::int AS n FROM jobs.job_runs WHERE trigger='cron'"))).rows[0]!.n, 1);
    assert.equal((await execute(s => s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1', [cron.tasks[0]!.execution!.id]))).rows[0]!.spec.definitionDigest, firstSpec.definitionDigest);
    const paused = must(await execute(s => jobs.setSchedule(s, who, job.ref.id, false, 1, 'pause', ctx)));
    assert.equal(paused.nextRunAt, null);
    // Manual remains allowed during pause; old If-Match is refused.
    await assert.rejects(execute(s => jobs.start(s, who, job.ref.id, 1, 'stale', ctx)), (e: unknown) => e instanceof Refusal && e.status === 409);
    const manualPaused = must(await execute(s => jobs.start(s, who, job.ref.id, paused.revision, 'paused-manual', ctx)));
    assert.equal(manualPaused.trigger, 'manual');
    w.clock.current = new Date(w.clock.current.getTime() + 3_600_000);
    await tick();
    assert.equal((await execute(s => s.query("SELECT count(*)::int AS n FROM jobs.job_runs WHERE trigger='cron'"))).rows[0]!.n, 1);
    const resumed = must(await execute(s => jobs.setSchedule(s, who, job.ref.id, true, paused.revision, 'resume', ctx)));
    assert.ok(new Date(resumed.nextRunAt!) > w.clock.current);
    const one = must(await execute(s => jobs.listRuns(s, who, job.ref.id, { limit: 1 }, ctx)));
    assert.ok(one.nextCursor);
    await assert.rejects(execute(s => jobs.list(s, who, { limit: 1, cursor: one.nextCursor! }, ctx)), Refusal);
    const two = must(await execute(s => jobs.listRuns(s, who, job.ref.id, { limit: 1, cursor: one.nextCursor! }, ctx)));
    assert.notEqual(one.items[0]!.ref.id, two.items[0]!.ref.id);
    // An off-air dependency postpones only your job, with rollback of partial effects.
    const makeFaulty = () => createJobsService({ policy, runs, pipelines, queries: { ...queries, async run(s, identity, request, key, context) {
      if ((request as { query: { version: string } }).query.version === '2') return { ok: false, refusal: new Refusal(503, 'dependency_unavailable') };
      return queries.run(s, identity, request, key, context);
    } }, now: () => w.clock.current });
    const faulty = makeFaulty();
    const unavailable = must(await execute(s => faulty.create(s, who, { ...body, tasks: [{ ...body.tasks[0], query: { ...query.ref, version: '2' } }] }, 'unavailable', ctx)));
    w.clock.current = new Date(resumed.nextRunAt!);
    assert.equal((await execute(s => faulty.tick(s, ctx))).deferred, 1);
    assert.equal((await execute(s => s.query('SELECT count(*)::int AS n FROM jobs.job_runs WHERE job_id=$1', [unavailable.ref.id]))).rows[0]!.n, 0);
    assert.equal((await execute(s => s.query('SELECT count(*)::int AS n FROM jobs.job_runs WHERE job_id=$1 AND scheduled_for=$2', [job.ref.id, w.clock.current]))).rows[0]!.n, 1);
    w.clock.current = new Date(w.clock.current.getTime() + 30_000);
    await tick(); // a bem-sucedida attempt interrupts the failure sequence.
    assert.equal((await execute(s => s.query('SELECT tick_failures FROM jobs.jobs WHERE job_id=$1', [unavailable.ref.id]))).rows[0]!.tick_failures, 0);
    w.clock.current = new Date(must(await execute(s => jobs.get(s, who, unavailable.ref.id, ctx))).nextRunAt!);
    for (let attempt = 1; attempt <= 5; attempt++) {
      if (attempt > 1) w.clock.current = new Date(w.clock.current.getTime() + 30_000);
      assert.equal((await execute(s => makeFaulty().tick(s, ctx))).deferred, 1);
    }
    const autoPaused = (await execute(s => s.query('SELECT tick_failures, pause_reason, schedule_state, next_run_at FROM jobs.jobs WHERE job_id=$1', [unavailable.ref.id]))).rows[0]!;
    assert.deepEqual(autoPaused, { tick_failures: 5, pause_reason: 'tick_failure_limit:dependency_unavailable', schedule_state: 'paused', next_run_at: null });
    assert.equal((await execute(s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE resource_id=$1 AND operation='job.pause.automatic'", [unavailable.ref.id]))).rows[0]!.n, 1);
    w.clock.current = new Date(w.clock.current.getTime() + 30_000);
    assert.equal((await execute(s => makeFaulty().tick(s, ctx))).deferred, 0);
    const recovered = must(await execute(s => jobs.setSchedule(s, who, unavailable.ref.id, true, 2, 'recover', ctx)));
    assert.ok(new Date(recovered.nextRunAt!) > w.clock.current);
    assert.deepEqual((await execute(s => s.query('SELECT tick_failures, pause_reason FROM jobs.jobs WHERE job_id=$1', [unavailable.ref.id]))).rows[0], { tick_failures: 0, pause_reason: null });
    // Revoking the owner prevents new tasks; cron records failure without using old groups.
    await execute(s => revokeMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana' }));
    w.clock.current = new Date(recovered.nextRunAt!);
    await tick();
    const revoked = (await execute(s => s.query("SELECT state, failure_code, tasks FROM jobs.job_runs WHERE job_id=$1 AND scheduled_for=$2", [job.ref.id, w.clock.current]))).rows[0]!;
    assert.deepEqual([revoked.state, revoked.failure_code, revoked.tasks.length], ['failed', 'policy_revoked', 0]);
    await execute(s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: [] }));
    const denied = must(await execute(s => jobs.start(s, who, job.ref.id, resumed.revision, 'no-permission', ctx)));
    assert.equal(denied.state, 'failed'); assert.equal(denied.tasks.length, 0);

    // Routes with actual IdP authentication in process and PostgreSQL backend.
    const token = await idp.token({ sub: 'ana', tenant: A, workspace: WS });
    const headers = { authorization: `Bearer ${token}` };
    assert.equal((await fastify.inject({ method: 'GET', url: '/v1/jobs' })).statusCode, 401);
    const list = await fastify.inject({ method: 'GET', url: '/v1/jobs', headers });
    assert.equal(list.statusCode, 200); assert.ok(isValid('JobPage', list.json()));
    const forbiddenBody = await fastify.inject({ method: 'POST', url: `/v1/jobs/${job.ref.id}/runs`, headers: { ...headers, 'idempotency-key': 'http', 'if-match': `"${resumed.revision}"` }, payload: { ownerSubjectId: 'carol' } });
    assert.equal(forbiddenBody.statusCode, 400);
    const started = await fastify.inject({ method: 'POST', url: `/v1/jobs/${job.ref.id}/runs`, headers: { ...headers, 'idempotency-key': 'http', 'if-match': `"${resumed.revision}"` }, payload: {} });
    assert.equal(started.statusCode, 202); assert.ok(isValid('JobRun', started.json()));
    assert.equal((await fastify.inject({ method: 'GET', url: started.headers.location!, headers })).statusCode, 200);
    assert.equal((await fastify.inject({ method: 'GET', url: `/v1/jobs/${job.ref.id}/runs?limit=1`, headers })).statusCode, 200);
    // Open job execution on Runs screen enters Recents (before: 404, because Recents only knew query runs).
    const recent = await fastify.inject({ method: 'POST', url: '/v1/recents', headers, payload: { resource: { tenantId: A, workspaceId: WS, kind: 'run', id: started.json().ref.id, version: 'current' } } });
    assert.equal(recent.statusCode, 201, recent.body);
    assert.deepEqual([recent.json().kind, recent.json().name], ['run', started.json().ref.id]);
    const outsider = await idp.token({ sub: 'carol', tenant: A, workspace: WS });
    assert.equal((await fastify.inject({ method: 'POST', url: '/v1/recents', headers: { authorization: `Bearer ${outsider}` }, payload: { resource: { tenantId: A, workspaceId: WS, kind: 'run', id: started.json().ref.id, version: 'current' } } })).statusCode, 404);
    const scheduler = createJobsScheduler({ db: w.app, schedulables: [{ kind: 'jobs', tick: jobs.tick }], scanner, now: () => w.clock.current, enabled: async () => false });
    await scheduler.tick(); await scheduler.close();
    assert.deepEqual(errors, []);
  } finally { await fastify.close(); await scanner.close(); await system.end(); await idp.stop(); await w.close(); }
});
