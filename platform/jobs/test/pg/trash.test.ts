// Recycle Bin Query (DAT-55): the job that depends on it continues to exist and execution fails with query_in_trash; after Restore the same task runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '@datacube/catalog';
import type { JobCreateRequest } from '@datacube/contracts-ts';
import { grantMembership } from '@datacube/identity';
import { createPipelinesService } from '@datacube/pipelines';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, identityOf, ordersSchema } from '../../../queries/test/pg/world.ts';
import { must } from '../../../runs/test/pg/world.ts';
import { createJobsService } from '../../src/index.ts';

const ctx = { requestId: 'test-jobs-trash' };
const D = `sha256:${'a'.repeat(64)}`;
test('job about query in the trash: continues existing, query_in_trash failure and rerun after Restore', async () => {
  const w = await buildWorld();
  try {
    const policy = { versionKey: w.policyKey, now: () => w.clock.current };
    const runs = createRunsService({ policy, now: () => w.clock.current, config: { tenantMaxPendingRuns: 100, tenantMaxActiveRuns: 10 }, outputs: { head: (s, ws, id) => w.catalog.datasetHead(s, ws, id) }, publisher: {
      async publish(_session, input) {
        return { outputs: input.run.spec.outputs.map(output => ({ resource: { ...output.resource, version: 'v1' }, snapshotId: input.commit.newSnapshotId, digest: D })), outputChecksums: input.run.spec.outputs.map(() => D) };
      },
    } });
    const queries = createQueriesService({ policy, runs, catalog: w.catalog, now: () => w.clock.current });
    const pipelines = createPipelinesService({ policy, runs, catalog: w.catalog, now: () => w.clock.current });
    const jobs = createJobsService({ policy, runs, queries, pipelines, now: () => w.clock.current });
    const execute = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
    const who = identityOf(A, 'ana');
    const dataset = await w.dataset(A, 'Pedidos-lixo', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    const query = await execute(async s => {
      await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      return unwrap(await queries.save(s, who, { queryId: 'job-lixo', sql: `SELECT id FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [dataset.snapshot.resource] }, 'save-query', ctx));
    });
    const body: JobCreateRequest = { name: 'Só a consulta', schedule: null, tasks: [{ id: 'query', kind: 'query', query: { ...query.ref, kind: 'query' }, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 } }] };
    const job = must(await execute(s => jobs.create(s, who, body, 'create-job', ctx)));

    unwrap(await execute(s => w.catalog.trashEntry(s, who, query.ref.id, undefined, ctx)));
    // The job continues reading; creating another about the query in the trash is 404, as about any unreachable query.
    assert.equal(must(await execute(s => jobs.get(s, who, job.ref.id, ctx))).ref.id, job.ref.id);
    const refused = await execute(s => jobs.create(s, who, { ...body, name: 'Outro' }, 'create-job-2', ctx));
    assert.deepEqual(refused.ok ? null : [refused.refusal.status, refused.refusal.code], [404, 'not_found']);
    const failed = must(await execute(s => jobs.start(s, who, job.ref.id, 1, 'run-trash', ctx)));
    assert.deepEqual([failed.state, failed.failureCode, failed.tasks.length], ['failed', 'query_in_trash', 0]);

    unwrap(await execute(s => w.catalog.restoreFromTrash(s, who, query.ref.id, undefined, ctx)));
    const again = must(await execute(s => jobs.start(s, who, job.ref.id, 1, 'run-restored', ctx)));
    assert.deepEqual([again.state, again.failureCode, again.tasks.length], ['running', null, 1]);
  } finally { await w.close(); }
});
