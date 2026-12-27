// DAT-248 (CON-12, slice 2): system.ai.gateway_usage reads the record of AI Gateway itself. Proofs: lists the use of synthetic calls, one workspace does not see that of
// another, who is not admin receives 403 (and the empty list), no prompt, answer or key; the card records the encrypted key and the test returns closed code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { isValid } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { adminContext } from '@datacube/runs/testing';
import { citesSystemTable, expandSystemTables, gatewayUsageSubquery } from '@datacube/queries';
import { dat100World, A, B, WS } from './dat100-world.ts';

const ANSWER = 'resposta-sintetica-' + randomBytes(6).toString('hex');
const KEY = 'chave-sintetica-' + randomBytes(8).toString('hex');
const ref = (tenant: string, ws: string, kind: string, id: string) => JSON.stringify({ tenantId: tenant, workspaceId: ws, kind, id, version: 'v1' });

test('system.ai.gateway_usage: use of gateway by workspace, only for admin, no prompt, answer or key', async () => {
  const w = await dat100World({ secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }) });
  try {
    for (const [tenant, ws] of [[A, WS], [A, 'ws-2'], [B, WS]] as const) await w.app.withTenant(tenant, s => publishPolicy(s, adminContext(tenant, ws), { policyId: 'admin-project', workspaceId: ws, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'project', id: ws }, operations: ['read'] }));
    const inv = `INSERT INTO tess.invocations (tenant_id, workspace_id, invocation_id, mode, requester_id, request_id, agent, conversation, prompt_template, prompt_digest, parameters, sources, memory_ids, policy_version, budget, provider, model, reproducibility, routing, usage, state, answer)
      VALUES ($1, $2, $3, 'ask', $4, 'req-1', $5, $5, $5, $6, '{}', '[]', '[]', 'pv1', '{}', $7, $8, 'pinned', '{}', $9, $10, $11)`;
    const digest = `sha256:${'a'.repeat(64)}`;
    await w.db.admin.query('SET session_replication_role = replica');
    try {
      const put = (tenant: string, ws: string, id: string, who: string, model: string, usage: object, state: string) => w.db.admin.query(inv, [tenant, ws, id, who, ref(tenant, ws, 'agent', 'a'), digest, JSON.stringify({ id: 'provider-' + model }), JSON.stringify({ id: model }), JSON.stringify(usage), state, ANSWER]);
      await put(A, WS, 'i1', 'ana', 'model-a', { inputTokens: 1000, outputTokens: 200, costUsd: '0.0123', costKind: 'observed' }, 'succeeded');
      await put(A, WS, 'i2', 'bob', 'model-a', { inputTokens: null, outputTokens: null, costUsd: null, costKind: 'not_measured' }, 'failed');
      await put(A, 'ws-2', 'i3', 'ana', 'model-other-ws', { inputTokens: 7, outputTokens: 7, costUsd: '1', costKind: 'observed' }, 'succeeded');
      await put(B, WS, 'i4', 'ana', 'model-other-tenant', { inputTokens: 5, outputTokens: 5, costUsd: '9', costKind: 'observed' }, 'succeeded');
    } finally { await w.db.admin.query('SET session_replication_role = DEFAULT'); }

    // Admin from workspace A reads only the two calls from A/ws-1.
    const mine = await w.call('GET', '/v1/system-tables/ai/gateway_usage', undefined, 'admin');
    assert.equal(mine.statusCode, 200, mine.body);
    const page = mine.json();
    assert.ok(isValid('AiGatewayUsagePage', page));
    assert.equal(page.items.length, 2);
    assert.deepEqual(page.items.map((r: { model: string }) => r.model).sort(), ['model-a', 'model-a']);
    assert.ok(page.items.every((r: { workspaceId: string; requests: number }) => r.workspaceId === WS && r.requests === 1));
    const measured = page.items.find((r: { requesterId: string }) => r.requesterId === 'ana');
    assert.deepEqual([measured.inputTokens, measured.outputTokens, measured.costUsd, measured.status, measured.provider, measured.endpointName], [1000, 200, '0.0123', 'succeeded', 'provider-model-a', 'model-a']);
    const unmeasured = page.items.find((r: { requesterId: string }) => r.requesterId === 'bob');
    assert.deepEqual([unmeasured.inputTokens, unmeasured.outputTokens, unmeasured.costUsd, unmeasured.status], [null, null, null, 'failed']);
    assert.ok(!mine.body.includes(ANSWER) && !/prompt|answer/i.test(mine.body), 'no prompt or answer');
    assert.ok(!mine.body.includes('model-other-ws') && !mine.body.includes('model-other-tenant'));

    // The other workspace and the other tenant see only theirs.
    const other = (await w.call('GET', '/v1/system-tables/ai/gateway_usage', undefined, 'admin', {}, A, 'ws-2')).json();
    assert.deepEqual(other.items.map((r: { model: string }) => r.model), ['model-other-ws']);
    const tenantB = (await w.call('GET', '/v1/system-tables/ai/gateway_usage', undefined, 'admin', {}, B, WS)).json();
    assert.deepEqual(tenantB.items.map((r: { model: string }) => r.model), ['model-other-tenant']);

    // limit and truncated; invalid limit is 400.
    const one = (await w.call('GET', '/v1/system-tables/ai/gateway_usage?limit=1', undefined, 'admin')).json();
    assert.equal(one.items.length, 1); assert.equal(one.truncated, true);
    assert.equal((await w.call('GET', '/v1/system-tables/ai/gateway_usage?limit=0', undefined, 'admin')).statusCode, 400);

    // Who is not admin: 403 in the table, empty list in Catalog Explorer; no session, 401.
    assert.equal((await w.call('GET', '/v1/system-tables/ai/gateway_usage', undefined, 'bob')).statusCode, 403);
    assert.equal((await w.call('GET', '/v1/system-tables/ai/gateway_usage', undefined, null)).statusCode, 401);
    assert.deepEqual((await w.call('GET', '/v1/system-tables', undefined, 'bob')).json().items, []);
    const listed = (await w.call('GET', '/v1/system-tables', undefined, 'admin')).json();
    assert.ok(isValid('SystemTableList', listed));
    assert.deepEqual([listed.items[0].catalog, listed.items[0].schema, listed.items[0].name], ['system', 'ai', 'gateway_usage']);
    assert.ok(!listed.items[0].columns.some((c: { name: string }) => /prompt|answer|key/i.test(c.name)));

    // CON-12 card: Encrypted key, never returned; closed code test.
    assert.equal((await w.call('POST', '/v1/ai-usage-connections', { provider: 'anthropic', name: 'Org', adminApiKey: KEY }, 'bob')).statusCode, 403);
    assert.equal((await w.call('POST', '/v1/ai-usage-connections', { provider: 'other', name: 'Org', adminApiKey: KEY }, 'admin')).statusCode, 400);
    const created = await w.call('POST', '/v1/ai-usage-connections', { provider: 'anthropic', name: 'Org', adminApiKey: KEY }, 'admin');
    assert.equal(created.statusCode, 201, created.body);
    assert.ok(isValid('AiUsageConnection', created.json()));
    assert.ok(!created.body.includes(KEY));
    const stored = await w.db.admin.query('SELECT secret_ref::text AS ref FROM dados.ai_usage_connections');
    assert.ok(!stored.rows[0].ref.includes(KEY));
    const connections = await w.call('GET', '/v1/ai-usage-connections', undefined, 'admin');
    assert.equal(connections.json().items.length, 1); assert.ok(!connections.body.includes(KEY));
    assert.deepEqual((await w.call('GET', '/v1/ai-usage-connections', undefined, 'admin', {}, A, 'ws-2')).json().items, []);
    const id = created.json().id;
    const tested = await w.call('POST', `/v1/ai-usage-connections/${id}/test`, {}, 'admin');
    assert.equal(tested.statusCode, 200, tested.body);
    assert.ok(isValid('AiUsageConnectionTest', tested.json()));
    assert.deepEqual([tested.json().state, tested.json().code, tested.json().availableSource], ['failed', 'credential_unverified', 'system.ai.gateway_usage']);
    assert.equal((await w.call('POST', `/v1/ai-usage-connections/${id}/test`, {}, 'admin', {}, B, WS)).statusCode, 404);
    assert.equal((await w.call('POST', `/v1/ai-usage-connections/${id}/test`, {}, 'bob')).statusCode, 403);
  } finally { await w.close(); }
});

test('system.ai.gateway_usage in SQL: the reference turns literal lines, with escaped quotes and without other columns', () => {
  assert.ok(citesSystemTable('SELECT model, sum(input_tokens) FROM system.ai.gateway_usage GROUP BY model'));
  assert.ok(!citesSystemTable('SELECT * FROM workspace.default.pedidos'));
  assert.ok(!citesSystemTable('SELECT * FROM gateway_usage'));
  const row = { workspaceId: 'ws-1', endpointName: "o'brien", provider: 'p', model: 'm', inputTokens: 1, outputTokens: null, requests: 1 as const, eventTime: '2026-11-10T12:00:00.000Z', status: 'succeeded' as const, requesterId: 'ana', costUsd: '0.01' };
  const sql = gatewayUsageSubquery({ items: [row], truncated: false });
  assert.ok(sql.includes("'o''brien'") && sql.includes('NULL') && sql.includes("TIMESTAMPTZ '2026-11-10T12:00:00.000Z'"));
  assert.ok(!/answer|prompt/i.test(sql));
  assert.throws(() => gatewayUsageSubquery({ items: [{ ...row, costUsd: "1'); DROP TABLE x;--" }], truncated: false }));
  assert.ok(gatewayUsageSubquery({ items: [], truncated: false }).includes('WHERE false'));
});

const hostile = (id: string) => ({ ...adminContext(A, WS).actor, subjectId: id, subjectKind: 'human' as const, groups: id === 'admin' ? ['admin'] : [] });
test('system.ai.gateway_usage in end to end SQL: hostile line, non admin, 5000 limit without silent cut', async () => {
  const w = await dat100World();
  try {
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'admin-project', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'project', id: WS }, operations: ['read'] }));
    const seed = (count: number, model: string) => w.db.admin.query(`INSERT INTO tess.invocations (tenant_id, workspace_id, invocation_id, mode, requester_id, request_id, agent, conversation, prompt_template, prompt_digest, parameters, sources, memory_ids, policy_version, budget, provider, model, reproducibility, routing, usage, state)
      SELECT $1, $2, 'inv-' || $3 || '-' || g, 'ask', 'ana', 'r', $4::jsonb, $4::jsonb, $4::jsonb, $5, '{}', '[]', '[]', 'pv1', '{}', $6::jsonb, $7::jsonb, 'pinned', '{}', '{"inputTokens":1,"outputTokens":1}'::jsonb, 'failed'
      FROM generate_series(1, $8::int) g`, [A, WS, model.length, ref(A, WS, 'agent', 'a'), `sha256:${'a'.repeat(64)}`, JSON.stringify({ id: 'p' }), JSON.stringify({ id: model }), count]);
    await w.db.admin.query('SET session_replication_role = replica');
    const run = (who: string) => w.app.withTenant(A, s => expandSystemTables('SELECT model FROM system.ai.gateway_usage WHERE model IS NOT NULL', s, { principal: hostile(who), delegate: null } as never, { versionKey: w.policy.versionKey }));
    try {
      await seed(1, "x'); DROP TABLE t; --");
      const sql = await run('admin');
      assert.ok(!sql.includes('system.ai.gateway_usage') && sql.includes("'x''); DROP TABLE t; --'"), 'The hostile line enters only as literal escape');
      assert.ok(!/answer|prompt/i.test(sql));
      await assert.rejects(run('bob'), (e: { status?: number; extras?: { message?: string } }) => e.status === 403 && /PERMISSION_DENIED/.test(e.extras?.message ?? ''));
      await seed(5000, 'many');
      await assert.rejects(run('admin'), (e: { status?: number; extras?: { message?: string } }) => e.status === 422 && /more than 5000 rows/.test(e.extras?.message ?? ''));
    } finally { await w.db.admin.query('SET session_replication_role = DEFAULT'); }
  } finally { await w.close(); }
});

test('the system catalog name is reserved in creation and rename', async () => {
  const w = await dat100World();
  try {
    const created = await w.call('POST', '/v1/catalogs', { name: 'system' }, 'ana');
    assert.equal(created.statusCode, 409, created.body);
    assert.match(created.body, /reserved/);
    const mine = await w.call('POST', '/v1/catalogs', { name: 'mine' }, 'ana');
    assert.equal(mine.statusCode, 201, mine.body);
    const current = await w.call('GET', '/v1/catalogs/mine', undefined, 'ana');
    const renamed = await w.call('PUT', '/v1/catalogs/mine', { name: 'system' }, 'ana', { 'if-match': String(current.headers.etag) });
    assert.equal(renamed.statusCode, 409, renamed.body);
    assert.equal((await w.call('GET', '/v1/catalogs/mine', undefined, 'ana')).statusCode, 200);
  } finally { await w.close(); }
});
