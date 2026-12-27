// Account Console › Usage (DAT-248, ACC-20), on the actual report of GET /v1/usage.
// - "Consumption (Legacy)" means the old view of the reference, one line per day and per measure (date, measurement, quantity, unit), with CSV.
// - "Setup dashboard": a real dashboard (saved queries + widgets) with the use of the period. Datacube has no system tables
//   (system.billing.usage) to view live; queries take the numbers of the report now as lines (VALUES), and the text of the dashboard
//   says that. To update, the person deletes the dashboard and runs Setup dashboard again.
import {phrase} from '../core/i18n.js';
export const USAGE_DASHBOARD_TITLE = 'Datacube usage';

export const LEGACY_MEASURES = Object.freeze([
  ['queries', phrase('Queries'), 'queries'], ['queryMillis', phrase('Query time'), 'ms'], ['computeHours', phrase('Compute'), 'hours'],
  ['jobRuns', phrase('Job runs'), 'runs'], ['tessCalls', phrase('Tess calls'), 'calls'], ['tessTokens', phrase('Tess tokens'), 'tokens'], ['tessCostUsd', phrase('Tess cost'), 'USD'],
]);
const measureValue = (day, key) => key === 'tessTokens' ? (day.tessInputTokens ?? 0) + (day.tessOutputTokens ?? 0) : day[key];

// Lines in the old format, from the younger day to the older. Cost of unmeasured Tess (null) does not turn line with zero.
export function legacyRows(report, measure = '') {
  const out = [];
  for (const day of [...(report?.days ?? [])].reverse()) for (const [key, label, unit] of LEGACY_MEASURES) {
    if (measure && measure !== key) continue;
    const value = measureValue(day, key);
    if (value === null || value === undefined) continue;
    out.push({date: day.date, measure: key, label, quantity: value, unit});
  }
  return out;
}
const csvCell = value => { let s = String(value ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const legacyCsv = rows => [['date', 'measure', 'quantity', 'unit'], ...rows.map(r => [r.date, r.label, r.quantity, r.unit])].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

const number = value => { const n = Number(value); if (!Number.isFinite(n)) throw new Error(phrase('The usage report has an invalid number.')); return String(n); };
const COLUMNS = 'day, queries, query_seconds, compute_hours, job_runs, tess_calls, tess_tokens, tess_cost_usd';
function usageCte(report) {
  const rows = (report?.days ?? []).map(d => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.date))) throw new Error(phrase('The usage report has an invalid date.'));
    return `(DATE '${d.date}', ${number(d.queries)}, ${number((d.queryMillis ?? 0) / 1000)}, ${number(d.computeHours)}, ${number(d.jobRuns)}, ${number(d.tessCalls)}, ${number((d.tessInputTokens ?? 0) + (d.tessOutputTokens ?? 0))}, ${d.tessCostUsd === null || d.tessCostUsd === undefined ? 'CAST(NULL AS DOUBLE)' : number(d.tessCostUsd)})`;
  });
  if (!rows.length) throw new Error(phrase('There is no usage to build a dashboard from.'));
  return `WITH usage AS (SELECT * FROM (VALUES ${rows.join(', ')}) AS v(${COLUMNS}))`;
}
// The queries and widgets of the dashboard; refs come from saved queries (key -> ref).
export function usageDashboardPlan(report) {
  const cte = usageCte(report);
  return [
    {key: 'total_queries', title: phrase('Total queries'), kind: 'counter', sql: `${cte} SELECT sum(queries) AS queries FROM usage`, mapping: {value: 'queries'}},
    {key: 'total_compute', title: phrase('Compute hours'), kind: 'counter', sql: `${cte} SELECT round(sum(compute_hours), 2) AS compute_hours FROM usage`, mapping: {value: 'compute_hours'}},
    {key: 'total_jobs', title: phrase('Job runs'), kind: 'counter', sql: `${cte} SELECT sum(job_runs) AS job_runs FROM usage`, mapping: {value: 'job_runs'}},
    {key: 'tess_cost', title: phrase('Tess cost (USD)'), kind: 'counter', sql: `${cte} SELECT round(sum(tess_cost_usd), 2) AS tess_cost_usd FROM usage`, mapping: {value: 'tess_cost_usd'}},
    {key: 'queries_by_day', title: phrase('Queries per day'), kind: 'line', sql: `${cte} SELECT day, queries FROM usage ORDER BY day`, mapping: {x: 'day', y: ['queries']}},
    {key: 'compute_by_day', title: phrase('Compute hours per day'), kind: 'bar', sql: `${cte} SELECT day, compute_hours FROM usage ORDER BY day`, mapping: {x: 'day', y: ['compute_hours']}},
    {key: 'jobs_by_day', title: phrase('Job runs per day'), kind: 'bar', sql: `${cte} SELECT day, job_runs FROM usage ORDER BY day`, mapping: {x: 'day', y: ['job_runs']}},
    {key: 'tess_by_day', title: phrase('Tess tokens per day'), kind: 'line', sql: `${cte} SELECT day, tess_tokens FROM usage ORDER BY day`, mapping: {x: 'day', y: ['tess_tokens']}},
  ];
}
export function usageDashboardDoc(report, plan, refs, generatedAt) {
  const note = phrase`Usage of this workspace from ${report.from} to ${report.to} (UTC), taken from the usage report at ${generatedAt}. `
    + phrase('The numbers are a snapshot: to refresh them, delete this dashboard and run Setup dashboard again. Compute has no price in a self-hosted installation; Tess cost is what the provider reported.');
  const widgets = plan.map(q => ({id: 'widget-' + q.key.replace(/_/g, '-'), title: q.title, kind: q.kind, query: refs[q.key], mapping: q.mapping}));
  return {title: USAGE_DASHBOARD_TITLE, pages: [{id: 'page-usage', title: phrase('Usage'), widgets: [{id: 'widget-note', title: phrase('About this dashboard'), kind: 'text', markdown: note}, ...widgets]}]};
}
