// Clean Room output retention Job (DAT-248, CAT-08 3c slice) in the reconciler model: every cycle, by tenant with expired output (30 days) or marked to delete
// (run cancelled or room deleted by another tenant), revokes policies, deletes schema and tables, passes the run to `expired` and emits `run_output_expired`. Impotent: if a cycle falls in
// the middle, the next one ends. The tenant is opened with the role of the app (RLS), never reading given by anyone by the role of system.
import { setTimeout as delay } from 'node:timers/promises';
import type { Database } from '../../../platform/db/src/index.ts';
import type { CleanRoomOutputs } from '../../../platform/catalog/src/index.ts';

export interface CleanRoomExpiry {
  /** One cycle; returns expired runs, by tenant. */
  tick(): Promise<Array<{ tenantId: string; runId: string }>>;
  run(signal: AbortSignal, intervalMs?: number): Promise<void>;
}

export function createCleanRoomExpiry(options: { db: Database; tenants: (now: Date) => Promise<string[]>; outputs: CleanRoomOutputs; subject: string; now?: () => Date; onError?: (error: unknown) => void }): CleanRoomExpiry {
  const now = options.now ?? (() => new Date());
  const tick = async (): Promise<Array<{ tenantId: string; runId: string }>> => {
    const at = now();
    const tenants = await options.tenants(at);
    const done: Array<{ tenantId: string; runId: string }> = [];
    for (const tenantId of tenants) {
      try {
        const expired = await options.db.withTenant(tenantId, s => options.outputs.expireDue(s, at, `cr-expiry-${at.getTime()}`), { subject: options.subject });
        for (const runId of expired) done.push({ tenantId, runId });
      } catch (error) {
        options.onError?.(error);
      }
    }
    return done;
  };
  return {
    tick,
    async run(signal, intervalMs = 60_000) {
      while (!signal.aborted) {
        await tick().catch(error => options.onError?.(error));
        await delay(intervalMs, undefined, { signal }).catch(() => undefined);
      }
    },
  };
}
