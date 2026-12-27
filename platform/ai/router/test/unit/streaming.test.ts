// Streaming of the two adapters (cloud and local llama.cpp): SSE incremental up to [DONE], use in the last piece, broken piece in the middle, abortion
// in the middle, response above the limit, silence between pieces and provider that ignores the stream and responds JSON.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { chatBody, createCloudTransport, createLlamaTransport, maxAnswerChars, SseParser, TransportError } from '../../src/index.ts';
import type { ChatCall, ModelTransport } from '../../src/index.ts';
import { defaultLookup, postJson } from '../../src/http.ts';
import { canary, chatReply, labEgress, reply } from '../../src/testing.ts';

const callTo = (endpoint: string): ChatCall => ({ endpoint, model: 'vendor/model-1', messages: [{ role: 'user', content: 'Olá' }], maxOutputTokens: 64, credential: null });
const chunk = (content: string, extra: Record<string, unknown> = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }], ...extra })}\n\n`;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const head = (res: ServerResponse) => res.writeHead(200, { 'content-type': 'text/event-stream' });
const hooks = (changes: { signal?: AbortSignal; onDelta?: (text: string) => void } = {}) => ({ signal: changes.signal ?? new AbortController().signal, beforeSend: async () => {}, ...(changes.onDelta ? { onDelta: changes.onDelta } : {}) });
const adapters: Array<[string, (egress: ReturnType<typeof labEgress>) => ModelTransport]> = [
  ['nuvem', egress => createCloudTransport({ egress })],
  ['llama-local', egress => createLlamaTransport({ egress })],
];

for (const [name, make] of adapters) {
  test(`${name}: stream SSE delivers the deltas as they arrive, reads the use of the last piece and ends in [DONE]`, async () => {
    const server = await canary(async (_payload, res) => {
      head(res);
      res.write(chunk('Qua'));
      await sleep(60);
      res.write(chunk('tro'));
      await sleep(60);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 21, completion_tokens: 3 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
    try {
      const transport = make(labEgress([server.port]));
      const seen: Array<{ text: string; at: number }> = [];
      const began = Date.now();
      const result = await transport.send(callTo(server.endpoint), hooks({ onDelta: text => seen.push({ text, at: Date.now() - began }) }));
      assert.deepEqual(result, { text: 'Quatro', inputTokens: 21, outputTokens: 3, finishReason: 'stop' });
      assert.deepEqual(seen.map(item => item.text), ['Qua', 'tro']);
      assert.ok(seen[1]!.at - seen[0]!.at >= 40, 'the first delta arrives before the end of the answer');
      const body = JSON.parse(server.observed.lastBody);
      assert.equal(body.stream, true);
      assert.deepEqual(body.stream_options, { include_usage: true });
      assert.match(String(server.observed.lastHeaders.accept), /text\/event-stream/);
    } finally { await server.close(); }
  });

  test(`${name}: piece of SSE broken in the middle (including in the middle of a UTF-8 and CRLF character) is reassembled`, async () => {
    const server = await canary(async (_payload, res) => {
      head(res);
      const bytes = Buffer.from(`${chunk('olá ')}${chunk('ação')}data: [DONE]\n\n`.replace(/\n/g, '\r\n'), 'utf8');
      for (let at = 0; at < bytes.length; at += 7) { res.write(bytes.subarray(at, at + 7)); await sleep(2); }
      res.end();
    });
    try {
      const transport = make(labEgress([server.port]));
      const deltas: string[] = [];
      const result = await transport.send(callTo(server.endpoint), hooks({ onDelta: text => deltas.push(text) }));
      assert.equal(result.text, 'olá ação');
      assert.equal(deltas.join(''), 'olá ação');
      assert.equal(result.inputTokens, null);
    } finally { await server.close(); }
  });

  test(`${name}: Abortion in the middle of the stream breaks down connection and ends as aborted`, async () => {
    const server = await canary(async (_payload, res) => { head(res); res.write(chunk('parcial')); });
    try {
      const transport = make(labEgress([server.port]));
      const controller = new AbortController();
      const deltas: string[] = [];
      const pending = transport.send(callTo(server.endpoint), hooks({ signal: controller.signal, onDelta: text => { deltas.push(text); controller.abort(); } }));
      await assert.rejects(pending, (error: unknown) => error instanceof TransportError && error.kind === 'aborted');
      assert.deepEqual(deltas, ['parcial']);
    } finally { await server.close(); }
  });

  test(`${name}: response above the character ceiling is invalid answer`, async () => {
    const server = await canary(async (_payload, res) => {
      head(res);
      const big = 'a'.repeat(50_000);
      for (let i = 0; i < 5; i++) res.write(chunk(big));
      res.end('data: [DONE]\n\n');
    });
    try {
      const transport = make(labEgress([server.port]));
      assert.ok(maxAnswerChars < 250_000);
      await assert.rejects(transport.send(callTo(server.endpoint), hooks({ onDelta: () => {} })), (error: unknown) => error instanceof TransportError && error.kind === 'response');
    } finally { await server.close(); }
  });

  test(`${name}: provider that ignores the stream and responds JSON is accepted (a single delta)`, async () => {
    const server = await canary((_payload, res) => reply(res, chatReply('Quatro.', { prompt_tokens: 5, completion_tokens: 2 })));
    try {
      const transport = make(labEgress([server.port]));
      const deltas: string[] = [];
      const result = await transport.send(callTo(server.endpoint), hooks({ onDelta: text => deltas.push(text) }));
      assert.deepEqual(result, { text: 'Quatro.', inputTokens: 5, outputTokens: 2, finishReason: 'stop' });
      assert.deepEqual(deltas, ['Quatro.']);
    } finally { await server.close(); }
  });

  test(`${name}: stream cut before the end (without [DONE] or finish_reason) is invalid response`, async () => {
    const server = await canary(async (_payload, res) => { head(res); res.write(chunk('meio')); res.end(); });
    try {
      const transport = make(labEgress([server.port]));
      await assert.rejects(transport.send(callTo(server.endpoint), hooks({ onDelta: () => {} })), (error: unknown) => error instanceof TransportError && error.kind === 'response');
    } finally { await server.close(); }
  });

  test(`${name}: Without onDelta nothing changes (stream:false) and a delta consumer who launches does not drop the call`, async () => {
    const plain = await canary((_payload, res) => reply(res, chatReply('Quatro.')));
    const streaming = await canary(async (_payload, res) => { head(res); res.write(chunk('ok')); res.end('data: [DONE]\n\n'); });
    try {
      const transport = make(labEgress([plain.port, streaming.port]));
      await transport.send(callTo(plain.endpoint), hooks());
      assert.equal(JSON.parse(plain.observed.lastBody).stream, false);
      assert.equal(JSON.parse(plain.observed.lastBody).stream_options, undefined);
      const result = await transport.send(callTo(streaming.endpoint), hooks({ onDelta: () => { throw new Error('defective consumer'); } }));
      assert.equal(result.text, 'ok');
    } finally { await plain.close(); await streaming.close(); }
  });
}

test('silence between pieces above limit: timeout (connection is dropped)', async () => {
  const server = await canary(async (_payload, res) => { head(res); res.write(chunk('x')); });
  try {
    const sink = { event: () => {}, end: () => {}, idleTimeoutMs: 80 };
    await assert.rejects(
      postJson({ endpoint: server.endpoint, path: '/chat/completions', egress: labEgress([server.port]), body: '{}', headers: {}, signal: new AbortController().signal, beforeSend: async () => {}, lookup: defaultLookup, sse: sink }),
      (error: unknown) => error instanceof TransportError && error.kind === 'timeout',
    );
  } finally { await server.close(); }
});

test('SseParser: Comments, id/event ignored, multiple lines date joined, end event without blank line', () => {
  const events: string[] = [];
  const parser = new SseParser(data => events.push(data), 1024);
  parser.push(Buffer.from(': keepalive\n\nid: 7\nevent: x\ndata: a\ndata: b\n\ndata:c\n\ndata: ultimo'));
  parser.finish();
  assert.deepEqual(events, ['a\nb', 'c', 'ultimo']);
  assert.throws(() => new SseParser(() => {}, 10).push(Buffer.from('data: ' + 'z'.repeat(50) + '\n')), TransportError);
});

test('chatBody: stream:false by default; with stream asks for use at the end', () => {
  const body = JSON.parse(chatBody(callTo('http://127.0.0.1:1/v1')));
  assert.equal(body.stream, false);
  assert.equal(body.stream_options, undefined);
  assert.deepEqual(JSON.parse(chatBody(callTo('http://127.0.0.1:1/v1'), true)).stream_options, { include_usage: true });
});
