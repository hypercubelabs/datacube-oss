// SEC-02 extended in ontology: the policy of TIPO (properties and line filter) is valid in reading by id, query, count and facet; what the policy
// hides does not influence filter, order, page or count; Order -> Customer does not inherit permission; Nothing leaks between tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ObjectPage, ObjectRecord } from '@datacube/contracts-ts';
import { Denied, relationIdOf, unwrap } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, datasetIdsOf, everyOrderColumn, human, modeler as modelerIdentity, refusalOf, str } from './world.ts';
import type { World } from './world.ts';
import { REGIONS, seedAccess } from './access.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) {
    await w.seedDatasets(tenant);
    await w.seedTypes(tenant);
    await w.project(tenant);
    await seedAccess(w, tenant);
  }
});
after(async () => { await w.close(); });

const typeRef = (id: string, tenant = A, version = 'v1') => ({ tenantId: tenant, workspaceId: WS, kind: 'object-type', id, version });
const body = (typeId: string, extra: Record<string, unknown> = {}, tenant = A) => ({ type: typeRef(typeId, tenant), filters: [], select: ['orderId'], orderBy: [{ property: 'orderId', direction: 'asc' }], cursor: null, limit: 100, ...extra });
const query = (who: string, request: unknown, tenant = A): Promise<ObjectPage> =>
  w.run(tenant, async s => { const result = await w.ontology.queryObjects(s, human(who, tenant), request, ctx); if (result instanceof Denied) throw result.refusal; return result; });
const refused = (who: string, request: unknown, tenant = A) => refusalOf(w.run(tenant, s => w.ontology.queryObjects(s, human(who, tenant), request, ctx)));
const ids = (page: ObjectPage): string[] => page.items.map(item => item.object.objectId.replace(/^[a-z]+:/, ''));
const get = (who: string, objectId: string, tenant = A) => w.run(tenant, s => w.ontology.getObject(s, human(who, tenant), objectId, ctx));
const getRecord = async (who: string, objectId: string, tenant = A): Promise<ObjectRecord> => { const r = await get(who, objectId, tenant); if (r instanceof Denied) throw r.refusal; return r; };
const count = (who: string, typeId: string, filters: unknown[] = [], tenant = A) => w.run(tenant, s => w.ontology.countObjects(s, human(who, tenant), { type: typeRef(typeId, tenant), filters: filters as never }, ctx));
const facet = (who: string, typeId: string, property: string, filters: unknown[] = [], tenant = A) => w.run(tenant, s => w.ontology.facetObjects(s, human(who, tenant), { type: typeRef(typeId, tenant), property, filters: filters as never }, ctx));
const eq = (property: string, value: unknown, operator = 'eq') => ({ property, operator, value });
const detail = (field: string, reason = 'invalid') => [{ field, reason }];

test('prohibited property does not appear and prohibited line does not exist: ana reads only the Order BR lines and never the date of request', async () => {
  const all = ['orderId', 'customerId', 'supplierId', 'status', 'amount', 'region', 'promisedDate', 'priority'];
  const page = await query('ana', body('order', { select: all }));
  assert.ok(isValid('ObjectPage', page));
  assert.deepEqual(ids(page), REGIONS.BR);
  assert.deepEqual(Object.keys(page.items[0]!.properties), all);
  assert.ok(page.items.every(item => item.properties.region!.type === 'string' && (item.properties.region as { value: string }).value === 'BR'));
  assert.ok(!JSON.stringify(page).includes('orderedAt') && !JSON.stringify(page).includes('"AR"') && !JSON.stringify(page).includes('"CL"'));
  assert.deepEqual(page.page, { ...page.page, nextCursor: null, partial: false, limit: 100, order: 'orderId:asc' });
  // Same type, no line filter: bia sees the eight lines, but without customerId and supplierId.
  const bia = await query('bia', body('order', { select: ['orderId', 'status'] }));
  assert.deepEqual(ids(bia), [...REGIONS.BR, ...REGIONS.AR, ...REGIONS.CL]);
  // Eva is the exact complement of ana.
  assert.deepEqual(ids(await query('eva', body('order'))), [...REGIONS.AR, ...REGIONS.CL]);
});

test('request prohibited or nonexistent property in select, filter or order is the same 400, without oracle on what exists', async () => {
  const outcomes = new Map<string, string>();
  for (const [slot, make] of [
    ['select', (p: string) => body('order', { select: [p] })],
    ['filters', (p: string) => body('order', { filters: [eq(p, str('x'))] })],
    ['orderBy', (p: string) => body('order', { orderBy: [{ property: p, direction: 'asc' }] })],
  ] as const) {
    for (const property of ['customerId', 'supplierId', 'orderedAt', 'inexistente']) {
      const refusal = await refused('bia', make(property));
      assert.deepEqual([refusal.status, refusal.code, refusal.details], [400, 'invalid_schema', detail(slot)], `${slot}/${property}`);
      outcomes.set(`${slot}/${property}`, JSON.stringify([refusal.status, refusal.code, refusal.details]));
    }
  }
  assert.equal(new Set([...outcomes.entries()].filter(([key]) => key.startsWith('filters/')).map(([, value]) => value)).size, 1);
  // The column of the line filter can be invisible: eva does not filter by region because... sees it; wil sees nothing.
  assert.equal((await refused('ana', body('order', { select: ['orderedAt'] }))).status, 400);
  // Wrong type value, invalid operator and out of text `contains` are also 400.
  for (const filters of [[eq('amount', str('1'))], [eq('amount', { type: 'decimal', value: '1.5' }, 'contains')], [eq('status', { type: 'decimal', value: '1' })], [eq('amount', { type: 'null', value: null })], [eq('priority', { type: 'boolean', value: true }, 'lt')]]) {
    assert.equal((await refused('dan', body('order', { filters }))).status, 400, JSON.stringify(filters));
  }
  assert.equal((await refused('dan', body('order', { filters: Array.from({ length: 9 }, () => eq('amount', { type: 'decimal', value: '1' })) }))).status, 400);
  assert.equal((await refused('dan', body('order', { select: ['orderId', 'orderId'] }))).status, 400);
  assert.equal((await refused('dan', body('order', { orderBy: [{ property: 'amount', direction: 'asc' }, { property: 'amount', direction: 'desc' }] }))).status, 400);
});

test('prohibited lines do not influence filter, order or page: PED-1006 (AR, 15000) does not exist for ana', async () => {
  const amount = (property = 'amount') => body('order', { select: ['orderId', property] });
  assert.deepEqual(ids(await query('ana', body('order', { orderBy: [{ property: 'amount', direction: 'desc' }] }))), ['PED-1003', 'PED-1004', 'PED-1001', 'PED-1002']);
  assert.deepEqual(ids(await query('ana', body('order', { orderBy: [{ property: 'amount', direction: 'asc' }] }))), ['PED-1002', 'PED-1001', 'PED-1004', 'PED-1003']);
  assert.deepEqual(ids(await query('ana', { ...amount(), filters: [eq('amount', { type: 'decimal', value: '5000' }, 'gt')] })), ['PED-1003']);
  // Filtering by id of a prohibited line is indistinguishable to filter by an id that does not exist.
  const hidden = await query('ana', body('order', { filters: [eq('orderId', str('PED-1006'))] }));
  const missing = await query('ana', body('order', { filters: [eq('orderId', str('PED-9999'))] }));
  assert.deepEqual([hidden.items, hidden.page.nextCursor], [missing.items, missing.page.nextCursor]);
  assert.deepEqual(hidden.items, []);
  // For those who can see everything, extremes exist.
  assert.deepEqual(ids(await query('dan', body('order', { orderBy: [{ property: 'amount', direction: 'desc' }], limit: 2 }))), ['PED-1003', 'PED-1006']);
  assert.deepEqual(ids(await query('eva', body('order', { orderBy: [{ property: 'amount', direction: 'asc' }] }))), ['PED-1007', 'PED-1005', 'PED-1008', 'PED-1006']);
  // text and textual order (collation C), with tie by id.
  assert.deepEqual(ids(await query('dan', body('order', { filters: [eq('status', str('del'), 'contains')], orderBy: [{ property: 'status', direction: 'asc' }] }))), ['PED-1002', 'PED-1004', 'PED-1006', 'PED-1008', 'PED-1007']);
  assert.deepEqual(ids(await query('ana', body('order', { filters: [eq('status', str('del'), 'contains')], orderBy: [{ property: 'status', direction: 'asc' }] }))), ['PED-1002', 'PED-1004']);
});

test('"there are more pages" counts only authorized objects: the forbidden have not seen page or cursor', async () => {
  const sizes: number[] = [];
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page: ObjectPage = await query('ana', body('order', { limit: 3, cursor }));
    sizes.push(page.items.length);
    seen.push(...ids(page));
    cursor = page.page.nextCursor;
    pages++;
  } while (cursor && pages < 10);
  assert.deepEqual(sizes, [3, 1]);
  assert.deepEqual(seen, REGIONS.BR);
  // Exact limit: 4 authorized and limit 4 have no continuation, and the gross count (8) never comes to light.
  const exact = await query('ana', body('order', { limit: 4 }));
  assert.equal(exact.page.nextCursor, null);
  assert.ok(!('total' in exact) && !('count' in exact.page));
  assert.notEqual((await query('ana', body('order', { limit: 3 }))).page.nextCursor, null);
});

test('count and facet use only the authorized set: zero for the forbidden, and nothing that the line filter hides', async () => {
  assert.deepEqual([await count('ana', 'order'), await count('eva', 'order'), await count('dan', 'order'), await count('bia', 'order')], [{ count: 4 }, { count: 4 }, { count: 8 }, { count: 8 }]);
  assert.deepEqual(await count('ana', 'order', [eq('status', str('delayed'))]), { count: 2 });
  assert.deepEqual(await count('dan', 'order', [eq('status', str('delayed'))]), { count: 4 });
  assert.deepEqual(await count('ana', 'order', [eq('orderId', str('PED-1006'))]), { count: 0 });
  // Type without rule, or outside the subject's rule: nonexistent indistinguishable type (404); rule without property is 403.
  for (const [who, typeId] of [['cid', 'order'], ['zoe', 'order'], ['bia', 'customer'], ['zoe', 'customer'], ['bia', 'inexistente']]) {
    const result = await count(who!, typeId!);
    assert.ok(result instanceof Denied && result.refusal.status === 404, `${who}/${typeId}`);
  }
  assert.ok((await count('wil', 'order')) instanceof Denied && ((await count('wil', 'order')) as Denied).refusal.status === 403);
  // Faceta: ana only sees BR; eva, the rest; hidden values never appear.
  assert.deepEqual(await facet('ana', 'order', 'region'), { values: [{ value: { type: 'string', value: 'BR' }, count: 4 }], partial: false });
  assert.deepEqual(await facet('eva', 'order', 'region'), { values: [{ value: { type: 'string', value: 'AR' }, count: 2 }, { value: { type: 'string', value: 'CL' }, count: 2 }], partial: false });
  const status = await facet('dan', 'order', 'status');
  assert.ok(!(status instanceof Denied));
  assert.deepEqual(status.values.map(entry => [(entry.value as { value: string }).value, entry.count]), [['delayed', 4], ['open', 2], ['delivered', 1], ['shipped', 1]]);
  // Property prohibited or nonexistent on the facet: same 400.
  for (const property of ['orderedAt', 'inexistente']) assert.equal((await refusalOf(facet('ana', 'order', property))).status, 400, property);
  assert.equal((await refusalOf(facet('bia', 'order', 'customerId'))).status, 400);
  assert.equal((await refusalOf(w.run(A, s => w.ontology.facetObjects(s, human('dan'), { type: typeRef('order'), property: 'status', limit: 0 }, ctx)))).status, 400);
  // Null values group as null typed; count and facet agree.
  const priority = await facet('dan', 'order', 'priority');
  assert.ok(!(priority instanceof Denied));
  assert.deepEqual(priority.values, [{ value: { type: 'null', value: null }, count: 8 }]);
});

test('Order -> Customer does not inherit permission: anyone who reads the Order does not receive the Customer, nor does the campo-chave if the policy omits it, nor does the relationship', async () => {
  // bia reads Order (without customerId and supplierId) and has no rule about Customer.
  const order = await getRecord('bia', 'order:PED-1001');
  assert.deepEqual(Object.keys(order.properties).sort(), ['amount', 'orderId', 'promisedDate', 'region', 'status']);
  for (const hidden of [get('bia', 'customer:C-001'), refused('bia', body('customer')), count('bia', 'customer'), facet('bia', 'customer', 'region')]) {
    const outcome = await hidden;
    const refusal = outcome instanceof Denied ? outcome.refusal : (outcome as { status?: number });
    assert.equal(refusal.status, 404);
  }
  const relation = await relationId('customerId', 'order:PED-1001', 'customer:C-001');
  assert.equal(await relationStatus('bia', relation), 404, 'bia: without Customer and without key');
  // cid reads the entire Customer and has no rule about Order: the relationship also disappears (the two tips count).
  assert.equal((await getRecord('cid', 'customer:C-001')).properties.creditLimit!.type, 'decimal');
  assert.equal(await relationStatus('cid', relation), 404, 'cid: reads the target, not the source');
  // ana reads both tips (the order is BR and the client has no filter): sees the relationship; and the customer never sees creditLimit.
  assert.equal(await relationStatus('ana', relation), 200);
  assert.deepEqual(Object.keys((await getRecord('ana', 'customer:C-001')).properties).sort(), ['customerId', 'name', 'region', 'segment']);
  // Request that ana cannot see (AR): the relationship even disappears with the readable Customer.
  assert.equal(await relationStatus('ana', await relationId('customerId', 'order:PED-1005', 'customer:C-003')), 404);
  // The Order type, read by bia, does not declare the relationship (propriedade-chave is not visible to it); ana sees it.
  const bia = await w.run(A, s => w.ontology.getTypeVersion(s, human('bia'), 'order', 'v1', ctx));
  const ana = await w.run(A, s => w.ontology.getTypeVersion(s, human('ana'), 'order', 'v1', ctx));
  assert.ok(!(bia instanceof Denied) && !(ana instanceof Denied));
  assert.deepEqual(bia.relations, []);
  assert.deepEqual(ana.relations.map(entry => entry.name), ['customerId', 'supplierId']);
  assert.ok(!bia.properties.some(property => property.column.name === 'customerId'));
  // cid sees Customer but not Order: type Delivery/Order is 404 for him.
  assert.ok((await w.run(A, s => w.ontology.getTypeVersion(s, human('cid'), 'order', 'v1', ctx))) instanceof Denied);
});

async function relationId(name: string, source: string, target: string): Promise<string> {
  const { relationIdOf } = await import('../../src/index.ts');
  return relationIdOf(name, source, target);
}
async function relationStatus(who: string, id: string, tenant = A): Promise<number> {
  const result = await w.run(tenant, s => w.ontology.getRelation(s, human(who, tenant), id, ctx));
  return result instanceof Denied ? result.refusal.status : 200;
}

test('by id, prohibited object and nonexistent object respond equal (404); permission without property is 403', async () => {
  const hidden = await get('ana', 'order:PED-1006');
  const missing = await get('ana', 'order:PED-9999');
  assert.ok(hidden instanceof Denied && missing instanceof Denied);
  assert.deepEqual([hidden.refusal.status, hidden.refusal.code, hidden.refusal.details], [404, 'not_found', []]);
  assert.deepEqual([missing.refusal.status, missing.refusal.code, missing.refusal.details], [404, 'not_found', []]);
  for (const id of ['customer:C-001', 'order', 'x:y', 'order:', '::', 'order::zz']) assert.equal(((await get('zoe', id)) as Denied).refusal.status, 404, id);
  const wil = await get('wil', 'order:PED-1001');
  assert.ok(wil instanceof Denied && wil.refusal.status === 403);
  const visible = await getRecord('ana', 'order:PED-1001');
  assert.ok(isValid('ObjectRecord', visible));
  assert.deepEqual([visible.state, visible.object.revision, visible.object.typeId], ['fresh', 1, 'order']);
  // Same object, other tenant: the id exists in both, each sees its own and what does not exist in B is 404.
  assert.equal((await getRecord('ana', 'order:PED-1001', B)).object.resource.tenantId, B);
});

test('cursor: adulterate the PRIMEIRO signature character, exchange subject, policy, filter, order, purpose or tenant is refused; expired is expired', async () => {
  const first = await query('dan', body('order', { limit: 3, orderBy: [{ property: 'amount', direction: 'asc' }] }));
  const cursor = first.page.nextCursor!;
  assert.ok(cursor);
  const next = await query('dan', body('order', { limit: 3, orderBy: [{ property: 'amount', direction: 'asc' }], cursor }));
  assert.equal(next.items.length, 3);
  const cursorFault = (reason: string) => (error: { details?: unknown[] }) => JSON.stringify(error.details) === JSON.stringify(detail('cursor', reason));
  const same = { limit: 3, orderBy: [{ property: 'amount', direction: 'asc' }] };
  // Signature: Exchange PRIMEIRO character (the latter load fill bits from base64url).
  const [payload, signature] = cursor.split('.') as [string, string];
  const flipped = `${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
  assert.ok(cursorFault('invalid')(await refused('dan', body('order', { ...same, cursor: flipped }))));
  // Body tampered with the old signature.
  const doctored = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), n: 0, s: 'bia' })).toString('base64url');
  assert.ok(cursorFault('invalid')(await refused('dan', body('order', { ...same, cursor: `${doctored}.${signature}` }))));
  // Another subject (bia reads the same type without line filter, so the query is the same).
  assert.ok(cursorFault('invalid')(await refused('bia', body('order', { ...same, cursor }))));
  // Another filter, another order, other properties and another type.
  assert.ok(cursorFault('invalid')(await refused('dan', body('order', { ...same, filters: [eq('status', str('open'))], cursor }))));
  assert.ok(cursorFault('invalid')(await refused('dan', body('order', { limit: 3, orderBy: [{ property: 'amount', direction: 'desc' }], cursor }))));
  assert.ok(cursorFault('invalid')(await refused('dan', body('order', { ...same, select: ['orderId', 'status'], cursor }))));
  assert.ok(cursorFault('invalid')(await refused('dan', { ...body('delivery', { select: ['deliveryId'], orderBy: [{ property: 'deliveryId', direction: 'asc' }], limit: 3 }), cursor })));
  // Another tenant: The same installation key signs on both, but the tenant connection differs.
  assert.ok(cursorFault('invalid')(await refused('dan', body('order', { ...same, cursor }, B), B)));
  // Another purpose of cursor with the same link: none of the other three are valid.
  const { signCursor } = await import('@datacube/search');
  const binding = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, string | number | null>;
  const { v: _v, n: _n, e: _e, ...bound } = binding;
  for (const purpose of ['search-cursor', 'result-cursor', 'object-cursor'] as const) {
    const forged = signCursor(w.cursorKey, purpose, bound as Record<string, string | null>, 3, Date.now() + 60_000);
    assert.ok(cursorFault('invalid')(await refused('dan', body('order', { ...same, cursor: forged }))), purpose);
  }
  // New policy (any publication changes version): the cursor has won, restart.
  await w.rule(A, { policyId: 'qualquer-outra', subject: { kind: 'human', id: 'nobody' }, resource: { kind: 'dataset' }, operations: ['read'] });
  assert.ok(cursorFault('expired')(await refused('dan', body('order', { ...same, cursor }))));
  // Validity: with the clock ahead of the TTL, expired.
  const fresh = (await query('dan', body('order', { ...same }))).page.nextCursor!;
  w.clock.current = new Date(w.clock.current.getTime() + 601_000);
  assert.ok(cursorFault('expired')(await refused('dan', body('order', { ...same, cursor: fresh }))));
  w.clock.current = new Date();
});

test('malformed body, type of other scope and unknown version of the type', async () => {
  assert.equal((await refused('dan', { type: typeRef('order') })).status, 400);
  assert.equal((await refused('dan', { ...body('order'), extra: 1 })).status, 400);
  assert.equal((await refused('dan', { ...body('order'), limit: 1001 })).status, 400);
  assert.equal((await refused('dan', { ...body('order'), select: [] })).status, 400);
  assert.equal((await refused('dan', { ...body('order'), orderBy: [] })).status, 400);
  assert.equal((await refused('dan', { ...body('order'), type: { ...typeRef('order'), workspaceId: 'outro' } })).status, 403);
  assert.equal((await refused('dan', { ...body('order'), type: { ...typeRef('order'), tenantId: B } })).status, 403);
  assert.equal((await refused('dan', { ...body('order'), type: { ...typeRef('order'), kind: 'dataset' } })).status, 400);
  assert.equal((await refused('dan', { ...body('order'), type: typeRef('order', A, 'v7') })).status, 404);
  assert.equal((await refused('dan', { ...body('order'), type: typeRef('order', A, 'latest') })).status, 400);
  assert.equal((await refused('dan', { ...body('order'), type: typeRef('Order!', A) })).status, 400);
});

test('tenant B sees nothing of A: by id, query, count, cursor and relation (same identifiers on both sides)', async () => {
  // An object that only exists in A: a new Order snapshot with PED-9001.
  const orders = await w.run(A, s => s.query<{ dataset_id: string }>("SELECT dataset_id FROM dados.datasets WHERE snapshot_id = 's1' AND schema_def::text LIKE '%orderedAt%'"));
  const orderDataset = orders.rows[0]!.dataset_id;
  const { fixtureRows, fixtureSchemas } = await import('../../src/fixture.ts');
  const extra = [...fixtureRows().orders, [str('PED-9001'), str('C-001'), str('S-01'), str('open'), { type: 'decimal', value: '1.00' }, str('BR'), { type: 'date', value: '2026-09-01' }, { type: 'date', value: '2026-09-02' }]] as never;
  await w.commit(A, orderDataset, { expected: 's1', next: 's2', rows: extra, schema: fixtureSchemas.orders, digestChar: '5' });
  await w.project(A);
  assert.ok(!(await get('dan', 'order:PED-9001')  instanceof Denied));
  assert.ok((await get('dan', 'order:PED-9001', B)) instanceof Denied);
  assert.equal(ids(await query('dan', body('order', {}, B), B)).includes('PED-9001'), false);
  assert.deepEqual([await count('dan', 'order'), await count('dan', 'order', [], B)], [{ count: 9 }, { count: 8 }]);
  assert.deepEqual((await facet('dan', 'order', 'status', [], B) as { values: Array<{ count: number }> }).values.reduce((total, entry) => total + entry.count, 0), 8);
  // The A cursor is not valid in B and the A relationship id does not exist in B.
  const page = await query('dan', body('order', { limit: 2 }));
  assert.ok(page.page.nextCursor);
  assert.equal((await refused('dan', body('order', { limit: 2, cursor: page.page.nextCursor }, B), B)).status, 400);
  const relation = await relationId('customerId', 'order:PED-9001', 'customer:C-001');
  assert.equal(await relationStatus('dan', relation, A), 404, 'dan does not read Customer');
  assert.equal(await relationStatus('ana', relation, A), 200);
  assert.equal(await relationStatus('ana', relation, B), 404);
  // The search for B doesn't bring an A object.
  const search = await w.run(B, s => w.search.query(s, human('dan', B), { q: 'PED-9001' }, ctx));
  assert.deepEqual(search.items, []);
});

test('type rule omitting the identifier property: 403 in query, id reading, count, facet and type definition; the relationship disappears and no key leaks', async () => {
  // gil reads the Customer only by name, segment and region (without customerId, which is the key) and the entire Order.
  await w.rule(A, { policyId: 'gil-customer', subject: { kind: 'human', id: 'gil' }, resource: { kind: 'object-type', id: 'customer' }, operations: ['read'], allowedColumns: ['name', 'segment', 'region'] });
  await w.rule(A, { policyId: 'gil-order', subject: { kind: 'human', id: 'gil' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], allowedColumns: everyOrderColumn });
  const status = (outcome: unknown): number => (outcome instanceof Denied ? outcome.refusal.status : 200);
  const refusal = await refused('gil', body('customer', { select: ['name'], orderBy: [{ property: 'name', direction: 'asc' }] }));
  assert.deepEqual([refusal.status, refusal.code], [403, 'forbidden']);
  assert.equal(status(await get('gil', 'customer:C-001')), 403);
  assert.equal(status(await count('gil', 'customer')), 403);
  assert.equal(status(await facet('gil', 'customer', 'region')), 403);
  assert.equal(status(await w.run(A, s => w.ontology.getTypeVersion(s, human('gil'), 'customer', 'v1', ctx))), 403);
  // The Order-> Customer ratio: the target is not readable to gil (without the key), so the relationship even disappears with the readable Order.
  assert.equal(await relationStatus('gil', await relationId('customerId', 'order:PED-1001', 'customer:C-001')), 404);
  assert.equal((await getRecord('gil', 'order:PED-1001')).object.objectId, 'order:PED-1001', 'the Order, which he reads, follows legible');
  // The Order type read by gil does not state the relationship to a Customer that it cannot read.
  const order = await w.run(A, s => w.ontology.getTypeVersion(s, human('gil'), 'order', 'v1', ctx));
  assert.ok(!(order instanceof Denied));
  assert.deepEqual(order.relations, [], 'gil also does not read the Supplier: no relationship declared for unreadable type');
  // The search does not show Customer either: the rule does not release the identifier property.
  const found = (await w.run(A, s => w.search.query(s, human('gil'), { q: 'customer' }, ctx))).items.map(item => `${item.resource.kind}/${item.resource.id}`);
  assert.ok(!found.some(entry => entry.startsWith('object/customer:')), found.join(','));
  // None of the above answers carried the key to a Customer.
  assert.ok(!JSON.stringify(refusal).includes('customer:C-'));
  // With the identifier property released, the same subject reads (it was the rule he commanded).
  await w.rule(A, { policyId: 'gil-customer', subject: { kind: 'human', id: 'gil' }, resource: { kind: 'object-type', id: 'customer' }, operations: ['read'], allowedColumns: ['customerId', 'name'] });
  assert.deepEqual(ids(await query('gil', body('customer', { select: ['customerId', 'name'], orderBy: [{ property: 'customerId', direction: 'asc' }] }))), ['C-001', 'C-002', 'C-003', 'C-004']);
});

test('who does not read the source dataset does not learn what is neither snapshot: ObjectRef, relation and font of the type come opaque; who reads sees the real; the opaque changes with snapshot', async () => {
  const datasetId = datasetIdsOf(A).orders;
  // Ana reads objects from Order but not the dataset (her rule is only about the type); the modeler reads both.
  const asModeler = async (objectId: string): Promise<ObjectRecord> => unwrap(await w.run(A, s => w.ontology.getObject(s, modelerIdentity(), objectId, ctx)));
  const reader = await getRecord('ana', 'order:PED-1001');
  const full = await asModeler('order:PED-1001');
  assert.deepEqual([full.object.sourceSnapshot.resource.id, full.object.sourceSnapshot.snapshotId], [datasetId, 's1']);
  const redacted = reader.object.sourceSnapshot;
  assert.ok(isValid('ObjectRecord', reader));
  assert.notEqual(redacted.resource.id, datasetId);
  assert.match(redacted.resource.id, /^ds-[0-9a-f]{24}$/);
  assert.match(redacted.snapshotId, /^sn-[0-9a-f]{24}$/);
  assert.notEqual(redacted.digest, full.object.sourceSnapshot.digest);
  assert.ok(!JSON.stringify(reader).includes(datasetId) && !JSON.stringify(reader).includes('"s1"'), 'none of the actual dataset in the answer');
  // Stable for the same snapshot (serve to compare readings); the rest of ObjectRef (id, revision) remains true.
  assert.deepEqual((await getRecord('ana', 'order:PED-1001')).object, reader.object);
  assert.deepEqual([reader.object.objectId, reader.object.revision], [full.object.objectId, full.object.revision]);
  // Query: All items on the page come opaque to ana and real to the modeler.
  const page = await query('ana', body('order'));
  assert.ok(page.items.every(item => item.object.sourceSnapshot.resource.id.startsWith('ds-')));
  assert.ok(unwrap(await w.run(A, s => w.ontology.queryObjects(s, modelerIdentity(), body('order'), ctx))).items.every(item => item.object.sourceSnapshot.resource.id === datasetId));
  // Relationship: the two ends, opaque for ana (Customer comes from another dataset: another opaque value).
  const relation = unwrap(await w.run(A, s => w.ontology.getRelation(s, human('ana'), relationIdOf('customerId', 'order:PED-1001', 'customer:C-001'), ctx)));
  assert.ok(relation.source.sourceSnapshot.resource.id.startsWith('ds-') && relation.target.sourceSnapshot.resource.id.startsWith('ds-'));
  assert.notEqual(relation.source.sourceSnapshot.resource.id, relation.target.sourceSnapshot.resource.id);
  assert.equal(JSON.stringify(relation).includes(datasetIdsOf(A).customers), false);
  // Definition of type: the source of each property and the source of the projection.
  const typeForAna = unwrap(await w.run(A, s => w.ontology.getTypeVersion(s, human('ana'), 'order', 'v1', ctx)));
  const typeForModeler = unwrap(await w.run(A, s => w.ontology.getTypeVersion(s, modelerIdentity(), 'order', 'v1', ctx)));
  assert.equal(typeForModeler.projection.source.resource.id, datasetId);
  assert.ok(typeForAna.projection.source.resource.id.startsWith('ds-') && typeForAna.projection.source.snapshotId.startsWith('sn-'));
  assert.ok(typeForAna.properties.filter(property => property.owner === 'source').every(property => property.source?.id === typeForAna.projection.source.resource.id));
  assert.ok(!JSON.stringify(typeForAna).includes(datasetId));
  // The opaque value follows the snapshot: a new snapshot changes the value that the reader without access sees (the comparison between readings remains possible).
  const { fixtureRows, fixtureSchemas } = await import('../../src/fixture.ts');
  const changed = fixtureRows().orders.map(row => ((row[0] as { value: string }).value === 'PED-1001' ? [row[0]!, row[1]!, row[2]!, row[3]!, { type: 'decimal' as const, value: '1.00' }, row[5]!, row[6]!, row[7]!] : row));
  await w.commit(A, datasetId, { expected: 's2', next: 's3', rows: changed, schema: fixtureSchemas.orders, digestChar: '6' });
  await w.project(A);
  const after = await getRecord('ana', 'order:PED-1001');
  assert.notEqual(after.object.sourceSnapshot.snapshotId, redacted.snapshotId);
  assert.equal((await asModeler('order:PED-1001')).object.sourceSnapshot.snapshotId, 's3');
  // With reading the dataset granted, the same subject begins to see the real.
  await w.rule(A, { policyId: 'ana-dataset-orders', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['orderId'] });
  assert.equal((await getRecord('ana', 'order:PED-1001')).object.sourceSnapshot.resource.id, datasetId);
});
