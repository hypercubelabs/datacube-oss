// Data Consumer hosted in the dispatcher. Discovered by the outbox with system role;
// settlement by the owner, with RLS, policy of sending and safe repetition after fall.
import { setTimeout } from 'node:timers/promises';
import type { Database } from '@datacube/db';
import type { IngestionService } from './service.ts';

export function createIngestionWorker(options: {
  db: Database;
  ingestion: IngestionService;
  tenants(): Promise<string[]>;
  subject: string;
  gate?: { check(): Promise<{ open: boolean }> };
  onError?: (code: string) => void;
}) {
  let active = false;
  const worker = {
    async tick(): Promise<number> {
      if (active || options.gate && !(await options.gate.check()).open) return 0;
      active = true;
      let settled = 0;
      try {
        for (const tenantId of await options.tenants()) {
          try {
            settled += await options.db.withTenant(tenantId,
              session => options.ingestion.reconcile(session, { requestId: 'ingestion-reconcile' }),
              { subject: options.subject });
          } catch { options.onError?.('ingestion_reconcile_failed'); }
        }
        return settled;
      } finally { active = false; }
    },
    async run(signal: AbortSignal, pollMs = 1000): Promise<void> {
      while (!signal.aborted) {
        try { await worker.tick(); } catch { options.onError?.('ingestion_scan_failed'); }
        if (!signal.aborted) await setTimeout(pollMs, undefined, { signal }).catch(() => undefined);
      }
    },
  };
  return worker;
}
