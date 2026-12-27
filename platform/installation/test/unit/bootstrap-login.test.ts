import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { browserLogin } from '../../src/bootstrap-login.ts';
import type { VerifiedToken } from '@datacube/identity';

test('bootstrap PKCE: incorrect state does not exchange code; valid callback checks token/nonce; replay is refused', async () => {
  let ready!: (value: { url: URL; port: number }) => void;
  const listening = new Promise<{ url: URL; port: number }>(resolve => { ready = resolve; });
  let release!: () => void;
  const responseGate = new Promise<void>(resolve => { release = resolve; });
  let exchanged!: () => void;
  const exchangeStarted = new Promise<void>(resolve => { exchanged = resolve; });
  let exchanges = 0, verifications = 0;
  let auth!: URL;
  const operation = browserLogin('http://127.0.0.1:8470/dex', { verify: async () => { verifications++; return {} as VerifiedToken; } }, {
    host: '127.0.0.1', port: 0, timeoutMs: 5000,
    onReady: (url, port) => { auth = url; ready({ url, port }); },
    fetch: async (_url, init) => {
      exchanges++; exchanged();
      const form = init!.body as URLSearchParams;
      assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), auth.searchParams.get('code_challenge'));
      await responseGate;
      const payload = Buffer.from(JSON.stringify({ nonce: auth.searchParams.get('nonce'), azp: 'datacube-bootstrap' })).toString('base64url');
      return Response.json({ id_token: `header.${payload}.signature` });
    },
  });
  const { url, port } = await listening;
  const endpoint = `http://127.0.0.1:${port}/auth/bootstrap/callback`;
  assert.equal((await fetch(`${endpoint}?code=a&state=wrong`)).status, 400);
  assert.equal(exchanges, 0);
  const callback = `${endpoint}?code=a&state=${url.searchParams.get('state')}`;
  const first = fetch(callback);
  // The exchange is pending; another call with the same state is already replay.
  await exchangeStarted;
  assert.equal((await fetch(callback)).status, 400);
  release();
  assert.equal((await first).status, 200);
  assert.match(await operation, /^header\./);
  assert.equal(exchanges, 1);
  assert.equal(verifications, 1);
});

test('bootstrap fecha callback ao esgotar o prazo', async () => {
  const operation = browserLogin('http://127.0.0.1:8470/dex', { verify: async () => ({} as VerifiedToken) }, { host: '127.0.0.1', port: 0, timeoutMs: 30, onReady() {} });
  await assert.rejects(operation, /expirado/);
});

test('bootstrap refuses token with different nonce even after checking signature and closes callback', async () => {
  let ready!: (value: { url: URL; port: number }) => void;
  const listening = new Promise<{ url: URL; port: number }>(resolve => { ready = resolve; });
  let verifications = 0;
  const operation = browserLogin('http://127.0.0.1:8470/dex', { verify: async () => { verifications++; return {} as VerifiedToken; } }, {
    host: '127.0.0.1', port: 0, timeoutMs: 5000,
    onReady: (url, port) => ready({ url, port }),
    fetch: async () => Response.json({ id_token: 'header.' + Buffer.from(JSON.stringify({ nonce: 'wrong', azp: 'datacube-bootstrap' })).toString('base64url') + '.signature' }),
  });
  const refused = assert.rejects(operation, /recusado/);
  const { url, port } = await listening;
  const response = await fetch(`http://127.0.0.1:${port}/auth/bootstrap/callback?code=a&state=${url.searchParams.get('state')}`);
  assert.equal(response.status, 400);
  await refused;
  assert.equal(verifications, 1);
});
