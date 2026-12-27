import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { latestOccurrence, nextOccurrence } from '../../src/cron.ts';

test('cron UTC: exclusive moment, lists, intervals, turn and refusal of expression impossible', () => {
  const next = (cron: string, after = '2026-10-23T12:00:00.000Z') => nextOccurrence(cron, new Date(after)).toISOString();
  assert.equal(next('*/5 * * * *'), '2026-10-23T12:05:00.000Z');
  assert.equal(next('0 9 * * 1-5'), '2026-10-26T09:00:00.000Z');
  assert.equal(next('0,30 8-10/2 * * *'), '2026-10-24T08:00:00.000Z');
  assert.equal(next('0 0 29 2 *'), '2028-02-29T00:00:00.000Z');
  assert.equal(next('0 0 1 * 0'), '2026-10-25T00:00:00.000Z');
  assert.equal(next('* * * * *', '2026-12-31T23:59:59.999Z'), '2027-01-01T00:00:00.000Z');
  const latest = (cron: string, at: string) => latestOccurrence(cron, new Date(at)).toISOString();
  assert.equal(latest('*/5 * * * *', '2026-10-23T12:32:42Z'), '2026-10-23T12:30:00.000Z');
  assert.equal(latest('*/5 * * * *', '2026-10-23T12:30:00Z'), '2026-10-23T12:30:00.000Z');
  assert.equal(latest('0 0 29 2 *', '2026-10-23T12:30:00Z'), '2024-02-29T00:00:00.000Z');
  assert.equal(latest('0,30 8-10/2 * * *', '2026-10-23T10:20:00Z'), '2026-10-23T10:00:00.000Z');
  assert.equal(latest('0 0 1 * 0', '2026-10-23T10:20:00Z'), '2026-10-18T00:00:00.000Z');
  for (const cron of ['@daily', '0 0 * * * *', '60 * * * *', '*/0 * * * *', '0 0 31 2 *', '0 0 * * 7', '* * * * 5-1']) {
    assert.throws(() => next(cron), (e: unknown) => e instanceof Refusal && e.code === 'invalid_schema');
    assert.throws(() => latest(cron, '2026-10-23T12:30:00Z'), Refusal);
  }
});
