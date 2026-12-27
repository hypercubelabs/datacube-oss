// Platform configuration routes (DAT-179 T7) with authenticated HTTP, real role and safe: only the installation administrator; workspace admin and common person receive 403.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { adminContext } from '@datacube/runs/testing';
import { buildApp } from '../../src/app.ts';
import platformConfig from '../../src/modules/platform-config.ts';
import type { FastifyInstance } from 'fastify';

const T = 'pcfg-tenant', WS = 'pcfg-ws', KEY = 'sk-sentinela-http-5f4e3d2c1b0a';
let db: TestDb, app: Database, idp: TestIdp, api: FastifyInstance; const token: Record<string, string> = {}; const errors: unknown[] = [];
const call = (method: 'GET' | 'PUT' | 'POST', url: string, who?: string, body?: unknown) => api.inject({ method, url, headers: who ? { authorization: `Bearer ${token[who]}` } : {}, ...(body === undefined ? {} : { payload: body as object }) });

before(async () => {
  db = await createTestDb(); app = db.openApp(6); idp = await TestIdp.start(); const key = randomBytes(32);
  await app.withTenant(T, async s => {
    const c = adminContext(T, WS);
    for (const [id, groups] of [['inst', ['admin']], ['wsadmin', ['admin']], ['plain', []]] as [string, string[]][]) await grantMembership(s, c, { workspaceId: WS, subjectId: id, subjectKind: 'human', groups });
    await s.query("INSERT INTO fundacao.installation_admins (tenant_id,subject_id,origin,granted_by) VALUES ($1,'inst','bootstrap','installation-cli')", [T]);
  });
  for (const who of ['inst', 'wsadmin', 'plain']) token[who] = await idp.token({ sub: who, tenant: T, workspace: WS, scope: 'datacube.read' });
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  api = buildApp({ modules: [platformConfig], context: { readiness: [], db: app, secrets, security: { identity: createIdentityService({ config: idp.config() }), policy: { versionKey: key }, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: key }) } } as any, onError: e => errors.push(e) });
});
after(async () => { await api.close(); await idp.stop(); await db.drop(); assert.deepEqual(errors.filter((e: any) => !(e?.status && e.status < 500)), []); });

test('role: without session 401; workspace admin and common person 403; installation administrator reads', async () => {
  assert.equal((await call('GET', '/v1/platform-config')).statusCode, 401);
  for (const who of ['wsadmin', 'plain']) {
    assert.equal((await call('GET', '/v1/platform-config', who)).statusCode, 403, who);
    assert.equal((await call('PUT', '/v1/platform-config/tess.model.name', who, { value: 'x', expectedVersion: 0 })).statusCode, 403, who);
  }
  const list = await call('GET', '/v1/platform-config', 'inst');
  assert.equal(list.statusCode, 200, list.body);
  assert.ok(list.json().items.length >= 25);
});

test('editing, optimistic version, secret rotation without leaking, revocation, rollback and history', async () => {
  const set = await call('PUT', '/v1/platform-config/tess.model.name', 'inst', { value: 'modelo-a', expectedVersion: 0 });
  assert.equal(set.statusCode, 200, set.body); assert.equal(set.json().value, 'modelo-a'); assert.equal(set.json().version, 1);
  assert.equal((await call('PUT', '/v1/platform-config/tess.model.name', 'inst', { value: 'modelo-b', expectedVersion: 0 })).statusCode, 409);
  assert.equal((await call('PUT', '/v1/platform-config/tess.model.name', 'inst', { value: 'modelo-b' })).statusCode, 400);
  assert.equal((await call('PUT', '/v1/platform-config/campo.inexistente', 'inst', { value: 'x', expectedVersion: 0 })).statusCode, 404);
  // DAT-303: Key only enters with the address recorded.
  assert.equal((await call('PUT', '/v1/platform-config/tess.model.api_key', 'inst', { value: KEY, expectedVersion: 0 })).statusCode, 422);
  const url = await call('PUT', '/v1/platform-config/tess.model.base_url', 'inst', { value: 'https://modelo.exemplo.invalid/v1', expectedVersion: 0 });
  assert.equal(url.statusCode, 200, url.body);
  const secret = await call('PUT', '/v1/platform-config/tess.model.api_key', 'inst', { value: KEY, expectedVersion: 0 });
  assert.equal(secret.statusCode, 200, secret.body); assert.equal(secret.json().secretConfigured, true); assert.equal(secret.json().value, null);
  assert.ok(!secret.body.includes(KEY));
  const rotated = await call('PUT', '/v1/platform-config/tess.model.api_key', 'inst', { value: KEY + 'x', expectedVersion: 1 });
  assert.equal(rotated.json().version, 2);
  const hist = await call('GET', '/v1/platform-config/tess.model.api_key/history', 'inst');
  assert.deepEqual(hist.json().items.map((i: any) => i.action), ['rotate', 'set']); assert.ok(!hist.body.includes(KEY));
  const back = await call('PUT', '/v1/platform-config/tess.model.name', 'inst', { value: 'modelo-c', expectedVersion: 1 });
  const rolled = await call('POST', '/v1/platform-config/tess.model.name/rollback', 'inst', { toVersion: 1, expectedVersion: back.json().version });
  assert.equal(rolled.statusCode, 200, rolled.body); assert.equal(rolled.json().value, 'modelo-a'); assert.equal(rolled.json().version, 3);
  const revoked = await call('POST', '/v1/platform-config/tess.model.api_key/revoke', 'inst', { expectedVersion: 2 });
  assert.equal(revoked.statusCode, 200, revoked.body); assert.equal(revoked.json().secretConfigured, false);
  assert.equal((await call('POST', '/v1/platform-config/tess.model.api_key/revoke', 'wsadmin', { expectedVersion: 3 })).statusCode, 403);
  const dump = (await db.admin.query('SELECT row_to_json(t)::text AS j FROM fundacao.audit t UNION ALL SELECT row_to_json(h)::text FROM fundacao.platform_settings_history h')).rows.map(r => r.j).join('\n');
  assert.ok(!dump.includes(KEY));
});

test('field locked by .env refusal edition by route (409)', async () => {
  await db.admin.query("INSERT INTO fundacao.platform_settings (tenant_id,setting_key,value,origin,version,updated_by) VALUES ($1,'decision.base_url','https://decisao.exemplo.invalid','env',1,'installation-cli')", [T]);
  const res = await call('PUT', '/v1/platform-config/decision.base_url', 'inst', { value: 'https://outro.exemplo.invalid', expectedVersion: 1 });
  assert.equal(res.statusCode, 409, res.body);
  const item = (await call('GET', '/v1/platform-config', 'inst')).json().items.find((i: any) => i.key === 'decision.base_url');
  assert.deepEqual([item.locked, item.origin], [true, 'env']);
});
