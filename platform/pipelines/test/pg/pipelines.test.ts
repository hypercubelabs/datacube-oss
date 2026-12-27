// Real PostgreSQL + real F1 services. The physical publication port is an explicit double:
// This test covers orchestration/recibos/isolamento, does not run Python or certify Iceberg.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { LogicalSchema, PipelineDraftRequest, PipelineExecution } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { createRunsService, selectRun } from '@datacube/runs';
import type { Claim, Outcome } from '@datacube/runs';
import { adminContext, publishFunction, seedPythonEngine, testBudget } from '@datacube/runs/testing';
import { identityOf } from '../../../runs/test/pg/world.ts';
import { createPipelinesService } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws-1';
const ctx = { requestId: 'req-pipeline' };
const D = `sha256:${'a'.repeat(64)}`;
const worker = { subjectId: 'svc-dispatcher', workerId: 'worker-pipeline' };
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'string', nullable: false }] };
const must = <T>(result: Outcome<T>): T => {
  assert.ok(result.ok, result.ok ? '' : `${result.refusal.status} ${result.refusal.code}`);
  return result.value;
};
const conflict = (error: unknown): boolean => error instanceof Refusal && error.status === 409;

test('immutable version, RLS, failure in the second step and reuses receipt of the first', async () => {
  const db = await createTestDb();
  try {
    const app = db.openApp(2);
    const who = identityOf(A, 'ana');
    const policy = { versionKey: randomBytes(32) };
    const catalog = createCatalogService({ cursorKey: randomBytes(32), policy });
    const publications: string[] = [];
    const runs = createRunsService({ policy, outputs: { head: (s, ws, id) => catalog.datasetHead(s, ws, id) }, publisher: {
      async publish(_session, input) {
        publications.push(input.run.run_id);
        const output = input.run.spec.outputs[0]!;
        return { outputs: [{ resource: { ...output.resource, version: 'v1' }, snapshotId: input.commit.newSnapshotId, digest: D }], outputChecksums: [D] };
      },
    } });
    const pipelines = createPipelinesService({ catalog, runs, policy });
    const run = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) => app.withTenant(A, fn);
    let selectedPool='';
    const draft = await run(async s => {
      const admin = adminContext(A, WS);
      for (const kind of ['pipeline', 'notebook', 'runtime', 'dataset', 'compute_pool']) await publishPolicy(s, admin, {
        workspaceId: WS, policyId: `access-${kind}`, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: ['create', 'read', 'write', 'publish', 'execute'], allowedColumns: ['id'],
      });
      // DAT-79: the clay rebuilds the Main from the current membership.
      await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      const engine = await seedPythonEngine(s, admin, WS);
      selectedPool=engine.poolId;
      const asset = unwrap(await catalog.createAsset(s, who, { parent: null, kind: 'pipeline', name: 'Normalizar pedidos', classification: 'internal' }, 'asset-pipe', ctx));
      const firstOutput = unwrap(await catalog.createAsset(s, who, { parent: null, kind: 'dataset', name: 'Normalizados', classification: 'internal' }, 'asset-first', ctx));
      const secondOutput = unwrap(await catalog.createAsset(s, who, { parent: null, kind: 'dataset', name: 'Pedidos em risco', classification: 'internal' }, 'asset-second', ctx));
      const first = await publishFunction(s, admin, WS, { kind: 'notebook', id: 'first', source: 'def main(p, s):\n    return {}\n', outputs: [{ dataset: firstOutput.ref.id, schema }] });
      const second = await publishFunction(s, admin, WS, { kind: 'notebook', id: 'second', source: 'def main(p, s):\n    return {}\n', outputs: [{ dataset: secondOutput.ref.id, schema }] });
      return { pipelineId: asset.ref.id, runtime: engine.runtime, steps: [
        { id: 'first', kind: 'notebook', definition: first, dependsOn: [], inputs: [], outputSchema: schema },
        { id: 'second', kind: 'notebook', definition: second, dependsOn: ['first'], inputs: [], bindings: [{ fromStep: 'first', dataset: firstOutput.ref.id }], outputSchema: schema },
      ] } satisfies PipelineDraftRequest;
    });
    const initial = must(await run(s => pipelines.createVersion(s, who, draft, null, 'create-v1', ctx)));
    const edit = must(await run(s => pipelines.editVersion(s, who, draft.pipelineId, 'v1', draft, initial.revision!, 'edit-v1', ctx)));
    await assert.rejects(run(s => pipelines.editVersion(s, who, draft.pipelineId, 'v1', draft, initial.revision!, 'stale-edit', ctx)), conflict);
    const published = must(await run(s => pipelines.publish(s, who, draft.pipelineId, 'v1', edit.revision!, 'publish-v1', ctx)));
    assert.deepEqual(must(await run(s => pipelines.publish(s, who, draft.pipelineId, 'v1', edit.revision!, 'publish-v1', ctx))), published);
    assert.equal((await run(s => pipelines.editVersion(s, who, draft.pipelineId, 'v1', draft, published.revision!, 'immutable', ctx))).ok, false);
    await assert.rejects(run(s => s.query("UPDATE transformacao.pipelines SET state = 'draft' WHERE tenant_id = $1", [A])), (error: unknown) => (error as { code?: string }).code === '23514');
    assert.equal((await app.withTenant(B, s => s.query('SELECT * FROM transformacao.pipelines'))).rowCount, 0);

    let execution = must(await run(s => pipelines.start(s, who, draft.pipelineId, { version: 'v1', parameters: {}, budget: testBudget }, published.revision!, 'start', {...ctx,computePoolId:selectedPool})));
    assert.equal(execution.steps.length, 1);
    const started = execution;
    assert.equal(must(await run(s => pipelines.start(s, who, draft.pipelineId, { version: 'v1', parameters: {}, budget: testBudget }, published.revision!, 'start', {...ctx,computePoolId:selectedPool}))).ref.id, execution.ref.id);
    const finishCommit = async (claim: Claim) => {
      await run(s => runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
      const output = claim.spec.outputs[0]!;
      return run(s => runs.commit(s, worker, WS, claim.run.ref.id, {
        dataset: output.resource, expectedSnapshotId: output.expectedSnapshot, newSnapshotId: `snapshot-${claim.attempt.id}`, metadataDigest: D,
        runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: D,
      }, { ...ctx, key: `commit-${claim.attempt.id}` }));
    };
    const first = (await run(s => runs.claim(s, worker, ctx)))!;
    await finishCommit(first);
    const advance = async (previous: PipelineExecution, retryFailed: boolean, key: string) => must(await run(s => pipelines.advance(s, who, previous.ref.id, { retryFailed }, previous.revision, key, ctx)));
    execution = await advance(execution, false, 'next');
    assert.equal(execution.steps.length, 2);
    assert.equal((await run(s=>s.query('SELECT compute_pool_id FROM transformacao.pipeline_executions WHERE execution_id=$1',[execution.ref.id]))).rows[0]!.compute_pool_id,selectedPool);
    assert.equal((await run(s=>s.query('SELECT pool_id FROM fundacao.runs WHERE run_id=$1',[execution.steps[1]!.run.id]))).rows[0]!.pool_id,selectedPool);
    await assert.rejects(run(s=>pipelines.start(s,who,draft.pipelineId,{version:'v1',parameters:{},budget:testBudget},published.revision!,'start',ctx)),conflict);

    const second = (await run(s => runs.claim(s, worker, ctx)))!;
    assert.deepEqual(second.spec.inputs, (await run(s => selectRun(s, WS, first.run.ref.id)))!.receipt!.outputs);
    await run(s => runs.finish(s, worker, WS, second.run.ref.id, { attemptId: second.attempt.id, fencingToken: second.attempt.lease.fencingToken, outcome: 'user_error' }, ctx));
    execution = await advance(execution, false, 'observe-failure');
    assert.equal(execution.state, 'failed');
    // Expire idempotence does not lose the bond of the first stage.
    await db.admin.query("DELETE FROM fundacao.idempotency WHERE tenant_id = $1", [A]);
    execution = await advance(execution, true, 'retry');
    assert.equal(execution.steps.length, 3);
    assert.equal(execution.steps[0]!.run.id, started.steps[0]!.run.id);
    assert.equal(execution.steps[2]!.stepId, 'second');
    await finishCommit((await run(s => runs.claim(s, worker, ctx)))!);
    execution = await advance(execution, false, 'complete');
    assert.equal(execution.state, 'succeeded');
    const listed=await run(s=>pipelines.listingSources.find(source=>source.kind==='pipeline-execution')!.get(s,who,execution.ref.id,ctx));
    assert.ok(listed&&'type' in listed);assert.equal(listed.type,'pipeline');assert.equal(listed.runAs,'ana');assert.ok(listed.finishedAt);assert.equal(listed.trigger,null);
    assert.equal(publications.filter(id => id === first.run.ref.id).length, 1);
    const count = (await run(s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n;
    execution = await advance(execution, true, 'revisit');
    assert.equal(execution.state, 'succeeded');
    assert.equal((await run(s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n, count);
    assert.equal((await run(s => pipelines.getExecution(s, identityOf(A, 'bia'), execution.ref.id, ctx))).ok, true,'CAN VIEW inherited from group read history');
    assert.equal((await run(s => pipelines.getExecution(s, identityOf(A, 'bia',{groups:[]}), execution.ref.id, ctx))).ok, false);
    assert.equal((await app.withTenant(B, s => s.query('SELECT * FROM transformacao.pipeline_executions'))).rowCount, 0);

    const sqlDraft = { ...draft, steps: [{ ...draft.steps[0]!, kind: 'sql' }] };
    const sqlVersion = must(await run(s => pipelines.createVersion(s, who, sqlDraft, published.revision!, 'sql-draft', ctx)));
    const refusal = await run(s => pipelines.publish(s, who, draft.pipelineId, sqlVersion.ref.version, sqlVersion.revision!, 'sql-publish', ctx));
    assert.ok(!refusal.ok && refusal.refusal.status === 503);
    assert.equal(must(await run(s => pipelines.getVersion(s, who, draft.pipelineId, sqlVersion.ref.version, ctx))).state, 'draft');
    // Intercalate old version editing and new creation cannot reuse an ETag.
    const v3 = must(await run(s => pipelines.createVersion(s, who, draft, sqlVersion.revision!, 'v3', ctx)));
    const editedV2 = must(await run(s => pipelines.editVersion(s, who, draft.pipelineId, sqlVersion.ref.version, sqlDraft, sqlVersion.revision!, 'edit-v2', ctx)));
    const v4 = must(await run(s => pipelines.createVersion(s, who, draft, v3.revision!, 'v4', ctx)));
    assert.ok(v4.revision! > editedV2.revision!);
    await assert.rejects(run(s => pipelines.createVersion(s, who, draft, editedV2.revision!, 'obsolete-etag', ctx)), conflict);

    // Flat lists, escopo/autoria and cursors linked to the route, subject, limit and version of the policy.
    const otherAsset = await run(async s => unwrap(await catalog.createAsset(s, who, { parent: null, kind: 'pipeline', name: 'Outro pipeline', classification: 'internal' }, 'asset-other-pipe', ctx)));
    await run(s => pipelines.createVersion(s, who, { ...draft, pipelineId: otherAsset.ref.id }, null, 'other-pipe', ctx));
    const page = must(await run(s => pipelines.list(s, who, { limit: 1 }, ctx)));
    assert.deepEqual(Object.keys(page).sort(), ['items', 'nextCursor']);
    assert.equal(page.items.length, 1);
    assert.ok(page.nextCursor);
    const page2 = must(await run(s => pipelines.list(s, who, { limit: 1, cursor: page.nextCursor! }, ctx)));
    assert.equal(page2.items.length, 1);
    assert.notEqual(page.items[0]!.ref.id, page2.items[0]!.ref.id);
    assert.equal(page2.nextCursor, null);
    const denied = identityOf(A, 'nobody', { groups: [] });
    assert.deepEqual(must(await run(s => pipelines.list(s, denied, { limit: 1 }, ctx))), { items: [], nextCursor: null });
    assert.deepEqual(must(await app.withTenant(B, s => pipelines.list(s, identityOf(B, 'ana'), {}, ctx))), { items: [], nextCursor: null });
    for (const [person, options] of [[who, { limit: 2, cursor: page.nextCursor! }], [identityOf(A, 'bia'), { limit: 1, cursor: page.nextCursor! }], [who, { cursor: 'tampered' }]] as const) {
      await assert.rejects(run(s => pipelines.list(s, person, options, ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);
    }
    must(await run(s => pipelines.start(s, who, draft.pipelineId, { version: 'v1', parameters: {}, budget: testBudget }, published.revision!, 'start-another', ctx)));
    const history = must(await run(s => pipelines.listRuns(s, who, draft.pipelineId, { limit: 1 }, ctx)));
    assert.equal(history.items.length, 1);
    assert.ok(history.nextCursor);
    const history2 = must(await run(s => pipelines.listRuns(s, who, draft.pipelineId, { limit: 1, cursor: history.nextCursor! }, ctx)));
    assert.equal(history2.items.length, 1);
    assert.notEqual(history.items[0]!.ref.id, history2.items[0]!.ref.id);
    assert.equal(history2.nextCursor, null);
    assert.equal(must(await run(s => pipelines.listRuns(s, identityOf(A, 'bia'), draft.pipelineId, {}, ctx))).items.length,2,'CAN VIEW reads executions of other operators');
    await assert.rejects(run(s => pipelines.listRuns(s, who, otherAsset.ref.id, { limit: 1, cursor: history.nextCursor! }, ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);
    await run(s => publishPolicy(s, adminContext(A, WS), { workspaceId: WS, policyId: 'new-rule', subject: { kind: 'human', id: 'other' }, resource: { kind: 'pipeline' }, operations: ['read'] }));
    await assert.rejects(run(s => pipelines.list(s, who, { limit: 1, cursor: page.nextCursor! }, ctx)), (e: unknown) => e instanceof Refusal && e.details?.[0]?.reason === 'expired');

    const guarded = { ...draft, steps: [{ ...draft.steps[0]!, materialization: { operation: 'replace_snapshot' as const, keyColumns: ['id'], digestVersion: 'typed-rows-v1' as const }, quality: [{ id: 'has-orders', check: 'min_rows' as const, threshold: 1, mode: 'block' as const }] }] };
    const guardedVersion = must(await run(s => pipelines.createVersion(s, who, guarded, v4.revision!, 'guarded', ctx)));
    const refusedGuard = await run(s => pipelines.publish(s, who, draft.pipelineId, guardedVersion.ref.version, guardedVersion.revision!, 'guarded-publish', ctx));
    assert.ok(!refusedGuard.ok && refusedGuard.refusal.status === 503);
    assert.equal(must(await run(s => pipelines.getVersion(s, who, draft.pipelineId, guardedVersion.ref.version, ctx))).state, 'draft');
    assert.equal(publications.length, 2, 'no new publication for quality without support');
  } finally {
    await db.drop();
  }
});
