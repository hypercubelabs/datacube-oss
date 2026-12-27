// F1-SEC-01 and F1-SEC-10 by API, with actual PostgreSQL and the IdP test in process.
// Each refusal confers the answer (valid problem, no content or private identity) and the absence of effect.
import test, { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { Problem } from '@datacube/contracts-ts';
import { refsOf, revoke, grantMembership, revokeMembership, findMemberships } from '@datacube/identity';
import { flipEcdsaS, hmacToken, lastCharVariants, rawToken, sharedKeys } from '@datacube/identity/testing';
import { A, B, WS1, WS2, buildWorld, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => { w = await buildWorld(); });
after(async () => { await w.close(); });

const problemKeys = ['code', 'details', 'requestId', 'retryable', 'status', 'title', 'type'];

// Every error is a valid v1 problem, with exactly the contract fields, without details and without internal motive.
function assertProblem(response: { status: number; body: Problem; raw: string; headers: Record<string, unknown> }, status: number, code: string, details: Problem['details'] = []): Problem {
  assert.equal(response.status, status, response.raw);
  assert.match(String(response.headers['content-type']), /^application\/problem\+json/);
  assert.ok(isValid('Problem', response.body), response.raw);
  assert.deepEqual(Object.keys(response.body).sort(), problemKeys);
  assert.equal(response.body.code, code);
  assert.deepEqual(response.body.details, details);
  assert.equal(response.body.requestId, response.headers['x-request-id']);
  assert.equal(response.headers['www-authenticate'], status === 401 ? 'Bearer' : undefined);
  return response.body;
}
// Denial bodies that the client should not be able to distinguish (even status and code, same fields).
const shape = (problem: Problem) => ({ ...problem, requestId: 'x' });

test('GET /v1/session returns Main mounted on server', async () => {
  const exp = 900;
  const response = await w.get('/v1/session', await w.token({ sub: 'ana', expiresIn: exp }));
  assert.equal(response.status, 200, response.raw);
  assert.ok(isValid('Session', response.body), response.raw);
  assert.equal(response.headers['cache-control'], 'no-store');
  const { principal } = response.body;
  assert.deepEqual({ ...principal, sessionExpiresAt: undefined }, { tenantId: A, workspaceId: WS1, subjectId: 'ana', subjectKind: 'human', groups: ['analysts', 'users'], purpose: 'interactive', sessionExpiresAt: undefined });
  assert.ok(Math.abs(Date.parse(principal.sessionExpiresAt) - (Date.now() + exp * 1000)) < 5000);
  assert.equal(response.body.authentication, 'oidc');
  assert.equal(response.body.issuer, w.idp.issuer);
  assert.match(response.body.policyVersion, /^pv[a-f0-9]{16}$/);
  assert.ok(!('delegatedSubjectId' in principal));
});

test('the roles come from membership, not from token: groups in token promote no one', async () => {
  const response = await w.get('/v1/session', await w.token({ sub: 'bob', claims: { groups: ['admins', 'analysts'], roles: ['admin'] } }));
  assert.equal(response.status, 200);
  // DAT-80: Every active person belongs to the user group; nothing comes from the token.
  assert.deepEqual(response.body.principal.groups, ['users']);
});

test('Service account receives Main service for its own purpose', async () => {
  const response = await w.get('/v1/session', await w.token({ sub: 'svc-gateway', scope: 'datacube.read' }));
  assert.equal(response.status, 200, response.raw);
  assert.deepEqual([response.body.principal.subjectKind, response.body.principal.purpose], ['service', 'service']);
});

test('without a credential, or with a malformed credentials: 401 without content', async () => {
  for (const headers of [{}, { authorization: 'Basic YW5hOnNlbmhh' }, { authorization: 'Bearer' }, { authorization: 'Bearer abc' }, { authorization: 'Bearer a.b.c' }, { authorization: 'bearer  x.y.z' }]) {
    const response = await w.fastify.inject({ method: 'GET', url: '/v1/session', headers });
    assertProblem({ status: response.statusCode, body: JSON.parse(response.body), raw: response.body, headers: response.headers }, 401, 'unauthenticated');
  }
});

test('invalid token (signature, issuer, audience, validity, algorithm, kid): 401 identical without telling the reason', async () => {
  const keys = await sharedKeys();
  const payload = { iss: w.idp.issuer, aud: w.idp.audience, sub: 'ana', exp: Math.floor(Date.now() / 1000) + 300 };
  const tokens: Record<string, string> = {
    assinaturaErrada: await w.token({ key: keys.other }),
    issuerErrado: await w.token({ issuer: 'https://outro.invalid/dex' }),
    audienceErrada: await w.token({ audience: 'outra-api' }),
    expirado: await w.token({ expiresIn: -3600, issuedAt: -7200, notBefore: -7200 }),
    aindaNaoValido: await w.token({ notBefore: 3600 }),
    kidDesconhecido: await w.token({ kid: 'k-desconhecido' }),
    semSub: await w.token({ claims: { sub: undefined } }),
    algNone: rawToken({ alg: 'none', kid: 'k-rs' }, payload, 'AAAA'),
    hmacComChavePublica: hmacToken(String(keys.rs.publicJwk.n), { alg: 'HS256', kid: 'k-rs' }, payload),
  };
  const bodies = new Set<string>();
  for (const [name, token] of Object.entries(tokens)) {
    const response = await w.get('/v1/session', token);
    bodies.add(JSON.stringify(shape(assertProblem(response, 401, 'unauthenticated'))));
    assert.ok(!response.raw.includes(name) && !response.raw.includes('ana'), name);
  }
  assert.equal(bodies.size, 1, 'all refusals have the same body');
  // Even invalid token on internal route and in search: refusal comes before any other analysis.
  assertProblem(await w.get('/v1/search', tokens.assinaturaErrada), 401, 'unauthenticated');
  assertProblem(await w.post('/v1/internal/policy/check', {}, tokens.expirado), 401, 'unauthenticated');
});

test('Main, tenant and subject forged in body, headers or query do not change identity', async () => {
  const token = await w.token({ sub: 'ana' });
  const forgedBody = JSON.stringify({ principal: { tenantId: B, workspaceId: WS1, subjectId: 'zed', subjectKind: 'human', groups: ['admins'], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00Z' }, tenantId: B });
  const response = await w.fastify.inject({
    method: 'GET', url: `/v1/session?tenantId=${B}&subject=zed`, payload: forgedBody,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-tenant-id': B, 'x-subject-id': 'zed', 'x-principal': forgedBody, 'x-datacube-workspace': WS2 },
  });
  assert.equal(response.statusCode, 200, response.body);
  const { principal } = JSON.parse(response.body);
  assert.deepEqual([principal.tenantId, principal.workspaceId, principal.subjectId, principal.groups], [A, WS1, 'ana', ['analysts', 'users']]);
  // In search, identity parameter in the query is refused (400), without performing anything.
  const search = await w.get(`/v1/search?tenantId=${B}`, token);
  assertProblem(search, 400, 'invalid_schema', [{ field: 'querystring', reason: 'invalid' }]);
  assert.ok(!search.raw.includes('Vendas'));
});

test('Tenant B: A token requesting the tenant of B receives 403, equal to a tenant that does not exist', async () => {
  const toB = assertProblem(await w.get('/v1/session', await w.token({ sub: 'ana', tenant: B })), 403, 'forbidden');
  const toNowhere = assertProblem(await w.get('/v1/session', await w.token({ sub: 'ana', tenant: 'tenant-inexistente' })), 403, 'forbidden');
  assert.deepEqual(shape(toB), shape(toNowhere));
  // Also in the search and internal route: no content, no count.
  const search = await w.get('/v1/search', await w.token({ sub: 'ana', tenant: B }));
  assertProblem(search, 403, 'forbidden');
  assert.ok(!('items' in search.body) && !('page' in search.body));
  // Zed membership exists only in B: with the A clan, zed is also refused.
  assertProblem(await w.get('/v1/session', await w.token({ sub: 'zed', tenant: A })), 403, 'forbidden');
  const zed = await w.get('/v1/session', await w.token({ sub: 'zed', tenant: B }));
  assert.equal(zed.status, 200);
  assert.equal(zed.body.principal.tenantId, B);
});

test('workspace: ask for workspace without membership is 403; without clay is worth the only membership; with several, the first by name (person)', async () => {
  assertProblem(await w.get('/v1/session', await w.token({ sub: 'ana', workspace: WS2 })), 403, 'forbidden');
  const single = await w.get('/v1/session', await w.token({ sub: 'ana', workspace: null }));
  assert.equal(single.status, 200);
  assert.equal(single.body.principal.workspaceId, WS1);
  // carol is a member of ws-1 and ws-2, with no default in the installation and no last used: person chooses the first by name (ADR-28, slice 4).
  const first = await w.get('/v1/session', await w.token({ sub: 'carol', workspace: null }));
  assert.equal(first.status, 200);
  assert.equal(first.body.principal.workspaceId, WS1);
  const chosen = await w.get('/v1/session', await w.token({ sub: 'carol', workspace: WS2 }));
  assert.equal(chosen.body.principal.workspaceId, WS2);
});

test('without active membership: unknown, revoked and insufficient scope receive the same 403', async () => {
  const bodies = [
    await w.get('/v1/session', await w.token({ sub: 'desconhecido' })),
    await w.get('/v1/session', await w.token({ sub: 'eve' })),
    await w.get('/v1/session', await w.token({ sub: 'ana', scope: 'outro.escopo' })),
    await w.get('/v1/session', await w.token({ sub: 'ana', scope: null })),
    await w.get('/v1/session', await w.token({ sub: 'ana', scope: 'datacube.internal' })),
  ];
  const shapes = new Set(bodies.map(response => JSON.stringify(shape(assertProblem(response, 403, 'forbidden')))));
  assert.equal(shapes.size, 1);
});

test('repeal of the token denies the next reading; another token of the same subject continues to be valid', async () => {
  const revoked = await w.token({ sub: 'ana', jti: 'jti-revogado' });
  const other = await w.token({ sub: 'ana', jti: 'jti-outro' });
  assert.equal((await w.get('/v1/session', revoked)).status, 200);
  assert.equal((await w.get('/v1/search', revoked)).status, 200);
  const verified = await w.identity.verify(`Bearer ${revoked}`);
  await w.app.withTenant(A, s => revoke(s, { actor: installer(A), requestId: 'rev-1' }, { subjectId: 'ana', refs: refsOf(verified, 'token'), reason: 'user_request', expiresAt: new Date(verified.expiresAt * 1000) }));
  const after = await w.get('/v1/search', revoked);
  assertProblem(after, 401, 'unauthenticated');
  assert.ok(!('items' in after.body));
  assertProblem(await w.get('/v1/session', revoked), 401, 'unauthenticated');
  assert.equal((await w.get('/v1/session', other)).status, 200);
});

test('revocation of session (sid) applies to all session tokens; revoking is idempotent', async () => {
  const first = await w.token({ sub: 'ana', sid: 'sessao-1', jti: 'jti-s1a' });
  const second = await w.token({ sub: 'ana', sid: 'sessao-1', jti: 'jti-s1b' });
  const outside = await w.token({ sub: 'ana', sid: 'sessao-2' });
  const verified = await w.identity.verify(`Bearer ${first}`);
  const run = () => w.app.withTenant(A, s => revoke(s, { actor: installer(A), requestId: 'rev-2' }, { subjectId: 'ana', refs: refsOf(verified, 'session'), reason: 'security', expiresAt: new Date(verified.expiresAt * 1000) }));
  assert.ok((await run()) > 0);
  assert.equal(await run(), 0);
  assertProblem(await w.get('/v1/session', first), 401, 'unauthenticated');
  assertProblem(await w.get('/v1/session', second), 401, 'unauthenticated');
  assert.equal((await w.get('/v1/session', outside)).status, 200);
});

test('token without jti or sid is revoked by the hash of the token itself', async () => {
  const token = await w.token({ sub: 'ana', jti: null });
  const verified = await w.identity.verify(`Bearer ${token}`);
  assert.equal(verified.jti, null);
  await w.app.withTenant(A, s => revoke(s, { actor: installer(A), requestId: 'rev-3' }, { subjectId: 'ana', refs: refsOf(verified, 'token'), reason: 'administrative', expiresAt: new Date(verified.expiresAt * 1000) }));
  assertProblem(await w.get('/v1/session', token), 401, 'unauthenticated');
  // Only the hash stays on the database: neither the token nor the fingerprint in plain sight.
  const { rows } = await w.testDb.admin.query('SELECT reference_hash FROM fundacao.revocations');
  assert.ok(rows.every(row => /^sha256:[a-f0-9]{64}$/.test(row.reference_hash) && !row.reference_hash.includes(verified.fingerprint)));
  const dump = JSON.stringify((await w.testDb.admin.query('SELECT * FROM fundacao.revocations')).rows);
  assert.ok(!dump.includes(token) && !dump.includes('jti-outro'));
});

test('revocation resists variants of the token: non-canonical base64url and ES256 with s = n - s (without jti or sid)', async () => {
  const keys = await sharedKeys();
  for (const key of [keys.rs, keys.es, keys.ed]) {
    // Without jti or sid, as in Dex: revocation depends only on the fingerprint of the signed content.
    // Without jti, tokens of the same second would have the same signed content (and the same fingerprint): the extra clay distinguishes them.
    const token = await w.token({ key, sub: 'ana', jti: null, claims: { nonce: randomUUID() } });
    const flipped = key === keys.es ? flipEcdsaS(token) : null;
    // Before revoking, the other form of ECDSA is a valid signature (that's what the variant explored).
    if (flipped) assert.equal((await w.get('/v1/session', flipped)).status, 200);
    assert.equal((await w.get('/v1/session', token)).status, 200);
    const verified = await w.identity.verify(`Bearer ${token}`);
    await w.app.withTenant(A, s => revoke(s, { actor: installer(A), requestId: 'rev-variantes' }, { subjectId: 'ana', refs: refsOf(verified, 'token'), reason: 'security', expiresAt: new Date(verified.expiresAt * 1000) }));
    assertProblem(await w.get('/v1/session', token), 401, 'unauthenticated');
    if (flipped) assertProblem(await w.get('/v1/session', flipped), 401, 'unauthenticated');
    for (const segment of [0, 1, 2] as const) {
      for (const variant of lastCharVariants(token, segment)) {
        const response = await w.get('/v1/session', variant);
        assert.equal(response.status, 401, `${key.alg} segmento ${segment}`);
      }
    }
  }
});

test('token expired within the time-tolerance and revoked is still revoked', async () => {
  // exp there are 55 s: the verifier still accepts it (skew of 60 s). Repeal with expiresAt = exp cannot "expire" the revocation before the token.
  const token = await w.token({ sub: 'ana', jti: 'jti-no-limite', expiresIn: -55, issuedAt: -300, notBefore: -300 });
  assert.equal((await w.get('/v1/session', token)).status, 200);
  const verified = await w.identity.verify(`Bearer ${token}`);
  await w.app.withTenant(A, s => revoke(s, { actor: installer(A), requestId: 'rev-limite' }, { subjectId: 'ana', refs: refsOf(verified, 'token'), reason: 'security', expiresAt: new Date(verified.expiresAt * 1000) }));
  assertProblem(await w.get('/v1/session', token), 401, 'unauthenticated');
  assertProblem(await w.get('/v1/search', token), 401, 'unauthenticated');
});

test('revoked membership denies next reading (403) and reactivation restores', async () => {
  const token = await w.token({ sub: 'bob' });
  assert.equal((await w.get('/v1/session', token)).status, 200);
  const context = { actor: installer(A), requestId: 'mem-1' };
  await w.app.withTenant(A, s => revokeMembership(s, context, { workspaceId: WS1, subjectId: 'bob' }));
  assertProblem(await w.get('/v1/session', token), 403, 'forbidden');
  assertProblem(await w.get('/v1/search', token), 403, 'forbidden');
  await w.app.withTenant(A, async s => { await grantMembership(s, context, { workspaceId: WS1, subjectId: 'bob', subjectKind: 'human' }); });
  assert.equal((await w.get('/v1/session', token)).status, 200);
  const [row] = await w.app.withTenant(A, s => findMemberships(s, 'bob', WS1));
  assert.ok(row!.revision >= 3);
});

test('services: /internal refusal common user (403) and accepts service account with internal scope', async () => {
  const check = { resource: { tenantId: A, workspaceId: WS1, kind: 'dataset', id: 'ds-sales', version: 'v3' }, operation: 'read', purpose: 'analysis' };
  const user = await w.post('/v1/internal/policy/check', check, await w.token({ sub: 'ana', scope: 'datacube.read datacube.internal' }));
  assertProblem(user, 403, 'forbidden');
  assert.ok(!('allow' in user.body));
  assertProblem(await w.post('/v1/internal/policy/check', check), 401, 'unauthenticated');
  // Service without internal scope: 403.
  assertProblem(await w.post('/v1/internal/policy/check', check, await w.token({ sub: 'svc-gateway', scope: 'datacube.read' })), 403, 'forbidden');
  const service = await w.post('/v1/internal/policy/check', check, await w.token({ sub: 'svc-gateway', scope: 'datacube.internal' }));
  assert.equal(service.status, 200, service.raw);
  assert.ok(isValid('PolicyDecision', service.body));
  assert.equal(service.body.allow, true);
});

test('delegation: user token with act only valid on internal route and the actor needs to be service', async () => {
  const check = { resource: { tenantId: A, workspaceId: WS1, kind: 'dataset', id: 'ds-sales', version: 'v3' }, operation: 'read', purpose: 'analysis' };
  // act points out a user (bob) and not a service: 403.
  assertProblem(await w.post('/v1/internal/policy/check', check, await w.token({ sub: 'ana', actor: 'bob', scope: 'datacube.internal' })), 403, 'forbidden');
  // act points out a nonexistent service: 403.
  assertProblem(await w.post('/v1/internal/policy/check', check, await w.token({ sub: 'ana', actor: 'svc-fantasma', scope: 'datacube.internal' })), 403, 'forbidden');
  // Delegation outside the internal routes does not exist.
  assertProblem(await w.get('/v1/session', await w.token({ sub: 'ana', actor: 'svc-gateway', scope: 'datacube.read' })), 403, 'forbidden');
  assertProblem(await w.get('/v1/search', await w.token({ sub: 'ana', actor: 'svc-gateway', scope: 'datacube.read' })), 403, 'forbidden');
  const ok = await w.post('/v1/internal/policy/check', check, await w.token({ sub: 'ana', actor: 'svc-gateway', scope: 'datacube.internal' }));
  assert.equal(ok.status, 200, ok.raw);
  assert.equal(ok.body.allow, true);
});

test('no unexpected error (5xx) happened on this battery', () => {
  assert.deepEqual(w.unexpected, []);
});
