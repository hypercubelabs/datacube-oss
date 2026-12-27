import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contractNames, isValid, assertValid, ContractViolation, canonical, digest, problem, Refusal, sanitizeRequestId, type ContractName } from '../../src/index.ts';

const fixtures = (file: string) => JSON.parse(readFileSync(new URL(`../../../../contracts/fixtures/${file}`, import.meta.url), 'utf8'));

test('all accepted fixture of contracts/ pass in code validator', () => {
  const valid = fixtures('valid.json') as Record<string, unknown>;
  assert.deepEqual(Object.keys(valid).sort(), [...contractNames].sort());
  for (const [name, value] of Object.entries(valid)) assert.ok(isValid(name as ContractName, value), `${name}: valid fixture refused`);
});

test('all fixture refused from contracts/ continues refused', () => {
  const rejected = fixtures('rejected.json') as Array<{ name: string; schema: ContractName; data: unknown }>;
  assert.ok(rejected.length > 100);
  for (const f of rejected) assert.equal(isValid(f.schema, f.data), false, `${f.name}: invalid fixture accepted`);
});

test('assertValid refuses without leaking the value', () => {
  assert.throws(() => assertValid('Problem', { segredo: 'abc123' }), (e: unknown) => e instanceof ContractViolation && e.message === 'invalid_Problem' && !e.message.includes('abc123'));
});

test('canonical orders keys and digest has the contract format', () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
  assert.match(digest({ a: 1 }), /^sha256:[a-f0-9]{64}$/);
  assert.equal(digest({ a: 1, b: 2 }), digest({ b: 2, a: 1 }));
});

test('problem() produces valid problem and heals requestId', () => {
  const p = problem(409, 'revision_conflict', 'req-001', [{ field: 'revision', reason: 'conflict' }]);
  assert.ok(isValid('Problem', p));
  assert.equal(p.retryable, false);
  assert.equal(problem(503, 'dependency_unavailable', 'req-1').retryable, true);
  assert.equal(problem(429, 'quota_exceeded', 'req-1').retryable, true);
  const sanitized = problem(400, 'invalid_schema', 'x y\n<script>');
  assert.ok(isValid('Problem', sanitized));
  assert.notEqual(sanitized.requestId, 'x y\n<script>');
  assert.equal(sanitizeRequestId('ok-1'), 'ok-1');
});

test('Refusal only loads contract status, code and details', () => {
  const r = new Refusal(404, 'not_found');
  assert.equal(r.status, 404);
  assert.equal(r.code, 'not_found');
  assert.deepEqual(r.details, []);
});
