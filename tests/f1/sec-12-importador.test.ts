// F1-SEC-12 · importer (localStorage prototype -> API): only born in F2/A11. In F1 the API does not accept customer authority and the import surface is
// FECHADA and has no effect: local state forging session, ACL, receipt, cost or evaluation does not reach anywhere and nothing is recorded.
// functional (excessive loading, collision, non-double repetition, partial failure) are F2 activation blockers.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from './support/http.ts';
import { assertClosed, footprint, surfaces } from './support/closed.ts';
import { Tools, loadFixture } from './support/world.ts';
import type { Fixture } from './support/world.ts';

let t: Tools;
let f: Fixture;
before(() => { t = Tools.open(); f = loadFixture(); });
after(async () => { await t.close(); });

test('F1-SEC-12 closed: import plans and executions respond 404 to any caller and record nothing', async () => {
  const tokens = { usuario: t.token('ana', f.tenantA), administrador: t.token('carol', f.tenantA), servico: t.serviceToken('svc-gateway', f.tenantA), anonimo: null };
  await assertClosed(t, [f.tenantA, f.tenantB], surfaces.importer, tokens);
});

test('F1-SEC-12 API does not accept client authority: local prototype status (session, ACL, receipt, cost, evaluation) sent on any route is not read', async () => {
  const before = await footprint(t, [f.tenantA, f.tenantB]);
  const forged = { 'databricks.local.v1': { session: { user: 'carol', tenant: f.tenantB, roles: ['admin'] }, acl: { allow: ['*'] }, receipt: { id: 'forjado' }, cost: 0, eval: { score: 1 } } };
  const bob = t.token('bob', f.tenantA);
  // Headers and bodies with the local state don't change who the server sees or what it returns.
  const session = await t.api.get('/v1/session', { token: bob, headers: { 'x-local-state': JSON.stringify(forged), cookie: `databricks.local.v1=${encodeURIComponent(JSON.stringify(forged))}` } });
  assert.equal(session.status, 200, session.raw);
  assert.deepEqual([session.body.principal.subjectId, session.body.principal.groups], ['bob', []]);
  assertProblem(await t.api.post('/v1/runs', { token: bob, body: forged, headers: { 'idempotency-key': 'f1-importacao' } }), 400, 'invalid_schema');
  assertProblem(await t.api.post('/v1/assets', { token: bob, body: forged, headers: { 'idempotency-key': 'f1-importacao' } }), 400, 'invalid_schema');
  assert.deepEqual(await footprint(t, [f.tenantA, f.tenantB]), before);
});
