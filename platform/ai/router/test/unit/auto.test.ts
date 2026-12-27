// ADR-27: Auto routing. Pure proof of the ordering (netless) and engine with a false transport (reserve and cost for the model that responded).
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Model, Provider, RoutingPolicy } from '@datacube/contracts-ts';
import { choose, createEngine, taskTypes } from '../../src/index.ts';
import type { RouterState, TaskType } from '../../src/index.ts';
import {usageOf} from '../../src/engine.ts';
import { TransportError } from '../../src/transport.ts';
import type { ChatCall, ModelTransport } from '../../src/transport.ts';
import { memorySource, ref, request } from '../../src/testing.ts';

const provider = (id: string, kind: Provider['kind'], region = 'eu-lab'): Provider => ({ ref: ref(id, 'provider'), kind, endpoint: `https://${id}.example.invalid/v1`, credential: null, regions: [region], retention: 'none', allowed: true, revision: 1 });
const model = (id: string, p: Provider, price: string, contextTokens: number): Model => ({
  ref: ref(id), provider: p.ref, providerModelId: id, providerRevision: 'v1', reproducibility: 'pinned', capabilities: ['text'], contextTokens,
  price: { currency: 'USD', inputPerMillion: price, outputPerMillion: price, observedAt: '2026-11-02T00:00:00Z' }, allowed: true,
});

/** Haiku (fast), Sonnet (strong), Giant (strong, largest window) in the cloud and a small local model. */
function autoState(rules: Partial<NonNullable<RoutingPolicy['rules']>> = {}, mode: RoutingPolicy['mode'] = 'automatic'): RouterState {
  const cloud = provider('cloud', 'hosted');
  const local = provider('local', 'local');
  const models = [model('haiku', cloud, '1', 200_000), model('sonnet', cloud, '3', 200_000), model('giant', cloud, '5', 1_000_000), model('tiny', local, '0', 8_000)];
  const policy: RoutingPolicy = {
    ref: ref('policy', 'routing-policy'), mode, automaticEnabled: mode === 'automatic', allowedModels: models.map(m => m.ref), allowedDeciders: [], regions: ['eu-lab'], retention: 'none',
    externalContextAllowed: true, decider: null, minimumConfidence: 0.8, fallback: 'local_rules', decisionTimeoutMillis: 250, budgetUsd: '10',
    rules: { pinnedByMode: mode === 'fixed' ? { ask: 'sonnet', explain: 'sonnet', act: 'sonnet' } : {}, modelTiers: { haiku: 'fast', sonnet: 'strong', giant: 'strong', tiny: 'fast' }, ...rules },
  };
  return { principal: { tenantId: 'tenant-lab', workspaceId: 'workspace-lab' }, authorized: true, expiresAt: Date.now() + 60_000, offline: false, policy, providers: [cloud, local], models, accessible: new Set(models.map(m => m.ref.id)) };
}
const first = (state: RouterState, changes: Parameters<typeof request>[0] = {}, excluded: string[] = []) => choose(state, request({ ...changes }), excluded).selected.ref.id;
const order = (state: RouterState, changes: Parameters<typeof request>[0] = {}) => choose(state, request({ ...changes })).list.map(m => m.ref.id);

test('Auto: Each task type falls at the default table level (balanced)', () => {
  const state = autoState();
  const expected: Record<TaskType, string> = { chat: 'tiny', explain: 'tiny', describe: 'tiny', sql_simple: 'tiny', internal: 'tiny', sql_complex: 'sonnet', sql_fix: 'sonnet', act: 'sonnet', long_context: 'giant' };
  for (const type of taskTypes) {
    // To see the choice between cloud, the data goes as public and without external context: the site ('tiny', price 0) only enters because it is the cheapest of the fast level.
    assert.equal(first(state, { task: type }), expected[type], type);
  }
  // No type (doubt): strong.
  assert.equal(first(state), 'sonnet');
});

test('Auto: the preferred level models come first and the rest becomes reserve (fallbackOrder, then the cheapest)', () => {
  assert.deepEqual(order(autoState(), { task: 'chat' }), ['tiny', 'haiku', 'sonnet', 'giant']);
  assert.deepEqual(order(autoState(), { task: 'sql_complex' }), ['sonnet', 'giant', 'tiny', 'haiku']);
  assert.deepEqual(order(autoState({ fallbackOrder: ['giant', 'haiku'] }), { task: 'chat' }), ['tiny', 'haiku', 'giant', 'sonnet']);
  assert.deepEqual(order(autoState({ fallbackOrder: ['tiny', 'haiku', 'giant'] }), { task: 'sql_fix' }), ['sonnet', 'giant', 'tiny', 'haiku']);
});

test('Auto: Cost range adjusts table (low, balanced, high)', () => {
  const cases: Array<[string, TaskType, string]> = [
    ['low', 'sql_complex', 'tiny'], ['low', 'sql_fix', 'tiny'], ['low', 'act', 'sonnet'], ['low', 'chat', 'tiny'], ['low', 'long_context', 'giant'],
    ['balanced', 'chat', 'tiny'], ['balanced', 'sql_complex', 'sonnet'],
    ['high', 'chat', 'sonnet'], ['high', 'describe', 'sonnet'], ['high', 'sql_simple', 'sonnet'], ['high', 'internal', 'tiny'], ['high', 'long_context', 'giant'],
  ];
  for (const [costTier, task, expected] of cases) assert.equal(first(autoState(), { task, costTier: costTier as 'low' }), expected, `${costTier}/${task}`);
  // The standard track comes from politics; the request sends over it.
  assert.equal(first(autoState({ costTier: 'high' }), { task: 'chat' }), 'sonnet');
  assert.equal(first(autoState({ costTier: 'high' }), { task: 'chat', costTier: 'low' }), 'tiny');
  // The policy task table is worth it.
  assert.equal(first(autoState({ taskTiers: { chat: 'strong' } }), { task: 'chat' }), 'sonnet');
});

test('Auto: without modelTiers, the level comes out of the price (the cheapest is fast, the most expensive is strong)', () => {
  const state = autoState();
  delete state.policy.rules!.modelTiers;
  state.models = state.models.filter(m => ['haiku', 'sonnet'].includes(m.ref.id));
  state.policy.allowedModels = state.models.map(m => m.ref);
  assert.equal(first(state, { task: 'chat' }), 'haiku');
  assert.equal(first(state, { task: 'sql_complex' }), 'sonnet');
});

test('Auto: Up level sends the step to the fort, and only it', () => {
  const state = autoState();
  assert.equal(first(state, { task: 'chat' }), 'tiny');
  const choice = choose(state, request({ task: 'chat', escalate: true }));
  assert.equal(choice.selected.ref.id, 'sonnet');
  assert.equal(choice.decision.trace?.escalated, true);
  assert.equal(choice.decision.trace?.tier, 'strong');
});

test('Auto: stability. Same level keeps the model; changed level, exchange; big context never changes; the choice of the person goes ahead', () => {
  const state = autoState();
  // Previous step was in the "giant". Same preferred level: stays in it, even though it is the most expensive.
  assert.equal(first(state, { task: 'sql_complex', sticky: 'giant', stickyTier: 'strong' }), 'giant');
  // Level's changed to fast: switch.
  assert.equal(first(state, { task: 'chat', sticky: 'giant', stickyTier: 'strong' }), 'tiny');
  // Big context: does not exchange, even with the different level.
  assert.equal(first(state, { task: 'chat', sticky: 'giant', stickyTier: 'strong', stickyForce: true }), 'giant');
  // Among questions: the last model of the same type is valid if it is still among those of the preferred level; otherwise it is ignored.
  assert.equal(first(state, { task: 'sql_complex', sticky: 'giant' }), 'giant');
  assert.equal(first(state, { task: 'chat', sticky: 'giant' }), 'tiny');
  // Model that is not candidate never enters for stability.
  assert.equal(first(state, { task: 'chat', sticky: 'inexistente', stickyForce: true }), 'tiny');
});

test('Auto: restricted data only goes to local model, whatever type, track or stability', () => {
  const state = autoState();
  for (const task of taskTypes) for (const costTier of ['low', 'balanced', 'high'] as const) {
    assert.deepEqual(order(state, { task, costTier, classification: 'restricted', sticky: 'giant', stickyForce: true, escalate: true }), ['tiny'], `${task}/${costTier}`);
  }
  // Policy without external context: request with local context as well.
  state.policy.externalContextAllowed = false;
  assert.deepEqual(order(state, { task: 'sql_complex', hasContext: true }), ['tiny']);
});

test('Auto: policy filters continue to apply (context window, permitted list, ACL)', () => {
  const state = autoState();
  // The question is not in Haiku: he leaves, even if it is the preferred level.
  assert.ok(!order(state, { task: 'chat', inputTokens: 300_000 }).includes('haiku'));
  assert.equal(first(state, { task: 'chat', inputTokens: 300_000 }), 'giant');
  state.accessible = new Set(['haiku', 'sonnet']);
  assert.deepEqual(order(state, { task: 'sql_complex' }), ['sonnet', 'haiku']);
});

test('Auto: The decision receipt brings routing, type, level, track and where the reservation fell from', () => {
  const state = autoState();
  const direct = choose(state, request({ task: 'explain', costTier: 'low' }));
  assert.deepEqual(direct.decision.trace, { routing: 'auto', taskType: 'explain', tier: 'fast', costTier: 'low' });
  assert.equal(direct.decision.reason, 'rules');
  const fallback = choose(state, request({ task: 'sql_complex' }), ['sonnet']);
  assert.equal(fallback.selected.ref.id, 'giant');
  assert.equal(fallback.decision.trace?.fallbackFrom, 'sonnet');
});

test('Fixed mode: the model fixed first and reserve is fallbackOrder; without it only the fixed', () => {
  assert.deepEqual(order(autoState({}, 'fixed')), ['sonnet']);
  const withReserve = autoState({ fallbackOrder: ['haiku', 'giant'] }, 'fixed');
  assert.deepEqual(order(withReserve), ['sonnet', 'haiku', 'giant']);
  assert.equal(choose(withReserve, request()).decision.trace?.routing, 'fixed');
  assert.equal(choose(withReserve, request()).decision.reason, 'fixed');
  // The reservation only has what the filters pass: restricted, no local model in the list, refusal.
  assert.throws(() => choose(withReserve, request({ classification: 'restricted' })));
});

/** False transport: `plan[modelo]` tells how each model responds. */
function fake(plan: Record<string, 'ok' | 429 | 503 | 'timeout'>): ModelTransport & { calls: string[] } {
  const calls: string[] = [];
  return {
    adapter: 'cloud', calls,
    adapterFor: () => 'cloud', supports: () => ({ tools: false, streaming: false, structuredOutput: false }) as ReturnType<ModelTransport['supports']>, checkEndpoint: () => {},
    async send(call: ChatCall) {
      calls.push(call.model);
      const how = plan[call.model] ?? 'ok';
      if (how === 'timeout') throw new TransportError('timeout');
      if (how !== 'ok') throw new TransportError('status', how);
      return { text: `resposta de ${call.model}`, inputTokens: 1000, outputTokens: 500, finishReason: 'stop' };
    },
  };
}

test('Reserve always connected: 429, 5xx and time spent pass to the next candidate; the charge is from the model that responded', async () => {
  for (const [failure, label] of [[429, '429'], [503, '5xx'], ['timeout', 'tempo']] as const) {
    const state = autoState();
    state.policy.externalContextAllowed = true;
    const transport = fake({ sonnet: failure });
    const engine = createEngine({ transports: { hosted: transport, local: fake({}) } });
    const source = memorySource(() => state);
    const outcome = await engine.invoke(source, { route: request({ task: 'sql_complex', outputTokens: 100 }), messages: [{ role: 'user', content: 'oi' }], maxOutputTokens: 100 });
    assert.deepEqual(transport.calls, ['sonnet', 'giant'], label);
    assert.equal(outcome.model.ref.id, 'giant', label);
    assert.equal(outcome.decision.trace?.fallbackFrom, 'sonnet', label);
    // 1000 inlet + 500 outlet in the price of GIGANTE (5 per million each): 0.0075.
    assert.equal(outcome.usage.costUsd, '0.0075', label);
    assert.equal(outcome.attempts.length, 2, label);
  }
});

test('Reserve in fixed mode: fixed failure and administrator reserve responds; without reservation, exhausts', async () => {
  const withReserve = autoState({ fallbackOrder: ['haiku'] }, 'fixed');
  const transport = fake({ sonnet: 503 });
  const outcome = await createEngine({ transports: { hosted: transport } }).invoke(memorySource(() => withReserve), { route: request({ outputTokens: 100 }), messages: [{ role: 'user', content: 'oi' }], maxOutputTokens: 100 });
  assert.equal(outcome.model.ref.id, 'haiku');
  assert.deepEqual(transport.calls, ['sonnet', 'haiku']);
  const alone = autoState({}, 'fixed');
  await assert.rejects(createEngine({ transports: { hosted: fake({ sonnet: 503 }) } }).invoke(memorySource(() => alone), { route: request({ outputTokens: 100 }), messages: [{ role: 'user', content: 'oi' }], maxOutputTokens: 100 }), { code: 'attempts_exhausted' });
});

test('Delegated tariff only participates with explicit fixed choice; accounts for tokens without inventing cost', () => {
  const state = autoState({}, 'fixed');
  const selected = state.models.find(m => m.ref.id === 'sonnet')!;
  selected.price = {billing:'provider_managed', currency:'USD', inputPerMillion:null, outputPerMillion:null, observedAt:new Date().toISOString()};
  assert.throws(() => first(state));
  state.policy.rules!.providerManagedModel = selected.ref.id;
  assert.equal(first(state), selected.ref.id);
  assert.deepEqual(usageOf(selected, {inputTokens:10, outputTokens:3}), {inputTokens:10, outputTokens:3, costKind:'not_measured', costUsd:null});
  state.policy.mode = 'automatic';
  state.policy.automaticEnabled = true;
  assert.ok(!order(state).includes(selected.ref.id));
});
