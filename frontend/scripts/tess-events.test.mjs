// DAT-174: Tess event client in SSE: parser, non-duplicate reconnection (Manual Last-Event-ID), ephemeral deltas and drop to polling.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readSseFrames, watchInvocation} from '../src/services/tess-events.js';

const encoder = new TextEncoder();
// Deliver the pieces one per reading and only then close (or drop the connection): controller.error() would discard what was still in line.
const streamOf = (pieces, {error = false} = {}) => {
  const queue = [...pieces];
  return new ReadableStream({
    pull(controller) {
      if (queue.length) { const piece = queue.shift(); controller.enqueue(typeof piece === 'string' ? encoder.encode(piece) : piece); return; }
      if (error) controller.error(new Error('connection has fallen')); else controller.close();
    },
  });
};
const frame = (seq, kind, extra = {}) => `id: ${seq}\nevent: ${kind}\ndata: ${JSON.stringify({seq, kind, attempt: 1, payload: {}, at: '2026-11-01T00:00:00Z', ...extra})}\n\n`;
const response = (pieces, {status = 200, error = false} = {}) => ({
  status, ok: status >= 200 && status < 300, headers: new Headers({'content-type': 'text/event-stream; charset=utf-8'}), body: streamOf(pieces, {error}),
});
const scripted = answers => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, headers: init.headers, credentials: init.credentials});
    const next = answers.shift();
    if (!next) throw new Error('no combined response');
    if (next instanceof Error) throw next;
    return next;
  };
  return {fetchImpl, calls};
};
const quick = {baseDelayMs: 1, maxDelayMs: 2};

test('SSE parser: Broken pieces, CRLF, comments, various lines date and id/event', async () => {
  const text = ': keep-alive\n\nid: 7\nevent: succeeded\ndata: {"a":\ndata: 1}\n\r\ndata: solto\r\n\r\n';
  const bytes = encoder.encode(text);
  const pieces = [];
  for (let at = 0; at < bytes.length; at += 3) pieces.push(bytes.subarray(at, at + 3));
  const frames = [];
  for await (const item of readSseFrames(streamOf(pieces))) frames.push(item);
  assert.deepEqual(frames, [{id: '7', event: 'succeeded', data: '{"a":\n1}'}, {id: null, event: 'message', data: 'solto'}]);
});

test('delivers durable events in order, live deltas and ends in the end; cookie of the same origin without Last-Event-ID the first time', async () => {
  const {fetchImpl, calls} = scripted([response([
    frame(1, 'queued'), frame(2, 'started'),
    'event: delta\ndata: {"attempt":1,"text":"Olá"}\n\n', 'event: delta\ndata: {"attempt":1,"text":" mundo"}\n\n',
    frame(3, 'model_completed'), frame(4, 'succeeded'), 'event: end\ndata: {"reason":"succeeded"}\n\n',
  ])]);
  const events = [], deltas = [];
  const result = await watchInvocation('inv-1', {fetchImpl, onEvent: e => events.push(e.seq), onDelta: d => deltas.push(d.text), ...quick});
  assert.deepEqual(events, [1, 2, 3, 4]);
  assert.deepEqual(deltas, ['Olá', ' mundo']);
  assert.deepEqual(result, {ended: 'succeeded', lastSeq: 4});
  assert.equal(calls[0].url, '/v1/agent-invocations/inv-1/events');
  assert.equal(calls[0].credentials, 'same-origin');
  assert.equal(calls[0].headers['Last-Event-ID'], undefined);
});

test('reconnect resumes the last sec (Manual Last-Event-ID) and does not duplicate what the server sends back', async () => {
  const {fetchImpl, calls} = scripted([
    response([frame(1, 'queued'), frame(2, 'started')], {error: true}),
    // The server resends 2 (double warning or delayed cursor): the client discards.
    response([frame(2, 'started'), frame(3, 'step_started'), frame(4, 'succeeded'), 'event: end\ndata: {"reason":"succeeded"}\n\n']),
  ]);
  const events = [];
  const result = await watchInvocation('inv-1', {fetchImpl, onEvent: e => events.push(e.seq), ...quick});
  assert.deepEqual(events, [1, 2, 3, 4]);
  assert.equal(result.ended, 'succeeded');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers['Last-Event-ID'], '2');
});

test('body ending without end reconects; after 3 failures then falls to the polling', async () => {
  const failing = () => new Error('rede');
  const {fetchImpl, calls} = scripted([failing(), failing(), failing()]);
  const result = await watchInvocation('inv-1', {fetchImpl, ...quick});
  assert.deepEqual(result, {fallback: true, lastSeq: 0});
  assert.equal(calls.length, 3);
  // Failures interspersed with progress do not accumulate.
  const progress = scripted([response([frame(1, 'queued')], {error: true}), failing(), response([frame(2, 'started'), frame(3, 'succeeded'), 'event: end\ndata: {}\n\n'])]);
  const events = [];
  const done = await watchInvocation('inv-1', {fetchImpl: progress.fetchImpl, onEvent: e => events.push(e.seq), ...quick});
  assert.deepEqual(events, [1, 2, 3]);
  assert.equal(done.ended, null);
});

test('server without route (404 on first connection) falls straight to polling; 401 is session error', async () => {
  const missing = scripted([response([], {status: 404})]);
  assert.deepEqual(await watchInvocation('inv-1', {fetchImpl: missing.fetchImpl, ...quick}), {fallback: true, lastSeq: 0});
  assert.equal(missing.calls.length, 1);
  const expired = scripted([response([], {status: 401})]);
  await assert.rejects(watchInvocation('inv-1', {fetchImpl: expired.fetchImpl, ...quick}), error => error.status === 401);
});

test('revoked closes without reconnecting; snapshot and reset arrive as marked deltas; cancel signal rejects with AbortError', async () => {
  const revoked = scripted([response([frame(1, 'queued'), 'event: revoked\ndata: {}\n\n'])]);
  assert.deepEqual(await watchInvocation('inv-1', {fetchImpl: revoked.fetchImpl, ...quick}), {revoked: true});
  assert.equal(revoked.calls.length, 1);
  const marked = scripted([response(['event: snapshot\ndata: {"attempt":2,"text":"parte"}\n\n', 'event: reset\ndata: {"attempt":2}\n\n', frame(1, 'succeeded'), 'event: end\ndata: {}\n\n'])]);
  const seen = [];
  await watchInvocation('inv-1', {fetchImpl: marked.fetchImpl, onDelta: d => seen.push([d.snapshot, d.reset, d.text]), ...quick});
  assert.deepEqual(seen, [[true, false, 'parte'], [false, true, '']]);
  const controller = new AbortController();
  const hanging = async (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), {name: 'AbortError'}))));
  const pending = watchInvocation('inv-1', {fetchImpl: hanging, signal: controller.signal, ...quick});
  controller.abort();
  await assert.rejects(pending, error => error.name === 'AbortError');
  await assert.rejects(watchInvocation('../x', {fetchImpl: hanging}), /identifier/);
});
