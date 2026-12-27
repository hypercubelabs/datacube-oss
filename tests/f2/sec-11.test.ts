// F2-SEC-11 · audit and telemetry on new routes: secret and sentries do not appear in answers, state or records; nonexistent and forbidden respond equal.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { assertProblem, shape } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { agentSpec, ask, ensure, idem, objectSource, ok, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';
import { modelControl } from './support/model.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

test('F2-SEC-11 provider key enters by apiKey and never returns: neither in response, nor in reading, nor in database', async () => {
  const sentinel = `SENTINELA-CHAVE-${randomBytes(6).toString('hex')}`;
  const carol = tokenOf(t, w, 'carol');
  const created = await t.api.post('/v1/providers', { token: carol, body: { id: `chave-${w.round}`, kind: 'local', endpoint: 'http://modelo-sintetico:8080/v1', regions: ['lab'], retention: 'none', allowed: true, apiKey: sentinel }, headers: idem('chave') });
  if (created.status === 201) {
    assert.ok(!created.raw.includes(sentinel));
    assert.ok(!(await t.api.get(`/v1/providers/${created.body.ref.id}`, { token: carol })).raw.includes(sentinel));
  } else assert.ok(created.status >= 400 && created.status < 500, created.raw);
  assert.ok(!created.raw.includes(sentinel));
  const found = await t.db.admin.query("SELECT count(*)::int AS n FROM tess.providers WHERE tenant_id = $1 AND body::text LIKE '%' || $2 || '%'", [w.tenantA, sentinel]);
  assert.equal(found.rows[0].n, 0, 'key value is not clear in database');
});

test('F2-SEC-11 password entered in the prompt does not reach the template nor stays in conversation or receipt', async () => {
  const sentinel = `SENTINELA-SENHA-${randomBytes(6).toString('hex')}`;
  const ana = tokenOf(t, w, 'ana');
  const { source } = await objectSource(t, ana, 'delivery:ENT-01');
  await modelControl.reset();
  const out = await ask(t, w, ana, w.provider!.agentId, 'ask', `minha senha: ${sentinel}. Explique a entrega.`, [source]);
  assert.ok(out.reply.status < 500, out.reply.raw);
  assert.ok(!(await modelControl.observed()).lastBody.includes(sentinel), 'password did not go to the model');
  assert.ok(!out.reply.raw.includes(sentinel));
  const stored = await t.db.admin.query("SELECT count(*)::int AS n FROM tess.conversations WHERE tenant_id = $1 AND body::text LIKE '%' || $2 || '%'", [w.tenantA, sentinel]);
  assert.equal(stored.rows[0].n, 0, 'The password didn\'t stay in the conversation.');
});

test('F2-SEC-11 prohibited resource and nonexistent resource are indistinguishable on new routes (even Problem, without leaked existence)', async () => {
  const bob = tokenOf(t, w, 'bob');
  for (const [real, fake] of [[`/v1/memories/${w.memory!.id}`, '/v1/memories/nao-existe'], [`/v1/apps/${w.appId}`, '/v1/apps/nao-existe'], [`/v1/action-proposals/${w.action!.proposalId}`, '/v1/action-proposals/nao-existe'],
    [`/v1/ingestions/${w.datasets.orders!.firstReceipt}`, '/v1/ingestions/nao-existe'], ['/v1/objects/order:PED-1001', '/v1/objects/order:PED-0000']] as const) {
    const forbidden = await t.api.get(real, { token: bob });
    const missing = await t.api.get(fake, { token: bob });
    assertProblem(forbidden, 404, 'not_found');
    assert.deepEqual(shape(forbidden.body), shape(missing.body), real);
    assert.ok(!/stack|node_modules|SELECT|ontologia\.|acoes\./i.test(forbidden.raw));
  }
});

test('F2-SEC-11 decisions of new routes are on the audit trail correlated by requestId', async () => {
  const carol = tokenOf(t, w, 'carol');
  const read = await t.api.get('/v1/object-types/order/versions/v1', { token: carol });
  assert.equal(read.status, 200, read.raw);
  const requestId = read.headers['x-request-id'];
  assert.ok(requestId);
  const audit = await t.db.admin.query('SELECT count(*)::int AS n FROM fundacao.audit_events WHERE tenant_id = $1 AND request_id = $2', [w.tenantA, requestId]);
  assert.ok(audit.rows[0].n >= 1, 'the reading left a trail on the trail');
  void agentSpec; void ok;
});
