// Discovery of work among tenants, with the role of system (datacube_system, fundacao/0006; ADR-20 decision 7).
// The role only reads column of schedules of runs and attempts (never spec, principal, secret or receipt) and never writes.
// Everything the dispatcher does then happens in the transaction of the tenant found, with the role of the application and RLS.
import pg from 'pg';

export interface WorkScan {
  tenantId: string;
  /** Runs in line plus retry attempts waiting for a worker. */
  claimable: number;
  /** Attempts with lease or absolute limit expired, waiting for the reconciler. */
  stale: number;
}

export interface WorkScanner {
  scan(now?: Date): Promise<WorkScan[]>;
  close(): Promise<void>;
}

/** The only SQL on the scanner: three fixed aggregates, no text coming from outside. */
const queries = {
  queued: "SELECT tenant_id, count(*)::int AS n FROM fundacao.runs WHERE state = 'queued' GROUP BY tenant_id",
  retries: "SELECT tenant_id, count(*)::int AS n FROM fundacao.run_attempts WHERE state = 'preparing' AND worker_id IS NULL GROUP BY tenant_id",
  stale: "SELECT tenant_id, count(*)::int AS n FROM fundacao.run_attempts WHERE state IN ('preparing', 'running') AND worker_id IS NOT NULL AND (expires_at <= $1 OR deadline_at <= $1) GROUP BY tenant_id",
};

export function createWorkScanner(config: pg.PoolConfig): WorkScanner {
  const pool = new pg.Pool({ max: 2, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, statement_timeout: 5_000, ...config });
  pool.on('error', () => {});
  return {
    async scan(now = new Date()) {
      const found = new Map<string, WorkScan>();
      const add = (rows: Array<{ tenant_id: string; n: number }>, field: 'claimable' | 'stale') => {
        for (const row of rows) {
          const entry = found.get(row.tenant_id) ?? { tenantId: row.tenant_id, claimable: 0, stale: 0 };
          entry[field] += row.n;
          found.set(row.tenant_id, entry);
        }
      };
      add((await pool.query(queries.queued)).rows, 'claimable');
      add((await pool.query(queries.retries)).rows, 'claimable');
      add((await pool.query(queries.stale, [now])).rows, 'stale');
      return [...found.values()].sort((a, b) => a.tenantId.localeCompare(b.tenantId));
    },
    close: () => pool.end(),
  };
}

export interface EventScanner {
  /**
   * * Tenants who have events of the types configured in the outbox (`dataset.snapshot_committed` standard). The first call part of sequence 0, then also finds the events prior to the
   * start of the scanner and the worker); the list is saved and the following calls only read the events NOVOS (incrural discovery), with complete rereading to each `fullRescanMs`.
   */
  tenants(): Promise<string[]>;
  close(): Promise<void>;
}

/**
 * * The only SQL of the event scanner: a fixed aggregation, only the columns released to the system role (fundacao/0008), on the events with sequence above the last view.
 * The pattern runs through the new track of the partial snapshot index; Runs consumers use the output sequence.
 */
const snapshotEventTenants = "SELECT tenant_id, max(sequence)::text AS last FROM fundacao.outbox WHERE event_type = 'dataset.snapshot_committed' AND sequence > $1::bigint GROUP BY tenant_id";

export interface EventScannerOptions {
  /** Discovered for execution consumers; the pattern remains the snapshot projection. */
  eventTypes?: readonly ('dataset.snapshot_committed' | 'ontology.type_sources_changed' | 'ontology.type_definition_changed' | 'ontology.type_sync_requested' | 'ontology.writeback_pending' | 'run.succeeded' | 'run.failed' | 'run.canceled' | 'run.expired')[];
  /**
   * * The sequence is assigned to INSERIR and is visible to COMMITAR: a long transaction can make a smaller sequence event visible after another larger one has already seen, and
   * incremental reading would skip it. So every `fullRescanMs` the discovery begins from scratch (a whole scan of the partial index once every few minutes, not every step of
   * the worker). Standard 300 000 ms.
   */
  fullRescanMs?: number;
  now?: () => number;
  /** Test hook: Called with the starting sequence of each reading. */
  observe?: (after: string) => void;
}

export function createEventScanner(config: pg.PoolConfig, options: EventScannerOptions = {}): EventScanner {
  const pool = new pg.Pool({ max: 1, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, statement_timeout: 5_000, ...config });
  pool.on('error', () => {});
  const fullRescanMs = options.fullRescanMs ?? 300_000;
  const now = options.now ?? Date.now;
  const known = new Set<string>();
  let after = 0n;
  let lastFull = now();
  return {
    async tenants() {
      if (now() - lastFull >= fullRescanMs) {
        after = 0n;
        lastFull = now();
      }
      options.observe?.(after.toString());
      const { rows } = options.eventTypes
        ? await pool.query<{ tenant_id: string; last: string }>('SELECT tenant_id, max(sequence)::text AS last FROM fundacao.outbox WHERE event_type = ANY($2::text[]) AND sequence > $1::bigint GROUP BY tenant_id', [after.toString(), options.eventTypes])
        : await pool.query<{ tenant_id: string; last: string }>(snapshotEventTenants, [after.toString()]);
      for (const row of rows) {
        known.add(row.tenant_id);
        if (BigInt(row.last) > after) after = BigInt(row.last);
      }
      return [...known].sort();
    },
    close: () => pool.end(),
  };
}
