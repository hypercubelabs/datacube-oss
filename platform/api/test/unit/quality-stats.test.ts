import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evalArithmetic } from '../../src/quality/profile.ts';
import { dayMs, evalCompleteness, evalFreshness, evalNull, impactOf, parseScan, scanSql, windowNulls, writtenObservations } from '../../src/quality/stats.ts';

const now = new Date('2026-10-28T12:00:00Z');
const every = (minutes: number, n: number, last: Date) => Array.from({ length: n }, (_, k) => new Date(last.getTime() - k * minutes * 60_000));

test('freshness: few commits = training, never invented number', () => {
  assert.equal(evalFreshness([], now).status, 'training');
  assert.equal(evalFreshness(every(60, 4, now), now).status, 'training');
});
test('freshness: in healthy, late too ill', () => {
  const commits = every(60, 8, new Date(now.getTime() - 30 * 60_000));
  assert.equal(evalFreshness(commits, now).status, 'healthy');
  const stale = every(60, 8, new Date(now.getTime() - 6 * 3_600_000));
  const r = evalFreshness(stale, now);
  assert.equal(r.status, 'unhealthy');
  assert.equal(Math.round(r.typicalMinutes!), 60);
});
test('completeness: no enough daily blocks = training; fall below the range = patient', () => {
  const day = (d: number, written: number) => ({ at: new Date(now.getTime() - d * dayMs - 3_600_000), written });
  assert.equal(evalCompleteness([day(0, 100)], now).status, 'training');
  const history = [day(0, 5), ...[1, 2, 3, 4, 5, 6].map(d => day(d, 1000 + d))];
  const r = evalCompleteness(history, now);
  assert.equal(r.status, 'unhealthy');
  assert.equal(r.rows24h, 5);
  assert.equal(evalCompleteness([day(0, 1000), ...history.slice(1)], now).status, 'healthy');
});
test('lines written: append is the difference, overwrite is the total, the first observation is only base', () => {
  const t = (n: number) => new Date(now.getTime() - n * 3_600_000);
  const out = writtenObservations([{ at: t(3), total: 100, operation: 'append' }, { at: t(2), total: 150, operation: 'append' }, { at: t(1), total: 40, operation: 'overwrite' }]);
  assert.deepEqual(out.map(o => o.written), [50, 40]);
});
test('percentage null: short history = training; jump above range = patient', () => {
  const h = (n: number) => Array.from({ length: n }, (_, k) => ({ at: new Date(now.getTime() - k * dayMs), percent: 1 }));
  assert.equal(evalNull('c', 50, h(2), now).status, 'training');
  assert.equal(evalNull('c', 50, h(8), now).status, 'unhealthy');
  assert.equal(evalNull('c', 1, h(8), now).status, 'healthy');
});
test('impact by the number of tables and downstream queries', () => {
  assert.deepEqual([impactOf(0, 0), impactOf(2, 1), impactOf(5, 0)], ['low', 'medium', 'high']);
});
test('SQL of the scan cites dataset, columns and slices; more than 50 values = whole table', () => {
  const sql = scanSql('ds-1', ['id', 'region'], ['region', 'ausente']);
  assert.match(sql, /count\("region"\)/);
  assert.match(sql, /GROUP BY "region"/);
  assert.doesNotMatch(sql, /ausente/);
  const cell = (v: string) => ({ type: 'string', value: v });
  const int = (n: number) => ({ type: 'integer', value: String(n) });
  const nul = { type: 'null', value: null };
  const rows = [[cell('table'), nul, nul, int(10), int(0)], [cell('null'), cell('id'), nul, int(10), int(5)],
    ...Array.from({ length: 51 }, (_, n) => [cell('slice'), cell('region'), cell('v' + n), int(1), int(0)])];
  const data = parseScan(rows);
  assert.equal(data.total, 10);
  assert.equal(data.nulls.id, 5);
  assert.deepEqual(data.wholeTable, ['region']);
});
test('percentage null of last 24 h lines only: difference in accumulated counts, overwrite = whole table', () => {
  const base = { total: 1000, nulls: { a: 100 } }, now = { total: 1100, nulls: { a: 150 } };
  assert.deepEqual(windowNulls(now, base, false), { a: 50 });
  assert.deepEqual(windowNulls(now, base, true), { a: (150 / 1100) * 100 });
  assert.deepEqual(windowNulls({ total: 1000, nulls: { a: 100 } }, base, false), {}, 'no new lines there is no percentage');
  assert.deepEqual(windowNulls(now, null, false), {}, 'no previous read no window');
});
test('derived metric: safe arithmetic', () => {
  assert.equal(evalArithmetic('null_count / count', { null_count: 5, count: 10 }), 0.5);
  assert.equal(evalArithmetic('process.exit()', {}), null);
  assert.equal(evalArithmetic('1 / 0', {}), null);
});
