import pg from 'pg';
import type { Database, TenantSession } from '@datacube/db';

export interface Schedulable {
  kind: string;
  tick(session: TenantSession, ctx: { requestId: string }): Promise<unknown>;
}

/** datacube_system role restricted scanner. The executable always returns to the tenant with datacube_app. */
export function createJobScanner(config: pg.PoolConfig) {
  const pool = new pg.Pool({ max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000, ...config });
  pool.on('error', () => {});
  return {
    async tenants(now = new Date()): Promise<string[]> {
      const result = await pool.query<{ tenant_id: string }>(`SELECT tenant_id FROM jobs.jobs WHERE schedule_state='active' AND tick_failures < 5 AND next_run_at <= $1 AND (retry_after IS NULL OR retry_after <= $1)
        UNION SELECT tenant_id FROM jobs.job_runs WHERE state IN ('running','queued') OR notification_pending
        UNION SELECT tenant_id FROM acoes.automations WHERE state='enabled' AND next_at <= $1
        UNION SELECT tenant_id FROM acoes.alert_history WHERE status='pending'
        UNION SELECT tenant_id FROM acoes.automate_automations WHERE state='enabled' AND next_at <= $1
        UNION SELECT tenant_id FROM acoes.automate_runs WHERE status='running'
        UNION SELECT tenant_id FROM aplicacoes_dashboards.dashboard_schedules WHERE state='active' AND next_run_at <= $1
        UNION SELECT tenant_id FROM dados.quality_due_tenants($1)
        UNION SELECT tenant_id FROM dados.object_storage_schedules WHERE state='active' AND next_run_at <= $1
        UNION SELECT tenant_id FROM dados.lakebase_synced_due_tenants()
        UNION SELECT tenant_id FROM dados.database_schedules WHERE state='active' AND next_run_at <= $1
        UNION SELECT tenant_id FROM dados.odata_schedules WHERE state='active' AND next_run_at <= $1
        UNION SELECT tenant_id FROM dados.custom_schedules WHERE state='active' AND next_run_at <= $1
        UNION SELECT tenant_id FROM dados.data_classification_configs WHERE next_scan_at <= $1
        UNION SELECT tenant_id FROM dados.data_classification_scans WHERE state IN ('queued','running')
        UNION SELECT tenant_id FROM fundacao.expired_trash_tenants($1)
        UNION SELECT tenant_id FROM fundacao.compute_lifecycle_tenants()
        UNION SELECT tenant_id FROM tess.expired_model_trace_tenants($1)
        UNION SELECT tenant_id FROM tess.expired_document_agent_trace_tenants($1)
        UNION SELECT tenant_id FROM transformacao.notebook_autolog_due_tenants()
        ORDER BY tenant_id`, [now]);
      return result.rows.map(row => row.tenant_id);
    },
    async lakebaseActivityTenants(collect: boolean): Promise<string[]> {
      const { rows } = await pool.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM dados.lakebase_activity_due_tenants($1)', [collect]);
      return rows.map(row => row.tenant_id);
    },
    async lakebaseCdfTenants(): Promise<string[]> {
      const { rows } = await pool.query<{ tenant_id: string }>('SELECT tenant_id FROM dados.lakebase_cdf_due_tenants()');
      return rows.map(row => row.tenant_id);
    },
    async lakebaseAccessTenants(): Promise<string[]> {
      const { rows } = await pool.query<{ tenant_id: string }>('SELECT tenant_id FROM dados.lakebase_access_tenants()');
      return rows.map(row => row.tenant_id);
    },
    close: () => pool.end(),
  };
}
export interface SchedulerOptions {
  db: Database; schedulables: Schedulable[]; scanner: Pick<ReturnType<typeof createJobScanner>, 'tenants'>;
  intervalMs?: number; now?: () => Date; onError?: (error: unknown) => void;
  /** Families with their own cadence; each remains serial by tenant. */
  independentKinds?: string[];
  independentScanners?: Partial<Record<string, SchedulerOptions['scanner']>>;
  /** Closed return also prevents work in the background. */
  enabled?: () => Promise<boolean>;
}
function serialScheduler(options: SchedulerOptions,include:(kind:string)=>boolean) {
  const interval = options.intervalMs ?? 5000;
  if (!Number.isSafeInteger(interval) || interval < 100 || interval > 60_000) throw new RangeError('Invalid intervalMs');
  if (new Set(options.schedulables.map(item => item.kind)).size !== options.schedulables.length) throw new Error('scheduler duplicate');
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  const tick = (): Promise<void> => {
    if (running) return running;
    running = (async () => {
      if (stopped || options.enabled && !await options.enabled()) return;
      for (const tenant of await options.scanner.tenants((options.now ?? (() => new Date()))())) {
        // Independent transactions: a failure in one kind does not undo the others.
        for (const item of options.schedulables) {
          if(!include(item.kind))continue;
          try {
            const result = await options.db.withTenant(tenant, session => item.tick(session, { requestId: `${item.kind}-scheduler` }));
            if (result && typeof result === 'object' && 'deferred' in result && result.deferred) options.onError?.(new Error(`${item.kind}: work delayed or paused`));
          }
          catch (error) { options.onError?.(error); }
        }
      }
    })().finally(() => { running = null; });
    return running;
  };
  const loop = async () => {
    try { await tick(); } catch (error) { options.onError?.(error); }
    if (!stopped) { timer = setTimeout(loop, interval); timer.unref(); }
  };
  return {
    tick,
    start() { if (!timer && !stopped) { timer = setTimeout(loop, 0); timer.unref(); } },
    async close() { stopped = true; clearTimeout(timer); await running; },
  };
}

/** A lengthy evaluation of another family does not retain the Automate cadence.
 * The service list remains alive: modules are registered before onReady. */
export function createJobsScheduler(options:SchedulerOptions){
  const independent=new Set(options.independentKinds??[]);
  const lanes=[serialScheduler(options,kind=>!independent.has(kind)),
    ...[...independent].map(kind=>serialScheduler({
      ...options, scanner: options.independentScanners?.[kind] ?? options.scanner,
    },candidate=>candidate===kind))];
  return {
    async tick(){await Promise.all(lanes.map(lane=>lane.tick()));},
    start(){for(const lane of lanes)lane.start();},
    async close(){await Promise.all(lanes.map(lane=>lane.close()));},
  };
}
