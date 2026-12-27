// SRV-05/06/07/09: AI Endpoint Gateway. Rate limits applied for real in router (429 closed, 60 s window), ligada/desligada reserve,
// usage tracking and Inference table. Proofs in process: memory counter with the same SQL rules and synthetic transport.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Model, Provider, RoutingPolicy } from '@datacube/contracts-ts';
import { choose, createEngine, refusalOf as problemOf } from '../../src/index.ts';
import type { RouterState } from '../../src/index.ts';
import { RouteRefusal } from '../../src/errors.ts';
import { gatewayOf, gatewayProblem, retryAfterSeconds } from '../../src/gateway-config.ts';
import { memoryLimiter } from '../../src/limiter.ts';
import type { ChatCall, ModelTransport } from '../../src/transport.ts';
import { TransportError } from '../../src/transport.ts';
import { memorySource, ref, request } from '../../src/testing.ts';

type Gateway = NonNullable<NonNullable<RoutingPolicy['rules']>['gateway']>[string];
const cloud: Provider = { ref: ref('cloud', 'provider'), kind: 'hosted', endpoint: 'https://cloud.example.invalid/v1', credential: null, regions: ['eu-lab'], retention: 'none', allowed: true, revision: 1 };
const model = (id: string): Model => ({ ref: ref(id), provider: cloud.ref, providerModelId: id, providerRevision: 'v1', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 100_000, price: { currency: 'USD', inputPerMillion: '1', outputPerMillion: '2', observedAt: '2026-11-02T00:00:00Z' }, allowed: true });
function state(gateway: Gateway | undefined): RouterState {
  const models = ['chat', 'chat-v2'].map(model);
  const policy: RoutingPolicy = {
    ref: ref('serving', 'routing-policy'), mode: 'rules', automaticEnabled: false, allowedModels: models.map(m => m.ref), allowedDeciders: [], regions: ['eu-lab'], retention: 'none',
    externalContextAllowed: true, decider: null, minimumConfidence: 0.8, fallback: 'local_rules', decisionTimeoutMillis: 250, budgetUsd: '10',
    rules: { pinnedByMode: {}, servedEndpoints: { chat: { version: 1, entities: [{ name: 'main', model: 'chat', trafficPercentage: 100 }, { name: 'reserve', model: 'chat-v2', trafficPercentage: 0 }] } }, ...(gateway ? { gateway: { chat: gateway } } : {}) },
  };
  return { principal: { tenantId: 'tenant-lab', workspaceId: 'workspace-lab' }, authorized: true, expiresAt: Date.now() + 3_600_000, offline: false, policy, providers: [cloud], models, accessible: new Set(models.map(m => m.ref.id)) };
}
function transport(failing: readonly string[] = []): ModelTransport & { calls: string[] } {
  const calls: string[] = [];
  return {
    adapter: 'cloud', calls, adapterFor: () => 'cloud', supports: () => ({ tools: false, streaming: false, structuredOutput: false }) as ReturnType<ModelTransport['supports']>, checkEndpoint: () => {},
    async send(call: ChatCall) {
      calls.push(call.model);
      if (failing.includes(call.model)) throw new TransportError('status', 503);
      return { text: `resposta de ${call.model}`, inputTokens: 5, outputTokens: 7, finishReason: 'stop' };
    },
  };
}
const call = { route: request({ endpoint: 'chat', draw: 0, outputTokens: 100 }), messages: [{ role: 'user' as const, content: 'oi' }], maxOutputTokens: 100 };
const refusalOf = async (promise: Promise<unknown>): Promise<RouteRefusal> => {
  try { await promise; } catch (error) { if (error instanceof RouteRefusal) return error; throw error; }
  throw new Error('I was hoping you\'d say no.');
};

test('rate limit by endpoint refuses at close limit with closed error (429 + Retry-After) and releases after window', async () => {
  const t = transport();
  let now = Date.UTC(2026, 10, 11, 12, 0, 10);
  const engine = createEngine({ transports: { hosted: t }, wallClock: () => now });
  const source = memorySource(() => state({ rateLimits: [{ key: 'endpoint', calls: 2 }] }), { limiter: memoryLimiter(), subject: 'ana' });
  await engine.invoke(source, call);
  await engine.invoke(source, call);
  const refused = await refusalOf(engine.invoke(source, call));
  assert.equal(refused.code, 'rate_limited');
  assert.equal(refused.retryAfterSeconds, 50);
  assert.deepEqual(t.calls, ['chat', 'chat']);                    // the third one did not reach the provider
  assert.equal(source.ledger.accepted.length, 2);                 // nor turned into a summons
  assert.ok(source.ledger.audit.some(a => a.decision === 'denied'));
  now += 50_000;                                                   // The window turned
  await engine.invoke(source, call);
  assert.deepEqual(t.calls, ['chat', 'chat', 'chat']);
  assert.equal(retryAfterSeconds(Date.UTC(2026, 10, 11, 12, 0, 59, 999)), 1);
});

test('rate limit per user counts each person apart; tokens bar after window pops; refusal does not spend the quota of the other limit', async () => {
  const t = transport();
  const engine = createEngine({ transports: { hosted: t }, wallClock: () => Date.UTC(2026, 10, 11, 12, 0, 0) });
  const perUser: Gateway = { rateLimits: [{ key: 'user', calls: 1 }] };
  const shared = memoryLimiter();
  const ana = memorySource(() => state(perUser), { limiter: shared, subject: 'ana' });
  const bia = memorySource(() => state(perUser), { limiter: shared, subject: 'bia' });
  await engine.invoke(ana, call);
  assert.equal((await refusalOf(engine.invoke(ana, call))).code, 'rate_limited');
  await engine.invoke(bia, call);                                  // another person has the Tokens quota
  // itself: each call reservation 10 + 100; with a limit of 150 the second pass (110 < 150) and the third is barred (220 >= 150).
  const tokens = memorySource(() => state({ rateLimits: [{ key: 'endpoint', tokens: 150 }] }), { limiter: memoryLimiter(), subject: 'ana' });
  await engine.invoke(tokens, call);
  await engine.invoke(tokens, call);
  assert.equal((await refusalOf(engine.invoke(tokens, call))).code, 'rate_limited');
  // Endpoint 2 calls + user 1: Ana's second is rejected by the user limit and returns the endpoint quota, which still meets Bia.
  const both: Gateway = { rateLimits: [{ key: 'endpoint', calls: 2 }, { key: 'user', calls: 1 }] };
  const limiter = memoryLimiter();
  const source = (subject: string) => memorySource(() => state(both), { limiter, subject });
  await engine.invoke(source('ana'), call);
  assert.equal((await refusalOf(engine.invoke(source('ana'), call))).code, 'rate_limited');
  await engine.invoke(source('bia'), call);
  assert.equal((await refusalOf(engine.invoke(source('cris'), call))).code, 'rate_limited');
});

test('without rate limit configured nothing is counted; the simulation (decide) never consumes quota', async () => {
  const engine = createEngine({ transports: { hosted: transport() } });
  const source = memorySource(() => state(undefined), { limiter: memoryLimiter(), subject: 'ana' });
  for (let i = 0; i < 5; i++) await engine.invoke(source, call);
  const limited = memorySource(() => state({ rateLimits: [{ key: 'endpoint', calls: 1 }] }), { limiter: memoryLimiter(), subject: 'ana' });
  for (let i = 0; i < 4; i++) await engine.decide(limited, call.route);
  await engine.invoke(limited, call);
});

test('Off reserve: only the selected entity serves and its failure does not fall into the other; on (default) uses the reserve', async () => {
  const off = transport(['chat']);
  const refused = await refusalOf(createEngine({ transports: { hosted: off } }).invoke(memorySource(() => state({ fallbackEnabled: false })), call));
  assert.equal(refused.code, 'attempts_exhausted');
  assert.deepEqual(off.calls, ['chat']);
  const on = transport(['chat']);
  const outcome = await createEngine({ transports: { hosted: on } }).invoke(memorySource(() => state({ fallbackEnabled: true })), call);
  assert.deepEqual(on.calls, ['chat', 'chat-v2']);
  assert.equal(outcome.model.ref.id, 'chat-v2');
  const implicit = transport(['chat']);
  await createEngine({ transports: { hosted: implicit } }).invoke(memorySource(() => state(undefined)), call);
  assert.deepEqual(implicit.calls, ['chat', 'chat-v2']);
  // The direct decision with the entity already attempted and the reservation disconnected is also closed refusal.
  assert.throws(() => choose(state({ fallbackEnabled: false }), request({ endpoint: 'chat', draw: 0 }), ['chat']), (error: unknown) => error instanceof RouteRefusal && error.code === 'no_allowed_candidate');
});

test('usage tracking off makes the decision (stays outside system.ai.gateway_usage); on is default and non-mark', () => {
  assert.equal(choose(state({ usageTracking: false }), request({ endpoint: 'chat', draw: 0 })).decision.trace?.usageTracked, false);
  assert.equal(choose(state({ usageTracking: true }), request({ endpoint: 'chat', draw: 0 })).decision.trace?.usageTracked, undefined);
  assert.equal(choose(state(undefined), request({ endpoint: 'chat', draw: 0 })).decision.trace?.usageTracked, undefined);
});

test('Inference table: save request and answer only with the option turned on, and write fails not to drop call', async () => {
  const engine = createEngine({ transports: { hosted: transport() } });
  const off = memorySource(() => state({ inferenceTable: false }));
  await engine.invoke(off, call);
  assert.equal(off.ledger.inference.length, 0);
  const on = memorySource(() => state({ inferenceTable: true }));
  const outcome = await engine.invoke(on, call);
  assert.equal(on.ledger.inference.length, 1);
  assert.deepEqual({ endpoint: on.ledger.inference[0]!.endpoint, answer: on.ledger.inference[0]!.answer, invocationId: on.ledger.inference[0]!.invocationId }, { endpoint: 'chat', answer: 'resposta de chat', invocationId: outcome.invocationId });
  const broken = memorySource(() => state({ inferenceTable: true }));
  broken.inference = async () => { throw new Error('banco fora'); };
  assert.equal((await engine.invoke(broken, call)).text, 'resposta de chat');
});

test('gateway configuration: patterns, empty limit and repeated key are closed error', () => {
  assert.deepEqual(gatewayOf(undefined, 'chat'), { rateLimits: [], fallbackEnabled: true, usageTracking: true, inferenceTable: false, routeOptimized: false, guardrails: { inputPii: 'none', outputPii: 'none', inputSafety: false, outputSafety: false, safetyModel: null } });
  assert.equal(gatewayProblem({ rateLimits: [{ key: 'user' }] }), 'empty_limit');
  assert.equal(gatewayProblem({ rateLimits: [{ key: 'user', calls: 1 }, { key: 'user', tokens: 2 }] }), 'duplicate_key');
  assert.equal(gatewayProblem({ rateLimits: [{ key: 'user', calls: 1 }, { key: 'endpoint', tokens: 2 }], fallbackEnabled: false }), null);
  assert.throws(() => choose(state({ rateLimits: [{ key: 'user' }] }), request({ endpoint: 'chat', draw: 0 })), (error: unknown) => error instanceof RouteRefusal && error.code === 'invalid_configuration');
});

test('DAT-338: only the context window barou = contextual detail and 422; any other filter remains access (403)', () => {
  const thrown = (s: RouterState, r: ReturnType<typeof request>): RouteRefusal => { try { choose(s, r); } catch (error) { if (error instanceof RouteRefusal) return error; throw error; } throw new Error('I was hoping you\'d say no.'); };
  const big = request({ inputTokens: 100_001, outputTokens: 1 });
  const small = thrown(state(undefined), big);
  assert.equal(small.code, 'no_allowed_candidate'); assert.equal(small.detail, 'context');
  assert.equal(problemOf(small).status, 422); assert.deepEqual(problemOf(small).details, [{ field: 'routing.context', reason: 'unsupported' }]);
  const denied = thrown({ ...state(undefined), accessible: new Set() }, big);
  assert.equal(denied.detail, undefined); assert.equal(problemOf(denied).status, 403);
});
