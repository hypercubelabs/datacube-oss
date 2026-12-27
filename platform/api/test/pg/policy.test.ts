// POST /v1/internal/policy/check by API: Deny by default, PolicyDecision of contract, registered decision and audit
// that if failed, it will overturn the operation. Real database, application role without BYPASSRLS.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { PolicyDecision } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS1, WS2, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => { w = await buildWorld(); });
after(async () => { await w.close(); });

const resource = (kind: string, id: string, overrides: Record<string, string> = {}) => ({ tenantId: A, workspaceId: WS1, kind, id, version: 'v1', ...overrides });
const check = (kind: string, id: string, operation = 'read', purpose = 'analysis') => ({ resource: resource(kind, id), operation, purpose });
const serviceToken = (sub = 'svc-gateway', extra: Parameters<World['token']>[0] = {}) => w.token({ sub, scope: 'datacube.internal', ...extra });
const publish = (spec: Parameters<typeof publishPolicy>[2]) => w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-policy' }, spec));
const decide = async (body: unknown, token?: string): Promise<PolicyDecision> => {
  const response = await w.post('/v1/internal/policy/check', body, token ?? await serviceToken());
  assert.equal(response.status, 200, response.raw);
  assert.ok(isValid('PolicyDecision', response.body), response.raw);
  return response.body;
};
const auditRows = async (operation: string) => (await w.testDb.admin.query('SELECT * FROM fundacao.audit WHERE tenant_id = $1 AND operation = $2 ORDER BY occurred_at', [A, operation])).rows;

test('existing rule: allow, columns, line, purpose, audit obligation and short validity', async () => {
  const before = Date.now();
  const decision = await decide(check('dataset', 'ds-sales'));
  assert.equal(decision.allow, true);
  assert.equal(decision.reason, 'allowed');
  assert.deepEqual(decision.allowedColumns, ['id', 'region']);
  assert.equal(decision.rowFilterDigest, null);
  assert.equal(decision.purpose, 'analysis');
  assert.deepEqual(decision.obligations, ['audit']);
  assert.ok(Math.abs(Date.parse(decision.evaluatedAt) - before) < 5000);
  assert.ok(Date.parse(decision.expiresAt) - Date.parse(decision.evaluatedAt) <= 30_000);
  const session = await w.get('/v1/session', await w.token({ sub: 'ana' }));
  assert.equal(decision.policyVersion, session.body.policyVersion);
});

test('deny by default: no rule, unlicensed operation or other type resource have been allowed=false without columns', async () => {
  for (const [kind, id, operation] of [['dataset', 'ds-sales', 'write'], ['secret', 'x', 'read'], ['report', 'report-1', 'read'], ['dataset', 'ds-sales', 'delete']] as const) {
    const decision = await decide(check(kind, id, operation));
    assert.equal(decision.allow, false, `${kind}/${id}/${operation}`);
    assert.equal(decision.reason, 'default_deny');
    assert.deepEqual(decision.allowedColumns, []);
    assert.equal(decision.rowFilterDigest, null);
  }
  // A service without any rule also receives denial (and not error): svc-worker.
  const worker = await decide(check('dataset', 'ds-sales'), await serviceToken('svc-worker'));
  assert.deepEqual([worker.allow, worker.reason], [false, 'default_deny']);
});

test('purpose: rule with purpose only applies for the same purpose', async () => {
  await publish({ policyId: 'worker-billing', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'invoice' }, operations: ['read'], allowedColumns: ['total'], purpose: 'billing' });
  const worker = await serviceToken('svc-worker');
  assert.equal((await decide(check('invoice', 'inv-1', 'read', 'billing'), worker)).allow, true);
  const other = await decide(check('invoice', 'inv-1', 'read', 'analysis'), worker);
  assert.deepEqual([other.allow, other.reason], [false, 'default_deny']);
});

test('repeal is to publish new version: the next decision changes and the version of the policy advances', async () => {
  await publish({ policyId: 'worker-temp', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'temp' }, operations: ['read'] });
  const worker = await serviceToken('svc-worker');
  const granted = await decide(check('temp', 't1'), worker);
  assert.equal(granted.allow, true);
  const { policyVersion } = await publish({ policyId: 'worker-temp', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'temp' }, operations: ['read'], expiresAt: new Date('2000-01-01T00:00:00Z') });
  assert.equal(policyVersion, 2);
  const revoked = await decide(check('temp', 't1'), worker);
  assert.deepEqual([revoked.allow, revoked.reason], [false, 'expired']);
  assert.notEqual(revoked.policyVersion, granted.policyVersion);
});

test('rule with validity: the decision is never worth beyond the end of the rule', async () => {
  const endsAt = new Date(Date.now() + 5000);
  await publish({ policyId: 'worker-brief', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'brief' }, operations: ['read'], expiresAt: endsAt });
  const decision = await decide(check('brief', 'b1'), await serviceToken('svc-worker'));
  assert.equal(decision.allow, true);
  assert.ok(Date.parse(decision.expiresAt) <= endsAt.getTime());
});

test('delegation: the service acting on behalf of ana only gets the intersection of permissions', async () => {
  const delegated = async (kind: string, id: string) => decide(check(kind, id), await serviceToken('ana', { actor: 'svc-gateway' }));
  // ds-sales: ana reads [id, mount], the gateway reads [id, region] -> just id.
  const sales = await delegated('dataset', 'ds-sales');
  assert.equal(sales.allow, true);
  assert.deepEqual(sales.allowedColumns, ['id']);
  // ds-hr: the gateway would read, ana not -> denied.
  assert.equal((await delegated('dataset', 'ds-hr')).allow, false);
  // report: ana leia, the gateway is not -> denied.
  assert.equal((await delegated('report', 'report-1')).allow, false);
  // Without delegation the gateway reads ds-hr: the above denial comes from the intersection, not from lack of gateway rule.
  assert.equal((await decide(check('dataset', 'ds-hr'))).allow, true);
  // The trail guards the real subject; the delegated actor stays in the main of the decision.
  const rows = await auditRows('policy.check');
  assert.ok(rows.some(row => row.subject_id === 'ana'));
});

test('line filter: one filter is valid; different filters between rules do not combine and deny', async () => {
  const worker = await serviceToken('svc-worker');
  await publish({ policyId: 'tbl-a', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'table' }, operations: ['read'], allowedColumns: ['id'], rowFilterDigest: digestRow('a') });
  const one = await decide(check('table', 't1'), worker);
  assert.deepEqual([one.allow, one.rowFilterDigest, one.allowedColumns], [true, digestRow('a'), ['id']]);
  await publish({ policyId: 'tbl-b', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'table', id: 't1' }, operations: ['read'], allowedColumns: ['name'], rowFilterDigest: digestRow('a') });
  const same = await decide(check('table', 't1'), worker);
  assert.deepEqual([same.allow, same.rowFilterDigest, same.allowedColumns], [true, digestRow('a'), ['id', 'name']]);
  await publish({ policyId: 'tbl-c', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'table', id: 't1' }, operations: ['read'], rowFilterDigest: digestRow('b') });
  assert.deepEqual([(await decide(check('table', 't1'), worker)).allow], [false]);
});

test('each decision is registered in the same transaction: transaction, decision, version, request id and only the payload digest', async () => {
  const sentinel = 'finalidade-sentinela-xyz';
  const before = (await auditRows('policy.check')).length;
  const allowed = await w.post('/v1/internal/policy/check', check('dataset', 'ds-sales', 'read', sentinel), await serviceToken());
  const denied = await w.post('/v1/internal/policy/check', check('dataset', 'ds-sales', 'delete', sentinel), await serviceToken());
  const rows = (await auditRows('policy.check')).slice(before);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.decision), ['allowed', 'denied']);
  assert.deepEqual(rows.map(row => row.request_id), [allowed.headers['x-request-id'], denied.headers['x-request-id']]);
  for (const row of rows) {
    assert.equal(row.subject_id, 'svc-gateway');
    assert.equal(row.resource_kind, 'dataset');
    assert.match(row.payload_digest, /^sha256:[a-f0-9]{64}$/);
    assert.equal(row.policy_version, allowed.body.policyVersion);
    assert.ok(!JSON.stringify(row).includes(sentinel), 'the purpose of clear does not go to the trail');
  }
});

test('Invalid body: Main forged, extra field, missing fields and bad JSON are 400, only after authenticating', async () => {
  const token = await serviceToken();
  const valid = check('dataset', 'ds-sales');
  const forged = { ...valid, principal: { tenantId: B, workspaceId: WS1, subjectId: 'zed', subjectKind: 'human', groups: [], purpose: 'x', sessionExpiresAt: '2099-01-01T00:00:00Z' } };
  for (const body of [forged, { ...valid, tenantId: B }, { resource: valid.resource }, {}, [], 'texto', { ...valid, operation: 'a b' }]) {
    const response = await w.post('/v1/internal/policy/check', body, token);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.body.code, 'invalid_schema');
    assert.ok(!('allow' in response.body));
  }
  assert.equal((await w.post('/v1/internal/policy/check', '{não é json', token)).status, 400);
  // Without credentials, the body is not even examined: 401.
  assert.equal((await w.post('/v1/internal/policy/check', '{não é json')).status, 401);
});

test('other tenant or workspace: 403 without decision; refusal is on the caller tenant path', async () => {
  const token = await serviceToken();
  const before = (await auditRows('policy.check')).length;
  for (const overrides of [{ tenantId: B }, { workspaceId: WS2 }, { tenantId: 'tenant-inexistente' }] as Array<Record<string, string>>) {
    const response = await w.post('/v1/internal/policy/check', { ...check('dataset', 'ds-b-secret'), resource: resource('dataset', 'ds-b-secret', overrides) }, token);
    assert.equal(response.status, 403, response.raw);
    assert.equal(response.body.code, 'forbidden');
    assert.ok(!('allow' in response.body) && !('policyVersion' in response.body));
  }
  const rows = (await auditRows('policy.check')).slice(before);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(row => row.decision === 'denied'));
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id = $1 AND operation = $2', [B, 'policy.check'])).rows[0].n, 0);
});

test('if audit fails, the operation aborts: 503, no decision delivered and no line recorded', async () => {
  await w.testDb.admin.query('REVOKE INSERT ON fundacao.audit FROM datacube_app');
  try {
    const before = (await auditRows('policy.check')).length;
    const response = await w.post('/v1/internal/policy/check', check('dataset', 'ds-sales'), await serviceToken());
    assert.equal(response.status, 503, response.raw);
    assert.equal(response.body.code, 'dependency_unavailable');
    assert.ok(!('allow' in response.body));
    assert.equal((await auditRows('policy.check')).length, before);
    // The same rule applies to the search: no trail, no results come out.
    const search = await w.get('/v1/search', await w.token({ sub: 'ana' }));
    assert.equal(search.status, 503, search.raw);
    assert.ok(!('items' in search.body));
    assert.ok(!search.raw.includes('Vendas'));
    assert.equal(w.unexpected.length, 2);
    w.unexpected.length = 0;
  } finally {
    await w.testDb.admin.query('GRANT INSERT ON fundacao.audit TO datacube_app');
  }
  assert.equal((await w.post('/v1/internal/policy/check', check('dataset', 'ds-sales'), await serviceToken())).status, 200);
});

test('no unexpected error outside audit failure proof', () => {
  assert.deepEqual(w.unexpected, []);
});
