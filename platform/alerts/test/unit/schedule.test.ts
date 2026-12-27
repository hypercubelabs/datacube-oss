import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSchedule, firstDue, nextDue, quartzToCron } from '../../src/schedule.ts';

test('Reference quartz turns the five-field scheduler cron', () => {
  assert.equal(quartzToCron('0 0 9 ? * MON-FRI'), '0 9 * * 1-5');
  assert.equal(quartzToCron('0 30 8 1 * ?'), '30 8 1 * *');
  assert.equal(quartzToCron('0 0/15 * * * ?'), '0/15 * * * *');
  assert.equal(quartzToCron('0 0 6 ? JAN,JUL 2'), '0 6 * 1,7 1');
  assert.equal(quartzToCron('0 0 12 ? * 1'), '0 12 * * 0');
  for (const bad of ['30 0 9 * * ?', '0 0 9 ? * ?', '0 0 9 L * ?', '0 0 9 ? * 2#1', '0 0 9 * *', '0 0 9 ? * 8', '0 0 9 ? XYZ ?', '0 0 9 * * ? 2027']) assert.throws(() => quartzToCron(bad), bad);
});

test('schedule by interval or calendar, never both', () => {
  assert.equal(checkSchedule({ startAt: '2026-10-23T12:00:00Z', intervalSeconds: 60 }), null);
  assert.equal(checkSchedule({ quartzCron: '0 0 9 ? * *', timezone: 'America/Sao_Paulo' }), '0 9 * * *');
  assert.throws(() => checkSchedule({ startAt: '2026-10-23T12:00:00Z', intervalSeconds: 60, quartzCron: '0 0 9 ? * *', timezone: 'UTC' }));
  assert.throws(() => checkSchedule({ quartzCron: '0 0 9 ? * *' }));
  assert.throws(() => checkSchedule({ intervalSeconds: 60 }));
  assert.throws(() => checkSchedule({ quartzCron: '0 0 9 ? * *', timezone: 'Mars/Olympus' }));
});

test('next evaluation on the chosen spindle clock', () => {
  // 09:00 in São Paulo (UTC-3) is 12:00 UTC.
  const daily = { quartzCron: '0 0 9 ? * *', timezone: 'America/Sao_Paulo' };
  assert.equal(nextDue(daily, new Date('2026-11-02T11:00:00Z')).toISOString(), '2026-11-02T12:00:00.000Z');
  assert.equal(nextDue(daily, new Date('2026-11-02T12:00:00Z')).toISOString(), '2026-11-03T12:00:00.000Z');
  // Month: day 1 of each month at 08:30 UTC.
  const monthly = { quartzCron: '0 30 8 1 * ?', timezone: 'UTC' };
  assert.equal(nextDue(monthly, new Date('2026-11-02T00:00:00Z')).toISOString(), '2026-12-01T08:30:00.000Z');
  // New York Summer Time: 02:30 of 08/03/2026 does not exist and jumps to the next day; 01:30 of 01/11/2026 is worth the first.
  assert.equal(nextDue({ quartzCron: '0 30 2 ? * *', timezone: 'America/New_York' }, new Date('2026-03-08T05:00:00Z')).toISOString(), '2026-03-09T06:30:00.000Z');
  assert.equal(nextDue({ quartzCron: '0 30 1 ? * *', timezone: 'America/New_York' }, new Date('2026-11-01T04:00:00Z')).toISOString(), '2026-11-01T05:30:00.000Z');
  // Range: startAt in the future is worth as first evaluation; in the past, the next point of the grid.
  const interval = { startAt: '2026-10-23T12:00:00Z', intervalSeconds: 60 };
  assert.equal(firstDue(interval, new Date('2026-10-23T11:00:00Z')).toISOString(), '2026-10-23T12:00:00.000Z');
  assert.equal(firstDue(interval, new Date('2026-10-23T12:04:30Z')).toISOString(), '2026-10-23T12:05:00.000Z');
});
