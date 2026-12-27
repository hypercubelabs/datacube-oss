// ADR-27: Job type classifier (pure function) and step routing record.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { InvokeResult } from '@datacube/ai-router';
import { classifyTask } from '../../src/task-type.ts';
import type { TaskSignals } from '../../src/task-type.ts';
import { createRouting, priorFrom, stickyContextTokens } from '../../src/routing.ts';

const signals = (changes: Partial<TaskSignals> = {}): TaskSignals => ({ mode: 'ask', stage: 'question', sources: 0, promptChars: 40, contextChars: 2000, prompt: 'Olá, tudo bem?', ...changes });

test('classifier: each surface that already says the type', () => {
  assert.equal(classifyTask(signals({ operation: 'sql.generate', prompt: 'vendas por mês', sources: 1 })), 'sql_simple');
  assert.equal(classifyTask(signals({ operation: 'sql.generate', prompt: 'vendas por mês', sources: 3 })), 'sql_complex');
  assert.equal(classifyTask(signals({ operation: 'sql.generate', prompt: 'cruze pedidos com clientes (join) e compare a coorte', sources: 1 })), 'sql_complex');
  assert.equal(classifyTask(signals({ operation: 'sql.generate', promptChars: 900, sources: 1 })), 'sql_complex');
  assert.equal(classifyTask(signals({ operation: 'sql.fix' })), 'sql_fix');
  assert.equal(classifyTask(signals({ operation: 'sql.explain', mode: 'explain' })), 'explain');
  assert.equal(classifyTask(signals({ operation: 'catalog.describe' })), 'describe');
  assert.equal(classifyTask(signals({ operation: 'automation.describe' })), 'describe');
  assert.equal(classifyTask(signals({ operation: 'catalog.ask' })), 'chat');
  assert.equal(classifyTask(signals({ operation: 'notebook.generate' })), 'sql_complex');
  assert.equal(classifyTask(signals({ operation: 'dashboard.widget', sources: 1 })), 'sql_simple');
  assert.equal(classifyTask(signals({ operation: 'dashboard.widget', sources: 4 })), 'sql_complex');
});

test('classifier: mode, words of action in Portuguese and English, data question and conversation', () => {
  assert.equal(classifyTask(signals({ mode: 'act' })), 'act');
  assert.equal(classifyTask(signals({ mode: 'explain' })), 'explain');
  for (const prompt of ['Crie um alerta quando as vendas caírem', 'agende o job para as 6h', 'Proponha um dashboard', 'create a pipeline', 'schedule it for Monday', 'propose a fix']) assert.equal(classifyTask(signals({ prompt })), 'act', prompt);
  assert.equal(classifyTask(signals({ prompt: 'Quantos pedidos tivemos por mês?', sources: 1 })), 'sql_simple');
  assert.equal(classifyTask(signals({ prompt: 'How many orders per month?', sources: 4 })), 'sql_complex');
  assert.equal(classifyTask(signals({ prompt: 'Bom dia! O que você consegue fazer?' })), 'chat');
});

test('classifier: loop step, large context and internal tasks', () => {
  assert.equal(classifyTask(signals({ stage: 'sql', sources: 1 })), 'sql_simple');
  assert.equal(classifyTask(signals({ stage: 'sql', sources: 5 })), 'sql_complex');
  assert.equal(classifyTask(signals({ stage: 'read_result' })), 'explain');
  assert.equal(classifyTask(signals({ stage: 'repair' })), 'sql_fix');
  assert.equal(classifyTask(signals({ stage: 'propose', mode: 'act' })), 'act');
  assert.equal(classifyTask(signals({ stage: 'final' })), 'explain');
  assert.equal(classifyTask(signals({ stage: 'final', mode: 'act' })), 'act');
  // Title, conversation summary and memory extraction.
  assert.equal(classifyTask(signals({ stage: 'memory' })), 'internal');
  assert.equal(classifyTask(signals({ stage: 'summary', contextChars: 500_000 })), 'internal');
  // Context above ~24 thousand tokens asks for the largest window, at any step that is not internal.
  assert.equal(classifyTask(signals({ contextChars: 120_000 })), 'long_context');
  assert.equal(classifyTask(signals({ stage: 'read_result', contextChars: 120_000 })), 'long_context');
  assert.equal(classifyTask(signals({ operation: 'sql.fix', contextChars: 120_000 })), 'long_context');
});

test('classifier: short question follows the type of previous answer', () => {
  assert.equal(classifyTask(signals({ prompt: 'e por região?', promptChars: 13, previous: 'sql_complex' })), 'sql_complex');
  assert.equal(classifyTask(signals({ prompt: 'e por região?', promptChars: 13, previous: 'sql_fix' })), 'sql_complex');
  assert.equal(classifyTask(signals({ prompt: 'e por região?', promptChars: 13, previous: 'chat' })), 'chat');
  assert.equal(classifyTask(signals({ prompt: 'obrigado', promptChars: 8, previous: 'act' })), 'act');
});

const result = (model: string, tier: 'fast' | 'strong' | null, costUsd: string | null, taskType = 'chat'): InvokeResult => ({
  invocationId: `inv-${model}-${Math.random().toString(16).slice(2, 6)}`,
  decision: { trace: { routing: 'auto', taskType, tier, costTier: 'balanced' } },
  usage: { costUsd }, answeredBy: { id: model, providerModelId: `claude-${model}` },
}) as unknown as InvokeResult;

test('registration: model and reason per step, and the abstract (steps per model and cost)', () => {
  const routing = createRouting(undefined);
  assert.equal(routing.view(), undefined);
  routing.record('question', result('haiku', 'fast', '0.001'));
  routing.record('sql', result('sonnet', 'strong', '0.02'));
  routing.record('read_result', result('haiku', 'fast', '0.003'));
  routing.record('final', result('haiku', 'fast', null));
  const view = routing.view()!.routing;
  assert.equal(view.steps.length, 4);
  assert.deepEqual(view.steps.map(s => [s.index, s.stage, s.model]), [[1, 'question', 'haiku'], [2, 'sql', 'sonnet'], [3, 'read_result', 'haiku'], [4, 'final', 'haiku']]);
  assert.equal(view.steps[0]!.trace.routing, 'auto');
  assert.equal(view.summary.steps, 4);
  assert.equal(view.summary.costUsd, '0.024');
  assert.deepEqual(view.summary.models, [{ model: 'haiku', providerModel: 'claude-haiku', steps: 3, costUsd: '0.004' }, { model: 'sonnet', providerModel: 'claude-sonnet', steps: 1, costUsd: '0.02' }]);
});

test('stability: within run only changes when the level changes; big context never changes; fast step failure rises level once', () => {
  const routing = createRouting(undefined);
  // Step one: no history, no stickyness.
  assert.deepEqual(routing.hint('chat', 1000), { type: 'chat' });
  routing.record('question', result('haiku', 'fast', '0'));
  assert.deepEqual(routing.hint('explain', 1000), { type: 'explain', sticky: 'haiku', stickyTier: 'fast' });
  assert.deepEqual(routing.hint('sql_complex', 1000), { type: 'sql_complex', sticky: 'haiku', stickyTier: 'fast' });
  assert.deepEqual(routing.hint('sql_complex', stickyContextTokens + 1), { type: 'sql_complex', sticky: 'haiku', stickyTier: 'fast', stickyForce: true });
  // Going up level is worth once, and only if the previous step was fast.
  routing.escalate();
  assert.equal(routing.hint('chat', 1000).escalate, true);
  assert.equal(routing.hint('chat', 1000).escalate, undefined);
  routing.record('final', result('sonnet', 'strong', '0.01'));
  routing.escalate();
  assert.equal(routing.hint('chat', 1000).escalate, undefined, 'the previous step was already strong');
  // Person's choice: go ahead and don't change.
  routing.setPerson('opus');
  assert.deepEqual(routing.hint('chat', 1000), { type: 'chat', sticky: 'opus', stickyForce: true });
});

test('stability between questions: the last model used for the same type, read from previous receipts; and the resumption point', () => {
  const step = (model: string, type: string, stage = 'question') => ({ index: 1, stage, model, providerModel: model, invocation: 'i', trace: { routing: 'auto', taskType: type, tier: 'fast', costTier: 'balanced' }, costUsd: null }) as never;
  const prior = priorFrom([{ steps: [step('sonnet', 'sql_complex')] }, { steps: [step('haiku', 'chat'), step('sonnet', 'sql_complex', 'sql')] }, { steps: null }]);
  assert.equal(prior.previous, 'sql_complex');
  assert.deepEqual(prior.byType, { sql_complex: 'sonnet', chat: 'haiku' });
  const routing = createRouting(undefined);
  routing.setPrior(prior);
  assert.equal(routing.previous, 'sql_complex');
  assert.deepEqual(routing.hint('chat', 1000), { type: 'chat', sticky: 'haiku' });
  assert.deepEqual(routing.hint('describe', 1000), { type: 'describe' });
  // Resuming: the snapshot guard steps, last model, step and request to rise level.
  routing.record('question', result('haiku', 'fast', '0.001'));
  routing.stage = 'repair';
  routing.escalate();
  const restored = createRouting(JSON.parse(JSON.stringify(routing.snapshot())));
  assert.equal(restored.stage, 'repair');
  assert.equal(restored.view()!.routing.steps.length, 1);
  assert.equal(restored.hint('sql_fix', 1000).escalate, true);
});
