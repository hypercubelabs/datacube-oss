// DAT-278 (JOB-07): Job Git settings in the actual PG. The search for the code in the provider in the execution is in api/test/pg/dat248-git-jobs.test.ts.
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

test('JOB-07: Git settings record, validate reference, exigem-se for Git task and respect permission', async () => {
  const w = await buildWorld(), ctx = { requestId: 'job-git' }, ana = identityOf(A, 'ana', { groups: ['analysts', 'admin', 'users'] }), bob = identityOf(A, 'bob');
  const policy = { versionKey: w.policyKey, now: () => w.clock.current }, run = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
  const pipelines = createPipelinesService({ policy, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
  const jobs = createJobsService({ policy, runs: w.runs.runs, queries: w.queries, pipelines, now: () => w.clock.current });
  const status = async (p: Promise<unknown>) => { try { const out = await p as { ok: boolean; refusal?: Refusal }; return out.ok ? 200 : out.refusal!.status; } catch (e) { return (e as Refusal).status; } };
  try {
    await run(async s => { for (const [subjectId, groups] of [['ana', ['analysts', 'admin']], ['bob', ['analysts']]] as const) await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId, subjectKind: 'human', groups: [...groups] }); });
    const ds = await w.dataset(A, 'git-orders', ordersSchema); await w.allow(A, [{ id: ds.id, columns: ['id', 'region', 'amount'] }]);
    const schema = { schemaVersion: 'v1', columns: [{ name: 'region', type: 'string', nullable: false }] };
    const query = await run(async s => unwrap(await w.queries.save(s, ana, { queryId: 'git-query', sql: `SELECT id FROM "${ds.id}" WHERE region=:region`, dialect: 'duckdb', parameters: { schema, schemaDigest: digest(schema) }, datasets: [ds.snapshot.resource] }, 'git-query', ctx)));
    const body: JobCreateRequest = { name: 'Do Git', schedule: null, tasks: [{ id: 'query', kind: 'query', query: query.ref as never, parameters: { region: { type: 'string', value: 'BR' } }, budget: { ...testBudget, memoryBytes: 268435456 } }] };
    const gitSource = { provider: 'gitHub' as const, url: 'https://github.com/exemplo/vendas', reference: { kind: 'branch' as const, value: 'release/2026.11' } };
    const job = must(await run(s => jobs.create(s, ana, { ...body, gitSource }, 'git', ctx)));
    assert.deepEqual(job.gitSource, gitSource);
    assert.deepEqual(must(await run(s => jobs.get(s, ana, job.ref.id, ctx))).gitSource, gitSource, 'volta na leitura');
    // Invalid reference, URL with credentials and Git job without Git settings are refused with the field.
    for (const [n, [bad, field]] of ([[{ ...gitSource, reference: { kind: 'commit', value: 'main' } }, 'gitSource.reference'], [{ ...gitSource, reference: { kind: 'branch', value: 'a..b' } }, 'gitSource.reference'], [{ ...gitSource, url: 'https://user:token@github.com/exemplo/vendas' }, 'body']] as const).entries()) {
      await assert.rejects(run(s => jobs.create(s, ana, { ...body, gitSource: bad as never }, `bad-git-${n}`, ctx)), (e: Refusal) => e.status === 400 && e.details?.[0]?.field === field);
    }
    const fromGit = { id: 'nb', kind: 'notebook' as const, notebook: { path: '/etl/carga', source: 'GIT' as const } };
    await assert.rejects(run(s => jobs.create(s, ana, { ...body, tasks: [fromGit] }, 'git-task-alone', ctx)), (e: Refusal) => e.status === 400 && e.details?.[0]?.field === 'tasks.notebook.source');
    // Permission denied: anyone who does not manage the job does not exchange or take the Git settings.
    assert.equal(await status(run(s => jobs.update(s, bob, job.ref.id, { ...body, gitSource: { ...gitSource, url: 'https://github.com/outro/repo' } }, job.revision, 'bob-git', ctx))), 404);
    // Switch to a commit and then remove: PUT without gitSource removes.
    const commit = must(await run(s => jobs.update(s, ana, job.ref.id, { ...body, gitSource: { ...gitSource, reference: { kind: 'commit', value: 'a1b2c3d' } } }, job.revision, 'git-commit', ctx)));
    assert.deepEqual(commit.gitSource?.reference, { kind: 'commit', value: 'a1b2c3d' });
    const removed = must(await run(s => jobs.update(s, ana, job.ref.id, body, commit.revision, 'git-off', ctx)));
    assert.equal(removed.gitSource, undefined);
    // RLS: Another tenant does not see the job or the configuration.
    assert.equal((await w.app.withTenant(B, s => s.query("SELECT count(*)::int n FROM jobs.jobs WHERE definition ? 'gitSource'"))).rows[0]!.n, 0);
  } finally { await w.close(); }
});
