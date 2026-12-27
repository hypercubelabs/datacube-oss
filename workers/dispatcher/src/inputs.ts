// Reading the input datasets of a run (DAT-36): the dispatcher reads PAGE The PAGE, by the same reading per page of storage (PageReader), which remakes
// the policy decision before touching the object to each page. Repeated in the middle of reading (SEC-03): the next page is denied, read abort and
// The subject is the main recorded in spec (who asked for the run), never the dispatcher service account.
// Sandbox continues without network: what the function reads arrives inside the job, already as typed lines.
import type { TenantSession } from '../../../platform/db/src/index.ts';
import type { Database } from '../../../platform/db/src/index.ts';
import { Denied } from '../../../platform/catalog/src/index.ts';
import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import { executionIdentity, isSyncedQuery, SYNC_INPUT_MAX_BYTES, SYNC_INPUT_MAX_ROWS } from '../../../platform/runs/src/index.ts';
import type { ResolvedIdentity } from '../../../platform/identity/src/index.ts';
import { Refusal } from '../../../platform/contracts-ts/src/index.ts';
import type { ExecutionSpec, LogicalSchema, ResourceRef, ResultPage, SnapshotRef, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import type { PageReader, StorageGateway } from '../../../platform/storage/src/index.ts';
import { MAX_TABLE_BYTES } from './sandbox.ts';
import type { SandboxInput, SandboxTable, SandboxTables } from './sandbox.ts';

/** The limit of an input table when the engine only receives it as typed lines within the job (Node): the entire job becomes objects in the memory of the dispatcher. */
export const INPUT_MAX_ROWS = 20_000;
export const INPUT_MAX_BYTES = 2 * 1024 ** 2;

/**
 * * Input table limit of a SQL query (DAT-334) or a Python run (DAT-336), in rows per table and in bytes added to compact NDJSON. They have not seen lines in memory typed: they go to pieces of Iceberg to
 * object storage, from there to page (with politics) and from here to the worker. The number comes from what the 256 MiB worker loads with slack (300 thousand rows of 12
 * columns are 65 MB and occupy 170 MiB in it). Synced table runs have their own limit: platform/runs/src/synced-input.ts.
 */
export const TABLE_MAX_ROWS = 500_000;
export const TABLE_MAX_BYTES = MAX_TABLE_BYTES;
/** Size of each part recorded in the object storage: the largest allocation of Iceberg's pass there. */
const TABLE_PART_BYTES = 4 * 1024 ** 2;
/** Lines per page of reading a large table (maximum PageReader): the policy is redone with each page. */
const TABLE_PAGE_ROWS = 1000;

export interface InputScope {
  tenantId: string;
  workspaceId: string;
  runId: string;
  attemptId: string;
}

/** The entry cannot be read (politics denied or revoked, dataset disappeared, too big): deterministic, run fails. */
export class InputRefused extends Error {
  readonly reason: 'denied' | 'not_found' | 'too_large' | 'invalid';
  constructor(reason: InputRefused['reason']) {
    super(`entrada recusada: ${reason}`);
    this.name = 'InputRefused';
    this.reason = reason;
  }
}

export interface InputReader {
  /** Read each entry of the spec with the current policy, page by page. Result key = input dataset id. */
  read(scope: InputScope, spec: ExecutionSpec): Promise<Record<string, SandboxInput>>;
  /** Engines that receive flow tables (`receivesTables` in sandbox.ts): the same inputs and the same policy per page, in compact NDJSON outside the heap. Who receives calls `release` when they no longer need them. */
  readTables?(scope: InputScope, spec: ExecutionSpec): Promise<SandboxTables>;
  /** Optional (Clean Room): Reconfers that the run remains valid just before the commit; launches InputRefused if not. */
  verify?(scope: InputScope): Promise<void>;
}

/**
 * * Prepares the result object that the page reading reads (input snapshot materialization) and returns its id. In production uses the Iceberg adapter
 * `scan` and gateway; in tests, a stuntman. Runs a tenant transaction (needs schema and catalog policy). If you return a function,
 * the slow work (read Iceberg and write) runs after the transaction closes: with the cold machine the scan goes over 30 seconds, and a stopped transaction that
 * time is closed by the server (idle_in_transaction_session_timeout), which previously caused an infrastructure failure on the first attempt.
 */
export type MaterializeFn = (session: TenantSession, who: { scope: InputScope; identity: ResolvedIdentity; limits?: { maxRows: number; maxBytes: number } }, input: SnapshotRef, index: number) => Promise<Materialized | (() => Promise<Materialized>)>;
export type Materialized = { resultId: string };

/** Materialization in parts of an SQL query entry: each part is a result that PageReader reads; `discard` deletes them after reading. */
export type MaterializeTableFn = (session: TenantSession, who: { scope: InputScope; identity: ResolvedIdentity; limits: { maxRows: number; maxBytes: number } }, input: SnapshotRef, index: number) => Promise<() => Promise<MaterializedTable>>;
export interface MaterializedTable { resultIds: string[]; bytes: number; discard(): Promise<void> }

export interface PageInputReaderOptions {
  db: Database;
  reader: PageReader;
  materialize: MaterializeFn;
  /** With it the reader offers `readTables`; without it all run uses `read`, with the lower limit. */
  materializeTable?: MaterializeTableFn;
  /** The memory of the tables, when another reader of the same process divides it (Clean Room). Pattern: one of this reader. */
  memory?: TableMemory;
  /** Service account that appears as `subject` of the transaction (database audit). */
  subject: string;
  /** Lines per page. Standard 500. */
  pageLimit?: number;
  /** `memory` Bytes when it doesn't come ready. TABLE_MAX_BYTES Standard. */
  tableBudgetBytes?: number;
  /** Input line limit (the sandbox job is the real limit; this is the brake before mounting it). Standard INPUT_MAX_ROWS. */
  maxRows?: number;
  /** Test hook: called after each page read (page number, from 1). */
  afterPage?: (page: number, input: ResourceRef) => Promise<void> | void;
  now?: () => Date;
}

/** Memory budget in bytes, met in the order of arrival (a large request is not exceeded by endless small ones). Return is a function that only counts once. */
export function createByteBudget(capacity: number): (bytes: number) => Promise<() => void> {
  let free = capacity;
  const waiting: Array<{ bytes: number; start: () => void }> = [];
  const serve = (): void => {
    while (waiting.length > 0 && waiting[0]!.bytes <= free) {
      const next = waiting.shift()!;
      free -= next.bytes;
      next.start();
    }
  };
  return async bytes => {
    const wanted = Math.min(bytes, capacity);
    await new Promise<void>(start => { waiting.push({ bytes: wanted, start }); serve(); });
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      free += wanted;
      serve();
    };
  };
}

/** What a dispatcher's table readers divide: the memory of the tables saved (one large reading at a time, or several small ones) and the scan turn. */
export interface TableMemory {
  maxBytes: number;
  reserve(bytes: number): Promise<() => void>;
  /** One table scan at a time: each is a Python process with Arrow (about 100 MiB) within the same container of 384 MiB. */
  scan<T>(work: () => Promise<T>): Promise<T>;
}

export function createTableMemory(maxBytes: number = TABLE_MAX_BYTES): TableMemory {
  const turn = createByteBudget(1);
  return {
    maxBytes,
    reserve: createByteBudget(maxBytes),
    async scan(work) {
      const end = await turn(1);
      return work().finally(end);
    },
  };
}

/** Lines typed in compact NDJSON (only values), the format of the tables that follow the worker. */
export const compactRows = (rows: TypedValue[][]): Buffer => Buffer.from(rows.map(row => `${JSON.stringify(row.map(cell => (cell as { value?: unknown }).value))}\n`).join(''));

export function createPageInputReader(options: PageInputReaderOptions): InputReader {
  const limit = options.pageLimit ?? 500;
  const memory = options.memory ?? createTableMemory(options.tableBudgetBytes);
  // Run is Synced table if the REGISTRADA query on run (definition_ref, saved by server) is a `sample-synced-*`; the client request does not decide.
  const isSynced = async (scope: InputScope): Promise<boolean> => {
    try {
      const found = await options.db.withTenant(scope.tenantId, s => s.query<{ id: string | null }>("SELECT definition_ref->>'id' AS id FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3", [scope.tenantId, scope.workspaceId, scope.runId]), { subject: options.subject });
      return isSyncedQuery(found.rows[0]?.id);
    } catch { return false; }
  };
  const requireDistinct = (spec: ExecutionSpec): void => {
    // The job takes the dataset id entries: two of the same dataset would overwrite (the admission already refused; here is the security network).
    if (new Set(spec.inputs.map(input => input.resource.id)).size !== spec.inputs.length) throw new InputRefused('invalid');
  };
  // Identity is resolved DENTRO of each transaction (materialization and each page): the main of the spec plus the delegated service, if admission recorded one, read again in
  // membership. It is worth the intersection of the policy; Delegate revoked or not resolved = denied entry (never falls for entire access of the owner).
  const asPrincipal = <T>(scope: InputScope, spec: ExecutionSpec, fn: (session: TenantSession, identity: ResolvedIdentity) => Promise<T>): Promise<T> => options.db.withTenant(scope.tenantId, async session => {
    const identity = await executionIdentity(session, spec.principal, { refreshPrincipal: true });
    if (identity === null) throw new InputRefused('denied');
    return fn(session, identity);
  }, { subject: options.subject });

  /** All pages of a materialized result, a transaction and a policy decision per page. The visible columns must be the same from start to finish. */
  async function* pages(scope: InputScope, spec: ExecutionSpec, input: SnapshotRef, resultId: string, pageRows: number, label: string): AsyncGenerator<ResultPage> {
    let cursor: string | undefined;
    for (let page = 1; ; page += 1) {
      const outcome = await asPrincipal(scope, spec, (session, identity) =>
        options.reader.readPage(session, identity, { datasetId: input.resource.id, resultId, datasetWorkspaceId: input.resource.workspaceId }, { ...(cursor ? { cursor } : {}), limit: pageRows, acrossPolicies: true }, { requestId: `input-${scope.attemptId}-${label}-${page}` }),
      ).catch((error: unknown) => {
        // Reading refused by the service (400...) is refused entry; expired cursor = permission changed in the middle of reading; dependency failure (503) rises as infrastructure.
        if (error instanceof Refusal && error.status < 500) throw new InputRefused(error.details.some(d => d.field === 'cursor' && d.reason === 'expired') ? 'denied' : 'invalid');
        throw error;
      });
      if ('refusal' in outcome) throw new InputRefused(outcome.refusal.status === 404 ? 'not_found' : 'denied');
      yield outcome;
      cursor = outcome.page.nextCursor ?? undefined;
      if (cursor === undefined) return;
    }
  }

  const sameColumns = (schema: LogicalSchema | null, page: ResultPage): LogicalSchema => {
    // The visible columns (politics) are those of the first page schema; the following must be the same.
    if (schema !== null && JSON.stringify(schema.columns) !== JSON.stringify(page.schema.columns)) throw new InputRefused('invalid');
    return schema ?? page.schema;
  };

  async function read(scope: InputScope, spec: ExecutionSpec): Promise<Record<string, SandboxInput>> {
    const maxRows = options.maxRows ?? INPUT_MAX_ROWS;
    const inputs: Record<string, SandboxInput> = {};
    requireDistinct(spec);
    for (const [index, input] of spec.inputs.entries()) {
      const prepared = await asPrincipal(scope, spec, (session, identity) => options.materialize(session, { scope, identity }, input, index));
      const { resultId } = typeof prepared === 'function' ? await prepared() : prepared;
      let schema: LogicalSchema | null = null;
      const rows: TypedValue[][] = [];
      let count = 0;
      for await (const page of pages(scope, spec, input, resultId, limit, String(index))) {
        schema = sameColumns(schema, page);
        rows.push(...page.rows);
        if (rows.length > maxRows) throw new InputRefused('too_large');
        await options.afterPage?.(count += 1, input.resource);
      }
      inputs[input.resource.id] = { schema: schema!, rows };
    }
    return inputs;
  }

  /**
   * * Compact NDJSON inputs. First all are materialized (in flow, without booking anything); with their size known, memory is reserved at once and pages are
   * read. Byte limit is worth to sum up: that's what the worker loads.
   */
  async function readTables(scope: InputScope, spec: ExecutionSpec, materialize: MaterializeTableFn): Promise<SandboxTables> {
    requireDistinct(spec);
    const synced = await isSynced(scope);
    const maxRows = synced ? SYNC_INPUT_MAX_ROWS : TABLE_MAX_ROWS;
    const maxBytes = synced ? SYNC_INPUT_MAX_BYTES : memory.maxBytes;
    const stored: MaterializedTable[] = [];
    let release = (): void => {};
    try {
      let left = maxBytes;
      for (const [index, input] of spec.inputs.entries()) {
        const run = await asPrincipal(scope, spec, (session, identity) => materialize(session, { scope, identity, limits: { maxRows, maxBytes: left } }, input, index));
        const table = await memory.scan(run);
        stored.push(table);
        left -= table.bytes;
      }
      release = await memory.reserve(maxBytes - left);
      const tables: SandboxTable[] = [];
      let total = 0;
      for (const [index, input] of spec.inputs.entries()) {
        let schema: LogicalSchema | null = null;
        const chunks: Buffer[] = [];
        let size = 0;
        let count = 0;
        for (const [part, resultId] of stored[index]!.resultIds.entries()) {
          for await (const page of pages(scope, spec, input, resultId, options.pageLimit ?? TABLE_PAGE_ROWS, `${index}-${part}`)) {
            schema = sameColumns(schema, page);
            if (page.rows.length > 0) {
              const chunk = compactRows(page.rows);
              chunks.push(chunk);
              size += chunk.length;
              total += chunk.length;
              // A mask of politics can return text larger than that kept: the limit also goes for what comes out.
              if (total > maxBytes) throw new InputRefused('too_large');
            }
            await options.afterPage?.(count += 1, input.resource);
          }
        }
        tables.push({ name: input.resource.id, schema: schema!, size, chunks });
      }
      return { tables, release };
    } catch (error) {
      release();
      throw error;
    } finally {
      // The parts have already been read (or will not be): without this each query would leave a copy of the table in storage.
      for (const table of stored) await table.discard();
    }
  }

  const { materializeTable } = options;
  return { read, ...(materializeTable ? { readTables: (scope: InputScope, spec: ExecutionSpec) => readTables(scope, spec, materializeTable) } : {}) };
}

/** Request of the adapter `scan` (dataset, logical schema and logical snapshot to read). */
export interface ScanRequest {
  dataset: ResourceRef;
  schema: LogicalSchema;
  snapshotId: string;
  /** Reading limits: the adapter reads in lots and above them (leave with 'too_large'), instead of loading the entire snapshot before the platform can refuse. */
  maxRows: number;
  maxBytes: number;
}

/** The input snapshot passes from line or byte reading limits. */
export class ScanTooLarge extends Error {
  constructor() {
    super('too large entry for reading');
    this.name = 'ScanTooLarge';
  }
}

/** Snapshot does not exist in the physical catalogue (stream reading). */
export class ScanNotFound extends Error {
  constructor() {
    super('snapshot missing in physical catalog');
    this.name = 'ScanNotFound';
  }
}

/** Snapshot stream reading in compact NDJSON (only values), in pieces of any size. Launch ScanTooLarge or ScanNotFound. */
export type ScanStreamFn = (request: ScanRequest) => AsyncIterable<Buffer>;

/** NDJSON of snapshot typed lines, or null if snapshot does not exist in the physical catalog. */
export type ScanFn = (request: ScanRequest) => Promise<Uint8Array | null>;

export interface ScanMaterializerOptions {
  catalog: Pick<CatalogService, 'getDatasetVersion'> & Partial<Pick<CatalogService, 'getDatasetMaterializationVersion'>>;
  gateway: Pick<StorageGateway, 'putResult'>;
  scan: ScanFn;
  /** How long the result materialized is worth in seconds. Standard 3600. */
  ttlSeconds?: number;
  /** Input snapshot reading limits (lines and bytes of NDJSON). Standard INPUT_MAX_ROWS and INPUT_MAX_BYTES; `limits` of the caller wins. */
  maxRows?: number;
  maxBytes?: number;
  now?: () => Date;
}

/** The version that the catalogue knows, against the one of the spec (digest included). The main spec allows reading; private schema never leaves for sandbox without passing through PageReader. */
async function authorizedVersion(catalog: ScanMaterializerOptions['catalog'], session: TenantSession, scope: InputScope, identity: ResolvedIdentity, input: SnapshotRef, index: number) {
  const found = await (catalog.getDatasetMaterializationVersion ?? catalog.getDatasetVersion)(session, identity, input.resource.id, input.resource.version, { requestId: `input-${scope.attemptId}-${index}`, datasetWorkspaceId: input.resource.workspaceId });
  if ('refusal' in found) throw new InputRefused(found.refusal.status === 404 ? 'not_found' : 'denied');
  if (found.snapshot.snapshotId !== input.snapshotId || found.snapshot.digest !== input.digest || found.ref.tenantId !== input.resource.tenantId || found.ref.workspaceId !== input.resource.workspaceId) throw new InputRefused('invalid');
  return found;
}

/**
 * * Materialization of an input: check that the spec snapshot is the version that the catalog knows (digest included), reads the snapshot by the adapter and saves
 * the result (head + typed lines) in the storage, in the format that PageReader reads. Private schema includes the necessary entries for the filter; the reader
 * per page applies the policy again to each page (columns, line filter and revocation).
 */
export function createScanMaterializer(options: ScanMaterializerOptions): MaterializeFn {
  const now = options.now ?? (() => new Date());
  return async (session, { scope, identity, limits }, input, index) => {
    const found = await authorizedVersion(options.catalog, session, scope, identity, input, index);
    // Only the policy decision uses the database; the scan and recording run out of the transaction (see MaterializeFn).
    return async () => {
    let body: Uint8Array | null;
    try {
      body = await options.scan({ dataset: found.ref, schema: found.schema, snapshotId: input.snapshotId, maxRows: limits?.maxRows ?? options.maxRows ?? INPUT_MAX_ROWS, maxBytes: limits?.maxBytes ?? options.maxBytes ?? INPUT_MAX_BYTES });
    } catch (error) {
      if (error instanceof ScanTooLarge) throw new InputRefused('too_large');
      throw error;
    }
    if (body === null) throw new InputRefused('not_found');
    const resultId = `input-${scope.attemptId}-${index}`;
    await options.gateway.putResult(scope.tenantId, scope.workspaceId, resultId, {
      format: 'datacube.result.v1',
      run: { tenantId: scope.tenantId, workspaceId: scope.workspaceId, kind: 'run', id: scope.runId, version: '1' },
      snapshot: found.snapshot,
      schema: found.schema,
      expiresAt: new Date(now().getTime() + (options.ttlSeconds ?? 3600) * 1000).toISOString(),
    }, body);
    return { resultId };
    };
  };
}

export interface TableMaterializerOptions {
  catalog: ScanMaterializerOptions['catalog'];
  gateway: Pick<StorageGateway, 'putResult' | 'discardResult'>;
  scan: ScanStreamFn;
  /** How much time each part is worth in seconds. 3600 Standard. */
  ttlSeconds?: number;
  /** Bytes per part (the last line can pass). Standard 4 MiB. */
  partBytes?: number;
  now?: () => Date;
}

/** The same materialization of createScanMaterializer in parts: the dispatcher guards one part at a time, so the size of the table does not weigh on its memory. */
export function createTableMaterializer(options: TableMaterializerOptions): MaterializeTableFn {
  const now = options.now ?? (() => new Date());
  const partBytes = options.partBytes ?? TABLE_PART_BYTES;
  return async (session, { scope, identity, limits }, input, index) => {
    const found = await authorizedVersion(options.catalog, session, scope, identity, input, index);
    return async () => {
      const resultIds: string[] = [];
      let bytes = 0;
      const discard = async (): Promise<void> => {
        for (const resultId of resultIds) await options.gateway.discardResult(scope.tenantId, scope.workspaceId, resultId).catch(() => {});
      };
      const put = async (body: Buffer): Promise<void> => {
        const resultId = `input-${scope.attemptId}-${index}-p${resultIds.length}`;
        resultIds.push(resultId);
        await options.gateway.putResult(scope.tenantId, scope.workspaceId, resultId, {
          format: 'datacube.result.v1',
          run: { tenantId: scope.tenantId, workspaceId: scope.workspaceId, kind: 'run', id: scope.runId, version: '1' },
          snapshot: found.snapshot,
          schema: found.schema,
          expiresAt: new Date(now().getTime() + (options.ttlSeconds ?? 3600) * 1000).toISOString(),
          cells: 'compact',
        }, body);
      };
      try {
        let pending: Buffer[] = [];
        let held = 0;
        for await (const chunk of options.scan({ dataset: found.ref, schema: found.schema, snapshotId: input.snapshotId, ...limits })) {
          bytes += chunk.length;
          const cut = held + chunk.length >= partBytes ? chunk.lastIndexOf(0x0a) + 1 : 0;
          if (cut > 0) {
            await put(Buffer.concat([...pending, chunk.subarray(0, cut)]));
            pending = cut < chunk.length ? [chunk.subarray(cut)] : [];
            held = chunk.length - cut;
          } else {
            pending.push(chunk);
            held += chunk.length;
          }
        }
        // The last part; empty table also records one, for the PageReader to give the visible schema and the policy decision.
        if (held > 0 || resultIds.length === 0) await put(Buffer.concat(pending));
      } catch (error) {
        await discard();
        if (error instanceof ScanTooLarge) throw new InputRefused('too_large');
        if (error instanceof ScanNotFound) throw new InputRefused('not_found');
        throw error;
      }
      return { resultIds, bytes, discard };
    };
  };
}
