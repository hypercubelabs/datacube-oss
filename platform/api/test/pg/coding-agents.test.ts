// AIM-06: Claude Code and Codex by AI Gateway, with real PostgreSQL, personal access token and a synthetic provider that speaks both protocols.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import { isValid } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createSecrets, keyEntryOf, providerVault } from '@datacube/secrets';
import { createCloudTransport, createLlamaTransport, createModelRouter } from '@datacube/ai-router';
import { canary, chatReply, labEgress, reply } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { buildApp } from '../../src/index.ts';

const A = 'tenant-a', WS = 'ws-1', KEY = 'sk-sentinela-coding-agents-77aa';
const DAY = 86_400_000;
let testDb: TestDb, idp: TestIdp, app: ReturnType<TestDb['openApp']>, fastify: FastifyInstance, origin: string, local: Canary, human: string, pat: string, patRead: string;
const unexpected: unknown[] = [];
const installer: Principal = { tenantId: A, workspaceId: WS, subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
const ref = (kind: string, id: string, version = 'v1') => ({ tenantId: A, workspaceId: WS, kind, id, version });

interface Seen { url: string; headers: http.IncomingHttpHeaders; body: any }
type Mode = 'ok' | 'reject' | 'down' | 'cut' | 'hang' | 'slow' | 'pii';
interface Provider { port: number; host: string; seen: Seen[]; mode: Mode; closed: number; close(): Promise<void> }
const frame = (res: http.ServerResponse, data: { type: string; [key: string]: unknown }) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);

/** Synthetic provider: /messages and /responses, with and without stream. */
async function provider(): Promise<Provider> {
  const state = { seen: [] as Seen[], mode: 'ok' as Mode, closed: 0 };
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); state.seen.push({ url: req.url!, headers: req.headers, body });
    res.on('close', () => { if (!res.writableFinished) state.closed++; });
    if (state.mode === 'reject') return reply(res, { error: { type: 'invalid_request_error', message: 'prompt is too long: 250000 tokens > 200000 maximum' } }, 400);
    if (state.mode === 'down') return reply(res, { error: { message: 'segredo-interno-do-provedor' } }, 500);
    const text = state.mode === 'pii' ? 'escreva para maria.silva@example.com' : 'oi';
    if (req.url === '/v1/messages') {
      const usage = { input_tokens: 5, cache_creation_input_tokens: 10, cache_read_input_tokens: 85, output_tokens: 1 };
      if (!body.stream) return reply(res, { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { ...usage, output_tokens: 7 } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      frame(res, { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage } });
      frame(res, { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
      frame(res, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'assinatura' } });
      frame(res, { type: 'content_block_stop', index: 0 });
      if (state.mode === 'cut') { res.end(); return; }
      if (state.mode === 'hang') return;
      if (state.mode === 'slow') await new Promise(resolve => setTimeout(resolve, 300));
      frame(res, { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
      frame(res, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } });
      frame(res, { type: 'content_block_stop', index: 1 });
      frame(res, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } });
      frame(res, { type: 'message_stop' }); res.end(); return;
    }
    if (req.url === '/v1/responses') {
      const item = { type: 'message', id: 'i1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
      const response = { id: 'r1', object: 'response', status: 'completed', output: [item], usage: { input_tokens: 50, output_tokens: 4, total_tokens: 54, input_tokens_details: { cached_tokens: 30 } } };
      if (!body.stream) return reply(res, response);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      frame(res, { type: 'response.created', response: { id: 'r1' } });
      if (state.mode === 'cut') { res.end(); return; }
      frame(res, { type: 'response.output_text.delta', delta: text });
      frame(res, { type: 'response.output_item.done', output_index: 0, item });
      frame(res, { type: 'response.completed', response }); res.end(); return;
    }
    return reply(res, chatReply('chat'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return Object.assign(state, { port, host: `127.0.0.1:${port}`, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) });
}

let anthropic: Provider, openai: Provider, tess: Provider;
let keys = 0;
const admin = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: unknown, headers: Record<string, string> = {}) => {
  const response = await fastify.inject({ method, url: path, headers: { authorization: `Bearer ${human}`, 'idempotency-key': `k-${++keys}`, ...headers }, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null };
};
const claude = (body: unknown, options: { token?: string | null; headers?: Record<string, string>; signal?: AbortSignal } = {}) => fetch(`${origin}/v1/ai-gateway/anthropic/v1/messages?beta=true`, { method: 'POST', headers: { 'content-type': 'application/json', ...(options.token === null ? {} : { authorization: `Bearer ${options.token ?? pat}` }), 'anthropic-version': '2023-06-01', ...options.headers }, body: typeof body === 'string' ? body : JSON.stringify(body), ...(options.signal ? { signal: options.signal } : {}) });
const codex = (body: unknown, token = pat) => fetch(`${origin}/v1/ai-gateway/codex/v1/responses`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const ask = (changes: Record<string, unknown> = {}) => ({ model: 'claude', max_tokens: 1000, messages: [{ role: 'user', content: 'pergunta-privada-aim06' }], ...changes });
const events = (text: string) => text.split('\n\n').filter(Boolean).map(block => ({ event: /^event: (.*)$/m.exec(block)?.[1], data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) }));
const lastInvocation = async () => (await testDb.admin.query('SELECT * FROM tess.invocations ORDER BY created_at DESC LIMIT 1')).rows[0];
async function policyRules(id: string, gateway: Record<string, unknown>) {
  const current = await admin('GET', `/v1/routing-policies/${id}`);
  const p = current.body;
  const saved = await admin('POST', `/v1/routing-policies/${id}/versions`, { mode: p.mode, allowedModels: p.allowedModels, regions: p.regions, retention: p.retention, externalContextAllowed: p.externalContextAllowed, budgetUsd: p.budgetUsd, rules: { ...p.rules, gateway: { [id.replace('gateway.', '')]: gateway } } }, { 'if-match': `"${p.ref.version.slice(1)}"` });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
}

before(async () => {
  testDb = await createTestDb(); app = testDb.openApp(8); idp = await TestIdp.start();
  const versionKey = randomBytes(32);
  [anthropic, openai, tess] = await Promise.all([provider(), provider(), provider()]);
  local = await canary((_p, res) => reply(res, chatReply('local')));
  const egress = labEgress([anthropic.port, openai.port, tess.port, local.port]);
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const router = createModelRouter({ policy: { versionKey }, db: app, secrets: providerVault(secrets), transports: { hosted: createCloudTransport({ egress, anthropicHosts: [anthropic.host], dualHosts: [tess.host] }), local: createLlamaTransport({ egress }) } });
  fastify = buildApp({ context: { readiness: [], db: app, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: versionKey }), policy: { versionKey } }, models: router }, onError: error => unexpected.push(error) });
  await app.withTenant(A, async session => {
    await grantMembership(session, { actor: installer, requestId: 'seed' }, { workspaceId: WS, subjectId: 'dona', subjectKind: 'human', groups: ['admin'] });
    for (const kind of ['provider', 'model', 'routing-policy', 'model-invocation']) await publishPolicy(session, { actor: installer, requestId: 'seed' }, { workspaceId: WS, policyId: `admin-${kind}`, subject: { kind: 'group', id: 'admin' }, resource: { kind }, operations: kind === 'model' ? ['create', 'write', 'read', 'invoke'] : ['create', 'write', 'read'] });
  });
  await fastify.listen({ port: 0, host: '127.0.0.1' });
  origin = `http://127.0.0.1:${(fastify.server.address() as AddressInfo).port}`;
  human = await idp.token({ sub: 'dona', tenant: A, scope: 'datacube.read' });
  const make = async (access: string) => {
    const created = await admin('POST', '/v1/access-tokens', { name: `Agente ${access}`, expiresAt: new Date(Date.now() + 7 * DAY).toISOString(), scopes: [{ family: 'tess', access }] });
    assert.equal(created.status, 201, JSON.stringify(created.body)); return created.body.secret as string;
  };
  pat = await make('write'); patRead = await make('read');
  const setup = async (path: string, body: unknown) => { const made = await admin('POST', path, body); assert.equal(made.status, 201, JSON.stringify(made.body)); };
  await setup('/v1/providers', { id: 'anth', kind: 'hosted', endpoint: `http://${anthropic.host}/v1`, regions: ['eu'], retention: 'none', allowed: true, apiKey: KEY });
  await setup('/v1/providers', { id: 'oai', kind: 'hosted', endpoint: `http://${openai.host}/v1`, regions: ['eu'], retention: 'none', allowed: true, apiKey: KEY });
  await setup('/v1/providers', { id: 'casa', kind: 'local', endpoint: local.endpoint, regions: ['eu'], retention: 'none', allowed: true });
  for (const [id, prov, name] of [['claude', 'anth', 'claude-vendor-1'], ['gpt', 'oai', 'gpt-vendor-1'], ['caseiro', 'casa', 'qwen']]) await setup('/v1/ai-gateway/external-models', { id, provider: ref('provider', prov!), providerModelId: name, providerRevision: null, reproducibility: 'provider_unversioned', capabilities: ['text'], contextTokens: 200000, price: { currency: 'USD', inputPerMillion: '1', outputPerMillion: '2', observedAt: '2026-12-01T00:00:00Z' }, allowed: true });
});
after(async () => { await fastify?.close(); await Promise.all([anthropic?.close(), openai?.close(), tess?.close(), local?.close(), idp?.stop()]); await testDb?.drop(); assert.deepEqual(unexpected, []); });

test('list: each program only shows the models that speak to it', async () => {
  const list = await admin('GET', '/v1/ai-gateway/coding-agents');
  assert.equal(list.status, 200); assert.ok(isValid('CodingAgents', list.body), JSON.stringify(list.body));
  assert.deepEqual(list.body.items, [{ id: 'claude-code', models: [{ id: 'claude', name: 'claude-vendor-1', contextTokens: 200000 }] }, { id: 'codex', models: [{ id: 'gpt', name: 'gpt-vendor-1', contextTokens: 200000 }] }]);
});

test('Claude Code in stream: passes as it came, changes only model and key, measures the use and does not record the text', async () => {
  const thinking = { type: 'thinking', thinking: 'raciocínio', signature: 'sig==' };
  const response = await claude(ask({
    stream: true, metadata: { user_id: 'maquina-da-pessoa' }, speed: 'fast', thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, novidade_futura: { a: 1 },
    system: [{ type: 'text', text: 'sistema', cache_control: { type: 'ephemeral' } }], tools: [{ name: 'Read', description: 'lê', input_schema: { type: 'object' } }],
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'pergunta-privada-aim06' }] }, { role: 'assistant', content: [thinking, { type: 'tool_use', id: 't1', name: 'Read', input: { path: '/a' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'conteúdo' }] }],
  }), { headers: { 'anthropic-beta': 'context-management-2025-06-27,oauth-2025-04-20, ruim\u00e7' } });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type')!, /event-stream/);
  const got = events(await response.text());
  assert.deepEqual(got.map(e => e.event), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.ok(got.every(e => e.event === e.data.type)); assert.equal(got[2]!.data.delta.signature, 'assinatura');
  const sent = anthropic.seen.at(-1)!;
  assert.equal(sent.url, '/v1/messages'); assert.equal(sent.headers['x-api-key'], KEY); assert.equal(sent.headers.authorization, undefined);
  assert.equal(sent.headers['anthropic-beta'], 'context-management-2025-06-27');
  assert.equal(sent.body.model, 'claude-vendor-1'); assert.equal(sent.body.metadata, undefined); assert.equal(sent.body.speed, undefined);
  assert.deepEqual(sent.body.novidade_futura, { a: 1 }); assert.deepEqual(sent.body.messages[1].content[0], thinking); assert.equal(sent.body.messages[0].content[0].source.data, 'AAAA');
  assert.deepEqual(sent.body.system, [{ type: 'text', text: 'sistema', cache_control: { type: 'ephemeral' } }]);
  assert.ok(!JSON.stringify(sent).includes(pat));
  const row = await lastInvocation();
  assert.equal(row.state, 'succeeded'); assert.deepEqual([row.agent.kind, row.agent.id], ['coding-agent', 'claude-code']);
  assert.deepEqual([row.usage.inputTokens, row.usage.outputTokens, row.usage.cachedInputTokens], [100, 7, 85]);
  assert.ok(!JSON.stringify(row).includes('pergunta-privada-aim06')); assert.equal(row.answer, '[not stored]');
  // The receipt and the model's activity remain legible.
  assert.equal((await admin('GET', `/v1/model-invocations/${row.invocation_id}`)).status, 200);
  const activity = await admin('GET', '/v1/ai-gateway/models/claude/activity');
  assert.equal(activity.status, 200); assert.equal(activity.body.callers[0].agent.id, 'claude-code');
});

test('without stream, by template name in provider', async () => {
  const response = await claude(ask({ model: 'claude-vendor-1' }));
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as any).content[0].text, 'oi');
});

test('Codex in stream: store off, web search out, local tools inside', async () => {
  const response = await codex({ model: 'gpt', stream: true, store: true, client_metadata: { x: 'y' }, instructions: 'aja', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'oi' }] }], tools: [{ type: 'function', name: 'exec', parameters: {} }, { type: 'web_search' }, { type: 'custom', name: 'apply_patch' }], tool_choice: 'auto', include: ['reasoning.encrypted_content'], prompt_cache_key: 'c1' });
  assert.equal(response.status, 200);
  assert.deepEqual(events(await response.text()).map(e => e.event), ['response.created', 'response.output_text.delta', 'response.output_item.done', 'response.completed']);
  const sent = openai.seen.at(-1)!;
  assert.equal(sent.url, '/v1/responses'); assert.equal(sent.headers.authorization, `Bearer ${KEY}`); assert.equal(sent.body.model, 'gpt-vendor-1'); assert.equal(sent.body.store, false);
  assert.deepEqual(sent.body.tools.map((t: any) => t.type), ['function', 'custom']); assert.equal(sent.body.client_metadata, undefined); assert.equal(sent.body.prompt_cache_key, 'c1');
  const row = await lastInvocation(); assert.deepEqual([row.agent.id, row.usage.inputTokens, row.usage.cachedInputTokens], ['codex', 50, 30]);
});

test('refusals come out in the format of the program and nothing reaches the provider', async () => {
  const before = [anthropic.seen.length, openai.seen.length];
  const check = async (response: Response, status: number, type: string, text?: RegExp) => { const body = await response.json() as any; assert.equal(response.status, status, JSON.stringify(body)); assert.equal(body.error.type, type); if (text) assert.match(body.error.message, text); return body; };
  assert.equal((await check(await claude(ask(), { token: null }), 401, 'authentication_error')).type, 'error');
  await check(await claude(ask(), { token: patRead }), 403, 'permission_error', /Tess scope with Write access/);
  await check(await claude(ask({ model: 'nao-existe' })), 400, 'invalid_request_error', /does not exist/);
  await check(await claude(ask({ model: 'gpt' })), 400, 'invalid_request_error');
  await check(await claude(ask({ model: 'caseiro' })), 400, 'invalid_request_error');
  await check(await claude(ask({ stream: true, tools: [{ type: 'web_search_20260318', name: 'web_search' }] })), 400, 'invalid_request_error', /web search/);
  await check(await claude('{quebrado'), 400, 'invalid_request_error');
  await check(await codex({ model: 'gpt', input: 'oi', previous_response_id: 'r0' }), 400, 'invalid_request_error', /previous_response_id/);
  assert.deepEqual([anthropic.seen.length, openai.seen.length], before);
});

test('provider: refusal of request returns with his text; fall and cut do not leak anything', async () => {
  const marker = unexpected.length;
  try {
    anthropic.mode = 'reject'; let count = anthropic.seen.length;
    let response = await claude(ask({ stream: true }));
    assert.equal(response.status, 400); assert.match(((await response.json()) as any).error.message, /prompt is too long/); assert.equal(anthropic.seen.length, count + 1);
    anthropic.mode = 'down'; response = await claude(ask({ stream: true })); const text = await response.text();
    assert.equal(response.status, 503); assert.ok(!text.includes('segredo-interno')); assert.equal(JSON.parse(text).error.type, 'api_error');
    anthropic.mode = 'cut'; count = anthropic.seen.length; const cut = events(await (await claude(ask({ stream: true }))).text());
    assert.equal(cut.at(-1)!.event, 'error'); assert.equal(anthropic.seen.length, count + 1, 'Started answer do not start again');
    assert.equal((await lastInvocation()).state, 'failed');
    openai.mode = 'cut'; const failed = events(await (await codex({ model: 'gpt', input: 'oi', stream: true })).text());
    assert.equal(failed.at(-1)!.event, 'response.failed'); assert.equal(failed.at(-1)!.data.response.error.code, 'server_error');
  } finally { anthropic.mode = 'ok'; openai.mode = 'ok'; }
  assert.equal(unexpected.length, marker);
});

test('program that shuts down the provider', async () => {
  anthropic.mode = 'hang';
  try {
    const controller = new AbortController(), closed = anthropic.closed;
    const response = await claude(ask({ stream: true }), { signal: controller.signal });
    await response.body!.getReader().read(); controller.abort();
    for (let i = 0; i < 100 && (anthropic.closed === closed || (await lastInvocation()).state !== 'failed'); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(anthropic.closed, closed + 1); assert.equal((await lastInvocation()).state, 'failed');
  } finally { anthropic.mode = 'ok'; }
});

test('guardrails: mask in the entrance, lock on the exit before any stretch, limit per minute', async () => {
  await policyRules('gateway.claude', { guardrails: { inputPii: 'mask', outputPii: 'mask' }, inferenceTable: true });
  const masked = await claude(ask({ stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'email joao.souza@example.com' }] }, { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Send', input: { to: 'joao.souza@example.com' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'enviado a joao.souza@example.com' }] }] }] }));
  assert.equal(masked.status, 200); assert.equal(events(await masked.text()).at(-1)!.event, 'message_stop');
  const sent = JSON.stringify(anthropic.seen.at(-1)!.body); assert.ok(!sent.includes('joao.souza')); assert.equal(sent.split('[PII:').length - 1, 3); assert.ok(sent.includes('"tool_use_id":"t"'));
  const logged = (await testDb.admin.query('SELECT request,response FROM tess.inference_payload')).rows; assert.equal(logged.length, 1); assert.match(logged[0].response, /oi/); assert.ok(!logged[0].request.includes('joao.souza'));
  anthropic.mode = 'pii';
  try {
    const blocked = await claude(ask({ stream: true })); const text = await blocked.text();
    assert.equal(blocked.status, 400, text); assert.ok(!text.includes('maria.silva')); assert.match(text, /AI Guardrails/);
  } finally { anthropic.mode = 'ok'; }
  await policyRules('gateway.claude', { rateLimits: [{ key: 'endpoint', calls: 1 }] });
  const replies = [await claude(ask()), await claude(ask())];
  const limited = replies.find(r => r.status === 429); assert.ok(limited); assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  assert.equal(((await limited.json()) as any).error.type, 'rate_limit_error');
});

test('Tess account: the same model meets Claude Code and Codex, with the price on Tess', async () => {
  // The same record that "Connect to Tess" does (platform/api/src/tess-account.ts).
  const setup = async (path: string, body: unknown) => { const made = await admin('POST', path, body); assert.equal(made.status, 201, JSON.stringify(made.body)); };
  await setup('/v1/providers', { id: 'tess-account', kind: 'hosted', endpoint: `http://${tess.host}/v1`, regions: ['tess-managed'], retention: 'provider_policy', allowed: true, apiKey: KEY });
  await setup('/v1/models', { id: 'tess-account', provider: ref('provider', 'tess-account'), providerModelId: 'tess/auto', providerRevision: null, reproducibility: 'provider_unversioned', capabilities: ['text'], contextTokens: 32000, price: { billing: 'provider_managed', currency: 'USD', inputPerMillion: null, outputPerMillion: null, observedAt: '2026-12-01T00:00:00Z' }, allowed: true });
  await setup('/v1/routing-policies', { id: 'default', mode: 'fixed', allowedModels: [ref('model', 'tess-account')], regions: ['tess-managed'], retention: 'provider_policy', externalContextAllowed: true, budgetUsd: '0', rules: { pinnedByMode: { ask: 'tess-account', explain: 'tess-account', act: 'tess-account' }, providerManagedModel: 'tess-account' } });
  const list = await admin('GET', '/v1/ai-gateway/coding-agents');
  for (const item of list.body.items) assert.ok(item.models.some((m: any) => m.id === 'tess-account'), item.id);

  const viaClaude = await claude(ask({ model: 'tess-account', stream: true }));
  assert.equal(viaClaude.status, 200); assert.equal(events(await viaClaude.text()).at(-1)!.event, 'message_stop');
  const messages = tess.seen.at(-1)!;
  assert.equal(messages.url, '/v1/messages'); assert.equal(messages.body.model, 'tess/auto'); assert.equal(messages.headers['x-api-key'], KEY);

  const viaCodex = await codex({ model: 'tess-account', stream: true, input: 'oi' });
  assert.equal(viaCodex.status, 200); assert.equal(events(await viaCodex.text()).at(-1)!.event, 'response.completed');
  const responses = tess.seen.at(-1)!;
  assert.equal(responses.url, '/v1/responses'); assert.equal(responses.headers.authorization, `Bearer ${KEY}`);
});
