// DAT-207 T4.5b: API work connector routes (real PostgreSQL, IdP test) No network for any provider: here only identity, admin, validation, OAuth
// start, invalid or denied status return and redirection. The code exchange, the refresh and the reading are in ai/tess/test/pg/connectors.test.ts.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Principal } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { buildApp } from '../../src/index.ts';

const A = 'tenant-a', WS = 'ws-1';
const SECRET = 'SEGREDO-DO-APP-SINTETICO-0a1b2c';
let testDb: TestDb, idp: TestIdp, fastify: FastifyInstance, app: ReturnType<TestDb['openApp']>;
const installer = (tenantId: string): Principal => ({ tenantId, workspaceId: WS, subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() });
const send = async (method: 'GET' | 'PUT' | 'DELETE', url: string, who: string | null, options: { body?: unknown; accept?: string } = {}) => {
  const bearer = who ? await idp.token({ sub: who, tenant: A, scope: 'datacube.read' }) : null;
  const response = await fastify.inject({ method, url, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(options.accept ? { accept: options.accept } : {}) }, ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}) });
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, raw: response.body, headers: response.headers };
};
const stateOf = (authorizationUrl: string): string => encodeURIComponent(new URL(authorizationUrl).searchParams.get('state')!);

before(async () => {
  testDb = await createTestDb();
  app = testDb.openApp(8);
  idp = await TestIdp.start();
  const versionKey = randomBytes(32);
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  fastify = buildApp({ context: { readiness: [], db: app, secrets, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: versionKey }), policy: { versionKey } } } });
  await app.withTenant(A, async s => {
    const ctx = { actor: installer(A), requestId: 'seed' };
    await grantMembership(s, ctx, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['admin'] });
    await grantMembership(s, ctx, { workspaceId: WS, subjectId: 'bob', subjectKind: 'human', groups: [] });
  });
});
after(async () => { await fastify.close(); await idp.stop(); await testDb.drop(); });

test('all route requires token; administration is only admin; unknown provider is refused', async () => {
  for (const [method, url] of [['GET', '/v1/tess/connectors'], ['GET', '/v1/tess/connector-settings'], ['PUT', '/v1/tess/connector-settings/gmail/app'], ['PUT', '/v1/tess/connector-settings/gmail/enabled'], ['GET', '/v1/work-connections/gmail/start'], ['GET', '/v1/work-connections/gmail/callback'], ['DELETE', '/v1/work-connections/gmail']] as const) {
    const anonymous = await send(method, url, null, { body: method === 'PUT' ? {} : undefined });
    assert.equal(anonymous.status, 401, `${method} ${url}`);
  }
  assert.equal((await send('GET', '/v1/tess/connector-settings', 'bob')).status, 403);
  assert.equal((await send('PUT', '/v1/tess/connector-settings/gmail/enabled', 'bob', { body: { enabled: true } })).status, 403);
  assert.equal((await send('PUT', '/v1/tess/connector-settings/gmail/app', 'bob', { body: { clientId: 'x', clientSecret: SECRET, redirectUri: 'http://127.0.0.1:8470/cb' } })).status, 403);
  assert.equal((await send('GET', '/v1/work-connections/zoom/start', 'ana')).status, 400);
});

test('admin save the app (secret never comes back) and turns on; the person sees the state and starts OAuth with PKCE and state signed', async () => {
  assert.equal((await send('PUT', '/v1/tess/connector-settings/gmail/enabled', 'ana', { body: { enabled: true } })).status, 422, 'call without app is refused');
  assert.equal((await send('PUT', '/v1/tess/connector-settings/gmail/app', 'ana', { body: { clientId: 'x', clientSecret: SECRET } })).status, 400);
  const saved = await send('PUT', '/v1/tess/connector-settings/gmail/app', 'ana', { body: { clientId: 'cliente-sintetico', clientSecret: SECRET, redirectUri: 'http://127.0.0.1:8470/v1/work-connections/gmail/callback' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.appConfigured, true);
  assert.ok(!saved.raw.includes(SECRET), 'the secret never comes back');
  const off = await send('GET', '/v1/tess/connectors', 'bob');
  assert.equal(off.body.items.find((i: any) => i.service === 'Gmail').status, 'off');
  assert.equal((await send('GET', '/v1/work-connections/gmail/start', 'bob')).status, 403, 'Off: does not start');
  const on = await send('PUT', '/v1/tess/connector-settings/gmail/enabled', 'ana', { body: { enabled: true } });
  assert.deepEqual([on.status, on.body.enabled, on.body.mode], [200, true, 'read']);
  const listed = await send('GET', '/v1/tess/connectors', 'bob');
  assert.deepEqual(listed.body.items.filter((i: any) => i.connectorId === 'gmail').map((i: any) => i.status), ['available']);
  assert.deepEqual(listed.body.items.map((i: any) => [i.service, i.status]), [['Gmail', 'available'], ['Google Calendar', 'off'], ['Google Drive', 'off'], ['GitHub', 'off'], ['Slack', 'off'], ['Microsoft 365', 'off'], ['Atlassian', 'off']], 'seven connectors, each with its state');
  const start = await send('GET', '/v1/work-connections/gmail/start', 'bob');
  assert.equal(start.status, 200);
  const url = new URL(start.body.authorizationUrl);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual([url.searchParams.get('code_challenge_method'), url.searchParams.get('client_id')], ['S256', 'cliente-sintetico']);
  assert.ok(!start.raw.includes(SECRET));
  assert.ok(!(url.searchParams.get('scope') ?? '').includes('gmail.send'));
});

test('provider return: invalid or other person\'s state is 400; denied back to screen (302) or JSON; single use; nothing is connected', async () => {
  assert.equal((await send('GET', '/v1/work-connections/gmail/callback?code=abc&state=lixo', 'bob')).status, 400);
  const start = await send('GET', '/v1/work-connections/gmail/start', 'bob');
  const state = stateOf(start.body.authorizationUrl);
  assert.equal((await send('GET', `/v1/work-connections/gmail/callback?code=abc&state=${state}`, 'ana')).status, 400, 'The state is Bob\'s');
  const denied = await send('GET', `/v1/work-connections/gmail/callback?error=access_denied&state=${state}`, 'bob', { accept: 'text/html' });
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.location, '/?connector=gmail&result=denied#/one/tools/connections');
  assert.equal((await send('GET', `/v1/work-connections/gmail/callback?error=access_denied&state=${state}`, 'bob', { accept: 'application/json' })).status, 400, 'single-use state');
  const second = await send('GET', '/v1/work-connections/gmail/start', 'bob');
  const json = await send('GET', `/v1/work-connections/gmail/callback?error=access_denied&state=${stateOf(second.body.authorizationUrl)}`, 'bob', { accept: 'application/json' });
  assert.deepEqual([json.status, json.body], [200, { connectorId: 'gmail', connected: false, }]);
  const listed = await send('GET', '/v1/tess/connectors', 'bob');
  assert.ok(listed.body.items.filter((i: any) => i.connectorId === 'gmail').every((i: any) => i.status === 'available'));
  assert.deepEqual((await send('DELETE', '/v1/work-connections/gmail', 'bob')).body, { connectorId: 'gmail', connected: false });
});
