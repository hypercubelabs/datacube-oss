import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { installationOrigin, parsePublicOrigin } from '../../src/public-origin.ts';
import { browserIdpConfiguration } from '../../src/idp-configuration.ts';
import { createBrowserAuth } from '../../src/browser-auth.ts';
import type { BrowserStore } from '../../src/browser-store.ts';
import type { IdentityService } from '@datacube/identity';

test('public address: default is port loopback; accepts name or IPv4 with http(s) and refuses the rest', () => {
  assert.deepEqual(installationOrigin(8470), { origin: 'http://127.0.0.1:8470', host: '127.0.0.1:8470', hostname: '127.0.0.1', protocol: 'http:', port: 8470, loopback: true });
  const lan = installationOrigin(8470, 'http://datacube.server.example.invalid:8470/');
  assert.equal(lan.origin, 'http://datacube.server.example.invalid:8470'); assert.equal(lan.loopback, false);
  assert.equal(parsePublicOrigin('http://192.168.15.3:8470').host, '192.168.15.3:8470');
  const https = parsePublicOrigin('https://datacube.example.invalid:443');
  assert.equal(https.host, 'datacube.example.invalid'); assert.equal(https.port, 443);
  for (const bad of ['ftp://x.invalid', 'http://user@x.invalid:8470', 'http://x.invalid:8470/app', 'http://x.invalid:8470/?a=1', 'http://x.invalid:8470#a', 'http://[::1]:8470', 'http://under_score.invalid', 'not a url'])
    assert.throws(() => parsePublicOrigin(bad), bad);
  assert.throws(() => installationOrigin(80));
});

test('identity: sender and login returns follow public address', () => {
  const local = browserIdpConfiguration(8470);
  assert.equal(local.issuer, 'http://127.0.0.1:8470/auth/identity');
  const lan = browserIdpConfiguration(8470, undefined, 'http://datacube.server.example.invalid:8470');
  assert.equal(lan.issuer, 'http://datacube.server.example.invalid:8470/auth/identity');
  const uris = lan.staticClients.flatMap((c: { redirectURIs: string[] }) => c.redirectURIs);
  assert.deepEqual(uris, ['http://datacube.server.example.invalid:8470/auth/callback', 'http://datacube.server.example.invalid:8470/auth/bootstrap/callback']);
});

test('login by public address: Host and Origin need to be his; loopback is turned down; https marks the Secure cookie', async () => {
  const store = { setupRequired: async () => false } as unknown as BrowserStore;
  for (const [origin, host, secure] of [['http://datacube.server.example.invalid:8470', 'datacube.server.example.invalid:8470', false], ['https://datacube.example.invalid', 'datacube.example.invalid', true]] as const) {
    const app = Fastify();
    createBrowserAuth({ origin, store, identity: {} as IdentityService, ticket: () => { throw Error(); } }).register(app);
    try {
      const state = await app.inject({ url: '/auth/state', headers: { host } });
      assert.equal(state.statusCode, 200);
      const cookie = String(state.headers['set-cookie']);
      assert.equal(cookie.includes('; Secure'), secure);
      assert.equal((await app.inject({ url: '/auth/state', headers: { host: '127.0.0.1:8470' } })).statusCode, 403);
      const login = await app.inject({ url: '/auth/login', headers: { host, cookie: cookie.split(';')[0]! } });
      assert.equal(login.statusCode, 302);
      const to = new URL(String(login.headers.location));
      assert.equal(to.origin, origin);
      assert.equal(to.searchParams.get('redirect_uri'), `${origin}/auth/callback`);
      const csrf = state.json().csrfToken;
      assert.equal((await app.inject({ method: 'POST', url: '/auth/logout', payload: {}, headers: { host, cookie: cookie.split(';')[0]!, origin: 'http://127.0.0.1:8470', 'x-datacube-csrf': csrf } })).statusCode, 403);
      assert.equal((await app.inject({ method: 'POST', url: '/auth/logout', payload: {}, headers: { host, cookie: cookie.split(';')[0]!, origin, 'x-datacube-csrf': csrf } })).statusCode, 204);
    } finally { await app.close(); }
  }
});
