// Access to PostgreSQL by shared connection with context per transaction (ADR-20).
// The context (app.tenant_id, app.subject) is only valid within the transaction opened by withTenant();
// outside of it the connection has no context and RLS policies do not return lines.
import pg from 'pg';
import { assertId } from './ids.ts';

export interface TenantSession {
  readonly tenantId: string;
  readonly subject: string | null;
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

export interface WithTenantOptions {
  /** Authenticated subject (app.subject). Optional; turns empty string in the database when missing. */
  subject?: string;
}

export interface Database {
  withTenant<T>(tenantId: string, fn: (session: TenantSession) => Promise<T>, options?: WithTenantOptions): Promise<T>;
  /** Availability check without tenant context (for /readyz). */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export type DatabaseConfig = pg.PoolConfig;

/**
 * * DAT-241: Read-only composite reading (the lineage graph) repeats the same query dozens of times in the same transaction.
 * After shareReads(session), an equal SELECT (even text and same parameters) is answered once and the answer is copied
 * for each request. It does not enter the reuse: which depends on the clock, connection, lock or generate value
 * (clock_timestamp, now(), current_setting, pg_backend_pid, FOR UPDATE, advisory, nextval, random) and reading marked with the comment FRESH_READ, that needs to go to the database
 * every time (the double reading that detects concurrent change). Any writing other than the audit line empties what was saved.
 */
export const FRESH_READ = '/* fresh */';
const sharedReads = new WeakMap<TenantSession, Map<string, Promise<pg.QueryResult>>>();
/** Session that only passes the consultations to another (the telemetry one, for example) declares which wraps, and the modes are valid for both. */
const wrapped = new WeakMap<TenantSession, TenantSession>();
export function wrapSession(outer: TenantSession, inner: TenantSession): void {
  wrapped.set(outer, inner);
}
function innermost(session: TenantSession): TenantSession {
  let current = session;
  for (let next = wrapped.get(current); next; next = wrapped.get(current)) current = next;
  return current;
}
/**
 * * Auxiliary transaction of the same tenant and subject, open to read in parallel with the main: shared readings, shared decisions
 * and the observer of the main are valid for her. Each consultation continues in the connection of the person asking for it.
 */
const joined = new WeakMap<TenantSession, TenantSession>();
export function joinSession(helper: TenantSession, main: TenantSession): void {
  if (helper.tenantId !== main.tenantId || helper.subject !== main.subject) throw new RangeError('auxiliary session of another tenant or subject');
  joined.set(innermost(helper), main);
}
/** The session whose modes (shared readings and decisions, observer) are valid for this. */
export function sessionScope(session: TenantSession): TenantSession {
  let current = innermost(session);
  for (let next = joined.get(current); next; next = joined.get(current)) current = innermost(next);
  return current;
}
export function shareReads(session: TenantSession): void {
  const target = sessionScope(session);
  if (!sharedReads.has(target)) sharedReads.set(target, new Map());
}
const readOnly = /^\s*(SELECT|WITH)\b/i;
const writes = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE)\b/i;
const volatile = /clock_timestamp|statement_timestamp|transaction_timestamp|timeofday|now\(\)|\bcurrent_(timestamp|time|date)\b|\blocal(timestamp|time)\b|current_setting|pg_backend_pid|txid_|pg_current_|\bFOR\s+(UPDATE|SHARE|NO KEY UPDATE|KEY SHARE)\b|advisory|nextval|setval|random\(|gen_random|uuid_generate/i;
const auditInsert = /^\s*INSERT INTO fundacao\.audit\b/i;
/** One session watcher: each query, with the time in the database (0 when answered by shared readings). Only numbers and SQL text, never parameters. */
export type QueryObserver = (text: string, ms: number, shared: boolean) => void;
const observers = new WeakMap<TenantSession, QueryObserver>();
export function observeQueries(session: TenantSession, observer: QueryObserver): void {
  observers.set(sessionScope(session), observer);
}
/** The same session, with each reading going to the database (for the second reading of a double conference). */
export function freshReads(session: TenantSession): TenantSession {
  if (!sharedReads.has(sessionScope(session))) return session;
  return { tenantId: session.tenantId, subject: session.subject, query: (text, values) => session.query(`${text}\n${FRESH_READ}`, values) };
}
function copy<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Buffer.isBuffer(value)) return Buffer.from(value) as T;
  if (Array.isArray(value)) return value.map(copy) as T;
  // Other classes (range, point) follow as they came: the simple object copy would lose their methods.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = copy(item);
  return out as T;
}
async function sharedQuery(cache: Map<string, Promise<pg.QueryResult>>, text: string, values: unknown[] | undefined, run: () => Promise<pg.QueryResult>): Promise<pg.QueryResult> {
  if (!readOnly.test(text) || writes.test(text)) {
    if (!auditInsert.test(text)) cache.clear();
    return run();
  }
  if (volatile.test(text) || text.includes(FRESH_READ)) return run();
  const key = JSON.stringify([text, values ?? []]);
  let pending = cache.get(key);
  if (!pending) {
    pending = run();
    cache.set(key, pending);
    pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
  }
  const result = await pending;
  return { ...result, rows: copy(result.rows) };
}

// The raw pool is not part of the interface: whoever has it runs SQL without withTenant. Only tests reach it.
const pools = new WeakMap<Database, pg.Pool>();
export function testPool(db: Database): pg.Pool {
  const pool = pools.get(db);
  if (!pool) throw new Error('Unknown Database');
  return pool;
}

/** The transaction ended in ROLLBACK without the error reaching the caller (SQL error swallowed within fn). */
export class TransactionRolledBackError extends Error {
  constructor() {
    super('Undone transaction: an SQL error was handled within withTenant without relaunching');
    this.name = 'TransactionRolledBackError';
  }
}

export function createDatabase(config: DatabaseConfig): Database {
  const pool = new pg.Pool({
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // An open forgotten transaction holds the connection and context; the server closes it.
    statement_timeout: 30_000,
    idle_in_transaction_session_timeout: 30_000,
    ...config,
  });
  // Error in idle connection cannot overturn the process; the next acquisition opens another connection.
  pool.on('error', () => {});

  async function withTenant<T>(tenantId: string, fn: (session: TenantSession) => Promise<T>, options: WithTenantOptions = {}): Promise<T> {
    // Validate before picking up connection: invalid id never reaches the database.
    const tenant = assertId('tenantId', tenantId);
    const subject = options.subject === undefined ? null : assertId('subject', options.subject);
    const client = await pool.connect();
    // Fatal error in a connection in use (rebooted server, connection closed by the administrator) arrives as client's error event,
    // which the pool only listens to idle: without listener, it would overturn the process. The ongoing query already fails on its own.
    let broken = false;
    const onError = (): void => { broken = true; };
    client.on('error', onError);
    let open = true;
    const session: TenantSession = {
      tenantId: tenant,
      subject,
      async query(text, values) {
        if (!open) throw new Error('Tenant session adjourned');
        const scope = sessionScope(session);
        const observer = observers.get(scope);
        let hit = true;
        const run = async () => {
          hit = false;
          if (!observer) return client.query(text, values as unknown[] | undefined);
          const started = performance.now();
          try { return await client.query(text, values as unknown[] | undefined); } finally { observer(text, performance.now() - started, false); }
        };
        const cache = sharedReads.get(scope);
        if (!cache) return run() as Promise<pg.QueryResult<never>>;
        const result = await sharedQuery(cache, text, values, run);
        if (hit) observer?.(text, 0, true);
        return result as pg.QueryResult<never>;
      },
    };
    let discard = false;
    try {
      await client.query('BEGIN');
      // set_config(..., true) equals SET LOCAL and accepts parameters: the value is never concatenated to SQL.
      await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.subject', $2, true)", [tenant, subject ?? '']);
      const result = await fn(session);
      open = false;
      // If fn swallowed an SQL error, the transaction is aborted: PostgreSQL accepts COMMIT and responds with the
      // ROLLBACK tag, without error. Appearing success with all undone would hide loss of auditoria/outbox.
      const done = await client.query('COMMIT');
      if (done.command === 'ROLLBACK') throw new TransactionRolledBackError();
      return result;
    } catch (error) {
      open = false;
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      open = false;
      if (!discard) {
        try {
          // Defense against session status created within fn (SET/set_config, TEMP table, Advisory Lock Session,
          // LISTEN, prepared status): DISCARD ALL zeros everything before the connection returns to the pool.
          await client.query('DISCARD ALL');
        } catch {
          discard = true;
        }
      }
      // Connection in uncertain condition is discarded instead of returned to the pool.
      client.off('error', onError);
      client.release(discard || broken);
    }
  }

  const database: Database = {
    withTenant,
    async ping() {
      await pool.query('SELECT 1');
    },
    close: () => pool.end(),
  };
  pools.set(database, pool);
  return database;
}
