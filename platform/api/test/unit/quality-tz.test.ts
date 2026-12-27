import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunkRows, metricRows, metricTableNames } from '../../src/quality/publish.ts';
import { fromWallClock, nextOccurrenceInZone, validTimeZone, wallClock } from '../../src/quality/tz.ts';

test('IANA zone: validates actual names and invented refusal', () => {
  assert.ok(validTimeZone('UTC') && validTimeZone('America/Sao_Paulo') && validTimeZone('Asia/Kolkata'));
  assert.ok(!validTimeZone('Marte/Fobos') && !validTimeZone('(UTC+00:00) UTC'));
});
test('cron rated in the chosen spindle', () => {
  const after = new Date('2026-10-28T12:00:00Z');
  assert.equal(nextOccurrenceInZone('0 9 * * *', after, 'UTC').toISOString(), '2026-10-29T09:00:00.000Z');
  // São Paulo has used UTC−3 year-round since 2019. After 12:00 UTC, the next local 09:00 occurs the following day.
  assert.equal(nextOccurrenceInZone('0 9 * * *', after, 'America/Sao_Paulo').toISOString(), '2026-10-29T12:00:00.000Z');
  assert.equal(nextOccurrenceInZone('30 8 * * *', after, 'Asia/Kolkata').toISOString(), '2026-10-29T03:00:00.000Z', 'UTC+5:30 without full time');
});
test('Daylighttime: spring jump skips nonexistent time; summer and winter have different shifts', () => {
  // New York: 2026-03-08 02:30 local does not exist (02:00 jump to 03:00)
  assert.equal(fromWallClock(Date.UTC(2026, 2, 8, 2, 30), 'America/New_York'), null);
  const next = nextOccurrenceInZone('30 2 * * *', new Date('2026-03-07T12:00:00Z'), 'America/New_York');
  assert.equal(next.toISOString(), '2026-03-09T06:30:00.000Z', 'on the day of the jump there is no 02:30; follow the next day (EDT, UTC-4)');
  assert.equal(nextOccurrenceInZone('0 12 * * *', new Date('2026-01-10T00:00:00Z'), 'America/New_York').toISOString(), '2026-01-10T17:00:00.000Z', 'EST, UTC-5');
  assert.equal(nextOccurrenceInZone('0 12 * * *', new Date('2026-07-10T00:00:00Z'), 'America/New_York').toISOString(), '2026-07-10T16:00:00.000Z', 'EDT, UTC-4');
  assert.equal(wallClock(Date.UTC(2026, 6, 10, 16), 'America/New_York'), Date.UTC(2026, 6, 10, 12));
});
test('metric tables: reference names fit 63 characters, lines in decimal(18,6)', () => {
  assert.deepEqual(metricTableNames('vendas'), { profile: 'vendas_profile_metrics', drift: 'vendas_drift_metrics' });
  const long = metricTableNames('a'.repeat(63));
  assert.ok(long.profile.length === 63 && long.profile.endsWith('_profile_metrics') && long.drift.length === 63);
  const rows = metricRows([{ window: null, granularity: null, column: 'x', slice: null, metric: 'avg', value: 1.5, text: null }, { window: null, granularity: null, column: 'x', slice: null, metric: 'max', value: 1e15, text: null }], 'r1', new Date('2026-10-28T00:00:00Z'));
  assert.equal(rows[0]![7], '1.500000');
  assert.deepEqual([rows[1]![7], rows[1]![8]], [null, '1000000000000000'], 'What does not fit goes in full');
});
test('published lines travel in parameters up to 90 thousand characters', () => {
  const rows = Array.from({ length: 4000 }, (_, n) => ['refresh', '2026-10-28T00:00:00.000Z', null, null, 'coluna_' + n, null, 'null_count', '0.000000', null]);
  const parts = chunkRows(rows);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 100_000));
  assert.equal(parts.flatMap(p => JSON.parse(p)).length, 4000);
  assert.deepEqual(chunkRows([]), ['[]']);
});
