// DAT-272 (SET-06): MFA from the local login point to point in the actual Postgres. The refusal is valid in the API identity (resolve), not only on the screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { createIdentityService } from '@datacube/identity';
import type { IdentityService, VerifiedToken } from '@datacube/identity';
import { keyringFromEnv, sealerOf } from '@datacube/secrets';
import { createTestDb } from '../../../db/test/pg/helpers.ts';
import { createBrowserAuth } from '../../src/browser-auth.ts';
import { createBrowserStore } from '../../src/browser-store.ts';
import { localSubject } from '../../src/dex-admin.ts';
import type { DexAdmin } from '../../src/dex-admin.ts';
import { provisionFirstAdmin } from '../../src/first-admin.ts';
import { createLocalMfa, normalizeRecovery, totp } from '../../src/local-mfa.ts';

const identity = () => createIdentityService({ config: { issuer: 'http://127.0.0.1:8470/auth/identity', audience: 'datacube-api', jwksUri: 'http://127.0.0.1:8470/auth/identity/keys', allowInsecureHttp: true, defaultTenantId: 'installation', defaultWorkspaceId: 'default', scopes: { read: null, internal: null } } });
const login = (subject: string): VerifiedToken => { const at = Math.floor(Date.now() / 1000) - 1; return { subject, issuedAt: at, authenticatedAt: at, expiresAt: at + 3600, tenantId: null, workspaceId: null, scopes: [], actor: null, jti: null, sid: null, fingerprint: randomBytes(32).toString('hex') }; };
const cipher = () => sealerOf(keyringFromEnv({ DATACUBE_SECRET_KEY: randomBytes(32).toString('base64') }), { tenantId: 'installation', workspaceId: 'default', provider: 'local-mfa' });
const decode = (text: string) => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0; const out: number[] = []; for (const ch of text) { value = (value << 5) | a.indexOf(ch); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
const status = (p: Promise<unknown>, code: number) => assert.rejects(p, (e: { status?: number }) => e.status === code);
/** Six digits that do not match any step of the window (the test never depends on the luck of '000000'). */
const wrong = (secret: Buffer, now: number) => { const step = Math.floor(now / 30_000), taken = new Set([-1, 0, 1].map(d => totp(secret, step + d))); let n = 0; while (taken.has(String(n).padStart(6, '0'))) n++; return String(n).padStart(6, '0'); };

async function account(world: Awaited<ReturnType<typeof createTestDb>>, db: ReturnType<Awaited<ReturnType<typeof createTestDb>>['openApp']>, email: string, user: string) {
  const subject = localSubject(user);
  await world.admin.query("INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id) VALUES('installation',$1,$2,$3)", [email, user, subject]);
  await db.withTenant('installation', s => provisionFirstAdmin(s, login(subject)));
  return subject;
}

test('MFA: Encrypted secret, non-second factor refusal in API, replay, lock, single-use recovery and shutdown', async () => {
  const world = await createTestDb(), db = world.openApp(), id = identity();
  let clock = Date.now();
  const mfa = createLocalMfa(db, id, cipher(), () => clock);
  const store = createBrowserStore(db, {} as DexAdmin, id);
  try {
    const subject = await account(world, db, 'mfa@example.invalid', 'mfa-user');
    const first = login(subject);
    assert.deepEqual(await mfa.status(first), { available: true, enabled: false });
    // No key to the vault the installation does not register (closed failure), nor keep secret in clear.
    await status(createLocalMfa(db, id, undefined).enroll(first), 503);

    const enrolled = await mfa.enroll(first);
    assert.match(enrolled.secret, /^[A-Z2-7]{32}$/);
    assert.equal(enrolled.uri, `otpauth://totp/Datacube%3Amfa%40example.invalid?secret=${enrolled.secret}&issuer=Datacube&algorithm=SHA1&digits=6&period=30`);
    const secret = decode(enrolled.secret);
    const stored = (await world.admin.query('SELECT row_to_json(m)::text AS text, encode(ciphertext,\'hex\') AS hex FROM fundacao.local_mfa m')).rows[0];
    assert.ok(!stored.text.includes(enrolled.secret) && !stored.hex.includes(secret.toString('hex')), 'the secret never gets clear on the database');
    // Pending registration does not protect or lock the account: another login still enters.
    assert.equal((await store.authorize(login(subject))).email, 'mfa@example.invalid');
    // Copy encrypted text to another account or other non-decryption factor (AAD attached to the subject and factor).
    const row = (await world.admin.query('SELECT factor_id, key_id, nonce, ciphertext FROM fundacao.local_mfa')).rows[0];
    const sealer = cipher()!;
    assert.equal(sealer.open({ subjectId: subject, factorId: row.factor_id }, { keyId: row.key_id, nonce: row.nonce, ciphertext: row.ciphertext }), null, 'other installation key');
    const own = sealer.seal({ subjectId: subject, factorId: row.factor_id }, secret);
    assert.deepEqual(sealer.open({ subjectId: subject, factorId: row.factor_id }, own), secret);
    assert.equal(sealer.open({ subjectId: localSubject('other-user'), factorId: row.factor_id }, own), null);
    assert.equal(sealer.open({ subjectId: subject, factorId: '00000000-0000-4000-8000-000000000000' }, own), null);
    await status(mfa.confirm(first, wrong(secret, clock)), 403);
    assert.equal((await world.admin.query('SELECT failed_count FROM fundacao.local_mfa')).rows[0].failed_count, 1, 'error counts even with refusal');

    const step = Math.floor(clock / 30_000);
    const confirmed = await mfa.confirm(first, totp(secret, step));
    assert.equal(confirmed.recoveryCodes.length, 10);
    assert.equal(new Set(confirmed.recoveryCodes).size, 10);
    for (const code of confirmed.recoveryCodes) assert.match(code, /^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/);
    const after = (await world.admin.query("SELECT state, failed_count, array_to_string(recovery_hashes, ',') AS hashes FROM fundacao.local_mfa")).rows[0];
    assert.equal(after.state, 'active'); assert.equal(after.failed_count, 0);
    for (const code of confirmed.recoveryCodes) assert.ok(!after.hashes.includes(code) && !after.hashes.includes(code.replaceAll('-', '')));

    // The session you have called continues to be valid; any other token in the account is 401 in the API identity, including Bearer out of the browser.
    assert.equal((await store.authorize(first)).email, 'mfa@example.invalid');
    const second = login(subject);
    await status(store.authorize(second), 401);
    await assert.rejects(db.withTenant('installation', s => id.resolve(s, second, { scope: 'read', callerKind: 'any', allowDelegation: false })), (e: { reason?: string }) => e.reason === 'mfa_required');
    // API Token (dcpat) was created by session that passed through the code: does not ask for MFA again, as in the reference.
    await db.withTenant('installation', s => id.resolve(s, second, { scope: 'read', callerKind: 'any', allowDelegation: false, secondFactor: 'credential' }));
    // Status and sensitive actions also refuse to take the token without a second factor.
    await status(mfa.status(second), 401);
    await status(mfa.disable(second, totp(secret, step + 1)), 401);

    // The same code (even step) is never worth it again; neither is an old step.
    await status(mfa.verify(second, totp(secret, step)), 403);
    await status(mfa.verify(second, totp(secret, step - 1)), 403);
    clock += 30_000;
    assert.deepEqual(await mfa.verify(second, totp(secret, step + 1)), { method: 'totp' });
    assert.equal((await store.authorize(second)).email, 'mfa@example.invalid');

    // Five errors in a row lock for 15 minutes: not even the right code passes until it beats the lock.
    const third = login(subject);
    for (let i = 0; i < 4; i++) await status(mfa.verify(third, wrong(secret, clock)), 403);
    await status(mfa.verify(third, wrong(secret, clock)), 429);
    clock += 30_000;
    await status(mfa.verify(third, totp(secret, step + 2)), 429);
    await status(store.authorize(third), 401);
    clock += 16 * 60_000;
    const later = Math.floor(clock / 30_000);
    assert.deepEqual(await mfa.verify(third, totp(secret, later)), { method: 'totp' });

    // Recovery code: accepted in capital letters and without hyphens, once.
    const fourth = login(subject), fifth = login(subject);
    const code = confirmed.recoveryCodes[3]!;
    assert.deepEqual(await mfa.verify(fourth, code.replaceAll('-', '').toUpperCase()), { method: 'recovery' });
    await status(mfa.verify(fifth, code), 403);
    assert.equal((await mfa.status(fourth)).recoveryCodesRemaining, 9);

    // Another tenant does not see verified factor or tokens (forced RLS).
    await db.withTenant('other', async s => {
      assert.equal((await s.query('SELECT * FROM fundacao.local_mfa')).rows.length, 0);
      assert.equal((await s.query('SELECT * FROM fundacao.mfa_verified_tokens')).rows.length, 0);
    });
    // No secret or code in the audit; just operation and result.
    const audit = (await world.admin.query("SELECT operation, decision, row_to_json(a)::text AS text FROM fundacao.audit a WHERE operation LIKE 'identity.mfa.%' ORDER BY occurred_at")).rows;
    assert.ok(audit.some(r => r.operation === 'identity.mfa.enable' && r.decision === 'allowed'));
    assert.ok(audit.some(r => r.operation === 'identity.mfa.verify' && r.decision === 'denied'));
    for (const r of audit) for (const value of [enrolled.secret, ...confirmed.recoveryCodes]) assert.ok(!r.text.includes(value));

    // Shutdown asks for valid code; off, a new login goes back without second factor.
    await status(mfa.disable(fourth, wrong(secret, clock)), 403);
    clock += 30_000;
    await mfa.disable(fourth, totp(secret, Math.floor(clock / 30_000)));
    assert.equal((await world.admin.query('SELECT count(*)::int AS n FROM fundacao.local_mfa')).rows[0].n, 0);
    assert.equal((await store.authorize(login(subject))).email, 'mfa@example.invalid');
    // Registration started and cancelled leaves nothing.
    await mfa.enroll(fourth); await mfa.cancel(fourth);
    assert.equal((await world.admin.query('SELECT count(*)::int AS n FROM fundacao.local_mfa')).rows[0].n, 0);
  } finally { await world.drop(); }
});

test('MFA in BFF: password without code does not reach the API, check requests CSRF and changes session', async () => {
  const world = await createTestDb(), db = world.openApp(), real = identity();
  let current!: VerifiedToken, authorizeUrl!: URL;
  const id = { ...real, verify: async () => current } as IdentityService;
  const mfa = createLocalMfa(db, id, cipher());
  const store = createBrowserStore(db, {} as DexAdmin, id);
  const app = Fastify();
  createBrowserAuth({ origin: 'http://127.0.0.1:8470', identity: id, store, mfa, ticket: () => { throw Error(); }, fetch: async () => {
    const payload = Buffer.from(JSON.stringify({ azp: 'datacube-web', nonce: authorizeUrl.searchParams.get('nonce'), email: 'bff@example.invalid' })).toString('base64url');
    return Response.json({ id_token: `header.${payload}.signature` });
  } }).register(app);
  app.get('/v1/probe', async request => ({ authorization: request.headers.authorization ?? null }));
  const host = { host: '127.0.0.1:8470' }, origin = 'http://127.0.0.1:8470';
  const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie']).split(';')[0]!;
  async function signIn() {
    const state = await app.inject({ url: '/auth/state', headers: host });
    const cookie = cookieOf(state);
    authorizeUrl = new URL(String((await app.inject({ url: '/auth/login', headers: { ...host, cookie } })).headers.location));
    const back = await app.inject({ url: `/auth/callback?code=c&state=${authorizeUrl.searchParams.get('state')}`, headers: { ...host, cookie } });
    assert.equal(back.headers.location, '/');
    return cookieOf(back);
  }
  try {
    const subject = await account(world, db, 'bff@example.invalid', 'bff-user');
    // Without MFA: the session opens directly and the registration starts with the route with CSRF.
    current = login(subject);
    let cookie = await signIn();
    let state = (await app.inject({ url: '/auth/state', headers: { ...host, cookie } })).json();
    assert.equal(state.authenticated, true); assert.equal(state.mfaRequired, undefined);
    const csrf = state.csrfToken;
    assert.deepEqual((await app.inject({ url: '/auth/mfa', headers: { ...host, cookie } })).json(), { available: true, enabled: false });
    assert.equal((await app.inject({ method: 'POST', url: '/auth/mfa/enroll', payload: {}, headers: { ...host, cookie, origin } })).statusCode, 403, 'without CSRF');
    assert.equal((await app.inject({ method: 'POST', url: '/auth/mfa/enroll', payload: {}, headers: { ...host, cookie, origin: 'http://evil.invalid', 'x-datacube-csrf': csrf } })).statusCode, 403, 'outra origem');
    const enrolled = await app.inject({ method: 'POST', url: '/auth/mfa/enroll', payload: {}, headers: { ...host, cookie, origin, 'x-datacube-csrf': csrf } });
    assert.equal(enrolled.statusCode, 201);
    assert.equal(enrolled.headers['cache-control'], 'no-store');
    const secret = decode(enrolled.json().secret);
    assert.equal((await app.inject({ method: 'POST', url: '/auth/mfa/confirm', payload: { code: 'abc' }, headers: { ...host, cookie, origin, 'x-datacube-csrf': csrf } })).statusCode, 400);
    const used = Math.floor(Date.now() / 30_000);
    const confirmed = await app.inject({ method: 'POST', url: '/auth/mfa/confirm', payload: { code: totp(secret, used) }, headers: { ...host, cookie, origin, 'x-datacube-csrf': csrf } });
    assert.equal(confirmed.statusCode, 200); assert.equal(confirmed.json().recoveryCodes.length, 10);
    assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).statusCode, 200, 'the session you called continues');

    // New login: password passes, but session is pending and API refuses (401) to code.
    current = login(subject);
    cookie = await signIn();
    state = (await app.inject({ url: '/auth/state', headers: { ...host, cookie } })).json();
    assert.equal(state.authenticated, false); assert.equal(state.mfaRequired, true);
    assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).statusCode, 401);
    assert.equal((await app.inject({ url: '/auth/mfa', headers: { ...host, cookie } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/auth/mfa/verify', payload: { code: '000000' }, headers: { ...host, cookie, origin } })).statusCode, 403, 'without CSRF');
    assert.equal((await app.inject({ method: 'POST', url: '/auth/mfa/verify', payload: { code: wrong(secret, Date.now()) }, headers: { ...host, cookie, origin, 'x-datacube-csrf': state.csrfToken } })).statusCode, 403);
    // The confirm code has already been spent (anti-replay): it is worth the next step, accepted by the tolerance of one step.
    assert.equal((await app.inject({ method: 'POST', url: '/auth/mfa/verify', payload: { code: totp(secret, used) }, headers: { ...host, cookie, origin, 'x-datacube-csrf': state.csrfToken } })).statusCode, 403);
    const passed = await app.inject({ method: 'POST', url: '/auth/mfa/verify', payload: { code: totp(secret, used + 1) }, headers: { ...host, cookie, origin, 'x-datacube-csrf': state.csrfToken } });
    assert.equal(passed.statusCode, 200);
    const verifiedCookie = cookieOf(passed);
    assert.notEqual(verifiedCookie, cookie, 'new session after the second factor');
    assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).statusCode, 401, 'o cookie pendente morre');
    assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie: verifiedCookie } })).statusCode, 200);
    assert.equal((await app.inject({ url: '/auth/state', headers: { ...host, cookie: verifiedCookie } })).json().authenticated, true);
    // Verify in an open session is no way to go.
    assert.equal((await app.inject({ method: 'POST', url: '/auth/mfa/verify', payload: { code: '000000' }, headers: { ...host, cookie: verifiedCookie, origin, 'x-datacube-csrf': passed.json().csrfToken } })).statusCode, 409);
    assert.ok(normalizeRecovery(confirmed.json().recoveryCodes[0]));
  } finally { await app.close(); await world.drop(); }
});
