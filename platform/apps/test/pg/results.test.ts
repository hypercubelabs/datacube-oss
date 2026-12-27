import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { publishPolicy } from '@datacube/policy';
import { Denied, unwrap } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import type { AppDraftRequest, SnapshotCommit } from '@datacube/contracts-ts';
import { createOntologyService } from '@datacube/ontology';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { createAppsService } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema, worker } from '../../../queries/test/pg/world.ts';

test('query save turns reader run; result paged, bond, revocation and expiration checked', async () => {
  const w = await buildWorld();
  try {
    const orders = await w.dataset(A, 'AppPedidos', ordersSchema);
    await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'apps-read-write', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] }));
    const ana = identityOf(A, 'ana'); const bia = identityOf(A, 'bia');
    const saved = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'app-regions', sql: `SELECT region FROM "${orders.id}"`, dialect: 'duckdb', parameters: null, datasets: [{ ...orders.snapshot.resource, version: 'current' }] }, 'save', ctx)));
    const ontology = createOntologyService({ cursorKey: Buffer.alloc(32, 3), catalog: w.catalog, policy: { versionKey: w.policyKey } });
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const body: AppDraftRequest = { kind: 'dashboard', title: 'Painel', widgets: [{ id: 'sql', title: 'Regiões', kind: 'saved_query_result', query: saved.ref }] };
    const created = unwrap(await w.app.withTenant(A, s => apps.create(s, ana, body, 'create-app', ctx)));
    const id = created.application.ref.id;
    const published = unwrap(await w.app.withTenant(A, s => apps.publish(s, ana, id, 1, 'publish', ctx)));
    const runRequest = { version: 'published', parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2, outputBytes: 65536 } };
    const started = unwrap(await w.app.withTenant(A, s => apps.runWidget(s, ana, id, 'sql', runRequest, published.application.revision, 'run-app', ctx)));
    await w.app.withTenant(A, async s => unwrap(await apps.publish(s, ana, id, 2, 'publish-v2', ctx)));
    const repeat = unwrap(await w.app.withTenant(A, s => apps.runWidget(s, ana, id, 'sql', runRequest, published.application.revision, 'run-app', ctx)));
    assert.equal(started.run.ref.id, repeat.run.ref.id);
    assert.equal(repeat.application.version, 'v1');
    const claim = (await w.runs.claim(A, worker))!;
    assert.equal(claim.run.ref.id, started.run.ref.id);
    assert.equal(claim.spec.principal.subjectId, 'ana');
    await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, started.run.ref.id, claim.attempt.lease));
    // Focus Harness: Synthetic attachment enters the public commit publisher without executing worker/motor in PC.
    const attachment = { columns: [{ name: 'region', type: 'string', nullable: false }], rows: [['BR'], ['AR'], ['CL']] };
    const hash = digest(attachment);
    const commit: SnapshotCommit = { dataset: { ...started.run.ref, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: hash, runId: started.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: 'commit-app', validatedOutputDigest: hash };
    await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, started.run.ref.id, commit, { key: 'commit-app', requestId: 'commit-app', attachment }));
    const request = { version: 'v1', resultId: started.run.ref.id, cursor: null, limit: 2 };
    const first = unwrap(await w.app.withTenant(A, s => apps.readWidget(s, ana, id, 'sql', request, ctx)));
    assert.ok(first.kind === 'saved_query_result'); assert.equal(first.items.length, 2); assert.ok(first.nextCursor); assert.ok(!('page' in first));
    const second = unwrap(await w.app.withTenant(A, s => apps.readWidget(s, ana, id, 'sql', { ...request, cursor: first.nextCursor }, ctx)));
    assert.ok(second.kind === 'saved_query_result'); assert.equal(second.items.length, 1); assert.equal(second.nextCursor, null);
    assert.ok(await w.app.withTenant(A, s => apps.readWidget(s, bia, id, 'sql', request, ctx)) instanceof Denied);
    assert.ok(await w.app.withTenant(A, s => apps.readWidget(s, ana, id, 'sql', { ...request, resultId: 'foreign-run' }, ctx)) instanceof Denied);
    // Draft cannot adopt the run of a publication, even if the consultation is the same.
    assert.ok(await w.app.withTenant(A, s => apps.readWidget(s, ana, id, 'sql', { ...request, version: 'draft' }, ctx)) instanceof Denied);
    assert.ok(await w.app.withTenant(A, s => apps.readWidget(s, ana, id, 'sql', { ...request, version: 'published' }, ctx)) instanceof Denied);
    // Two real transactions: the edition awaits the draft run selection/admission.
    let entered!: () => void; let release!: () => void;
    const atQuery = new Promise<void>(resolve => { entered = resolve; });
    const continueQuery = new Promise<void>(resolve => { release = resolve; });
    const paused = createAppsService({ catalog: w.catalog, ontology, policy: { versionKey: w.policyKey }, queries: { ...w.queries, async get(...args) { entered(); await continueQuery; return w.queries.get(...args); } } });
    const concurrentRun = w.app.withTenant(A, s => paused.runWidget(s, ana, id, 'sql', { ...runRequest, version: 'draft' }, 3, 'concurrent-run', ctx));
    await atQuery;
    const edit = w.app.withTenant(A, s => apps.edit(s, ana, id, { ...body, title: 'Edit concorrente' }, 3, 'concurrent-edit', ctx));
    try {
      let blocked = false;
      for (let i = 0; i < 50; i++) {
        const locks = await w.runs.testDb.admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
        if (locks.rows[0]!.n > 0) { blocked = true; break; }
        await delay(10);
      }
      assert.ok(blocked, 'the editing must wait for the lock of the document');
    } finally { release(); }
    unwrap(await concurrentRun); const changed = unwrap(await edit); assert.equal(changed.application.revision, 4);
    const afterDraftEdit = unwrap(await w.app.withTenant(A, s => paused.runWidget(s, ana, id, 'sql', { ...runRequest, version: 'draft' }, 3, 'concurrent-run', ctx)));
    assert.equal(afterDraftEdit.application.version, 'draft');
    w.clock.current = new Date(w.clock.current.getTime() + 86_400_000);
    assert.ok(await w.app.withTenant(A, s => apps.readWidget(s, ana, id, 'sql', request, ctx)) instanceof Denied);
    w.clock.current = new Date(w.clock.current.getTime() - 86_400_000);
    await w.allow(A, [{ id: orders.id, columns: ['id'] }], 'others');
    const revoked = await w.app.withTenant(A, s => apps.readWidget(s, ana, id, 'sql', request, ctx));
    assert.ok(revoked instanceof Denied); assert.equal(revoked.refusal.code, 'policy_revoked');
  } finally { await w.close(); }
});

test('NOME query widget runs with empty or missing inputs: server uses current snapshot of declared datasets', async () => {
  const w = await buildWorld();
  try {
    const orders = await w.dataset(A, 'AppPedidosNome', ordersSchema);
    await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'apps-read-write-nome', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] }));
    const ana = identityOf(A, 'ana');
    await w.app.withTenant(A, async s => {
      await w.catalog.ensureDefaultNamespaces(s, WS, { principal: ana.principal, requestId: 'ns' });
      await w.catalog.registerTable(s, WS, { catalog: 'workspace', schema: 'default', table: 'app_pedidos_nome', datasetId: orders.id, createdBy: 'ana', now: new Date() });
    });
    const saved = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'app-por-nome', sql: 'SELECT region FROM workspace.default.app_pedidos_nome', dialect: 'duckdb', parameters: null }, 'save-nome', ctx)));
    assert.deepEqual(saved.datasets.map(dataset => dataset.id), [orders.id]);
    const ontology = createOntologyService({ cursorKey: Buffer.alloc(32, 3), catalog: w.catalog, policy: { versionKey: w.policyKey } });
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const body: AppDraftRequest = { kind: 'dashboard', title: 'Painel por nome', widgets: [{ id: 'sql', title: 'Regiões', kind: 'saved_query_result', query: saved.ref }] };
    const id = unwrap(await w.app.withTenant(A, s => apps.create(s, ana, body, 'create-nome', ctx))).application.ref.id;
    const published = unwrap(await w.app.withTenant(A, s => apps.publish(s, ana, id, 1, 'publish-nome', ctx)));
    const budget = { ...testBudget, memoryBytes: 256 * 1024 ** 2, outputBytes: 65536 };
    const empty = unwrap(await w.app.withTenant(A, s => apps.runWidget(s, ana, id, 'sql', { version: 'published', parameters: {}, inputs: [], budget }, published.application.revision, 'run-vazio', ctx)));
    // The queue unties equal timestamps by UUID; advance the clock to prove which admission came first.
    w.clock.current = new Date(w.clock.current.getTime() + 1);
    const absent = unwrap(await w.app.withTenant(A, s => apps.runWidget(s, ana, id, 'sql', { version: 'published', parameters: {}, budget } as never, published.application.revision, 'run-ausente', ctx)));
    for (const started of [empty, absent]) {
      const spec = (await w.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [started.run.ref.id]))).rows[0]!.spec as { inputs: Array<{ snapshotId: string }> };
      assert.deepEqual(spec.inputs.map(input => input.snapshotId), [orders.snapshot.snapshotId]);
    }
    // The result is read by the same path as the widget (run of the person himself).
    const claim = (await w.runs.claim(A, worker))!;
    assert.equal(claim.run.ref.id, empty.run.ref.id);
  } finally { await w.close(); }
});
