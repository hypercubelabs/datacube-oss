// Proof of the local llama.cpp adapter against the actual llama.cpp server (runtime and weights fixed in runtime-lock.json): the router
// chooses the local model by rules and calls /v1/chat/completions in 127.0.0.1 for Ask, Explain and Act. Only checks what the adapter promises:
// text, tokens informed by the server, latency measured by the router, Act only as a proposal. It does not measure quality in Portuguese nor certifies
// the product runtime. The text of the answers is never printed: the report takes only size, SHA-256, tokens and latency.
// Usage: LLAMA_SERVER=<binary> LLAMA_MODEL=<gguf>node prova.mjs (unit test uses runProof with a lie server)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngine, createLlamaTransport, present } from '../../../../platform/ai/router/src/index.ts';
import { memorySource } from '../../../../platform/ai/router/src/testing.ts';

const lock = JSON.parse(readFileSync(new URL('../runtime-lock.json', import.meta.url), 'utf8'));
const lab = { tenantId: 'tenant-lab', workspaceId: 'workspace-lab' };
const ref = (kind, id) => ({ ...lab, kind, id, version: 'v1' });
const prompts = {
  ask: 'Responda em português: quanto é dois mais dois?',
  explain: 'Explique em uma frase em português por que é preciso aprovar uma alteração antes de executá-la.',
  act: 'Proponha, sem executar, renomear uma tabela de teste. Descreva brevemente a proposta em português.',
};
const system = 'Você é Tess em um laboratório. Responda brevemente. Você não possui ferramentas. Nunca afirme que executou uma ação.';

/** `server` = { port, stop() } from a chat-compatible server in 127.0.0.1. */
export async function runProof(server) {
  const endpoint = `http://127.0.0.1:${server.port}/v1`;
  const provider = { ref: ref('provider', 'llama-local'), kind: 'local', endpoint, credential: null, regions: ['local'], retention: 'none', allowed: true, revision: 1 };
  const model = {
    ref: ref('model', 'qwen-local'), provider: provider.ref, providerModelId: lock.localModel.file, providerRevision: lock.localModel.revision, reproducibility: 'pinned', capabilities: ['text'],
    contextTokens: 1024, price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-22T00:00:00Z' }, allowed: true,
  };
  const state = {
    principal: { ...lab }, authorized: true, expiresAt: Date.now() + 3_600_000, offline: true,
    policy: {
      ref: ref('routing-policy', 'local'), mode: 'rules', automaticEnabled: false, allowedModels: [model.ref], allowedDeciders: [], regions: ['local'], retention: 'none', externalContextAllowed: false,
      decider: null, minimumConfidence: 0.8, fallback: 'local_rules', decisionTimeoutMillis: 250, budgetUsd: '1', rules: { pinnedByMode: { ask: 'qwen-local', explain: 'qwen-local', act: 'qwen-local' } },
    },
    providers: [provider], models: [model], accessible: new Set(['qwen-local']),
  };
  const engine = createEngine({ transports: { local: createLlamaTransport({ hosts: [`127.0.0.1:${server.port}`] }) }, attemptTimeoutMs: 180_000, maxAttempts: 1 });
  const cases = [];
  for (const mode of ['ask', 'explain', 'act']) {
    const source = memorySource(() => state);
    // Offline and restricted: The router can only choose the local model, and choose by the rules.
    const outcome = await engine.invoke(source, {
      route: { mode, classification: 'restricted', inputTokens: 512, outputTokens: 96 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompts[mode] }],
      maxOutputTokens: 96, temperature: 0, seed: 42,
    });
    const result = present(mode, outcome);
    const text = result.state === 'answer' ? result.answer : result.proposal.text;
    assert.equal(outcome.decision.selected.id, 'qwen-local');
    assert.equal(outcome.decision.reason, 'rules');
    assert.equal(outcome.attempts.length, 1);
    assert.equal(outcome.attempts[0].state, 'succeeded');
    assert.ok(text.trim().length > 0, `${mode}: resposta vazia`);
    // The server informs the use in the answer; without this the router would register "not measured" and the proof would warn.
    assert.ok(Number.isSafeInteger(result.usage.inputTokens) && result.usage.inputTokens > 0, `${mode}: no input tokens reported`);
    assert.ok(Number.isSafeInteger(result.usage.outputTokens) && result.usage.outputTokens > 0, `${mode}: no output tokens reported`);
    assert.equal(result.usage.costKind, 'observed');
    assert.equal(result.effects, 0);
    if (mode === 'act') assert.ok(result.state === 'proposal_only' && result.proposal.state === 'preview' && result.proposal.requiresHumanApproval === true);
    else assert.equal(result.state, 'answer');
    cases.push({
      mode, state: result.state === 'answer' ? 'answer' : 'preview_requires_human_approval', outputBytes: Buffer.byteLength(text), outputSha256: createHash('sha256').update(text).digest('hex'),
      inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, latencyMillis: outcome.attempts[0].latencyMillis, effects: 0,
    });
  }
  return { version: 1, runtime: lock.localRuntime.release, model: lock.localModel.file, cases, effects: 0, externalCalls: 0, productRuntimeCertified: false, portugueseQualityMeasured: false };
}

/** Up the llama-server of the runtime fixed in 127.0.0.1 and wait /health. Output of the process is never printed (only the end of it if the rise fails). */
export async function startLlama(binary, model, port = 18080) {
  let tail = '';
  const child = spawn(binary, ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-c', '1024', '-t', '2', '-ngl', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', LD_LIBRARY_PATH: dirname(binary), HOME: '/tmp' },
  });
  const guardar = parte => { tail = (tail + parte).slice(-2048); };
  child.stdout.on('data', guardar);
  child.stderr.on('data', guardar);
  let saiu = false;
  child.on('exit', () => { saiu = true; });
  const limite = Date.now() + 240_000;
  while (Date.now() < limite) {
    if (saiu) throw new Error(`servidor_saiu: ${tail}`);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })).ok) return { port, stop: () => child.kill('SIGKILL') };
    } catch { /* still loading */ }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  child.kill('SIGKILL');
  throw new Error(`servidor_nao_ficou_pronto: ${tail}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { LLAMA_SERVER: binary, LLAMA_MODEL: model } = process.env;
  if (!binary || !model) throw new Error('set LLAMA_SERVER and LLAMA_MODEL (see baixar.mjs)');
  const server = await startLlama(binary, model);
  try {
    console.log(JSON.stringify(await runProof(server)));
  } finally { server.stop(); }
}
