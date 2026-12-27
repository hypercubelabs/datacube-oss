// DAT-278 (JOB-04/05/06): Periodic triggers (seconds to weeks), Continuous and File arrival in the actual PG.
// The volume enters through the owner's door (here is a double that respects identity); the actual reading is in volumes/test/pg.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { JobCreateRequest } from '@datacube/contracts-ts';
import { grantMembership } from '@datacube/identity';
import { createPipelinesService } from '@datacube/pipelines';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { A, B, WS, buildWorld, identityOf, ordersSchema } from '../../../queries/test/pg/world.ts';
import { must } from '../../../runs/test/pg/world.ts';
import { createJobsService } from '../../src/service.ts';

test('JOB-04/05/06: Uncroned triggers fire through the scheduler and respect permission', async () => {
  const w = await buildWorld(), ctx = { requestId: 'job-triggers' }, ana = identityOf(A, 'ana', { groups: ['analysts', 'admin', 'users'] }), bob = identityOf(A, 'bob');
  const policy = { versionKey: w.policyKey, now: () => w.clock.current }, run = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
  const pipelines = createPipelinesService({ policy, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
  // Volume port double: Ana only reads the folder; the newest file instant is controlled by the test.
  const folder = { newest: null as Date | null, reads: [] as string[] };
  const volumes = { async arrival(_s: unknown, i: { principal: { subjectId: string } }, url: string) {
    folder.reads.push(`${i.principal.subjectId} ${url}`);
    if (i.principal.subjectId !== 'ana' || url !== '/Volumes/main/vendas/entrada/') throw new Refusal(404, 'not_found');
    return { newest: folder.newest };
  } };
  const jobs = createJobsService({ policy, runs: w.runs.runs, queries: w.queries, pipelines, volumes, now: () => w.clock.current });
  const later = (ms: number) => { w.clock.current = new Date(w.clock.current.getTime() + ms); };
  const tick = () => run(s => jobs.tick(s, ctx));
  const runs = async (id: string) => must(await run(s => jobs.listRuns(s, ana, id, {}, ctx))).items;
  try {
    await run(async s => {
      for (const [subjectId, groups] of [['ana', ['analysts', 'admin']], ['bob', ['analysts']]] as const) await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId, subjectKind: 'human', groups: [...groups] });
    });
    const ds = await w.dataset(A, 'trigger-orders', ordersSchema); await w.allow(A, [{ id: ds.id, columns: ['id', 'region', 'amount'] }]);
    const schema = { schemaVersion: 'v1', columns: [{ name: 'region', type: 'string', nullable: false }] };
    const query = await run(async s => unwrap(await w.queries.save(s, ana, { queryId: 'trigger-query', sql: `SELECT id FROM "${ds.id}" WHERE region=:region`, dialect: 'duckdb', parameters: { schema, schemaDigest: digest(schema) }, datasets: [ds.snapshot.resource] }, 'trigger-query', ctx)));
    const body: JobCreateRequest = { name: 'Gatilhos', schedule: null, tasks: [{ id: 'query', kind: 'query', query: query.ref as never, parameters: { region: { type: 'string', value: 'BR' } }, budget: { ...testBudget, memoryBytes: 268435456 } }], maxConcurrentRuns: 1, queue: { enabled: true } };

    // JOB-06: interval in weeks and seconds, outside the cron; the shortest interval is 10 s.
    const created = w.clock.current.getTime();
    const weekly = must(await run(s => jobs.create(s, ana, { ...body, trigger: { kind: 'periodic', interval: 2, unit: 'weeks' } }, 'weekly', ctx)));
    assert.equal(weekly.scheduleState, 'active'); assert.equal(Date.parse(weekly.nextRunAt!), created + 14 * 86400000);
    assert.deepEqual(weekly.trigger, { kind: 'periodic', interval: 2, unit: 'weeks' });
    await assert.rejects(run(s => jobs.create(s, ana, { ...body, trigger: { kind: 'periodic', interval: 5, unit: 'seconds' } }, 'too-fast', ctx)), (e: Refusal) => e.status === 400);
    await assert.rejects(run(s => jobs.create(s, ana, { ...body, schedule: { cron: '0 * * * *', timezone: 'UTC' }, trigger: { kind: 'continuous' } }, 'both', ctx)), (e: Refusal) => e.status === 400);
    const seconds = must(await run(s => jobs.create(s, ana, { ...body, trigger: { kind: 'periodic', interval: 30, unit: 'seconds' } }, 'seconds', ctx)));
    later(95_000); await tick();
    // Delayed 65 s: only the latest occurrence of the grid (90 s) wheel; the next one is 120 s.
    const periodic = await runs(seconds.ref.id);
    assert.equal(periodic.length, 1); assert.equal(periodic[0]!.trigger, 'periodic'); assert.equal(Date.parse(periodic[0]!.scheduledFor!), created + 90_000);
    assert.equal(Date.parse(must(await run(s => jobs.get(s, ana, seconds.ref.id, ctx))).nextRunAt!), created + 120_000);
    assert.equal((await runs(weekly.ref.id)).length, 0, 'Weekly hasn\'t won yet');
    const paused = must(await run(s => jobs.setSchedule(s, ana, seconds.ref.id, false, 1, 'pause-seconds', ctx)));
    assert.equal(paused.scheduleState, 'paused');
    // Permission denied: anyone who does not have access to the job does not pause or take the trigger.
    assert.equal((await run(s => jobs.setSchedule(s, bob, weekly.ref.id, false, 1, 'bob-pause', ctx))).ok, false);
    const listed = await run(s => jobs.listingSource.get(s, ana, periodic[0]!.ref.id, ctx)) as { trigger?: string } | null;
    assert.equal(listed?.trigger, 'scheduled', 'Runs shows the interval as scheduled');

    // JOB-05: continuous starts now, does not overlap executions and resume when the previous one ends; failures then wait.
    const continuous = must(await run(s => jobs.create(s, ana, { ...body, trigger: { kind: 'continuous' } }, 'continuous', ctx)));
    assert.equal(continuous.scheduleState, 'active');
    await tick(); later(5_000); await tick();
    let history = await runs(continuous.ref.id);
    assert.equal(history.length, 1); assert.equal(history[0]!.trigger, 'continuous'); assert.ok(['running', 'succeeded'].includes(history[0]!.state));
    if (history[0]!.state === 'running') {
      must(await run(s => jobs.cancelRun(s, ana, continuous.ref.id, history[0]!.ref.id, 1, 'stop-first', ctx)));
      for (let i = 0; i < 5 && (await runs(continuous.ref.id))[0]!.state === 'cancel_requested'; i++) { later(1_000); await tick(); }
    }
    later(5_000); await tick();
    history = await runs(continuous.ref.id);
    assert.equal(history.length, 2, 'executed execution opens next');
    const live = history[0]!;
    if (['running', 'cancel_requested'].includes(live.state)) {
      must(await run(s => jobs.cancelRun(s, ana, continuous.ref.id, live.ref.id, 1, 'stop-second', ctx)));
      for (let i = 0; i < 5 && ['running', 'cancel_requested'].includes((await runs(continuous.ref.id))[0]!.state); i++) { later(1_000); await tick(); }
    }
    // Two failures in a row: wait 60 seconds after the end of the last one before opening another.
    const finished = w.clock.current;
    await run(s => s.query("UPDATE jobs.job_runs SET state='failed', failure_code='dependency_unavailable', finished_at=$2 WHERE tenant_id=$1 AND job_id=$3", [A, finished, continuous.ref.id]));
    later(30_000); await tick();
    assert.equal((await runs(continuous.ref.id)).length, 2, 'backoff holds next run');
    later(31_000); await tick();
    assert.equal((await runs(continuous.ref.id)).length, 3);
    must(await run(s => jobs.setSchedule(s, ana, continuous.ref.id, false, 1, 'pause-continuous', ctx)));

    // JOB-04: File arrival only fires by new file, after "Wait after last change", once per file.
    const trigger = { kind: 'file_arrival' as const, url: '/Volumes/main/vendas/entrada/', waitAfterLastChangeSeconds: 120 };
    assert.equal((await run(s => jobs.create(s, bob, { ...body, trigger }, 'bob-files', ctx))).ok, false, 'without reading folder does not save trigger');
    const watched = folder.reads.length;
    folder.newest = new Date(w.clock.current.getTime() - 60_000);
    const files = must(await run(s => jobs.create(s, ana, { ...body, trigger }, 'files', ctx)));
    await tick();
    assert.equal((await runs(files.ref.id)).length, 0, 'file before trigger does not fire');
    later(61_000); folder.newest = w.clock.current; await tick();
    later(61_000); await tick();
    assert.equal((await runs(files.ref.id)).length, 0, 'wait for the folder to stand still');
    later(60_000); await tick();
    const arrived = await runs(files.ref.id);
    assert.equal(arrived.length, 1); assert.equal(arrived[0]!.trigger, 'file_arrival');
    later(61_000); await tick(); later(61_000); await tick();
    assert.equal((await runs(files.ref.id)).length, 1, 'the same file does not fire again');
    assert.ok(folder.reads.slice(watched).every(read => read.startsWith('ana ')) && folder.reads.length > watched + 4, 'the watchman reads as who executes the job');
    // RLS: Another tenant doesn't see the mark or the jobs.
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT count(*)::int n FROM jobs.jobs WHERE trigger_watermark IS NOT NULL'))).rows[0]!.n, 0);
  } finally { await w.close(); }
});
