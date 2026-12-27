import test from 'node:test';
import assert from 'node:assert/strict';
import type { AlertCondition, ResultPage, TypedValue } from '@datacube/contracts-ts';
import { evaluate, validateCondition } from '../../src/condition.ts';
import type { ResultRows } from '../../src/condition.ts';
import { nextDue } from '../../src/index.ts';
const page = (value: TypedValue) => ({ schema: { columns: [{ name: 'n' }] }, rows: [[value]], page: { nextCursor: null, partial: false } }) as ResultPage;
const c = (operator: AlertCondition['operator'], value: TypedValue | null): AlertCondition => ({ column: 'n', operator, value });
test('exact comparison, typed change and closed scalar result', () => {
  const integer = (value: string): TypedValue => ({ type: 'integer', value });
  assert.equal(evaluate(c('>', integer('9007199254740992')), page(integer('9007199254740993')), null).triggered, true);
  assert.equal(evaluate(c('<', { type: 'decimal', value: '-0.001' }), page({ type: 'decimal', value: '-0.01' }), null).triggered, true);
  const baseline = evaluate(c('changed', null), page(integer('3')), null);
  assert.equal(baseline.triggered, false);
  assert.equal(evaluate(c('changed', null), page({ type: 'decimal', value: '3.00' }), baseline.valueDigest).triggered, false);
  assert.equal(evaluate(c('changed', null), page(integer('4')), baseline.valueDigest).triggered, true);
  assert.equal(evaluate(c('=', { type: 'string', value: 'ativo' }), page({ type: 'string', value: 'ativo' }), null).triggered, true);
  assert.throws(() => validateCondition(c('>', { type: 'string', value: '3' })));
  assert.throws(() => validateCondition(c('changed', integer('3'))));
  assert.throws(() => evaluate(c('=', integer('1')), { ...page(integer('1')), rows: [] }, null));
  // Several lines: it is worth the first (First value of reference).
  assert.equal(evaluate(c('=', integer('1')), { ...page(integer('1')), rows: [[integer('1')], [integer('2')]] }, null).triggered, true);
  assert.throws(() => evaluate({ ...c('=', integer('1')), column: 'secret' }, page(integer('1')), null));
  const schedule = { startAt: '2026-10-23T12:00:00Z', intervalSeconds: 60 };
  assert.equal(nextDue(schedule, new Date('2026-10-23T12:04:30Z')).toISOString(), '2026-10-23T12:05:00.000Z');
});

const rows = (...values: (string | null)[]) => ({ schema: { columns: [{ name: 'n' }, { name: 'limit' }] }, rows: values.map(v => [v === null ? { type: 'null', value: null } : { type: 'integer', value: v }, { type: 'integer', value: '10' }]) }) as ResultRows;
test('operators ≥ ≤, null and Value changed', () => {
  const integer = (value: string): TypedValue => ({ type: 'integer', value });
  assert.equal(evaluate(c('!=', integer('3')), rows('4'), null).triggered, true);
  assert.equal(evaluate(c('!=', integer('3')), rows('3'), null).triggered, false);
  assert.equal(evaluate(c('>=', integer('3')), rows('3'), null).triggered, true);
  assert.equal(evaluate(c('<=', integer('3')), rows('4'), null).triggered, false);
  assert.equal(evaluate(c('is_null', null), rows(null), null).status, 'triggered');
  assert.equal(evaluate(c('is_not_null', null), rows(null), null).status, 'ok');
  // Null does not satisfy comparison of order or equality.
  assert.equal(evaluate(c('>', integer('3')), rows(null), null).triggered, false);
  assert.throws(() => validateCondition(c('is_null', integer('1'))));
  assert.throws(() => validateCondition({ ...c('>', integer('1')), threshold: { column: 'limit', aggregation: 'first' } }));
});
test('aggregations before comparison, limit column and empty result', () => {
  const integer = (value: string): TypedValue => ({ type: 'integer', value });
  const many = rows('1', '2', '2', null, '7');
  const agg = (aggregation: AlertCondition['aggregation']) => evaluate({ ...c('=', integer('0')), aggregation }, many, null).value;
  assert.deepEqual(agg('sum'), integer('12'));
  assert.deepEqual(agg('count'), integer('4'));
  assert.deepEqual(agg('count_distinct'), integer('3'));
  assert.deepEqual(agg('avg'), { type: 'double', value: '3' });
  assert.deepEqual(agg('median'), { type: 'double', value: '2' });
  assert.deepEqual(agg('min'), integer('1'));
  assert.deepEqual(agg('max'), integer('7'));
  assert.equal(Number((agg('stddev') as { value: string }).value).toFixed(4), '2.7080');
  assert.equal(agg('first'), many.rows[0]![0]);
  // Limit column: Sum of n (12) > Limit first (10).
  const threshold = evaluate({ column: 'n', operator: '>', value: null, aggregation: 'sum', threshold: { column: 'limit', aggregation: 'first' } }, many, null);
  assert.equal(threshold.triggered, true);
  assert.deepEqual(threshold.threshold, integer('10'));
  // Empty result: no choice is error; with Empty result state, it is worth the chosen state.
  assert.throws(() => evaluate(c('>', integer('1')), rows(), null));
  assert.equal(evaluate(c('>', integer('1')), rows(), null, 'ok').status, 'ok');
  assert.equal(evaluate(c('>', integer('1')), rows(), null, 'triggered').triggered, true);
});
