// Dataset projection -> objects: idempotence (repeated does not duplicate), watermark and freshness, restrict/unlink/tombstone removal, isolated faults
// and what survives the reprojection (operational property) or is recomputed (derived).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createOntologyService, Denied, ProjectionError, unwrap } from '../../src/index.ts';
import { fixtureRows, fixtureSchemas, fixtureTypes } from '../../src/fixture.ts';
import type { FixtureDataset } from '../../src/fixture.ts';
import { emitSnapshotCommitted } from '../../src/testing.ts';
import { A, WS, buildWorld, ctx, datasetIdOf, day, dec, human, int, modeler, str } from './world.ts';
import type { World } from './world.ts';
import { seedAccess } from './access.ts';
import { Refusal } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import { lockJoinWorkspace } from '../../src/projection.ts';

interface Harness {
  w: World;
  rows: Record<FixtureDataset, TypedValue[][]>;
  /** Commence the next snapshot of the dataset (s2, s3...) with given lines and emits the event. */
  next(name: FixtureDataset, rows: TypedValue[][], options?: { emit?: boolean }): Promise<string>;
  sql(text: string, values?: unknown[]): Promise<Array<Record<string, any>>>;
  objects(typeId: string): Promise<Array<{ object_id: string; revision: number; lifecycle: string; properties: Record<string, any> }>>;
}

async function boot(): Promise<Harness> {
  const w = await buildWorld();
  await w.seedDatasets(A);
  await w.seedTypes(A);
  await w.project(A);
  await seedAccess(w, A);
  const counters = new Map<FixtureDataset, number>();
  return {
    w,
    rows: fixtureRows(),
    async next(name, rows, options = {}) {
      const n = (counters.get(name) ?? 1) + 1;
      counters.set(name, n);
      await w.commit(A, datasetIdOf(A, name), { expected: `s${n - 1}`, next: `s${n}`, rows, schema: fixtureSchemas[name], digestChar: String(n + 2), emit: options.emit ?? true });
      return `s${n}`;
    },
    sql: async (text, values = []) => (await w.testDb.admin.query(text, values)).rows,
    objects: async typeId => (await w.testDb.admin.query('SELECT object_id, revision, lifecycle, properties FROM ontologia.objects WHERE tenant_id = $1 AND type_id = $2 ORDER BY object_id', [A, typeId])).rows,
  };
}

async function scenario(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await boot();
  try {
    await fn(h);
  } finally {
    await h.w.close();
  }
}

const value = (properties: Record<string, any>, name: string): unknown => properties[name]?.value;
const typeRef = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'object-type', id, version: 'v1' });
const orderRow = (id: string, customer: string, supplier: string, status: string, amount: string, region: string, promised: string): TypedValue[] => [str(id), str(customer), str(supplier), str(status), dec(amount), str(region), day('2026-09-01'), day(promised)];

test('projects fixture: objects, relationships, runs with watermark and index; derivatives are born null and freshness is fresh', async () => scenario(async h => {
  assert.deepEqual((await h.sql('SELECT type_id, count(*)::int AS n FROM ontologia.objects GROUP BY 1 ORDER BY 1')).map(row => [row.type_id, row.n]), [['customer', 4], ['delivery', 5], ['order', 8], ['supplier', 2]]);
  assert.deepEqual((await h.sql('SELECT relation_type, count(*)::int AS n FROM ontologia.relations WHERE NOT tombstone GROUP BY 1 ORDER BY 1')).map(row => [row.relation_type, row.n]), [['customerId', 8], ['orderId', 5], ['supplierId', 8]]);
  const runs = await h.sql("SELECT type_id, outcome, rows_read, created, updated, unchanged, removed, blocked, event_id IS NOT NULL AS from_event FROM ontologia.projection_runs ORDER BY type_id");
  assert.deepEqual(runs.map(row => [row.type_id, row.outcome, row.rows_read, row.created, row.updated, row.unchanged, row.removed, row.blocked, row.from_event]), [
    ['customer', 'projected', 4, 4, 0, 0, 0, 0, true], ['delivery', 'projected', 5, 5, 0, 0, 0, 0, true], ['order', 'projected', 8, 8, 0, 0, 0, 0, true], ['supplier', 'projected', 2, 2, 0, 0, 0, 0, true],
  ]);
  const delivery = (await h.objects('delivery'))[0]!;
  assert.deepEqual([value(delivery.properties, 'operationalDate'), delivery.properties.delayDays, delivery.properties.isLate], [null, { type: 'null', value: null }, { type: 'null', value: null }]);
  assert.deepEqual((await h.objects('order')).map(row => row.revision), Array(8).fill(1));
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM fundacao.search_index WHERE resource_kind = 'object'"))[0]!.n, 19);
  // Watermark = projected snapshot commit moment; fresh freshness.
  const status = await h.w.run(A, s => h.w.ontology.typeStatus(s, WS, 'order'));
  const committed = (await h.sql("SELECT committed_at FROM dados.datasets WHERE dataset_id = $1", [datasetIdOf(A, 'orders')]))[0]!.committed_at as Date;
  assert.deepEqual([status?.state, status?.watermark?.toISOString(), status?.projectedVersion, status?.currentVersion], ['fresh', committed.toISOString(), 1, 1]);
  const version = unwrap(await h.w.run(A, s => h.w.ontology.getTypeVersion(s, modeler(), 'order', 'v1', ctx)));
  assert.equal(version.projection.watermark, committed.toISOString());
  assert.equal(version.projection.source.snapshotId, 's1');
}));

test('repeated projection does not duplicate: event redeliver, request without change, old event and competing projections give the same state', async () => scenario(async h => {
  const before = await h.objects('order');
  const events = await h.sql("SELECT event_id FROM fundacao.outbox WHERE event_type = 'dataset.snapshot_committed' ORDER BY sequence");
  assert.equal(events.length, 4);
  // 1. Nothing pending: every pair (event, type) already has run.
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r1' })), { processed: [], failed: [] });
  // 2. The same event designed again (consumer's retry) is recognized as duplicate and plays nothing.
  const again = await h.w.run(A, s => h.w.ontology.projectType(s, WS, 'order', { requestId: 'r2', eventId: events[2]!.event_id }));
  assert.equal(again.outcome, 'duplicate_event');
  // 3. Explicit request on the same snapshot: unchanged, no new run.
  const runsBefore = (await h.sql('SELECT count(*)::int AS n FROM ontologia.projection_runs'))[0]!.n;
  const explicit = await h.w.run(A, s => h.w.ontology.projectType(s, WS, 'order', { requestId: 'r3' }));
  assert.deepEqual([explicit.outcome, explicit.created, explicit.updated, explicit.removed, explicit.runId], ['unchanged', 0, 0, 0, null]);
  assert.equal((await h.sql('SELECT count(*)::int AS n FROM ontologia.projection_runs'))[0]!.n, runsBefore);
  // 4. A second event for the same snapshot (outbox delivered twice): turns a run "unchanged" and the pair gets consumed.
  const receipt = (await h.sql('SELECT receipt_id, producer_run_id, attempt_id, fencing_token, validated_output_digest, snapshot_id, snapshot_digest, committed_at, lineage_id, idempotency_key FROM dados.datasets WHERE dataset_id = $1', [datasetIdOf(A, 'orders')]))[0]!;
  await h.w.run(A, s => emitSnapshotCommitted(s, { workspaceId: WS, receipt: { id: receipt.receipt_id, runId: receipt.producer_run_id, attemptId: receipt.attempt_id, fencingToken: Number(receipt.fencing_token), outputs: [{ resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetIdOf(A, 'orders'), version: 'v1' }, snapshotId: receipt.snapshot_id, digest: receipt.snapshot_digest }], outputChecksums: [receipt.validated_output_digest], committedAt: receipt.committed_at.toISOString(), lineageEventId: receipt.lineage_id, idempotencyKey: receipt.idempotency_key }, requestId: 'redelivery' }));
  const redelivered = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r4' }));
  assert.deepEqual(redelivered.processed.map(entry => [entry.typeId, entry.outcome]), [['order', 'unchanged']]);
  assert.deepEqual(redelivered.failed, []);
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r5' })), { processed: [], failed: [] });
  // 5. Two simultaneous projections of the same type (two workers): serialized by lock; none duplicates or conflicts.
  const results = await Promise.all([h.w.run(A, s => h.w.ontology.projectType(s, WS, 'order', { requestId: 'c1' })), h.w.run(A, s => h.w.ontology.projectType(s, WS, 'order', { requestId: 'c2' }))]);
  assert.deepEqual(results.map(result => result.outcome), ['unchanged', 'unchanged']);
  // Result: same lines, same revisions, no objects more.
  assert.deepEqual(await h.objects('order'), before);
  assert.equal((await h.sql('SELECT count(*)::int AS n FROM ontologia.objects'))[0]!.n, 19);
  assert.equal((await h.sql('SELECT count(*)::int AS n FROM ontologia.relations'))[0]!.n, 21);
}));

test('New snapshot: only what changed changes revision, the operational survives, the missing becomes tombstone and leaves the index, and the freshness passes by stale', async () => scenario(async h => {
  // Operating writing before reprojection: priority of PED-1003.
  const written = unwrap(await h.w.run(A, s => h.w.ontology.writeOperational(s, human('dan'), 'order:PED-1003', { priority: int(3) }, 1, ctx)));
  assert.equal(written.object.revision, 2);
  const [, , ...rest] = h.rows.orders;
  const changed = orderRow('PED-1001', 'C-001', 'S-01', 'shipped', '1600.00', 'BR', '2026-09-20');
  const added = orderRow('PED-1009', 'C-002', 'S-02', 'open', '10.00', 'BR', '2026-09-30');
  await h.next('orders', [changed, ...rest, added]);
  // Between the commit and the projection the reading says "stale" (and the old snapshot cursor is behind).
  const stale = unwrap(await h.w.run(A, s => h.w.ontology.getObject(s, human('dan'), 'order:PED-1003', ctx)));
  assert.equal(stale.state, 'stale');
  assert.equal((await h.w.run(A, s => h.w.ontology.typeStatus(s, WS, 'order')))?.state, 'stale');
  const summary = await h.w.project(A);
  assert.deepEqual(summary.processed.map(entry => [entry.typeId, entry.outcome]), [['order', 'projected']]);
  const run = (await h.sql("SELECT created, updated, unchanged, removed, blocked, rows_read FROM ontologia.projection_runs WHERE type_id = 'order' ORDER BY finished_at DESC LIMIT 1"))[0]!;
  assert.deepEqual([run.created, run.updated, run.unchanged, run.removed, run.blocked, run.rows_read], [1, 1, 6, 1, 0, 8]);
  const byId = new Map((await h.objects('order')).map(row => [row.object_id, row]));
  assert.deepEqual([byId.get('order:PED-1001')!.revision, value(byId.get('order:PED-1001')!.properties, 'amount'), value(byId.get('order:PED-1001')!.properties, 'status')], [2, '1600.00', 'shipped']);
  assert.deepEqual([byId.get('order:PED-1003')!.revision, value(byId.get('order:PED-1003')!.properties, 'priority')], [2, '3'], 'did not change at source: the revision is that of writing and priority survives');
  assert.deepEqual([byId.get('order:PED-1004')!.revision, byId.get('order:PED-1005')!.revision], [1, 1]);
  assert.deepEqual([byId.get('order:PED-1009')!.revision, byId.get('order:PED-1009')!.lifecycle], [1, 'live']);
  assert.deepEqual([byId.get('order:PED-1002')!.lifecycle, byId.get('order:PED-1002')!.revision], ['tombstone', 2]);
  assert.deepEqual((await h.sql("SELECT resource_id FROM fundacao.search_index WHERE resource_kind = 'object' AND resource_id IN ('order:PED-1002', 'order:PED-1009') ORDER BY 1")).map(row => row.resource_id), ['order:PED-1009']);
  // The object removed: by id turns tombstone record, without properties; outside the query and count.
  const gone = unwrap(await h.w.run(A, s => h.w.ontology.getObject(s, human('dan'), 'order:PED-1002', ctx)));
  assert.deepEqual([gone.state, gone.properties, gone.object.revision], ['tombstone', {}, 2]);
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.countObjects(s, human('dan'), { type: typeRef('order') }, ctx)), { count: 8 });
  // Freshness back, with the new snapshot watermark; the changed object points to the new snapshot.
  const fresh = unwrap(await h.w.run(A, s => h.w.ontology.getObject(s, modeler(), 'order:PED-1001', ctx)));
  assert.deepEqual([fresh.state, fresh.object.sourceSnapshot.snapshotId, fresh.object.sourceSnapshot.resource.version], ['fresh', 's2', 'v2']);
  assert.equal((await h.w.run(A, s => h.w.ontology.typeStatus(s, WS, 'order')))?.state, 'fresh');
  // Object that did not change in origin keeps the snapshot in which it last changed (the equal reprojection does not rewrite anything).
  assert.equal(unwrap(await h.w.run(A, s => h.w.ontology.getObject(s, modeler(), 'order:PED-1005', ctx))).object.sourceSnapshot.snapshotId, 's1');
}));

test('derivative is recomputed by the projection on the surviving operational; operational writing recalculates the derivative at the time of the operation.', async () => scenario(async h => {
  const receipt = unwrap(await h.w.run(A, s => h.w.ontology.writeOperational(s, human('dan'), 'delivery:ENT-01', { operationalDate: day('2026-09-22') }, 1, ctx)));
  assert.deepEqual(receipt.changed, ['operationalDate'], 'dan only knows operationalDate: the reputable derivatives are not named for it');
  let delivery = (await h.objects('delivery')).find(row => row.object_id === 'delivery:ENT-01')!;
  assert.deepEqual([value(delivery.properties, 'delayDays'), value(delivery.properties, 'isLate')], ['2', true]);
  // The origin changes the promised date: the derivative follows, the operational date is.
  const deliveries = h.rows.deliveries.map(row => (row[0] as { value: string }).value === 'ENT-01' ? [row[0]!, row[1]!, row[2]!, day('2026-09-21')] : row);
  await h.next('deliveries', deliveries);
  await h.w.project(A);
  delivery = (await h.objects('delivery')).find(row => row.object_id === 'delivery:ENT-01')!;
  assert.deepEqual([value(delivery.properties, 'operationalDate'), value(delivery.properties, 'promisedDate'), value(delivery.properties, 'delayDays'), value(delivery.properties, 'isLate'), delivery.revision], ['2026-09-22', '2026-09-21', '1', true, 3]);
}));

test('restricted removal: the Customer that disappeared from the source is inconsistent while there is Order pointing, and only disappears when the reference comes out', async () => scenario(async h => {
  const [c1, , c3, c4] = h.rows.customers;
  await h.next('customers', [c1!, c3!, c4!]);
  const summary = await h.w.project(A);
  assert.deepEqual(summary.processed.map(entry => [entry.typeId, entry.outcome]), [['customer', 'projected']]);
  const c2 = (await h.objects('customer')).find(row => row.object_id === 'customer:C-002')!;
  assert.deepEqual([c2.lifecycle, c2.revision], ['inconsistent', 2]);
  const run1 = (await h.sql("SELECT removed, blocked FROM ontologia.projection_runs WHERE type_id = 'customer' ORDER BY finished_at DESC LIMIT 1"))[0]!;
  assert.deepEqual([run1.removed, run1.blocked], [0, 1]);
  // It remains legible, marked as inconsistent, with living relationship.
  const seen = unwrap(await h.w.run(A, s => h.w.ontology.getObject(s, modeler(), 'customer:C-002', ctx)));
  assert.equal(seen.state, 'inconsistent');
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM ontologia.relations WHERE target_object_id = 'customer:C-002' AND NOT tombstone"))[0]!.n, 2);
  // The Orders that pointed out leave the origin (PED-1003 and PED-1004 were C-002): the reference goes away and the Customer is finally removed.
  const orders = h.rows.orders.filter(row => !['PED-1003', 'PED-1004'].includes((row[0] as { value: string }).value));
  await h.next('orders', orders);
  await h.w.project(A);
  const after = (await h.objects('customer')).find(row => row.object_id === 'customer:C-002')!;
  assert.deepEqual([after.lifecycle, after.revision], ['tombstone', 3]);
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM ontologia.relations WHERE target_object_id = 'customer:C-002' AND NOT tombstone"))[0]!.n, 0);
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM fundacao.search_index WHERE resource_id = 'customer:C-002'"))[0]!.n, 0);
}));

test('unlink removal erases the relationship and preserves Order; tombstone removal guard the relationship as historical and preserves Delivery', async () => scenario(async h => {
  // unlink: S-02 exits; supplierId -> S-02 relations cease to exist (4 Orders had them), the Orders stay.
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM ontologia.relations WHERE target_object_id = 'supplier:S-02'"))[0]!.n, 4);
  await h.next('suppliers', [h.rows.suppliers[0]!]);
  await h.w.project(A);
  assert.equal((await h.objects('supplier')).find(row => row.object_id === 'supplier:S-02')!.lifecycle, 'tombstone');
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM ontologia.relations WHERE target_object_id = 'supplier:S-02'"))[0]!.n, 0);
  assert.equal((await h.objects('order')).filter(row => row.lifecycle === 'live').length, 8);
  // Tombstone: PED-1001 exits; ENT-01's relationship with it is as a historical (tombstone = true) and Delivery continues alive.
  await h.next('orders', h.rows.orders.slice(1));
  await h.w.project(A);
  const relation = (await h.sql("SELECT tombstone, revision FROM ontologia.relations WHERE relation_type = 'orderId' AND target_object_id = 'order:PED-1001'"))[0]!;
  assert.deepEqual([relation.tombstone, relation.revision], [true, 2]);
  assert.equal((await h.objects('delivery')).find(row => row.object_id === 'delivery:ENT-01')!.lifecycle, 'live');
  // When reading sees the historical relationship, it says it's historical.
  const { relationIdOf } = await import('../../src/index.ts');
  const history = unwrap(await h.w.run(A, s => h.w.ontology.getRelation(s, modeler(), relationIdOf('orderId', 'delivery:ENT-01', 'order:PED-1001'), ctx)));
  assert.deepEqual([history.tombstone, history.onDelete, history.relationType], [true, 'tombstone', 'orderId']);
  // The removed object returns to the source: it is revived (revision goes up again) and the relationship ceases to be historical.
  await h.next('orders', h.rows.orders);
  await h.w.project(A);
  const revived = (await h.objects('order')).find(row => row.object_id === 'order:PED-1001')!;
  assert.deepEqual([revived.lifecycle, revived.revision], ['live', 3]);
  assert.equal((await h.sql("SELECT tombstone FROM ontologia.relations WHERE relation_type = 'orderId' AND target_object_id = 'order:PED-1001'"))[0]!.tombstone, false);
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM fundacao.search_index WHERE resource_id = 'order:PED-1001'"))[0]!.n, 1);
}));

test('Repeated key or invalid line in snapshot: type does not change, event gets pending, other types follow and repair is accepted', async () => scenario(async h => {
  const before = await h.objects('customer');
  const duplicate = [...h.rows.customers, h.rows.customers[0]!];
  await h.next('customers', duplicate);
  await h.next('suppliers', [...h.rows.suppliers, [str('S-03'), str('Fornecedor Três'), str('CL'), int(4)]]);
  const summary = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r-dup' }));
  assert.deepEqual(summary.failed.map(entry => [entry.typeId, entry.code]), [['customer', 'duplicate_key']]);
  assert.deepEqual(summary.processed.map(entry => [entry.typeId, entry.outcome]), [['supplier', 'projected']]);
  assert.deepEqual(await h.objects('customer'), before, 'Savepoint has undone everything of the failed type');
  assert.equal((await h.objects('supplier')).length, 3);
  // Repeat now: the type is in retreat (60 s) and leaves the front. After the deadline, back, fail again and nothing changes.
  const later = (seconds: number) => { h.w.clock.current = new Date(h.w.clock.current.getTime() + seconds * 1000); };
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r-dup2' })), { processed: [], failed: [] });
  later(61);
  assert.deepEqual((await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r-dup3' }))).failed.map(entry => entry.code), ['duplicate_key']);
  // Invalid line: null in non-endable column.
  const bad = h.rows.customers.map(row => [...row]);
  bad[1]![1] = { type: 'null', value: null };
  await h.next('customers', bad);
  later(121);
  assert.deepEqual((await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r-bad' }))).failed.map(entry => entry.code), ['invalid_row'], 'the projection part of the current snapshot and the failure is one per type, not one per pending event.');
  // Repair: the good snapshot; pending events are consumed and the state is current snapshot.
  await h.next('customers', h.rows.customers.map(row => (row[0] as { value: string }).value === 'C-004' ? [row[0]!, str('Cliente Delta 2'), ...row.slice(2)] : row));
  later(241);
  const fixed = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r-fix' }));
  assert.deepEqual(fixed.failed, []);
  assert.equal(fixed.processed.length, 3);
  assert.equal(value((await h.objects('customer')).find(row => row.object_id === 'customer:C-004')!.properties, 'name'), 'Cliente Delta 2');
  // Engine itself errors: nonexistent type.
  await assert.rejects(h.w.run(A, s => h.w.ontology.projectType(s, WS, 'inexistente', { requestId: 'x' })), (error: unknown) => error instanceof ProjectionError && error.code === 'unknown_type');
}));

test('deleted dataset: objects disappear at the time (ledger) and projection takes them to tombstone without data served', async () => scenario(async h => {
  const admin = human('admin', A, ['admins']);
  unwrap(await h.w.run(A, s => h.w.catalog.tombstoneAsset(s, admin, datasetIdOf(A, 'orders'), 'user_request', ctx)));
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.countObjects(s, human('dan'), { type: typeRef('order') }, ctx)), { count: 0 });
  assert.ok((await h.w.run(A, s => h.w.ontology.getObject(s, modeler(), 'order:PED-1001', ctx))) instanceof Denied);
  assert.equal((await h.w.run(A, s => h.w.ontology.typeStatus(s, WS, 'order')))?.state, 'stale');
  const results = await h.w.run(A, s => h.w.ontology.projectDataset(s, WS, datasetIdOf(A, 'orders'), { requestId: 'r-del' }));
  assert.deepEqual(results.map(result => [result.typeId, result.outcome, result.removed]), [['order', 'source_deleted', 8]]);
  assert.equal((await h.objects('order')).every(row => row.lifecycle === 'tombstone'), true);
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM fundacao.search_index WHERE resource_kind = 'object' AND resource_id LIKE 'order:%'"))[0]!.n, 0);
  // Deliverys stay (another dataset); the relationship with the removed Order saves the history (tombstone).
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM ontologia.relations WHERE relation_type = 'orderId' AND tombstone"))[0]!.n, 5);
  assert.equal((await h.objects('delivery')).every(row => row.lifecycle === 'live'), true);
}));

test('without snapshot reader the projection refusal (no_reader), the event is pending and the rest of the service works', async () => scenario(async h => {
  // Same frozen clock as the world: The retreat from failure is measured on it, not on the actual clock.
  const noReader = createOntologyService({ cursorKey: h.w.cursorKey, policy: { versionKey: h.w.policyKey }, catalog: h.w.catalog, now: () => h.w.clock.current });
  await h.next('orders', h.rows.orders.slice(1));
  const summary = await h.w.run(A, s => noReader.projectPending(s, { requestId: 'r-nr' }));
  assert.deepEqual(summary, { processed: [], failed: [{ eventId: summary.failed[0]!.eventId, typeId: 'order', code: 'no_reader' }] });
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM ontologia.objects WHERE lifecycle = 'live' AND type_id = 'order'"))[0]!.n, 8);
  assert.deepEqual(await h.w.run(A, s => noReader.countObjects(s, human('dan'), { type: typeRef('order') }, ctx)), { count: 8 });
  // no_reader is a lack of configuration, not a data defect: the indentation does not grow, it stays in 60 seconds however the failure repeats.
  for (const attempt of [2, 3, 4]) {
    h.w.clock.current = new Date(h.w.clock.current.getTime() + 61_000);
    assert.equal((await h.w.run(A, s => noReader.projectPending(s, { requestId: `r-nr-${attempt}` }))).failed.length, 1);
  }
  const failure = (await h.sql("SELECT attempts, last_code, extract(epoch FROM next_attempt_at - last_failed_at)::int AS wait FROM ontologia.projection_failures WHERE type_id = 'order'"))[0]!;
  assert.deepEqual([failure.attempts, failure.last_code, failure.wait], [4, 'no_reader', 60]);
  // The type was in retreat (60 s); after the deadline, the same event, with the reader, is processed.
  assert.equal((await h.w.project(A)).processed.length, 0);
  h.w.clock.current = new Date(h.w.clock.current.getTime() + 61_000);
  assert.equal((await h.w.project(A)).processed.length, 1);
}));

test('new version of the type lets the projection stale until reproject; reproject rewrites the objects in the new version', async () => scenario(async h => {
  const request = { ...(await import('../../src/fixture.ts')).fixtureTypes({ tenantId: A, workspaceId: WS }, { customers: datasetIdOf(A, 'customers'), suppliers: datasetIdOf(A, 'suppliers'), orders: datasetIdOf(A, 'orders'), deliveries: datasetIdOf(A, 'deliveries') }).supplier };
  const extended = { ...request, properties: [...request.properties, { column: { name: 'note', type: 'string' as const, nullable: true }, owner: 'operational' as const, derivation: null }] };
  const v2 = unwrap(await h.w.run(A, s => h.w.ontology.createTypeVersion(s, modeler(), 'supplier', extended, 1, 'k-v2', ctx)));
  assert.equal(v2.ref.version, 'v2');
  assert.deepEqual([(await h.w.run(A, s => h.w.ontology.typeStatus(s, WS, 'supplier')))?.state], ['stale']);
  const result = await h.w.run(A, s => h.w.ontology.projectType(s, WS, 'supplier', { requestId: 'r-v2' }));
  assert.deepEqual([result.outcome, result.updated, result.created], ['projected', 2, 0]);
  const suppliers = await h.objects('supplier');
  assert.deepEqual(suppliers.map(row => [row.revision, row.properties.note]), [[2, { type: 'null', value: null }], [2, { type: 'null', value: null }]]);
  assert.equal((await h.sql("SELECT DISTINCT type_version_no FROM ontologia.objects WHERE type_id = 'supplier'"))[0]!.type_version_no, 2);
  assert.equal((await h.w.run(A, s => h.w.ontology.typeStatus(s, WS, 'supplier')))?.state, 'fresh');
}));

test('inherited operational value that the current column does not accept turns null in reprojection (historical versions that the old rule missed), without overturning the projection', async () => scenario(async h => {
  const request = fixtureTypes({ tenantId: A, workspaceId: WS }, { customers: datasetIdOf(A, 'customers'), suppliers: datasetIdOf(A, 'suppliers'), orders: datasetIdOf(A, 'orders'), deliveries: datasetIdOf(A, 'deliveries') }).supplier;
  const withNote = { ...request, properties: [...request.properties, { column: { name: 'note', type: 'string' as const, nullable: true }, owner: 'operational' as const, derivation: null }] };
  unwrap(await h.w.run(A, s => h.w.ontology.createTypeVersion(s, modeler(), 'supplier', withNote, 1, 'k-note-v2', ctx)));
  assert.equal((await h.w.run(A, s => h.w.ontology.projectType(s, WS, 'supplier', { requestId: 'r-note-v2' }))).outcome, 'projected');
  // An operational value in text stored under v2 (directly recorded: the test policy does not release `note` to anyone).
  await h.sql("UPDATE ontologia.objects SET properties = jsonb_set(properties, '{note}', '{\"type\":\"string\",\"value\":\"antigo\"}'::jsonb) WHERE tenant_id = $1 AND type_id = 'supplier'", [A]);
  assert.deepEqual((await h.objects('supplier')).map(row => value(row.properties, 'note')), ['antigo', 'antigo']);
  // A v3 in which note has passed the whole: createTypeVersion now refuses to exchange, but the history recorded before the rule exists; it enters the table directly.
  await h.sql(
    `INSERT INTO ontologia.object_type_versions (tenant_id, workspace_id, type_id, version_no, definition, definition_digest, source_dataset_id, source_snapshot, strategy, policy_version, created_by)
     SELECT tenant_id, workspace_id, type_id, 3,
            jsonb_set(definition, '{properties}', (SELECT jsonb_agg(CASE WHEN p #>> '{column,name}' = 'note' THEN jsonb_set(p, '{column,type}', '"integer"') ELSE p END) FROM jsonb_array_elements(definition -> 'properties') p)),
            'sha256:' || repeat('e', 64), source_dataset_id, source_snapshot, strategy, policy_version, created_by
       FROM ontologia.object_type_versions WHERE tenant_id = $1 AND type_id = 'supplier' AND version_no = 2`, [A]);
  const result = await h.w.run(A, s => h.w.ontology.projectType(s, WS, 'supplier', { requestId: 'r-note-v3' }));
  assert.deepEqual([result.outcome, result.updated], ['projected', 2]);
  const suppliers = await h.objects('supplier');
  assert.deepEqual(suppliers.map(row => row.properties.note), [{ type: 'null', value: null }, { type: 'null', value: null }]);
  assert.equal((await h.sql("SELECT DISTINCT type_version_no FROM ontologia.objects WHERE type_id = 'supplier'"))[0]!.type_version_no, 3);
  // A value that the column still accepts remains inherited: the supplier keeps what was written, only the incompatible disappears.
  await h.sql("UPDATE ontologia.objects SET properties = jsonb_set(properties, '{note}', '{\"type\":\"integer\",\"value\":\"7\"}'::jsonb) WHERE tenant_id = $1 AND type_id = 'supplier'", [A]);
  await h.next('suppliers', [h.rows.suppliers[0]!.map((cell, index) => index === 3 ? int(4) : cell), h.rows.suppliers[1]!]);
  await h.w.project(A);
  assert.deepEqual((await h.objects('supplier')).map(row => [value(row.properties, 'rating'), value(row.properties, 'note')]), [['4', '7'], ['3', '7']]);
}));

test('the cursor emitted on a snapshot wins when the projection advances (expired); consult an old version of the type measures freshness against the current version', async () => scenario(async h => {
  const body = (extra: Record<string, unknown> = {}) => ({ type: { ...typeRef('order'), version: 'v1' }, filters: [], select: ['orderId'], orderBy: [{ property: 'orderId', direction: 'asc' }], cursor: null, limit: 3, ...extra });
  const first = unwrap(await h.w.run(A, s => h.w.ontology.queryObjects(s, modeler(), body(), ctx)));
  const cursor = first.page.nextCursor!;
  assert.ok(cursor);
  assert.equal(unwrap(await h.w.run(A, s => h.w.ontology.queryObjects(s, modeler(), body({ cursor }), ctx))).items.length, 3);
  await h.next('orders', h.rows.orders.slice(0, 7));
  await h.w.project(A);
  const refusal = await h.w.run(A, s => h.w.ontology.queryObjects(s, modeler(), body({ cursor }), ctx)).then(() => null, error => error);
  assert.deepEqual([refusal.status, refusal.details], [400, [{ field: 'cursor', reason: 'expired' }]]);
  // A new query starts from scratch and already sees the new snapshot.
  assert.equal(unwrap(await h.w.run(A, s => h.w.ontology.queryObjects(s, modeler(), body({ limit: 100 }), ctx))).items.length, 7);
  // New version of the type: the query attached to v1 continues to be valid, but the freshness is the current type (stole until redesign).
  const request = fixtureTypes({ tenantId: A, workspaceId: WS }, { customers: datasetIdOf(A, 'customers'), suppliers: datasetIdOf(A, 'suppliers'), orders: datasetIdOf(A, 'orders'), deliveries: datasetIdOf(A, 'deliveries') }).order;
  unwrap(await h.w.run(A, s => h.w.ontology.createTypeVersion(s, modeler(), 'order', { ...request, properties: [...request.properties, { column: { name: 'note', type: 'string', nullable: true }, owner: 'operational', derivation: null }] }, 1, 'k-order-v2', ctx)));
  const stale = unwrap(await h.w.run(A, s => h.w.ontology.queryObjects(s, modeler(), body({ limit: 1 }), ctx)));
  assert.equal(stale.items[0]!.state, 'stale');
  await h.w.run(A, s => h.w.ontology.projectType(s, WS, 'order', { requestId: 'r-v2' }));
  assert.equal(unwrap(await h.w.run(A, s => h.w.ontology.queryObjects(s, modeler(), body({ limit: 1 }), ctx))).items[0]!.state, 'fresh');
}));

test('Customer inconsistent returning to origin is revived (live) with the review rising, and the relationship continues to live', async () => scenario(async h => {
  const [c1, , c3, c4] = h.rows.customers;
  await h.next('customers', [c1!, c3!, c4!]);
  await h.w.project(A);
  assert.equal((await h.objects('customer')).find(row => row.object_id === 'customer:C-002')!.lifecycle, 'inconsistent');
  await h.next('customers', h.rows.customers);
  await h.w.project(A);
  const back = (await h.objects('customer')).find(row => row.object_id === 'customer:C-002')!;
  assert.deepEqual([back.lifecycle, back.revision], ['live', 3]);
  assert.equal((await h.sql("SELECT count(*)::int AS n FROM ontologia.relations WHERE target_object_id = 'customer:C-002' AND NOT tombstone"))[0]!.n, 2);
  const record = unwrap(await h.w.run(A, s => h.w.ontology.getObject(s, modeler(), 'customer:C-002', ctx)));
  assert.equal(record.state, 'fresh');
}));

test('concurrent operational writing with projection is not lost: the projection waits for the locked line and part of the new value', async () => scenario(async h => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writer = h.w.run(A, async s => {
    unwrap(await h.w.ontology.writeOperational(s, human('dan'), 'order:PED-1003', { priority: int(7) }, 1, ctx));
    await gate;
  });
  await new Promise(resolve => setTimeout(resolve, 150));
  // The origin changes the PED-1003: the projection goes by the path of update, the same that rewrites the properties.
  const rows = h.rows.orders.map(row => (row[0] as { value: string }).value === 'PED-1003' ? [row[0]!, row[1]!, row[2]!, row[3]!, dec('23000.00'), row[5]!, row[6]!, row[7]!] : row);
  await h.next('orders', rows);
  const projector = h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'r-race' }));
  await new Promise(resolve => setTimeout(resolve, 300));
  release();
  const [, summary] = await Promise.all([writer, projector]);
  assert.deepEqual(summary.failed, []);
  const row = (await h.objects('order')).find(entry => entry.object_id === 'order:PED-1003')!;
  assert.deepEqual([value(row.properties, 'priority'), value(row.properties, 'amount'), row.revision], ['7', '23000.00', 3]);
}));

test('type that always fails does not lock the queue: failure is recorded with increasing retreat, the type leaves the front until the deadline and the healthy pair walks in the same past', async () => scenario(async h => {
  const failure = async () => (await h.sql("SELECT attempts, last_code, last_failed_at, next_attempt_at FROM ontologia.projection_failures WHERE type_id = 'customer'"))[0] as { attempts: number; last_code: string; last_failed_at: Date; next_attempt_at: Date } | undefined;
  const duplicate = [...h.rows.customers, h.rows.customers[0]!];
  await h.next('customers', duplicate);
  await h.next('suppliers', [...h.rows.suppliers, [str('S-03'), str('Fornecedor Três'), str('CL'), int(4)]]);
  await h.next('orders', h.rows.orders.slice(1));
  // Limit 1: Before, the pair of Customer (the first in line) was chosen again with each pass and nothing else walked.
  const first = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'q1', limit: 1 }));
  assert.deepEqual([first.processed.length, first.failed.map(entry => [entry.typeId, entry.code])], [0, [['customer', 'duplicate_key']]]);
  const t0 = h.w.clock.current.getTime();
  const row = (await failure())!;
  assert.deepEqual([row.attempts, row.last_code, row.next_attempt_at.getTime() - row.last_failed_at.getTime()], [1, 'duplicate_key', 60_000]);
  assert.equal(row.last_failed_at.getTime(), t0);
  // The following past skips the Customer (does not read his dataset again) and processes others.
  const customerReads = () => h.w.reader.reads.filter(request => request.dataset.id === datasetIdOf(A, 'customers') && request.snapshot.snapshotId === 's2').length;
  const readsBefore = customerReads();
  const second = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'q2', limit: 1 }));
  assert.deepEqual(second.failed, []);
  assert.deepEqual(second.processed.map(entry => entry.typeId), ['supplier']);
  const third = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'q3' }));
  assert.deepEqual(third.processed.map(entry => entry.typeId), ['order'], 'order event; Customer follows from outside');
  assert.equal(customerReads(), readsBefore, 'no new customer reading while the retreat lasted');
  assert.equal((await failure())!.attempts, 1);
  // After the deadline, the Customer returns, fails again and the indentation folds (2 min), always with the same code and no line value in the table.
  h.w.clock.current = new Date(t0 + 61_000);
  const retry = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'q4' }));
  assert.deepEqual(retry.failed.map(entry => [entry.typeId, entry.code]), [['customer', 'duplicate_key']]);
  const again = (await failure())!;
  assert.deepEqual([again.attempts, again.next_attempt_at.getTime() - again.last_failed_at.getTime()], [2, 120_000]);
  assert.ok(!JSON.stringify(again).includes('C-001'));
  // Fixed snapshot, after the deadline the type walks and the current failure disappears.
  h.w.clock.current = new Date(t0 + 61_000 + 121_000);
  await h.next('customers', h.rows.customers);
  const fixed = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'q5' }));
  assert.deepEqual(fixed.failed, []);
  assert.ok(fixed.processed.every(entry => entry.typeId === 'customer'));
  assert.equal(await failure(), undefined);
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'q6' })), { processed: [], failed: [] });
}));

test('the recoil grows to the limit of 6 h and the type in the exclusion ledger leaves the queue instead of failing forever.', async () => scenario(async h => {
  const { backoffSeconds } = await import('../../src/projection.ts');
  assert.deepEqual([1, 2, 3, 4, 8, 9, 20].map(backoffSeconds), [60, 120, 240, 480, 7_680, 15_360, 21_600]);
  // Type "excluded" (entered in ledger): before the pair failed with unknown_type each pass; now it does not even enter the queue.
  await h.next('suppliers', [h.rows.suppliers[0]!]);
  await h.sql("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'object-type', 'supplier', 'administrative')", [A, WS]);
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'led1' })), { processed: [], failed: [] });
  assert.equal((await h.sql('SELECT count(*)::int AS n FROM ontologia.projection_failures'))[0]!.n, 0);
  // Dataset in the ledger with live object: the pair rotates once and the source_deleted takes the objects to tombstone; then, without anything alive, it does not enter the queue.
  await h.sql("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'dataset', $3, 'administrative')", [A, WS, datasetIdOf(A, 'deliveries')]);
  await h.sql("INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload) VALUES ($1, $2, $3, 2, 'dataset.snapshot_committed', 'x', 'x', '{}'::jsonb)", [A, WS, datasetIdOf(A, 'deliveries')]);
  const gone = await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'led2' }));
  assert.deepEqual(gone.processed.map(entry => [entry.typeId, entry.outcome]), [['delivery', 'source_deleted']]);
  assert.equal((await h.objects('delivery')).every(row => row.lifecycle === 'tombstone'), true);
  await h.sql("INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload) VALUES ($1, $2, $3, 3, 'dataset.snapshot_committed', 'y', 'y', '{}'::jsonb)", [A, WS, datasetIdOf(A, 'deliveries')]);
  assert.deepEqual(await h.w.run(A, s => h.w.ontology.projectPending(s, { requestId: 'led3' })), { processed: [], failed: [] });
}));

test('table changed whole (DAT-339): what disappeared comes out in pages, what became equal is not re-recorded and the relationship by key accompanies', async () => scenario(async h => {
  const many = (from: number, to: number): TypedValue[][] => Array.from({ length: to - from }, (_, i) => orderRow(`PED-${String(from + i).padStart(6, '0')}`, 'C-001', 'S-01', 'open', '10.00', 'sul', '2026-10-01'));
  const state = async (): Promise<unknown> => (await h.sql(
    `SELECT count(*) FILTER (WHERE lifecycle = 'live')::int AS live, count(*) FILTER (WHERE lifecycle = 'tombstone')::int AS gone,
            (SELECT count(*)::int FROM ontologia.relations WHERE relation_type = 'customerId' AND NOT tombstone) AS links,
            (SELECT count(*)::int FROM fundacao.search_index WHERE resource_kind = 'object' AND auth_id = 'order') AS indexed
       FROM ontologia.objects WHERE type_id = 'order'`))[0];
  await h.next('orders', many(0, 6_000));
  await h.w.project(A);
  assert.deepEqual(await state(), { live: 6_000, gone: 8, links: 6_000, indexed: 6_000 });
  const before = (await h.sql("SELECT xmin::text AS v FROM ontologia.objects WHERE object_id = 'order:PED-005999'"))[0]!.v;
  // 5.990 disappear (more than a page of 5.000), 10 stay as they were and 5 enter.
  await h.next('orders', many(5_990, 6_005));
  await h.w.project(A);
  assert.deepEqual(await state(), { live: 15, gone: 5_998, links: 15, indexed: 15 });
  assert.equal((await h.sql("SELECT xmin::text AS v FROM ontologia.objects WHERE object_id = 'order:PED-005999'"))[0]!.v, before, 'object equal to source is not rerecorded');
}));

test('who publishes while the workspace ontology is busy gets the motive, and nothing changes (DAT-339)', async () => {
  const busy = { tenantId: A, query: async () => { throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }); } };
  await assert.rejects(lockJoinWorkspace(busy as never, WS), (error: unknown) => error instanceof Refusal && error.status === 503 && /Try again in a few minutes/.test(error.extras?.message ?? ''));
});
