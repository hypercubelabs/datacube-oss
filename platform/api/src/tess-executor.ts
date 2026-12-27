// DAT-173 T1: Tess executable in the API process. Claims queued invocations (or with expired lease) and executes them with heartbeat.
// Wake up by timer (2s) and when the process itself lines up or approves something. Lease and fencing ensure that another process can resume.
import { randomUUID } from 'node:crypto';
import type { ApiContext } from './module.ts';
import { tessFor } from './tess-runtime.ts';
import { tessLiveFor } from './tess-live.ts';

export interface TessExecutor { stop(): Promise<void>; tick(): Promise<void> }
export interface TessExecutorOptions { intervalMs?: number; maxConcurrent?: number; maxPerTenant?: number; leaseMs?: number; heartbeatMs?: number; log?: (event: string, fields: Record<string, unknown>) => void }

const numberFrom = (value: string | undefined, fallback: number): number => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : fallback; };

/** DATACUBE_TESS_EXECUTOR=off off (tests and installations with separate executable). */
export function startTessExecutor(context: ApiContext, options: TessExecutorOptions = {}, env: NodeJS.ProcessEnv = process.env): TessExecutor | null {
  if (env.DATACUBE_TESS_EXECUTOR === 'off' || !context.db || !context.security) return null;
  const db = context.db, service = tessFor(context);
  const workerId = `api-${process.pid}-${randomUUID().slice(0, 8)}`;
  const maxConcurrent = options.maxConcurrent ?? numberFrom(env.DATACUBE_TESS_MAX_CONCURRENT, 4);
  const maxPerTenant = options.maxPerTenant ?? numberFrom(env.DATACUBE_TESS_MAX_PER_TENANT, 2);
  const leaseMs = options.leaseMs ?? numberFrom(env.DATACUBE_TESS_LEASE_MS, 60_000);
  const heartbeatMs = options.heartbeatMs ?? numberFrom(env.DATACUBE_TESS_HEARTBEAT_MS, 15_000);
  const running = new Set<Promise<unknown>>();
  const perTenant = new Map<string, number>();
  let stopped = false, scanning = false, again = false;
  async function launch(tenantId: string): Promise<void> {
    perTenant.set(tenantId, (perTenant.get(tenantId) ?? 0) + 1);
    const task = service.work({ db, tenantId, workerId: `${workerId}-${randomUUID().slice(0, 6)}`, leaseMs, heartbeatMs, maxPerTenant })
      .catch(error => options.log?.('tess.executor.error', { tenantId, error: error instanceof Error ? error.message : String(error) }))
      .finally(() => { running.delete(task); perTenant.set(tenantId, (perTenant.get(tenantId) ?? 1) - 1); void tick(); });
    running.add(task);
  }
  async function tick(): Promise<void> {
    if (stopped) return;
    if (scanning) { again = true; return; }
    scanning = true;
    try {
      do {
        again = false;
        const tenants = await service.scanTenants(db).catch(() => [] as string[]);
        for (const tenantId of tenants) {
          while (!stopped && running.size < maxConcurrent && (perTenant.get(tenantId) ?? 0) < maxPerTenant) {
            const before = running.size;
            await launch(tenantId);
            if (running.size === before) break;
            // One call at a time per tenant inside the tick: the following only comes out if it finds work (the end of it triggers another tick).
            break;
          }
        }
      } while (again && !stopped);
    } finally { scanning = false; }
  }
  // With the dedicated listener the database warning is the main path; the timer turns reserve (15 s). No listener, the 2s timer of T1.
  const listener = tessLiveFor(context).listener;
  const timer = setInterval(() => { void tick(); }, options.intervalMs ?? (listener ? 15_000 : 2000));
  timer.unref();
  const unwake = service.onWake(() => { void tick(); });
  const unlisten = listener?.onAny(() => { void tick(); });
  const unsubscribe = (): void => { unwake(); unlisten?.(); };
  void tick();
  return {
    tick,
    async stop() {
      stopped = true; clearInterval(timer); unsubscribe();
      // Those who still perform lose the lease by maturity and another process resumes; we expect little before the closure does not stop.
      await Promise.race([Promise.allSettled([...running]), new Promise<void>(resolve => setTimeout(resolve, 3000).unref())]);
    },
  };
}
