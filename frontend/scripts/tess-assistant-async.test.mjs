// DAT-175: The screen client asks Prefer: respond-async, follows the invocation events and reads the answer in GET /v1/tess/assistant-responses/{id}.
// Without the 202 it stays in the usual synchronous. Network details are injected; nothing here touches the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantRequest} from '../src/services/tess-api.js';

const response = {operation: 'sql.generate', answer: 'ok', payload: {sql: 'SELECT 1'}};
// The 202 response takes the invocation id: the screen uses to show which model responded.
const answered = {...response, invocationId: 'inv-1'};
const accepted = {status: 202, body: {assistantResponseId: 'resp-1', invocation: {ref: {id: 'inv-1'}}}};
const io = (overrides = {}) => {
  const calls = [];
  return {calls, change: async (path, options) => { calls.push(['change', path, options.prefer]); return overrides.change ? overrides.change(path, options) : accepted; },
    request: async path => { calls.push(['request', path]); return overrides.request ? overrides.request(path) : {body: {items: [response], nextCursor: null}}; },
    watchInvocation: async (id, options) => { calls.push(['watch', id]); options.onEvent({kind: 'step_started', payload: {tool: 'model'}}); options.onDelta?.({text: 'x'}); return {ended: 'succeeded'}; },
    sleep: async () => {}};
};

test('with 202 accompanies the events and reads the answer by GET', async () => {
  const fake = io(), seen = [];
  const value = await assistantRequest('/v1/tess/sql/generate', {prompt: 'x'}, {onProgress: p => seen.push(p.kind)}, fake);
  assert.deepEqual(value, answered);
  assert.deepEqual(fake.calls.map(c => c[0]), ['change', 'watch', 'request']);
  assert.equal(fake.calls[0][2], 'respond-async');
  assert.equal(fake.calls[2][1], '/v1/tess/assistant-responses/resp-1');
  assert.deepEqual(seen, ['accepted', 'event', 'delta']);
});

test('without 202 stays in sync', async () => {
  const fake = io({change: async () => ({status: 200, body: response})});
  assert.deepEqual(await assistantRequest('/v1/tess/sql/generate', {}, {}, fake), response);
  assert.deepEqual(fake.calls.map(c => c[0]), ['change']);
});

test('while the receipt does not close (409/503) repeats the reading; another refusal is the response of the operation', async () => {
  let n = 0;
  const waiting = io({request: async () => { if (n++ < 2) throw Object.assign(new Error('x'), {status: 503}); return {body: {items: [response]}}; }});
  assert.deepEqual(await assistantRequest('/v1/tess/sql/generate', {}, {}, waiting), answered);
  assert.equal(waiting.calls.filter(c => c[0] === 'request').length, 3);
  const refused = io({request: async () => { throw Object.assign(new Error('x'), {status: 403}); }});
  await assert.rejects(assistantRequest('/v1/tess/sql/generate', {}, {}, refused), error => error.status === 403);
});

test('SSE failure does not drop: repeated reading shows the same state; cancel rejects', async () => {
  const fake = io();
  fake.watchInvocation = async () => { throw new Error('events_500'); };
  assert.deepEqual(await assistantRequest('/v1/tess/sql/generate', {}, {}, fake), answered);
  const controller = new AbortController();
  fake.watchInvocation = async () => { controller.abort(); throw Object.assign(new Error('aborted'), {name: 'AbortError'}); };
  await assert.rejects(assistantRequest('/v1/tess/sql/generate', {}, {signal: controller.signal}, fake), error => error.name === 'AbortError');
});
