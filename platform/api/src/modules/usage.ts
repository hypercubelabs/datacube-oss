// GET /v1/usage: real workspace consumption, one day per line (UTC), for Account Console › Usage.
// Project decision (01/11/2026): Real use and cost of Tess. Nothing is estimated here:
// - consultations: executions (fundacao.runs) created on the day and the time of those who finished;
// - computing: life hours of processes (fundacao.compute_processes) created on the day, until the last sign of life;
// - jobs: executions (jobs.job_runs) created on the day;
// - Tess: calls (tess.invocations) of the day, tokens and cost in US$ informed by the provider; cost null if none was measured.
// Only workspace administrators; the others receive 404, as in /v1/workspace-settings.
import { Refusal, assertValid } from '@datacube/contracts-ts';
import type { UsageReport } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { workspaceAdminGate } from '../admin-gate.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

// Cost of a Tess call: the router records `usage.costUsd` as decimal in text ("0.0123", costKind "observed");
// accept number as well. Anything else (null, not_measured) does not count. Unique font for Usage and Budgets.
export const TESS_COST_SQL = `CASE WHEN jsonb_typeof(usage->'costUsd') IN ('number', 'string') AND (usage->>'costUsd') ~ '^[0-9]+([.][0-9]+)?$' THEN (usage->>'costUsd')::numeric END`;

const USAGE_SQL = `
WITH days AS (
  SELECT generate_series(($3::date - ($4::int - 1)), $3::date, interval '1 day')::date AS day
), q AS (
  SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*)::bigint AS n,
         coalesce(sum(floor(extract(epoch FROM finished_at - created_at) * 1000)) FILTER (WHERE finished_at IS NOT NULL), 0)::bigint AS ms
    FROM fundacao.runs WHERE tenant_id = $1 AND workspace_id = $2 AND created_at >= ($3::date - ($4::int - 1)) AND created_at < ($3::date + 1)
   GROUP BY 1
), c AS (
  SELECT (created_at AT TIME ZONE 'UTC')::date AS day, coalesce(sum(extract(epoch FROM greatest(heartbeat_at - created_at, interval '0'))), 0) / 3600.0 AS hours
    FROM fundacao.compute_processes WHERE tenant_id = $1 AND workspace_id = $2 AND created_at >= ($3::date - ($4::int - 1)) AND created_at < ($3::date + 1)
   GROUP BY 1
), j AS (
  SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*)::bigint AS n
    FROM jobs.job_runs WHERE tenant_id = $1 AND workspace_id = $2 AND created_at >= ($3::date - ($4::int - 1)) AND created_at < ($3::date + 1)
   GROUP BY 1
), t AS (
  SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*)::bigint AS n,
         coalesce(sum(CASE WHEN jsonb_typeof(usage->'inputTokens') = 'number' THEN (usage->>'inputTokens')::numeric END), 0)::bigint AS input,
         coalesce(sum(CASE WHEN jsonb_typeof(usage->'outputTokens') = 'number' THEN (usage->>'outputTokens')::numeric END), 0)::bigint AS output,
         sum(${TESS_COST_SQL}) AS cost
    FROM tess.invocations WHERE tenant_id = $1 AND workspace_id = $2 AND created_at >= ($3::date - ($4::int - 1)) AND created_at < ($3::date + 1)
   GROUP BY 1
)
SELECT to_char(days.day, 'YYYY-MM-DD') AS date,
       coalesce(q.n, 0)::text AS queries, coalesce(q.ms, 0)::text AS query_millis, coalesce(c.hours, 0)::float8 AS compute_hours,
       coalesce(j.n, 0)::text AS job_runs, coalesce(t.n, 0)::text AS tess_calls, coalesce(t.input, 0)::text AS tess_input,
       coalesce(t.output, 0)::text AS tess_output, t.cost::float8 AS tess_cost
  FROM days LEFT JOIN q USING (day) LEFT JOIN c USING (day) LEFT JOIN j USING (day) LEFT JOIN t USING (day)
 ORDER BY days.day`;

const today = () => new Date().toISOString().slice(0, 10);
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

export function parseDays(value: unknown): number {
  if (value === undefined) return 30;
  const n = typeof value === 'string' && /^[0-9]{1,3}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 90) throw new Refusal(400, 'invalid_schema', [{ field: 'days', reason: 'invalid' }]);
  return n;
}

const usage: ApiModule = {
  name: 'usage',
  register(app, context) {
    app.get('/v1/usage', { onRequest: authenticate(context) }, async (req, reply) => {
      const days = parseDays((req.query as Record<string, unknown> | undefined)?.days);
      const result = await withIdentity(context, req, sessionRequirement, async ({ security, session, identity }) => {
        const p = identity.principal;
        if (!await workspaceAdminGate(session, identity, security.policy, req.id, 'operacao.usage.read', 'read')) return null;
        const to = today();
        const rows = (await session.query<Record<string, string | number | null>>(USAGE_SQL, [session.tenantId, p.workspaceId, to, days])).rows;
        return assertValid<UsageReport>('UsageReport', {
          from: String(rows[0]?.date ?? to), to,
          days: rows.map(r => ({
            date: String(r.date), queries: Number(r.queries), queryMillis: Number(r.query_millis), computeHours: round(Number(r.compute_hours), 4),
            jobRuns: Number(r.job_runs), tessCalls: Number(r.tess_calls), tessInputTokens: Number(r.tess_input), tessOutputTokens: Number(r.tess_output),
            tessCostUsd: r.tess_cost === null ? null : round(Number(r.tess_cost), 6),
          })),
        });
      });
      if (!result) throw new Refusal(404, 'not_found');
      return reply.send(result);
    });
  },
};

export default usage;
