import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';

export const exceeded = (): Refusal => new Refusal(429, 'quota_exceeded');
export const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

/** Unique monotonic clock. Also involves the queries of policy helpers.
 * statement_timeout always receives RESTANTE, never renews three seconds per node. No
 * Promise.race abandons SQL still running on the tenant connection.
 */
export function analysisBudget(original: TenantSession, started = performance.now()) {
  const remaining = () => {
    const ms = Math.floor(3000 - (performance.now() - started));
    if (ms <= 0) throw exceeded();
    return ms;
  };
  const session: TenantSession = {
    tenantId: original.tenantId, subject: original.subject,
    async query<R extends Record<string, unknown>>(text: string, values?: unknown[]) {
      await original.query("SELECT set_config('statement_timeout', $1, true)", [`${remaining()}ms`]);
      remaining();
      try {
        const result = await original.query<R>(text, values);
        remaining();
        return result;
      } catch (error) {
        if ((error as { code?: string }).code === '57014') throw exceeded();
        throw error;
      }
    },
  };
  return { session, check: remaining };
}
