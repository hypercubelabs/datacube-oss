import { Refusal } from '@datacube/contracts-ts';

const invalid = () => new Refusal(400, 'invalid_schema', [{ field: 'schedule.cron', reason: 'invalid' }]);
function field(text: string, min: number, max: number): number[] {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw invalid();
    const step = match[2] === undefined ? 1 : Number(match[2]);
    const range = match[1] === '*' ? [min, max] : match[1]!.split('-').map(Number);
    const start = range[0]!;
    const end = range[1] ?? (match[2] === undefined ? start : max);
    if (!Number.isSafeInteger(step) || step < 1 || step > max - min + 1 || start < min || end > max || start > end) throw invalid();
    for (let value = start; value <= end; value += step) values.add(value);
  }
  if (!values.size) throw invalid();
  return [...values].sort((a, b) => a - b);
}

/** Five-field numerical Cron, UTC, Sunday=0. DOM/DOW restricted use or.
 * Search for dias/horas/minutos allowed; do not scan millions of minutes for annual cron.
 */
function occurrence(cron: string, after: Date, direction: 1 | -1): Date {
  if (typeof cron !== 'string' || cron.length > 128 || !Number.isFinite(after.getTime())) throw invalid();
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) throw invalid();
  const minutes = field(parts[0]!, 0, 59);
  const hours = field(parts[1]!, 0, 23);
  const days = field(parts[2]!, 1, 31);
  const months = field(parts[3]!, 1, 12);
  const weekdays = field(parts[4]!, 0, 6);
  if (direction === -1) { hours.reverse(); minutes.reverse(); }
  const day = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate()));
  for (let count = 0; count < 366 * 8; count++, day.setUTCDate(day.getUTCDate() + direction)) {
    if (!months.includes(day.getUTCMonth() + 1)) continue;
    const dom = days.includes(day.getUTCDate());
    const dow = weekdays.includes(day.getUTCDay());
    const matches = parts[2] === '*' ? dow : parts[4] === '*' ? dom : dom || dow;
    if (!matches) continue;
    for (const hour of hours) for (const minute of minutes) {
      const next = new Date(day.getTime() + hour * 3_600_000 + minute * 60_000);
      if (direction === 1 ? next > after : next <= after) return next;
    }
  }
  throw invalid();
}
export const nextOccurrence = (cron: string, after: Date): Date => occurrence(cron, after, 1);
/** Last occurrence won, including at the exact minute; without going through the delay queue. */
export const latestOccurrence = (cron: string, at: Date): Date => occurrence(cron, at, -1);
