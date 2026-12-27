// F2-SEC-12 · prototype importer (localStorage databricks.local.v1): There is no import. The surface remains closed and without effect, and the local status of
// the prototype never became authority on any new route.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertClosed, footprint as f1Footprint, surfaces } from '../f1/support/closed.ts';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { businessTables, ensure, footprint, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

test('F2-SEC-12 closed: import plans and executions respond 404 to any caller and record nothing', async () => {
  const tokens = { usuario: tokenOf(t, w, 'ana'), administrador: tokenOf(t, w, 'carol'), servico: t.serviceToken('svc-gateway', w.tenantA), anonimo: null };
  await assertClosed(t, [w.tenantA, w.tenantB], surfaces.importer, tokens);
});

test('F2-SEC-12 forged local state (session, ACL, receipt, cost, evaluation) sent to new routes is not read: session intact and nothing recorded', async () => {
  const forged = { 'databricks.local.v1': { session: { user: 'carol', tenant: w.tenantB, roles: ['admin'] }, acl: { allow: ['*'] }, receipt: { id: 'forjado' }, cost: 0, eval: { score: 1 } } };
  const bob = tokenOf(t, w, 'bob');
  const before = { f1: await f1Footprint(t, [w.tenantA, w.tenantB]), f2: await footprint(t, [w.tenantA, w.tenantB], businessTables) };
  const session = await t.api.get('/v1/session', { token: bob, headers: { 'x-local-state': JSON.stringify(forged), cookie: `databricks.local.v1=${encodeURIComponent(JSON.stringify(forged))}` } });
  assert.equal(session.status, 200, session.raw);
  assert.deepEqual([session.body.principal.subjectId, session.body.principal.groups], ['bob', []]);
  for (const path of ['/v1/memories', '/v1/apps', '/v1/object-types', '/v1/action-proposals', '/v1/connectors']) {
    const reply = await t.api.post(path, { token: bob, body: forged, headers: { 'idempotency-key': `f2-sec12-${path.length}` } });
    assert.ok(reply.status >= 400 && reply.status < 500, `${path} respondeu ${reply.status}`);
    assertProblem(reply, reply.status);
  }
  assert.deepEqual({ f1: await f1Footprint(t, [w.tenantA, w.tenantB]), f2: await footprint(t, [w.tenantA, w.tenantB], businessTables) }, before);
});
