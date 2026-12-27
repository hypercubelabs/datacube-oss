// R5D: server account console. Account roles (Account admin = installation administrator, no copy) and Token's
// Last used report. Permission denied: no session, common person, workspace admin, API token and other tenant.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { buildWorld, A, B, WS1, installer } from './world.ts';
import type { World } from './world.ts';

let w: World; const tok: Record<string, string> = {}; let n = 0;
const call = (method: 'GET' | 'PUT' | 'DELETE' | 'POST', url: string, who?: string, payload?: unknown, headers: Record<string, string> = {}) =>
  w.fastify.inject({ method, url, headers: { ...(who ? { authorization: `Bearer ${tok[who] ?? who}` } : {}), ...(method === 'GET' ? {} : { 'idempotency-key': 'k' + (++n) }), ...headers }, ...(payload === undefined ? {} : { payload: payload as object }) });
const roles = '/v1/account/roles';
const member = (role: string, who: string) => `${roles}/${role}/members/${who}`;



before(async () => {
  w = await buildWorld();
  await w.app.withTenant(A, async s => {
    await grantMembership(s, { actor: installer(A), requestId: 'setup' }, { workspaceId: WS1, subjectId: 'wsadmin', subjectKind: 'human', groups: ['admin'] });
    await publishPolicy(s, { actor: installer(A), requestId: 'setup' }, { policyId: 'wsadmin-identity', workspaceId: WS1, subject: { kind: 'human', id: 'wsadmin' }, resource: { kind: 'workspace-identity' }, operations: ['read', 'write'] });
  });
  await w.testDb.admin.query("INSERT INTO fundacao.installation_admins (tenant_id,subject_id,origin,granted_by) VALUES ($1,'carol','bootstrap','installation-cli')", [A]);
  for (const sub of ['ana', 'bob', 'carol', 'wsadmin']) tok[sub] = await w.token({ sub });
  tok.zed = await w.token({ sub: 'zed', tenant: B, workspace: WS1 });
});
after(async () => { if (w) { assert.deepEqual(w.unexpected.filter((e: any) => !(e?.status && e.status < 500)), []); await w.close(); } });

test('GET /v1/account: the account and roles of those who open; without session 401', async () => {
  assert.equal((await call('GET', '/v1/account')).statusCode, 401);
  const carol = await call('GET', '/v1/account', 'carol');
  assert.equal(carol.statusCode, 200, carol.body);
  assert.deepEqual(carol.json(), { accountId: A, roles: ['account_admin'] });
  assert.deepEqual((await call('GET', '/v1/account', 'ana')).json(), { accountId: A, roles: [] });
  assert.deepEqual((await call('GET', '/v1/account', 'zed')).json(), { accountId: B, roles: [] }, 'another tenant doesn\'t see the administrator of A');
});

test('account roles: Account admin list, grants and takes only; workspace admin and common person receive 403', async () => {
  for (const who of ['ana', 'wsadmin', 'zed']) {
    assert.equal((await call('GET', roles, who)).statusCode, 403, who);
    assert.equal((await call('PUT', member('account_admin', 'bob'), who)).statusCode, 403, who);
    assert.equal((await call('DELETE', member('account_admin', 'carol'), who)).statusCode, 403, who);
  }
  const list = await call('GET', roles, 'carol');
  assert.equal(list.statusCode, 200, list.body);
  assert.deepEqual(list.json().roles.map((r: any) => [r.role, r.assignable]), [['account_admin', true], ['marketplace_admin', true], ['billing_admin', false]]);
  assert.equal(list.json().roles[1].reason,null);
  assert.ok(typeof list.json().roles[2].reason==='string');
  assert.deepEqual(list.json().items.map((i: any) => [i.subjectId, i.role, i.grantedBy]), [['carol', 'account_admin', 'installation-cli']]);

  // Roles that this installation does not have: clear server refusal, nothing recorded.
  const billing = await call('PUT', member('billing_admin', 'bob'), 'carol');
  assert.equal(billing.statusCode, 422, billing.body); assert.ok(billing.json().message);
  assert.equal((await call('PUT', member('workspace_admin', 'bob'), 'carol')).statusCode, 404);
  assert.equal((await call('PUT', member('account_admin', 'eve'), 'carol')).statusCode, 404, 'member not receiving a copy');
  assert.equal((await call('PUT', member('account_admin', 'svc-gateway'), 'carol')).statusCode, 404, 'service account is not Account admin');
  assert.equal((await call('PUT', member('account_admin', 'zed'), 'carol')).statusCode, 404, 'person of another tenant');

  // The last administrator won't leave.
  const last = await call('DELETE', member('account_admin', 'carol'), 'carol');
  assert.equal(last.statusCode, 409, last.body); assert.match(last.json().message, /at least one account admin/);

  const granted = await call('PUT', member('account_admin', 'bob'), 'carol');
  assert.equal(granted.statusCode, 200, granted.body);
  assert.deepEqual([granted.json().subjectId, granted.json().role, granted.json().grantedBy], ['bob', 'account_admin', 'carol']);
  const again = await call('PUT', member('account_admin', 'bob'), 'carol');
  assert.equal(again.json().grantedAt, granted.json().grantedAt, 'repeat does not change the concession');
  assert.deepEqual((await call('GET', '/v1/account', 'bob')).json().roles, ['account_admin']);
  // Same Platform configuration: bob source starts reading the platform configuration.
  assert.equal((await call('GET', roles, 'bob')).statusCode, 200);

  // Taking the role itself: the answer is the list soon after, and the person loses access.
  const self = await call('DELETE', member('account_admin', 'carol'), 'carol');
  assert.equal(self.statusCode, 200, self.body);
  assert.deepEqual(self.json().items.map((i: any) => i.subjectId), ['bob']);
  assert.equal((await call('GET', roles, 'carol')).statusCode, 403);
  assert.equal((await call('DELETE', member('account_admin', 'carol'), 'bob')).statusCode, 404, 'You don\'t have the part anymore.');
  const back = await call('PUT', member('account_admin', 'carol'), 'bob');
  assert.equal(back.statusCode, 200, back.body); assert.equal(back.json().grantedBy, 'bob');

  const audit = (await w.testDb.admin.query("SELECT operation,subject_id FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'fundacao.account-role.%' ORDER BY occurred_at", [A])).rows;
  assert.deepEqual(audit.map(r => [r.operation, r.subject_id]), [['fundacao.account-role.grant', 'carol'], ['fundacao.account-role.revoke', 'carol'], ['fundacao.account-role.grant', 'bob']]);
  const row = (await w.testDb.admin.query("SELECT origin,revoked_at FROM fundacao.installation_admins WHERE tenant_id=$1 AND subject_id='carol'", [A])).rows[0];
  assert.deepEqual([row.origin, row.revoked_at], ['grant', null]);
});

test('API token does not manage the account; Token report shows the last use without changing the ethag', async () => {
  const all = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'].map(family => ({ family, access: 'write' }));
  const made = await call('POST', '/v1/access-tokens', 'bob', { name: 'Relatório', expiresAt: new Date(Date.now() + 3600_000).toISOString(), scopes: all });
  assert.equal(made.statusCode, 201, made.body);
  const { secret, token } = made.json();
  assert.equal(token.lastUsedAt, null);
  for (const path of ['/v1/account', roles]) assert.notEqual((await call('GET', path, secret)).statusCode, 200, path);
  assert.equal((await call('PUT', member('account_admin', 'ana'), secret)).statusCode >= 400, true);
  assert.equal((await call('GET', '/v1/session', secret)).statusCode, 200);
  const report = await call('GET', '/v1/workspace-tokens', 'wsadmin');
  assert.equal(report.statusCode, 200, report.body);
  const seen = report.json().items.find((t: any) => t.id === token.id);
  assert.ok(seen.lastUsedAt && Date.parse(seen.lastUsedAt) >= Date.parse(token.createdAt), JSON.stringify(seen));
  assert.equal(seen.etag, token.etag, 'the use does not change the etag');
  assert.equal((await call('GET', '/v1/workspace-tokens', 'ana')).statusCode, 404, 'ordinary person does not read the report');
  const revoked = await call('DELETE', `/v1/workspace-tokens/${token.id}`, 'wsadmin', undefined, { 'if-match': seen.etag });
  assert.equal(revoked.statusCode, 200, revoked.body); assert.equal(revoked.json().revoked, true);
  assert.equal((await call('GET', '/v1/session', secret)).statusCode, 401);
});

test('Marketplace admin is explicit, tenant-insulated and revocable without granting Account admin',async()=>{
  const granted=await call('PUT',member('marketplace_admin','ana'),'carol');
  assert.equal(granted.statusCode,200,granted.body);
  assert.deepEqual([granted.json().subjectId,granted.json().role],['ana','marketplace_admin']);
  const replay=await call('PUT',member('marketplace_admin','ana'),'carol');
  assert.equal(replay.json().grantedAt,granted.json().grantedAt);
  assert.deepEqual((await call('GET','/v1/account','ana')).json().roles,['marketplace_admin']);
  assert.equal((await call('GET',roles,'ana')).statusCode,403);
  assert.equal((await call('PUT',member('account_admin','ana'),'ana')).statusCode,403);
  assert.deepEqual((await call('GET','/v1/account','zed')).json().roles,[]);
  assert.equal((await call('DELETE',member('marketplace_admin','ana'),'ana')).statusCode,403);
  assert.equal((await call('DELETE',member('marketplace_admin','ana'),'carol')).statusCode,200);
  assert.deepEqual((await call('GET','/v1/account','ana')).json().roles,[]);
  const flags=(await w.testDb.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='fundacao.marketplace_admins'::regclass")).rows[0];
  assert.deepEqual(flags,{relrowsecurity:true,relforcerowsecurity:true});
});
