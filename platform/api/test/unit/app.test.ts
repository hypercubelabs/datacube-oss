import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { Problem } from '@datacube/contracts-ts';
import { buildApp } from '../../src/index.ts';
import type { ApiContext, ApiModule } from '../../src/index.ts';
import health from '../../src/modules/health.ts';

const probes: ApiModule = {
  name: 'probes',
  register(app) {
    app.get('/boom', async () => { throw new Error('senha=hunter2 host=10.0.0.5'); });
    app.get('/busy', async () => { throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }); });
    app.get('/refuse', async () => { throw new Refusal(409, 'revision_conflict', [{ field: 'revision', reason: 'conflict' }]); });
    app.get('/throw-null', async () => { throw null; });
    app.get('/throw-undefined', async () => { throw undefined; });
    app.get('/reject-undefined', () => Promise.reject(undefined));
    app.get('/bad-detail', async () => { throw new Refusal(409, 'revision_conflict', [{ field: 'campo inválido', reason: 'conflict' }]); });
    app.get('/item/:id', async request => ({ id: (request.params as { id: string }).id }));
    app.get('/quota', async () => { throw new Refusal(429, 'quota_exceeded'); });
    app.post('/typed', {
      schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string' } }, additionalProperties: false } },
    }, async () => ({ ok: true }));
  },
};

function appWith(context: Partial<ApiContext> = {}, errors: unknown[] = []) {
  return buildApp({
    context: { readiness: [], ...context },
    modules: [health, probes],
    onError: error => errors.push(error),
  });
}

// Every error response must be a v1 contract problem, with the requestId of the answer itself.
function assertProblem(response: { statusCode: number; headers: Record<string, unknown>; body: string }, status: number, code: string): Problem {
  assert.equal(response.statusCode, status);
  assert.match(String(response.headers['content-type']), /^application\/problem\+json/);
  const body = JSON.parse(response.body) as Problem;
  assert.ok(isValid('Problem', body), response.body);
  assert.equal(body.status, status);
  assert.equal(body.code, code);
  assert.equal(body.requestId, response.headers['x-request-id']);
  return body;
}

test('GET /healthz responds ok without consulting dependencies', async () => {
  let called = false;
  const app = appWith({ readiness: [{ name: 'database', check: async () => { called = true; } }] });
  const response = await app.inject('/healthz');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: 'ok' });
  assert.equal(called, false);
});

test('GET /readyz responds 200 with healthy dependencies', async () => {
  const app = appWith({ readiness: [{ name: 'database', check: async () => {} }] });
  const response = await app.inject('/readyz');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: 'ready' });
});

test('GET /readyz with failed dependency turns problem 503 without leaking the motive', async () => {
  const app = appWith({ readiness: [{ name: 'database', check: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'); } }] });
  const response = await app.inject('/readyz');
  const body = assertProblem(response, 503, 'dependency_unavailable');
  assert.equal(body.retryable, true);
  assert.ok(!response.body.includes('hunter2') && !response.body.includes('10.0.0.5'));
});

test('GET /readyz with slow dependency due to the deadline', async () => {
  const app = appWith({ readinessTimeoutMs: 30, readiness: [{ name: 'database', check: () => new Promise<void>(() => {}) }] });
  assertProblem(await app.inject('/readyz'), 503, 'dependency_unavailable');
});

test('nonexistent route turns problem 404', async () => {
  assertProblem(await appWith().inject('/nao-existe'), 404, 'not_found');
});

test('Refusal turns the contract problem, with valid details', async () => {
  const body = assertProblem(await appWith().inject('/refuse'), 409, 'revision_conflict');
  assert.deepEqual(body.details, [{ field: 'revision', reason: 'conflict' }]);
  assert.equal(body.retryable, false);
});

test('429 traz Retry-After e retryable', async () => {
  const response = await appWith().inject('/quota');
  const body = assertProblem(response, 429, 'quota_exceeded');
  assert.equal(response.headers['retry-after'], '1');
  assert.equal(body.retryable, true);
});

test('unexpected error turns generic 503, is reported to onError and none of the error leaks', async () => {
  const errors: unknown[] = [];
  const response = await appWith({}, errors).inject('/boom');
  assertProblem(response, 503, 'dependency_unavailable');
  assert.ok(!response.body.includes('hunter2') && !response.body.includes('10.0.0.5'));
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, 'senha=hunter2 host=10.0.0.5');
});

test('wait for lock that runs out time tells the reason and does not count as unexpected failure (DAT-359)', async () => {
  const errors: unknown[] = [];
  const response = await appWith({}, errors).inject('/busy');
  assert.equal(response.statusCode, 503);
  assert.match(response.json().message, /being updated by another operation/);
  assert.deepEqual(errors, []);
});

test('Throw null/undefined and rejection for no reason saw Problem 503, no internal message', async () => {
  for (const url of ['/throw-null', '/throw-undefined', '/reject-undefined']) {
    const errors: unknown[] = [];
    const response = await appWith({}, errors).inject(url);
    assertProblem(response, 503, 'dependency_unavailable');
    assert.ok(!/Cannot read|TypeError|statusCode/.test(response.body), url);
    assert.equal(errors.length, 1, url);
  }
});

test('Refusal with detail outside the contract comes out as static problem 503 and is reported', async () => {
  const errors: unknown[] = [];
  const response = await appWith({}, errors).inject('/bad-detail');
  const body = assertProblem(response, 503, 'dependency_unavailable');
  assert.deepEqual(body.details, []);
  assert.ok(!response.body.includes('campo'));
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, 'invalid_Problem');
});

test('framework errors before routing (URL with invalid %) have seen Problem 400', async () => {
  const app = appWith();
  for (const url of ['/%', '/a%zz', '/healthz/%E0%A4%A']) assertProblem(await app.inject(url), 400, 'invalid_schema');
});

test('path parameter: up to 512 characters passes (target of metadata of column, DAT-101); above that is Problem 400, not 503', async () => {
  const errors: unknown[] = [];
  const app = appWith({}, errors);
  const response = await app.inject(`/item/${'a'.repeat(128)}`);
  assert.equal(response.statusCode, 200);
  assert.equal((await app.inject(`/item/${'a'.repeat(512)}`)).statusCode, 200);
  assertProblem(await app.inject(`/item/${'a'.repeat(513)}`), 400, 'invalid_schema');
  assert.deepEqual(errors, []);
});

test('every answer brings nosniff and no-store, including the Problems', async () => {
  const app = appWith();
  for (const url of ['/healthz', '/nao-existe', '/refuse', '/%']) {
    const response = await app.inject(url);
    assert.equal(response.headers['x-content-type-options'], 'nosniff', url);
    assert.equal(response.headers['cache-control'], 'no-store', url);
  }
});

test('Deliberate refusal is not treated as unexpected error', async () => {
  const errors: unknown[] = [];
  await appWith({}, errors).inject('/refuse');
  assert.equal(errors.length, 0);
});

test('JSON malformed, invalid body and too big body have seen Problem 400', async () => {
  const app = appWith();
  const malformed = await app.inject({ method: 'POST', url: '/typed', headers: { 'content-type': 'application/json' }, payload: '{"name":' });
  assertProblem(malformed, 400, 'invalid_schema');
  const missing = await app.inject({ method: 'POST', url: '/typed', payload: {} });
  const body = assertProblem(missing, 400, 'invalid_schema');
  assert.deepEqual(body.details, [{ field: 'body.name', reason: 'required' }]);
  const extra = await app.inject({ method: 'POST', url: '/typed', payload: { name: 'a', outro: 1 } });
  assertProblem(extra, 400, 'invalid_schema');
  const unsupported = await app.inject({ method: 'POST', url: '/typed', headers: { 'content-type': 'text/plain' }, payload: 'x' });
  assertProblem(unsupported, 400, 'invalid_schema');
  const small = buildApp({ context: { readiness: [] }, modules: [probes], bodyLimit: 16 });
  const large = await small.inject({ method: 'POST', url: '/typed', payload: { name: 'x'.repeat(100) } });
  assertProblem(large, 400, 'invalid_schema');
});

test('Valid x-request-id is preserved and invalid is replaced', async () => {
  const app = appWith();
  const kept = await app.inject({ url: '/refuse', headers: { 'x-request-id': 'req-123' } });
  assert.equal(kept.headers['x-request-id'], 'req-123');
  assert.equal(assertProblem(kept, 409, 'revision_conflict').requestId, 'req-123');
  const replaced = await app.inject({ url: '/refuse', headers: { 'x-request-id': 'inválido <script>' } });
  assert.notEqual(replaced.headers['x-request-id'], 'inválido <script>');
  assertProblem(replaced, 409, 'revision_conflict');
});

test('the standard list of modules.ts exposes /healthz and /readyz', async () => {
  const app = buildApp({ context: { readiness: [] } });
  assert.equal((await app.inject('/healthz')).statusCode, 200);
  assert.equal((await app.inject('/readyz')).statusCode, 200);
});
