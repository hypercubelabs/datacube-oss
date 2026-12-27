// Functions Model (DAT-120): TypeScript compilation, output typing and the envelope checked on the sink.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { compileTypeScript, envelope, javascriptModule, pythonModule, typedResult } from '../../src/index.ts';

test('TypeScript: removed types without running anything; syntax requiring transformation is refused with motive', () => {
  const compiled = compileTypeScript('export function f(x: number): number { return x * 2 }');
  assert.doesNotMatch(compiled, /: number/);
  assert.match(compiled, /return x \* 2/);
  assert.throws(() => compileTypeScript('enum Cor { A, B }'), (e: unknown) => e instanceof Refusal && e.status === 400 && e.details[0]!.field === 'source');
  const module = javascriptModule('export function f(a, b) { return a + b }', 'f', ['a', 'b']);
  assert.match(module, /await f\(args\["a"\], args\["b"\]\)/);
  assert.match(pythonModule('def f(x):\n    return x', 'f'), /_DC_SOURCE = "def f\(x\):\\n    return x"/);
});

test('typed result: matches the declared output; what does not confer is null (invalid_output)', () => {
  assert.deepEqual(typedResult({ type: 'integer' }, 42), { type: 'integer', value: { type: 'integer', value: '42' } });
  assert.deepEqual(typedResult({ type: 'integer' }, 1.5), null);
  assert.deepEqual(typedResult({ type: 'list', itemType: 'string' }, ['a', 'b']), { type: 'list', values: [{ type: 'string', value: 'a' }, { type: 'string', value: 'b' }] });
  assert.deepEqual(typedResult({ type: 'list', itemType: 'string' }, ['a', 1]), null);
  assert.deepEqual(typedResult({ type: 'object', objectType: 'order' }, { objectId: 'order:PED-1' }), { type: 'object', objects: [{ typeId: 'order', objectId: 'order:PED-1' }] });
  assert.deepEqual(typedResult({ type: 'object', objectType: 'order' }, 'customer:C-1'), null, 'object of another type');
  assert.deepEqual(typedResult({ type: 'string' }, null), { type: 'null' });
  const edits = [{ op: 'modifyObject', typeId: 'order', objectId: 'order:PED-1', properties: { priority: { type: 'string', value: 'alta' } } }];
  assert.deepEqual(typedResult({ type: 'ontologyEdits' }, edits), { type: 'ontologyEdits', edits });
});

test('envelope: closed format, limited logs and size within budget', () => {
  const ok = { format: 'datacube.function.v1', value: 1, logs: ['oi'], logsTruncated: false };
  assert.deepEqual(envelope(ok, 1024), ok);
  for (const bad of [null, [], { ...ok, extra: 1 }, { ...ok, format: 'x' }, { format: 'datacube.function.v1', value: 1, error: 'e', logs: [], logsTruncated: false }, { ...ok, logs: Array(101).fill('x') }, { ...ok, logs: ['x'.repeat(1001)] }])
    assert.throws(() => envelope(bad, 1024), Refusal, JSON.stringify(bad)?.slice(0, 80));
  assert.throws(() => envelope({ ...ok, value: 'x'.repeat(2000) }, 1024), Refusal);
});
