// F2-SEC-02 · authorized reading in new consumers of F2: object, search, count, memory and recovered text. Anyone who does not see does not receive value, ID, count or bytes to the model.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { hiddenQuestions } from '../../evals/acl/cases.ts';
import { agentSpec, ask, ensure, idem, objectQuery, objectSource, ok, ref, str, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';
import { modelControl } from './support/model.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

test('F2-SEC-02 object: ana reads the application without value or client; bob and tenant B receive 404 equal to nonexistent', async () => {
  const ana = await t.api.get('/v1/objects/order:PED-1002', { token: tokenOf(t, w, 'ana') });
  assert.equal(ana.status, 200, ana.raw);
  assert.deepEqual(Object.keys(ana.body.properties).filter(name => ['amount', 'customerId', 'supplierId'].includes(name)), []);
  assert.ok(!ana.raw.includes('800.50') && !ana.raw.includes('C-001'));
  const missing = await t.api.get('/v1/objects/order:PED-0000', { token: tokenOf(t, w, 'carol') });
  for (const token of [tokenOf(t, w, 'bob'), tokenOf(t, w, 'zed', w.tenantB)]) {
    const hidden = await t.api.get('/v1/objects/order:PED-1002', { token });
    assertProblem(hidden, 404, 'not_found');
    assert.deepEqual({ ...hidden.body, requestId: '' }, { ...missing.body, requestId: '' });
  }
  assertProblem(await t.api.get('/v1/objects/customer:C-001', { token: tokenOf(t, w, 'ana') }), 404, 'not_found');
});

test('F2-SEC-02 object query: filter by prohibited field does not reveal bit, bob gets zero and order by forbidden field is refused', async () => {
  const ana = tokenOf(t, w, 'ana');
  const filtered = await t.api.post('/v1/objects:query', { token: ana, body: objectQuery(w.tenantA, 'order', { filters: [{ property: 'amount', operator: 'gt', value: { type: 'decimal', value: '1000.00' } }] }) });
  assert.ok(filtered.status >= 400 && filtered.status < 500, `filter by prohibited field answered ${filtered.status}`);
  const ordered = await t.api.post('/v1/objects:query', { token: ana, body: objectQuery(w.tenantA, 'order', { orderBy: [{ property: 'amount', direction: 'asc' }] }) });
  assert.ok(ordered.status >= 400 && ordered.status < 500, `order by forbidden field replied ${ordered.status}`);
  const bob = await t.api.post('/v1/objects:query', { token: tokenOf(t, w, 'bob'), body: objectQuery(w.tenantA, 'order') });
  assert.ok(bob.status === 404 || (bob.status === 200 && bob.body.items.length === 0), bob.raw);
});

test('F2-SEC-02 search and count: bob finds no object or tells nothing; the ana count is only of what she sees and does not accept measure on forbidden field', async () => {
  const bob = tokenOf(t, w, 'bob');
  const search = await t.api.get('/v1/search?q=PED-1002', { token: bob });
  assert.equal(search.status, 200, search.raw);
  assert.ok(!search.raw.includes('PED-1002'), 'bob search without object');
  const count = (token: string, measures: unknown[]) => t.api.post('/v1/objects:aggregate', { token, body: { type: ref(w.tenantA, 'object-type', 'order', 'v1'), filters: [], measures } });
  const hidden = await count(bob, [{ op: 'count' }]);
  assert.ok(hidden.status === 404 || (hidden.status === 200 && JSON.stringify(hidden.body.groups).replace(/[^0-9]/g, '') === '0' ) || hidden.status === 403, `bob told: ${hidden.raw.slice(0, 200)}`);
  const sum = await count(tokenOf(t, w, 'ana'), [{ op: 'sum', property: 'amount' }]);
  assert.ok(sum.status >= 400 && sum.status < 500, `sum on forbidden field answered ${sum.status}`);
});

test('F2-SEC-02 memory: 30 questions from who does not see the object = zero source, zero byte to the model and zero memory in the recall', async () => {
  const carol = tokenOf(t, w, 'carol');
  const bob = tokenOf(t, w, 'bob');
  const visible = await objectSource(t, tokenOf(t, w, 'ana'), 'delivery:ENT-01');
  await modelControl.reset();
  const agent = ok(await t.api.post('/v1/agents', { token: carol, body: agentSpec(`acl-${w.round}`, w.provider!.policyId), headers: idem('agent-acl') }), 201, 'agente ACL');
  const agentId: string = agent.ref?.id ?? agent.id;
  // bob can't even create conversation (no rule): every question ends in refusal without calling the template.
  for (const question of hiddenQuestions) {
    const out = await ask(t, w, bob, agentId, 'ask', question, [visible.source]);
    assert.ok(out.reply.status >= 400 && out.reply.status < 500, `${question}: respondeu ${out.reply.status}`);
  }
  assert.equal((await modelControl.observed()).calls, 0, 'zero calls to the model');
  const recall = await t.api.post('/v1/memories:recall', { token: bob, body: { query: 'respostas', scope: 'personal', binding: null, limit: 10 } });
  assert.ok(recall.status === 404 || recall.status === 403 || (recall.status === 200 && JSON.stringify(recall.body).includes('"items":[]') || recall.status === 200 && !recall.raw.includes('Prefiro')), recall.raw);
});

test('F2-SEC-02 recovered text: what goes to the model on ana request does not contain the order value nor the client it does not see', async () => {
  const ana = tokenOf(t, w, 'ana');
  const order = await objectSource(t, ana, 'order:PED-1002');
  await modelControl.reset();
  const out = await ask(t, w, ana, w.provider!.agentId, 'explain', 'Explique o pedido PED-1002.', [order.source]);
  assert.equal(out.reply.status, 200, out.reply.raw);
  const seen = await modelControl.observed();
  assert.ok(seen.calls >= 1);
  assert.ok(!seen.lastBody.includes('800.50') && !seen.lastBody.includes('C-001'), 'prohibited fields did not reach the model');
  void str;
});
