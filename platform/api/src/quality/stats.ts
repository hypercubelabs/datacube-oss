// DAT-103: pure calculation of quality (no database, no global clock). Nothing invented: without enough history the result is `training`.
export const minCommits = 5;
export const minBuckets = 3;
export const minNullHistory = 5;
export const dayMs = 86_400_000;
export const maxSliceValues = 50;
export const maxNullColumns = 100;

export type CheckStatus = 'healthy' | 'unhealthy' | 'training';
export interface Point { at: string; observed: number | null; expectedLow: number | null; expectedHigh: number | null }

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
export function meanStd(xs: number[]): { mean: number; std: number } {
  if (!xs.length) return { mean: 0, std: 0 };
  const mean = sum(xs) / xs.length;
  return { mean, std: Math.sqrt(sum(xs.map(x => (x - mean) ** 2)) / xs.length) };
}

export interface FreshnessResult { status: CheckStatus; lastCommitAt: string | null; minutesSince: number | null; typicalMinutes: number | null; expectedAt: string | null; limitAt: string | null; series: Point[] }
/** Model by table on commit history: typical (median) interval plus robust tolerance (MAD). Too late = unhealthy. */
export function evalFreshness(commits: Date[], now: Date): FreshnessResult {
  const times = commits.map(c => c.getTime()).sort((a, b) => a - b);
  const last = times.at(-1);
  const intervals = times.slice(1).map((t, n) => (t - times[n]!) / 60_000);
  const series = freshnessSeries(times, intervals, now, null);
  if (last === undefined) return { status: 'training', lastCommitAt: null, minutesSince: null, typicalMinutes: null, expectedAt: null, limitAt: null, series };
  const minutesSince = Math.max(0, (now.getTime() - last) / 60_000);
  if (times.length < minCommits) return { status: 'training', lastCommitAt: new Date(last).toISOString(), minutesSince, typicalMinutes: null, expectedAt: null, limitAt: null, series };
  const typical = median(intervals), tolerance = freshnessTolerance(intervals, typical);
  const expectedAt = last + typical * 60_000, limitAt = last + (typical + tolerance) * 60_000;
  return { status: now.getTime() > limitAt ? 'unhealthy' : 'healthy', lastCommitAt: new Date(last).toISOString(), minutesSince, typicalMinutes: typical, expectedAt: new Date(expectedAt).toISOString(), limitAt: new Date(limitAt).toISOString(), series: freshnessSeries(times, intervals, now, typical + tolerance) };
}
function freshnessTolerance(intervals: number[], typical: number): number {
  const mad = median(intervals.map(x => Math.abs(x - typical)));
  return Math.max(3 * 1.4826 * mad, 0.5 * typical, 5);
}
function freshnessSeries(times: number[], intervals: number[], now: Date, limit: number | null): Point[] {
  const from = now.getTime() - 7 * dayMs;
  return times.slice(1).flatMap((t, n) => t >= from ? [{ at: new Date(t).toISOString(), observed: intervals[n]!, expectedLow: limit === null ? null : 0, expectedHigh: limit }] : []);
}

export interface Observation { at: Date; written: number }
export interface CompletenessResult { status: CheckStatus; rows24h: number; expectedLow: number | null; expectedHigh: number | null; series: Point[] }
/** Lines written in the last 24 h against the range of the previous daily blocks (mean ± 3 deviations). Few blocks = training. */
export function evalCompleteness(observations: Observation[], now: Date): CompletenessResult {
  const t = now.getTime();
  const rows24h = sum(observations.filter(o => o.at.getTime() > t - dayMs && o.at.getTime() <= t).map(o => o.written));
  if (!observations.length) return { status: 'training', rows24h, expectedLow: null, expectedHigh: null, series: [] };
  const first = Math.min(...observations.map(o => o.at.getTime()));
  const buckets: number[] = [];
  for (let d = 1; d <= 14; d++) {
    const end = t - dayMs * d, start = end - dayMs;
    if (start < first - dayMs) break;
    buckets.push(sum(observations.filter(o => o.at.getTime() > start && o.at.getTime() <= end).map(o => o.written)));
  }
  const series = completenessSeries(observations, now, null);
  if (buckets.length < minBuckets) return { status: 'training', rows24h, expectedLow: null, expectedHigh: null, series };
  const { mean, std } = meanStd(buckets);
  const low = Math.max(0, Math.floor(mean - 3 * std)), high = Math.ceil(mean + 3 * std);
  return { status: mean > 0 && rows24h < low ? 'unhealthy' : 'healthy', rows24h, expectedLow: low, expectedHigh: high, series: completenessSeries(observations, now, [low, high]) };
}
function completenessSeries(observations: Observation[], now: Date, range: [number, number] | null): Point[] {
  const t = now.getTime();
  return Array.from({ length: 7 }, (_, n) => {
    const end = t - dayMs * (6 - n), start = end - dayMs;
    return { at: new Date(end).toISOString(), observed: sum(observations.filter(o => o.at.getTime() > start && o.at.getTime() <= end).map(o => o.written)), expectedLow: range?.[0] ?? null, expectedHigh: range?.[1] ?? null };
  });
}

/** Lines written by observed commit: overwrite counts the entire table; append, the increase on the previous observation. The first observation is only base. */
export function writtenObservations(totals: Array<{ at: Date; total: number; operation: string | null }>): Observation[] {
  const sorted = [...totals].sort((a, b) => a.at.getTime() - b.at.getTime());
  return sorted.slice(1).map((o, n) => ({ at: o.at, written: o.operation === 'overwrite' ? o.total : Math.max(0, o.total - sorted[n]!.total) }));
}

export interface NullResult { status: CheckStatus; column: string; percent: number; expectedHigh: number | null; series: Point[] }
export function evalNull(column: string, percent: number, history: Array<{ at: Date; percent: number }>, now: Date): NullResult {
  const series: Point[] = history.filter(h => h.at.getTime() >= now.getTime() - 7 * dayMs).map(h => ({ at: h.at.toISOString(), observed: h.percent, expectedLow: null, expectedHigh: null }));
  if (history.length < minNullHistory) return { status: 'training', column, percent, expectedHigh: null, series };
  const { mean, std } = meanStd(history.map(h => h.percent));
  const high = Math.min(100, mean + Math.max(3 * std, 1));
  return { status: percent > high ? 'unhealthy' : 'healthy', column, percent, expectedHigh: high, series: series.map(p => ({ ...p, expectedHigh: high })) };
}

/**
 * * Percent null only from commit lines of the last 24 hours. Datacube has no line-by-line instant column, so the window comes from the difference
 * between accumulated counts: null and now minus leitura-base lines (the last of at least 24 h ago, or the oldest). Exactly for appends; if
 * there was overwrite in the window, commit lines are the whole table. No new rows in the window there is no percentage (the column is not evaluated).
 */
export function windowNulls(now: { total: number; nulls: Record<string, number> }, base: { total: number; nulls: Record<string, number> } | null, overwritten: boolean): Record<string, number> {
  const out: Record<string, number> = {};
  const rows = overwritten || !base ? (base ? now.total : 0) : now.total - base.total;
  if (rows <= 0) return out;
  for (const [col, n] of Object.entries(now.nulls)) {
    const before = overwritten || !base ? 0 : base.nulls[col];
    if (before === undefined) continue;
    out[col] = Math.min(100, Math.max(0, ((n - before) / rows) * 100));
  }
  return out;
}
export function impactOf(tables: number, queries: number): 'high' | 'medium' | 'low' {
  return tables >= 5 || tables + queries >= 10 ? 'high' : tables + queries >= 3 ? 'medium' : 'low';
}

const q = (name: string) => '"' + name.replace(/"/g, '""') + '"';
const lit = (text: string) => "'" + text.replace(/'/g, "''") + "'";
/** A query, lines (scope, column, value, rows, nulls). Percentage null per column and count per slice value (LIMIT 51 reveals more than 50 values). */
export function scanSql(datasetId: string, columns: string[], slices: string[]): string {
  const from = q(datasetId);
  const parts = [`SELECT 'table' AS scope, CAST(NULL AS VARCHAR) AS col, CAST(NULL AS VARCHAR) AS val, count(*) AS n, CAST(0 AS BIGINT) AS nulls FROM ${from}`];
  for (const c of columns.slice(0, maxNullColumns)) parts.push(`SELECT 'null', ${lit(c)}, CAST(NULL AS VARCHAR), count(*), count(*) - count(${q(c)}) FROM ${from}`);
  for (const s of slices.filter(s => columns.includes(s))) parts.push(`(SELECT 'slice', ${lit(s)}, CAST(${q(s)} AS VARCHAR), count(*), CAST(0 AS BIGINT) FROM ${from} GROUP BY ${q(s)} ORDER BY 4 DESC, 3 LIMIT ${maxSliceValues + 1})`);
  return parts.join(' UNION ALL ');
}
/** `nulls` = accumulated count of zeros per column in the entire reading; the percentage of the last 24 h leaves `windowNulls`. */
export interface ScanData { total: number; nulls: Record<string, number>; slices: Record<string, Record<string, number>>; wholeTable: string[] }
type Cell = { type: string; value?: unknown };
const text = (c: Cell | undefined) => c && c.type !== 'null' ? String(c.value) : null;
export function parseScan(rows: Cell[][]): ScanData {
  const out: ScanData = { total: 0, nulls: {}, slices: {}, wholeTable: [] };
  for (const r of rows) {
    const scope = text(r[0]), col = text(r[1]), val = text(r[2]), n = Number(text(r[3]) ?? 0), nulls = Number(text(r[4]) ?? 0);
    if (scope === 'table') out.total = n;
    else if (scope === 'null' && col) out.nulls[col] = nulls;
    else if (scope === 'slice' && col) (out.slices[col] ??= {})[val ?? '(null)'] = n;
  }
  for (const [col, values] of Object.entries(out.slices)) if (Object.keys(values).length > maxSliceValues) { delete out.slices[col]; out.wholeTable.push(col); }
  return out;
}

const granularityMs: Record<string, number> = { '5 minutes': 300_000, '30 minutes': 1_800_000, '1 hour': 3_600_000, '1 day': dayMs, '1 week': 7 * dayMs, '2 weeks': 14 * dayMs, '3 weeks': 21 * dayMs, '4 weeks': 28 * dayMs };
export const granularityTruncate = (granularity: string, column: string): string => {
  const c = q(column);
  if (granularity === '1 month') return `date_trunc('month', ${c})`;
  if (granularity === '1 year') return `date_trunc('year', ${c})`;
  const ms = granularityMs[granularity] ?? dayMs;
  return `to_timestamp(floor(epoch(${c}) * 1000 / ${ms}) * ${ms} / 1000.0)`;
};
/** Numerical types gain mean, deviation, minimum and maximum; the others gain minimum and maximum textual types. */
export const numericTypes = new Set(['integer', 'decimal', 'double']);
export interface ProfileColumn { name: string; type: string }
export interface ProfilePlan { sql: string; granularity: string | null }
/** Metrics per column (and by window, in time series). Columns: window, column, slice, metric, numerical value, textual value. */
export function profileSql(datasetId: string, columns: ProfileColumn[], opts: { windowColumn?: string; granularity?: string; slice?: string }): string {
  const from = q(datasetId), win = opts.windowColumn && opts.granularity ? granularityTruncate(opts.granularity, opts.windowColumn) : null;
  const w = win ? `CAST(${win} AS VARCHAR)` : 'CAST(NULL AS VARCHAR)', g = win ? `GROUP BY ${win}` : '';
  const sl = opts.slice ? `CAST(${q(opts.slice)} AS VARCHAR)` : 'CAST(NULL AS VARCHAR)';
  const gb = [win, opts.slice ? q(opts.slice) : null].filter(Boolean);
  const group = gb.length ? `GROUP BY ${gb.join(', ')}` : g;
  const metric = (col: string | null, name: string, expr: string, textual = false) =>
    `SELECT ${w} AS win, ${col === null ? 'CAST(NULL AS VARCHAR)' : lit(col)} AS col, ${sl} AS sl, ${lit(name)} AS metric, ${textual ? 'CAST(NULL AS DOUBLE)' : `CAST(${expr} AS DOUBLE)`} AS num, ${textual ? `CAST(${expr} AS VARCHAR)` : 'CAST(NULL AS VARCHAR)'} AS txt FROM ${from} ${group}`;
  const parts = [metric(null, 'count', 'count(*)')];
  for (const c of columns.slice(0, 200)) {
    const name = q(c.name);
    parts.push(metric(c.name, 'null_count', `count(*) - count(${name})`), metric(c.name, 'distinct_count', `count(DISTINCT ${name})`));
    if (numericTypes.has(c.type)) parts.push(metric(c.name, 'min', `min(${name})`), metric(c.name, 'max', `max(${name})`), metric(c.name, 'avg', `avg(${name})`), metric(c.name, 'stddev', `stddev_pop(${name})`));
    else if (!['binary', 'geometry'].includes(c.type)) parts.push(metric(c.name, 'min', `min(${name})`, true), metric(c.name, 'max', `max(${name})`, true));
  }
  return parts.join(' UNION ALL ');
}
