// Reading per page of a result materialized in object storage (NDJSON of typed lines), with the REVALIDADA
// policy At each PAGE. It is the "result by reference" that DAT-32 left for this task (semantics.md).
//
// `results/<tenant>/<workspace>/<resultado>.ndjson` object format:
//   line 1 header { format: 'datacube.result.v1', run, snapshot, schema, expiresAt } rows
//   2+ one data line per row, each an array of TypedValue in the order of the columns of `schema`. With `cells: 'compact'` in the header (entrys
//             large SQL engine, DAT-334) the array takes only the values (text, boolean or null) and the type of each is that of the column
//
// Each page request, even with cursor, does everything again in this order: (1) current and audited policy decision
// (catalog.datasetAccess), before any access to the object; (2) object header; (3) cursor (presiding to tenant, workspace,
// subject, delegate, version of the policy, snapshot and result); (4) bytes of the page by Range. Repeated in the middle of reading:
// Step 1 denies and no new byte is read or delivered. The cursor guards a BYTES offset (lines already consumed), never
// data. Only the allowed columns leave; the policy line filter is valid before counting and "there are more pages".
import { record } from '@datacube/audit';
import { Denied, hidden, naturalOrder } from '@datacube/catalog';
import type { CatalogContext, CatalogService } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema, ResourceRef, ResultPage, RowFilter, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { signCursor, verifyCursor } from '@datacube/search';
import type { CursorBinding } from '@datacube/search';
import { resultKey } from './naming.ts';
import { S3Error } from './s3.ts';
import type { S3Client } from './s3.ts';

export const resultFormat = 'datacube.result.v1';

export interface ResultHeader {
  format: typeof resultFormat;
  run: ResourceRef;
  snapshot: SnapshotRef;
  schema: LogicalSchema;
  expiresAt: string;
  /** Lines with values only; absent = each cell is a TypedValue. */
  cells?: 'compact';
}

export interface PageReaderOptions {
  catalog: CatalogService;
  s3: S3Client;
  /** Installation secret (the same as the search and results of the catalog). */
  cursorKey: Uint8Array;
  /** Cursor validity in seconds (30 to 3600). Standard 600. */
  cursorTtlSeconds?: number;
  /** Bytes ordered for Range reading. Standard 256 KiB. */
  windowBytes?: number;
  /** Byte limit of a page already mounted (ResultPage.byteLimit). Standard 4 MiB. */
  maxPageBytes?: number;
  /** Byte limit traveled to mount a page (filtered lines also count). Standard 16 MiB. */
  maxScanBytes?: number;
  now?: () => Date;
}

export const defaultPageLimit = 100;
export const maxPageLimit = 1000;
const maxHeaderBytes = 64 * 1024;
/** A data line larger than this is corrupted object: without this limit a huge line would lock the pagination on partial pages without advance. */
const maxLineBytes = 4 * 1024 * 1024;
const cellTypes = new Set(['string', 'decimal', 'double', 'integer', 'boolean', 'timestamp', 'date', 'binary', 'geometry', 'null']);

const corrupt = (): Refusal => new Refusal(503, 'dependency_unavailable');

/** Comparable canonical of a cell for the line filter (decimal without zeros on the right; instant in milliseconds). */
export function comparable(cell: TypedValue): string | null {
  switch (cell.type) {
    case 'null': return null;
    case 'decimal': return /^-?\d+(\.\d+)?$/.test(cell.value) ? cell.value.replace(/^(-?\d+)\.0+$/, '$1').replace(/(\.\d*?)0+$/, '$1').replace(/^-0$/, '0') : null;
    case 'timestamp': return Number.isNaN(Date.parse(cell.value)) ? null : String(Date.parse(cell.value));
    // Whole by value, not by text: "07" and "7" (and "-0" and "0") are the same number, as in the numerical comparison of the SQL of the results.
    case 'integer': return /^[+-]?\d+$/.test(cell.value) ? BigInt(cell.value).toString() : null;
    case 'string': case 'date': return cell.value;
    case 'boolean': return String(cell.value);
    default: return null;
  }
}

/** Predicted line filter of the policy on the object schema, or 'invalid' (absent column or type that does not marry: denies). */
export function rowPredicate(filter: RowFilter | null, schema: LogicalSchema): ((row: TypedValue[]) => boolean) | null | 'invalid' {
  if (filter === null) return null;
  const index = schema.columns.findIndex(column => column.name === filter.column);
  const column = schema.columns[index];
  if (!column || filter.values.some(value => value.type !== column.type)) return 'invalid';
  const wanted = new Set(filter.values.map(value => comparable(value)));
  return row => {
    const cell = row[index];
    const value = cell === undefined ? null : comparable(cell);
    // Null value does not match either `in` or `not_in` (the same filter rule in the SQL of results).
    return value === null ? false : filter.operator === 'in' ? wanted.has(value) : !wanted.has(value);
  };
}

/** Cell of a compact object: value with column type. Value that does not have type shape is corrupted object. */
function expandCell(value: unknown, column: LogicalColumn): TypedValue {
  if (value === null) return { type: 'null', value: null };
  if (typeof value !== (column.type === 'boolean' ? 'boolean' : 'string')) throw corrupt();
  const extra = column.type === 'timestamp' ? { timezone: 'UTC' } : column.type === 'binary' ? { encoding: 'base64' } : {};
  return { type: column.type, value, ...extra } as TypedValue;
}

function parseHeader(line: string): ResultHeader {
  let header: unknown;
  try {
    header = JSON.parse(line);
  } catch {
    throw corrupt();
  }
  const h = header as Partial<ResultHeader> | null;
  if (!h || h.format !== resultFormat || !h.run || !h.snapshot || !h.schema || !Array.isArray(h.schema.columns) || typeof h.expiresAt !== 'string' || (h.cells !== undefined && h.cells !== 'compact')) throw corrupt();
  return h as ResultHeader;
}

export class PageReader {
  private readonly options: PageReaderOptions;
  private readonly cursorTtlSeconds: number;
  private readonly windowBytes: number;
  private readonly maxPageBytes: number;
  private readonly maxScanBytes: number;
  private readonly now: () => Date;

  constructor(options: PageReaderOptions) {
    if (options.cursorKey.length < 32) throw new RangeError('cursorKey needs to have at least 32 bytes');
    this.options = options;
    this.cursorTtlSeconds = options.cursorTtlSeconds ?? 600;
    if (!Number.isInteger(this.cursorTtlSeconds) || this.cursorTtlSeconds < 30 || this.cursorTtlSeconds > 3600) throw new RangeError('cursorTtlSeconds out of 30..3600');
    this.windowBytes = options.windowBytes ?? 256 * 1024;
    this.maxPageBytes = options.maxPageBytes ?? 4 * 1024 * 1024;
    this.maxScanBytes = options.maxScanBytes ?? 16 * 1024 * 1024;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * * A `resultId` result page of `datasetId` dataset. Returns `Denied` (without touching the object) when the current policy
   * denies or the dataset does not exist; nonexistent, expired or other dataset result is also 404. *
   `acrossPolicies`
   * (only reading the entries of a run, never HTTP): the policy version changes when someone creates a table in workspace, and this cannot drop
   * a run in the middle of reading (DAT-365). Who reads the INTEIRA table on this page and the previous one continues where it stopped; partial reading (filter,
   * mask or column denied) follows attached to the version, never to join pages of different rules.
   */
  async readPage(session: TenantSession, identity: ResolvedIdentity, ids: { datasetId: string; resultId: string;datasetWorkspaceId?:string }, query: { cursor?: string; limit?: number; acrossPolicies?: boolean }, context: CatalogContext): Promise<ResultPage | Denied> {
    const { principal } = identity;
    const limit = query.limit ?? defaultPageLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > maxPageLimit) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
    const now = this.now();

    // 1. Current policy, before any byte of the object. Repeated in the middle of reading = denies here.
    const access = await this.options.catalog.datasetAccess(session, identity, ids.datasetId, {...context,...(ids.datasetWorkspaceId?{datasetWorkspaceId:ids.datasetWorkspaceId}:{})});
    if (access instanceof Denied) return access;

    // 2. Object header (the schema and the link with the dataset and snapshot).
    const key = resultKey(session.tenantId, principal.workspaceId, ids.resultId);
    const head = await this.fetch(key, 0, maxHeaderBytes - 1);
    const newline = head.bytes.indexOf(0x0a);
    if (head.bytes.length === 0) return hidden();
    if (newline < 0) throw corrupt();
    const header = parseHeader(Buffer.from(head.bytes.subarray(0, newline)).toString('utf8'));
    if(header.run.tenantId!==session.tenantId||header.run.workspaceId!==principal.workspaceId||header.run.kind!=='run')return hidden();
    if (header.snapshot.resource.id !== ids.datasetId || header.snapshot.resource.tenantId !== session.tenantId || header.snapshot.resource.workspaceId !== access.snapshot.resource.workspaceId) return hidden();
    // Unreadable validity counts as expired (closed failure): `NaN <= x` is false and would leave the object alive forever.
    if (!(Date.parse(header.expiresAt) > now.getTime())) return hidden();

    // 3. Cursor: stuck to those who ask, the current policy, snapshot and result. Different policy = expired cursor.
    const binding: CursorBinding = {
      u: 'object',
      t: session.tenantId,
      w: principal.workspaceId,
      s: principal.subjectId,
      d: identity.delegate?.subjectId ?? null,
      p: query.acrossPolicies && access.unrestricted ? 'in-full' : access.decision.policyVersion,
      k: `${header.snapshot.snapshotId}@${header.snapshot.digest}`,
      r: ids.resultId,
    };
    const firstRow = newline + 1;
    const start = query.cursor === undefined ? firstRow : verifyCursor(this.options.cursorKey, 'object-cursor', query.cursor, binding, now.getTime(), { staleKeys: ['p'] });
    if (start < firstRow) throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);

    // 4. Visible columns (preserved index) and line filter of policy.
    const allowed = new Set(access.decision.allowedColumns);
    const visible = header.schema.columns.map((column, index) => ({ column, index })).filter(entry => allowed.has(entry.column.name));
    if (visible.length === 0) return new Denied(403, 'forbidden');
    const predicate = rowPredicate(access.rowFilter, header.schema);
    if (predicate === 'invalid') return new Denied(403, 'forbidden');

    // The header may have another column order. Never use the current schema index in the object.
    const governance=access.governance;
    let toCurrent:number[]=[];
    if(governance?.restricted){
      if(header.snapshot.snapshotId!==access.snapshot.snapshotId||header.snapshot.digest!==access.snapshot.digest||header.schema.columns.length!==access.schema.columns.length)return new Denied(403,'forbidden');
      toCurrent=access.schema.columns.map(column=>header.schema.columns.findIndex(c=>c.name===column.name&&c.type===column.type&&c.precision===column.precision&&c.scale===column.scale&&c.timezone===column.timezone));
      if(toCurrent.some(n=>n<0)||new Set(toCurrent).size!==toCurrent.length)return new Denied(403,'forbidden');
    }
    const currentRow=(row:TypedValue[])=>toCurrent.map(index=>row[index]!);
    const guarded=(row:TypedValue[])=> (!predicate||predicate(row))&&(!governance?.restricted||governance.allows(currentRow(row)));
    const transform=governance?.restricted?(row:TypedValue[])=>{const secured=governance.mask(currentRow(row));return row.map((_,n)=>secured[toCurrent.indexOf(n)]!);}:undefined;
    const taken = await this.collect(key, start, limit, header.schema.columns, visible.map(entry => entry.index), guarded,transform, header.cells === 'compact');
    const cursorExpires = Math.min(now.getTime() + this.cursorTtlSeconds * 1000, Date.parse(header.expiresAt));
    const nextCursor = taken.next === null ? null : signCursor(this.options.cursorKey, 'object-cursor', binding, taken.next, cursorExpires);
    const page = assertValid<ResultPage>('ResultPage', {
      run: header.run,
      schema: { columns: visible.map(entry => access.governance?.maskedColumns.has(entry.column.name)?{...entry.column,nullable:true}:entry.column as LogicalColumn), schemaVersion: header.schema.schemaVersion },
      rows: taken.rows,
      page: { nextCursor, filterDigest: digest({}), order: naturalOrder, expiresAt: new Date(cursorExpires).toISOString(), limit, partial: taken.partial },
      policyVersion: access.decision.policyVersion,
      snapshot: header.snapshot,
      expiresAt: header.expiresAt,
      byteLimit: this.maxPageBytes,
    });
    // Track in the same transaction: how many lines and bytes have left (never values).
    await record(session, {
      principal,
      operation: 'storage.result.read',
      resource: { kind: 'result', id: ids.resultId },
      decision: 'allowed',
      policyVersion: access.decision.policyVersion,
      requestId: context.requestId,
      ...(context.traceId ? { traceId: context.traceId } : {}),
      payload: { rows: taken.rows.length, bytes: taken.scanned, partial: taken.partial },
    });
    return page;
  }

  private async fetch(key: string, start: number, end: number): Promise<{ bytes: Uint8Array; total: number }> {
    try {
      return await this.options.s3.getRange(key, start, end);
    } catch (error) {
      if (error instanceof S3Error && error.code === 'NoSuchKey') return { bytes: new Uint8Array(0), total: 0 };
      throw new Refusal(503, 'dependency_unavailable');
    }
  }

  /**
   * * Walks through the object from `start` and joins up to `limit` authorized lines, projected in visible columns. Continues
   * until you find the NEXT line authorized (or end) to only return `next` when there is more: filtered line does not turn "empty page".
   */
  private async collect(key: string, start: number, limit: number, columns: LogicalColumn[], indexes: number[], predicate: ((row: TypedValue[]) => boolean) | null, transform?:(row:TypedValue[])=>TypedValue[], compact = false): Promise<{ rows: TypedValue[][]; next: number | null; partial: boolean; scanned: number }> {
    const rows: TypedValue[][] = [];
    let pageBytes = 0;
    let offset = start; // `pending` start offset
    let pending = Buffer.alloc(0);
    let cursorAfterPage = start; // right after the last line delivered
    let fetched = start;
    for (;;) {
      if (fetched - start > this.maxScanBytes) return { rows, next: offset, partial: true, scanned: fetched - start };
      const chunk = await this.fetch(key, fetched, fetched + this.windowBytes - 1);
      const eof = chunk.bytes.length === 0 || fetched + chunk.bytes.length >= chunk.total;
      pending = Buffer.concat([pending, chunk.bytes]);
      if (pending.length > maxLineBytes && pending.indexOf(0x0a) < 0) throw corrupt();
      fetched += chunk.bytes.length;
      let lineStart = 0;
      for (;;) {
        const end = pending.indexOf(0x0a, lineStart);
        if (end < 0) break;
        const line = pending.subarray(lineStart, end);
        const consumed = offset + end + 1;
        lineStart = end + 1;
        if (line.length === 0) continue;
        let cells: unknown;
        try {
          cells = JSON.parse(line.toString('utf8'));
        } catch {
          throw corrupt();
        }
        if (!Array.isArray(cells) || cells.length !== columns.length) throw corrupt();
        if (compact) cells = cells.map((value, index) => expandCell(value, columns[index]!));
        else if (cells.some(cell => typeof cell !== 'object' || cell === null || !cellTypes.has((cell as { type?: string }).type ?? ''))) throw corrupt();
        const row = cells as TypedValue[];
        if (predicate && !predicate(row)) continue;
        if (rows.length >= limit) return { rows, next: cursorAfterPage, partial: false, scanned: fetched - start };
        const secured=transform?transform(row):row;
        const shown = indexes.map(index => secured[index]!);
        const size = JSON.stringify(shown).length;
        if (rows.length > 0 && pageBytes + size > this.maxPageBytes) return { rows, next: cursorAfterPage, partial: true, scanned: fetched - start };
        rows.push(shown);
        pageBytes += size;
        cursorAfterPage = consumed;
      }
      offset += lineStart;
      pending = pending.subarray(lineStart);
      if (eof) {
        // Last line without final break still counts.
        if (pending.length > 0) throw corrupt();
        return { rows, next: null, partial: false, scanned: fetched - start };
      }
    }
  }
}
