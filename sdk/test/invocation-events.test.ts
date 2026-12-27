// DAT-174: watchInvocation (SSE with id/event, Last-Event-ID, non-duplicate reconnection) and the waiter that uses the watch with backup polling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceClient } from '../src/index.ts';
import { readSseEvents, readSse } from '../src/sse.ts';
import { startFakeServer, json, problem, TOKEN } from './fake-server.ts';

const client = (host: string) => new WorkspaceClient({ host, token: TOKEN, env: {}, retry: { maxRetries: 0, baseDelayMs: 1 } });
const frame = (seq: number, kind: string) => `id: ${seq}\nevent: ${kind}\ndata: ${JSON.stringify({ seq, kind, attempt: 1, payload: {}, at: '2030-01-01T00:00:00Z' })}\n\n`;
const sse = (res: import('node:http').ServerResponse, ...parts: string[]) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const part of parts) res.write(part); };
const receipt = (state: string) => ({ ref: { tenantId: 't', workspaceId: 'w', kind: 'agent-invocation', id: 'inv-1', version: 'r1' }, state });
const watchOptions = { baseDelayMs: 1, maxDelayMs: 2 };
const stream = (text: string) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });

test('readSseEvents returns id and event; readSse continues returning only date', async () => {
  const text = ': oi\n\nid: 5\nevent: step_started\ndata: {"a":1}\n\ndata: {"b":2}\n\n';
  const events = [];
  for await (const item of readSseEvents(stream(text), new AbortController().signal)) events.push(item);
  assert.deepEqual(events, [{ id: '5', event: 'step_started', data: { a: 1 } }, { id: undefined, event: undefined, data: { b: 2 } }]);
  const data = [];
  for await (const item of readSse(stream(text), new AbortController().signal)) data.push(item);
  assert.deepEqual(data, [{ a: 1 }, { b: 2 }]);
});

test('watchInvocation: events in order, deltas without id, to no end; reconect of last seq without repeating', async () => {
  const server = await startFakeServer((req, res, count) => {
    if (count === 1) { sse(res, frame(1, 'queued'), frame(2, 'started'), 'event: delta\ndata: {"attempt":1,"text":"Olá"}\n\n'); setTimeout(() => res.destroy(), 20); return; }
    sse(res, frame(2, 'started'), frame(3, 'model_completed'), frame(4, 'succeeded'), 'event: end\ndata: {"reason":"succeeded"}\n\n'); res.end();
  });
  try {
    const seen = [];
    for await (const item of client(server.url).tess.watchInvocation('inv-1', watchOptions)) seen.push([item.event, item.id ?? null]);
    assert.deepEqual(seen, [['queued', 1], ['started', 2], ['delta', null], ['model_completed', 3], ['succeeded', 4], ['end', null]]);
    assert.equal(server.seen.length, 2);
    assert.equal(server.seen[0]!.headers['last-event-id'], undefined);
    assert.equal(server.seen[1]!.headers['last-event-id'], '2');
    assert.equal(server.seen[0]!.method, 'GET');
    assert.equal(server.seen[0]!.url, '/v1/agent-invocations/inv-1/events');
    assert.equal(server.seen[0]!.headers.authorization, `Bearer ${TOKEN}`);
  } finally { await server.close(); }
});

test('watchInvocation: server refusal (404) does not reconnect; no network after 3 crashes launches; lastEventId initial goes to header', async () => {
  const refused = await startFakeServer((_req, res) => json(res, 404, problem(404, 'not_found')));
  try {
    await assert.rejects(async () => { for await (const _ of client(refused.url).tess.watchInvocation('inv-1', watchOptions)) void _; }, /not_found|404|not found/i);
    assert.equal(refused.seen.length, 1);
  } finally { await refused.close(); }
  const dropping = await startFakeServer((_req, res) => { sse(res); setTimeout(() => res.destroy(), 5); });
  try {
    await assert.rejects(async () => { for await (const _ of client(dropping.url).tess.watchInvocation('inv-1', { ...watchOptions, lastEventId: '7' })) void _; });
    assert.equal(dropping.seen.length, 4, 'the first connection plus 3 reconnections');
    assert.equal(dropping.seen[0]!.headers['last-event-id'], '7');
  } finally { await dropping.close(); }
  await assert.rejects(async () => { for await (const _ of client('http://127.0.0.1:1').tess.watchInvocation('inv-1', { lastEventId: 'x' })) void _; }, /lastEventId/);
});

test('invocationWaiter: Uses events to wake up the receipt readout and ends in the final state', async () => {
  const server = await startFakeServer((req, res) => {
    if (req.url.endsWith('/events')) { sse(res, frame(1, 'queued'), frame(2, 'started')); setTimeout(() => { res.write(frame(3, 'succeeded')); res.write('event: end\ndata: {}\n\n'); res.end(); }, 30); return; }
    json(res, 200, receipt(server.seen.filter(s => !s.url.endsWith('/events')).length >= 3 ? 'succeeded' : 'running'));
  });
  try {
    const waiter = client(server.url).tess.invocationWaiter(receipt('queued') as never);
    const final = await waiter.wait({ timeoutMs: 5000, intervalMs: 20 });
    assert.equal(final.state, 'succeeded');
    assert.ok(server.seen.some(s => s.url.endsWith('/events')));
  } finally { await server.close(); }
});

test('invocationWaiter: with the stream out of the air falls to the reserve polling of the same receipt', async () => {
  let polls = 0;
  const server = await startFakeServer((req, res) => {
    if (req.url.endsWith('/events')) return json(res, 404, problem(404, 'not_found'));
    polls++;
    json(res, 200, receipt(polls >= 3 ? 'failed' : 'running'));
  });
  try {
    const final = await client(server.url).tess.invocationWaiter(receipt('queued') as never).wait({ timeoutMs: 5000, intervalMs: 5 });
    assert.equal(final.state, 'failed');
    assert.equal(polls, 3);
  } finally { await server.close(); }
});
