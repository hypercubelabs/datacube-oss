// The script of the race in runner (adapters/models/llama-local/prova) against a fake server that speaks chat completions: confers the
// logic of the proof (choose by rules, informed tokens, Act only as proposal, report without text) without the model, That doesn't run on PC.
// with the llama-server and the weights fixed, is the job `modelo-local` of the workflow roteador-ia.yml.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canary, chatReply, reply } from '../../src/testing.ts';

const prova = new URL('../../../../../adapters/models/llama-local/prova/prova.mjs', import.meta.url).href;
const lock = JSON.parse(readFileSync(new URL('../../../../../adapters/models/llama-local/runtime-lock.json', import.meta.url), 'utf8'));

test('the test of the local model wheel Ask, Explain and Act by the adapter and the report does not take the text of the answers', async () => {
  const { runProof } = await import(prova);
  const texts = ['Quatro.', 'Porque uma alteração aprovada evita efeitos indevidos.', 'Proposta: renomear a tabela de teste.'];
  let next = 0;
  const server = await canary((_payload, res) => reply(res, chatReply(texts[next++ % 3], { prompt_tokens: 40 + next, completion_tokens: 5 + next })));
  try {
    const report = await runProof({ port: server.port, stop() {} });
    assert.equal(report.cases.length, 3);
    assert.deepEqual(report.cases.map((c: { mode: string }) => c.mode), ['ask', 'explain', 'act']);
    assert.deepEqual(report.cases.map((c: { state: string }) => c.state), ['answer', 'answer', 'preview_requires_human_approval']);
    assert.equal(report.effects, 0);
    assert.equal(report.externalCalls, 0);
    assert.equal(report.productRuntimeCertified, false);
    assert.equal(report.portugueseQualityMeasured, false);
    for (const item of report.cases) {
      assert.match(item.outputSha256, /^[a-f0-9]{64}$/);
      assert.ok(item.inputTokens > 0 && item.outputTokens > 0 && item.latencyMillis >= 0);
    }
    const everything = JSON.stringify(report);
    for (const text of texts) assert.ok(!everything.includes(text), 'the text of the answer does not come out in the report');
    // The server received the script template and prompt, with the seed and temperature fixed.
    const sent = JSON.parse(server.observed.lastBody);
    assert.equal(sent.model, lock.localModel.file);
    assert.equal(sent.seed, 42);
    assert.equal(sent.temperature, 0);
    assert.equal(server.observed.calls, 3);
  } finally { await server.close(); }
});

test('server that does not inform the use fails proof: unmeasured tokens do not pass as measured', async () => {
  const { runProof } = await import(prova);
  const server = await canary((_payload, res) => reply(res, chatReply('Quatro.', null)));
  try {
    await assert.rejects(runProof({ port: server.port, stop() {} }), /sem tokens de entrada informados/);
  } finally { await server.close(); }
});

test('the pins of the local model are the ones of the F0 (DAT-22) test: same digests, nothing new', () => {
  assert.equal(lock.localModel.sha256, '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db');
  assert.equal(lock.localModel.bytes, 491400032);
  assert.equal(lock.localModel.revision, '9217f5db79a29953eb74d5343926648285ec7e67');
  assert.equal(lock.localRuntime.sha256, 'cf07c1c112d709bd67e522017471de57ed0ec8bea031d732c5422351c07f65ac');
  assert.equal(lock.localRuntime.bytes, 17851611);
  assert.equal(lock.localRuntime.release, 'b11669');
  assert.equal(lock.localRuntime.binary, 'llama-server');
  for (const item of [lock.localModel, lock.localRuntime]) assert.ok(item.url.startsWith('https://'));
});
