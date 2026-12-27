import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid, Refusal } from '@datacube/contracts-ts';
import { failureText, notebookBudget, envelope, pythonArtifact, refOf, validateCells } from '../../src/model.ts';
import { parsePythonFunction, contentDigest } from '@datacube/runs';
import { readFileSync } from 'node:fs';

test('closed contract, single cells, document limit and envelope does not trust worker identity', () => {
  const api = JSON.parse(readFileSync(new URL('../../../../contracts/v1/openapi.json', import.meta.url), 'utf8'));
  assert.equal(api.paths['/v1/notebooks/{id}'].get.responses['200'].content['application/json'].schema.$ref, './datacube.schema.json#/$defs/NotebookReadResponse');
  assert.equal(isValid('NotebookExecuteRequest', { version: 'v1', subjectId: 'outro' }), false);
  assert.equal(isValid('NotebookExecuteRequest', { version: 'v1', cellIds: ['a', 'a'] }), false);
  assert.equal(isValid('NotebookCell', { id: 'a', kind: 'markdown', source: '# Título', language: 'python' }), false);
  assert.throws(() => validateCells([{ id: 'a', kind: 'code', source: '' }, { id: 'a', kind: 'code', source: '' }]), Refusal);
  assert.throws(() => validateCells(Array.from({ length: 10 }, (_, n) => ({ id: `c${n}`, kind: 'code', source: 'a'.repeat(100000) }))), Refusal);
  const value = { format: 'datacube.notebook.v1', failed: false, outputs: [{ kind: 'text', text: '2', truncated: false }] };
  assert.deepEqual(envelope(value), value);
  assert.throws(() => envelope({ ...value, outputs: [{ ...value.outputs[0], run: refOf('t', 'w', 'run', 'other') }] }), Refusal);
  assert.throws(() => envelope({ ...value, outputs: [{ kind: 'error', text: 'ValueError', truncated: false }] }), Refusal);
  assert.throws(() => envelope({ ...value, outputs: [{ kind: 'table', columns: ['a'], rows: [[1, 2]], truncated: false }] }), Refusal);
});

test('artifact is Python function immutable by digest; person source remains given until the worker', () => {
  const a = pythonArtifact(refOf('t', 'w', 'notebook', 'n'), 'print("oi")\n2 + 2');
  assert.equal(a.manifest.digest, contentDigest(a.content));
  const fn = parsePythonFunction(a.content);
  assert.ok(fn && fn.source.includes('ast.parse') && fn.source.includes('read_dataset'));
  assert.deepEqual(fn.outputs, []);
  assert.deepEqual(fn.secrets, []);
});

test('memory or large input failure explains the limit; the rest follows with the reason for running', () => {
  const budget = notebookBudget('python');
  const run = (failure: object | null) => ({ state: 'failed', failure }) as never;
  assert.match(failureText(run({ code: 'quota_exceeded', details: [] }), 'python', budget), /128 MiB of memory, 10 seconds.*iter_dataset/);
  assert.match(failureText(run({ code: 'quota_exceeded', details: [{ field: 'run.inputs', reason: 'too_large' }] }), 'sql', budget), /500,000 rows/);
  assert.equal(failureText(run({ code: 'policy_revoked', details: [] }), 'python', budget), 'policy_revoked');
  assert.equal(failureText(run(null), 'python', budget), 'failed');
});
