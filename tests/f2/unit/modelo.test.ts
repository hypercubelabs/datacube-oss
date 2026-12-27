// The synthetic model of the gate (compose/gate/modelo-sintetico.mjs) follows the script, cites the sources of the context and tells what it receives.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { modelControl } from '../support/model.ts';

let child: ChildProcess;
const script = fileURLToPath(new URL('../../../distribution/compose/gate/modelo-sintetico.mjs', import.meta.url));
before(async () => {
  process.env.F2_MODEL_CONTROL = 'http://127.0.0.1:8080';
  child = spawn(process.execPath, [script], { stdio: 'ignore' });
  for (let i = 0; i < 50; i += 1) {
    try { await modelControl.observed(); return; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  throw new Error('the synthetic model did not climb on port 8080');
});
after(() => { child.kill(); });

const chat = async (content: string) => (await fetch('http://127.0.0.1:8080/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content }] }) })).json() as Promise<any>;

test('without script cites the sources of context, informs use of tokens and account calls and bytes', async () => {
  await modelControl.reset();
  const context = JSON.stringify([{ source: { citationId: 'c1' } }, { source: { citationId: 'c2' } }]);
  const reply = await chat(`Contexto ${context}`);
  assert.deepEqual(JSON.parse(reply.choices[0].message.content).citations, ['c1', 'c2']);
  assert.ok(reply.usage.prompt_tokens > 0);
  const seen = await modelControl.observed();
  assert.deepEqual([seen.calls, seen.bytes > 0], [1, true]);
});

test('the script is consumed in order and may omit the use ("not measured")', async () => {
  await modelControl.reset();
  await modelControl.script([{ toolCalls: [{ name: 'object', arguments: {} }] }, 'texto simples'], { omitUsage: true });
  const first = await chat('a');
  assert.equal(JSON.parse(first.choices[0].message.content).toolCalls[0].name, 'object');
  assert.equal(first.usage, undefined);
  assert.equal((await chat('b')).choices[0].message.content, 'texto simples');
});
