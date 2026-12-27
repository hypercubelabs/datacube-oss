// DAT-70: Catalog metadata use public contract, CAS, idempotence and do not reveal namespace without reading.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import { createCatalogService } from '@datacube/catalog';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { buildApp } from '../../src/index.ts';

const tenant = 'metadata-tenant'; const workspace = 'metadata-ws';
let db: TestDb; let idp: TestIdp; let app: ReturnType<typeof buildApp>;
before(async () => {
  db = await createTestDb(); idp = await TestIdp.start(); const key = randomBytes(32);
  const catalog = createCatalogService({ cursorKey: randomBytes(32), policy: { versionKey: key } });
  app = buildApp({ context: { readiness: [], db: db.openApp(4), security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: key }), policy: { versionKey: key }, catalog } } });
  await db.openApp(2).withTenant(tenant, async s => {
    const actor = { tenantId: tenant, workspaceId: workspace, subjectId: 'installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3600000).toISOString() };
    const ctx = { actor, requestId: 'seed' };
    await grantMembership(s, ctx, { workspaceId: workspace, subjectId: 'admin', subjectKind: 'human', groups: ['admins'] });
    await grantMembership(s, ctx, { workspaceId: workspace, subjectId: 'writer', subjectKind: 'human', groups: ['writers'] });
    for (const [group, operations] of [['admins', ['create', 'read', 'write']], ['writers', ['write']]] as Array<[string, string[]]>) await publishPolicy(s, ctx, { policyId: `${group}-catalog`, workspaceId: workspace, subject: { kind: 'group', id: group }, resource: { kind: 'catalog' }, operations });
  });
});
after(async () => { await app.close(); await idp.stop(); await db.drop(); });
const token = (sub: string) => idp.token({ sub, tenant, workspace, scope: 'datacube.read' });
async function call(method: 'GET' | 'POST' | 'PUT', url: string, who: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const response = await app.inject({ method, url, headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
  return { status: response.statusCode, body: JSON.parse(response.body), headers: response.headers };
}
test('GET returns an ETag and PUT requires both headers, honors CAS and idempotency, and returns 404 without read access', async () => {
  const admin = await token('admin'); const writer = await token('writer');
  assert.equal((await call('POST', '/v1/catalogs', admin, { name: 'lake' }, { 'idempotency-key': 'create' })).status, 201);
  const initial = await call('GET', '/v1/catalogs/lake', admin); assert.equal(initial.status, 200); assert.equal(initial.headers.etag, '"1"'); assert.equal(initial.body.description, null);
  for (const headers of [{}, { 'if-match': '"1"' }, { 'idempotency-key': 'missing-match' }] as Array<Record<string, string>>) assert.equal((await call('PUT', '/v1/catalogs/lake', admin, { description: 'Financeiro' }, headers)).status, 400);
  assert.equal((await call('PUT', '/v1/catalogs/lake', writer, { description: 'não revela' }, { 'if-match': '"1"', 'idempotency-key': 'writer' })).status, 404);
  const changed = await call('PUT', '/v1/catalogs/lake', admin, { description: 'Financeiro' }, { 'if-match': '"1"', 'idempotency-key': 'edit' });
  assert.equal(changed.status, 200); assert.equal(changed.headers.etag, '"2"'); assert.equal(changed.body.description, 'Financeiro');
  assert.deepEqual((await call('PUT', '/v1/catalogs/lake', admin, { description: 'Financeiro' }, { 'if-match': '"1"', 'idempotency-key': 'edit' })).body, changed.body);
  assert.equal((await call('PUT', '/v1/catalogs/lake', admin, { description: 'outra' }, { 'if-match': '"1"', 'idempotency-key': 'stale' })).status, 409);
});
