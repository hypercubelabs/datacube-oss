// F1-SEC-10 (part OAuth/SDK/webhook) · OAuth customers, API credentials, webhooks and deliveries are only born in F3/A13. F1 is FECHADOS: no route emits
// credentials, accepts redirection (PKCE/state), records webhook or redelivers: invalid, expired or repeated webhook does not duplicate effect because
// no effect. Functional tests (PKCE, revoked consent, rotation and authorised replay) are F3 activation blockers.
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

test('F1-SEC-10 closed: OAuth customers, API credentials, webhooks and deliveries respond 404 to any caller and record nothing', async () => {
  const tokens = { usuario: t.token('ana', f.tenantA), administrador: t.token('carol', f.tenantA), servico: t.serviceToken('svc-gateway', f.tenantA), anonimo: null };
  await assertClosed(t, [f.tenantA, f.tenantB], surfaces.sdk, tokens);
});

test('F1-SEC-10 closed: the OAuth and webhook flow paths (authorize, token, callback, delivery) do not exist and a repeated webhook has no effect', async () => {
  const before = await footprint(t, [f.tenantA, f.tenantB]);
  const paths = [
    '/oauth/authorize?response_type=code&client_id=f1&redirect_uri=https%3A%2F%2Fevil.invalid%2Fcb&state=x&code_challenge=y&code_challenge_method=S256',
    '/oauth/token', '/v1/oauth/token', '/v1/oauth/authorize', '/v1/oauth/callback?code=x&state=y', '/v1/webhooks/f1/deliver', '/v1/webhooks',
  ];
  for (const path of paths) {
    for (const method of ['GET', 'POST'] as const) {
      const reply = await t.api.request(method, path, { token: t.token('ana', f.tenantA), ...(method === 'POST' ? { body: { event: 'x', signature: 'invalida' } } : {}) });
      assertProblem(reply, 404, 'not_found');
      assert.ok(!reply.headers.location, `${method} ${path}: no redirection`);
    }
  }
  // The same "webhook" twice: it's still no effect.
  for (let i = 0; i < 2; i += 1) assertProblem(await t.api.post('/v1/webhook-deliveries/f1-repetido/replay', { token: t.serviceToken('svc-gateway', f.tenantA), body: {} }), 404, 'not_found');
  assert.deepEqual(await footprint(t, [f.tenantA, f.tenantB]), before);
});
