// PostgreSQL and real services; only physical publication and execution of workers are doubles.
// Physical evidence SQL/Parquet is in test/docker/declarative.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, unwrap } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { grantMembership, revokeMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { Refusal } from '@datacube/contracts-ts';
import type { DeclarativePipelineRequest, LogicalSchema } from '@datacube/contracts-ts';
import { createRunsService, executionIdentity } from '@datacube/runs';
import { adminContext, seedPythonEngine, testBudget } from '@datacube/runs/testing';
import { identityOf, must } from '../../../runs/test/pg/world.ts';
import { createPipelinesService } from '../../src/index.ts';
const A = 'tenant-a', WS = 'ws-1', c = { requestId: 'dat77-proof' }, D = `sha256:${'1'.repeat(64)}`;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'n', type: 'integer', nullable: false }] };
test('CRUD, DAG, full/incremental, receipts, stop, politics, RLS and scanner restricted', async () => {
  const db = await createTestDb();
  try {
    const app = db.openApp(2), who = identityOf(A, 'ana'), other = identityOf(A, 'bia', { groups: [] });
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
    const service = createPipelinesService({ catalog, runs, policy });
    const pipes = service.declarative;
    const run = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) => app.withTenant(A, fn);
    const runtime = await run(async s => {
      await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      for (const kind of ['pipeline', 'runtime', 'dataset', 'schema', 'catalog', 'run', 'compute_pool']) await publishPolicy(s, admin, { workspaceId: WS, policyId: `allow-${kind}`, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'replace_snapshot'], allowedColumns: ['n'] });
      await catalog.ensureDefaultNamespaces(s, WS, { principal: who.principal, requestId: c.requestId });
      return (await seedPythonEngine(s, admin, WS)).runtime;
    });
    const definition: DeclarativePipelineRequest = { name: 'Declarativo', catalog: 'workspace', schema: 'default', mode: 'triggered', dialect: 'sqlite', runtime, budget: testBudget, sources: [
      { name: 'first', sql: 'SELECT 1 AS n', dependsOn: [], inputs: [], outputSchema: schema },
      { name: 'second', sql: 'SELECT n + 1 AS n FROM first', dependsOn: ['first'], inputs: [], outputSchema: schema },
    ] };
    const p = await run(s => pipes.create(s, who, definition, 'create', c));
    assert.deepEqual(await run(s => pipes.create(s, who, definition, 'create', c)), p);
    await assert.rejects(run(s => pipes.create(s, who, { ...definition, name: 'different' }, 'create', c)), (e: unknown) => e instanceof Refusal && e.code === 'idempotency_conflict');
    await assert.rejects(run(s => pipes.get(s, other, p.id, c)), (e: unknown) => e instanceof Refusal && e.status === 404);
    await assert.rejects(run(s => pipes.edit(s, who, p.id, definition, 999, 'stale', c)), (e: unknown) => e instanceof Refusal && e.code === 'revision_conflict');
    const u = await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'start', {...c,computePoolId:'pool-default'}));
    assert.equal((await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'start', {...c,computePoolId:'pool-default'}))).id, u.id);
    await assert.rejects(run(s => pipes.start(s,who,p.id,{fullRefresh:true},p.revision,'start',{...c,computePoolId:'other'})), (e:unknown)=>e instanceof Refusal && e.code==='idempotency_conflict');
    assert.equal(await run(s=>pipes.cancelCoordinatedExecution(s,WS,u.id,{subjectId:'bia',subjectKind:'human'},c)),null);
    const tick = (id: string) => run(s => pipes.reconcile(s, WS, id, c));
    const complete = async (id: string, pipelineId = p.id) => {
      for (let n = 0; n < 8; n++) {
        await tick(id);
        const claim = await run(s => runs.claim(s, { subjectId: 'dispatcher', workerId: 'proof' }, c));
        if (claim) {
          await run(s => runs.heartbeat(s, { subjectId: 'dispatcher', workerId: 'proof' }, WS, claim.run.ref.id, claim.attempt.lease));
          await run(s => pipes.observeResult(s, WS, claim.run.ref.id, claim.attempt.id, { rowsWritten: 1 }));
          const output = claim.spec.outputs[0]!;
          await run(s => runs.commit(s, { subjectId: 'dispatcher', workerId: 'proof' }, WS, claim.run.ref.id, { dataset: output.resource, expectedSnapshotId: output.expectedSnapshot, newSnapshotId: `snap-${claim.attempt.id}`, metadataDigest: D, runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: D }, { ...c, key: `commit-${claim.attempt.id}` }));
          // Late consolidation does not admit the next knot, but finalizes the last.
          await run(s=>pipes.reconcile(s,WS,id,c,false));
        }
        const current = await run(s => pipes.getUpdate(s, who, pipelineId, id, c));
        if (current.state !== 'running') return current;
      }
      assert.fail('DAG não terminou');
    };
    const done = await complete(u.id); assert.equal(done.state, 'completed', done.failureCode ?? '');
    const listing=service.listingSources.find(source=>source.kind==='declarative-update')!;
    const listed=await run(s=>listing.get(s,who,u.id,c));
    assert.ok(listed&&'type' in listed);assert.equal(listed.state,'succeeded');assert.equal(listed.name,'Declarativo');assert.equal(listed.runAs,'ana');assert.equal(listed.finishedAt,done.finishedAt);
    assert.equal(await run(s=>listing.get(s,other,u.id,c)),null);
    assert.ok(done.nodes.every(n => n.snapshot && n.rowsWritten === 1 && n.durationMs !== null));
    const tables = unwrap(await run(s => catalog.listTables(s, who, 'workspace', 'default', {}, c))); assert.equal(tables.items.length, 2);
    const second = await run(s => pipes.start(s, who, p.id, { fullRefresh: false }, p.revision, 'incremental', c));
    const skipped = await complete(second.id); assert.ok(skipped.nodes.every(n => n.state === 'skipped' && n.runId === null));
    const third = await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'refresh', c));
    const refreshed = await complete(third.id); assert.equal(refreshed.nodes.every(n => n.state === 'completed'), true);
    const consumerDef: DeclarativePipelineRequest = { ...definition, name: 'Consumidor', sources: [{ name: 'consumer', sql: 'SELECT n FROM source', dependsOn: [], outputSchema: schema, inputs: [{ alias: 'source', snapshot: refreshed.nodes[0]!.snapshot!, followLatest: true }] }] };
    const consumer = await run(s => pipes.create(s, who, consumerDef, 'consumer', c));
    const consume1 = await run(s => pipes.start(s, who, consumer.id, { fullRefresh: false }, consumer.revision, 'consume1', c));
    assert.equal((await complete(consume1.id, consumer.id)).state, 'completed');
    const refreshAgain = await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'refresh-new-source', c));
    const newer = await complete(refreshAgain.id);
    const consume2 = await run(s => pipes.start(s, who, consumer.id, { fullRefresh: false }, consumer.revision, 'consume2', c));
    const consumed = await complete(consume2.id, consumer.id); assert.equal(consumed.nodes[0]!.state, 'completed');
    const stored = (await run(s => s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1', [consumed.nodes[0]!.runId]))).rows[0]!.spec;
    assert.equal(stored.inputs[0].snapshotId, newer.nodes[0]!.snapshot!.snapshotId);
    assert.notEqual(stored.inputs[0].snapshotId, refreshed.nodes[0]!.snapshot!.snapshotId);
    // Admin authorized on the pipeline and in runs can see someone else's update.
    const manager = identityOf(A, 'manager', { groups: ['managers'] });
    await run(async s => { for (const kind of ['pipeline', 'run']) await publishPolicy(s, admin, { workspaceId: WS, policyId: `manager-${kind}`, subject: { kind: 'group', id: 'managers' }, resource: { kind }, operations: ['read', 'execute', 'cancel'] }); });
    assert.equal((await run(s => pipes.getUpdate(s, manager, p.id, u.id, c))).id, u.id);
    assert.ok((await run(s => pipes.updates(s, manager, p.id, {}, c))).items.length);
    const events = await run(s => pipes.events(s, who, p.id, { limit: 1 }, c)); assert.equal(events.items.length, 1); assert.ok(events.nextCursor);
    await assert.rejects(run(s => pipes.events(s, other, p.id, { limit: 1, cursor: events.nextCursor! }, c)), (e: unknown) => e instanceof Refusal && e.status === 404);
    assert.equal((await run(s => pipes.graph(s, who, p.id, u.id, c))).nodes[1]!.dependsOn[0], 'first');
    const fourth = await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'stop-me', c));
    await tick(fourth.id);
    const current = await run(s => pipes.getUpdate(s, who, p.id, fourth.id, c));
    await run(s => pipes.stop(s, who, p.id, fourth.id, current.revision, 'stop', c));
    await tick(fourth.id); await tick(fourth.id);
    assert.equal((await run(s => pipes.getUpdate(s, who, p.id, fourth.id, c))).state, 'canceled');
    assert.equal((await app.withTenant('tenant-b', s => s.query('SELECT * FROM transformacao.declarative_updates'))).rowCount, 0);
    const system = new pg.Pool({ connectionString: db.systemUrl, max: 1 });
    try { assert.ok((await system.query('SELECT tenant_id,workspace_id,update_id,state FROM transformacao.declarative_updates')).rowCount); await assert.rejects(system.query('SELECT principal FROM transformacao.declarative_updates'), (e: unknown) => (e as { code: string }).code === '42501'); } finally { await system.end(); }
    const forced = await db.admin.query("SELECT relname,relforcerowsecurity FROM pg_class WHERE relname IN ('declarative_pipelines','declarative_updates')"); assert.ok(forced.rows.every(r => r.relforcerowsecurity));
    const fifth = await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'revoked', c));
    await tick(fifth.id);
    const child=(await run(s=>pipes.getUpdate(s,who,p.id,fifth.id,c))).nodes[0]!.runId;
    assert.ok(child);
    await run(s => revokeMembership(s, admin, { workspaceId: WS, subjectId: 'ana' }));
    await tick(fifth.id);
    assert.equal((await run(s => s.query('SELECT state FROM transformacao.declarative_updates WHERE update_id=$1', [fifth.id]))).rows[0]!.state, 'failed');
    assert.equal((await run(s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[child]))).rows[0]!.state,'canceled');
    await run(s => grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] }));
    await run(s => pipes.remove(s, who, p.id, p.revision, 'delete', c));
    await run(s => pipes.remove(s, who, p.id, p.revision, 'delete', c));
    await assert.rejects(run(s => pipes.remove(s, identityOf(A, 'ana', { groups: [] }), p.id, p.revision, 'delete', c)), (e: unknown) => e instanceof Refusal && e.status === 404);
    assert.equal(unwrap(await run(s => catalog.listTables(s, who, 'workspace', 'default', {}, c))).items.length, 3);
  } finally { await db.drop(); }
});
