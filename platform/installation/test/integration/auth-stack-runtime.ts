// Real HTTP by gateway; synthetic fixtures exist only in the private folder of this harness.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createDatabase } from '@datacube/db';

const origin = 'http://127.0.0.1:18470';
type Stage = 'fixture' | 'ready' | 'setup-state' | 'setup-negative' | 'setup-bind' | 'setup-account' | 'login' | 'login-form' | 'login-submit' | 'login-callback' | 'login-replay' | 'session' | 'enroll' | 'csrf' | 'bearer' | 'pending-code' | 'pending-callback' | 'late-token' | 'reset' | 'revocation' | 'replay' | 'database' | 'persist' | 'restart-session' | 'restart-login' | 'logout';
let stage: Stage = 'fixture', lastIdentityPost = 0;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sleep = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
// One credit every 13 s respects the real zone 5 POST/min without turning off the limiter.
async function pace() {
  const wait = Math.max(0, 13_000 - (Date.now() - lastIdentityPost));
  if (wait) await sleep(wait);
  lastIdentityPost = Date.now();
}
class Browser {
  cookies = new Map<string, string>();
  csrf = '';
  async request(path: string, init: RequestInit = {}) {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    if (init.method === 'POST' && url.pathname.startsWith('/auth/identity/')) await pace();
    const headers = new Headers(init.headers);
    headers.set('Host', '127.0.0.1:18470');
    headers.set('Cookie', [...this.cookies.values()].join('; '));
    if (init.method === 'POST') {
      headers.set('Origin', origin);
      if (!headers.has('X-Datacube-CSRF')) headers.set('X-Datacube-CSRF', this.csrf);
    }
    // http.request preserves explicit Host; fetch/Undici normalizes it to the internal destination.
    const payload = init.body instanceof URLSearchParams ? init.body.toString() : typeof init.body === 'string' ? init.body : undefined;
    if (init.body instanceof URLSearchParams) headers.set('Content-Type', 'application/x-www-form-urlencoded');
    if (payload !== undefined) headers.set('Content-Length', String(Buffer.byteLength(payload)));
    const response = await new Promise<Response>((resolve, reject) => {
      const req = httpRequest({ hostname: 'gateway', port: 8080, path: url.pathname + url.search, method: init.method ?? 'GET', headers: Object.fromEntries(headers) }, res => {
        const chunks: Buffer[] = []; let size = 0;
        res.on('data', chunk => { size += chunk.length; if (size > 1_048_576) { req.destroy(Error()); return; } chunks.push(Buffer.from(chunk)); });
        res.on('error', () => reject(Error()));
        res.on('end', () => {
          const received = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) received.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
          const status = res.statusCode!;
          resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: received }));
        });
      });
      req.setTimeout(20_000, () => req.destroy(Error()));
      req.on('error', () => reject(Error()));
      req.end(payload);
    });
    for (const value of response.headers.getSetCookie()) this.cookies.set(value.slice(0, value.indexOf('=')), value.split(';')[0]!);
    return response;
  }
  async state() {
    const response = await this.request('/auth/state'); assert.equal(response.status, 200);
    const state = await response.json(); assert.match(state.csrfToken, /^[\w-]{43}$/); this.csrf = state.csrfToken; return state;
  }
  post(path: string, body: unknown, headers?: HeadersInit) {
    return this.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  }
}
async function passwordForm(browser: Browser, start: string, email: string, password: string, rejected = false) {
  stage = 'login-form';
  let response = await browser.request(start);
  for (let i = 0; i < 8 && response.status >= 300 && response.status < 400; i++) {
    response = await browser.request(response.headers.get('location')!);
  }
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  const html = await response.text();
  assert.match(html, /name="password"/); assert.match(html, /Datacube/);
  const action = html.match(/<form[^>]+action="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&'); assert.ok(action);
  stage = 'login-submit';
  response = await browser.request(action, { method: 'POST', body: new URLSearchParams({ login: email, password }) });
  if (rejected) {
    assert.equal(response.status, 401); assert.match(await response.text(), /class="auth-error"/); return null;
  }
  for (let i = 0; i < 8; i++) {
    const next = response.headers.get('location'); assert.ok(next);
    const url = new URL(next, origin); assert.equal(url.origin, origin);
    if (url.pathname === '/auth/callback') return url.toString();
    response = await browser.request(url.toString());
  }
  throw Error();
}
async function login(browser: Browser, email: string, password: string, reject = false) {
  stage = 'login';
  const callback = await passwordForm(browser, '/auth/login', email, password, reject);
  if (reject) return;
  assert.ok(callback); stage = 'login-callback';
  const result = await browser.request(callback); assert.equal(result.status, 303); assert.equal(result.headers.get('location'), '/');
  const state = await browser.state(); assert.equal(state.authenticated, true); assert.equal(state.profile.email, email);
  stage = 'login-replay';
  assert.equal((await browser.request(callback)).headers.get('location'), '/?auth=failed');
}
async function session(browser: Browser, bearer?: string) {
  stage = 'session';
  const response = await browser.request('/v1/session', bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {});
  assert.equal(response.status, 200);
  const result = await response.json(); assert.equal(result.authentication, 'oidc'); assert.equal(result.issuer, `${origin}/auth/identity`);
  assert.ok(result.principal.subjectId); return result;
}
async function pendingBearer(email: string, password: string) {
  stage = 'bearer';
  const browser = new Browser(), verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ client_id: 'datacube-web', response_type: 'code', redirect_uri: `${origin}/auth/callback`, scope: 'openid email profile audience:server:client_id:datacube-api', prompt: 'login', nonce: randomBytes(32).toString('base64url'), state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  const callback = await passwordForm(browser, `/auth/identity/auth?${query}`, email, password); assert.ok(callback);
  const url = new URL(callback); assert.equal(url.searchParams.get('state'), state);
  return async () => {
    stage = 'bearer';
    const response = await browser.request('/auth/identity/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'datacube-web', redirect_uri: `${origin}/auth/callback`, code: url.searchParams.get('code')!, code_verifier: verifier }) });
    assert.equal(response.status, 200); const token = (await response.json()).id_token; assert.equal(typeof token, 'string'); return token as string;
  };
}
async function database(subject: string, recoveryKey: string) {
  stage = 'database';
  const db = createDatabase({ connectionString: readFileSync('/run/secrets/app_database_url', 'utf8') });
  try {
    await db.withTenant('installation', async tx => {
      const roles = await tx.query<{ rolsuper: boolean; rolbypassrls: boolean }>('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
      assert.equal(roles.rows[0]!.rolsuper, false); assert.equal(roles.rows[0]!.rolbypassrls, false);
      const humans = (await tx.query<{ subject_id: string }>("SELECT subject_id FROM fundacao.memberships WHERE subject_kind='human'")).rows;
      assert.equal(humans.length, 1); assert.equal(humans[0]!.subject_id, subject);
      const policies = (await tx.query('SELECT policy_id FROM fundacao.policies')).rows; assert.equal(policies.length, 16);
      assert.equal((await tx.query('SELECT 1 FROM dados.datasets')).rows.length, 0);
      const account = (await tx.query<{ recovery_hash: string; resetting: boolean; provision_pending: boolean; migration_digest: string | null }>('SELECT recovery_hash,resetting,provision_pending,migration_digest FROM fundacao.local_accounts')).rows;
      assert.equal(account.length, 1); assert.equal(account[0]!.recovery_hash, digest(recoveryKey));
      assert.equal(account[0]!.resetting, false); assert.equal(account[0]!.provision_pending, false); assert.equal(account[0]!.migration_digest, null);
    });
    await db.withTenant('other', async tx => { assert.equal((await tx.query('SELECT 1 FROM fundacao.local_accounts')).rows.length, 0); });
  } finally { await db.close(); }
}

try {
  const fixture = JSON.parse(readFileSync('/fixture/operator.json', 'utf8'));
  const browser = new Browser();
  stage = 'ready'; assert.equal((await browser.request('/readyz')).status, 200);
  if (process.argv[2] === 'verify-restart') {
    const saved = JSON.parse(readFileSync('/fixture/state.json', 'utf8'));
    stage = 'restart-session';
    browser.cookies = new Map(saved.cookies); browser.csrf = saved.csrf;
    assert.equal((await browser.request('/v1/session')).status, 401);
    assert.equal((await new Browser().request('/v1/session', { headers: { Authorization: `Bearer ${saved.oldBearer}` } })).status, 401);
    assert.equal((await new Browser().request('/v1/session', { headers: { Authorization: `Bearer ${saved.lateBearer}` } })).status, 401);
    stage = 'restart-login';
    const fresh = new Browser(); await login(fresh, fixture.email, fixture.nextPassword);
    assert.equal((await session(fresh)).principal.subjectId, saved.subject);
    await database(saved.subject, saved.recoveryKey);
    stage = 'replay';
    assert.equal((await fresh.post('/auth/recovery/reset', { email: fixture.email, recoveryKey: saved.oldRecoveryKey, password: fixture.password })).status, 403);
    stage = 'logout'; assert.equal((await fresh.post('/auth/logout', {})).status, 204);
    assert.equal((await fresh.request('/v1/session')).status, 401);
    console.log('AUTH_STACK restart PASS: login, subject, grants, recovery, revocation, RLS and logout.');
  } else {
    stage = 'setup-state'; const initial = await browser.state(); assert.equal(initial.setupRequired, true); assert.equal(initial.authenticated, false);
    stage = 'setup-negative';
    assert.equal((await browser.post('/auth/setup/account', { email: fixture.email, password: fixture.password })).status, 403);
    assert.equal((await browser.post('/auth/setup/bind', { ticket: 'x'.repeat(43) })).status, 403);
    stage = 'setup-bind'; assert.equal((await browser.post('/auth/setup/bind', { ticket: fixture.ticket })).status, 204);
    const intruder = new Browser(); await intruder.state();
    assert.equal((await intruder.post('/auth/setup/bind', { ticket: fixture.ticket })).status, 403);
    stage = 'setup-account';
    assert.equal((await browser.post('/auth/setup/account', { email: fixture.email, password: fixture.password })).status, 201);
    await login(browser, fixture.email, fixture.password);
    const subject = (await session(browser)).principal.subjectId;
    stage = 'csrf'; assert.equal((await browser.post('/auth/logout', {}, { 'X-Datacube-CSRF': 'wrong' })).status, 403);
    stage = 'enroll';
    const enrolled = await browser.post('/auth/recovery/enroll', {}); assert.equal(enrolled.status, 201);
    const oldRecoveryKey = (await enrolled.json()).recoveryKey; assert.match(oldRecoveryKey, /^[\w-]{43}$/);
    assert.equal((await browser.post('/auth/recovery/enroll', {})).status, 409);
    const oldBearer = await (await pendingBearer(fixture.email, fixture.password))();
    assert.equal((await session(new Browser(), oldBearer)).principal.subjectId, subject);
    stage = 'pending-code';
    const exchangePending = await pendingBearer(fixture.email, fixture.password);
    const pendingBrowser = new Browser();
    const pendingCallback = await passwordForm(pendingBrowser, '/auth/login', fixture.email, fixture.password); assert.ok(pendingCallback);
    stage = 'reset';
    const recovery = new Browser(); await recovery.state();
    const reset = await recovery.post('/auth/recovery/reset', { email: fixture.email, recoveryKey: oldRecoveryKey, password: fixture.nextPassword }); assert.equal(reset.status, 200);
    const recoveryKey = (await reset.json()).recoveryKey; assert.match(recoveryKey, /^[\w-]{43}$/); assert.notEqual(recoveryKey, oldRecoveryKey);
    // Crossing the second of the cut reproduces old iat novo/auth_time; it is not guaranteed atomity of bcrypt in flight.
    await sleep(2100);
    const lateBearer = await exchangePending();
    stage = 'late-token';
    const lateClaims = JSON.parse(Buffer.from(lateBearer.split('.')[1]!, 'base64url').toString());
    assert.ok(lateClaims.iat > lateClaims.auth_time);
    assert.equal((await new Browser().request('/v1/session', { headers: { Authorization: `Bearer ${lateBearer}` } })).status, 401);
    stage = 'pending-callback';
    const refusedCallback = await pendingBrowser.request(pendingCallback);
    assert.equal(refusedCallback.status, 303); assert.equal(refusedCallback.headers.get('location'), '/?auth=failed');
    assert.equal((await pendingBrowser.state()).authenticated, false);
    stage = 'revocation';
    assert.equal((await browser.request('/v1/session')).status, 401);
    assert.equal((await new Browser().request('/v1/session', { headers: { Authorization: `Bearer ${oldBearer}` } })).status, 401);
    stage = 'replay';
    assert.equal((await recovery.post('/auth/recovery/reset', { email: fixture.email, recoveryKey: oldRecoveryKey, password: fixture.password })).status, 403);
    await login(new Browser(), fixture.email, fixture.password, true);
    const fresh = new Browser(); await login(fresh, fixture.email, fixture.nextPassword);
    assert.equal((await session(fresh)).principal.subjectId, subject);
    stage = 'setup-negative';
    assert.equal((await fresh.post('/auth/setup/account', { email: 'other@example.invalid', password: fixture.password })).status, 409);
    await database(subject, recoveryKey);
    stage = 'persist';
    writeFileSync('/fixture/state.json', JSON.stringify({ subject, recoveryKey, oldRecoveryKey, oldBearer, lateBearer, cookies: [...fresh.cookies], csrf: fresh.csrf }), { mode: 0o600, flag: 'wx' });
    console.log('AUTH_STACK flow PASS: setup, PKCE/BFF, enrollment, reset, replay, revocation and RLS.');
  }
} catch { console.error(`AUTH_STACK failed at ${stage}`); process.exitCode = 1; }
