// GET /v1/audit/{id} by API with real identity and policy (DAT-30): token OIDC of a test IdP, Main solved on the
// server, policy rule for LER audit, decision registered on the track and ACL by tenant/workspace.
// Real database, application role without BYPASSRLS. Requires DATACUBE_TEST_PG_ADMIN_URL.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { AuditEvent, Problem } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS1, WS2, buildWorld, installer } from './world.ts';
import type { World } from './world.ts';
import { buildApp } from '../../src/index.ts';
import audit from '../../src/modules/audit-read.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  // ana and zed can LER audit on tenant/workspace itself; bob has no rule (deny by default).
  await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-audit-rule' }, { policyId: 'ana-read-audit', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'audit' }, operations: ['read'], purpose: 'audit-read' }));
  await w.app.withTenant(B, s => publishPolicy(s, { actor: installer(B), requestId: 'seed-audit-rule-b' }, { policyId: 'zed-read-audit', workspaceId: WS1, subject: { kind: 'human', id: 'zed' }, resource: { kind: 'audit' }, operations: ['read'] }));
});
after(async () => { await w.close(); });

const pick = async (tenant: string, workspace: string, operation: string): Promise<string> =>
  (await w.testDb.admin.query<{ audit_id: string }>('SELECT audit_id FROM fundacao.audit WHERE tenant_id = $1 AND workspace_id = $2 AND operation = $3 ORDER BY occurred_at LIMIT 1', [tenant, workspace, operation])).rows[0]!.audit_id;
const reads = async (tenant: string, decision: string) =>
  (await w.testDb.admin.query('SELECT subject_id, resource_id, decision FROM fundacao.audit WHERE tenant_id = $1 AND operation = $2 AND resource_kind = $3 AND decision = $4', [tenant, 'policy.check', 'audit', decision])).rows;
const MISSING = '00000000-0000-4000-8000-000000000000';

test('who has rule reads the event of the tenant and workspace itself: contract AuditEvent, ETag and reading stays on track', async () => {
  const id = await pick(A, WS1, 'policy.publish');
  const response = await w.get(`/v1/audit/${id}`, await w.token({ sub: 'ana' }));
  assert.equal(response.status, 200, response.raw);
  const event = response.body as AuditEvent;
  assert.ok(isValid('AuditEvent', event), response.raw);
  assert.deepEqual([event.id, event.tenantId, event.workspaceId, event.operation], [id, A, WS1, 'policy.publish']);
  assert.equal(event.principal.subjectId, 'system-installer');
  assert.equal(response.headers.etag, `"${id}"`);
  // The reading itself was decided and recorded (the same transaction), with the subject who read and the requested event as a resource.
  const trail = await reads(A, 'allowed');
  assert.ok(trail.some(row => row.subject_id === 'ana' && row.resource_id === id), JSON.stringify(trail));
  assert.deepEqual(w.unexpected, []);
});

test('without policy rule (bob): 403 uniform, and the denied decision is registered anyway', async () => {
  const id = await pick(A, WS1, 'policy.publish');
  const response = await w.get(`/v1/audit/${id}`, await w.token({ sub: 'bob' }));
  assert.equal(response.status, 403);
  assert.equal((response.body as Problem).code, 'forbidden');
  assert.ok(!response.raw.includes(id));
  assert.ok((await reads(A, 'denied')).some(row => row.subject_id === 'bob' && row.resource_id === id), 'the refusal must be on the trail');
});

test('another tenant, another workspace and nonexistent: the same 404, without revealing existence', async () => {
  const idA = await pick(A, WS1, 'policy.publish');
  const idWs2 = await pick(A, WS2, 'identity.membership.grant');
  const idB = await pick(B, WS1, 'policy.publish');
  const zed = await w.token({ sub: 'zed', tenant: B });
  const ana = await w.token({ sub: 'ana' });
  // zed (tenant B, with rule) asks for the event of the tenant A; ana (A/ws-1, with rule) asks for that of A/ws-2 and that of B.
  const responses = [
    await w.get(`/v1/audit/${idA}`, zed),
    await w.get(`/v1/audit/${idWs2}`, ana),
    await w.get(`/v1/audit/${idB}`, ana),
    await w.get(`/v1/audit/${MISSING}`, zed),
    await w.get('/v1/audit/nao-e-um-uuid', zed),
  ];
  for (const response of responses) {
    assert.equal(response.status, 404, response.raw);
    assert.equal((response.body as Problem).code, 'not_found');
  }
  const shape = (response: (typeof responses)[number]) => ({ ...(response.body as Problem), requestId: '' });
  for (const response of responses.slice(1)) assert.deepEqual(shape(response), shape(responses[0]!), 'without oracle of existence');
  for (const id of [idA, idWs2, idB]) assert.ok(responses.every(response => !response.raw.includes(id)));
  // We each read yours.
  assert.equal((await w.get(`/v1/audit/${idB}`, zed)).status, 200);
  assert.equal((await w.get(`/v1/audit/${idA}`, ana)).status, 200);
  assert.deepEqual(w.unexpected, []);
});

test('no token, invalid token and revoked membership never arrive at the event', async () => {
  const id = await pick(A, WS1, 'policy.publish');
  assert.equal((await w.get(`/v1/audit/${id}`)).status, 401);
  assert.equal((await w.get(`/v1/audit/${id}`, 'isto.nao.e-um-jwt')).status, 401);
  const revoked = await w.get(`/v1/audit/${id}`, await w.token({ sub: 'eve' }));
  assert.equal(revoked.status, 403);
  // Identifier out of default: 400 (after authentication, never before).
  assert.equal((await w.get("/v1/audit/1'; DROP TABLE fundacao.audit;--", await w.token({ sub: 'ana' }))).status, 400);
  assert.equal((await w.get("/v1/audit/1'; DROP TABLE fundacao.audit;--")).status, 401);
});

test('a tenant does not choose the context by header or query: nothing but token valley', async () => {
  const idA = await pick(A, WS1, 'policy.publish');
  const zed = await w.token({ sub: 'zed', tenant: B });
  const headers: Array<Record<string, string>> = [{ 'x-tenant-id': A }, { 'x-test-tenant': A }, { 'x-datacube-tenant': A, 'x-workspace-id': WS1 }];
  for (const extra of headers) {
    assert.equal((await w.get(`/v1/audit/${idA}`, zed, extra)).status, 404, JSON.stringify(extra));
  }
  assert.equal((await w.get(`/v1/audit/${idA}?tenantId=${A}&workspaceId=${WS1}`, zed)).status, 404);
});

test('without security configured the route fault closed (503)', async () => {
  const closed = buildApp({ context: { readiness: [], db: w.app }, modules: [audit] });
  const id = await pick(A, WS1, 'policy.publish');
  assert.equal((await closed.inject({ url: `/v1/audit/${id}`, headers: { authorization: `Bearer ${await w.token({ sub: 'ana' })}` } })).statusCode, 503);
  assert.equal((await closed.inject(`/v1/audit/${id}`)).statusCode, 503);
});
