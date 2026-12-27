// DAT-272 (SET-06) and #422: CLI login by browser with an account that has MFA. The #/cli-login screen creates the personal token with the
// browser session (POST /v1/access-tokens, 90 days, 8 families) and CLI confers the secret on GET /v1/session before recording the profile.
// The second factor happens in the browser: the session that only passed the password does not create token; the one that passed the code creates,
// and the personal token goes to CLI, as in the reference. Disposable PostgreSQL and IdP test.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { buildWorld, A } from './world.ts';
import type { World } from './world.ts';

let w: World;
const families = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'];
let keys = 0;
const call = (method: 'GET' | 'POST', url: string, token: string, payload?: unknown) =>
  w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(method === 'GET' ? {} : { 'idempotency-key': `cli-${++keys}` }) }, ...(payload === undefined ? {} : { payload: payload as object }) });
// The body that the CLI authorization screen sends (src/real/cli-login.js with tokenBody): computer name, 90 days, written in the 8 families.
const cliToken = () => ({ name: 'Datacube CLI · notebook-ana', expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(), scopes: families.map(family => ({ family, access: 'write' })) });
// Local Login: id_token has iat and auth_time (identity refuses token from local account without them).
const login = () => w.token({ sub: 'ana', issuedAt: -5, claims: { auth_time: Math.floor(Date.now() / 1000) - 5 } });
// BFF records the header and content token (SHA-256) fingerprint of the code (local-mfa.ts, remember).
const passSecondFactor = async (token: string) => {
  const fingerprint = createHash('sha256').update(token.split('.').slice(0, 2).join('.')).digest('hex');
  await w.testDb.admin.query("INSERT INTO fundacao.mfa_verified_tokens(tenant_id,fingerprint,subject_id,expires_at) VALUES($1,$2,'ana',clock_timestamp()+interval '1 hour')", [A, fingerprint]);
};

before(async () => {
  w = await buildWorld();
  await w.testDb.admin.query("INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id) VALUES($1,'ana@example.invalid','ana-user','ana')", [A]);
  await w.testDb.admin.query(`INSERT INTO fundacao.local_mfa(tenant_id,subject_id,factor_id,state,key_id,nonce,ciphertext,activated_at)
    VALUES($1,'ana',gen_random_uuid(),'active','0123456789abcdef',$2,$3,clock_timestamp())`, [A, randomBytes(12), randomBytes(36)]);
});
after(async () => { if (w) { assert.deepEqual(w.unexpected, []); await w.close(); } });

test('CLI with MFA: Only the session that passed the code creates the token, and the personal token goes on at CLI', async () => {
  // Password without code: API refuses everything, including creating the token that CLI screen would ask for.
  const passwordOnly = await login();
  assert.equal((await call('GET', '/v1/session', passwordOnly)).statusCode, 401);
  const refused = await call('POST', '/v1/access-tokens', passwordOnly, cliToken());
  assert.equal(refused.statusCode, 401, refused.body);
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM aplicacoes.credentials WHERE subject_id='ana'")).rows[0].n, 0, 'no token is born without the second factor');

  // After the code in the browser, the same screen creates the personal CLI token.
  const verified = await login();
  await passSecondFactor(verified);
  assert.equal((await call('GET', '/v1/session', verified)).statusCode, 200);
  const created = await call('POST', '/v1/access-tokens', verified, cliToken());
  assert.equal(created.statusCode, 201, created.body);
  const { secret, token } = created.json();
  assert.match(secret, /^dcpat\./);
  assert.equal(token.scopes.length, 8);

  // CLI checks the secret before recording the profile (browser-login.ts): the personal token is valid without asking for the code again.
  const session = await call('GET', '/v1/session', secret);
  assert.equal(session.statusCode, 200, session.body);
  // The password token is still worthless, and the personal token does not emit another token.
  assert.equal((await call('GET', '/v1/session', passwordOnly)).statusCode, 401);
  assert.equal((await call('POST', '/v1/access-tokens', secret, cliToken())).statusCode, 403);
});
