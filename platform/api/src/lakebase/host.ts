// PostgreSQL host for Datacube Database projects (DAT-279, CMP-05). The API uses an administrative role with
// CREATEDB and CREATEROLE configured via DATACUBE_LAKEBASE_ADMIN_URL or its _FILE variant. Prefer a server
// separate from the Datacube database. Each project has a <physical> database, a passwordless NOLOGIN role
// <physical>_owner, an internal <physical>_api role enabled only while connecting (see asOwner), and one
// <physical>_u_<hash> LOGIN role per user with a one-hour token. Only the server generates names, using the
// patterns below. Send SCRAM-SHA-256 verifiers so plaintext passwords never appear in SQL or server logs.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import pg from 'pg';
import { readSecret } from '@datacube/installation';
import type {DataApiQuery} from './data-api.ts';
import type { LakebaseColumnMetadata, LakebaseTableMetadata, LakebaseTablePage, LakebaseMetrics } from '@datacube/contracts-ts';

export type LakebaseVersion = '16' | '17' | '18';
export type SslMode = 'require' | 'prefer' | 'disable';
export interface LakebaseHostConfig { adminUrl: string; publicHost: string; publicPort: number; sslmode: SslMode; /** Maximum age of one session of the internal role (tests). */ internalSessionMs?: number }
export interface StatementOutput { command: string; rowCount: number | null; columns: { name: string; type: string }[]; rows: (string | null)[][]; truncated: boolean }
export type RowChange = { schema: string; table: string; op: 'insert' | 'update' | 'delete'; key: Record<string, string | null>; values: Record<string, string | null> };
/** Expected refusal of line editing (non-existent table, no primary key, unknown column, line not found). */
export class RowRefusal extends Error {
  readonly status: 400 | 403 | 404 | 409 | 422;
  constructor(status: 400 | 403 | 404 | 409 | 422, message: string) { super(message); this.status = status; }
}
/** The swap failed to lock the table in 5 s (someone is lendo/usando): sync tries again in the next cycle. */
export class SyncLockTimeout extends RowRefusal {}
export interface SyncColumn { name: string; pgType: string }
export interface SyncLoad { schema: string; table: string; columns: SyncColumn[]; primaryKey: string[]; capacityBytes: number }
export interface SyncWriter {
  /** A batch of lines (explicit null text values in the order of `columns`). `bytes` is the estimated batch size. */
  write(rows: (string | null)[][], bytes: number): Promise<void>;
  /** Create the primary key, grant SELECT, install the writing lock and change the table. Return what was left in Postgres. */
  finish(): Promise<{ rows: number; bytes: number }>;
  abort(): Promise<void>;
}
/** Connection that acts as the project owner, on the project database or a branch of it. */
export type OwnerSession = <T>(physical: string, database: string, fn: (client: pg.Client) => Promise<T>) => Promise<T>;
export interface LakebaseHost {
  readonly publicHost: string;
  readonly publicPort: number;
  readonly sslmode: SslMode;
  version(): Promise<LakebaseVersion | null>;
  provision(physical: string, projectId: string): Promise<void>;
  /** Deletes the project database, branches databases (<physical>_b_*) and roles. */
  drop(physical: string, roles: readonly string[]): Promise<void>;
  /** `database` is the database of the project or that of a branch of it. */
  setConnections(database: string, allow: boolean): Promise<void>;
  /** Branch = copy of the project database (TEMPLATE). Closes open connections to the parent database for a moment. */
  /** Copy the `source` database (default: project, production) to `branchDb`. */
  createBranch(physical: string, branchDb: string, source?: string): Promise<void>;
  dropBranch(physical: string, branchDb: string): Promise<void>;
  /** Restoration in time: creates the VAZIO branch database (the load comes from the sidecar) with the project owner and opens the minimum port for the load:
   * CONNECT to the load role and this role as a member of the owner (only SET), up to finishRestore. Failed if load role does not exist (Datacube Database bootstrap). */
  createRestoreTarget(physical: string, branchDb: string): Promise<void>;
  /** End of restoration in time: closes the load port (CONNECT in this database and if there is no other restoration of the pending project, participation in the owner; closed sessions). With ok, the database gets the same permissions as a branch per copy; without ok, it is deleted. */
  finishRestore(physical: string, branchDb: string, ok: boolean, othersPending?: boolean): Promise<void>;
  /** Projects (physical name) whose owner still has the role of load as a member. Scheduler security network. */
  restoreAccessOpen(): Promise<string[]>;
  /** Take the load role off the owner of the project, only when no restoration of it is pending. */
  closeRestoreAccess(physical: string): Promise<void>;
  /** Deletes <physical>_b_* databases that are not in `keep` (copy or commit orphans that failed). Call with the locked project row. */
  sweepBranches(physical: string, keep: readonly string[]): Promise<void>;
  /** Optional `database`: the database of a project branch (default: the project database). */
  issueToken(physical: string, role: string, displayName: string, manage: boolean, token: string, expiresAt: Date, database?: string): Promise<void>;
  /** Role of a hosted App (DAT-279): LOGIN with new password, without SET role of owner, CONNECTION LIMIT 3, CONNECT and CREATE in the database to create the schemas themselves. Create or renew. */
  issueAppRole(physical: string, role: string, password: string): Promise<void>;
  /** Revoke app access. NOLOGIN, no password, no CONNECT/CREATE and closed sessions. The objects that the role created stay, and the owner decides. */
  revokeAppRole(physical: string, role: string): Promise<void>;
  /** Sharing (CMP-05): the person lost all access to the project. NOLOGIN without password, outside the owner (and without SET scrolls in the project databases and branches), without CONNECT/TEMPORARY and open sessions closed, under the project lock. Never owner nor App role. */
  revokeIdentityRole(physical: string, role: string): Promise<void>;
  /** Sharing (CMP-05): Person has dropped from Can manage to Can use. Quits the owner and loses the default SET role, and open sessions are closed under the project lock. */
  demoteIdentityRole(physical: string, role: string): Promise<void>;
  /** Checks the roles of people (name -> current level in Datacube) in Postgres and cuts what is left: those who do not have access lose the role, those who do not manage leaves the owner.
   * Also closes the old LOGIN from the owner and closes the forgotten internal session. It doesn't change anything when everything's right. */
  enforceAccess(physical: string, levels: ReadonlyMap<string, 'none' | 'use' | 'manage'>): Promise<{ revoked: string[]; demoted: string[] }>;
  /** Opens a connection that acts like the project owner. There is no saved password: the API opens the internal role, connects it and closes it again. */
  asOwner: OwnerSession;
  run(physical: string, sql: string, database?: string): Promise<StatementOutput[]>;
  tables(physical: string, database?: string): Promise<LakebaseTablePage>;
  writeRow(physical: string, change: RowChange): Promise<{ rowCount: number }>;
  /** Date API (read): up to limit+1 lines, text values. Names checked in the catalog; READ ONLY transaction. The connection acts as the owner, but the query runs with `SET LOCAL
   * ROLE` on the person's role (`identity.role`): it is worth GRANTs and RLS from it. With `identity.manage` the role is the owner (the same as the user role
   * already assumes when connecting). Without management, the role is created without LOGIN or password if it does not exist yet. */
  dataApiRead(physical: string, schema: string, table: string, query: DataApiQuery, identity: { role: string; manage: boolean }): Promise<{ columns: string[]; rows: (string | null)[][]; cut: boolean }>;
  metrics(physical: string): Promise<LakebaseMetrics>;
  /** Synced table (Snapshot): opens the load of a table in the `database` database (project production or branch). Everything in a transaction like the internal role
   * <physical>_sync: the `<tabela>__new` table is born, receives the lines, gains the primary key and changes the name with the old one only in `finish()`. */
  syncBegin(physical: string, database: string, load: SyncLoad): Promise<SyncWriter>;
  /** Deletes the synchronized table (and schema if it is empty). It only acts on a table whose owner is the internal role. */
  syncDrop(physical: string, database: string, schema: string, table: string): Promise<void>;
  connectionActivity(physical: string): Promise<LakebaseMetrics['connectionActivity']>;
  close(): Promise<void>;
}

/** Role of sidecar that carries the restoration dump in time (created by bootstrap, without superuser; hba only lets it enter into branch databases). */
export const RESTORE_LOADER_ROLE = 'datacube_pitr_loader';
export const PHYSICAL = /^lb_[0-9a-f]{16}$/;
export const BRANCH_DB = /^lb_[0-9a-f]{16}_b_[0-9a-f]{12}$/;
const ROLE = /^lb_[0-9a-f]{16}(_owner|_api|_sync|_u_[0-9a-f]{12})$/;
export const ownerRole = (physical: string) => `${physical}_owner`;
/** API internal role: owner member, NOLOGIN outside the instant when the API itself connects. It is never delivered to anyone. */
export const apiRole = (physical: string) => `${physical}_api`;
/** Internal role of synced tables (NOLOGIN): synchronised schema owner and his tables, and that's all. */
export const syncRole = (physical: string) => `${physical}_sync`;
export const identityRole = (physical: string, tenantId: string, subjectId: string) =>
  `${physical}_u_${createHash('sha256').update(`lakebase-identity\n${tenantId}\n${subjectId}`).digest('hex').slice(0, 12)}`;
const ident = (name: string, pattern: RegExp) => { if (!pattern.test(name)) throw new RangeError('invalid physical name'); return `"${name}"`; };
// Project database or a branch of it; nothing else becomes identifier.
const db = (physical: string) => ident(physical, PHYSICAL);
const anyDb = (name: string) => ident(name, PHYSICAL.test(name) ? PHYSICAL : BRANCH_DB);
/** The branch database must belong to the project: <physical>_b_<12 hex>. */
const branchOf = (physical: string, branchDb: string) => { db(physical); if (!branchDb.startsWith(`${physical}_b_`)) throw new RangeError('invalid physical name'); return ident(branchDb, BRANCH_DB); };
const databaseOf = (physical: string, database: string | undefined) => { if (database === undefined || database === physical) { db(physical); return physical; } branchOf(physical, database); return database; };
const role = (name: string) => ident(name, ROLE);
/** App role from a project: <physical>_u_<hash>, never the owner or role of another project. */
const appRole = (physical: string, name: string) => { db(physical); role(name); if (name === ownerRole(physical) || !name.startsWith(`${physical}_u_`)) throw new RangeError('invalid physical name'); };
export const newSecret = () => randomBytes(24).toString('base64url');

/** Postgres SCRAM-SHA-256 Checker (RFC 5802/7677): what the server guards without password. */
export function scramVerifier(password: string, salt = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
const ROW_LIMIT = 1000, COLUMN_LIMIT = 200, CELL_LIMIT = 100_000, RESULT_LIMIT = 50;
// Teto do que o SQL Editor guard na memo da API per run (all answers together); pass, the answer exits truncated.
const RESULT_BYTES = 8 * 1024 * 1024, SQL_DEADLINE_MS = 40_000;

// Project database catalogs only; no registry, default, comment or user function is executed.
export const LAKEBASE_TABLES_SQL = `WITH relations AS MATERIALIZED (
  SELECT c.oid,n.nspname,c.relname,c.relkind
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
   ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C" LIMIT 101
)
SELECT r.nspname AS schema,r.relname AS name,
       CASE r.relkind WHEN 'p' THEN 'partitioned_table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized_view' WHEN 'f' THEN 'foreign_table' ELSE 'table' END AS kind,
       (SELECT pg_catalog.count(*)::int FROM pg_catalog.pg_attribute a WHERE a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped) AS "columnCount",
       COALESCE((SELECT pg_catalog.jsonb_agg(a.attname ORDER BY k.ord) FROM pg_catalog.pg_index i
         CROSS JOIN LATERAL pg_catalog.unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum,ord)
         JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND a.attnum=k.attnum WHERE i.indrelid=r.oid AND i.indisprimary),'[]'::jsonb) AS "primaryKey",
       COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name',a.attname,'dataType',pg_catalog.format_type(a.atttypid,a.atttypmod),'position',a.attnum::int,'notNull',a.attnotnull) ORDER BY a.attnum)
         FROM (SELECT attname,atttypid,atttypmod,attnum,attnotnull FROM pg_catalog.pg_attribute WHERE attrelid=r.oid AND attnum>0 AND NOT attisdropped ORDER BY attnum LIMIT 100) a),'[]'::jsonb) AS columns
  FROM relations r ORDER BY r.nspname COLLATE "C",r.relname COLLATE "C"`;

// Only the current database line; does not refer to commands, roles or statistics from another project.
export const LAKEBASE_METRICS_SQL = `SELECT
  pg_catalog.pg_database_size(pg_catalog.current_database())::text AS "databaseSizeBytes",
  numbackends AS connections,stats_reset AS "statsResetAt",
  pg_catalog.current_setting('track_counts')='on' AS "trackCounts",
  xact_commit::text AS "transactionsCommitted",xact_rollback::text AS "transactionsRolledBack",
  blks_read::text AS "blocksRead",blks_hit::text AS "blocksHit",
  tup_returned::text AS "rowsReturned",tup_fetched::text AS "rowsFetched",
  tup_inserted::text AS "rowsInserted",tup_updated::text AS "rowsUpdated",tup_deleted::text AS "rowsDeleted",
  temp_files::text AS "tempFiles",temp_bytes::text AS "tempBytes",deadlocks::text AS deadlocks
  FROM pg_catalog.pg_stat_database WHERE datname=pg_catalog.current_database()`;

// If the type of backend is hidden, there's no way to count only customers.
// Hidden states of identifiable customers are left in the unclassified count.
export const LAKEBASE_CONNECTION_ACTIVITY_SQL = `SELECT
  pg_catalog.clock_timestamp() AS "observedAt",
  count(*)::int AS total,
  (count(*) FILTER (WHERE state='active'))::int AS active,
  (count(*) FILTER (WHERE state='idle'))::int AS idle,
  (count(*) FILTER (WHERE state IN ('idle in transaction','idle in transaction (aborted)')))::int AS "idleInTransaction",
  (count(*) FILTER (WHERE coalesce(state,'') NOT IN ('active','idle','idle in transaction','idle in transaction (aborted)')))::int AS unclassified,
  (SELECT CASE WHEN datconnlimit>=0 THEN datconnlimit END FROM pg_catalog.pg_database WHERE datname=$1) AS "databaseLimit"
  FROM pg_catalog.pg_stat_activity
  WHERE datname=$1 AND (backend_type='client backend' OR backend_type IS NULL) AND pid<>pg_catalog.pg_backend_pid()
  HAVING count(*) FILTER (WHERE backend_type IS NULL)=0`;
export const LAKEBASE_ACTIVITY_ROUTINE_SQL = `SELECT coalesce(pg_catalog.has_function_privilege(
  pg_catalog.to_regprocedure('datacube_lakebase_observability.connection_activity(name)'), 'EXECUTE'), false) AS available`;
const MANAGED_ACTIVITY_SQL = 'SELECT * FROM datacube_lakebase_observability.connection_activity($1::name)';

/** Run SQL in an already open connection (SQL Editor and Apps): same lines, columns, cells and bytes limits. */
async function executeStatements(client: pg.Client, sql: string, cut?: { signal?: AbortSignal; cancel?: (client: pg.Client, query: pg.Query) => void }): Promise<StatementOutput[]> {
  const query = new pg.Query({ text: sql, rowMode: 'array', types: { getTypeParser: () => (value: string) => value } } as any) as pg.Query & { _results?: unknown };
  const collected = new Map<object, { rows: (string | null)[][]; truncated: boolean }>();
  let bytes = 0;
  query.on('row', (row: unknown[], result?: object) => {
    const owner = result ?? query;
    let entry = collected.get(owner);
    if (!entry) { entry = { rows: [], truncated: false }; collected.set(owner, entry); }
    if (entry.rows.length >= ROW_LIMIT || bytes >= RESULT_BYTES) { entry.truncated = true; return; }
    if (row.length > COLUMN_LIMIT) entry.truncated = true;
    const cells = row.slice(0, COLUMN_LIMIT).map(cell => {
      if (cell === null || cell === undefined) return null;
      const text = String(cell);
      if (text.length <= CELL_LIMIT) return text;
      entry!.truncated = true;
      return text.slice(0, CELL_LIMIT);
    });
    bytes += cells.reduce((sum, cell) => sum + (cell === null ? 4 : cell.length * 2 + 8), 16);
    entry.rows.push(cells);
  });
  // Events without callback: with callback pg guard all lines beyond the ones the editor shows. If the server does not respond
  // within time, the connection is cut and the query ends with error.
  // Term and abort: CancelRequest of the protocol (pid + backend key; does not authenticate and does not account for CONNECTION LIMIT) and socket cut. Only cutting
  // the socket would leave a query hanging (statement_timeout=0; pg_sleep) running on the server.
  const stop = () => {
    try { cut?.cancel?.(client, query); } catch { /* the caller records */ }
    (client as unknown as { connection?: { stream?: { destroy(): void } } }).connection?.stream?.destroy();
  };
  const deadline = setTimeout(stop, SQL_DEADLINE_MS);
  cut?.signal?.addEventListener('abort', stop, { once: true });
  try {
    if (cut?.signal?.aborted) stop();
    await new Promise<void>((resolve, reject) => { query.on('end', () => resolve()); query.on('error', reject); client.query(query as any); });
  } finally { clearTimeout(deadline); cut?.signal?.removeEventListener('abort', stop); }
  const raw = (query as any)._results;
  const results = (Array.isArray(raw) ? raw : [raw]).filter(r => r && r.command).slice(0, RESULT_LIMIT) as { command: string; rowCount: number | null; fields: { name: string; dataTypeID: number }[] }[];
  const oids = [...new Set(results.flatMap(r => r.fields.map(f => f.dataTypeID)))];
  const names = new Map(oids.length ? (await client.query<{ oid: number; typname: string }>('SELECT oid::int, typname FROM pg_type WHERE oid = ANY($1::oid[])', [oids])).rows.map(r => [r.oid, r.typname]) : []);
  return results.map(r => {
    const entry = collected.get(r) ?? { rows: [], truncated: false };
    return { command: String(r.command).slice(0, 64), rowCount: typeof r.rowCount === 'number' ? r.rowCount : null,
      columns: r.fields.slice(0, COLUMN_LIMIT).map(f => ({ name: String(f.name).slice(0, 128), type: names.get(f.dataTypeID) ?? String(f.dataTypeID) })), rows: entry.rows, truncated: entry.truncated || r.fields.length > COLUMN_LIMIT };
  });
}

/**
 * DAT-304: administrative connection to a client database never solves name by its search_path. The project owner has ALL in `public` and created
 * `public.pg_advisory_xact_lock(integer)`: with `hashtext(...)` (int4) its function beats the native (bigint) and ran as admin (GRANT of owner from another project).
 * Set the path to pg_catalog and call with `::bigint` closes both ends.
 */
export const ADMIN_CLIENT_OPTIONS = '-c search_path=pg_catalog,pg_temp';
export const SYNC_LOCK_SQL = "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('lakebase-sync:' || $1)::bigint)";
// The same lock per session: open the internal role needs confirmed commands one by one (the login only sees what has already been confirmed).
const PROJECT_SESSION_LOCK_SQL = "SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtext('lakebase:' || $1)::bigint)";
const PROJECT_SESSION_UNLOCK_SQL = "SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('lakebase:' || $1)::bigint)";
/** No API operation like owner lasts this. Older internal session is not API: enforceAccess closes. */
const INTERNAL_SESSION_MS = 5 * 60_000;
export const PROJECT_LOCK_SQL = "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('lakebase:' || $1)::bigint)";

export function lakebaseHost(config: LakebaseHostConfig): LakebaseHost {
  const admin = new URL(config.adminUrl);
  if (!/^postgres(ql)?:$/.test(admin.protocol)) throw new Error('DATACUBE_LAKEBASE_ADMIN_URL must use postgres://');
  const pool = new pg.Pool({ connectionString: config.adminUrl, max: 2, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000, application_name: 'datacube-lakebase' });
  pool.on('error', () => { /* idle connection crashed: next call opens another */ });
  const urlFor = (database: string, user?: { name: string; password: string }) => {
    const url = new URL(config.adminUrl);
    url.pathname = `/${database}`;
    if (user) { url.username = encodeURIComponent(user.name); url.password = encodeURIComponent(user.password); }
    return url.toString();
  };
  /** Administrative connection to a client database. */
  async function inDatabase<T>(database: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: urlFor(database), connectionTimeoutMillis: 5_000, statement_timeout: 30_000, query_timeout: 35_000, options: ADMIN_CLIENT_OPTIONS, application_name: 'datacube-lakebase' });
    client.on('error', () => { /* the connection is closed just below */ });
    await client.connect();
    try { return await fn(client); } finally { await client.end().catch(() => undefined); }
  }
  const terminate = (c: Pick<pg.PoolClient, 'query'>, name: string) =>
    c.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND pid <> pg_backend_pid()', [name]);
  /** Closes the owner port (old designs had LOGIN with shared password) and guarantees internal role. With project lock. */
  async function ensureInternal(c: Pick<pg.PoolClient, 'query'>, physical: string) {
    const owner = role(ownerRole(physical)), api = role(apiRole(physical));
    const state = (await c.query<{ open: boolean; exists: boolean; wired: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1 AND rolcanlogin) AS open,
              EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $2) AS exists,
              EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles o ON o.oid = m.roleid JOIN pg_roles a ON a.oid = m.member
                       WHERE o.rolname = $1 AND a.rolname = $2 AND m.set_option AND m.inherit_option) AS wired`, [ownerRole(physical), apiRole(physical)])).rows[0]!;
    if (state.open) {
      await c.query(`ALTER ROLE ${owner} NOLOGIN PASSWORD NULL`);
      await terminate(c, ownerRole(physical));
    }
    if (!state.exists) await c.query(`CREATE ROLE ${api} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 20`);
    if (!state.wired) await c.query(`GRANT ${owner} TO ${api} WITH INHERIT TRUE, SET TRUE`);
  }
  /**
   * Connection that acts like the owner. There is no password stored anywhere: with the project lock, the internal role wins LOGIN and a drawn password, the API connects
   * and the role returns to NOLOGIN without password. Whoever uses SQL Editor can even change the password of the role they are on (Postgres leaves), but it
   * doesn't open anything later. `role` at the connection opening: current_user is the owner, and RESET ROLE returns to
   * the owner. Without the client query_timeout: with it the pg accumulates all lines; the deadline comes from the server statement_timeout and executeStatements clock.
   */
  const asOwner: OwnerSession = async (physical, database, fn) => {
    const target = databaseOf(physical, database), api = role(apiRole(physical));
    const password = newSecret();
    const client = new pg.Client({ connectionString: urlFor(target, { name: apiRole(physical), password }), connectionTimeoutMillis: 5_000, statement_timeout: 30_000,
      options: `-c role=${ownerRole(physical)}`, application_name: 'datacube-lakebase-sql' });
    client.on('error', () => { /* the connection is closed just below */ });
    const c = await pool.connect();
    let broken: Error | undefined;
    try {
      await c.query(PROJECT_SESSION_LOCK_SQL, [physical]);
      await ensureInternal(c, physical);
      // The short time (server clock) covers the API that falls between open and close.
      const until = (await c.query<{ until: string }>("SELECT (pg_catalog.clock_timestamp() + interval '30 seconds')::text AS until")).rows[0]!.until;
      try {
        await c.query(`ALTER ROLE ${api} LOGIN PASSWORD ${literal(scramVerifier(password))} VALID UNTIL ${literal(until)}`);
        await client.connect();
      } finally { await c.query(`ALTER ROLE ${api} NOLOGIN PASSWORD NULL`); }
      await c.query(PROJECT_SESSION_UNLOCK_SQL, [physical]);
    } catch (error) {
      await client.end().catch(() => undefined);
      // Returning the connection to the locked lock would lock the project: discards.
      broken = error as Error;
      throw error;
    } finally { c.release(broken); }
    try { return await fn(client); } finally { await client.end().catch(() => undefined); }
  };
  /** What the template does not take (and time restoration does not either): ACL from the database, comment and the settings per role database. */
  async function grantBranchAccess(physical: string, child: string) {
    const owner = role(ownerRole(physical));
    await pool.query(`REVOKE ALL ON DATABASE ${child} FROM PUBLIC`);
    await pool.query(`GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${child} TO ${owner}`);
    await pool.query(`COMMENT ON DATABASE ${child} IS 'Datacube Datacube Database branch'`);
    const people = (await pool.query<{ rolname: string }>('SELECT rolname FROM pg_roles WHERE starts_with(rolname, $1)', [`${physical}_u_`])).rows.map(r => r.rolname).filter(n => ROLE.test(n));
    const managers = new Set((await pool.query<{ rolname: string }>(
      'SELECT m.rolname FROM pg_auth_members a JOIN pg_roles o ON o.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE o.rolname = $1', [ownerRole(physical)])).rows.map(r => r.rolname));
    for (const name of people) {
      await pool.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${child} TO ${role(name)}`);
      if (managers.has(name)) await pool.query(`ALTER ROLE ${role(name)} IN DATABASE ${child} SET role TO ${literal(ownerRole(physical))}`);
    }
  }
  let cached: { at: number; version: LakebaseVersion | null } | null = null;
  let hasActivityRoutine: boolean | undefined;
  async function connectionActivity(physical: string): Promise<LakebaseMetrics['connectionActivity']> {
    db(physical);
    type Activity = NonNullable<LakebaseMetrics['connectionActivity']>;
    try {
      if (hasActivityRoutine === undefined) {
        const probe = { text: LAKEBASE_ACTIVITY_ROUTINE_SQL, query_timeout: 5000 };
        hasActivityRoutine = (await pool.query<{ available: boolean }>(probe)).rows[0]?.available === true;
      }
      const query = { text: hasActivityRoutine ? MANAGED_ACTIVITY_SQL : LAKEBASE_CONNECTION_ACTIVITY_SQL, values: [physical], query_timeout: 5000 };
      const activity = (await pool.query<Omit<Activity, 'observedAt'> & { observedAt: Date }>(query)).rows[0];
      return activity && { ...activity, observedAt: activity.observedAt.toISOString() };
    } catch {
      return undefined;
    }
  }
  /** Roles and GRANTs of a project in a project-by-project advisory lock transaction (the admin pool is one database, and the lock is per database): Data API,
   * Connect and promotion readings do not run over in pg_authid, pg_database and pg_auth_members ("tuple concurrently updated"). */
  async function withProjectLock<T>(physical: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(PROJECT_LOCK_SQL, [physical]);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (error) { await c.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { c.release(); }
  }
  /** Without being a member of the owner, the standard SET role is not valid in any of the project's databases (nor in branches). */
  async function demote(c: pg.PoolClient, physical: string, r: string, owner: string) {
    const all = (await c.query<{ datname: string }>('SELECT datname FROM pg_database WHERE datname = $1 OR starts_with(datname, $2)', [physical, `${physical}_b_`])).rows.map(x => x.datname).filter(n => PHYSICAL.test(n) || BRANCH_DB.test(n));
    for (const name of all) await c.query(`ALTER ROLE ${r} IN DATABASE ${anyDb(name)} RESET role`);
    await c.query(`REVOKE ${owner} FROM ${r}`);
  }
  /** Person's role for Data API (Can use): Creates without LOGIN or password if missing (Connect then gives LOGIN and password without exchanging anything here), with
   * CONNECT in the database, and lets the owner enter it only by SET ROLE (without inheriting). Idempotent; never touches the password of a role that already
   * exists. Common reading does not write in the catalog: GRANTs only when missing. */
  async function ensureReader(physical: string, name: string) {
    const r = role(name), owner = role(ownerRole(physical));
    await withProjectLock(physical, async c => {
      if (!(await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount) {
        try {
          await c.query('SAVEPOINT criar');
          await c.query(`CREATE ROLE ${r} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 10`);
        } catch (error) {
          // Another session (without the lock) created at the same time: 42710 (duplicate_object) or 23505 (pg_authid_rolname_index).
          const code = (error as { code?: string }).code;
          if (code !== '42710' && code !== '23505') throw error;
          await c.query('ROLLBACK TO SAVEPOINT criar');
        }
      }
      const state = (await c.query<{ connect: boolean; manager: boolean; wired: boolean }>(
        `SELECT has_database_privilege($4, $3, 'CONNECT') AS connect,
                EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = $2::regrole AND member = $1::regrole) AS manager,
                EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = $1::regrole AND member = $2::regrole AND set_option AND NOT inherit_option) AS wired`,
        [`"${name}"`, `"${ownerRole(physical)}"`, physical, name])).rows[0];
      if (!state?.connect) await c.query(`GRANT CONNECT ON DATABASE ${db(physical)} TO ${r}`);
      // Who Can manages and no longer is a member of the owner: without leaving, the GRANT below would be circular association.
      if (state?.manager) await demote(c, physical, r, owner);
      if (!state?.wired) await c.query(`GRANT ${r} TO ${owner} WITH INHERIT FALSE, SET TRUE`);
    });
  }
  const host: LakebaseHost = {
    publicHost: config.publicHost, publicPort: config.publicPort, sslmode: config.sslmode,
    connectionActivity,
    async version() {
      if (cached && Date.now() - cached.at < 60_000) return cached.version;
      const num = Number((await pool.query<{ v: string }>("SELECT current_setting('server_version_num') AS v")).rows[0]?.v ?? 0);
      const major = String(Math.floor(num / 10000));
      cached = { at: Date.now(), version: (['16', '17', '18'] as const).find(v => v === major) ?? null };
      return cached.version;
    },
    asOwner,
    async provision(physical, _projectId) {
      const owner = role(ownerRole(physical));
      await pool.query(`CREATE ROLE ${owner} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
      await pool.query(`CREATE DATABASE ${db(physical)}`);
      await pool.query(`REVOKE ALL ON DATABASE ${db(physical)} FROM PUBLIC`);
      await pool.query(`GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${db(physical)} TO ${owner}`);
      await pool.query(`COMMENT ON DATABASE ${db(physical)} IS 'Datacube Datacube Database project'`);
      await inDatabase(physical, async client => { await client.query(`GRANT ALL ON SCHEMA public TO ${owner}`); });
    },
    async drop(physical, roles) {
      // Branches first (copies of the project database); the registration may not know one that was half-way.
      const branches = (await pool.query<{ datname: string }>('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [`${db(physical).slice(1, -1)}_b_`])).rows.map(r => r.datname).filter(n => BRANCH_DB.test(n));
      for (const branch of branches) await pool.query(`DROP DATABASE IF EXISTS ${ident(branch, BRANCH_DB)} WITH (FORCE)`);
      await pool.query(`DROP DATABASE IF EXISTS ${db(physical)} WITH (FORCE)`);
      // Also the project roles that the registration does not know (token issued in a transaction that did not confirm).
      const found = (await pool.query<{ rolname: string }>("SELECT rolname FROM pg_roles WHERE starts_with(rolname, $1)", [`${db(physical).slice(1, -1)}_`])).rows.map(r => r.rolname).filter(r => ROLE.test(r));
      const all = [...new Set([...roles, ...found])];
      for (const name of [...all.filter(r => r !== ownerRole(physical)), ownerRole(physical)]) await pool.query(`DROP ROLE IF EXISTS ${role(name)}`);
    },
    async setConnections(database, allow) {
      await pool.query(`ALTER DATABASE ${anyDb(database)} ALLOW_CONNECTIONS ${allow ? 'true' : 'false'}`);
      if (!allow) await pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [database]);
    },
    async createBranch(physical, branchDb, source) {
      const sourceName = databaseOf(physical, source);
      const parent = anyDb(sourceName), child = branchOf(physical, branchDb), owner = role(ownerRole(physical));
      // PostgreSQL only copies (TEMPLATE) a database without other connections: closes new connections and closes open ones during copying.
      // The previous state is read before and returned exactly as it was; if it does not open again, the error is said, not swallowed.
      const before = (await pool.query<{ allow: boolean }>('SELECT datallowconn AS allow FROM pg_database WHERE datname = $1', [sourceName])).rows[0];
      if (!before) throw new RangeError('project database not found');
      await pool.query(`ALTER DATABASE ${parent} ALLOW_CONNECTIONS false`);
      let failure: unknown;
      try {
        await pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [sourceName]);
        await pool.query(`CREATE DATABASE ${child} TEMPLATE ${parent}`);
      } catch (error) { failure = error; }
      let reopened = false;
      for (let attempt = 0; attempt < 3 && !reopened; attempt++) {
        try { await pool.query(`ALTER DATABASE ${parent} ALLOW_CONNECTIONS ${before.allow ? 'true' : 'false'}`); reopened = true; }
        catch { await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1))); }
      }
      if (!reopened) {
        // Without being able to reopen the parent branch, the copy should not stay: delete the new database (if any) before telling what happened.
        await pool.query(`DROP DATABASE IF EXISTS ${child} WITH (FORCE)`).catch(() => undefined);
        throw new Error('The parent branch could not be reopened; start its compute again.', failure ? { cause: failure } : undefined);
      }
      if (failure) throw failure;
      try {
        await grantBranchAccess(physical, child);
      } catch (error) {
        await pool.query(`DROP DATABASE IF EXISTS ${child} WITH (FORCE)`).catch(() => undefined);
        throw error;
      }
    },
    async createRestoreTarget(physical, branchDb) {
      const child = branchOf(physical, branchDb), owner = role(ownerRole(physical)), loader = `"${RESTORE_LOADER_ROLE}"`;
      await pool.query(`CREATE DATABASE ${child}`);
      try {
        await pool.query(`REVOKE ALL ON DATABASE ${child} FROM PUBLIC`);
        await pool.query(`GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${child} TO ${owner}`);
        await pool.query(`GRANT CONNECT ON DATABASE ${child} TO ${loader}`);
        // The public schema is from the database owner (the administrative role); the project owner needs to create objects on it, as in the project database.
        await inDatabase(branchDb, async client => { await client.query(`GRANT ALL ON SCHEMA public TO ${owner}`); });
        // Only SET (take the owner in charge), without inheriting his privileges. Taken out in finishRestore.
        await pool.query(`GRANT ${owner} TO ${loader} WITH SET TRUE, INHERIT FALSE`);
      } catch (error) {
        await pool.query(`DROP DATABASE IF EXISTS ${child} WITH (FORCE)`).catch(() => undefined);
        throw error;
      }
    },
    async finishRestore(physical, branchDb, ok, othersPending = false) {
      const child = branchOf(physical, branchDb), owner = role(ownerRole(physical)), loader = `"${RESTORE_LOADER_ROLE}"`;
      // Always closes access for the load role first: successfully or unsuccessfully the load role is not connected to the owner or database.
      // The participation in the owner is from the project, not from the database: it only leaves when no other restoration of it waits in the sidecar queue.
      if (!othersPending) await pool.query(`REVOKE ${owner} FROM ${loader}`);
      await pool.query(`REVOKE CONNECT ON DATABASE ${child} FROM ${loader}`).catch(() => undefined);
      await pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND usename = $2 AND pid <> pg_backend_pid()', [branchDb, RESTORE_LOADER_ROLE]).catch(() => undefined);
      if (!ok) { await pool.query(`DROP DATABASE IF EXISTS ${child} WITH (FORCE)`); return; }
      await grantBranchAccess(physical, child);
    },
    async restoreAccessOpen() {
      const rows = (await pool.query<{ rolname: string }>('SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles l ON l.oid = m.member WHERE l.rolname = $1', [RESTORE_LOADER_ROLE])).rows;
      return rows.map(r => r.rolname).filter(n => ROLE.test(n) && n.endsWith('_owner')).map(n => n.slice(0, -'_owner'.length));
    },
    async closeRestoreAccess(physical) {
      await pool.query(`REVOKE ${role(ownerRole(physical))} FROM "${RESTORE_LOADER_ROLE}"`);
    },
    async sweepBranches(physical, keep) {
      db(physical);
      const kept = new Set(keep.map(name => { branchOf(physical, name); return name; }));
      const found = (await pool.query<{ datname: string }>('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [`${physical}_b_`])).rows.map(r => r.datname).filter(n => BRANCH_DB.test(n));
      for (const name of found) if (!kept.has(name)) await pool.query(`DROP DATABASE IF EXISTS ${branchOf(physical, name)} WITH (FORCE)`);
    },
    async dropBranch(physical, branchDb) {
      await pool.query(`DROP DATABASE IF EXISTS ${branchOf(physical, branchDb)} WITH (FORCE)`);
    },
    async issueToken(physical, name, _displayName, manage, token, expiresAt, branchDatabase) {
      const database = databaseOf(physical, branchDatabase);
      const r = role(name), owner = role(ownerRole(physical));
      const verifier = literal(scramVerifier(token)), until = literal(expiresAt.toISOString());
      // One lock per project: Data API reading, Connect and promotion Can manage move the same roles and GRANTs.
      await withProjectLock(physical, async c => {
        const exists = (await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount;
        // LOGIN: The role may have been created without LOGIN by Data API (read Can use before the first Connect). The password never changes in reading.
        if (exists) await c.query(`ALTER ROLE ${r} LOGIN CONNECTION LIMIT 10 PASSWORD ${verifier} VALID UNTIL ${until}`);
        else {
          await c.query(`CREATE ROLE ${r} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 10 PASSWORD ${verifier} VALID UNTIL ${until}`);
        }
        // Idempotent: the user role is the whole project and each branch is another database, which it only accesses after this GRANT.
        await c.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${anyDb(database)} TO ${r}`);
        // Role comments are global and visible to any cluster connection. Identity stays in the canonical register, with RLS.
        await c.query(`COMMENT ON ROLE ${r} IS NULL`);
        // Can manage on Datacube = member of the owner role and, when entering the project database, already acts as it (SET ROLE default): what to
        // create is from owner, and SQL Editor and other people with Can manage see. session_user remains the user role (track in Postgres).
        // Only Can use = connects with the role itself, and the owner grants the rest by SQL (GRANT).
        if (manage) {
          // The owner can be a member of the person's role (Data API SET); Postgres prohibits circular association.
          await c.query(`REVOKE ${r} FROM ${owner}`);
          await c.query(`GRANT ${owner} TO ${r}`);
          await c.query(`ALTER ROLE ${r} IN DATABASE ${anyDb(database)} SET role TO ${literal(ownerRole(physical))}`);
        } else {
          await demote(c, physical, r, owner);
        }
      });
    },
    async issueAppRole(physical, name, password) {
      appRole(physical, name);
      // Idempotent (link, deploy and start repeat): creates the role if missing, keeps or defines the password, and always remakes LOGIN, CONNECT, CREATE
      // and the limit. Redoing LOGIN is what reactivates a role that remained NOLOGIN (revokeAppRole) for a disengagement that did not confirm.
      await host.issueToken(physical, name, '', false, password, new Date('2999-01-01T00:00:00Z'));
      await withProjectLock(physical, async c => {
        await c.query(`ALTER ROLE ${role(name)} LOGIN CONNECTION LIMIT 3 VALID UNTIL 'infinity'`);
        await c.query(`GRANT CONNECT, TEMPORARY, CREATE ON DATABASE ${db(physical)} TO ${role(name)}`);
      });
    },
    async revokeAppRole(physical, name) {
      appRole(physical, name);
      if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount) return;
      await pool.query(`ALTER ROLE ${role(name)} NOLOGIN PASSWORD NULL`);
      await pool.query(`REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE ${db(physical)} FROM ${role(name)}`);
      await pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND pid <> pg_backend_pid()', [name]);
    },
    async revokeIdentityRole(physical, name) {
      appRole(physical, name);
      const r = role(name), owner = role(ownerRole(physical));
      await withProjectLock(physical, async c => {
        if (!(await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount) return;
        await demote(c, physical, r, owner);
        await c.query(`ALTER ROLE ${r} NOLOGIN PASSWORD NULL`);
        const names = (await c.query<{ datname: string }>('SELECT datname FROM pg_database WHERE datname = $1 OR starts_with(datname, $2)', [physical, `${physical}_b_`])).rows.map(x => x.datname).filter(n => PHYSICAL.test(n) || BRANCH_DB.test(n));
        for (const n of names) await c.query(`REVOKE CONNECT, TEMPORARY ON DATABASE ${anyDb(n)} FROM ${r}`);
        await terminate(c, name);
        // The manager may have opened a connection to the internal role (see asOwner): it closes the ones that exist.
        await terminate(c, apiRole(physical));
      });
      // Between NOLOGIN and commit a new connection could still enter: closes again, already confirmed.
      await terminate(pool, name);
    },
    async demoteIdentityRole(physical, name) {
      appRole(physical, name);
      await withProjectLock(physical, async c => {
        if (!(await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount) return;
        await demote(c, physical, role(name), role(ownerRole(physical)));
        // An open session like owner keeps the privileges of the owner until disconnect: closes (the person asks for another token like Can use).
        await terminate(c, name);
        await terminate(c, apiRole(physical));
      });
    },
    async enforceAccess(physical, levels) {
      const names = [...levels.keys()];
      for (const name of names) appRole(physical, name);
      await withProjectLock(physical, async c => {
        // Project whose database is not on this server (restoration on another host): nothing to close.
        if (!(await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [ownerRole(physical)])).rowCount) return;
        await ensureInternal(c, physical);
        // Like the internal role itself: without this the administrative role (without pg_read_all_stats) does not see the beginning of the session.
        await c.query(`GRANT ${role(apiRole(physical))} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
        await c.query(`SET LOCAL ROLE ${role(apiRole(physical))}`);
        await c.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND backend_start < clock_timestamp() - $2 * interval \'1 millisecond\'', [apiRole(physical), config.internalSessionMs ?? INTERNAL_SESSION_MS]);
        await c.query('RESET ROLE');
      });
      const found = names.length ? (await pool.query<{ name: string; login: boolean; connect: boolean; manager: boolean }>(
        `SELECT r.rolname AS name, r.rolcanlogin AS login,
                EXISTS (SELECT 1 FROM pg_database d WHERE d.datname = $2 AND has_database_privilege(r.oid, d.oid, 'CONNECT')) AS connect,
                EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles o ON o.oid = m.roleid WHERE o.rolname = $3 AND m.member = r.oid) AS manager
           FROM pg_roles r WHERE r.rolname = ANY($1::text[])`, [names, physical, ownerRole(physical)])).rows : [];
      const out = { revoked: [] as string[], demoted: [] as string[] };
      for (const state of found) {
        const level = levels.get(state.name);
        if (level === 'none' && (state.login || state.connect || state.manager)) { await host.revokeIdentityRole(physical, state.name); out.revoked.push(state.name); }
        else if (level === 'use' && state.manager) { await host.demoteIdentityRole(physical, state.name); out.demoted.push(state.name); }
      }
      return out;
    },
    async run(physical, sql, branchDatabase) {
      return asOwner(physical, databaseOf(physical, branchDatabase), client => executeStatements(client, sql));
    },
    async tables(physical, branchDatabase) {
      const database = databaseOf(physical, branchDatabase); // Always validate database names, even for requests outside the route.
      return asOwner(physical, database, async client => {
        await client.query('BEGIN READ ONLY');
        try {
          await client.query('SET LOCAL search_path=pg_catalog');
          await client.query("SET LOCAL statement_timeout='5s'");
          const {rows}=await client.query<{schema:string;name:string;kind:LakebaseTableMetadata['kind'];columnCount:number;primaryKey:string[];columns:LakebaseColumnMetadata[]}>(LAKEBASE_TABLES_SQL);
          return {database,role:ownerRole(physical),observedAt:new Date().toISOString(),truncated:rows.length>100,
            items:rows.slice(0,100).map(row=>({...row,columnsTruncated:row.columnCount>row.columns.length}))};
        } finally { await client.query('ROLLBACK').catch(()=>undefined); }
      });
    },
    async writeRow(physical, change) {
      db(physical);
      return asOwner(physical, physical, async client => {
        await client.query('BEGIN');
        try {
          await client.query("SET LOCAL statement_timeout='10s'");
          const found = (await client.query<{ name: string; generated: string; identity: string }>(
            `SELECT a.attname AS name, a.attgenerated AS generated, a.attidentity AS identity
               FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
              WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p') AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
                AND a.attnum>0 AND NOT a.attisdropped`, [change.schema, change.table])).rows;
          if (!found.length) throw new RowRefusal(404, 'Table not found.');
          // Synced table: the owner is the internal role of synchronisations; no one edits line of it (the content comes from the source).
          const tableOwner = (await client.query<{ owner: string }>(
            'SELECT pg_catalog.pg_get_userbyid(c.relowner) AS owner FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2', [change.schema, change.table])).rows[0]?.owner;
          if (tableOwner === syncRole(physical)) throw new RowRefusal(409, 'Read-only: synced table');
          const pk = (await client.query<{ name: string }>(
            `SELECT a.attname AS name FROM pg_catalog.pg_index i
               CROSS JOIN LATERAL pg_catalog.unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum,ord)
               JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum
              WHERE i.indrelid=(SELECT c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2) AND i.indisprimary
              ORDER BY k.ord`, [change.schema, change.table])).rows.map(r => r.name);
          if (!pk.length) throw new RowRefusal(409, 'Read-only: table has no primary key.');
          const columns = new Map(found.map(c => [c.name, c]));
          const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
          const values = Object.entries(change.values), key = Object.entries(change.key);
          for (const [name] of [...values, ...key]) if (!columns.has(name)) throw new RowRefusal(422, `Column "${name}" does not exist in this table.`);
          for (const [name] of values) {
            const c = columns.get(name)!;
            if (c.generated || c.identity === 'a') throw new RowRefusal(422, `Column "${name}" is generated and cannot be set.`);
          }
          if (change.op !== 'insert') {
            if (key.length !== pk.length || !pk.every(name => name in change.key)) throw new RowRefusal(422, `The key must have exactly the primary key columns: ${pk.join(', ')}.`);
            if (key.some(([, value]) => value === null)) throw new RowRefusal(422, 'A primary key value cannot be NULL.');
          }
          if (change.op === 'update' && !values.length) throw new RowRefusal(422, 'Nothing to update.');
          // Values always as parameters (Postgres infers type by column); identifiers already checked in the catalog and cited.
          const params: (string | null)[] = [];
          const bind = (value: string | null) => `$${params.push(value)}`;
          const target = `${quote(change.schema)}.${quote(change.table)}`;
          const where = key.map(([name, value]) => `${quote(name)} = ${bind(value)}`).join(' AND ');
          let text: string;
          if (change.op === 'insert') text = values.length ? `INSERT INTO ${target} (${values.map(([n]) => quote(n)).join(', ')}) VALUES (${values.map(([, v]) => bind(v)).join(', ')})` : `INSERT INTO ${target} DEFAULT VALUES`;
          else if (change.op === 'update') { const set = values.map(([n, v]) => `${quote(n)} = ${bind(v)}`).join(', '); text = `UPDATE ${target} SET ${set} WHERE ${where}`; }
          else text = `DELETE FROM ${target} WHERE ${where}`;
          const rowCount = (await client.query(text, params)).rowCount ?? 0;
          if (rowCount !== 1) throw new RowRefusal(409, change.op === 'insert' ? 'The row was not inserted.' : 'The row was not found or changed; no row was written. Reload the table.');
          await client.query('COMMIT');
          return { rowCount };
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw error;
        }
      });
    },
    async dataApiRead(physical, schema, table, query, identity) {
      db(physical);
      const owner = role(ownerRole(physical));
      let actAs = owner;
      if (!identity.manage) {
        appRole(physical, identity.role);
        actAs = role(identity.role);
        await ensureReader(physical, identity.role);
      }
      return asOwner(physical, physical, async client => {
        await client.query('BEGIN READ ONLY');
        try {
          // Can manage: SET LOCAL ROLE owner (`SET role` per Connect database is only valid on login, so here it is done directly). Can use: the role of
          // the person himself, only with what he received for GRANT, and its RLS. From now on current_user is that role.
          await client.query(`SET LOCAL ROLE ${actAs}`);
          await client.query('SET LOCAL search_path=pg_catalog');
          await client.query("SET LOCAL statement_timeout='10s'");
          const visible = (await client.query<{ name: string; allowed: boolean }>(
            `SELECT a.attname AS name, pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT') AS allowed FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
              WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
                AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`, [schema, table])).rows;
          // Without SELECT in any column = 404, equal to a table that does not exist (does not reveal that it exists). Column without privilege = 403, no value.
          const found = visible.filter(r => r.allowed).map(r => r.name);
          if (!found.length) throw new RowRefusal(404, 'Table not found.');
          const known = new Set(visible.map(r => r.name)), granted = new Set(found);
          const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
          const need = (name: string) => {
            if (!known.has(name)) throw new RowRefusal(400, `Column "${name}" does not exist in this table.`);
            if (!granted.has(name)) throw new RowRefusal(403, `Permission denied for column "${name}".`);
            return quote(name);
          };
          const columns = query.select ?? found;
          const list = columns.map(c => `pg_catalog.left(${need(c)}::text,100000)`).join(', ');
          const params: unknown[] = [];
          const bind = (value: unknown) => `$${params.push(value)}`;
          const where = query.filters.map(f => {
            const col = need(f.column);
            if (f.op === 'is') return f.value === null ? `${col} IS NULL` : `${col} IS ${f.value ? 'TRUE' : 'FALSE'}`;
            if (f.op === 'in') return `${col} = ANY(${bind(f.value)})`;
            if (f.op === 'like' || f.op === 'ilike') return `${col}::text ${f.op === 'like' ? 'LIKE' : 'ILIKE'} ${bind(f.value)}`;
            const sql = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[f.op];
            return `${col} ${sql} ${bind(f.value)}`;
          });
          const order = query.order.map(o => `${need(o.column)} ${o.direction === 'desc' ? 'DESC' : 'ASC'}${o.nulls ? ` NULLS ${o.nulls === 'first' ? 'FIRST' : 'LAST'}` : ''}`);
          const text = `SELECT ${list} FROM ${quote(schema)}.${quote(table)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}${order.length ? ` ORDER BY ${order.join(', ')}` : ''} LIMIT ${query.limit + 1} OFFSET ${query.offset}`;
          // Cursor in batches with the same byte roof of SQL Editor: 1000 large cell lines do not reach entire memory. When hitting the ceiling the page
          // comes out smaller and Content-Range indicates that there is more (the client follows by offset).
          await client.query({ text: `DECLARE data_api NO SCROLL CURSOR FOR ${text}`, values: params as string[] });
          const rows: (string | null)[][] = [];
          let bytes = 0, cut = false;
          while (rows.length <= query.limit && !cut) {
            const batch = (await client.query<(string | null)[]>({ text: 'FETCH 50 FROM data_api', rowMode: 'array' })).rows;
            for (const row of batch) {
              const size = row.reduce((sum, cell) => sum + (cell === null ? 4 : cell.length * 2 + 8), 16);
              if (rows.length && bytes + size > RESULT_BYTES) { cut = true; break; }
              bytes += size; rows.push(row);
            }
            if (batch.length < 50) break;
          }
          return { columns, rows, cut };
        } finally { await client.query('ROLLBACK').catch(() => undefined); }
      });
    },
    async syncBegin(physical, database, load) {
      const target = databaseOf(physical, database);
      const sync = role(syncRole(physical)), owner = role(ownerRole(physical));
      const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const tmp = `${load.table}__new`;
      if (tmp.length > 63) throw new RowRefusal(422, 'The table name is too long for a synced table (at most 57 characters).');
      // Internal role: created once per project, without LOGIN. The administrative server enters it only by SET ROLE (without inheriting anything from it).
      await withProjectLock(physical, async c => {
        if (!(await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [syncRole(physical)])).rowCount) {
          await c.query(`CREATE ROLE ${sync} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        }
        await c.query(`GRANT ${sync} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
        await c.query(`GRANT ${owner} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
      });
      const client = new pg.Client({ connectionString: urlFor(target), connectionTimeoutMillis: 5_000, statement_timeout: 120_000, options: ADMIN_CLIENT_OPTIONS, application_name: 'datacube-lakebase-sync' });
      client.on('error', () => { /* transaction drops together: abort closes */ });
      await client.connect();
      let open = true;
      const fail = async (error: unknown): Promise<never> => { open = false; await client.query('ROLLBACK').catch(() => undefined); await client.end().catch(() => undefined); throw error; };
      let used = 0, loaded = 0, rows = 0;
      try {
        await client.query('BEGIN');
        await client.query(SYNC_LOCK_SQL, [`${target}.${load.schema}.${load.table}`]);
        used = Number((await client.query<{ n: string }>('SELECT pg_database_size(current_database())::text AS n')).rows[0]!.n);
        const schemaOwner = (await client.query<{ owner: string }>('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1', [load.schema])).rows[0]?.owner;
        if (schemaOwner === undefined) {
          // The internal role only wins CREATE in the database by the time of creating this schema (the same transaction).
          await client.query(`GRANT CREATE ON DATABASE ${q(target)} TO ${sync}`);
          await client.query(`SET LOCAL ROLE ${sync}`);
          await client.query(`CREATE SCHEMA ${q(load.schema)}`);
          await client.query('RESET ROLE');
          await client.query(`REVOKE CREATE ON DATABASE ${q(target)} FROM ${sync}`);
        } else if (schemaOwner !== syncRole(physical)) {
          throw new RowRefusal(422, `The schema "${load.schema}" already exists in the destination and is not managed by synced tables. Use another Datacube Catalog schema name or remove it first.`);
        }
        await client.query(`SET LOCAL ROLE ${sync}`);
        const existing = (await client.query<{ owner: string }>(
          'SELECT pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2', [load.schema, load.table])).rows[0];
        if (existing && existing.owner !== syncRole(physical)) throw new RowRefusal(422, `A table named "${load.schema}"."${load.table}" already exists in the destination and is not a synced table.`);
        if (existing) {
          const views = (await client.query<{ name: string }>(
            `SELECT DISTINCT v.relnamespace::regnamespace::text || '.' || v.relname AS name FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
               JOIN pg_class v ON v.oid = r.ev_class WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = to_regclass($1) AND v.oid <> d.refobjid ORDER BY 1 LIMIT 5`,
            [`${q(load.schema)}.${q(load.table)}`])).rows.map(r => r.name);
          if (views.length) throw new RowRefusal(422, `The table has dependent views (${views.join(', ')}). Drop them before syncing: the swap has to drop the previous table. The previous data was kept.`);
        }
        await client.query(`GRANT USAGE ON SCHEMA ${q(load.schema)} TO ${owner} WITH GRANT OPTION`);
        await client.query(`DROP TABLE IF EXISTS ${q(load.schema)}.${q(tmp)}`);
        await client.query(`CREATE TABLE ${q(load.schema)}.${q(tmp)} (${load.columns.map(c => `${q(c.name)} ${c.pgType}`).join(', ')})`);
      } catch (error) { return fail(error); }
      const full = `${q(load.schema)}.${q(tmp)}`;
      const insert = `INSERT INTO ${full} SELECT * FROM json_populate_recordset(NULL::${full}, $1::json)`;
      const role2 = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const tooBig = (need: number) => new RowRefusal(422, `The table does not fit in the Datacube Database storage: about ${Math.ceil(need / 1048576)} MiB would be needed and the limit is ${Math.floor(load.capacityBytes / 1048576)} MiB. The previous data was kept.`);
      return {
        async write(batch, bytes) {
          if (!open) throw new RowRefusal(409, 'The synchronization was already closed.');
          try {
            loaded += bytes;
            if (used + loaded > load.capacityBytes) throw tooBig(used + loaded);
            // Jsonb columns receive the already parseated value (real array/objeto), not text as scalar string.
            const objects = batch.map(row => Object.fromEntries(load.columns.map((c, i) => [c.name, c.pgType === 'jsonb' && typeof row[i] === 'string' ? JSON.parse(row[i]!) : row[i] ?? null])));
            await client.query(insert, [JSON.stringify(objects)]);
            rows += batch.length;
          } catch (error) { return fail(error); }
        },
        async finish() {
          if (!open) throw new RowRefusal(409, 'The synchronization was already closed.');
          try {
            const keyName = `${load.table.slice(0, 40)}_${randomBytes(5).toString('hex')}_pkey`;
            await client.query(`ALTER TABLE ${full} ADD CONSTRAINT ${q(keyName)} PRIMARY KEY (${load.primaryKey.map(q).join(', ')})`);
            const size = Number((await client.query<{ n: string }>('SELECT pg_total_relation_size($1::regclass)::text AS n', [full])).rows[0]!.n);
            if (used + size > load.capacityBytes) throw tooBig(used + size);
            // Just SELECT, and with GRANT OPTION for the project owner to pass on to whoever he wants. No one else writes: no privilege, no trigger.
            await client.query(`GRANT SELECT ON ${full} TO ${owner} WITH GRANT OPTION`);
            const guard = `${q(load.schema)}.datacube_synced_readonly`;
            await client.query(`CREATE OR REPLACE FUNCTION ${guard}() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $f$ BEGIN IF current_user::text <> TG_ARGV[0] THEN RAISE EXCEPTION 'Read-only: synced table' USING ERRCODE = '42501'; END IF; RETURN NULL; END $f$`);
            await client.query(`CREATE TRIGGER datacube_synced_readonly BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON ${full} FOR EACH STATEMENT EXECUTE FUNCTION ${guard}(${literal(syncRole(physical))})`);
            const live = `${q(load.schema)}.${q(load.table)}`, old = `${load.table}__old`;
            if (old.length > 63) throw new RowRefusal(422, 'The table name is too long for a synced table (at most 57 characters).');
            if ((await client.query('SELECT to_regclass($1) AS t', [live])).rows[0]!.t) {
              // The SELECT that the owner passed (who has Can use) live in the old table ACL: remakes in the new one, with the same big one (owner or inner role).
              const acl = (await client.query<{ grantee: string | null; grantor: string; grantable: boolean }>(
                `SELECT CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END AS grantee, pg_get_userbyid(a.grantor) AS grantor, a.is_grantable AS grantable
                   FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid = to_regclass($1) AND a.privilege_type = 'SELECT' ORDER BY 1, 2`, [live])).rows;
              for (const entry of acl) {
                if (entry.grantee === syncRole(physical) || entry.grantee === ownerRole(physical) && entry.grantor === syncRole(physical)) continue;
                const as = entry.grantor === ownerRole(physical) ? owner : sync;
                const to = entry.grantee === null ? 'PUBLIC' : role2(entry.grantee);
                if (as !== sync) await client.query('RESET ROLE');
                if (as !== sync) await client.query(`SET LOCAL ROLE ${as}`);
                await client.query(`GRANT SELECT ON ${full} TO ${to}${entry.grantable ? ' WITH GRANT OPTION' : ''}`);
                if (as !== sync) { await client.query('RESET ROLE'); await client.query(`SET LOCAL ROLE ${sync}`); }
              }
              await client.query("SET LOCAL lock_timeout = '5s'");
              await client.query(`ALTER TABLE ${live} RENAME TO ${q(old)}`);
              await client.query(`ALTER TABLE ${full} RENAME TO ${q(load.table)}`);
              await client.query(`DROP TABLE ${q(load.schema)}.${q(old)}`);
            } else await client.query(`ALTER TABLE ${full} RENAME TO ${q(load.table)}`);
            await client.query('COMMIT');
            open = false;
            await client.end().catch(() => undefined);
            return { rows, bytes: size };
          } catch (error) {
            if ((error as { code?: string })?.code === '55P03') return fail(new SyncLockTimeout(409, 'The table is in use and could not be swapped within 5 seconds. The previous data was kept; the synchronization will be tried again.'));
            return fail(error);
          }
        },
        async abort() { if (open) await fail(new Error('aborted')).catch(() => undefined); },
      };
    },
    async syncDrop(physical, database, schema, table) {
      const target = databaseOf(physical, database);
      const sync = role(syncRole(physical));
      const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
      if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [syncRole(physical)])).rowCount) return;
      await inDatabase(target, async client => {
        await client.query('BEGIN');
        try {
          await client.query(`GRANT ${sync} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
          const owned = (await client.query<{ owner: string }>(
            'SELECT pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2', [schema, table])).rows[0];
          if (owned?.owner === syncRole(physical)) {
            await client.query(`SET LOCAL ROLE ${sync}`);
            await client.query(`DROP TABLE ${q(schema)}.${q(table)}`);
            // Schema only disappears if it is empty (only the function of the lock is left).
            await client.query('SAVEPOINT limpar');
            try { await client.query(`DROP FUNCTION IF EXISTS ${q(schema)}.datacube_synced_readonly()`); await client.query(`DROP SCHEMA ${q(schema)}`); await client.query('RELEASE SAVEPOINT limpar'); }
            catch { await client.query('ROLLBACK TO SAVEPOINT limpar'); }
          }
          await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
      });
    },
    async metrics(physical) {
      db(physical);
      const snapshot = await asOwner(physical, physical, async client => {
        await client.query('BEGIN READ ONLY');
        try {
          await client.query('SET LOCAL search_path=pg_catalog');
          await client.query("SET LOCAL statement_timeout='5s'");
          const {rows}=await client.query<Omit<LakebaseMetrics,'database'|'observedAt'|'statsResetAt'>&{statsResetAt:Date|null}>(LAKEBASE_METRICS_SQL);
          const row=rows[0];
          if(!row)throw new Error('The PostgreSQL server did not return statistics for this database.');
          return {...row,database:physical,observedAt:new Date().toISOString(),statsResetAt:row.statsResetAt?.toISOString()??null};
        }finally{await client.query('ROLLBACK').catch(()=>undefined);}
      });
      // The project observation client has already been closed. The sample does not count it as cargo.
      const activity = await connectionActivity(physical);
      return activity ? { ...snapshot, connectionActivity: activity } : snapshot;
    },
    async close() { await pool.end().catch(() => undefined); },
  };
  return host;
}

/** Environment setting. No DATACUBE_LAKEBASE_ADMIN_URL(_FILE): Datacube Database off (null). Invalid value prevents up. */
export function lakebaseHostFromEnv(env: NodeJS.ProcessEnv): LakebaseHost | null {
  const adminUrl = readSecret(env, 'DATACUBE_LAKEBASE_ADMIN_URL');
  if (!adminUrl) return null;
  const url = new URL(adminUrl);
  const sslmode = (env.DATACUBE_LAKEBASE_SSLMODE?.trim() || 'prefer') as SslMode;
  if (!['require', 'prefer', 'disable'].includes(sslmode)) throw new Error('DATACUBE_LAKEBASE_SSLMODE: use require, prefer or disable');
  const publicHost = env.DATACUBE_LAKEBASE_HOST?.trim() || url.hostname;
  const publicPort = Number(env.DATACUBE_LAKEBASE_PORT?.trim() || url.port || 5432);
  if (!/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(publicHost) || !Number.isInteger(publicPort) || publicPort < 1 || publicPort > 65535) throw new Error('Invalid DATACUBE_LAKEBASE_HOST/PORT');
  return lakebaseHost({ adminUrl, publicHost, publicPort, sslmode });
}

/**
 * Execution of SQL of an App (DAT-279, CMP-06). Who runs this (the dispatcher) DOES NOT have the administrative credentials of Datacube Database: only the address
 * of the server and, by query, the password of the role of that App, read from the safe. Always connects like this role
 * (never the owner). Limits that continue to apply
 * (documented in PR): - Owner SECURITY DEFINER functions must fix `search_path` (PostgreSQL orientation): the App can create schemas and its search_path account.
 * - There is no disk quota per role; temp_file_limit and the connection limit (CONNECTION LIMIT 3) are the brakes.
 */
export interface AppSqlRunner {
  run(physical: string, roleName: string, password: string, sql: string, signal?: AbortSignal): Promise<StatementOutput[]>;
}
export function lakebaseAppRunner(config: { host: string; port: number; sslmode: SslMode }, onError: (event: string) => void = event => console.warn(JSON.stringify({ source: 'lakebase-app-sql', event }))): AppSqlRunner {
  return {
    async run(physical, roleName, password, sql, signal) {
      appRole(physical, roleName);
      const url = new URL('postgres://placeholder');
      url.hostname = config.host; url.port = String(config.port); url.pathname = `/${physical}`;
      url.username = encodeURIComponent(roleName); url.password = encodeURIComponent(password); url.searchParams.set('sslmode', config.sslmode);
      const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5_000, statement_timeout: 30_000, application_name: 'datacube-app-sql' });
      client.on('error', () => { /* connection is closed below */ });
      // Connection failure (password, NOLOGIN role, deleted CONNECT, non-existent database) is generic: no database name, no role name, no address.
      // Authentication (class 28) keeps the code for the caller to reread the safe password once.
      try { await client.connect(); } catch (error) {
        await client.end().catch(() => undefined);
        const code = (error as { code?: unknown } | null)?.code;
        throw Object.assign(new Error('connection failed'), { code: typeof code === 'string' && code.startsWith('28') ? code : '08006' });
      }
      try {
        // CancelRequest for a dial-up only connection: does not authenticate and does not spend one of the vacancies on the role.
        const cancel = (target: pg.Client, query: pg.Query) => {
          try {
            const dial = new pg.Client({ host: config.host, port: config.port });
            (dial as unknown as { connection: { on(event: string, fn: () => void): void; stream?: { destroy(): void } } }).connection.on('error', () => undefined);
            (dial as unknown as { cancel(client: pg.Client, query: pg.Query): void }).cancel(target, query);
            setTimeout(() => (dial as unknown as { connection: { stream?: { destroy(): void } } }).connection.stream?.destroy(), 2_000).unref();
          } catch { onError('cancel_failed'); }
        };
        return await executeStatements(client, sql, { ...(signal ? { signal } : {}), cancel });
      } finally { await client.end().catch(() => undefined); }
    },
  };
}
/** DATACUBE_LAKEBASE_APP_HOST/PORT/SSLMODE: only the server address. Absent: Apps without database resource (null). */
export function lakebaseAppRunnerFromEnv(env: NodeJS.ProcessEnv): AppSqlRunner | null {
  const host = env.DATACUBE_LAKEBASE_APP_HOST?.trim();
  if (!host) return null;
  const port = Number(env.DATACUBE_LAKEBASE_APP_PORT?.trim() || 5432);
  const sslmode = (env.DATACUBE_LAKEBASE_APP_SSLMODE?.trim() || 'disable') as SslMode;
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !['require', 'prefer', 'disable'].includes(sslmode)) throw new Error('Invalid DATACUBE_LAKEBASE_APP_HOST/PORT/SSLMODE');
  return lakebaseAppRunner({ host, port, sslmode });
}
