// DAT-77: Durable coordinator, independent of the life of the HTTP process.
import pg from '../../../platform/db/src/pg.ts';
import { setTimeout } from 'node:timers/promises';
import type { Database } from '../../../platform/db/src/index.ts';
import type { PipelinesService } from '../../../platform/pipelines/src/index.ts';
export function createPipelineUpdates(options: { db: Database; system: pg.PoolConfig; pipelines: PipelinesService; gate?: { check(): Promise<{ open: boolean }> }; onError?: (code: string) => void }) {
  const scanner = new pg.Pool({ max: 1, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, statement_timeout: 5000, ...options.system });
  scanner.on('error', () => options.onError?.('pipeline_scanner_unavailable'));
  let active = false;
  const coordinator = {
    async tick(): Promise<number> {
      if (active || options.gate && !(await options.gate.check()).open) return 0;
      active = true;
      try {
        const { rows } = await scanner.query<{ tenant_id: string; workspace_id: string; update_id: string }>("SELECT tenant_id,workspace_id,update_id FROM transformacao.declarative_updates WHERE state IN ('running','stopping') ORDER BY tenant_id,workspace_id,update_id LIMIT 100");
        for (const row of rows) {
          try { await options.db.withTenant(row.tenant_id, s => options.pipelines.declarative.reconcile(s, row.workspace_id, row.update_id, { requestId: `pipeline-${row.update_id}` })); }
          catch { options.onError?.('pipeline_update_unavailable'); }
        }
        return rows.length;
      } finally { active = false; }
    },
    close: () => scanner.end(),
    async run(signal: AbortSignal, pollMs = 1000): Promise<void> {
      while (!signal.aborted) {
        try { await coordinator.tick(); } catch { options.onError?.('pipeline_tick_unavailable'); }
        if (!signal.aborted) await setTimeout(pollMs, undefined, { signal }).catch(() => undefined);
      }
    },
  };
  return coordinator;
}
