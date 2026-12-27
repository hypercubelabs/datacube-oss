// Model routes, providers and routing with real PostgreSQL, IdP test in process and synthetic destinations: identity and policy throughout
// route, ETag/If-Match, Idempotency-Key, provider key that never returns, 422 for what's off and isolation between tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Principal } from '@datacube/contracts-ts';
import { isValid } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership, revokeMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createSecrets, keyEntryOf, providerVault } from '@datacube/secrets';
import { createCloudTransport, createLlamaTransport, createModelRouter } from '@datacube/ai-router';
import type { ModelRouter, WithScope } from '@datacube/ai-router';
import { PROMPT, canary, chatReply, labEgress, reply } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import {readWorkspaceSettings,writeWorkspaceSettings} from '@datacube/settings';
import { buildApp } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws-1';
const KEY = 'sk-sentinela-da-api-5d4c3b2a1f0e';

let testDb: TestDb;
let idp: TestIdp;
let fastify: FastifyInstance;
let router: ModelRouter;
let cloud: Canary;
let local: Canary;
let forbidden: Canary;
let cloudFails = false;
const unexpected: unknown[] = [];
let app: ReturnType<TestDb['openApp']>;

const installer = (tenantId: string): Principal => ({ tenantId, workspaceId: WS, subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() });

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }
const call = async (promise: Promise<LightMyRequestResponse>): Promise<Reply> => {
  const response = await promise;
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, raw: response.body, headers: response.headers as Record<string, any> };
};
const token = (sub: string, tenant = A) => idp.token({ sub, tenant, scope: 'datacube.read' });
let counter = 0;
const send = async (method: 'GET' | 'POST', url: string, who: string | null, options: { body?: unknown; key?: string | null; ifMatch?: string; tenant?: string } = {}): Promise<Reply> => {
  const bearer = who ? await token(who, options.tenant ?? A) : null;
  const key = options.key === undefined ? `k-${++counter}-${randomBytes(4).toString('hex')}` : options.key;
  return call(fastify.inject({
    method, url,
    headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method === 'POST' && key ? { 'idempotency-key': key } : {}), ...(options.ifMatch ? { 'if-match': options.ifMatch } : {}) },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  }));
};
const ref = (tenant: string, kind: string, id: string, version = 'v1') => ({ tenantId: tenant, workspaceId: WS, kind, id, version });

before(async () => {
  testDb = await createTestDb();
  app = testDb.openApp(8);
  idp = await TestIdp.start();
  const versionKey = randomBytes(32);
  forbidden = await canary((_p, res) => reply(res, chatReply('proibido')));
  cloud = await canary((_p, res) => cloudFails ? reply(res, { error: { message: 'texto-secreto-do-provedor' } }, 500) : reply(res, chatReply('Resposta do provedor em nuvem (canário).')));
  local = await canary((_p, res) => reply(res, chatReply('Resposta do modelo local (canário).', { prompt_tokens: 10, completion_tokens: 6 })));
  const egress = labEgress([cloud.port, local.port, forbidden.port]);
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  router = createModelRouter({ policy: { versionKey }, db: app, secrets: providerVault(secrets), transports: { hosted: createCloudTransport({ egress }), local: createLlamaTransport({ egress }) } });
  fastify = buildApp({
    context: { readiness: [], db: app, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: versionKey }), policy: { versionKey } }, models: router },
    onError: error => unexpected.push(error),
  });
  for (const tenant of [A, B]) {
    await app.withTenant(tenant, async s => {
      const ctx = { actor: installer(tenant), requestId: 'seed' };
      const grant = (subjectId: string, groups: string[] = []) => grantMembership(s, ctx, { workspaceId: WS, subjectId, subjectKind: 'human', groups });
      await grant('carol', ['admins']);
      await grant('ana', ['analysts']);
      await grant('dan', ['analysts']);
      await grant('bob');
      await grant('eve', ['admins']);
      for (const kind of ['provider', 'model', 'routing-policy']) await publishPolicy(s, ctx, { policyId: `admins-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind }, operations: ['create', 'write', 'read'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-invoke', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'model' }, operations: ['invoke'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-read-own', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'model-invocation' }, operations: ['read'] });
      await publishPolicy(s, ctx, { policyId: 'admins-read-any', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'model-invocation' }, operations: ['read', 'read-any'] });
    });
  }
  await app.withTenant(A, async s => { await revokeMembership(s, { actor: installer(A), requestId: 'seed' }, { workspaceId: WS, subjectId: 'eve' }); });
});
after(async () => {
  await fastify.close();
  await idp.stop();
  await Promise.all([cloud.close(), local.close(), forbidden.close()]);
  await testDb.drop();
});

const providerBody = (extra: Record<string, unknown> = {}) => ({ id: 'cloud-eu', kind: 'hosted', endpoint: cloud.endpoint, regions: ['eu'], retention: 'none', allowed: true, apiKey: KEY, ...extra });
const modelBody = (tenant: string, id: string, provider: string, extra: Record<string, unknown> = {}) => ({ id, provider: ref(tenant, 'provider', provider), providerModelId: `vendor/${id}`, providerRevision: null, reproducibility: 'provider_unversioned', capabilities: ['text'], contextTokens: 100000, price: { currency: 'USD', inputPerMillion: '1', outputPerMillion: '2', observedAt: '2026-10-22T00:00:00Z' }, allowed: true, ...extra });
const policyBody = (tenant: string, extra: Record<string, unknown> = {}) => ({ id: 'default', mode: 'rules', allowedModels: [ref(tenant, 'model', 'm-cloud'), ref(tenant, 'model', 'm-local')], regions: ['eu'], retention: 'none', externalContextAllowed: false, budgetUsd: '1', rules: { pinnedByMode: { ask: 'm-cloud' } }, ...extra });

test('all route requires token (401) and, with token, the subject\'s policy (bob creates or reads nothing: 403 in creation, 404 by id)', async () => {
  for (const [method, url] of [['POST', '/v1/providers'], ['GET', '/v1/providers/x'], ['POST', '/v1/providers/x/revisions'], ['POST', '/v1/models'], ['GET', '/v1/models/x'], ['POST', '/v1/models/x/versions'],
    ['POST', '/v1/routing-policies'], ['GET', '/v1/routing-policies/x'], ['POST', '/v1/routing-policies/x/versions'], ['POST', '/v1/routing-decisions'], ['GET', '/v1/model-invocations/x'], ['GET','/v1/playground/models'], ['POST','/v1/playground/requests'], ['GET','/v1/playground/requests/x'], ['GET','/v1/ai-gateway/registry'], ['GET','/v1/ai-gateway/models/x'], ['POST','/v1/ai-gateway/models']] as const) {
    const anonymous = await send(method, url, null, { body: method === 'POST' ? {} : undefined });
    assert.equal(anonymous.status, 401, `${method} ${url}`);
    assert.equal(anonymous.body.code, 'unauthenticated');
  }
  assert.equal((await send('POST', '/v1/providers', 'bob', { body: providerBody() })).status, 403);
  assert.equal((await send('POST', '/v1/providers', 'ana', { body: providerBody() })).status, 403);
  // Repealed membership: identity is resolved on server, not worth token.
  assert.equal((await send('POST', '/v1/providers', 'eve', { body: providerBody() })).status, 403);
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: providerBody(), key: null })).status, 400);
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: { ...providerBody(), extra: 1 } })).status, 400);
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: providerBody({ kind: 'outro' }) })).status, 400);
  assert.equal(unexpected.length, 0);
});

test('provider: creation with key (201, ETag and Location), key never returns, idempotence, If-Match and reading', async () => {
  const key = 'k-criacao-do-provedor';
  const created = await send('POST', '/v1/providers', 'carol', { body: providerBody(), key });
  assert.equal(created.status, 201, created.raw);
  assert.equal(created.headers.etag, '"1"');
  assert.equal(created.headers.location, '/v1/providers/cloud-eu');
  assert.ok(isValid('Provider', created.body));
  assert.deepEqual(created.body.credential, { provider: 'local', id: 'provider.cloud-eu', revision: '1' });
  assert.ok(!created.raw.includes(KEY));
  // Repeating the order (same key and body) returns the same result; another body with the same key is idempotence conflict.
  const again = await send('POST', '/v1/providers', 'carol', { body: providerBody(), key });
  assert.equal(again.status, 201);
  assert.deepEqual(again.body, created.body);
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: providerBody({ allowed: false }), key })).body.code, 'idempotency_conflict');
  // Create the same id again with another key: revision conflict.
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: providerBody() })).body.code, 'revision_conflict');
  const read = await send('GET', '/v1/providers/cloud-eu', 'carol');
  assert.equal(read.status, 200);
  assert.equal(read.headers.etag, '"1"');
  assert.deepEqual(read.body, {...created.body, createdByName:null});
  assert.ok(!read.raw.includes(KEY));
  const {apiKey: _credential, ...differentHost} = providerBody({endpoint:forbidden.endpoint});
  assert.equal((await send('POST', '/v1/providers/cloud-eu/revisions', 'carol', {body:differentHost, ifMatch:'"1"'})).status, 400);
  // Review: needs If-Match (400 without), the old is 409 and the right valley; without apiKey the credentials is maintained.
  const { apiKey: _omit, id: _id, ...revision } = providerBody({ allowed: false });
  assert.equal((await send('POST', '/v1/providers/cloud-eu/revisions', 'carol', { body: revision })).status, 400);
  assert.equal((await send('POST', '/v1/providers/cloud-eu/revisions', 'carol', { body: revision, ifMatch: '"9"' })).body.code, 'revision_conflict');
  assert.equal((await send('POST', '/v1/providers/cloud-eu/revisions', 'carol', { body: revision, ifMatch: 'abc' })).status, 400);
  const revised = await send('POST', '/v1/providers/cloud-eu/revisions', 'carol', { body: revision, ifMatch: '"1"' });
  assert.equal(revised.status, 201);
  assert.equal(revised.headers.etag, '"2"');
  assert.equal(revised.body.allowed, false);
  assert.deepEqual(revised.body.credential, created.body.credential);
  // Call back (review 3).
  const { apiKey: _k, id: _i, ...back } = providerBody();
  assert.equal((await send('POST', '/v1/providers/cloud-eu/revisions', 'carol', { body: back, ifMatch: '"2"' })).headers.etag, '"3"');
  // No existing and without permission are the same 404; ana does not read provider.
  assert.equal((await send('GET', '/v1/providers/nao-existe', 'carol')).status, 404);
  assert.equal((await send('GET', '/v1/providers/cloud-eu', 'ana')).status, 404);
  assert.equal((await send('GET', '/v1/providers/cloud-eu', 'carol', { tenant: B })).status, 404);
  // Endpoint out of installation policy and invalid key: 400 with field.
  const bad = await send('POST', '/v1/providers', 'carol', { body: providerBody({ id: 'p-ruim', endpoint: 'http://127.0.0.1:9/v1' }) });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.details, [{ field: 'body.endpoint', reason: 'denied' }]);
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: providerBody({ id: 'p-ruim2', apiKey: 'com espaço' }) })).status, 400);
  assert.equal(unexpected.length, 0);
});

test('models and policies: creation, versions with If-Match, reading of the current; Jev, OpenAI Decisions and automatic respond 422 with the field', async () => {
  await send('POST', '/v1/providers', 'carol', { body: { id: 'local-llm', kind: 'local', endpoint: local.endpoint, regions: ['eu'], retention: 'none', allowed: true } });
  const mCloud = await send('POST', '/v1/models', 'carol', { body: modelBody(A, 'm-cloud', 'cloud-eu') });
  assert.equal(mCloud.status, 201, mCloud.raw);
  assert.equal(mCloud.headers.etag, '"1"');
  assert.ok(isValid('Model', mCloud.body));
  const mLocal = await send('POST', '/v1/models', 'carol', { body: modelBody(A, 'm-local', 'local-llm', { providerModelId: 'qwen2.5-0.5b', providerRevision: 'q4', reproducibility: 'pinned', price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-22T00:00:00Z' } }) });
  assert.equal(mLocal.status, 201, mLocal.raw);
  const policy = await send('POST', '/v1/routing-policies', 'carol', { body: policyBody(A) });
  assert.equal(policy.status, 201, policy.raw);
  assert.equal(policy.headers.etag, '"1"');
  assert.ok(isValid('RoutingPolicy', policy.body));
  assert.deepEqual([policy.body.mode, policy.body.automaticEnabled, policy.body.allowedDeciders, policy.body.decider], ['rules', false, [], null]);
  assert.equal((await send('GET', '/v1/routing-policies/default', 'carol')).headers.etag, '"1"');
  // New version of the policy (the rule changes), with If-Match.
  const v2 = await send('POST', '/v1/routing-policies/default/versions', 'carol', { body: policyBody(A, { rules: { pinnedByMode: { ask: 'm-local' } } }), ifMatch: '"1"' });
  assert.equal(v2.status, 201);
  assert.equal(v2.body.ref.version, 'v2');
  assert.equal((await send('POST', '/v1/routing-policies/default/versions', 'carol', { body: policyBody(A), ifMatch: '"1"' })).body.code, 'revision_conflict');
  assert.equal((await send('POST', '/v1/routing-policies/default/versions', 'carol', { body: policyBody(A) })).status, 400);
  assert.equal((await send('GET', '/v1/models/m-cloud', 'carol')).body.ref.version, 'v1');
  // The one that's off: 422 capability_unsupported, with the field you asked for and the motive.
  for (const [extra, field] of [[{ mode: 'automatic', decider: ref(A, 'decider', 'jev') }, 'body.decider'], [{ allowedDeciders: [ref(A, 'decider', 'openai_decisions')] }, 'body.allowedDeciders'], [{ decider: ref(A, 'decider', 'jev') }, 'body.decider']] as const) {
    const refused = await send('POST', '/v1/routing-policies', 'carol', { body: policyBody(A, { id: 'auto', ...extra }) });
    assert.equal(refused.status, 422, refused.raw);
    assert.equal(refused.body.code, 'capability_unsupported');
    assert.equal(refused.body.title, 'Capacidade não suportada');
    assert.deepEqual(refused.body.details, [{ field, reason: 'unsupported' }]);
  }
  assert.equal((await send('GET', '/v1/routing-policies/auto', 'carol')).status, 404);
  // Policy with model that does not exist or rule outside the list: 400.
  assert.equal((await send('POST', '/v1/routing-policies', 'carol', { body: policyBody(A, { id: 'ruim', allowedModels: [ref(A, 'model', 'fantasma')] }) })).status, 400);
  assert.equal((await send('POST', '/v1/routing-policies', 'carol', { body: policyBody(A, { id: 'ruim2', rules: { pinnedByMode: { ask: 'outro' } } }) })).status, 400);
  assert.equal(unexpected.length, 0);
});

test('simulation of decision: the analyst sees the decision of the rules, who has no access to any model gets explicit 403, and invalid request 400', async () => {
  // The current policy is v2 (Ask sets the local model).
  const decision = await send('POST', '/v1/routing-decisions', 'ana', { body: { policy: 'default', mode: 'ask', classification: 'internal', inputTokens: 100, outputTokens: 50 } });
  assert.equal(decision.status, 200, decision.raw);
  assert.ok(isValid('RoutingDecision', decision.body));
  assert.equal(decision.body.selected.id, 'm-local');
  assert.equal(decision.body.reason, 'rules');
  assert.equal(decision.body.policyVersion, 'v2');
  const explain = await send('POST', '/v1/routing-decisions', 'ana', { body: { policy: 'default', mode: 'explain', classification: 'internal', inputTokens: 100, outputTokens: 50 } });
  assert.equal(explain.body.selected.id, 'm-local');
  const nobody = await send('POST', '/v1/routing-decisions', 'bob', { body: { policy: 'default', mode: 'ask', classification: 'internal', inputTokens: 100, outputTokens: 50 } });
  assert.equal(nobody.status, 403);
  assert.equal(nobody.body.code, 'forbidden');
  assert.deepEqual(nobody.body.details, [{ field: 'routing', reason: 'denied' }]);
  assert.equal((await send('POST', '/v1/routing-decisions', 'ana', { body: { policy: 'default', mode: 'ask', classification: 'internal', inputTokens: -1, outputTokens: 50 } })).status, 400);
  assert.equal((await send('POST', '/v1/routing-decisions', 'ana', { body: { policy: 'nao-existe', mode: 'ask', classification: 'internal', inputTokens: 1, outputTokens: 1 } })).status, 403);
  // Limited data only goes to local model: the simulation shows the same.
  const restricted = await send('POST', '/v1/routing-decisions', 'ana', { body: { policy: 'default', mode: 'explain', classification: 'restricted', inputTokens: 100, outputTokens: 50, hasContext: true } });
  assert.equal(restricted.body.selected.id, 'm-local');
  assert.equal(cloud.observed.connections, 0, 'simulation does not call any model');
  assert.equal(local.observed.connections, 0);
});

test('recorded invocation: the author reads his (200, ETag), another analyst and the other tenant receive 404, the administrator reads by rule read-any', async () => {
  // Invocation is born in the router in process (the Tess); reading is the route of the contract.
  const auth = (tenant: string, subject: string, groups: string[]): WithScope => fn => app.withTenant(tenant, session => fn({ session, identity: { principal: { tenantId: tenant, workspaceId: WS, subjectId: subject, subjectKind: 'human', groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } } }), { subject });
  const result = await router.invoke(auth(A, 'ana', ['analysts']), {
    policy: 'default', mode: 'ask', classification: 'internal', messages: [{ role: 'user', content: PROMPT }], maxOutputTokens: 64,
    agent: ref(A, 'agent', 'agente-1'), conversation: ref(A, 'conversation', 'conversa-1'), promptTemplate: ref(A, 'prompt-template', 'modelo-1'),
    budget: { cpuMillis: 1000, memoryBytes: 1_000_000, timeoutSeconds: 30, inputBytes: 1_000_000, outputBytes: 1_000_000, egressHosts: ['127.0.0.1'], maxCalls: 3 },
  }, { requestId: 'req-api' });
  assert.equal(result.decision.selected.id, 'm-local');
  const own = await send('GET', `/v1/model-invocations/${result.invocationId}`, 'ana');
  assert.equal(own.status, 200, own.raw);
  assert.ok(isValid('ModelInvocation', own.body));
  assert.equal(own.body.state, 'succeeded');
  assert.deepEqual(own.body.usage, { inputTokens: 10, outputTokens: 6, costUsd: '0', costKind: 'observed' });
  assert.match(own.headers.etag, /^"[a-f0-9]{24}"$/);
  assert.ok(!own.raw.includes(PROMPT), 'prompt is not saved or returned');
  assert.ok(!own.raw.includes(KEY));
  assert.equal((await send('GET', `/v1/model-invocations/${result.invocationId}`, 'dan')).status, 404);
  assert.equal((await send('GET', `/v1/model-invocations/${result.invocationId}`, 'bob')).status, 404);
  assert.equal((await send('GET', `/v1/model-invocations/${result.invocationId}`, 'carol')).status, 200);
  assert.equal((await send('GET', `/v1/model-invocations/${result.invocationId}`, 'carol', { tenant: B })).status, 404);
  assert.equal((await send('GET', '/v1/model-invocations/nao-existe', 'ana')).status, 404);
  assert.equal(unexpected.length, 0);
});

test('tenant B does not see provider, model, policy or invocation of A, even with the same id; each has its own', async () => {
  await app.withTenant(B, async s => { await s.query('SELECT 1'); });
  // carol is an administrator in both tenants (each tenant has her record).
  for (const url of ['/v1/providers/cloud-eu', '/v1/models/m-cloud', '/v1/routing-policies/default']) {
    assert.equal((await send('GET', url, 'carol', { tenant: B })).status, 404, url);
  }
  const own = await send('POST', '/v1/providers', 'carol', { tenant: B, body: providerBody({ apiKey: undefined }) });
  assert.equal(own.status, 201);
  assert.equal(own.body.ref.tenantId, B);
  assert.equal(own.body.credential, null);
  const a = await send('GET', '/v1/providers/cloud-eu', 'carol', { tenant: A });
  assert.equal(a.body.ref.tenantId, A);
  assert.notDeepEqual(a.body.credential, own.body.credential);
  const crossed = await send('POST', '/v1/models', 'carol', { tenant: B, body: modelBody(A, 'm-cruzado', 'cloud-eu') });
  assert.equal(crossed.status, 400);
  const invocations = await testDb.admin.query('SELECT tenant_id, count(*)::int AS n FROM tess.invocations GROUP BY tenant_id');
  assert.deepEqual(invocations.rows.map(row => row.tenant_id), [A]);
  assert.equal(unexpected.length, 0);
  assert.ok(forbidden.observed.connections === 0, 'no forbidden destination has been reached');
});

test('provider connection test: minimum call by router, fixed motive for each failure, 404 without provider reading and no key or template text', async () => {
  await app.withTenant(A, async s => {
    await publishPolicy(s, { actor: installer(A), requestId: 'seed-test' }, { policyId: 'admins-invoke', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'model' }, operations: ['invoke'] });
  });
  const test = (id: string, who: string | null, body: unknown = { policy: 'default' }, tenant?: string) => send('POST', `/v1/providers/${id}/test`, who, { body, key: null, ...(tenant ? { tenant } : {}) });
  assert.equal((await test('local-llm', null)).status, 401);
  assert.equal((await test('local-llm', 'bob')).status, 404);
  assert.equal((await test('local-llm', 'ana')).status, 404);
  assert.equal((await test('local-llm', 'carol', {}, undefined)).status, 400);
  assert.equal((await test('local-llm', 'carol', { policy: '../x' })).status, 400);
  assert.equal((await test('local-llm', 'carol', { policy: 'default', extra: 1 })).status, 400);
  assert.equal((await test('nao-existe', 'carol')).status, 404);
  assert.equal((await test('local-llm', 'carol', undefined, B)).status, 404);
  // The default policy fixes the local model: the test passes it, measures latency and does not return text from the model.
  const before = local.observed.calls;
  const ok = await test('local-llm', 'carol');
  assert.equal(ok.status, 200, ok.raw);
  assert.ok(isValid('ProviderTestResult', ok.body));
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.reason, null);
  assert.ok(Number.isInteger(ok.body.latencyMillis) && ok.body.latencyMillis >= 0);
  assert.equal(local.observed.calls, before + 1);
  assert.ok(!ok.raw.includes('canário'));
  // Another provider that politics doesn't use: it doesn't call anyone.
  const cloudCalls = cloud.observed.calls;
  const idle = await test('cloud-eu', 'carol');
  assert.deepEqual([idle.status, idle.body.ok, idle.body.reason, idle.body.latencyMillis], [200, false, 'not_in_use', null]);
  assert.equal(cloud.observed.calls, cloudCalls);
  // Policy that uses the cloud provider: the key exits the vault and the call happens; with the provider failing, the motive is fixed (without the provider text).
  const pinned = await send('POST', '/v1/routing-policies', 'carol', { body: policyBody(A, { id: 'cloud-only', allowedModels: [ref(A, 'model', 'm-cloud')] }) });
  assert.equal(pinned.status, 201, pinned.raw);
  const viaCloud = await test('cloud-eu', 'carol', { policy: 'cloud-only' });
  assert.deepEqual([viaCloud.status, viaCloud.body.ok, viaCloud.body.reason], [200, true, null], viaCloud.raw);
  assert.equal(cloud.observed.lastHeaders.authorization, `Bearer ${KEY}`);
  cloudFails = true;
  const failing = await test('cloud-eu', 'carol', { policy: 'cloud-only' });
  cloudFails = false;
  assert.deepEqual([failing.status, failing.body.ok, failing.body.reason], [200, false, 'provider_error'], failing.raw);
  assert.ok(!failing.raw.includes('texto-secreto-do-provedor'));
  // No key and no switch: they don't even get to the router.
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: providerBody({ id: 'p-sem-chave', apiKey: undefined }) })).status, 201);
  assert.equal((await send('POST', '/v1/providers', 'carol', { body: providerBody({ id: 'p-desligado', allowed: false }) })).status, 201);
  assert.equal((await test('p-sem-chave', 'carol')).body.reason, 'no_key');
  assert.equal((await test('p-desligado', 'carol')).body.reason, 'disabled');
  // Policy nonexistent or without authorization: motive "denied".
  assert.equal((await test('local-llm', 'carol', { policy: 'nao-existe' })).body.reason, 'denied');
  for (const reply of [ok, idle, viaCloud, failing]) assert.ok(!reply.raw.includes(KEY));
  assert.equal(unexpected.length, 0);
});


test('HTTP Playground: actual contract, replay, author\'s own receiver and forged identity refusal',async()=>{
 await app.withTenant(A,async session=>{for(const kind of ['model','routing-policy'])await publishPolicy(session,{actor:installer(A),requestId:'pg-http'}, {policyId:'pg-http-'+kind,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind},operations:['read']});});
 const choices=await send('GET','/v1/playground/models','ana');assert.equal(choices.status,200,choices.raw);assert.ok(isValid('PlaygroundModels',choices.body));
 const choice=choices.body.items[0];assert.ok(choice);
 const body={model:choice.model,policy:choice.policy,messages:[{role:'user',content:'HTTP Playground probe'}],parameters:{topP:.75},maxOutputTokens:32},key='http-playground-211';
 const calls=cloud.observed.calls+local.observed.calls;
 assert.equal((await send('POST','/v1/playground/requests','ana',{body:{...body,tenantId:B},key})).status,400);
 const result=await send('POST','/v1/playground/requests','ana',{body,key});assert.equal(result.status,201,result.raw);assert.ok(isValid('PlaygroundReply',result.body));assert.equal(result.body.state,'succeeded');
 assert.equal((await send('POST','/v1/playground/requests','ana',{body,key})).body.invocation.ref.id,result.body.invocation.ref.id);
 assert.equal(cloud.observed.calls+local.observed.calls,calls+1);
 assert.equal((await send('GET','/v1/playground/requests/'+key,'ana')).status,200);
 assert.equal((await send('GET','/v1/playground/requests/'+key,'dan')).status,404);
 assert.equal((await send('GET','/v1/model-invocations/'+result.body.invocation.ref.id,'ana')).status,404);
 assert.equal(unexpected.length,0);
});


test('HTTP Gateway: Authorized catalog, idempotent creation without inferring, detail and isolation',async()=>{
 await app.withTenant(A,s=>publishPolicy(s,{actor:installer(A),requestId:'gateway-http'},{policyId:'gateway-admin-invoke',workspaceId:WS,subject:{kind:'group',id:'admins'},resource:{kind:'model'},operations:['invoke']}));
 const listing=await send('GET','/v1/ai-gateway/registry','carol');assert.equal(listing.status,200,listing.raw);assert.ok(isValid('GatewayRegistry',listing.body));assert.ok(!listing.raw.includes(KEY));
 const source=listing.body.sources[0],policy=listing.body.policies.find((p:any)=>p.ref.id===source.policy);assert.ok(source&&policy);
 const command={id:'http-gateway-212',sourceModel:source.model,sourcePolicy:policy.ref},key='http-gateway-212';
 const before=cloud.observed.calls+local.observed.calls;
 const result=await send('POST','/v1/ai-gateway/models','carol',{body:command,key});assert.equal(result.status,201,result.raw);assert.ok(isValid('GatewayModelCreated',result.body));
 assert.deepEqual((await send('POST','/v1/ai-gateway/models','carol',{body:command,key})).body,result.body);
 assert.equal(cloud.observed.calls+local.observed.calls,before);
 const detail=await send('GET','/v1/ai-gateway/models/http-gateway-212','carol');assert.equal(detail.status,200,detail.raw);assert.ok(isValid('GatewayModelDetail',detail.body));assert.equal(detail.body.usage.calls,0);
 assert.equal((await send('GET','/v1/ai-gateway/models/http-gateway-212','carol',{tenant:B})).status,404);
 const denied=await send('GET','/v1/ai-gateway/registry','bob');assert.equal(denied.status,200);assert.deepEqual(denied.body.models,[]);assert.equal(denied.body.canCreateModel,false);
 // Exclusion (DAT-217): mandatory headers, own permission (delete), 204 without body and the model disappears from reading.
 const remove=async(who:string,headers:Record<string,string>)=>call(fastify.inject({method:'DELETE',url:'/v1/ai-gateway/models/http-gateway-212',headers:{authorization:`Bearer ${await token(who)}`,...headers}}));
 const both={'idempotency-key':'http-gateway-delete','if-match':'"1"'};
 assert.equal((await remove('carol',{'if-match':'"1"'})).status,400);assert.equal((await remove('carol',{'idempotency-key':'http-gateway-delete'})).status,400);assert.equal((await remove('carol',both)).status,404);
 await app.withTenant(A,s=>publishPolicy(s,{actor:installer(A),requestId:'gateway-http-delete'},{policyId:'gateway-admin-delete',workspaceId:WS,subject:{kind:'group',id:'admins'},resource:{kind:'model'},operations:['delete']}));
 assert.equal((await remove('bob',both)).status,404);const removed=await remove('carol',both);assert.equal(removed.status,204,removed.raw);assert.equal(removed.raw,'');
 assert.equal((await send('GET','/v1/ai-gateway/models/http-gateway-212','carol')).status,404);
 assert.equal(unexpected.length,0);
});

test('HTTP Gateway creates external destination and policy atomically, with replay and without calling the template',async()=>{
 const path='/v1/ai-gateway/external-models',id='gateway-external-http';
 const provider=(await send('GET','/v1/providers/cloud-eu','carol')).body;
 assert.ok(provider?.ref);
 const body=modelBody(A,id,'cloud-eu',{provider:provider.ref}),key='gateway-external-http';
 const calls=cloud.observed.calls+local.observed.calls;
 assert.equal((await send('POST',path,'bob',{body})).status,404);
 const created=await send('POST',path,'carol',{body,key});
 assert.equal(created.status,201,created.raw);
 assert.equal(created.body.policy.ref.id,'gateway.'+id);
 assert.deepEqual(created.body.policy.allowedModels,[created.body.model.ref]);
 assert.equal(created.body.policy.externalContextAllowed,false);
 assert.deepEqual((await send('POST',path,'carol',{body,key})).body,created.body);
 assert.equal(cloud.observed.calls+local.observed.calls,calls);
 assert.ok(!created.raw.includes(KEY));
 const collision='external-policy-collision';
 const existing=await send('POST','/v1/routing-policies','carol',{body:policyBody(A,{id:'gateway.'+collision})});
 assert.equal(existing.status,201,existing.raw);
 assert.equal((await send('POST',path,'carol',{body:{...body,id:collision}})).status,409);
 assert.equal((await send('GET','/v1/models/'+collision,'carol')).status,404);
});

test('Enforce Datacube AI Gateway refuses new legacy calls, maintains configuration and respects tenant',async()=>{
 for(const tenant of [A,B]){
  const saved=await send('POST','/v1/providers','carol',{tenant,body:providerBody({id:'legacy-serving-provider'})});
  assert.equal(saved.status,201,saved.raw);
  const model=await send('POST','/v1/models','carol',{tenant,body:modelBody(tenant,'legacy-serving-model','legacy-serving-provider')});
  assert.equal(model.status,201,model.raw);
  const legacy=await send('POST','/v1/routing-policies','carol',{tenant,body:policyBody(tenant,{
   id:'serving',allowedModels:[model.body.ref],rules:{pinnedByMode:{ask:'legacy-serving-model'}}
  })});
  assert.equal(legacy.status,201,legacy.raw);
 }
 const body={model:ref(A,'model','legacy-serving-model'),policy:'serving',messages:[{role:'user',content:'HTTP legacy probe'}],parameters:{},maxOutputTokens:32};
 const url='/v1/playground/models?model=legacy-serving-model&policy=serving';
 const simulate={policy:'serving',mode:'ask',classification:'public',inputTokens:32,outputTokens:32,hasContext:false};
 const legacy=await send('POST','/v1/playground/requests','ana',{body,key:'legacy-before-enforce'});
 assert.equal(legacy.status,201,legacy.raw);
 const submit=router.playgroundSubmit;
 // Enables between the handler entry and the first actual scope of the router.
 router.playgroundSubmit=async(...args)=>{
  await app.withTenant(A,async session=>{
   const current=await readWorkspaceSettings(session,WS);
   assert.equal(current.enforceUnityGateway,false);
   const {workspaceId,revision,updatedAt,...input}=current;
   await writeWorkspaceSettings(session,WS,'carol',{...input,enforceUnityGateway:true},revision,'enable-unity-gateway');
  });
  return submit(...args);
 };
 const calls=cloud.observed.calls+local.observed.calls;
 try{assert.equal((await send('POST','/v1/playground/requests','ana',{body})).status,403);}
 finally{router.playgroundSubmit=submit;}
 assert.deepEqual((await send('GET',url,'ana')).body.items,[]);
 assert.equal((await send('POST','/v1/routing-decisions','ana',{body:simulate})).status,403);
 assert.equal((await send('GET','/v1/routing-policies/serving','carol')).status,200);
 assert.equal((await send('GET','/v1/playground/requests/legacy-before-enforce','ana')).status,200);
 assert.equal(cloud.observed.calls+local.observed.calls,calls);
 assert.equal((await send('POST','/v1/routing-decisions','ana',{tenant:B,body:simulate})).status,200);
 assert.ok((await send('GET','/v1/playground/models','ana')).body.items.every((item:any)=>item.policy!=='serving'));
});
