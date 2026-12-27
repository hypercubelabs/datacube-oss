// Alert schedule. Range (intervalSeconds + startAt) or reference Quartz calendar (quartzCron + timezone IANA), which covers
// Month and "Show cron syntax". Quartz turns the numerical chron of five fields of the Jobs scheduler, evaluated in
// spindle wall clock and returned in UTC (summer time: time that does not exist jump; repeat time is worth the first).
import { Refusal } from '@datacube/contracts-ts';
import type { AlertSchedule } from '@datacube/contracts-ts';
import { nextOccurrence } from '@datacube/jobs/cron';

const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field: `schedule.${field}`, reason: 'invalid' }]);
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const PART = /^(\*|\d+(?:-\d+)?)(?:\/\d+)?$/;
function names(field: string, list: string[], offset: number): string {
  return field.toUpperCase().replace(/[A-Z]{3}/g, name => { const at = list.indexOf(name); if (at < 0) throw invalid('quartzCron'); return String(at + offset); });
}
/** Quartz (seconds minutes hours dia-do-m month dia-da-semana [year]) for the cron of five fields; only second 0 and no L, W or #. */
export function quartzToCron(quartz: string): string {
  const parts = quartz.trim().split(/\s+/);
  if (parts.length < 6 || parts.length > 7 || parts[0] !== '0' || (parts[6] !== undefined && parts[6] !== '*')) throw invalid('quartzCron');
  let [, minute, hour, dom, month, dow] = parts as [string, string, string, string, string, string];
  if (dom === '?' && dow === '?') throw invalid('quartzCron');
  dom = dom === '?' ? '*' : dom;
  month = names(month, MONTHS, 1);
  // Quartz counts Sunday as 1; the scheduler cron, as 0.
  dow = dow === '?' || dow === '*' ? '*' : names(dow, DAYS, 1).split(',').map(item => {
    const [range, step] = item.split('/');
    return range === '*' ? item : range!.split('-').map(n => { const v = Number(n); if (!Number.isInteger(v) || v < 1 || v > 7) throw invalid('quartzCron'); return String(v - 1); }).join('-') + (step ? `/${step}` : '');
  }).join(',');
  const cron = [minute, hour, dom, month, dow].join(' ');
  if (!cron.split(' ').every(field => field.split(',').every(p => PART.test(p)))) throw invalid('quartzCron');
  return cron;
}
const formats = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formats.get(zone);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); formats.set(zone, f); }
  return f;
}
export function validTimeZone(zone: string): boolean { try { formatter(zone); return true; } catch { return false; } }
const wallClock = (t: number, zone: string): number => {
  const p = Object.fromEntries(formatter(zone).formatToParts(new Date(t)).map(x => [x.type, Number(x.value)])) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
};
function fromWallClock(wall: number, zone: string): number | null {
  let guess = wall - (wallClock(wall, zone) - wall);
  guess = wall - (wallClock(guess, zone) - guess);
  if (wallClock(guess, zone) !== wall) return null;
  const earlier = guess - 3_600_000;
  return wallClock(earlier, zone) === wall ? earlier : guess;
}
/** Checks the calendar form: exactly range or calendar. Returns the cron of five fields when it is calendar. */
export function checkSchedule(schedule: AlertSchedule): string | null {
  const interval = schedule.intervalSeconds !== undefined || schedule.startAt !== undefined, calendar = schedule.quartzCron !== undefined || schedule.timezone !== undefined;
  if (interval === calendar) throw invalid(interval ? 'quartzCron' : 'intervalSeconds');
  if (interval) { if (schedule.intervalSeconds === undefined || schedule.startAt === undefined) throw invalid('intervalSeconds'); return null; }
  if (schedule.quartzCron === undefined || schedule.timezone === undefined) throw invalid('quartzCron');
  if (!validTimeZone(schedule.timezone)) throw invalid('timezone');
  const cron = quartzToCron(schedule.quartzCron);
  nextOccurrence(cron, new Date());
  return cron;
}
/** Next evaluation after `now`. Range: next point of grid from startAt (delay does not generate replacement). */
export function nextDue(schedule: AlertSchedule, now: Date): Date {
  const cron = checkSchedule(schedule);
  if (cron === null) {
    const start = Date.parse(schedule.startAt!), interval = schedule.intervalSeconds! * 1000;
    return new Date(start + Math.max(0, Math.floor((now.getTime() - start) / interval) + 1) * interval);
  }
  const zone = schedule.timezone!;
  if (zone === 'UTC') return nextOccurrence(cron, now);
  let cursor = new Date(wallClock(now.getTime(), zone));
  for (let n = 0; n < 12; n++) {
    const wall = nextOccurrence(cron, cursor), instant = fromWallClock(wall.getTime(), zone);
    if (instant !== null && instant > now.getTime()) return new Date(instant);
    cursor = wall;
  }
  throw invalid('quartzCron');
}
/** First evaluation of a new alert or agenda changed: startAt in the future is worth; in the past, the next point. */
export function firstDue(schedule: AlertSchedule, now: Date): Date {
  if (checkSchedule(schedule) === null && Date.parse(schedule.startAt!) > now.getTime()) return new Date(schedule.startAt!);
  return nextDue(schedule, now);
}
/** New alert: by interval, the first evaluation is startAt (in the past, evaluates in the next tick); by calendar, the next occurrence. */
export function createdDue(schedule: AlertSchedule, now: Date): Date {
  return checkSchedule(schedule) === null ? new Date(schedule.startAt!) : nextDue(schedule, now);
}
