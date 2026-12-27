// Operational writing (used by actions): OPERACIONAL property only, with If-Match in revision, `write` policy of type (properties and line filter),
// reputable derivative and never written, origin only by writeback. Each writing leaves object, index, event in the outbox and track in the same transaction.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '../../src/index.ts';
import { A, B, buildWorld, ctx, day, everyDeliveryColumn, human, int, refusalOf, str } from './world.ts';
import type { World } from './world.ts';
import { seedAccess } from './access.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) {
    await w.seedDatasets(tenant);
    await w.seedTypes(tenant);
    await w.project(tenant);
    await seedAccess(w, tenant);
  }
  // fay writes QUALQUER property of Delivery according to policy: it is the code that refuses the derivative and the source.
  await w.rule(A, { policyId: 'fay-delivery-write', subject: { kind: 'human', id: 'fay' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: everyDeliveryColumn });
  await w.rule(A, { policyId: 'fay-delivery-read', subject: { kind: 'human', id: 'fay' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
});
after(async () => { await w.close(); });

const write = (who: string, objectId: string, changes: Record<string, unknown>, revision: number, tenant = A) => w.run(tenant, s => w.ontology.writeOperational(s, human(who, tenant), objectId, changes, revision, ctx));
const rows = async (sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;
const current = async (objectId: string, tenant = A) => (await rows('SELECT revision, properties, lifecycle FROM ontologia.objects WHERE tenant_id = $1 AND object_id = $2', [tenant, objectId]))[0]!;
const detail = (field: string, reason = 'invalid') => [{ field, reason }];

test('operational writing: up revision, save the event in the outbox, update the index and leave the track (no values) in the same transaction', async () => {
  const receipt = unwrap(await write('dan', 'order:PED-1001', { priority: int(5) }, 1));
  assert.deepEqual([receipt.object.revision, receipt.object.resource.version, receipt.changed], [2, 'r2', ['priority']]);
  assert.match(receipt.eventId!, /^[0-9a-f-]{36}$/);
  const row = await current('order:PED-1001');
  assert.deepEqual([row.revision, row.properties.priority, row.properties.status], [2, { type: 'integer', value: '5' }, { type: 'string', value: 'open' }]);
  const event = (await rows("SELECT event_type, aggregate_id, aggregate_version, payload FROM fundacao.outbox WHERE event_id = $1", [receipt.eventId]))[0]!;
  assert.deepEqual([event.event_type, event.aggregate_id, event.aggregate_version, event.payload.properties, event.payload.resource.version], ['ontology.object_updated', 'order:PED-1001', 2, ['priority'], 'r2']);
  assert.ok(!JSON.stringify(event.payload).includes('"5"'), 'event takes properties names, never values');
  assert.deepEqual(await rows("SELECT resource_version, source_revision::int AS revision FROM fundacao.search_index WHERE resource_id = 'order:PED-1001' AND tenant_id = $1", [A]), [{ resource_version: 'r2', revision: 2 }]);
  const audit = (await rows("SELECT subject_id, decision FROM fundacao.audit WHERE operation = 'ontology.object.write' AND resource_id = 'order:PED-1001' AND tenant_id = $1", [A]));
  assert.deepEqual(audit, [{ subject_id: 'dan', decision: 'allowed' }]);
  // Reading shows the new value and the new revision.
  const read = unwrap(await w.run(A, s => w.ontology.getObject(s, human('dan'), 'order:PED-1001', ctx)));
  assert.deepEqual([read.object.revision, read.properties.priority], [2, { type: 'integer', value: '5' }]);
});

test('derivative does not accept writing and source only by writeback: rejected with "denied" in the field, without any effect', async () => {
  const before = await current('delivery:ENT-01');
  const events = (await rows('SELECT count(*)::int AS n FROM fundacao.outbox'))[0]!.n;
  for (const property of ['delayDays', 'isLate']) {
    const refusal = await refusalOf(write('fay', 'delivery:ENT-01', { [property]: property === 'isLate' ? { type: 'boolean', value: true } : int(9) }, before.revision));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [400, 'invalid_schema', detail(property, 'denied')], property);
  }
  for (const property of ['carrier', 'deliveryId', 'promisedDate']) {
    const refusal = await refusalOf(write('fay', 'delivery:ENT-01', { [property]: property === 'promisedDate' ? day('2026-12-01') : str('X') }, before.revision));
    assert.deepEqual([refusal.status, refusal.details], [400, detail(property, 'denied')], property);
  }
  // Even with a legitimate writing, the refusal is the whole request: nothing is applied.
  const mixed = await refusalOf(write('fay', 'delivery:ENT-01', { operationalDate: day('2026-09-25'), delayDays: int(1) }, before.revision));
  assert.equal(mixed.status, 400);
  assert.deepEqual(await current('delivery:ENT-01'), before);
  assert.equal((await rows('SELECT count(*)::int AS n FROM fundacao.outbox'))[0]!.n, events);
});

test('property outside the writing policy, nonexistent or with value of the wrong type: the same 400, without oracle', async () => {
  // dan writes only priority in Order; status exists but is outside of his policy; "unexisting" does not exist.
  for (const changes of [{ status: str('shipped') }, { inexistente: str('x') }, { priority: str('texto') }, { priority: { type: 'decimal', value: '1.5' } }, { priority: { type: 'boolean', value: true } }]) {
    const refusal = await refusalOf(write('dan', 'order:PED-1002', changes, 1));
    assert.deepEqual([refusal.status, refusal.code], [400, 'invalid_schema'], JSON.stringify(changes));
    assert.deepEqual(refusal.details, detail(Object.keys(changes)[0]!), JSON.stringify(changes));
  }
  for (const changes of [{}, null, [], 'x', { a: int(1), b: int(1) }]) assert.equal((await refusalOf(write('dan', 'order:PED-1002', changes as never, 1))).status, 400, JSON.stringify(changes));
  for (const revision of [0, -1, 1.5, Number.NaN]) assert.equal((await refusalOf(write('dan', 'order:PED-1002', { priority: int(1) }, revision))).status, 400, String(revision));
  assert.equal((await current('order:PED-1002')).revision, 1);
});

test('If-Match: Old revision is 409 no effect; two simultaneous writings on the same review apply only once', async () => {
  const stale = await refusalOf(write('dan', 'order:PED-1003', { priority: int(1) }, 7));
  assert.deepEqual([stale.status, stale.code, stale.details], [409, 'revision_conflict', detail('if-match', 'conflict')]);
  assert.equal((await current('order:PED-1003')).revision, 1);
  const outcomes = await Promise.allSettled([write('dan', 'order:PED-1003', { priority: int(1) }, 1), write('dan', 'order:PED-1003', { priority: int(2) }, 1)]);
  assert.deepEqual(outcomes.map(outcome => outcome.status).sort(), ['fulfilled', 'rejected']);
  const loser = outcomes.find(outcome => outcome.status === 'rejected') as PromiseRejectedResult;
  assert.equal(loser.reason.status, 409);
  const row = await current('order:PED-1003');
  assert.equal(row.revision, 2);
  assert.ok(['1', '2'].includes(row.properties.priority.value));
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.outbox WHERE aggregate_id = 'order:PED-1003' AND event_type = 'ontology.object_updated'"))[0]!.n, 1);
  // Resend the same value that is already there, in the right revision, does not change anything (no revision, no event).
  const same = unwrap(await write('dan', 'order:PED-1003', { priority: row.properties.priority }, 2));
  assert.deepEqual([same.changed, same.eventId, same.object.revision], [[], null, 2]);
});

test('derivative is recomputed in the same transaction as writing: the operational date updates the delay and clears the date cleans the delay', async () => {
  unwrap(await write('dan', 'delivery:ENT-02', { operationalDate: day('2026-09-18') }, 1));
  let row = await current('delivery:ENT-02');
  assert.deepEqual([row.properties.delayDays, row.properties.isLate], [{ type: 'integer', value: '3' }, { type: 'boolean', value: true }]);
  unwrap(await write('dan', 'delivery:ENT-02', { operationalDate: day('2026-09-14') }, 2));
  row = await current('delivery:ENT-02');
  assert.deepEqual([row.properties.delayDays, row.properties.isLate], [{ type: 'integer', value: '-1' }, { type: 'boolean', value: false }]);
  const cleared = unwrap(await write('dan', 'delivery:ENT-02', { operationalDate: { type: 'null', value: null } }, 3));
  assert.deepEqual(cleared.changed, ['operationalDate']);
  row = await current('delivery:ENT-02');
  assert.deepEqual([row.properties.delayDays, row.properties.isLate, row.revision], [{ type: 'null', value: null }, { type: 'null', value: null }, 4]);
  // Impossible date does not enter (PostgreSQL would refuse in consultation with all readers).
  for (const value of ['2026-02-30', '0000-01-01', '2026-13-01', 'amanhã']) assert.equal((await refusalOf(write('dan', 'delivery:ENT-02', { operationalDate: day(value) }, 4))).status, 400, value);
});

test('the writing policy is valid per object: `write` line filter limits the lines, and those who do not write in type receive 404', async () => {
  // eva writes priority only outside BR: PED-1005 (AR) yes, PED-1004 (BR) is as if it did not exist for her.
  unwrap(await write('eva', 'order:PED-1005', { priority: int(2) }, 1));
  const hidden = await write('eva', 'order:PED-1004', { priority: int(2) }, 1);
  assert.ok(hidden instanceof Denied && hidden.refusal.status === 404);
  assert.equal((await current('order:PED-1004')).revision, 1);
  // ana only reads; zoe has no rule; wil has no property: 404 for those who cannot write (reading does not confer writing).
  for (const who of ['ana', 'zoe']) {
    const denied = await write(who, 'order:PED-1004', { priority: int(2) }, 1);
    assert.ok(denied instanceof Denied && denied.refusal.status === 404, who);
  }
  // Nonexistent object and poorly formed id.
  for (const id of ['order:PED-9999', 'order', 'x:y', 'customer:C-001']) assert.ok((await write('dan', id, { priority: int(1) }, 1)) instanceof Denied, id);
  // Removed object (tombstone) and object in the ledger do not accept writing.
  await w.testDb.admin.query("UPDATE ontologia.objects SET lifecycle = 'tombstone' WHERE tenant_id = $1 AND object_id = 'order:PED-1006'", [A]);
  assert.ok((await write('dan', 'order:PED-1006', { priority: int(1) }, 1)) instanceof Denied);
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, 'ws', 'object', 'order:PED-1007', 'administrative')", [A]);
  assert.ok((await write('dan', 'order:PED-1007', { priority: int(1) }, 1)) instanceof Denied);
});

test('Tenant B writes on his objects and never on us from A, even with the same id', async () => {
  unwrap(await write('dan', 'order:PED-1008', { priority: int(9) }, 1, B));
  assert.equal((await current('order:PED-1008', B)).revision, 2);
  assert.equal((await current('order:PED-1008', A)).revision, 1);
  assert.equal((await current('order:PED-1008', A)).properties.priority.type, 'null');
});

test('the receipt and event name only the properties that the subject\'s writing policy knows; the policy that knows the derivative sees the', async () => {
  // dan writes only operationalDate: the reputable derivatives are not named for it or in the outbox event.
  const quiet = unwrap(await write('dan', 'delivery:ENT-04', { operationalDate: day('2026-09-20') }, 1));
  assert.deepEqual(quiet.changed, ['operationalDate']);
  const quietEvent = (await rows('SELECT payload FROM fundacao.outbox WHERE event_id = $1', [quiet.eventId]))[0]!;
  assert.deepEqual(quietEvent.payload.properties, ['operationalDate']);
  assert.ok(!JSON.stringify(quietEvent.payload).includes('delayDays') && !JSON.stringify(quietEvent.payload).includes('isLate'));
  assert.equal((await current('delivery:ENT-04')).properties.delayDays.value, '6', 'the derivative was recomputed anyway.');
  // fay has all the properties in writing policy: for her the receipt and the event include derivatives.
  const loud = unwrap(await write('fay', 'delivery:ENT-05', { operationalDate: day('2026-09-20') }, 1));
  assert.deepEqual([...loud.changed].sort(), ['delayDays', 'isLate', 'operationalDate']);
  const loudEvent = (await rows('SELECT payload FROM fundacao.outbox WHERE event_id = $1', [loud.eventId]))[0]!;
  assert.deepEqual([...loudEvent.payload.properties].sort(), ['delayDays', 'isLate', 'operationalDate']);
  // The audit trail (only digest, internal) keeps the full list in both cases.
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'ontology.object.write' AND resource_id IN ('delivery:ENT-04', 'delivery:ENT-05')"))[0]!.n, 2);
});
