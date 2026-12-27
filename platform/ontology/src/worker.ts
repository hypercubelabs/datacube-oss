// Dataset Projection Worker -> objects (DAT-39): calls `projectPending` once per tenant with event pending, in loop, outside the API.
// The tenants are the ones who mount the worker (the scan with the system role: `tenants()`); each call runs in the transaction of the tenant himself, with the role of the application and RLS.
// A pass (`sweep`) exhausts what is pending from each tenant, in rounds of `limit` pairs, and a tenant that fails (database, reader) does not prevent others or break the loop:
// the failure of a type (bad given, schema that changed) is already treated by `projectPending` (recuo per type); what goes up to here is the failure of the entire tenant and only turns event in log.
import type { Database } from '@datacube/db';
import type { OntologyService } from './index.ts';

export interface ProjectionWorkerEvent {
  type: 'projected' | 'failed' | 'error';
  tenantId?: string;
  /** Designed pairs (event, type) or error code/name. Never property values. */
  detail?: string;
}

export interface ProjectionWorkerOptions {
  db: Pick<Database, 'withTenant'>;
  ontology: Pick<OntologyService, 'projectPending'> & Partial<Pick<OntologyService,'projectTimeSeriesPending'>>;
  /** Tenants that have `dataset.snapshot_committed` event (scans with system role). */
  tenants(): Promise<string[]>;
  /** Service account that appears as `subject` of the transaction (database audit). */
  subject: string;
  /** Pairs (event, type) by call of `projectPending`. Standard 50. */
  limit?: number;
  /** Rounded by tenant by pass (the rest is to the next step, for a large tenant not monopolize). Pattern 20. */
  maxRounds?: number;
  /** Range between loop passes, in ms. Standard 5000. */
  intervalMs?: number;
  /** Gate of restored installation. Closed or unreadable prevents discovery and projection. */
  gate?: { check(): Promise<{ open: boolean }> };
  log?: (event: ProjectionWorkerEvent) => void;
}

export interface SweepReport {
  tenants: number;
  processed: number;
  failed: number;
  errors: number;
}

export interface ProjectionWorker {
  /** A pass through all the event tenants. */
  sweep(): Promise<SweepReport>;
  /** Lasso until the signal aborts. */
  run(signal: AbortSignal): Promise<void>;
}

export function createProjectionWorker(options: ProjectionWorkerOptions): ProjectionWorker {
  const limit = options.limit ?? 50;
  const maxRounds = options.maxRounds ?? 20;
  const intervalMs = options.intervalMs ?? 5000;
  const log = options.log ?? (() => {});
  let sequence = 0;

  async function sweep(): Promise<SweepReport> {
    const report: SweepReport = { tenants: 0, processed: 0, failed: 0, errors: 0 };
    if (options.gate && !(await options.gate.check()).open) return report;
    const tenants = [...new Set(await options.tenants())].sort();
    for (const tenantId of tenants) {
      report.tenants += 1;
      try {
        if(options.ontology.projectTimeSeriesPending){
          try{
            const temporal=await options.db.withTenant(tenantId,async s=>{
              if(options.gate&&!(await options.gate.check()).open)return null;
              return options.ontology.projectTimeSeriesPending!(s);
            },{subject:options.subject});
            if(!temporal)return report;
            if(temporal.failed)log({type:'failed',tenantId,detail:`time_series:${temporal.failed}`});
          }catch{log({type:'error',tenantId,detail:'time_series'});}
        }
        for (let round = 0; round < maxRounds; round += 1) {
          if (options.gate && !(await options.gate.check()).open) return report;
          sequence += 1;
          const summary = await options.db.withTenant(tenantId, async session => {
            // Reconvenes after opening the transaction: the gate can close while waiting for the connection.
            if (options.gate && !(await options.gate.check()).open) return null;
            return options.ontology.projectPending(session, { requestId: `projection-${sequence}`, limit });
          }, { subject: options.subject });
          if (!summary) return report;
          report.processed += summary.processed.length;
          report.failed += summary.failed.length;
          if (summary.processed.length > 0) log({ type: 'projected', tenantId, detail: String(summary.processed.length) });
          for (const failure of summary.failed) log({ type: 'failed', tenantId, detail: failure.code });
          // Less than the limit: it's run out. The guys who failed leave the front of the line until the retreat, so they won't be tempted in the same past.
          if (summary.processed.length + summary.failed.length < limit) break;
        }
      } catch (error) {
        report.errors += 1;
        log({ type: 'error', tenantId, detail: error instanceof Error ? error.name : 'erro' });
      }
    }
    return report;
  }

  return {
    sweep,
    async run(signal) {
      while (!signal.aborted) {
        try {
          await sweep();
        } catch (error) {
          // The discovery of tenants failed (system role database out): try again in the next step.
          log({ type: 'error', detail: error instanceof Error ? error.name : 'erro' });
        }
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, intervalMs);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    },
  };
}
