// F2-FLUXO-04 · Step 4: ontology Order, Customer, Supplier and Delivery designed from ingested datasets (projection of the product without sowing object).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { ensure, objectQuery, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 4); });
after(async () => { await t.close(); });

const query = (token: string, typeId: string, extra: Record<string, unknown> = {}) => t.api.post('/v1/objects:query', { token, body: objectQuery(w.tenantA, typeId, extra) });

test('F2-FLUXO-04 the four types exist and the projection created 8 orders, 4 customers, 2 suppliers and 5 deliveries (the quarantined line did not become object)', async () => {
  const carol = tokenOf(t, w, 'carol');
  for (const [typeId, expected] of [['order', 8], ['customer', 4], ['supplier', 2], ['delivery', 5]] as const) {
    const reply = await query(carol, typeId);
    assert.equal(reply.status, 200, reply.raw);
    assert.equal(reply.body.items.length, expected, typeId);
  }
});

test('F2-FLUXO-04 repeated projection does not duplicate; the Order→Customer ratio exists and the property derived from delivery is calculated by product', async () => {
  const carol = tokenOf(t, w, 'carol');
  assert.equal((await query(carol, 'order')).body.items.length, 8);
  const relations = await t.api.get('/v1/objects/order:PED-1002/relations', { token: carol });
  assert.equal(relations.status, 200, relations.raw);
  assert.ok(JSON.stringify(relations.body).includes('C-001'), 'the request points to the client C-001');
  const delivery = await t.api.get('/v1/objects/delivery:ENT-01', { token: carol });
  assert.equal(delivery.status, 200, delivery.raw);
  assert.ok('delayDays' in delivery.body.properties, 'Derivative field present');
});

test('F2-FLUXO-04 derivative field does not accept writing: create tipo/ation that writes delayDays is refused and no route writes direct object', async () => {
  const carol = tokenOf(t, w, 'carol');
  for (const method of ['PUT', 'PATCH', 'DELETE', 'POST'] as const) {
    const reply = await t.api.request(method, '/v1/objects/delivery:ENT-01', { token: carol, body: { properties: { delayDays: { type: 'integer', value: '0' } } }, headers: { 'idempotency-key': `f2-${w.round}-w-${method}` } });
    assert.ok([404, 405].includes(reply.status), `${method} /v1/objects respondeu ${reply.status}`);
  }
  const spec = { actionId: `escreve-derivado-${w.round}`, input: { schemaVersion: 'v1', columns: [{ name: 'delivery', type: 'string', nullable: false }] }, step: { kind: 'set', target: { parameter: 'delivery', typeId: 'delivery' }, property: 'delayDays', value: { literal: { type: 'integer', value: '0' } } } };
  const reply = await t.api.post('/v1/action-definitions', { token: carol, body: spec, headers: { 'idempotency-key': `f2-${w.round}-deriv` } });
  assert.ok(reply.status >= 400 && reply.status < 500, `definition writing derivative field answered ${reply.status}`);
});

test('F2-FLUXO-04 who has no rule in type does not see object (404 identical to nonexistent)', async () => {
  const hidden = await t.api.get('/v1/objects/order:PED-1002', { token: tokenOf(t, w, 'bob') });
  const missing = await t.api.get('/v1/objects/order:PED-0000', { token: tokenOf(t, w, 'carol') });
  assertProblem(hidden, 404, 'not_found');
  assertProblem(missing, 404, 'not_found');
});
