// Derivatives: closed set of deterministic functions; operating absent or null gives null, never zero or false.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import { derivationFunctions, expressionDigestOf } from '../../src/index.ts';
import { derive, nullValue } from '../../src/derive.ts';

const date = (value: string): TypedValue => ({ type: 'date', value });
const stamp = (value: string): TypedValue => ({ type: 'timestamp', value, timezone: 'UTC' });
const days = { function: 'days_between', arguments: ['a', 'b'] } as const;
const after = { function: 'is_after', arguments: ['a', 'b'] } as const;

test('days_between: whole days from a to b, with signal, and the result is a valid TypedValue', () => {
  assert.deepEqual(derive(days, { a: date('2026-09-15'), b: date('2026-09-18') }), { type: 'integer', value: '3' });
  assert.deepEqual(derive(days, { a: date('2026-09-18'), b: date('2026-09-15') }), { type: 'integer', value: '-3' });
  assert.deepEqual(derive(days, { a: date('2026-09-15'), b: date('2026-09-15') }), { type: 'integer', value: '0' });
  assert.deepEqual(derive(days, { a: date('2026-02-27'), b: date('2026-03-02') }), { type: 'integer', value: '3' });
  assert.deepEqual(derive(days, { a: date('2024-02-27'), b: date('2024-03-02') }), { type: 'integer', value: '4' }, 'ano bissexto');
  assert.deepEqual(derive(days, { a: stamp('2026-09-15T00:00:00Z'), b: stamp('2026-09-16T12:00:00Z') }), { type: 'integer', value: '1' }, 'an extra half day doesn\'t turn all day');
  assert.deepEqual(derive(days, { a: date('2026-09-15'), b: stamp('2026-09-17T00:00:00Z') }), { type: 'integer', value: '2' });
  assert.ok(isValid('TypedValue', derive(days, { a: date('2026-09-15'), b: date('2026-09-18') })));
});

test('is_after: a is after b, strictly', () => {
  assert.deepEqual(derive(after, { a: date('2026-09-18'), b: date('2026-09-15') }), { type: 'boolean', value: true });
  assert.deepEqual(derive(after, { a: date('2026-09-15'), b: date('2026-09-15') }), { type: 'boolean', value: false });
  assert.deepEqual(derive(after, { a: date('2026-09-14'), b: date('2026-09-15') }), { type: 'boolean', value: false });
  assert.deepEqual(derive(after, { a: stamp('2026-09-15T10:00:01Z'), b: stamp('2026-09-15T10:00:00Z') }), { type: 'boolean', value: true });
});

test('operating absent, null or otherwise gives zero', () => {
  const cases: Array<Record<string, TypedValue>> = [
    {},
    { a: date('2026-09-15') },
    { b: date('2026-09-15') },
    { a: nullValue, b: date('2026-09-15') },
    { a: date('2026-09-15'), b: { type: 'string', value: '2026-09-15' } },
    { a: { type: 'integer', value: '1' }, b: date('2026-09-15') },
  ];
  for (const properties of cases) {
    assert.deepEqual(derive(days, properties), nullValue);
    assert.deepEqual(derive(after, properties), nullValue);
  }
});

test('the expression digest depends on function and operating in this order.', () => {
  assert.match(expressionDigestOf(days), /^sha256:[a-f0-9]{64}$/);
  assert.equal(expressionDigestOf(days), expressionDigestOf({ function: 'days_between', arguments: ['a', 'b'] }));
  assert.notEqual(expressionDigestOf(days), expressionDigestOf({ function: 'days_between', arguments: ['b', 'a'] }));
  assert.notEqual(expressionDigestOf(days), expressionDigestOf({ function: 'is_after', arguments: ['a', 'b'] }));
  assert.deepEqual([...derivationFunctions], ['days_between', 'is_after']);
});
