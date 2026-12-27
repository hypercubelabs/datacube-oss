// DAT-278 (JOB-17/18/21): Dry run valid without saving; Run file and table selection update only the tables chosen.
// PostgreSQL and real services; only physical publication and worker are stunts (as in declarative.test.ts).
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

test('Dry run, Run file and table selection: scope of update, dependencies and permission', async () => {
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
    // Dry run before first execution: validate SQL and permissions, do not create table or record.
    const dry = await run(s => pipes.start(s, who, p.id, { fullRefresh: false, validateOnly: true }, p.revision, 'dry', c));
    assert.equal(dry.state, 'completed'); assert.equal(dry.validateOnly, true); assert.ok(dry.finishedAt);
    assert.deepEqual(dry.nodes.map(n => [n.name, n.state, n.datasetId, n.runId]), [['first', 'completed', null, null], ['second', 'completed', null, null]]);
    assert.equal(unwrap(await run(s => catalog.listTables(s, who, 'workspace', 'default', {}, c))).items.length, 0, 'dry run does not create table');
    const events = await run(s => pipes.events(s, who, p.id, {}, c));
    assert.equal(events.items.filter(e => e.updateId === dry.id && e.strategy === 'validate').length, 2);
    // Permission denied: no access to the pipeline, no Dry Run.
    await assert.rejects(run(s => pipes.start(s, other, p.id, { fullRefresh: false, validateOnly: true }, p.revision, 'dry-other', c)), (e: unknown) => e instanceof Refusal && e.status === 404);
    await assert.rejects(run(s => pipes.start(s, who, p.id, { fullRefresh: true, validateOnly: true }, p.revision, 'dry-full', c)), (e: unknown) => e instanceof Refusal && e.status === 400);
    await assert.rejects(run(s => pipes.start(s, who, p.id, { fullRefresh: false, refreshSelection: ['missing'] }, p.revision, 'sel-missing', c)), (e: unknown) => e instanceof Refusal && e.status === 400);
    // The chosen table reads another table that was never calculated: the selection needs to include it.
    await assert.rejects(run(s => pipes.start(s, who, p.id, { fullRefresh: false, refreshSelection: ['second'] }, p.revision, 'sel-early', c)), (e: unknown) => e instanceof Refusal && e.status === 409 && /Select first too/.test(JSON.stringify(e.extras)));
    const full = await complete((await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'full', c))).id);
    assert.equal(full.state, 'completed', full.failureCode ?? '');
    // Run file / table selection: only second wheel (full refresh), reading the published version of first.
    const chosen = await run(s => pipes.start(s, who, p.id, { fullRefresh: true, refreshSelection: ['second'] }, p.revision, 'sel-second', c));
    assert.deepEqual(chosen.refreshSelection, ['second']);
    const first = chosen.nodes.find(n => n.name === 'first')!;
    assert.equal(first.state, 'skipped'); assert.deepEqual(first.snapshot, full.nodes.find(n => n.name === 'first')!.snapshot);
    const after = await complete(chosen.id);
    assert.equal(after.state, 'completed', after.failureCode ?? '');
    assert.equal(after.nodes.find(n => n.name === 'second')!.state, 'completed'); assert.notEqual(after.nodes.find(n => n.name === 'second')!.runId, null);
    assert.equal(after.nodes.find(n => n.name === 'first')!.runId, null);
    const log = (await run(s => pipes.events(s, who, p.id, {}, c))).items.filter(e => e.updateId === chosen.id);
    assert.ok(log.some(e => e.node === 'first' && e.strategy === 'not_selected'));
    // JOB-22: Pipeline compute. Pool missing or unrunning is refused when saving; the chosen one is valid for updates.
    const current = await run(s => pipes.get(s, who, p.id, c));
    await assert.rejects(run(s => pipes.edit(s, who, p.id, { ...definition, compute: { kind: 'pool', poolId: 'pool-nenhum' } }, current.revision, 'compute-missing', c)), (e: unknown) => e instanceof Refusal && e.status === 404);
    const pooled = (await run(s => pipes.edit(s, who, p.id, { ...definition, compute: { kind: 'pool', poolId: 'pool-default' } }, current.revision, 'compute-pool', c)))!;
    assert.deepEqual(pooled.definition.compute, { kind: 'pool', poolId: 'pool-default' });
    const onPool = await run(s => pipes.start(s, who, p.id, { fullRefresh: false, validateOnly: true }, pooled.revision, 'dry-pool', c));
    assert.equal((await run(s => s.query('SELECT compute_pool_id FROM transformacao.declarative_updates WHERE update_id=$1', [onPool.id]))).rows[0]!.compute_pool_id, 'pool-default');
    // RLS: Another tenant does not read the new columns.
    assert.equal((await app.withTenant('tenant-b', s => s.query('SELECT count(*)::int n FROM transformacao.declarative_updates WHERE validate_only'))).rows[0]!.n, 0);
  } finally { await db.drop(); }
});
