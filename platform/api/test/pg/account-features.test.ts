// Feature enablement of account (DAT-248): read by anyone, written only from Account admin, If-Match, Idempotency-Key, history and audit.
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
import account from '../../src/modules/account.ts';
import type { FastifyInstance } from 'fastify';

const T = 'afeat-tenant', WS = 'afeat-ws', KEY = 'sk-sentinela-http-5f4e3d2c1b0a';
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
  api = buildApp({ modules: [account], context: { readiness: [], db: app, secrets, security: { identity: createIdentityService({ config: idp.config() }), policy: { versionKey: key }, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: key }) } } as any, onError: e => errors.push(e) });
});
after(async () => { await api.close(); await idp.stop(); await db.drop(); assert.deepEqual(errors.filter((e: any) => !(e?.status && e.status < 500)), []); });
const req = (method: 'GET' | 'PUT', url: string, who: string, opts: { match?: string; key?: string; body?: unknown } = {}) =>
  api.inject({ method, url, headers: { authorization: `Bearer ${token[who]}`, ...(opts.match !== undefined ? { 'if-match': opts.match } : {}), ...(opts.key ? { 'idempotency-key': opts.key } : {}) }, ...(opts.body === undefined ? {} : { payload: opts.body as object }) });

test('Anyone reads: default with Tess and download connected and the rest unavailable', async () => {
  const r = await req('GET', '/v1/account/features', 'plain');
  assert.equal(r.statusCode, 200); assert.equal(r.headers.etag, '"0"');
  const items = r.json().items as { key: string; enabled: boolean; available: boolean; reason: string | null }[];
  assert.equal(items.length, 7);
  for (const k of ['tess', 'volume_download']) assert.deepEqual(items.find(i => i.key === k), { key: k, enabled: true, available: true, reason: null, phase: k === 'tess' ? 'beta' : null });
  const web = items.find(i => i.key === 'web_terminal')!; assert.equal(web.available, false); assert.equal(web.enabled, false); assert.equal(web.reason, 'Not available in this installation');
});

test('do not admin receive 403 when recording and nothing changes; workspace admin also', async () => {
  for (const who of ['plain', 'wsadmin']) assert.equal((await req('PUT', '/v1/account/features', who, { match: '"0"', key: 'k-' + who + '-0001', body: { key: 'tess', enabled: false } })).statusCode, 403, who);
  assert.equal((await req('GET', '/v1/account/features', 'inst')).json().revision, 0);
  assert.equal((await req('GET', '/v1/account/features/history', 'plain')).statusCode, 403);
});

test('admin saves with If-Match and Idempotency-Key; repeat returns the same; old revision 409; no If-Match 400', async () => {
  const body = { key: 'tess', enabled: false };
  const first = await req('PUT', '/v1/account/features', 'inst', { match: '"0"', key: 'k-inst-000001', body });
  assert.equal(first.statusCode, 200); assert.equal(first.headers.etag, '"1"');
  assert.equal(first.json().items.find((i: any) => i.key === 'tess').enabled, false);
  const again = await req('PUT', '/v1/account/features', 'inst', { match: '"0"', key: 'k-inst-000001', body });
  assert.equal(again.statusCode, 200); assert.equal(again.json().revision, 1);
  assert.equal((await req('PUT', '/v1/account/features', 'inst', { match: '"0"', key: 'k-inst-000002', body: { key: 'volume_download', enabled: false } })).statusCode, 409);
  assert.equal((await req('PUT', '/v1/account/features', 'inst', { key: 'k-inst-000003', body })).statusCode, 400);
  assert.equal((await req('PUT', '/v1/account/features', 'inst', { match: '"1"', body })).statusCode, 400);
  assert.equal((await req('GET', '/v1/account/features', 'plain')).json().items.find((i: any) => i.key === 'tess').enabled, false);
});

test('resource that does not exist here refusal 422; history and audit record change', async () => {
  assert.equal((await req('PUT', '/v1/account/features', 'inst', { match: '"1"', key: 'k-inst-000004', body: { key: 'web_terminal', enabled: true } })).statusCode, 422);
  const h = await req('GET', '/v1/account/features/history', 'inst');
  assert.equal(h.statusCode, 200);
  assert.deepEqual(h.json().items.map((i: any) => [i.revision, i.key, i.enabled, i.actor]), [[1, 'tess', false, 'inst']]);
  const audit = await app.withTenant(T, async s => (await s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='fundacao.account-feature.set'")).rows[0]!.n);
  assert.equal(audit, 1);
});
