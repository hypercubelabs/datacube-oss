// Run only on disposable harness, with private fixture mounted and actual lock Dex.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { createIdentityService } from '@datacube/identity';
import { Client, credentials } from '@grpc/grpc-js';
import { createDexAdmin, localSubject } from '../../src/dex-admin.ts';

const fixture = JSON.parse(readFileSync('/fixture/operator.json', 'utf8'));
const dex = createDexAdmin();
const issuer = 'http://127.0.0.1:18470/auth/identity';
const internal = 'http://idp:5556';
const identity = createIdentityService({ config: { issuer, audience: 'datacube-api', jwksUri: `${internal}/auth/identity/keys`, allowInsecureHttp: true, defaultTenantId: 'installation', defaultWorkspaceId: 'default', scopes: { read: null, internal: null } } });
type Step = 'initialization' | 'mtls-denial' | 'password-hash' | 'account-create' | 'duplicate-create' | 'account-list' | 'password-verify' | 'password-update' | 'authorization' | 'form-status' | 'form-template' | 'form-action' | 'password-submit' | 'wrong-password-status' | 'wrong-password-template' | 'callback-redirect' | 'callback-state' | 'token-exchange' | 'token-status' | 'token-signature' | 'token-subject' | 'token-nonce-audience';
type Scenario = 'management' | 'wrong-password' | 'initial-password' | 'old-password' | 'new-password' | 'restart-new-password' | 'restart-old-password';
let step: Step = 'initialization', scenario: Scenario = 'management';
async function login(password: string, current: Scenario, mustFail = false) {
  scenario = current; step = 'authorization';
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url');
  const url = new URL(`${internal}/auth/identity/auth`);
  url.search = new URLSearchParams({ client_id: 'datacube-web', response_type: 'code', redirect_uri: 'http://127.0.0.1:18470/auth/callback', scope: 'openid email profile audience:server:client_id:datacube-api', state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
  const jar = new Map<string, string>();
  async function request(url: string | URL, init: RequestInit = {}) {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(5000), redirect: 'manual', headers: { cookie: [...jar.values()].join('; '), ...(init.headers ?? {}) } });
    for (const value of response.headers.getSetCookie()) jar.set(value.slice(0, value.indexOf('=')), value.split(';')[0]!);
    return response;
  }
  let response = await request(url);
  for (let i = 0; i < 5 && response.status >= 300 && response.status < 400; i++) {
    const next = new URL(response.headers.get('location')!, issuer); next.protocol = 'http:'; next.host = 'idp:5556'; response = await request(next);
  }
  step = 'form-status'; assert.equal(response.status, 200);
  const html = await response.text();
  step = 'form-template';
  assert.match(html, /name="password"/); assert.match(html, /Datacube/i); assert.doesNotMatch(html, /Log in to Dex|dex-logo|>dex</i);
  const action = html.match(/<form[^>]+action="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
  step = 'form-action'; assert.ok(action);
  const post = new URL(action, internal); post.host = 'idp:5556'; post.protocol = 'http:';
  step = 'password-submit';
  response = await request(post, { method: 'POST', body: new URLSearchParams({ login: fixture.email, password }) });
  if (mustFail) {
    // Dex 2.46.1 Templates.Password(lastWasInvalid=true) returns 401 and the same form with .Invalid.
    // Source: server/templates/templates.go of the fixed version; do not accept 200 to mask absent refusal.
    step = 'wrong-password-status'; assert.equal(response.status, 401);
    step = 'wrong-password-template';
    const rejected = await response.text();
    assert.match(rejected, /name="password"/);
    assert.match(rejected, /class="auth-error"[^>]*role="alert"/);
    assert.match(rejected, /incorrect|invalid/i);
    return;
  }
  step = 'callback-redirect';
  let location = response.headers.get('location');
  for (let i = 0; i < 5 && location && !new URL(location, issuer).pathname.endsWith('/auth/callback'); i++) {
    const next = new URL(location, issuer); next.host = 'idp:5556'; response = await request(next); location = response.headers.get('location');
  }
  assert.ok(location);
  const callback = new URL(location, issuer);
  step = 'callback-state'; assert.equal(callback.searchParams.get('state'), state);
  step = 'token-exchange';
  const tokenResponse = await request(`${internal}/auth/identity/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'datacube-web', redirect_uri: 'http://127.0.0.1:18470/auth/callback', code: callback.searchParams.get('code')!, code_verifier: verifier }) });
  step = 'token-status'; assert.equal(tokenResponse.status, 200);
  const raw = (await tokenResponse.json()).id_token;
  step = 'token-signature';
  const token = await identity.verify(`Bearer ${raw}`);
  step = 'token-subject'; assert.equal(token.subject, localSubject(fixture.userId));
  const claims = JSON.parse(Buffer.from(raw.split('.')[1], 'base64url').toString());
  step = 'token-nonce-audience';
  assert.equal(claims.nonce, nonce); assert.equal(claims.azp, 'datacube-web');
}
try {
  if (process.argv[2] === 'verify-restart') {
    await login(fixture.newPassword, 'restart-new-password');
    await login(fixture.password, 'restart-old-password', true);
    console.log('Real Dex: new password persists after restart; preserved subject; previous password refused.');
  } else {
    step = 'mtls-denial'; await assert.rejects(new Promise((resolve, reject) => {
      const unauthenticated = new Client('idp:5557', credentials.createSsl(readFileSync('/run/secrets/idp_ca')));
      unauthenticated.makeUnaryRequest('/api.Dex/ListPasswords', () => Buffer.alloc(0), (b: Buffer) => b, {}, { deadline: Date.now() + 2000 }, (err, response) => { unauthenticated.close(); err ? reject(Error('mTLS refused')) : resolve(response); });
    }));
    step = 'password-hash'; const password = { email: fixture.email, username: 'Temporary authentication harness', userId: fixture.userId, hash: Buffer.from(await bcrypt.hash(fixture.password, 12)) };
    step = 'account-create'; assert.equal(await dex.create(password), true);
    step = 'duplicate-create'; assert.equal(await dex.create(password), false);
    step = 'account-list'; assert.equal((await dex.list())[0]!.userId, fixture.userId);
    step = 'password-verify'; assert.equal(await dex.verify(fixture.email, fixture.password), true);
    await login(randomBytes(24).toString('hex'), 'wrong-password', true);
    await login(fixture.password, 'initial-password');
    scenario = 'management'; step = 'password-update';
    await dex.update(fixture.email, Buffer.from(await bcrypt.hash(fixture.newPassword, 12)));
    await login(fixture.password, 'old-password', true);
    await login(fixture.newPassword, 'new-password');
    console.log('Real Dex: gRPC mTLS, idempotent creation, template, PKCE/JWT and password exchange passed.');
  }
} catch { console.error(`Dex harness failed at ${scenario}/${step}`); process.exitCode = 1; }
finally { dex.close(); }
