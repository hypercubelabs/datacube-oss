// Datacube Database CDF (DAT-248, CMP-05), part 1. Host-side logical replication underpins the feed without
// exposing a public route or screen. Each feed uses a logical replication slot with the PostgreSQL test_decoding
// plugin. Read changes via SQL, monitor slot status and raise alerts. The datacube_cdf role has LOGIN and REPLICATION
// without superuser privileges. HBA restricts it to TCP connections to lb_* databases. Read its password from
// /run/secrets/lakebase_cdf_password. Only the table owner can set REPLICA IDENTITY FULL, so the API uses
// the project owner credentials for that ALTER.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { readSecret } from '@datacube/installation';
import { ADMIN_CLIENT_OPTIONS, BRANCH_DB, PHYSICAL, type OwnerSession, type SslMode } from './host.ts';

export const CDF_ROLE = 'datacube_cdf';
export const CDF_STATUS_FILE = 'cdf-status.json';
const SLOT = /^dcf_[0-9a-f]{32}$/;
const FEED_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const IDENT = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const LSN = /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/;

/** Name of feed id derived slot (UUID, hyphen-free or with or without hyphens): `dcf_` + 32 hex. Any other way is refused. */
export function cdfSlotName(feedId: string): string {
  if (!FEED_ID.test(feedId)) throw new RangeError('invalid feed id');
  return `dcf_${feedId.replaceAll('-', '').toLowerCase()}`;
}
const slotOf = (name: string) => { if (!SLOT.test(name)) throw new RangeError('invalid slot name'); return name; };
const database = (name: string) => { if (!PHYSICAL.test(name) && !BRANCH_DB.test(name)) throw new RangeError('invalid physical name'); return name; };
const quoteIdent = (name: string) => { if (!IDENT.test(name)) throw new RangeError('invalid identifier'); return `"${name}"`; };

// ----- test_decoding
// output
// ---------------------------------------------------------------------------------------------------------------------------------------------------

export interface CdfColumn { name: string; type: string }
export type CdfOp = 'insert' | 'update' | 'delete' | 'truncate';
export interface CdfChange {
  op: CdfOp;
  schema: string;
  table: string;
  /** Columns of the new record (insert/update) or the old (delete) in the order of the table. */
  columns: CdfColumn[];
  /** Use PostgreSQL text values, with null for NULL. Under REPLICA IDENTITY FULL, test_decoding omits NULL columns from the old record. Treat missing columns as NULL. */
  oldValues: Record<string, string | null> | null;
  newValues: Record<string, string | null> | null;
  /** Large columns (TOAST) that UPDATE did not move: PostgreSQL does not repeat them in the new record; the value continues that of the old record. */
  unchangedToast: string[];
  /** LSN of transaction log and commit. */
  lsn: string;
  commitLsn: string;
  xid: string;
  /** ISO 8601 in UTC with microseconds. */
  commitTimestamp: string;
}
export class CdfParseError extends Error {}
/** The slot has been invalidated (WAL retained has passed max_slot_wal_keep_size): the feed has lost changes and the top layer needs a new snapshot. */
export class CdfSlotLost extends Error {
  readonly slot: string;
  constructor(slot: string, reason: string | null) { super(`replication slot lost${reason ? ` (${reason})` : ''}: a new snapshot is required`); this.name = 'CdfSlotLost'; this.slot = slot; }
}
/** A single reading passed from the byte ceiling (extensive transaction): nothing was consumed; the top layer needs to be treated (new snapshot or larger ceiling). */
export class CdfBatchTooLarge extends Error {
  constructor(maxBytes: number) { super(`pending changes exceed ${maxBytes} bytes in one read (transaction too large). No changes were consumed`); this.name = 'CdfBatchTooLarge'; }
}
export const CDF_MAX_READ_BYTES = 64 * 1024 * 1024;

/** Line in the reference format (`lb_<tabela>_history`): UPDATE turns two lines (preimage and postimage). */
export interface CdfHistoryRow { _pg_change_type: 'insert' | 'delete' | 'update_preimage' | 'update_postimage' | 'truncate'; _pg_lsn: string; _pg_xid: string; _timestamp: string; values: Record<string, string | null> }
export function toHistoryRows(change: CdfChange): CdfHistoryRow[] {
  const base = { _pg_lsn: change.lsn, _pg_xid: change.xid, _timestamp: change.commitTimestamp };
  switch (change.op) {
    case 'insert': return [{ ...base, _pg_change_type: 'insert', values: change.newValues ?? {} }];
    case 'delete': return [{ ...base, _pg_change_type: 'delete', values: change.oldValues ?? {} }];
    case 'truncate': return [{ ...base, _pg_change_type: 'truncate', values: {} }];
    case 'update': return [{ ...base, _pg_change_type: 'update_preimage', values: change.oldValues ?? {} }, { ...base, _pg_change_type: 'update_postimage', values: change.newValues ?? {} }];
  }
}

class Cursor {
  pos = 0;
  readonly text: string;
  constructor(text: string) { this.text = text; }
  get done() { return this.pos >= this.text.length; }
  startsWith(s: string) { return this.text.startsWith(s, this.pos); }
  expect(s: string) { if (!this.startsWith(s)) throw new CdfParseError(`expected "${s}" at position ${this.pos}`); this.pos += s.length; }
  skipSpaces() { while (this.text[this.pos] === ' ') this.pos++; }
}
/** PostgreSQL identifier: bare to one of the delimiters, or double quotes with "" as escape. */
function readIdent(c: Cursor, stops: string): string {
  if (c.text[c.pos] === '"') {
    let out = ''; c.pos++;
    for (;;) {
      const i = c.text.indexOf('"', c.pos);
      if (i < 0) throw new CdfParseError('unterminated identifier');
      out += c.text.slice(c.pos, i); c.pos = i + 1;
      if (c.text[c.pos] === '"') { out += '"'; c.pos++; } else return out;
    }
  }
  const start = c.pos;
  while (c.pos < c.text.length && !stops.includes(c.text[c.pos]!)) c.pos++;
  if (c.pos === start) throw new CdfParseError('empty identifier');
  return c.text.slice(start, c.pos);
}
/** Value: 'text' with '' as escape (may have spaces, line breaks, brackets and two points) or token without quotation marks (number, true/false, null, NaN). */
function readValue(c: Cursor): string | null | typeof UNCHANGED {
  if (c.text[c.pos] === "'") {
    let out = ''; c.pos++;
    for (;;) {
      const i = c.text.indexOf("'", c.pos);
      if (i < 0) throw new CdfParseError('unterminated string');
      out += c.text.slice(c.pos, i); c.pos = i + 1;
      if (c.text[c.pos] === "'") { out += "'"; c.pos++; } else return out;
    }
  }
  const start = c.pos;
  while (c.pos < c.text.length && c.text[c.pos] !== ' ') c.pos++;
  const token = c.text.slice(start, c.pos);
  if (token === 'null') return null;
  if (token === 'unchanged-toast-datum') return UNCHANGED;
  if (token === '') throw new CdfParseError('empty value');
  return token;
}
const UNCHANGED = Symbol('unchanged-toast-datum');

/** Parse `name[type]:value` pairs up to the end of the line or the `new-tuple:` marker. */
function readTuple(c: Cursor, columns: CdfColumn[] | null, unchanged: string[] | null): Record<string, string | null> {
  const values: Record<string, string | null> = {};
  c.skipSpaces();
  if (c.startsWith('(no-tuple-data)')) { c.pos += '(no-tuple-data)'.length; return values; }
  while (!c.done && !c.startsWith('new-tuple:')) {
    const name = readIdent(c, '[');
    c.expect('[');
    // The type can have spaces and brackets (text[], timestamp with time zone): ends in the first "]:".
    const end = c.text.indexOf(']:', c.pos);
    if (end < 0) throw new CdfParseError('unterminated type');
    const type = c.text.slice(c.pos, end); c.pos = end + 2;
    const value = readValue(c);
    if (value === UNCHANGED) unchanged?.push(name);
    else values[name] = value;
    columns?.push({ name, type });
    c.skipSpaces();
  }
  return values;
}

const TS = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?([+-]\d{2})(?::?(\d{2}))?$/;
/** `2026-11-08 10:30:49.486616+00` (any spindle) for ISO UTC with microseconds. */
export function isoFromCommitTimestamp(text: string): string {
  const m = TS.exec(text);
  if (!m) throw new CdfParseError('invalid commit timestamp');
  const micros = (m[3] ?? '').padEnd(6, '0');
  const sign = m[4]!.startsWith('-') ? -1 : 1;
  const offsetMs = sign * (Number(m[4]!.slice(1)) * 60 + Number(m[5] ?? 0)) * 60_000;
  const utc = new Date(Date.parse(`${m[1]}T${m[2]}Z`) - offsetMs);
  return `${utc.toISOString().slice(0, 19)}.${micros}Z`;
}

export interface CdfRawRow { lsn: string; xid: string; data: string }
/**
 * Converts pg_logical_slot_get_changes (include-xids and include-timestamp) lines into structured changes. PostgreSQL only returns full transactions,
 * but if the reading ends in the middle of a (BEGIN without COMMIT) changes are discarded and `pending` tells how many.
 */
export function parseTestDecoding(rows: readonly CdfRawRow[]): { changes: CdfChange[]; pending: number } {
  const changes: CdfChange[] = [];
  let open: { xid: string; items: Omit<CdfChange, 'commitLsn' | 'commitTimestamp'>[] } | null = null;
  for (const row of rows) {
    const line = row.data;
    if (line.startsWith('BEGIN')) {
      if (open) throw new CdfParseError('BEGIN inside a transaction');
      open = { xid: row.xid, items: [] };
    } else if (line.startsWith('COMMIT')) {
      const m = /^COMMIT (\d+) \(at (.+)\)$/.exec(line);
      if (!open || !m || m[1] !== open.xid) throw new CdfParseError('COMMIT without matching BEGIN');
      const commitTimestamp = isoFromCommitTimestamp(m[2]!);
      for (const item of open.items) changes.push({ ...item, commitLsn: row.lsn, commitTimestamp });
      open = null;
    } else if (line.startsWith('table ')) {
      if (!open) throw new CdfParseError('change outside a transaction');
      const c = new Cursor(line);
      c.expect('table ');
      // TRUNCATE of various tables comes in one row only: `table a.t1, b.t2: TRUNCATE:`. Each name has schema and table, with or without quotation marks.
      const names: { schema: string; table: string }[] = [];
      for (;;) {
        const schema = readIdent(c, '.');
        c.expect('.');
        names.push({ schema, table: readIdent(c, ':,') });
        if (c.startsWith(', ')) c.expect(', '); else break;
      }
      c.expect(': ');
      const word = readIdent(c, ':');
      c.expect(':');
      const op = ({ INSERT: 'insert', UPDATE: 'update', DELETE: 'delete', TRUNCATE: 'truncate' } as Record<string, CdfOp>)[word];
      if (!op) throw new CdfParseError(`unknown operation: ${word}`);
      const columns: CdfColumn[] = []; const unchangedToast: string[] = [];
      let oldValues: CdfChange['oldValues'] = null; let newValues: CdfChange['newValues'] = null;
      c.skipSpaces();
      if (op === 'truncate') { c.pos = line.length; }
      else if (op === 'update') {
        if (c.startsWith('old-key:')) { c.expect('old-key:'); oldValues = readTuple(c, null, null); }
        c.skipSpaces(); c.expect('new-tuple:');
        newValues = readTuple(c, columns, unchangedToast);
      } else if (op === 'insert') newValues = readTuple(c, columns, unchangedToast);
      else oldValues = readTuple(c, columns, null);
      if (!c.done) throw new CdfParseError('unexpected trailing text');
      if (names.length > 1 && op !== 'truncate') throw new CdfParseError('table list outside TRUNCATE');
      for (const { schema, table } of names) open.items.push({ op, schema, table, columns, oldValues, newValues, unchangedToast, lsn: row.lsn, xid: open.xid });
    } else if (!line.startsWith('message:')) throw new CdfParseError('unrecognized test_decoding line');
  }
  return { changes, pending: open ? open.items.length : 0 };
}

// ----------------------------------------------------------------------------------------------------------------------------------------------------
// Status and slot alarm
// ---------------------------------------------------------------------------------------------------------------------------------------------------

export interface CdfSlotInfo {
  slot: string; database: string; active: boolean;
  /** WAL that the slot prevents PostgreSQL from recycling (bytes). */
  retainedBytes: number;
  /** reserved | extended | unreserved | lost (null until WAL retention begins). */
  walStatus: string | null;
  /** How much longer before the slot is invalidated (max_slot_wal_keep_size); null = homeless. */
  safeWalSizeBytes: number | null;
}
export type CdfAlarmLevel = 'ok' | 'warning' | 'critical';
export interface CdfStatus {
  updatedAt: string;
  /** max_slot_wal_keep_size in bytes; null = unlimited (disk can fill: it is an alarm by itself). */
  maxSlotWalKeepBytes: number | null;
  slots: (CdfSlotInfo & { level: CdfAlarmLevel; usedPercent: number | null })[];
  level: CdfAlarmLevel;
}
/** ≥ 80% of the ceiling is warning; ≥ 95%, close to being invalidated (unreserved) or lost (lost) is critical. Without roof, any stopped slot is critical. */
export function slotLevel(slot: Pick<CdfSlotInfo, 'retainedBytes' | 'walStatus' | 'active'>, maxBytes: number | null): CdfAlarmLevel {
  if (slot.walStatus === 'lost' || slot.walStatus === 'unreserved') return 'critical';
  if (maxBytes === null) return slot.active ? 'warning' : 'critical';
  const used = slot.retainedBytes / maxBytes;
  return used >= 0.95 ? 'critical' : used >= 0.8 ? 'warning' : 'ok';
}
const worst = (levels: CdfAlarmLevel[]): CdfAlarmLevel => levels.includes('critical') ? 'critical' : levels.includes('warning') ? 'warning' : 'ok';
export function buildCdfStatus(slots: CdfSlotInfo[], maxBytes: number | null, now: Date = new Date()): CdfStatus {
  const withLevel = slots.map(s => ({ ...s, level: slotLevel(s, maxBytes), usedPercent: maxBytes ? Math.round((s.retainedBytes / maxBytes) * 1000) / 10 : null }));
  return { updatedAt: now.toISOString().slice(0, 19) + 'Z', maxSlotWalKeepBytes: maxBytes, slots: withLevel, level: worst(withLevel.map(s => s.level)) };
}

/**
 * Status published in volume lakebase_pitr_jobs (the same meeting point of the PITR window): written only by the API, atomically. Who displays (the
 * slice of the screen) and the operator reads from here.
 */
export async function publishCdfStatus(dir: string, status: CdfStatus): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.cdf.${randomBytes(6).toString('hex')}.tmp`);
  await writeFile(tmp, `${JSON.stringify(status)}\n`, { mode: 0o640 });
  await rename(tmp, join(dir, CDF_STATUS_FILE));
}
export async function readCdfStatus(dir: string, now: () => Date = () => new Date(), maxAgeMs = 10 * 60_000): Promise<CdfStatus | null> {
  try {
    const status = JSON.parse(await readFile(join(dir, CDF_STATUS_FILE), 'utf8')) as CdfStatus;
    const at = Date.parse(status.updatedAt);
    return Number.isFinite(at) && now().getTime() - at <= maxAgeMs ? status : null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------------------------------------------------------------------

export interface LakebaseCdfConfig {
  host: string; port: number; sslmode: SslMode;
  /** datacube_cdf role password (secret generated by CLI). */
  password: string;
  /** Administrative URL (datacube_lakebase): Only to read the status of slots in pg_replication_slots, which is valid for the whole cluster. Optional. */
  adminUrl?: string;
}
export interface CdfSourceTable { table: string; partitioned: boolean; partition: boolean; replicaIdentityFull: boolean; hasRows: boolean; columns: Array<{ name: string; pgType: string }> }
export interface CdfReadResult {
  changes: CdfChange[];
  /** LSN of the last read commit: what `ackCdfChanges` advances when reading was done with consume=false. */
  lastCommitLsn: string | null;
  pending: number;
}
export interface LakebaseCdf {
  /** Creates the feed slot in the database (dempotent). Returns the consistent starting point. */
  createCdfSlot(db: string, feedId: string): Promise<{ slot: string; consistentPoint: string; created: boolean; recreatedAfterLoss: boolean }>;
  /** Deletes the slot (dempotent). Failed if someone is reading (slot active). */
  dropCdfSlot(db: string, feedId: string): Promise<boolean>;
  /**
   * Reads up to ~`limit` changes (PostgreSQL ends the transaction in progress, so it can come a little more). consume=true (default) uses
   * pg_logical_slot_get_changes: what was read exits the slot. consume=false uses the Peek: nothing comes out until `ackCdfChanges(lastCommitLsn)` (delivery "at least once").
   */
  readCdfChanges(db: string, feedId: string, limit: number, options?: { consume?: boolean; maxBytes?: number }): Promise<CdfReadResult>;
  ackCdfChanges(db: string, feedId: string, lsn: string): Promise<void>;
  /** `ALTER TABLE ... REPLICA IDENTITY FULL` in tables that do not yet have; returns those that have changed. Uses a project owner connection. */
  ensureReplicaIdentityFull(physical: string, db: string, asOwner: OwnerSession, tables: readonly { schema: string; table: string }[]): Promise<{ schema: string; table: string }[]>;
  /** Schema tables with columns, REPLICA IDENTITY, partition and if they have lines (project owner connection; catalog read only and EXISTS per table). */
  describeSchema(physical: string, db: string, asOwner: OwnerSession, schema: string): Promise<CdfSourceTable[]>;
  /** Does schema exist in the source database (project owner connection)? */
  schemaExists(physical: string, db: string, asOwner: OwnerSession, schema: string): Promise<boolean>;
  /** A snapshot page of a table, in order of ctid, with all values in text (null = NULL). `after` is the ctid of the last line already read. */
  snapshotPage(physical: string, db: string, asOwner: OwnerSession, schema: string, table: string, columns: readonly string[], after: string | null, limit: number): Promise<{ rows: (string | null)[][]; ctids: string[] }>;
  /** Bytes retained by slot and ceiling. No slot, empty list. */
  slotLag(): Promise<{ maxSlotWalKeepBytes: number | null; slots: CdfSlotInfo[] }>;
  status(): Promise<CdfStatus>;
  close(): Promise<void>;
}

export function lakebaseCdf(config: LakebaseCdfConfig): LakebaseCdf {
  const clientFor = (db: string | null, credentials: { user: string; password: string } | null = null) => {
    const url = config.adminUrl && !credentials ? new URL(config.adminUrl) : new URL('postgres://placeholder');
    if (credentials || !config.adminUrl) { url.hostname = config.host; url.port = String(config.port); }
    url.username = encodeURIComponent(credentials?.user ?? (config.adminUrl ? decodeURIComponent(url.username) : CDF_ROLE));
    url.password = encodeURIComponent(credentials?.password ?? (config.adminUrl ? decodeURIComponent(url.password) : config.password));
    if (db) url.pathname = `/${db}`;
    url.searchParams.set('sslmode', config.sslmode);
    const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5_000, statement_timeout: 30_000, query_timeout: 35_000, ...(credentials ? {} : { options: ADMIN_CLIENT_OPTIONS }), application_name: 'datacube-lakebase-cdf' });
    client.on('error', () => { /* connection is closed below */ });
    return client;
  };
  async function using<T>(client: pg.Client, fn: (client: pg.Client) => Promise<T>): Promise<T> {
    try { await client.connect(); }
    catch (error) { await client.end().catch(() => undefined); throw Object.assign(new Error('connection failed'), { code: (error as { code?: unknown } | null)?.code }); }
    try { await client.query("SET TimeZone = 'UTC'"); return await fn(client); } finally { await client.end().catch(() => undefined); }
  }
  /** Connection of the owner, opened by the Datacube Database server (host.asOwner). Failed to connect generic outputs, as in `using`. */
  async function owned<T>(asOwner: OwnerSession, physical: string, db: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
    let connected = false;
    try { return await asOwner(physical, db, async client => { connected = true; await client.query("SET TimeZone = 'UTC'"); return fn(client); }); }
    catch (error) { if (connected) throw error; throw Object.assign(new Error('connection failed'), { code: (error as { code?: unknown } | null)?.code }); }
  }
  const asCdf = <T>(db: string, fn: (client: pg.Client) => Promise<T>) => using(clientFor(database(db), { user: CDF_ROLE, password: config.password }), fn);

  /** Feed slot status in this database (only logical with test_decoding): null if not; lost if invalidated (wal_status lost or invalidation_reason). */
  async function slotState(client: pg.Client, slot: string): Promise<{ lsn: string; lost: boolean; reason: string | null } | null> {
    const row = (await client.query<{ lsn: string | null; wal_status: string | null; reason: string | null }>(
      `SELECT confirmed_flush_lsn::text AS lsn, wal_status, pg_catalog.to_jsonb(s)->>'invalidation_reason' AS reason FROM pg_catalog.pg_replication_slots s
        WHERE slot_name = $1 AND database = current_database() AND slot_type = 'logical' AND plugin = 'test_decoding'`, [slot])).rows[0];
    if (!row) return null;
    return { lsn: row.lsn ?? '0/0', lost: row.wal_status === 'lost' || row.reason !== null, reason: row.reason };
  }
  /** Grants or revokes CONNECT with administrative credentials, in lock-per-database transaction (the same database is not moved by two feeds at the same time). */
  async function adminLocked<T>(db: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
    if (!config.adminUrl) throw new Error('Unconfigured administrative URL');
    return using(clientFor('postgres'), async client => {
      await client.query('BEGIN');
      try {
        await client.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('datacube-cdf-connect:' || $1, 0))", [database(db)]);
        const out = await fn(client);
        await client.query('COMMIT');
        return out;
      } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    });
  }

  async function slotLag() {
    if (!config.adminUrl) throw new Error('Unconfigured administrative URL');
    return using(clientFor('postgres'), async client => {
      const max = (await client.query<{ bytes: string }>("SELECT CASE WHEN setting::bigint < 0 THEN NULL ELSE (setting::bigint * 1048576)::text END AS bytes FROM pg_settings WHERE name = 'max_slot_wal_keep_size'")).rows[0]?.bytes;
      const rows = (await client.query<{ slot_name: string; database: string; active: boolean; retained: string | null; wal_status: string | null; safe: string | null }>(
        `SELECT slot_name::text, database::text, active, wal_status,
                coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn), 0)::bigint::text AS retained, safe_wal_size::text AS safe
           FROM pg_replication_slots WHERE slot_type = 'logical' AND plugin = 'test_decoding' AND slot_name ~ '^dcf_[0-9a-f]{32}$' ORDER BY slot_name`)).rows;
      return {
        maxSlotWalKeepBytes: max ? Number(max) : null,
        slots: rows.map(r => ({ slot: r.slot_name, database: r.database, active: r.active, retainedBytes: Number(r.retained ?? 0), walStatus: r.wal_status, safeWalSizeBytes: r.safe === null ? null : Number(r.safe) })),
      };
    });
  }
  return {
    createCdfSlot: async (db, feedId) => {
      const slot = cdfSlotName(feedId);
      // The database denies CONNECT to PUBLIC (host.ts): the role of CDF only enters as long as there is a slot, such as the PITR loader.
      await adminLocked(db, client => client.query(`GRANT CONNECT ON DATABASE "${database(db)}" TO ${CDF_ROLE}`));
      return asCdf(db, async client => {
        const existing = await slotState(client, slot);
        let recreated = false;
        if (existing) {
          if (!existing.lost) return { slot, consistentPoint: existing.lsn, created: false, recreatedAfterLoss: false };
          await client.query('SELECT pg_drop_replication_slot($1)', [slot]);
          recreated = true;
        }
        const made = (await client.query<{ lsn: string }>("SELECT lsn::text FROM pg_create_logical_replication_slot($1, 'test_decoding')", [slot])).rows[0]!;
        return { slot, consistentPoint: made.lsn, created: true, recreatedAfterLoss: recreated };
      });
    },
    dropCdfSlot: async (db, feedId) => {
      const slot = cdfSlotName(feedId);
      // Without slot the role no longer has CONNECT: existence comes from administrative (pg_replication_slots goes for the whole cluster), and repeated drop is no-op.
      const present = await adminLocked(db, async client => (await client.query('SELECT 1 FROM pg_replication_slots WHERE slot_name = $1 AND database = $2', [slot, db])).rowCount === 1);
      if (!present) return false;
      const dropped = await asCdf(db, async client => {
        if (!(await slotState(client, slot))) return false;
        await client.query('SELECT pg_drop_replication_slot($1)', [slot]);
        return true;
      });
      // Without any more CDF slots on the database, the role loses CONNECT.
      await adminLocked(db, async client => {
        const left = (await client.query('SELECT 1 FROM pg_replication_slots WHERE database = $1 AND slot_name ~ $2', [db, '^dcf_[0-9a-f]{32}$'])).rowCount;
        if (!left) await client.query(`REVOKE CONNECT ON DATABASE "${database(db)}" FROM ${CDF_ROLE}`);
      });
      return dropped;
    },
    readCdfChanges: (db, feedId, limit, options = {}) => {
      const slot = slotOf(cdfSlotName(feedId));
      if (!Number.isInteger(limit) || limit < 1 || limit > 100_000) throw new RangeError('invalid limit');
      const maxBytes = options.maxBytes ?? CDF_MAX_READ_BYTES;
      if (!Number.isInteger(maxBytes) || maxBytes < 1024) throw new RangeError('invalid byte limit');
      return asCdf(db, async client => {
        const state = await slotState(client, slot);
        if (!state) throw new RangeError('slot does not exist');
        if (state.lost) throw new CdfSlotLost(slot, state.reason);
        // Always reads with peek, cursor and batch: memory is limited by maxBytes (refuses before mounting everything) and nothing leaves the slot
        // if reading fails. Consumption is the advance of the slot until the last commit read, after the entire read works.
        const rows: CdfRawRow[] = [];
        let bytes = 0;
        await client.query('BEGIN');
        try {
          await client.query(`DECLARE cdf_read NO SCROLL CURSOR FOR SELECT lsn::text, xid::text, data FROM pg_logical_slot_peek_changes('${slot}', NULL, ${limit}, 'include-xids', '1', 'include-timestamp', '1', 'skip-empty-xacts', '1')`);
          for (;;) {
            const batch = (await client.query<CdfRawRow>('FETCH 500 FROM cdf_read')).rows;
            if (!batch.length) break;
            for (const row of batch) { bytes += row.data.length + 40; if (bytes > maxBytes) throw new CdfBatchTooLarge(maxBytes); rows.push(row); }
          }
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          if ((error as { code?: unknown } | null)?.code === '55000') throw new CdfSlotLost(slot, null);
          throw error;
        }
        const { changes, pending } = parseTestDecoding(rows);
        const lastCommitLsn = changes.length ? changes[changes.length - 1]!.commitLsn : null;
        if (options.consume !== false && lastCommitLsn) await client.query('SELECT pg_replication_slot_advance($1, $2::pg_lsn)', [slot, lastCommitLsn]);
        return { changes, lastCommitLsn, pending };
      });
    },
    ackCdfChanges: (db, feedId, lsn) => {
      const slot = cdfSlotName(feedId);
      if (!LSN.test(lsn)) throw new RangeError('Invalid LSN');
      return asCdf(db, async client => {
        const state = await slotState(client, slot);
        if (!state) throw new RangeError('slot does not exist');
        if (state.lost) throw new CdfSlotLost(slot, state.reason);
        await client.query('SELECT pg_replication_slot_advance($1, $2::pg_lsn)', [slot, lsn]);
      });
    },
    async ensureReplicaIdentityFull(physical, db, asOwner, tables) {
      if (!PHYSICAL.test(physical) || !database(db).startsWith(physical)) throw new RangeError('invalid physical name');
      if (tables.length < 1 || tables.length > 500) throw new RangeError('invalid table list');
      const changed: { schema: string; table: string }[] = [];
      await owned(asOwner, physical, db, async client => {
        for (const { schema, table } of tables) {
          const target = `${quoteIdent(schema)}.${quoteIdent(table)}`;
          const found = (await client.query<{ ident: string }>(
            `SELECT c.relreplident::text AS ident FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p')`, [schema, table])).rows[0];
          if (!found) throw new RangeError('table not found');
          if (found.ident === 'f') continue;
          await client.query(`ALTER TABLE ${target} REPLICA IDENTITY FULL`);
          changed.push({ schema, table });
        }
      });
      return changed;
    },
    async describeSchema(physical, db, asOwner, schema) {
      if (!PHYSICAL.test(physical) || !database(db).startsWith(physical)) throw new RangeError('invalid physical name');
      return owned(asOwner, physical, db, async client => {
        const tables = (await client.query<{ name: string; kind: string; partition: boolean; ident: string }>(
          `SELECT c.relname::text AS name, c.relkind::text AS kind, c.relispartition AS partition, c.relreplident::text AS ident FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') ORDER BY c.relname LIMIT 500`, [schema])).rows;
        const out: CdfSourceTable[] = [];
        for (const row of tables) {
          const columns = (await client.query<{ name: string; type: string }>(
            `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [schema, row.name])).rows.map(c => ({ name: c.name, pgType: c.type }));
          const partitioned = row.kind === 'p';
          let hasRows = false;
          if (!partitioned) hasRows = (await client.query(`SELECT 1 FROM ${quoteIdent(schema)}.${quoteIdent(row.name)} LIMIT 1`)).rowCount === 1;
          out.push({ table: row.name, partitioned, partition: row.partition, replicaIdentityFull: row.ident === 'f', hasRows, columns });
        }
        return out;
      });
    },
    async schemaExists(physical, db, asOwner, schema) {
      if (!PHYSICAL.test(physical) || !database(db).startsWith(physical)) throw new RangeError('invalid physical name');
      return owned(asOwner, physical, db, async client => (await client.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema])).rowCount === 1);
    },
    async snapshotPage(physical, db, asOwner, schema, table, columns, after, limit) {
      if (!PHYSICAL.test(physical) || !database(db).startsWith(physical)) throw new RangeError('invalid physical name');
      if (columns.length < 1 || columns.length > 1600 || !Number.isInteger(limit) || limit < 1 || limit > 100_000) throw new RangeError('invalid page');
      if (after !== null && !/^\(\d{1,10},\d{1,5}\)$/.test(after)) throw new RangeError('invalid cursor');
      return owned(asOwner, physical, db, async client => {
        const list = columns.map(c => `${quoteIdent(c)}::text`).join(', ');
        const result = await client.query({
          text: `SELECT ctid::text AS "_ctid", ${list} FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE ($1::text IS NULL OR ctid > ($1::text)::tid) ORDER BY ctid LIMIT ${limit}`,
          values: [after], rowMode: 'array',
        } as pg.QueryArrayConfig);
        const rows = result.rows as unknown as (string | null)[][];
        return { rows: rows.map(r => r.slice(1)), ctids: rows.map(r => String(r[0])) };
      });
    },
    slotLag,
    async status() {
      const { maxSlotWalKeepBytes, slots } = await slotLag();
      return buildCdfStatus(slots, maxSlotWalKeepBytes);
    },
    async close() { /* without pool: each call opens and closes the connection itself */ },
  };
}

/**
 * Slot alarm: a tick from the scheduler that publishes the status in cdf-status.json (volume lakebase_pitr_jobs). No slot and no previous status writes
 * nothing; when the last slot goes missing, it posts the empty list once. Querying failed turns critical status "unreachable" (readers see that there is no recent reading).
 */
export function cdfStatusPublisher(cdf: LakebaseCdf, dir: string, onError: (event: string) => void = event => console.warn(JSON.stringify({ source: 'lakebase-cdf', event }))) {
  let hadSlots = false;
  return async () => {
    try {
      const status = await cdf.status();
      if (!status.slots.length && !hadSlots) return;
      hadSlots = status.slots.length > 0;
      await publishCdfStatus(dir, status);
      if (status.level !== 'ok') onError(`slot_${status.level}`);
    } catch { onError('status_failed'); }
  };
}

/** DATACUBE_LAKEBASE_CDF_PASSWORD(_FILE) plus the server address (the same as the administrator). No password: CDF off (null). */
export function lakebaseCdfFromEnv(env: NodeJS.ProcessEnv): LakebaseCdf | null {
  const password = readSecret(env, 'DATACUBE_LAKEBASE_CDF_PASSWORD');
  const adminUrl = readSecret(env, 'DATACUBE_LAKEBASE_ADMIN_URL');
  if (!password || !adminUrl) return null;
  const url = new URL(adminUrl);
  const sslmode = (env.DATACUBE_LAKEBASE_SSLMODE?.trim() || 'prefer') as SslMode;
  if (!['require', 'prefer', 'disable'].includes(sslmode)) throw new Error('DATACUBE_LAKEBASE_SSLMODE: use require, prefer or disable');
  return lakebaseCdf({ host: url.hostname, port: Number(url.port || 5432), sslmode, password, adminUrl });
}
