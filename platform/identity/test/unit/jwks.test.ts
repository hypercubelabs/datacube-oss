import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { IdentityConfigError, IdentityUnavailable, TokenRejected, algorithmOf, assertJwksUri, createIdentityService, httpJwksFetcher, resolveConfig } from '../../src/index.ts';
import type { IdentityService, JwksFetcher, TokenRejection } from '../../src/index.ts';
import { TestIdp, makeKey, sharedKeys } from '../../src/testing.ts';
import type { TestKey } from '../../src/testing.ts';

let idp: TestIdp;
before(async () => { idp = await TestIdp.start(); });
after(async () => { await idp.stop(); });

// Simulated clock and IdP: cache is tested without network and without waiting.
interface Harness {
  service: IdentityService;
  advance(seconds: number): void;
  fetcher: JwksFetcher;
  /** Keys published now by the simulated IdP. */
  publish(keys: TestKey[]): void;
  fail(value: boolean): void;
  fetchCount(): number;
  maxAge: { value: number | undefined };
}

function harness(config: Partial<ReturnType<TestIdp['config']>> = {}): Harness {
  let nowMs = Date.now();
  let published: unknown[] = [];
  let failing = false;
  let fetches = 0;
  const maxAge: { value: number | undefined } = { value: undefined };
  const fetcher: JwksFetcher = async () => {
    fetches += 1;
    if (failing) throw new Error('IdP unavailable');
    return { body: { keys: published }, maxAgeSeconds: maxAge.value };
  };
  const service = createIdentityService({ config: idp.config({ jwksUri: 'https://idp.test.invalid/keys', ...config }), fetcher, now: () => new Date(nowMs) });
  return {
    service,
    fetcher,
    advance: seconds => { nowMs += seconds * 1000; },
    publish: keys => { published = keys.map(key => key.publicJwk); },
    fail: value => { failing = value; },
    fetchCount: () => fetches,
    maxAge,
  };
}

const bearer = async (key: TestKey, spec: Parameters<TestIdp['token']>[0] = {}) => `Bearer ${await idp.token({ key, expiresIn: 20_000, ...spec })}`;
const reason = async (service: IdentityService, authorization: string): Promise<TokenRejection | 'unavailable'> => {
  try {
    await service.verify(authorization);
  } catch (error) {
    if (error instanceof IdentityUnavailable) return 'unavailable';
    if (error instanceof TokenRejected) return error.reason;
    throw error;
  }
  throw new Error('aceito');
};

test('cache: inside TTL does not search again; expired, search; TTL 300 s standard', async () => {
  const { rs } = await sharedKeys();
  const h = harness();
  h.publish([rs]);
  await h.service.verify(await bearer(rs));
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 1);
  h.advance(299);
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 1);
  h.advance(2);
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 2);
});

test('cache: max-age of the answer is valid, limited between minimum (30 s) and maximum (3600 s)', async () => {
  const { rs } = await sharedKeys();
  const h = harness();
  h.publish([rs]);
  h.maxAge.value = 5;
  await h.service.verify(await bearer(rs));
  h.advance(31);
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 2);
  h.maxAge.value = 999_999;
  h.advance(31);
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 3);
  h.advance(3599);
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 3);
  h.advance(2);
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 4);
});

test('simultaneous requests share a single search', async () => {
  const { rs } = await sharedKeys();
  const h = harness();
  h.publish([rs]);
  const header = await bearer(rs);
  await Promise.all(Array.from({ length: 8 }, () => h.service.verify(header)));
  assert.equal(h.fetchCount(), 1);
});

test('rotation: new kid triggers a search; repeated nonexistent kid respects the minimum interval', async () => {
  const { rs, es } = await sharedKeys();
  const h = harness();
  h.publish([rs]);
  await h.service.verify(await bearer(rs));
  assert.equal(h.fetchCount(), 1);
  // IdP starts publishing the new key; the cache does not yet have it, so search once.
  h.publish([rs, es]);
  h.advance(31);
  await h.service.verify(await bearer(es));
  assert.equal(h.fetchCount(), 2);
  // Kid that nobody publishes: refuses; repeat immediately after does not generate new search (does not become amplification against IdP).
  const ghost = await makeKey('k-fantasma', 'RS256');
  assert.equal(await reason(h.service, await bearer(ghost)), 'unknown_kid');
  const afterFirst = h.fetchCount();
  for (let i = 0; i < 5; i += 1) assert.equal(await reason(h.service, await bearer(ghost)), 'unknown_kid');
  assert.equal(h.fetchCount(), afterFirst);
  h.advance(31);
  assert.equal(await reason(h.service, await bearer(ghost)), 'unknown_kid');
  assert.equal(h.fetchCount(), afterFirst + 1);
});

test('JWKS key removed ceases to be valid when cache renews', async () => {
  const { rs, es } = await sharedKeys();
  const h = harness();
  h.publish([rs, es]);
  await h.service.verify(await bearer(es));
  h.publish([rs]);
  h.advance(301);
  assert.equal(await reason(h.service, await bearer(es)), 'unknown_kid');
  await h.service.verify(await bearer(rs));
});

test('closed failure: no JWKS and no cache, 503; during the retreat there is no new search; then recovers', async () => {
  const { rs } = await sharedKeys();
  const h = harness();
  h.publish([rs]);
  h.fail(true);
  const header = await bearer(rs);
  assert.equal(await reason(h.service, header), 'unavailable');
  assert.equal(h.fetchCount(), 1);
  assert.equal(await reason(h.service, header), 'unavailable');
  assert.equal(h.fetchCount(), 1);
  h.fail(false);
  h.advance(6);
  await h.service.verify(header);
  assert.equal(h.fetchCount(), 2);
});

test('closed failure: expired cache and IdP out of the air does not use old key', async () => {
  const { rs } = await sharedKeys();
  const h = harness();
  h.publish([rs]);
  await h.service.verify(await bearer(rs));
  h.fail(true);
  h.advance(301);
  assert.equal(await reason(h.service, await bearer(rs)), 'unavailable');
});

test('valid cache and IdP out of the air: unknown kid is 401, the known key goes on', async () => {
  const { rs } = await sharedKeys();
  const h = harness();
  h.publish([rs]);
  await h.service.verify(await bearer(rs));
  h.fail(true);
  h.advance(31);
  const ghost = await makeKey('k-novo', 'RS256');
  assert.equal(await reason(h.service, await bearer(ghost)), 'unknown_kid');
  await h.service.verify(await bearer(rs));
});

test('JWKS hygiene: private key, use=enc, some divergent, without verify, symmetrical and repeated kid do not enter', async () => {
  const { rs, es, ed } = await sharedKeys();
  const bad = {
    private: { ...rs.publicJwk, kid: 'k-privada', d: 'AAAA' },
    enc: { ...es.publicJwk, kid: 'k-enc', use: 'enc' },
    divergente: { ...ed.publicJwk, kid: 'k-div', alg: 'ES256' },
    semKid: { ...rs.publicJwk, kid: undefined },
    semVerify: { ...es.publicJwk, kid: 'k-sem-verify', key_ops: ['sign'] },
    oct: { kty: 'oct', kid: 'k-oct', k: 'AAAA' },
  };
  const dupA = { ...rs.publicJwk, kid: 'k-dup' };
  const dupB = { ...es.publicJwk, kid: 'k-dup' };
  // JWKS needs at least one good key (ed) for cache to exist.
  const published = [ed.publicJwk, bad.private, bad.enc, bad.divergente, bad.semKid, bad.semVerify, bad.oct, dupA, dupB];
  const service = createIdentityService({
    config: idp.config({ jwksUri: 'https://idp.test.invalid/keys' }),
    fetcher: async () => ({ body: { keys: published } }),
  });
  await service.verify(await bearer(ed));
  for (const kid of ['k-privada', 'k-enc', 'k-div', 'k-sem-verify', 'k-oct', 'k-dup']) {
    assert.equal(await reason(service, await bearer({ ...rs, kid })), 'unknown_kid', kid);
  }
});

test('algorithmOf: Minimum size of RSA (2048 bits), curve and key type', async () => {
  const { rs, es, ed } = await sharedKeys();
  assert.equal(algorithmOf(rs.publicJwk as Record<string, unknown>), 'RS256');
  assert.equal(algorithmOf(es.publicJwk as Record<string, unknown>), 'ES256');
  assert.equal(algorithmOf(ed.publicJwk as Record<string, unknown>), 'EdDSA');
  assert.equal(algorithmOf({ kty: 'RSA', n: Buffer.alloc(128, 1).toString('base64url'), e: 'AQAB' }), null);
  assert.equal(algorithmOf({ kty: 'EC', crv: 'P-384', x: 'AAAA', y: 'AAAA' }), null);
  assert.equal(algorithmOf({ kty: 'OKP', crv: 'Ed448', x: 'AAAA' }), null);
  assert.equal(algorithmOf({ kty: 'oct', k: 'AAAA' }), null);
});

test('config: https required (http loopback only or with consent), no URL credentials', () => {
  assert.doesNotThrow(() => assertJwksUri('https://idp.example.com/keys', false));
  assert.doesNotThrow(() => assertJwksUri('http://127.0.0.1:5556/keys', false));
  assert.doesNotThrow(() => assertJwksUri('http://localhost/keys', false));
  assert.throws(() => assertJwksUri('http://idp:5556/dex/keys', false), IdentityConfigError);
  assert.doesNotThrow(() => assertJwksUri('http://idp:5556/dex/keys', true));
  assert.throws(() => assertJwksUri('https://user:senha@idp.example.com/keys', true), IdentityConfigError);
  assert.throws(() => assertJwksUri('ftp://idp.example.com/keys', true), IdentityConfigError);
  assert.throws(() => assertJwksUri('não é url', true), IdentityConfigError);
});

test('config: validating, audience, limits and algorithms', () => {
  const base = { issuer: 'https://idp.test.invalid/dex', audience: 'datacube-api', jwksUri: 'https://idp.test.invalid/keys' };
  const resolved = resolveConfig(base);
  assert.deepEqual(resolved.algorithms, ['RS256', 'ES256', 'EdDSA']);
  assert.deepEqual(resolved.scopes, { read: 'datacube.read', internal: 'datacube.internal' });
  assert.equal(resolveConfig({ ...base, scopes: { read: null } }).scopes.read, null);
  const invalid: Array<Record<string, unknown>> = [
    { issuer: '' }, { issuer: 'sem-esquema' }, { audience: '' }, { algorithms: ['HS256'] }, { algorithms: [] },
    { clockSkewSeconds: 3600 }, { maxTokenLifetimeSeconds: 5 }, { defaultTenantId: 'a b' }, { jwks: { defaultTtlSeconds: 1 } },
  ];
  for (const change of invalid) assert.throws(() => resolveConfig({ ...base, ...change } as typeof base), IdentityConfigError, JSON.stringify(change));
});

// --- actual HTTP search for JWKS (ephemeral local servers) ---

async function serve(handler: Parameters<typeof createServer>[1]): Promise<{ uri: string; close(): Promise<void>; server: Server }> {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { uri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, server, close: () => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); } };
}

test('HTTP search: reads JWKS of the IdP test and max-age of the Cache-Control', async () => {
  idp.cacheControl = 'public, max-age=120';
  try {
    const fetched = await httpJwksFetcher({ timeoutMs: 2000, maxBytes: 65_536 })(idp.jwksUri);
    assert.equal(fetched.maxAgeSeconds, 120);
    assert.equal((fetched.body as { keys: unknown[] }).keys.length, 3);
    idp.cacheControl = 'no-store';
    assert.equal((await httpJwksFetcher({ timeoutMs: 2000, maxBytes: 65_536 })(idp.jwksUri)).maxAgeSeconds, 0);
  } finally {
    idp.cacheControl = undefined;
  }
});

test('HTTP search: status, content type, JSON, size, redirection and time are checked', async () => {
  const fetcher = httpJwksFetcher({ timeoutMs: 300, maxBytes: 2048 });
  const cases: Array<[string, Parameters<typeof createServer>[1]]> = [
    ['500', (_, res) => { res.writeHead(500).end(); }],
    ['html', (_, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end('<html>'); }],
    ['json inválido', (_, res) => { res.writeHead(200, { 'content-type': 'application/json' }).end('{não'); }],
    ['grande com content-length', (_, res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [], pad: 'x'.repeat(4096) })); }],
    ['grande em pedaços', (_, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"keys":[],"pad":"'); for (let i = 0; i < 8; i += 1) res.write('x'.repeat(1024)); res.end('"}'); }],
    ['redirecionamento', (_, res) => { res.writeHead(302, { location: 'http://127.0.0.1:1/' }).end(); }],
    ['lento', () => { /* never responds */ }],
  ];
  for (const [name, handler] of cases) {
    const server = await serve(handler);
    try {
      await assert.rejects(fetcher(server.uri), (error: unknown) => error instanceof Error, name);
    } finally {
      await server.close();
    }
  }
});

test('integration: service with the standard HTTP search valid token of the IdP test and drops to 503 when it stops', async () => {
  const local = await TestIdp.start();
  const service = createIdentityService({ config: local.config({ jwks: { failureBackoffSeconds: 0, minTtlSeconds: 1, maxTtlSeconds: 1, defaultTtlSeconds: 1, refreshCooldownSeconds: 0 } }) });
  const header = `Bearer ${await local.token()}`;
  await service.verify(header);
  assert.equal(local.requests, 1);
  await local.stop();
  // Cache wins in 1 s; without IdP there is no way to renew: closed failure.
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(await reason(service, header), 'unavailable');
});
