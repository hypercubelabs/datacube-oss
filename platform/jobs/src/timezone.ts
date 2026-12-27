// DAT-103 (Moved to @datacube/jobs in DAT-276, for dashboard schedules to use the same calculation): cron rated in the IANA zone chosen ("Schedule timezone" of reference). The five-field numerical cron is that of the Jobs scheduler
// (nextOccurrence, in "wall clock"); here the wall clock is that of the spindle and the resulting instant returns to UTC, treating the summer time.
import { Refusal } from '@datacube/contracts-ts';
import { latestOccurrence, nextOccurrence } from './cron.ts';

const formats = new Map<string, Intl.DateTimeFormat>();
export function validTimeZone(zone: string): boolean {
  if (zone === 'UTC') return true;
  try { formatter(zone); return true; } catch { return false; }
}
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formats.get(zone);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); formats.set(zone, f); }
  return f;
}
/** `t` time zone wall clock, written as UTC milliseconds of the same fields. */
export function wallClock(t: number, zone: string): number {
  const p = Object.fromEntries(formatter(zone).formatToParts(new Date(t)).map(x => [x.type, Number(x.value)])) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}
/** Instante UTC whose wall clock in the spindle is `wall`; null when this time does not exist (summer time jump). In the repetition chooses the first occurrence. */
export function fromWallClock(wall: number, zone: string): number | null {
  let guess = wall - (wallClock(wall, zone) - wall);
  guess = wall - (wallClock(guess, zone) - guess);
  if (wallClock(guess, zone) === wall) {
    const earlier = guess - 3_600_000;
    return wallClock(earlier, zone) === wall ? earlier : guess;
  }
  return null;
}
/** Last occurrence won in the spindle (including in the exact minute), for the scheduled execution milestone; summer skipped time is ignored. */
export function latestOccurrenceInZone(cron: string, at: Date, zone: string): Date {
  if (!validTimeZone(zone)) throw new Refusal(400, 'invalid_schema', [{ field: 'schedule.timezone', reason: 'invalid' }]);
  if (zone === 'UTC') return latestOccurrence(cron, at);
  let cursor = new Date(wallClock(at.getTime(), zone));
  for (let n = 0; n < 12; n++) {
    const wall = latestOccurrence(cron, cursor), instant = fromWallClock(wall.getTime(), zone);
    if (instant !== null && instant <= at.getTime()) return new Date(instant);
    cursor = new Date(wall.getTime() - 60_000);
  }
  throw new Refusal(400, 'invalid_schema', [{ field: 'schedule.cron', reason: 'invalid' }]);
}
export function nextOccurrenceInZone(cron: string, after: Date, zone: string): Date {
  if (!validTimeZone(zone)) throw new Refusal(400, 'invalid_schema', [{ field: 'schedule.timezone', reason: 'invalid' }]);
  if (zone === 'UTC') return nextOccurrence(cron, after);
  let cursor = new Date(wallClock(after.getTime(), zone));
  for (let n = 0; n < 12; n++) {
    const wall = nextOccurrence(cron, cursor), instant = fromWallClock(wall.getTime(), zone);
    if (instant !== null && instant > after.getTime()) return new Date(instant);
    cursor = wall;
  }
  throw new Refusal(400, 'invalid_schema', [{ field: 'schedule.cron', reason: 'invalid' }]);
}
