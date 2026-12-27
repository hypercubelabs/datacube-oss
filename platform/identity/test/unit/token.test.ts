import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { TokenRejected, createIdentityService } from '../../src/index.ts';
import { isCanonicalBase64url } from '../../src/token.ts';
import type { IdentityService, TokenRejection } from '../../src/index.ts';
import { TestIdp, b64, flipEcdsaS, hmacToken, lastCharVariants, rawToken, sharedKeys } from '../../src/testing.ts';

let idp: TestIdp;
let service: IdentityService;

before(async () => {
  idp = await TestIdp.start();
  service = createIdentityService({ config: idp.config() });
});
after(async () => { await idp.stop(); });

const bearer = (token: string) => `Bearer ${token}`;
const rejection = async (authorization: string | undefined): Promise<TokenRejection> => {
  try {
    await service.verify(authorization);
  } catch (error) {
    assert.ok(error instanceof TokenRejected, `esperava TokenRejected, veio ${String(error)}`);
    // The client only sees Problem 401/unauthenticated; the motive is internal.
    assert.ok(error instanceof Refusal && error.status === 401 && error.code === 'unauthenticated');
    return error.reason;
  }
  throw new Error('Token accepted, but should be refused');
};

test('accept RS256, ES256 and EdDSA tokens and return the standard clays', async () => {
  const keys = await sharedKeys();
  for (const key of [keys.rs, keys.es, keys.ed]) {
    const token = await idp.token({ key, sub: 'ana', tenant: 'tenant-a', workspace: 'ws-1', scope: 'datacube.read datacube.internal', sid: 'sess-1' });
    const verified = await service.verify(bearer(token));
    assert.equal(verified.subject, 'ana');
    assert.equal(verified.tenantId, 'tenant-a');
    assert.equal(verified.workspaceId, 'ws-1');
    assert.deepEqual(verified.scopes, ['datacube.read', 'datacube.internal']);
    assert.equal(verified.sid, 'sess-1');
    assert.equal(verified.actor, null);
    assert.match(verified.fingerprint, /^[a-f0-9]{64}$/);
    assert.ok(verified.expiresAt > Date.now() / 1000);
  }
});

test('Bearer scheme is accepted in any box; optional missing clays have seen null', async () => {
  const token = await idp.token({ tenant: null, workspace: null, scope: null, jti: null });
  const verified = await service.verify(`bearer ${token}`);
  assert.deepEqual([verified.tenantId, verified.workspaceId, verified.scopes, verified.jti], [null, null, [], null]);
});

test('Signed auth_time is separated from iat; missing does not use fallback and invalid values are refused', async () => {
  const now = Math.floor(Date.now() / 1000);
  const verified = await service.verify(bearer(await idp.token({ claims: { auth_time: now - 30 } })));
  assert.equal(verified.authenticatedAt, now - 30);
  assert.ok(verified.issuedAt! > verified.authenticatedAt!);
  assert.equal((await service.verify(bearer(await idp.token()))).authenticatedAt, null);
  for (const auth_time of [null, 'now', -1, 1.5, now + 3600]) {
    assert.equal(await rejection(bearer(await idp.token({ claims: { auth_time } }))), 'claims');
  }
  assert.equal(await rejection(bearer(await idp.token({ issuedAt: -120, claims: { auth_time: now - 30 } }))), 'claims');
});

test('Scope as string list is also accepted', async () => {
  const verified = await service.verify(bearer(await idp.token({ scope: ['datacube.read', 'outro'] })));
  assert.deepEqual(verified.scopes, ['datacube.read', 'outro']);
});

test('list audience containing expected is accepted', async () => {
  await service.verify(bearer(await idp.token({ audience: ['outro-servico', idp.audience] })));
});

test('RFC 8693 delegation: act.sub becomes the actor, one layer', async () => {
  const verified = await service.verify(bearer(await idp.token({ sub: 'ana', actor: 'svc-worker' })));
  assert.deepEqual([verified.subject, verified.actor], ['ana', 'svc-worker']);
});

test('watch tolerance: expired 30 s still passes (skew 60), expired 2 min no', async () => {
  await service.verify(bearer(await idp.token({ expiresIn: -30, issuedAt: -90, notBefore: -90 })));
  assert.equal(await rejection(bearer(await idp.token({ expiresIn: -120, issuedAt: -300, notBefore: -300 }))), 'expired');
});

test('header Authorization missing, in other scheme or malformed is refused', async () => {
  const valid = await idp.token();
  const cases: Array<[string, string | undefined]> = [
    ['ausente', undefined],
    ['vazio', ''],
    ['Basic', `Basic ${valid}`],
    ['sem token', 'Bearer '],
    ['duas partes', 'Bearer abc.def'],
    ['lixo', 'Bearer ###.@@@.$$$'],
    ['quatro partes', `Bearer ${valid}.extra`],
    ['dois espaços', `Bearer  ${valid}`],
    ['grande demais', `Bearer ${'a'.repeat(9000)}.${'b'.repeat(10)}.${'c'.repeat(10)}`],
  ];
  for (const [name, header] of cases) assert.equal(await rejection(header), 'malformed', name);
});

test('token header that is not JSON, or JSON that is not object, is refused', async () => {
  assert.equal(await rejection(bearer(`${b64('não é json')}.${b64({})}.c2ln`)), 'malformed');
  assert.equal(await rejection(bearer(`${b64('[1]')}.${b64({})}.c2ln`)), 'malformed');
});

test('alg none, HMAC with public key as secret and algorithms outside the list are rejected', async () => {
  const keys = await sharedKeys();
  const payload = { iss: idp.issuer, aud: idp.audience, sub: 'ana', exp: Math.floor(Date.now() / 1000) + 300 };
  // Without third part (empty signature) is no longer a compact JWS.
  assert.equal(await rejection(bearer(rawToken({ alg: 'none', kid: 'k-rs' }, payload))), 'malformed');
  assert.equal(await rejection(bearer(rawToken({ alg: 'none', kid: 'k-rs' }, payload, 'AAAA'))), 'alg');
  assert.equal(await rejection(bearer(rawToken({ alg: 'None', kid: 'k-rs' }, payload, 'AAAA'))), 'alg');
  // Classic algorithm confusion: HS256 signed with the public module as a secret.
  assert.equal(await rejection(bearer(hmacToken(String(keys.rs.publicJwk.n), { alg: 'HS256', kid: 'k-rs' }, payload))), 'alg');
  assert.equal(await rejection(bearer(rawToken({ alg: 'PS256', kid: 'k-rs' }, payload, 'AAAA'))), 'alg');
  assert.equal(await rejection(bearer(rawToken({ alg: 'RS512', kid: 'k-rs' }, payload, 'AAAA'))), 'alg');
  assert.equal(await rejection(bearer(rawToken({ kid: 'k-rs' }, payload, 'AAAA'))), 'alg');
});

test('different header algorithm from the kid key is refused', async () => {
  // RS256 declared with the ES256 key kid: the key does not support the requested algorithm.
  const payload = { iss: idp.issuer, aud: idp.audience, sub: 'ana', exp: Math.floor(Date.now() / 1000) + 300 };
  assert.equal(await rejection(bearer(rawToken({ alg: 'RS256', kid: 'k-es' }, payload, 'AAAA'))), 'alg');
});

test('missing, out of pattern or unknown kid is refused', async () => {
  const payload = { iss: idp.issuer, aud: idp.audience, sub: 'ana', exp: Math.floor(Date.now() / 1000) + 300 };
  assert.equal(await rejection(bearer(rawToken({ alg: 'RS256' }, payload, 'AAAA'))), 'kid');
  assert.equal(await rejection(bearer(rawToken({ alg: 'RS256', kid: 'a b' }, payload, 'AAAA'))), 'kid');
  assert.equal(await rejection(bearer(rawToken({ alg: 'RS256', kid: 7 }, payload, 'AAAA'))), 'kid');
  assert.equal(await rejection(bearer(await idp.token({ kid: 'k-desconhecido' }))), 'unknown_kid');
});

test('signature of another key with the same kid, or tampered payload, is refused', async () => {
  const keys = await sharedKeys();
  assert.equal(await rejection(bearer(await idp.token({ key: keys.other }))), 'signature');
  const [header, , signature] = (await idp.token({ sub: 'ana' })).split('.');
  const forged = b64({ iss: idp.issuer, aud: idp.audience, sub: 'admin', exp: Math.floor(Date.now() / 1000) + 300 });
  assert.equal(await rejection(bearer(`${header}.${forged}.${signature}`)), 'signature');
});

test('wrong issuer and audience are refused (literal comparison)', async () => {
  assert.equal(await rejection(bearer(await idp.token({ issuer: 'https://outro.test.invalid/dex' }))), 'issuer');
  assert.equal(await rejection(bearer(await idp.token({ issuer: `${idp.issuer}/` }))), 'issuer');
  assert.equal(await rejection(bearer(await idp.token({ audience: 'outro-servico' }))), 'audience');
  assert.equal(await rejection(bearer(await idp.token({ audience: ['a', 'b'] }))), 'audience');
  // Absent claims count as non-coincidences.
  assert.equal(await rejection(bearer(await idp.token({ claims: { aud: undefined } }))), 'audience');
  assert.equal(await rejection(bearer(await idp.token({ claims: { iss: undefined } }))), 'issuer');
});

test('Expired exp, nbf and iat in the future are refused', async () => {
  assert.equal(await rejection(bearer(await idp.token({ expiresIn: -3600, issuedAt: -7200, notBefore: -7200 }))), 'expired');
  assert.equal(await rejection(bearer(await idp.token({ notBefore: 3600 }))), 'not_yet_valid');
  assert.equal(await rejection(bearer(await idp.token({ issuedAt: 3600, notBefore: 0 }))), 'claims');
});

test('absent, absent or out of standard exp, too long life are refused', async () => {
  assert.equal(await rejection(bearer(await idp.token({ claims: { exp: undefined } }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ claims: { sub: undefined } }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ sub: 'ana silva' }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ sub: 'ana@example.com' }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ claims: { sub: 7 } }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ expiresIn: 2 * 86_400 }))), 'lifetime');
  assert.equal(await rejection(bearer(await idp.token({ claims: { exp: 'amanhã' } }))), 'claims');
});

test('headers that would bring key or extension within the token are rejected before any key', async () => {
  const payload = { iss: idp.issuer, aud: idp.audience, sub: 'ana', exp: Math.floor(Date.now() / 1000) + 300 };
  for (const header of [{ jku: 'http://atacante.invalid/jwks' }, { x5u: 'http://atacante.invalid/c' }, { jwk: { kty: 'oct', k: 'AAAA' } }, { x5c: ['AAAA'] }, { crit: ['exp'] }, { zip: 'DEF' }, { b64: false }]) {
    assert.equal(await rejection(bearer(rawToken({ alg: 'RS256', kid: 'k-rs', ...header }, payload, 'AAAA'))), 'malformed', JSON.stringify(Object.keys(header)));
  }
});

test('Tenant, workspace and act clans are rejected outside the standard', async () => {
  assert.equal(await rejection(bearer(await idp.token({ tenant: 'tenant b' }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ workspace: '../ws' }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ claims: { datacube_tenant: 7 } }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ claims: { act: 'svc' } }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ claims: { act: {} } }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ claims: { act: { sub: 'svc', act: { sub: 'outro' } } } }))), 'claims');
  assert.equal(await rejection(bearer(await idp.token({ claims: { act: { sub: 'svc x' } } }))), 'claims');
});

test('token does not appear in the result or error messages', async () => {
  const token = await idp.token({ sub: 'ana' });
  const verified = await service.verify(bearer(token));
  assert.ok(!JSON.stringify(verified).includes(token));
  const keys = await sharedKeys();
  const bad = await idp.token({ key: keys.other });
  try {
    await service.verify(bearer(bad));
  } catch (error) {
    assert.ok(!String((error as Error).message).includes(bad) && !JSON.stringify(error).includes(bad));
  }
});

// --- malleability: each token has only one accepted shape and one fingerprint ---

test('Token identity remains stable across accepted signature encodings', async () => {
  const keys = await sharedKeys();
  const token = await idp.token({ key: keys.es });
  const flipped = flipEcdsaS(token);
  assert.notEqual(flipped, token);
  const original = await service.verify(bearer(token));
  // The other way is a valid signature of the same content (property of ECDSA): the verifier accepts it and identifies it equal.
  const variant = await service.verify(bearer(flipped));
  assert.equal(variant.fingerprint, original.fingerprint);
  assert.match(original.fingerprint, /^[a-f0-9]{64}$/);
});

test('base64url non-canonical in any segment is refused (different text for the same bytes)', async () => {
  const keys = await sharedKeys();
  let nonCanonical = 0;
  for (const key of [keys.rs, keys.es, keys.ed]) {
    const token = await idp.token({ key });
    await service.verify(bearer(token));
    for (const segment of [0, 1, 2] as const) {
      for (const variant of lastCharVariants(token, segment)) {
        // No variant can be accepted; the ones that decode for the same bytes are "malformed".
        const outcome = await rejection(bearer(variant));
        if (outcome === 'malformed') nonCanonical += 1;
      }
    }
  }
  // There are non-canonical variants of truth in the three algorithms (the case that bypassed the revocation).
  assert.ok(nonCanonical >= 15, `non-canonical variants refused: ${nonCanonical}`);
});

test('isCanonicalBase64url: only the unique form of each byte sequence', () => {
  assert.equal(isCanonicalBase64url('AAAA'), true);
  assert.equal(isCanonicalBase64url('AA'), true);
  assert.equal(isCanonicalBase64url('AB'), false); // bits left in last character
  assert.equal(isCanonicalBase64url('AQ'), true);
  assert.equal(isCanonicalBase64url('A'), false);
});
