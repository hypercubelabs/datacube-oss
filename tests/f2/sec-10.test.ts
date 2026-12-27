// F2-SEC-10 · authentication, scopes and isolation on F2 NOVAS routes: no token or with bad token = 401, user in /internal/ = refused, other tenant = 404.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from '../f1/support/http.ts';
import type { Method } from '../f1/support/http.ts';
import { generateKey } from '../f1/support/issuer.ts';
import { Tools } from '../f1/support/world.ts';
import { routes } from './support/routes.ts';
import { ensure, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

const call = (method: Method, path: string, token: string | null) => t.api.request(method, path, { token, ...(method === 'POST' ? { body: {}, headers: { 'idempotency-key': 'f2-sec10' } } : {}) });

test('F2-SEC-10 without token, all new route is 401 (before reading the body)', async () => {
  for (const [method, path] of routes) assertProblem(await call(method, path, null), 401, 'unauthenticated');
});

test('F2-SEC-10 token expired, from another issuer, with signature of another key or wrong audience = 401 on new routes', async () => {
  const bad = [
    t.token('ana', w.tenantA, 'ws-1', { expiresIn: -60 }), t.token('ana', w.tenantA, 'ws-1', { issuer: 'https://outro.invalid' }),
    t.token('ana', w.tenantA, 'ws-1', { key: generateKey('k-estranha') }), t.token('ana', w.tenantA, 'ws-1', { audience: 'outra-api' }),
  ];
  for (const token of bad) for (const [method, path] of routes.slice(0, 12)) assertProblem(await call(method, path, token), 401);
});

test('F2-SEC-10 user in /v1/internal/* is refused and gateway does not forward these routes; scope without rule does not read domain', async () => {
  const ana = tokenOf(t, w, 'ana');
  for (const path of ['/v1/internal/runs/x/heartbeat', '/v1/internal/runs/x/commit']) {
    const reply = await t.api.post(path, { token: ana, body: {}, headers: { 'idempotency-key': 'f2-int' } });
    assert.ok([403, 404].includes(reply.status), `${path} respondeu ${reply.status}`);
  }
  const bob = await t.api.get('/v1/connectors', { token: tokenOf(t, w, 'bob') });
  assert.ok(bob.status === 404 || bob.status === 403 || (bob.status === 200 && bob.body.items.length === 0), bob.raw);
});

test('F2-SEC-10 o tenant B sees nothing of Tenant A in the new routes (404 or empty list)', async () => {
  const zed = tokenOf(t, w, 'zed', w.tenantB);
  for (const path of [`/v1/memories/${w.memory!.id}`, `/v1/action-proposals/${w.action!.proposalId}`, `/v1/approvals/${w.action!.approvalId}`, `/v1/apps/${w.appId}`, '/v1/objects/order:PED-1001', `/v1/ingestions/${w.datasets.orders!.firstReceipt}`]) assertProblem(await t.api.get(path, { token: zed }), 404, 'not_found');
  for (const path of ['/v1/apps', '/v1/declarative-pipelines', '/v1/queries', '/v1/connectors', '/v1/ingestions']) assert.deepEqual((await t.api.get(path, { token: zed })).body?.items, [], path);
});
