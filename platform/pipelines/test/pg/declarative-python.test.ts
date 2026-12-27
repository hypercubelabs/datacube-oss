// DAT-248 (JOB-19 and JOB-22): Python file on ETL pipeline and continuous mode. PostgreSQL and real services; only physical publication and worker are
// doubles (the Python runner runs for truth in test/unit and the sandbox in test/docker).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, unwrap } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { Refusal } from '@datacube/contracts-ts';
import type { DeclarativeSource, LogicalSchema } from '@datacube/contracts-ts';
import { createRunsService, executionIdentity } from '@datacube/runs';
import { adminContext, seedPythonEngine, testBudget } from '@datacube/runs/testing';
import { identityOf } from '../../../runs/test/pg/world.ts';
import { createPipelinesService } from '../../src/index.ts';
const A = 'tenant-a', B = 'tenant-b', WS = 'ws-1', c = { requestId: 'dat248-python' }, D = `sha256:${'1'.repeat(64)}`;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'n', type: 'integer', nullable: false }] };
const refused = (status: number, pattern?: RegExp) => (e: unknown) => e instanceof Refusal && e.status === status && (!pattern || pattern.test(e.extras?.message ?? ''));

test('Python in pipeline and continuous mode: code as runner data, new data reputs up to Stop; who can\'t even see for', async () => {
  const db = await createTestDb();
  try {
    const app = db.openApp(2), who = identityOf(A, 'ana'), bia = identityOf(A, 'bia', { groups: [] }), outsider = identityOf(B, 'ana');
    const admin = adminContext(A, WS), policy = { versionKey: randomBytes(32) };
    const catalog = createCatalogService({ policy, cursorKey: randomBytes(32), publisher: new FakeSnapshotPublisher() });
    const runs = createRunsService({ policy, outputs: { head: (s, ws, id) => catalog.datasetHead(s, ws, id) }, publisher: {
      async publish(s, input) {
        const identity = await executionIdentity(s, input.run.spec.principal, { refreshPrincipal: true }); assert.ok(identity);
        const output = input.run.spec.outputs[0]!;
        const receipt = unwrap(await catalog.commitSnapshot(s, identity, { commit: input.commit, operation: 'replace_snapshot', schema: output.schema, format: 'iceberg', physicalBinding: { ...output.resource, kind: 'iceberg-binding', version: '1' } }, c));
        return { outputs: receipt.outputs, outputChecksums: receipt.outputChecksums };
      },
    } });
    const pipes = createPipelinesService({ catalog, runs, policy }).declarative;
    const run = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) => app.withTenant(A, fn);
    const worker = { subjectId: 'dispatcher', workerId: 'proof' };
    const runtime = await run(async s => {
      await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      await grantMembership(s, admin, { workspaceId: WS, subjectId: 'bia', subjectKind: 'human', groups: [] });
      for (const kind of ['pipeline', 'runtime', 'dataset', 'schema', 'catalog', 'run', 'compute_pool']) await publishPolicy(s, admin, { workspaceId: WS, policyId: `allow-${kind}`, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'replace_snapshot'], allowedColumns: ['n'] });
      await catalog.ensureDefaultNamespaces(s, WS, { principal: who.principal, requestId: c.requestId });
      return (await seedPythonEngine(s, admin, WS)).runtime;
    });
    const contents: string[] = [];
    /** One step from the coordinator and the fake worker, who guard the code that the run received. */
    const step = async (id: string, pipelineId: string) => {
      await run(s => pipes.reconcile(s, WS, id, c));
      const claim = await run(s => runs.claim(s, worker, c));
      if (claim) {
        const artifact = await run(s => s.query<{ content: string }>("SELECT a.content FROM fundacao.runs r JOIN fundacao.artifacts a ON a.tenant_id=r.tenant_id AND a.workspace_id=r.workspace_id AND a.artifact_id=r.definition_ref->>'id' AND a.version=r.definition_ref->>'version' WHERE r.tenant_id=$1 AND r.run_id=$2", [A, claim.run.ref.id]));
        contents.push(artifact.rows[0]?.content ?? '');
        await run(s => runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
        await run(s => pipes.observeResult(s, WS, claim.run.ref.id, claim.attempt.id, { rowsWritten: 1 }));
        const output = claim.spec.outputs[0]!;
        await run(s => runs.commit(s, worker, WS, claim.run.ref.id, { dataset: output.resource, expectedSnapshotId: output.expectedSnapshot, newSnapshotId: `snap-${claim.attempt.id}`, metadataDigest: D, runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: D }, { key: `commit-${claim.attempt.id}`, requestId: c.requestId }));
        await run(s => pipes.reconcile(s, WS, id, c, false));
      }
      return run(s => pipes.getUpdate(s, who, pipelineId, id, c));
    };
    const settle = async (id: string, pipelineId: string, done: (u: Awaited<ReturnType<typeof step>>) => boolean) => {
      let current: Awaited<ReturnType<typeof step>> | undefined;
      for (let n = 0; n < 16; n++) { current = await step(id, pipelineId); if (done(current)) return current; }
      assert.fail(`a atualização não chegou ao estado esperado: ${JSON.stringify({ state: current?.state, nodes: current?.nodes.map(x => x.state), failure: current?.failureMessage ?? current?.failureCode })}`);
    };
    const base = { catalog: 'workspace', schema: 'default', dialect: 'sqlite', runtime, budget: testBudget } as const;

    // The input table is born from an SQL pipeline triggered; each update of it is "new given" to the continuum.
    const origin = await run(s => pipes.create(s, who, { ...base, mode: 'triggered', name: 'Pedidos', sources: [{ name: 'orders', sql: 'SELECT 1 AS n', dependsOn: [], inputs: [], outputSchema: schema }] }, 'origin', c));
    const load = async (key: string) => {
      const u = await run(s => pipes.start(s, who, origin.id, { fullRefresh: true }, origin.revision, key, c));
      const done = await settle(u.id, origin.id, x => x.state !== 'running');
      assert.equal(done.state, 'completed', done.failureMessage ?? ''); assert.equal(done.continuous, undefined, 'Triggered is not continuous');
      return done.nodes[0]!.snapshot!;
    };
    const first = await load('load-1');

    const totals = 'from pyspark import pipelines as dp\n@dp.table(comment="pedidos")\ndef totals():\n    return [{"n": len(dp.read("workspace.default.orders"))}]\n';
    const doubled = 'import dlt\n@dlt.table\ndef doubled():\n    return [{"n": r["n"] * 2} for r in dlt.read("totals")]\n';
    const py = (name: string, python: string, extra: Partial<DeclarativeSource> = {}): DeclarativeSource => ({ name, language: 'python', python, dependsOn: [], inputs: [{ alias: 'orders', snapshot: first, followLatest: true }], outputSchema: schema, ...extra });
    const definition = { ...base, mode: 'continuous' as const, name: 'Totais', sources: [py('totals', totals), py('doubled', doubled, { dependsOn: ['totals'], inputs: [] })] };

    // Conference on save: Undeclared table, Spark, file of another without dependency and function without file name are rejected with motive.
    for (const [sources, reason] of [
      [[py('totals', totals.replace('workspace.default.orders', 'workspace.default.missing'))], /totals\.py reads workspace\.default\.missing, which is not one of its inputs/],
      [[py('totals', '@dp.table\ndef totals():\n    return spark.read.table("orders")')], /uses spark/],
      [[py('totals', totals), py('doubled', doubled, { inputs: [] })], /doubled\.py reads totals, which another file of this pipeline creates, but does not list it as a dependency/],
      [[py('totals', '@dp.table\ndef other():\n    return []')], /name the @dp\.table function totals/],
      [[py('totals', '   ')], /totals\.py is empty/],
    ] as Array<[DeclarativeSource[], RegExp]>) await assert.rejects(run(s => pipes.create(s, who, { ...definition, sources }, `bad-${reason.source.slice(0, 20)}`, c)), refused(422, reason), reason.source);

    const p = await run(s => pipes.create(s, who, definition, 'create', c));
    assert.equal(p.definition.mode, 'continuous'); assert.equal(p.definition.sources[0]!.language, 'python');
    // Those who do not have the pipeline do not read or wheel; another tenant does not see.
    await assert.rejects(run(s => pipes.get(s, bia, p.id, c)), refused(404));
    await assert.rejects(run(s => pipes.start(s, bia, p.id, { fullRefresh: false }, p.revision, 'bia', c)), refused(404));
    await assert.rejects(app.withTenant(B, s => pipes.get(s, outsider, p.id, c)), refused(404));

    // Dry run checks out without recording and ends, even on the continuum.
    const dry = await run(s => pipes.start(s, who, p.id, { fullRefresh: false, validateOnly: true }, p.revision, 'dry', c));
    assert.equal(dry.state, 'completed'); assert.equal(dry.continuous, undefined);

    const u = await run(s => pipes.start(s, who, p.id, { fullRefresh: false }, p.revision, 'start', c));
    assert.equal(u.continuous, true);
    const idle = await settle(u.id, p.id, x => x.nodes.every(n => n.state === 'completed'));
    assert.equal(idle.state, 'running', 'continuous keeps running after processing everything'); assert.equal(idle.finishedAt, null);
    // The run received the fixed runner with the file code as given.
    const job = contents.find(text => text.includes('def totals()'));
    assert.ok(job && job.includes('Roda um arquivo Python do pipeline ETL'), 'Python runner with the file code');
    assert.ok(contents.some(text => text.includes('def doubled()')));
    const before = contents.length;
    // Without new data, tick doesn't record anything or open run.
    await run(s => pipes.reconcile(s, WS, u.id, c));
    const quiet = await run(s => pipes.getUpdate(s, who, p.id, u.id, c));
    assert.equal(quiet.revision, idle.revision); assert.equal(await run(s => runs.claim(s, worker, c)), null);

    // New input: totals and those who read it reputate on the new version; the event says why.
    const second = await load('load-2');
    assert.notEqual(second.snapshotId, first.snapshotId);
    await run(s => pipes.reconcile(s, WS, u.id, c));
    const woke = await run(s => pipes.getUpdate(s, who, p.id, u.id, c));
    assert.deepEqual(woke.nodes.map(n => n.state), ['pending', 'pending']);
    const events = unwrap(await run(s => pipes.events(s, who, p.id, {}, c)));
    assert.deepEqual(events.items.filter(e => e.updateId === u.id && e.strategy === 'new_data').map(e => e.node).sort(), ['doubled', 'totals']);
    const again = await settle(u.id, p.id, x => x.nodes.every(n => n.state === 'completed'));
    assert.equal(again.state, 'running');
    assert.ok(contents.length >= before + 2, 'two new runs');
    assert.ok(again.nodes.every((n, index) => n.snapshot && n.snapshot.snapshotId !== idle.nodes[index]!.snapshot!.snapshotId), 'new published tables');
    // The frozen definition does not change; the new version read is in input_snapshots.
    const row = (await run(s => s.query<{ definition: { sources: Array<{ inputs: Array<{ snapshot: { snapshotId: string } }> }> }; input_snapshots: Record<string, { snapshotId: string }> }>('SELECT definition, input_snapshots FROM transformacao.declarative_updates WHERE update_id=$1', [u.id]))).rows[0]!;
    assert.equal(row.definition.sources[0]!.inputs[0]!.snapshot.snapshotId, first.snapshotId);
    assert.equal(row.input_snapshots['totals/orders']!.snapshotId, second.snapshotId);

    // Editing with running continuum is 409; Stop from those who cannot is 404; Stop from the owner closes as cancelled.
    await assert.rejects(run(s => pipes.edit(s, who, p.id, definition, p.revision, 'edit', c)), refused(409));
    await assert.rejects(run(s => pipes.stop(s, bia, p.id, u.id, again.revision, 'bia-stop', c)), refused(404));
    const stopping = await run(s => pipes.stop(s, who, p.id, u.id, again.revision, 'stop', c));
    assert.equal(stopping.state, 'stopping');
    await run(s => pipes.reconcile(s, WS, u.id, c));
    const stopped = await run(s => pipes.getUpdate(s, who, p.id, u.id, c));
    assert.equal(stopped.state, 'canceled'); assert.ok(stopped.finishedAt);
    // After the stop, new data doesn't wake up anything else.
    await load('load-3');
    await run(s => pipes.reconcile(s, WS, u.id, c));
    assert.equal((await run(s => pipes.getUpdate(s, who, p.id, u.id, c))).state, 'canceled');

    // The same Python file in a pipeline triggered ends at the end of the update.
    const once = await run(s => pipes.create(s, who, { ...definition, mode: 'triggered', name: 'Totais uma vez', sources: [py('totals_once', totals.replace('def totals', 'def totals_once'))] }, 'once', c));
    const single = await run(s => pipes.start(s, who, once.id, { fullRefresh: true }, once.revision, 'once', c));
    const finished = await settle(single.id, once.id, x => x.state !== 'running');
    assert.equal(finished.state, 'completed', finished.failureMessage ?? '');
  } finally { await db.drop(); }
});
