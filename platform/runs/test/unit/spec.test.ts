// Pure admission (no database): budget, ExecutionSpec mount on server, definition profile and configuration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid, Refusal } from '@datacube/contracts-ts';
import type { ExecutionRequest, Principal } from '@datacube/contracts-ts';
import { defaultRunsConfig, resolveRunsConfig } from '../../src/config.ts';
import { parsePythonFunction } from '../../src/profiles.ts';
import { buildExecutionSpec, checkBudget, checkParameters, estimateJobBytes, sameSpec } from '../../src/spec.ts';
import { loadPythonAdapter, poolCeiling, refOf, testBudget } from '../../src/testing.ts';

const T = 'tenant-a';
const W = 'ws-1';
const D = `sha256:${'a'.repeat(64)}`;
const principal: Principal = { tenantId: T, workspaceId: W, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'], purpose: 'interactive', sessionExpiresAt: '2030-01-01T00:00:00Z' };
const request: ExecutionRequest = { definition: refOf(T, W, 'action', 'fn'), runtime: refOf(T, W, 'runtime', 'py'), inputs: [], parameters: { n: { type: 'integer', value: '10' } }, budget: testBudget };

const refusal = (fn: () => void): Refusal => {
  try {
    fn();
  } catch (error) {
    if (error instanceof Refusal) return error;
    throw error;
  }
  throw new Error('I was hoping for a refusal.');
};

test('budget inside the limits passes; above any limit is 429 with the field', () => {
  checkBudget(testBudget, defaultRunsConfig, poolCeiling, false);
  for (const name of ['cpuMillis', 'memoryBytes', 'timeoutSeconds', 'inputBytes', 'outputBytes'] as const) {
    const r = refusal(() => checkBudget({ ...testBudget, [name]: poolCeiling[name] + 1 }, defaultRunsConfig, poolCeiling, false));
    assert.deepEqual([r.status, r.code, r.details[0]?.field], [429, 'quota_exceeded', `body.budget.${name}`]);
  }
  // maxCalls: The engine does not make external calls; any request above 0 passes from the 0 limit.
  assert.equal(refusal(() => checkBudget({ ...testBudget, maxCalls: 1 }, defaultRunsConfig, poolCeiling, false)).status, 429);
});

test('the smallest limit is worth: the pool lower than the configuration drop the order', () => {
  const small = { ...poolCeiling, timeoutSeconds: 5 };
  assert.equal(refusal(() => checkBudget({ ...testBudget, timeoutSeconds: 6 }, defaultRunsConfig, small, false)).status, 429);
  const config = resolveRunsConfig({ budgetCeiling: { ...defaultRunsConfig.budgetCeiling, memoryBytes: 64 * 1024 ** 2 } });
  assert.equal(refusal(() => checkBudget(testBudget, config, poolCeiling, false)).status, 429);
});

test('below the floor is 400 and output host in a netless engine is 422', () => {
  assert.equal(refusal(() => checkBudget({ ...testBudget, memoryBytes: 1 }, defaultRunsConfig, poolCeiling, false)).status, 400);
  assert.equal(refusal(() => checkBudget({ ...testBudget, timeoutSeconds: 0 }, defaultRunsConfig, poolCeiling, false)).status, 400);
  const egress = refusal(() => checkBudget({ ...testBudget, egressHosts: ['example.org'] }, defaultRunsConfig, poolCeiling, false));
  assert.deepEqual([egress.status, egress.code], [422, 'capability_unsupported']);
  // Networked engine only accepts hosts that the pool lists.
  assert.equal(refusal(() => checkBudget({ ...testBudget, egressHosts: ['example.org'] }, defaultRunsConfig, poolCeiling, true)).status, 422);
  checkBudget({ ...testBudget, egressHosts: ['example.org'] }, defaultRunsConfig, { ...poolCeiling, egressHosts: ['example.org'] }, true);
});

test('parameters greater than inputBytes are 429', () => {
  checkParameters(request);
  const big: ExecutionRequest = { ...request, parameters: { s: { type: 'string', value: 'x'.repeat(2000) } }, budget: { ...testBudget, inputBytes: 1000 } };
  assert.equal(refusal(() => checkParameters(big)).status, 429);
});

test('spec is mounted on the server: no image, command, assembly or flag; main and policy are from the server', () => {
  const { spec, specDigest } = buildExecutionSpec({
    tenantId: T, workspaceId: W, request, definitionDigest: D, runtimeDigest: D, engineCapability: 'python', principal, policyVersion: 'pv1', secrets: [], idempotencyKey: 'k1', now: new Date('2026-10-22T12:00:00Z'), config: defaultRunsConfig,
  });
  assert.ok(isValid('ExecutionSpec', spec));
  assert.match(specDigest, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(spec.principal, principal);
  assert.equal(spec.policyVersion, 'pv1');
  assert.equal(spec.externalEffects, 'forbidden');
  assert.deepEqual(spec.outputs, []);
  assert.equal(spec.retention.retainUntil, '2026-11-21T12:00:00.000Z');
  const text = JSON.stringify(spec);
  for (const word of ['image', 'command', 'Cmd', 'mount', 'Binds', 'flag', 'HostConfig', 'docker']) assert.ok(!text.includes(word), word);
  // The request schema does not admit these fields: the client cannot even send.
  for (const extra of ['image', 'command', 'mounts', 'flags', 'principal', 'secrets']) assert.equal(isValid('ExecutionRequest', { ...request, [extra]: 'x' }), false, extra);
});

test('sameSpec ignores only ref and retention, which are from the server', () => {
  const input = { tenantId: T, workspaceId: W, request, definitionDigest: D, runtimeDigest: D, engineCapability: 'python', principal, policyVersion: 'pv1', secrets: [], idempotencyKey: 'k1', now: new Date('2026-10-22T12:00:00Z'), config: defaultRunsConfig };
  const a = buildExecutionSpec(input).spec;
  const b = buildExecutionSpec({ ...input, now: new Date('2026-10-23T12:00:00Z') }).spec;
  assert.ok(sameSpec(a, b));
  assert.ok(!sameSpec(a, { ...b, budget: { ...b.budget, memoryBytes: b.budget.memoryBytes + 1 } }));
  assert.ok(!sameSpec(a, { ...b, principal: { ...principal, subjectId: 'bob' } }));
  assert.ok(!sameSpec(a, { ...b, secrets: [{ provider: 'local', id: 'extra', revision: '1' }] }));
});

test('Python definition body: strict format', () => {
  const ok = JSON.stringify({ language: 'python', entrypoint: 'main', source: 'def main(p, s):\n    return 1\n', secrets: [{ provider: 'local', id: 's1', revision: '1' }] });
  assert.equal(parsePythonFunction(ok)?.secrets.length, 1);
  assert.deepEqual(parsePythonFunction(JSON.stringify({ language: 'python', entrypoint: 'main', source: 'x' }))?.secrets, []);
  for (const bad of [
    null, 'não é json', '[]', '{}',
    JSON.stringify({ language: 'ruby', entrypoint: 'main', source: 'x' }),
    JSON.stringify({ language: 'python', entrypoint: '1main', source: 'x' }),
    JSON.stringify({ language: 'python', entrypoint: 'main', source: '' }),
    JSON.stringify({ language: 'python', entrypoint: 'main', source: 'x', image: 'evil' }),
    JSON.stringify({ language: 'python', entrypoint: 'main', source: 'x', secrets: [{ provider: 'local' }] }),
    // Two SecretRefs with the same id (different revisions or providers) would be overwritten in the worker's dictionary.
    JSON.stringify({ language: 'python', entrypoint: 'main', source: 'x', secrets: [{ provider: 'local', id: 's1', revision: '1' }, { provider: 'local', id: 's1', revision: '2' }] }),
  ]) assert.equal(parsePythonFunction(bad), null, String(bad));
});

test('Job maximum size: font, parameters and secrets in worst case of escape; the default limit fits in the worker input', () => {
  // The source, parameters and secrets fit in any Python engine (1 MiB on python-data); python-sandbox accepts 16 MiB because input
  // tables travel in the job (pipeline ETL), as in the duckdb.
  assert.ok(defaultRunsConfig.maxJobBytes <= loadPythonAdapter().sandbox.stdinMaxBytes);
  assert.equal(loadPythonAdapter().sandbox.stdinMaxBytes, 16 * 1024 ** 2);
  const base = { source: 'def main(p, s):\n    return 1\n', entrypoint: 'main', parameters: {}, secrets: [] };
  const small = estimateJobBytes(base);
  assert.ok(small > 100 && small < 400);
  // It grows with the source (by escape: control character turns 6 bytes), with parameters and with each secret.
  const control = String.fromCharCode(1).repeat(1000);
  assert.ok(estimateJobBytes({ ...base, source: control }) >= 6000);
  assert.ok(estimateJobBytes({ ...base, parameters: { s: { type: 'string', value: 'x'.repeat(5000) } } }) >= small + 5000);
  assert.equal(estimateJobBytes({ ...base, secrets: [{ id: 'db', bytes: 100 }] }) - small, 6 * 2 + 6 * 100 + 8);
  // The estimated is never smaller than the actual job that the dispatcher mounts (even envelope, real limits lower than the worst cases).
  const real = JSON.stringify({ v: 1, ...base, parameters: {}, secrets: { db: 'x'.repeat(100) }, limits: { cpuSeconds: 2, outputBytes: 4096, fileBytes: 16_777_216 } });
  assert.ok(estimateJobBytes({ ...base, secrets: [{ id: 'db', bytes: 100 }] }) >= Buffer.byteLength(real));
});

test('configuration: invalid values are refused and 24 h of idempotence is the floor of the contract', () => {
  for (const bad of [{ maxJobBytes: 0 }, { maxAttempts: 0 }, { leaseSeconds: 1.5 }, { tenantMaxActiveRuns: -1 }, { maxAttempts: 21 }, { idempotencyHours: 12 }]) assert.throws(() => resolveRunsConfig(bad), RangeError, JSON.stringify(bad));
  assert.equal(resolveRunsConfig({ leaseSeconds: 5 }).leaseSeconds, 5);
});
