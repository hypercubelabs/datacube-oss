// Origin property editing by Action: the user edit is in the object, is above the table and survives the re-ordering of the
// table (patantir standard rule, "Apply user edits"; the source table is not rewritten. Key, FK link designed and
// written outside Action remain refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActionEdit, TypedValue } from '@datacube/contracts-ts';
import { Denied, unwrap } from '../../src/index.ts';
import { fixtureRows, fixtureSchemas } from '../../src/fixture.ts';
import { A, WS, buildWorld, ctx, datasetIdOf, day, everyDeliveryColumn, human, refusalOf, str } from './world.ts';
import type { World } from './world.ts';
import { seedAccess } from './access.ts';

const edu = () => human('edu');
const modify = (objectId: string, properties: Record<string, TypedValue>): ActionEdit[] => [{ kind: 'modifyObject', typeId: 'delivery', objectId, properties, entry: 0, rule: 0 }];

async function boot(): Promise<{ w: World; next(rows: TypedValue[][]): Promise<void>; row(id: string): Promise<{ properties: Record<string, TypedValue>; edited_properties: string[]; revision: number }> }> {
  const w = await buildWorld();
  await w.seedDatasets(A);
  await w.seedTypes(A);
  await w.project(A);
  await seedAccess(w, A);
  await w.rule(A, { policyId: 'edu-delivery-read', subject: { kind: 'human', id: 'edu' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
  await w.rule(A, { policyId: 'edu-delivery-write', subject: { kind: 'human', id: 'edu' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate'] });
  let n = 1;
  return {
    w,
    async next(rows) {
      n += 1;
      await w.commit(A, datasetIdOf(A, 'deliveries'), { expected: `s${n - 1}`, next: `s${n}`, rows, schema: fixtureSchemas.deliveries, digestChar: String(n + 2), emit: true });
      await w.project(A);
    },
    async row(id) { return (await w.testDb.admin.query('SELECT properties, edited_properties, revision FROM ontologia.objects WHERE tenant_id = $1 AND object_id = $2', [A, id])).rows[0]; },
  };
}

test('Action edits property of origin: the edited value is above the table, including after the reference', async () => {
  const h = await boot();
  try {
    const snapshots = async () => (await h.w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.outbox WHERE event_type = 'dataset.snapshot_committed'")).rows[0].n as number;
    const committed = await snapshots();
    const applied = await h.w.run(A, s => h.w.ontology.applyActionEdits(s, edu(), modify('delivery:ENT-01', { carrier: str('Transportadora Z') }), false, ctx));
    assert.ok(!(applied instanceof Denied));
    // The source table is not rewritten: no new dataset snapshot exits the edition.
    assert.equal(await snapshots(), committed);
    let row = await h.row('delivery:ENT-01');
    assert.deepEqual([row.properties.carrier, row.edited_properties], [str('Transportadora Z'), ['carrier']]);
    // The read object shows the edited value.
    assert.deepEqual(unwrap(await h.w.run(A, s => h.w.ontology.getObject(s, edu(), 'delivery:ENT-01', ctx))).properties.carrier, str('Transportadora Z'));

    // Resend table: the origin changes rail and promisedDate of ENT-01. The edition continues to be valid; the other column follows the table; the derivative is recalculated.
    const rows = fixtureRows().deliveries.map(cells => cells[0]!.value === 'ENT-01' ? [cells[0]!, cells[1]!, str('Transportadora Fonte'), day('2026-09-25')] : cells);
    await h.next(rows);
    row = await h.row('delivery:ENT-01');
    assert.deepEqual([row.properties.carrier, row.properties.promisedDate, row.edited_properties], [str('Transportadora Z'), day('2026-09-25'), ['carrier']]);
    const other = await h.row('delivery:ENT-02');
    assert.deepEqual([other.properties.carrier, other.edited_properties], [str('Transportadora Y'), []]);

    // I send it back the same as the original: the edition still goes.
    await h.next(fixtureRows().deliveries);
    row = await h.row('delivery:ENT-01');
    assert.deepEqual([row.properties.carrier, row.properties.promisedDate], [str('Transportadora Z'), day('2026-09-20')]);

    // New edition of the same property replaces the previous one.
    await h.w.run(A, async s => { const r = await h.w.ontology.applyActionEdits(s, edu(), modify('delivery:ENT-01', { carrier: str('Transportadora W'), operationalDate: day('2026-09-22') }), false, ctx); assert.ok(!(r instanceof Denied)); });
    row = await h.row('delivery:ENT-01');
    assert.deepEqual([row.properties.carrier, row.properties.operationalDate, row.properties.delayDays, row.edited_properties], [str('Transportadora W'), day('2026-09-22'), { type: 'integer', value: '2' }, ['carrier']]);
  } finally { await h.w.close(); }
});

test('Edit form sends everything: only the property that changed turns edit, and the table continues updating the others', async () => {
  const h = await boot();
  try {
    const before = await h.row('delivery:ENT-01');
    const apply = (properties: Record<string, TypedValue>) => h.w.run(A, async s => { const r = await h.w.ontology.applyActionEdits(s, edu(), modify('delivery:ENT-01', properties), false, ctx); assert.ok(!(r instanceof Denied)); });
    await apply({ carrier: str('Transportadora Z'), promisedDate: before.properties.promisedDate! });
    assert.deepEqual((await h.row('delivery:ENT-01')).edited_properties, ['carrier']);
    await h.next(fixtureRows().deliveries.map(cells => cells[0]!.value === 'ENT-01' ? [cells[0]!, cells[1]!, str('Transportadora Fonte'), day('2026-09-25')] : cells));
    let row = await h.row('delivery:ENT-01');
    assert.deepEqual([row.properties.carrier, row.properties.promisedDate], [str('Transportadora Z'), day('2026-09-25')]);
    // One property already edited remains edited when another Action repeats it without changing.
    await apply({ carrier: str('Transportadora Z'), promisedDate: day('2026-09-27') });
    row = await h.row('delivery:ENT-01');
    assert.deepEqual(row.edited_properties, ['carrier', 'promisedDate']);
  } finally { await h.w.close(); }
});

test('key, FK link designed and written outside Action continue refused', async () => {
  const h = await boot();
  try {
    for (const properties of [{ deliveryId: str('ENT-99') }, { orderId: str('PED-1002') }] as Record<string, TypedValue>[]) {
      const refused = await refusalOf(h.w.run(A, async s => { const r = await h.w.ontology.applyActionEdits(s, edu(), modify('delivery:ENT-02', properties), false, ctx); if (r instanceof Denied) throw r.refusal; return r; }));
      assert.equal(refused.status, 400);
    }
    // Common operational writing (without Action) does not change origin.
    const before = await h.row('delivery:ENT-02');
    const refused = await refusalOf(h.w.run(A, s => h.w.ontology.writeOperational(s, edu(), 'delivery:ENT-02', { carrier: str('Outra') }, before.revision, ctx)));
    assert.equal(refused.status, 400);
    assert.deepEqual(await h.row('delivery:ENT-02'), before);
    // No writing permission in column: 404, no effect.
    await h.w.rule(A, { policyId: 'fred-delivery', subject: { kind: 'human', id: 'fred' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
    await h.w.rule(A, { policyId: 'fred-delivery-write', subject: { kind: 'human', id: 'fred' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'] });
    const denied = await h.w.run(A, s => h.w.ontology.applyActionEdits(s, human('fred'), modify('delivery:ENT-02', { carrier: str('Outra') }), false, ctx));
    assert.ok(denied instanceof Denied, JSON.stringify(denied));
    assert.equal(denied.refusal.status, 404);
    assert.deepEqual(await h.row('delivery:ENT-02'), before);
  } finally { await h.w.close(); }
});
