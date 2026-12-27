// DAT-248 (Slice 4): OAuth U2M of API-managed connectors with real PostgreSQL, keyed safe and SIMULADO provider in loopback.
// Proof: only admin sets up the app, starts and disconnects; invalid, repeated, expired or otherwise person status is refused before any exchange;
// wrong PKCE, invalid and redirect code forged are rejected with closed code (no provider text); exchange and refresh work; token and secret never
// appear in response, audit, book of secrets or error; disconnect revoke and delete; other tenant and other workspace do not see or use the connection.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { localEgress } from '@datacube/ai-router';
import { isValid } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { A, B, WS, dat100World } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
import { PROVIDER_TEXT, secrets as app, startOAuthSim } from './managed-oauth-sim.ts';
import type { OAuthSim } from './managed-oauth-sim.ts';

const SPEC = 'databricks-google-drive', ORIGIN = 'https://datacube.example.invalid', CALLBACK = '/v1/managed-connectors/oauth/callback';
const flags = ['DATACUBE_DATABASE_CONNECTORS', 'DATACUBE_CUSTOM_CONNECTORS'] as const;
const original = flags.map(key => process.env[key]);
let w: Dat100World, sim: OAuthSim, nowMs = Date.now();
let connection = '', revision = 1;
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, who = 'admin', headers: Record<string, string> = {}, tenant = A, workspace = WS) => w.call(method, url, body, who, headers, tenant, workspace);
const stateOf = (authorizationUrl: string): string => new URL(authorizationUrl).searchParams.get('state')!;
const challengeOf = (authorizationUrl: string): string => new URL(authorizationUrl).searchParams.get('code_challenge')!;
const callback = (query: Record<string, string>, who = 'admin', accept = 'application/json') => call('GET', CALLBACK + '?' + new URLSearchParams(query).toString(), undefined, who, { accept });
/** Starts a flow like admin and causes the provider to issue the code of that consent. */
async function consent(who = 'admin') {
  const start = await call('GET', `/v1/custom-connections/${connection}/oauth/start`, undefined, who);
  assert.equal(start.statusCode, 200, start.body);
  const url = start.json().authorizationUrl as string;
  return { url, state: stateOf(url), code: sim.issueCode({ challenge: challengeOf(url), redirectUri: ORIGIN + CALLBACK }) };
}
const leaks = (text: string): string[] => [app.clientSecret, ...sim.issued, PROVIDER_TEXT].filter(value => text.includes(value));
const sql = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = [], tenant = A) => w.app.withTenant(tenant, s => s.query<T>(text, params));

before(async () => {
  for (const key of flags) process.env[key] = 'on';
  sim = await startOAuthSim();
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  w = await dat100World({ secrets, managedOauth: { origin: ORIGIN, client: { egress: domains => localEgress({ hosts: domains }), timeoutMs: 2000 }, endpoints: { [SPEC]: sim.endpoints }, domains: { [SPEC]: [sim.host] }, now: () => new Date(nowMs) } });
  // The admin needs to read, create and execute connections to consent to them (the world only gives this to Ana).
  await w.app.withTenant(A, async s => {
    for (const kind of ['connector', 'custom-connector', 'schema', 'catalog', 'dataset']) await publishPolicy(s, adminContext(A, WS), { policyId: `admin-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind }, operations: ['create', 'read', 'write', 'execute'], allowedColumns: ['id'] });
  });
});
after(async () => {
  await w?.close();
  await sim?.close();
  flags.forEach((key, index) => { const value = original[index]; if (value === undefined) delete process.env[key]; else process.env[key] = value; });
});

test('OAuth connection is stopped: without app, the state says what is missing; token in creation request is refused; only admin saves the app and secret never returns', async () => {
  const prepared = await call('POST', `/v1/managed-connectors/${SPEC}/prepare`, {});
  assert.equal(prepared.statusCode, 201, prepared.body);
  assert.deepEqual(prepared.json().spec.parameters.map((p: { name: string; secret: boolean; required: boolean }) => [p.name, p.secret, p.required]), [['token', true, false]], 'access token only, never required in the definition');
  const connector = prepared.json().ref.id;
  assert.equal((await call('POST', '/v1/custom-connections', { connector, name: 'Drive', destination: null, options: {}, secrets: { token: 'token-colado' } })).statusCode, 400, 'the token only enters by consent');
  const created = await call('POST', '/v1/custom-connections', { connector, name: 'Drive', destination: null, options: {}, secrets: {} });
  assert.equal(created.statusCode, 201, created.body);
  connection = created.json().ref.id; revision = created.json().revision;
  assert.deepEqual(created.json().destination, { host: 'www.googleapis.com', port: 443, tls: true });
  const status = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.equal(status.statusCode, 200, status.body);
  assert.ok(isValid('ManagedOAuthStatus', status.json()));
  assert.deepEqual([status.json().state, status.json().missing, status.json().redirectUri, status.json().clientId], ['unconfigured', ['client_id', 'client_secret', 'consent'], ORIGIN + CALLBACK, null]);
  assert.deepEqual(status.json().scopes, ['https://www.googleapis.com/auth/drive.readonly']);
  const parked = await call('POST', `/v1/custom-connections/${connection}/test`, {}, 'admin', { 'if-match': `"${revision}"` });
  assert.equal(parked.statusCode, 422); assert.equal(parked.json().code, 'credential_missing');
  // Only admin: the common person (connector not too) receives 403 and the refusal is audited.
  assert.equal((await call('PUT', `/v1/custom-connections/${connection}/oauth/app`, { clientId: app.clientId, clientSecret: app.clientSecret }, 'ana')).statusCode, 403);
  assert.equal((await call('GET', `/v1/custom-connections/${connection}/oauth/start`, undefined, 'ana')).statusCode, 403);
  assert.equal((await call('PUT', `/v1/custom-connections/${connection}/oauth/app`, { clientId: app.clientId }, 'admin')).statusCode, 400);
  assert.equal((await call('GET', `/v1/custom-connections/${connection}/oauth/start`)).statusCode, 422, 'no app doesn\'t start');
  const saved = await call('PUT', `/v1/custom-connections/${connection}/oauth/app`, { clientId: app.clientId, clientSecret: app.clientSecret });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual([saved.json().state, saved.json().missing, saved.json().clientId], ['configured', ['consent'], app.clientId]);
  assert.deepEqual(leaks(saved.body), [], 'client secret never comes back');
  const denied = await sql("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='managed.oauth.app' AND decision='denied'");
  assert.equal(denied.rows[0]!.n, 1);
  // Another tenant and another workspace from the same tenant do not see her connection or OAuth.
  assert.equal((await call('GET', `/v1/custom-connections/${connection}/oauth`, undefined, 'admin', {}, B, WS)).statusCode, 404);
  assert.equal((await call('GET', `/v1/custom-connections/${connection}/oauth`, undefined, 'admin', {}, A, 'ws-2')).statusCode, 404);
  assert.equal((await call('PUT', `/v1/custom-connections/${connection}/oauth/app`, { clientId: 'x', clientSecret: 'y' }, 'admin', {}, A, 'ws-2')).statusCode, 404);
});

test('Connect mounts the right authorization URL: spec provider, scopes, PKCE S256, signed state and fixed installation redirect_uri', async () => {
  const { url } = await consent();
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, sim.endpoints.authorize);
  const q = parsed.searchParams;
  assert.deepEqual([q.get('response_type'), q.get('client_id'), q.get('redirect_uri'), q.get('scope'), q.get('code_challenge_method'), q.get('access_type'), q.get('prompt')], ['code', app.clientId, ORIGIN + CALLBACK, 'https://www.googleapis.com/auth/drive.readonly', 'S256', 'offline', 'consent']);
  assert.match(q.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/);
  assert.match(q.get('state')!, /^[A-Za-z0-9_-]{32,64}\.[0-9]{9,12}\.[A-Za-z0-9_-]{40,48}$/);
  assert.ok(!url.includes(app.clientSecret));
});

test('the return invalid state refusal, from another person, repeated, defeated or tampered with, and redirect forged without exchanging any code', async () => {
  const bad = await callback({ code: 'abc', state: 'lixo' });
  assert.equal(bad.statusCode, 400); assert.equal(bad.json().code, 'invalid_schema');
  const { state, code } = await consent();
  assert.equal((await callback({ code, state }, 'ana')).statusCode, 400, 'the state is admin\'s, not Ana\'s');
  const [nonce, exp, mac] = state.split('.');
  assert.equal((await callback({ code, state: `${nonce}.${exp}.${mac!.slice(0, -2)}xy` })).statusCode, 400, 'assinatura adulterada');
  assert.equal((await callback({ code, state: `${nonce}.${Number(exp) + 600}.${mac}` })).statusCode, 400, 'validade adulterada');
  assert.equal((await callback({ code, state, redirect_uri: 'https://evil.example.invalid/cb' })).statusCode, 400, 'redirect_uri on return is refused by contract');
  assert.deepEqual(sim.tokenCalls, [], 'No trade happened');
  // Denied by the provider: the state is consumed (single use) and nothing is exchanged.
  const denied = await callback({ error: 'access_denied', state });
  assert.equal(denied.statusCode, 200); assert.equal(denied.json().connected, false);
  assert.equal((await callback({ code, state })).statusCode, 400, 'single-use state');
  const browser = await callback({ error: 'access_denied', state }, 'admin', 'text/html');
  assert.equal(browser.statusCode, 302, 'repeated also in the browser: returns to the screen with closed motive');
  assert.equal(browser.headers.location, '/#/data-ingestion?oauth=failed&reason=invalid_schema');
  // Win: 10 minutes later the nonce is no longer worth.
  const late = await consent();
  nowMs += 11 * 60 * 1000;
  const expired = await callback({ code: late.code, state: late.state });
  assert.equal(expired.statusCode, 400); assert.deepEqual(expired.json().details, [{ field: 'state', reason: 'expired' }]);
  assert.deepEqual(sim.tokenCalls, []);
});

test('Wrong PKCE and invalid code are refused with oauth_exchange_failed, no provider body; the certain exchange guard the tokens in the vault and nothing leaks', async () => {
  const first = await consent(), second = await consent();
  const swapped = await callback({ code: first.code, state: second.state });
  assert.equal(swapped.statusCode, 422, swapped.body); assert.equal(swapped.json().code, 'oauth_exchange_failed');
  assert.equal(sim.tokenCalls.at(-1)?.verifierOk, false, 'the state B verifier does not marry the code A challenge');
  assert.deepEqual(leaks(swapped.body), []);
  const third = await consent();
  const invalid = await callback({ code: 'abc', state: third.state });
  assert.equal(invalid.statusCode, 422); assert.equal(invalid.json().code, 'oauth_exchange_failed');
  assert.deepEqual(leaks(invalid.body), []);
  assert.equal((await callback({ code: 'abc', state: third.state }, 'admin', 'text/html')).headers.location, '/#/data-ingestion?oauth=failed&reason=invalid_schema', 'the state was consumed before the exchange');
  const fourth = await consent();
  const htmlFail = await callback({ code: 'abc', state: fourth.state }, 'admin', 'text/html');
  assert.equal(htmlFail.statusCode, 302);
  assert.equal(htmlFail.headers.location, `/#/data-ingestion?source=${SPEC}&connection=${connection}&oauth=failed&reason=oauth_exchange_failed`, 'switch refused back to the DESTA connection screen, without provider text');
  const stillParked = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.equal(stillParked.json().state, 'configured');
  // The right exchange, by the browser: redirects to the connection screen without code or token in the URL.
  const ok = await consent();
  const done = await callback({ code: ok.code, state: ok.state }, 'admin', 'text/html');
  assert.equal(done.statusCode, 302, done.body);
  assert.equal(done.headers.location, `/#/data-ingestion?source=${SPEC}&connection=${connection}&oauth=connected`);
  assert.deepEqual(sim.tokenCalls.at(-1), { grant: 'authorization_code', clientId: app.clientId, hasSecret: true, verifierOk: true, redirectOk: true });
  const status = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.deepEqual([status.json().state, status.json().missing, status.json().consentedBy, status.json().grantedScopes], ['connected', [], 'admin', ['https://www.googleapis.com/auth/drive.readonly']]);
  assert.ok(status.json().accessExpiresAt);
  const shown = await call('GET', `/v1/custom-connections/${connection}`);
  assert.deepEqual(shown.json().secretNames, ['token'], 'access token has become a secret to the connection');
  assert.equal(shown.json().revision, revision, 'consent does not change connection revision');
  for (const body of [status.body, shown.body, done.body, JSON.stringify(done.headers)]) assert.deepEqual(leaks(body), []);
  // Safe and audit: no legible column brings token or secret; the audit only keeps the payload digest.
  const vault = await sql<{ secret_id: string }>("SELECT DISTINCT secret_id FROM fundacao.secrets WHERE secret_id LIKE 'managed.%' OR secret_id LIKE 'custom-' || $1 || '-%'", [connection]);
  const ids = vault.rows.map(r => r.secret_id.replace(connection, '<id>')).sort();
  assert.deepEqual(ids.filter(id => id.startsWith('managed.')), ['managed.app.<id>', 'managed.statekey.<id>', 'managed.tok.<id>'], 'app secret, state key and token package only as a service secret');
  assert.equal(ids.filter(id => id.startsWith('custom-<id>-')).length, 1, 'access token is a common connection secret');
  for (const table of ['fundacao.secrets', 'fundacao.audit', 'dados.managed_oauth_connections', 'dados.managed_oauth_flows', 'dados.custom_connections']) {
    const rows = await sql<{ t: string }>(`SELECT r::text AS t FROM ${table} r`);
    for (const row of rows.rows) assert.deepEqual(leaks(row.t), [], table);
  }
  const audited = await sql<{ operation: string }>("SELECT operation FROM fundacao.audit WHERE operation LIKE 'managed.oauth.%' AND decision='allowed' ORDER BY operation");
  assert.ok(audited.rows.some(r => r.operation === 'managed.oauth.connect') && audited.rows.some(r => r.operation === 'managed.oauth.start'));
});

test('refresh happens on the server before run, and refused refresh leaves the connection expired (422) without run; other workspace does not use the connection', async () => {
  // Access token close to winning: the test's admission renews before creating the run.
  await sql("UPDATE dados.managed_oauth_connections SET access_expires_at=clock_timestamp() + interval '60 seconds' WHERE connection_id=$1", [connection]);
  const before = sim.tokenCalls.length;
  const run = await call('POST', `/v1/custom-connections/${connection}/test`, {}, 'admin', { 'if-match': `"${revision}"` });
  // This world does not register the custom-python runtime engine or pool (as in the 3rd slice test): admission passes from the point of the credentials
  // and refresh, made in a transaction before submission, is recorded anyway.
  assert.notEqual(run.statusCode, 422, run.body);
  assert.equal(sim.tokenCalls.length, before + 1); assert.equal(sim.tokenCalls.at(-1)?.grant, 'refresh_token');
  assert.deepEqual(leaks(run.body), []);
  const status = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.equal(status.json().state, 'connected');
  assert.ok(new Date(status.json().accessExpiresAt).getTime() - Date.now() > 30 * 60 * 1000, 'validity has been renewed');
  const tokenRefs = await sql<{ revoked: boolean }>("SELECT revoked_at IS NOT NULL AS revoked FROM fundacao.secrets WHERE secret_id = 'managed.tok.' || $1 ORDER BY created_at", [connection]);
  assert.deepEqual(tokenRefs.rows.map(r => r.revoked), [true, false], 'the previous revision of the package was revoked');
  // Far from winning: no call to the provider.
  const quiet = sim.tokenCalls.length;
  assert.notEqual((await call('POST', `/v1/custom-connections/${connection}/test`, {}, 'admin', { 'if-match': `"${revision}"` })).statusCode, 422);
  assert.equal(sim.tokenCalls.length, quiet);
  // Another workspace of the same tenant: neither sees nor executes.
  assert.equal((await call('POST', `/v1/custom-connections/${connection}/test`, {}, 'admin', { 'if-match': `"${revision}"` }, A, 'ws-2')).statusCode, 404);
  // Refresh denied by provider: expired, deleted tokens, 422 no run and no provider text.
  sim.refreshBehavior = 'invalid_grant';
  await sql("UPDATE dados.managed_oauth_connections SET access_expires_at=clock_timestamp() + interval '60 seconds' WHERE connection_id=$1", [connection]);
  const refused = await call('POST', `/v1/custom-connections/${connection}/test`, {}, 'admin', { 'if-match': `"${revision}"` });
  assert.equal(refused.statusCode, 422, refused.body); assert.equal(refused.json().code, 'credential_missing');
  assert.deepEqual(refused.json().details, [{ field: 'oauth', reason: 'expired' }]);
  assert.deepEqual(leaks(refused.body), []);
  const expired = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.deepEqual([expired.json().state, expired.json().missing], ['expired', ['consent']]);
  assert.deepEqual((await call('GET', `/v1/custom-connections/${connection}`)).json().secretNames, []);
  sim.refreshBehavior = 'ok';
});

test('disconnect is only from admin: rescind in provider, delete the tokens from the vault and the connection is stopped again; change app also revokes', async () => {
  const again = await consent();
  assert.equal((await callback({ code: again.code, state: again.state })).json().connected, true);
  assert.equal((await call('DELETE', `/v1/custom-connections/${connection}/oauth`, undefined, 'ana')).statusCode, 403);
  assert.equal((await call('DELETE', `/v1/custom-connections/${connection}/oauth`, undefined, 'admin', {}, B, WS)).statusCode, 404);
  const gone = await call('DELETE', `/v1/custom-connections/${connection}/oauth`);
  assert.equal(gone.statusCode, 200, gone.body); assert.equal(gone.json().connected, false);
  assert.equal(sim.revoked.at(-1), sim.issued.filter(t => t.startsWith(app.refreshPrefix)).at(-1), 'the refresh token has been revoked in the provider');
  const status = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.deepEqual([status.json().state, status.json().missing, status.json().clientId], ['revoked', ['consent'], app.clientId]);
  assert.deepEqual((await call('GET', `/v1/custom-connections/${connection}`)).json().secretNames, []);
  assert.equal((await call('POST', `/v1/custom-connections/${connection}/test`, {}, 'admin', { 'if-match': `"${revision}"` })).json().code, 'credential_missing');
  const live = await sql<{ n: number }>("SELECT count(*)::int AS n FROM fundacao.secrets WHERE (secret_id = 'managed.tok.' || $1 OR secret_id LIKE 'custom-' || $1 || '-%') AND revoked_at IS NULL", [connection]);
  assert.equal(live.rows[0]!.n, 0, 'no token revisions remain alive');
  assert.equal((await call('DELETE', `/v1/custom-connections/${connection}/oauth`)).statusCode, 200, 'Unplugging again is harmless');
  // Reconects and changes the app: Tokens fall together.
  const third = await consent();
  assert.equal((await callback({ code: third.code, state: third.state })).json().connected, true);
  const swapped = await call('PUT', `/v1/custom-connections/${connection}/oauth/app`, { clientId: 'outro-client', clientSecret: 'OUTRO-SECRET-sintetico' });
  assert.equal(swapped.statusCode, 200); assert.equal(swapped.json().state, 'configured');
  assert.deepEqual((await call('GET', `/v1/custom-connections/${connection}`)).json().secretNames, []);
  for (const table of ['fundacao.secrets', 'fundacao.audit', 'dados.managed_oauth_connections', 'dados.custom_connections']) {
    const rows = await sql<{ t: string }>(`SELECT r::text AS t FROM ${table} r`);
    for (const row of rows.rows) assert.deepEqual([...leaks(row.t), ...(row.t.includes('OUTRO-SECRET-sintetico') ? ['OUTRO-SECRET-sintetico'] : [])], [], table);
  }
});

test('review: revocation that the provider does not confirm is visible (revocation=failed) and can be repeated; long scope does not drop the state; used and expired flow is pruned; provider out of the air returns with motive', async () => {
  // The app returned to the simulated provider (the previous test changed it).
  assert.equal((await call('PUT', `/v1/custom-connections/${connection}/oauth/app`, { clientId: app.clientId, clientSecret: app.clientSecret })).statusCode, 200);
  // Long scope returned by provider: truncated in the entrance, state continues responding.
  sim.next = { ...sim.next, scope: 'https://www.googleapis.com/auth/' + 'x'.repeat(300) };
  const first = await consent();
  assert.equal((await callback({ code: first.code, state: first.state })).json().connected, true);
  sim.next = { ...sim.next, scope: 'https://www.googleapis.com/auth/drive.readonly' };
  const longScope = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.equal(longScope.statusCode, 200, longScope.body);
  assert.equal(longScope.json().grantedScopes[0].length, 200);
  assert.deepEqual([longScope.json().revocation, longScope.json().lastError], ['none', null]);
  // Provider does not respond to the revocation: disconnect here (token from connection some), warn and save the package just to repeat.
  const revoke = sim.endpoints.revoke;
  sim.endpoints.revoke = 'http://127.0.0.1:1/revoke';
  const gone = await call('DELETE', `/v1/custom-connections/${connection}/oauth`);
  assert.equal(gone.statusCode, 200, gone.body); assert.equal(gone.json().connected, false);
  const failed = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.deepEqual([failed.json().state, failed.json().revocation, failed.json().lastError, failed.json().missing], ['revoked', 'failed', 'remote_revoke_failed', ['consent']]);
  assert.deepEqual((await call('GET', `/v1/custom-connections/${connection}`)).json().secretNames, [], 'o acesso daqui acabou');
  const kept = await sql<{ n: number }>("SELECT count(*)::int AS n FROM fundacao.secrets WHERE secret_id = 'managed.tok.' || $1 AND revoked_at IS NULL", [connection]);
  assert.equal(kept.rows[0]!.n, 1, 'the package is only to repeat the revocation');
  const revokedBefore = sim.revoked.length;
  // Try again with the provider back: revoke there, delete the package and clear the error (dempotent).
  sim.endpoints.revoke = revoke;
  assert.equal((await call('DELETE', `/v1/custom-connections/${connection}/oauth`)).statusCode, 200);
  assert.equal(sim.revoked.length, revokedBefore + 1);
  const done = await call('GET', `/v1/custom-connections/${connection}/oauth`);
  assert.deepEqual([done.json().state, done.json().revocation, done.json().lastError], ['revoked', 'revoked', null]);
  assert.equal((await sql<{ n: number }>("SELECT count(*)::int AS n FROM fundacao.secrets WHERE secret_id = 'managed.tok.' || $1 AND revoked_at IS NULL", [connection])).rows[0]!.n, 0);
  assert.equal((await call('DELETE', `/v1/custom-connections/${connection}/oauth`)).statusCode, 200, 'Repeating without a to-do is harmless');
  assert.equal(sim.revoked.length, revokedBefore + 1);
  // Pruning of the flow: when starting a new stream, the used and defeated of this workspace disappear.
  const stale = await sql<{ n: number }>("SELECT count(*)::int AS n FROM dados.managed_oauth_flows WHERE used_at IS NOT NULL OR expires_at < clock_timestamp()");
  assert.ok(stale.rows[0]!.n > 0, 'there are spent flows from before');
  await consent();
  const after = await sql<{ n: number; live: number }>("SELECT count(*) FILTER (WHERE used_at IS NOT NULL)::int AS n, count(*) FILTER (WHERE used_at IS NULL)::int AS live FROM dados.managed_oauth_flows");
  assert.equal(after.rows[0]!.n, 0, 'no used flow left');
  assert.ok(after.rows[0]!.live >= 1);
  // Provider off the air in the exchange: browser returns to the connection screen with dependency_unavailable; JSON receives 503.
  const token = sim.endpoints.token;
  sim.endpoints.token = 'http://127.0.0.1:1/token';
  const down = await consent();
  const html = await callback({ code: down.code, state: down.state }, 'admin', 'text/html');
  assert.equal(html.statusCode, 302);
  assert.equal(html.headers.location, `/#/data-ingestion?source=${SPEC}&connection=${connection}&oauth=failed&reason=dependency_unavailable`);
  const again = await consent();
  assert.equal((await callback({ code: again.code, state: again.state })).statusCode, 503);
  sim.endpoints.token = token;
  for (const table of ['fundacao.secrets', 'fundacao.audit', 'dados.managed_oauth_connections', 'dados.managed_oauth_flows', 'dados.custom_connections']) {
    const rows = await sql<{ t: string }>(`SELECT r::text AS t FROM ${table} r`);
    for (const row of rows.rows) assert.deepEqual(leaks(row.t), [], table);
  }
});
