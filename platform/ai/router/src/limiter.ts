// Rate limits of AI Gateway (SRV-07): calls and tokens per minute, per endpoint and per user, in fixed window of 60 s.
// The count is on the database (tess.gateway_rate_windows): a INSERT ... ON CONFLICT UPDATE conditioned to the limit makes admit and count
// in one instruction, and Postgres serializes the instances by locking the line. No Redis. Closed failure: at the limit, the request is refused
// (429 + Retry-After) before any byte to the provider. Token limit: refuses when the window has reached the limit and adds the conservative
// reserve of the request (input + maximum output) when admitting, as the reference (which also only bar after bursting).
import type { TenantSession } from '@datacube/db';
import { retryAfterSeconds, windowStart } from './gateway-config.ts';
import type { ResolvedGateway } from './gateway-config.ts';

export interface LimiterEntry {
  endpoint: string;
  /** Who called (subjectId): `user` limit key. */
  subject: string;
  /** Order tokens reserve (input + maximum output). */
  tokens: number;
  limits: ResolvedGateway['rateLimits'];
  nowMs: number;
}
export type Admission = { ok: true } | { ok: false; retryAfterSeconds: number };
export interface Limiter { consume(entry: LimiterEntry): Promise<Admission> }

const endpointKey = '*';

/** Memory counter, with the same SQL rules: only for router testing and installation without seat. */
export function memoryLimiter(): Limiter {
  const windows = new Map<string, { calls: number; tokens: number }>();
  return {
    async consume(entry) {
      const start = windowStart(entry.nowMs);
      const taken: Array<{ key: string; tokens: number }> = [];
      for (const limit of entry.limits) {
        const key = `${entry.endpoint}\n${limit.key === 'endpoint' ? endpointKey : entry.subject}\n${start}`;
        const row = windows.get(key) ?? { calls: 0, tokens: 0 };
        const full = (limit.calls !== undefined && row.calls >= limit.calls) || (limit.tokens !== undefined && row.tokens >= limit.tokens);
        if (full) {
          for (const done of taken) { const back = windows.get(done.key)!; back.calls -= 1; back.tokens -= done.tokens; }
          return { ok: false, retryAfterSeconds: retryAfterSeconds(entry.nowMs) };
        }
        windows.set(key, { calls: row.calls + 1, tokens: row.tokens + entry.tokens });
        taken.push({ key, tokens: entry.tokens });
      }
      return { ok: true };
    },
  };
}

/** Counter in Postgres, within the short transaction that the router has already opened (tenant and identity workspace). */
export function sqlLimiter(session: TenantSession, workspaceId: string): Limiter {
  return {
    async consume(entry) {
      const start = new Date(windowStart(entry.nowMs));
      const taken: Array<{ subject: string }> = [];
      for (const limit of entry.limits) {
        const subject = limit.key === 'endpoint' ? endpointKey : entry.subject;
        const { rowCount } = await session.query(
          `INSERT INTO tess.gateway_rate_windows AS w (tenant_id, workspace_id, endpoint_id, subject, window_start, calls, tokens)
           VALUES ($1, $2, $3, $4, $5, 1, $6)
           ON CONFLICT (tenant_id, workspace_id, endpoint_id, subject, window_start)
           DO UPDATE SET calls = w.calls + 1, tokens = w.tokens + $6
           WHERE ($7::bigint IS NULL OR w.calls < $7) AND ($8::bigint IS NULL OR w.tokens < $8)`,
          [session.tenantId, workspaceId, entry.endpoint, subject, start, entry.tokens, limit.calls ?? null, limit.tokens ?? null]);
        if (rowCount === 0) {
          // The other limit has already counted this call: it undoes in the same transaction (which confirms refusal) so that the refusal does not spend his quota.
          for (const done of taken) await session.query(
            `UPDATE tess.gateway_rate_windows SET calls = calls - 1, tokens = tokens - $6 WHERE tenant_id = $1 AND workspace_id = $2 AND endpoint_id = $3 AND subject = $4 AND window_start = $5`,
            [session.tenantId, workspaceId, entry.endpoint, done.subject, start, entry.tokens]);
          return { ok: false, retryAfterSeconds: retryAfterSeconds(entry.nowMs) };
        }
        taken.push({ subject });
      }
      // Old windows (more than 1 h) of this endpoint come out together: the table does not grow without limit.
      await session.query('DELETE FROM tess.gateway_rate_windows WHERE tenant_id = $1 AND workspace_id = $2 AND endpoint_id = $3 AND window_start < $4', [session.tenantId, workspaceId, entry.endpoint, new Date(entry.nowMs - 3_600_000)]);
      return { ok: true };
    },
  };
}
