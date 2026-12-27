import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerRowFilter, unwrap } from '@datacube/catalog';
import type { ObjectTypeRequest } from '@datacube/contracts-ts';
import { aggregateObjects, geoObjects, graphObjects, pathObjects } from '../../src/analysis.ts';
import { analysisBudget } from '../../src/analysis-budget.ts';
import type { Runtime } from '../../src/runtime.ts';
import { A, B, WS, buildWorld, ctx, human, modeler, principal, refusalOf, str, int, dec, nul, datasetIdsOf } from './world.ts';
import { fixtureSchemas } from '../../src/fixture.ts';
import type { World } from './world.ts';
import { seedAccess } from './access.ts';

let w: World, rt: Runtime;
const ref = (id: string, tenantId = A) => ({ tenantId, workspaceId: WS, kind: 'object-type', id, version: 'current' });
before(async () => {
  w = await buildWorld();
  await w.seedDatasets(A); await w.seedTypes(A); await w.project(A); await seedAccess(w, A);
  rt = { policy: { versionKey: w.policyKey }, catalog: w.catalog, cursorKey: w.cursorKey, reader: null, cursorTtlSeconds: 600, now: () => w.clock.current };
});
after(async () => { await w.close(); });
const aggregate = (who: string, extra: Record<string, unknown> = {}) => w.run(A, async s => unwrap(await aggregateObjects(rt, s, human(who), { type: ref('order'), filters: [], measures: [{ op: 'count' }], ...extra }, ctx)));

test('exact aggregation: policy before filter, count(*) and non-zero, sum/avg/min/max without rounding', async () => {
  const result = await aggregate('ana', { measures: [{ op: 'count' }, ...(['sum', 'avg', 'min', 'max'] as const).map(op => ({ op, property: 'amount' }))] });
  assert.equal(result.groups[0]!.values[0], '4');
  assert.deepEqual(result.groups[0]!.values.slice(1).map(Number), [28600.5, 7150.125, 800.5, 22000]);
  assert.equal((await aggregate('bia')).groups[0]!.values[0], '8');
  assert.equal((await aggregate('ana', { filters: [{ property: 'region', operator: 'eq', value: str('AR') }] })).groups[0]!.values[0], '0');
  const nullable = await w.run(A, async s => unwrap(await aggregateObjects(rt, s, human('cid'), { type: ref('customer'), filters: [], measures: [{ op: 'count' }, { op: 'count', property: 'contactEmail' }] }, ctx)));
  assert.deepEqual(nullable.groups[0]!.values, ['4', '2']);
  for (const extra of [{ groupBy: ['orderedAt'] }, { measures: [{ op: 'sum', property: 'orderedAt' }] }, { timeSeries: { property: 'orderedAt', interval: 'day' } }, { filters: [{ property: 'orderedAt', operator: 'eq', value: { type: 'date', value: '2026-09-01' } }] }]) assert.equal((await refusalOf(aggregate('ana', extra))).status, 400);
  assert.equal((await refusalOf(aggregate('zoe'))).status, 404);
  assert.equal((await refusalOf(aggregate('wil'))).status, 404);
  assert.equal((await refusalOf(aggregate('ana', { type: ref('order', B) }))).status, 404);
});

test('two dimensions, UTC intervals and limits refuse partial result', async () => {
  const groups = await aggregate('ana', { groupBy: ['region', 'status'] });
  assert.equal(groups.groups.length, 3); assert.ok(groups.groups.every(g => g.keys[0] === 'BR'));
  for (const interval of ['day', 'week', 'month', 'year']) {
    const result = await aggregate('eva', { timeSeries: { property: 'orderedAt', interval } });
    assert.equal(result.groups.reduce((n, g) => n + Number(g.values[0]), 0), 4);
    assert.ok(result.groups.every(g => g.timeBucket?.endsWith('Z')));
  }
  assert.equal((await refusalOf(aggregate('ana', { groupBy: ['status'], limit: 1 }))).code, 'quota_exceeded');
  const utc = await aggregate('eva', { timeSeries: { property: 'orderedAt', interval: 'day' } });
  const nonUtc = await w.run(A, async s => {
    await s.query("SET LOCAL TIME ZONE 'Pacific/Honolulu'");
    return unwrap(await aggregateObjects(rt, s, human('eva'), { type: ref('order'), filters: [], measures: [{ op: 'count' }], timeSeries: { property: 'orderedAt', interval: 'day' } }, ctx));
  });
  assert.deepEqual(nonUtc, utc);
});

test('graph by borders and path: types, projected key, hidden lines and limits', async () => {
  const q = { startObjectId: 'order:PED-1001', maxHops: 2, maxNodes: 100 };
  const run = (who: string, body = q) => w.run(A, async s => unwrap(await graphObjects(rt, s, human(who), body, ctx)));
  const bia = await run('bia'); assert.deepEqual(bia.nodes.map(n => n.objectId), [q.startObjectId]); assert.equal(bia.edges.length, 0);
  const ana = await run('ana'); assert.ok(ana.edges.length > 0);
  assert.ok(!ana.nodes.some(n => /PED-100[5-8]/.test(n.objectId)));
  const filtered = await run('ana', { ...q, relationTypes: ['customerId'] } as typeof q);
  assert.ok(filtered.edges.every(e => e.relationType === 'customerId'));
  const path = await w.run(A, async s => unwrap(await pathObjects(rt, s, human('ana'), { fromObjectId: q.startObjectId, toObjectId: 'order:PED-1002', maxHops: 2, maxNodes: 100 }, ctx)));
  assert.equal(path.found, true); assert.equal(path.edges.length, 2);
  assert.equal((await refusalOf(w.run(A, s => pathObjects(rt, s, human('ana'), { fromObjectId: q.startObjectId, toObjectId: 'order:PED-1005', maxHops: 5, maxNodes: 500 }, ctx)))).status, 404);
  assert.equal((await refusalOf(run('ana', { ...q, maxNodes: 1 }))).code, 'quota_exceeded');
  assert.equal((await refusalOf(run('ana', { ...q, maxHops: 6 }))).status, 400);
});

test('geo real lat/lon, bbox and grid; hidden property does not filter or enter the count', async () => {
  const ds = await w.dataset(A, 'Coordinates');
  const columns = [{ name: 'id', type: 'string' as const, nullable: false }, { name: 'lat', type: 'integer' as const, nullable: false }, { name: 'lon', type: 'integer' as const, nullable: false }];
  for (const [subject, resource, operations] of [[{ kind: 'service', id: 'svc-writer' }, { kind: 'dataset', id: ds }, ['read', 'write']], [{ kind: 'human', id: 'modeler' }, { kind: 'dataset', id: ds }, ['read']], [{ kind: 'human', id: 'modeler' }, { kind: 'object-type', id: 'place' }, ['create', 'read']], [{ kind: 'human', id: 'ana' }, { kind: 'object-type', id: 'place' }, ['read']]] as const) await w.rule(A, { policyId: `geo-${subject.id}-${resource.kind}`, subject, resource, operations: [...operations], allowedColumns: ['id', 'lat', 'lon'] });
  await w.commit(A, ds, { expected: null, next: 'geo1', rows: [[str('a'), int(0), int(0)], [str('b'), int(10), int(10)], [str('c'), int(60), int(60)]], schema: { schemaVersion: 'v1', columns } });
  const type: ObjectTypeRequest = { typeId: 'place', identifierProperty: 'id', interfaces: [], relations: [], projection: { dataset: { ...ref(ds), kind: 'dataset' }, strategy: 'materialized' }, properties: columns.map(column => ({ column, owner: 'source', derivation: null })) };
  await w.createType(A, type); await w.project(A);
  const q = { type: ref('place'), filters: [], latitudeProperty: 'lat', longitudeProperty: 'lon', bounds: { west: -20, south: -20, east: 20, north: 20 } };
  const run = (extra = {}) => w.run(A, async s => unwrap(await geoObjects(rt, s, human('ana'), { ...q, ...extra }, ctx)));
  assert.equal((await run()).matchedCount, 2);
  const grid = await run({ grid: { columns: 2, rows: 2 } }); assert.deepEqual(grid.cells, [{ column: 1, row: 1, count: 2 }]);
  assert.equal((await refusalOf(run({ limit: 1 }))).code, 'quota_exceeded');
  const first = await run({ cursor: null, limit: 1, select: ['id'] });
  assert.equal(first.matchedCount, 2); assert.equal(first.features.length, 1); assert.ok(first.nextCursor);
  assert.deepEqual(Object.keys(first.features[0]!.properties!), ['id']);
  const second = await run({ cursor: first.nextCursor, limit: 1, select: ['id'] });
  assert.equal(second.nextCursor, null); assert.notEqual(second.features[0]!.objectId, first.features[0]!.objectId);
  assert.equal((await refusalOf(run({ cursor: first.nextCursor, limit: 2, select: ['id'] }))).status, 400);
  assert.equal((await refusalOf(run({ cursor: 'tampered', limit: 1 }))).status, 400);
  assert.equal((await refusalOf(run({ cursor: null, limit: 1001 }))).status, 400);
  const same = async (id: string) => refusalOf(w.run(A, s => geoObjects(rt, s, human('zoe'), { ...q, type: ref(id), cursor: null }, ctx)));
  assert.equal((await same('place')).status, (await same('missing')).status);
  const filter = await w.run(A, s => registerRowFilter(s, { actor: principal('system-installer', A, 'service'), requestId: 'geo-filter' }, { column: 'id', operator: 'in', values: [str('b')] }));
  await w.rule(A, { policyId: 'geo-ana-object-type', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'object-type', id: 'place' }, operations: ['read'], allowedColumns: ['id', 'lat', 'lon'], rowFilterDigest: filter.digest });
  const restricted = await run({ cursor: null, limit: 1 });
  assert.deepEqual(restricted.features.map(f => f.objectId), ['place:b']); assert.equal(restricted.matchedCount, 1); assert.equal(restricted.nextCursor, null);
  assert.equal((await run({ cursor: null, q: 'a' })).matchedCount, 0);
  assert.equal((await refusalOf(run({ cursor: first.nextCursor, limit: 1, select: ['id'] }))).status, 400);
  await w.rule(A, { policyId: 'geo-ana-object-type', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'object-type', id: 'place' }, operations: ['read'], allowedColumns: ['id', 'lon'] });
  assert.equal((await refusalOf(run())).status, 400);
  assert.equal((await refusalOf(run({ cursor: null }))).status, 400);
  assert.equal((await refusalOf(run({ cursor: null, latitudeProperty: 'missing' }))).status, 400);
  // The cost comes before the filter requested: 10001 authorized objects cannot
  // return exact zero just because the user chose a selective filter.
  await w.commit(A, ds, { expected: 'geo1', next: 'geo2', rows: Array.from({ length: 10001 }, (_, n) => [str(`p${n}`), int(0), int(0)]), schema: { schemaVersion: 'v1', columns } });
  await w.project(A);
  const tooLarge = await refusalOf(w.run(A, s => aggregateObjects(rt, s, modeler(), { type: ref('place'), filters: [{ property: 'id', operator: 'eq', value: str('absent') }], measures: [{ op: 'count' }] }, ctx)));
  assert.equal(tooLarge.code, 'quota_exceeded');
});

test('global limit covers SQL sequence; PG cancels in the remaining time', async () => {
  const started = performance.now();
  const refusal = await refusalOf(w.run(A, async s => {
    const bounded = analysisBudget(s, performance.now() - 2850);
    await bounded.session.query('SELECT pg_sleep(0.08)');
    await bounded.session.query('SELECT pg_sleep(0.20)');
  }));
  assert.equal(refusal.code, 'quota_exceeded'); assert.ok(performance.now() - started < 1500);
});

test('aggregation refusal more than 1MiB before construir/transferir JSON of groups', async () => {
  await w.commit(A, datasetIdsOf(A).customers, { expected: 's1', next: 'large-keys', rows: Array.from({ length: 12 }, (_, n) => [str(`L-${n}`), str(`${n}`.padEnd(99000, 'x')), str('segment'), str('BR'), dec('1'), nul]), schema: fixtureSchemas.customers });
  await w.project(A);
  const result = await refusalOf(w.run(A, s => aggregateObjects(rt, s, human('cid'), { type: ref('customer'), filters: [], measures: [{ op: 'count' }], groupBy: ['name'] }, ctx)));
  assert.equal(result.code, 'quota_exceeded');
});
