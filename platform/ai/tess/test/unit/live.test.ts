// DAT-174 T2: live text extractor and memory bus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveBus, createLiveText, liveKey } from '../../src/index.ts';
import type { LiveEvent } from '../../src/index.ts';

const feed = (raw: string, size: number): string => {
  const live = createLiveText();
  let out = '';
  for (let at = 0; at < raw.length; at += size) out += live.push(raw.slice(at, at + size));
  return out;
};

test('extractor: Only the answer field comes out, with undone JSON exhausts, in any piece size', () => {
  const raw = JSON.stringify({ answer: 'Olá, "mundo"\nlinha \ barra ação \u{1F600} fim', citations: ['c1'], title: 'T' });
  const expected = 'Olá, "mundo"\nlinha \ barra ação \u{1F600} fim';
  for (const size of [1, 2, 3, 5, 7, 1000]) assert.equal(feed(raw, size), expected, `${size} pieces`);
  // Answer after other fields, and within a code fence with text around.
  assert.equal(feed('Claro!\n```json\n{"citations":["a"],"title":"x","answer":"depois"}\n```', 4), 'depois');
});

test('extractor: singlecode split exhaust and substitute pair', () => {
  assert.equal(feed('{"answer":"a\u00e7\ud83d\ude00b"}', 1), 'aç\u{1F600}b');
});

test('extractor: tool call and partial arguments never come out', () => {
  const calls = JSON.stringify({ toolCalls: [{ name: 'run_sql', arguments: { query: 'select 1', answer: 'não é a resposta' } }] });
  for (const size of [1, 4, 1000]) assert.equal(feed(calls, size), '', `${size} pieces`);
  // `answer` nested in another field also does not count.
  assert.equal(feed('{"title":{"answer":"x"},"followUps":["answer"],"answer":"certo","citations":[]}', 3), 'certo');
  // toolCalls before the answer blocks what comes next.
  assert.equal(feed('{"toolCalls":[],"answer":"nao"}', 2), '');
  // Argument still incomplete (cut stream) does not emit anything.
  assert.equal(feed('{"toolCalls":[{"name":"run_sql","arguments":{"query":"sel', 5), '');
});

test('extractor: reset restarts and the 32000 character limit is worth', () => {
  const live = createLiveText();
  live.push('{"answer":"parcial');
  assert.equal(live.text(), 'parcial');
  live.reset();
  assert.equal(live.text(), '');
  assert.equal(live.push('{"answer":"novo"}'), 'novo');
  assert.equal(feed(JSON.stringify({ answer: 'a'.repeat(40_000), citations: [] }), 5000).length, 32_000);
});

test('bus: delivery deltas by invocation, guard the partial, ignores old attempt and discards at the end', () => {
  const bus = createLiveBus();
  const key = liveKey('t1', 'i1');
  const seen: LiveEvent[] = [];
  const off = bus.subscribe(key, event => seen.push(event));
  bus.subscribe(liveKey('t1', 'outra'), () => assert.fail('outra invocação não recebe'));
  bus.begin(key, 2);
  bus.push(key, 2, 'ab');
  bus.push(key, 2, 'cd');
  assert.deepEqual(bus.snapshot(key), { attempt: 2, text: 'abcd' });
  bus.push(key, 1, 'velho');
  assert.equal(bus.snapshot(key)!.text, 'abcd');
  bus.clear(key, 1);
  assert.ok(bus.snapshot(key), 'old attempt clear does not delete the current');
  bus.clear(key, 2);
  assert.equal(bus.snapshot(key), null);
  assert.deepEqual(seen.map(e => e.type), ['reset', 'delta', 'delta', 'clear']);
  off();
  bus.push(key, 3, 'x');
  assert.equal(seen.length, 4);
  // faulty listener doesn't knock out others
  const other: string[] = [];
  bus.subscribe(key, () => { throw new Error('x'); });
  bus.subscribe(key, event => other.push(event.type));
  bus.push(key, 3, 'y');
  assert.deepEqual(other, ['delta']);
});
