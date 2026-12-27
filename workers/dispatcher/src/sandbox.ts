// Perform an attempt on a disposable container and return only what the server needs: how it ended and the result.
// Everything the container can do is decided by the profile (docker-policy.buildCreateBody); here
// is the cycle (create, attach, start, send job, wait, sort, remove) and the end ranking.
import { createHash } from 'node:crypto';
import { digest } from '../../../platform/contracts-ts/src/canonical.ts';
import type { LogicalSchema, Problem, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import { buildCreateBody } from './docker-policy.ts';
import type { DockerClient, Attached } from './docker-client.ts';
import type { RuntimeProfile } from './profiles.ts';

/** As the attempt ended. `lost` = the lease was lost (another attempt assumed): no one should report anything. */
export type SandboxOutcome = 'ok' | 'user_error' | 'oom' | 'cpu' | 'output_limit' | 'timeout' | 'canceled' | 'infra' | 'lost';

export interface SandboxArgs {
  pool?: {tenantId:string;workspaceId:string;poolId:string;runId:string;fencingToken:number};
  profile: RuntimeProfile;
  /** Attempt label (goes on container name and label). */
  attempt: string;
  /** Dispatcher's body (container label for cleaning after a fall). */
  worker: string;
  memoryBytes: number;
  /** The liner of the result of a query (duckdb engine); goes to the worker in `limits.maxRows`. Ignored by python-sandbox. */
  maxResultRows?: number;
  timeoutMs: number;
  cpuSeconds: number;
  outputBytes: number;
  /**
   * * Published body of function and parameters already converted; secrets only if the capacity released them. `inputs` are the input datasets that the
   * dispatcher read with the current policy (name = dataset id); only goes in the job when there is one.
   */
  job: { source: string; udfs?: unknown[]; entrypoint: string; parameters: Record<string, unknown>; secrets: Record<string, string>; inputs?: Record<string, SandboxInput>; tables?: SandboxTables; cleanRoom?: boolean; files?: Record<string, Buffer> };
  /** Abort: `reason` = canceled (ordered cancellation) or lott (lost release). Container dies (SIGKILL). */
  signal?: AbortSignal;
}

/** Input dataset delivered to function: logical schema and typed lines in column order. */
export interface SandboxInput {
  schema: LogicalSchema;
  rows: TypedValue[][];
}

/** Compact NDJSON input table (DAT-334, DAT-336): it is outside the heap in pieces, and follows the worker after the job JSON. */
export interface SandboxTable {
  name: string;
  schema: LogicalSchema;
  /** `chunks` sum, bytes. */
  size: number;
  /** Each piece ends at the end of a line. The runner pulls them out as it sends. */
  chunks: Buffer[];
}

export interface SandboxTables {
  tables: SandboxTable[];
  /** Returns the memory reserved for the tables (dispatcher/inputs.ts). The runner calls when the worker has already received everything; repeating is harmless. */
  release(): void;
}

/** File that the function recorded in tmpfs (`<dataset>.parquet`) and that the worker supervisor delivered by default output. */
export interface SandboxFile {
  name: string;
  bytes: Buffer;
}

/** Short reason for an SQL query that did not run (DAT-55): Contract class and message already cleaned by the worker and revalidated here. */
export interface UserErrorDetail {
  errorClass: NonNullable<Problem['errorClass']>;
  message: string;
}

export interface SandboxResult {
  outcome: SandboxOutcome;
  /** Only in `user_error` of the duckdb engine: why query failed. */
  error?: UserErrorDetail;
  /** Only in `user_error` refused before container: Job (input tables included) does not fit in the worker's entry. */
  reason?: 'input_too_large';
  exitCode: number | null;
  durationMs: number;
  /** Function result (only in `ok`). */
  value?: unknown;
  /** The canonical SHA-256 of the result (only in `ok`). */
  resultDigest?: string;
  /** Output files, checked against the end line (only `ok`) summary (name, size, SHA-256). */
  files?: SandboxFile[];
  /** Only in `ok` of the duckdb engine (DAT-275, SQL-24): profile per operator the worker measured. Stays out of result and digest; the server confers it against contract. */
  profile?: Record<string, unknown>;
}

/** Limit of the sum of the input files of a job and quantity: the same as the worker (workers/python/worker.py). */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_FILE_COUNT = 8;
/** Limit of the sum of the input tables of a run: the same as the worker (workers/python/worker.py). */
export const MAX_TABLE_BYTES = 64 * 1024 * 1024;
/** Does the engine's worker read tables in flow after the job? They are the two who use `table_chunks` (worker.py); the others only know `inputs`. */
export const receivesTables = (profile: Pick<RuntimeProfile, 'command'>): boolean => profile.command.some(part => /\/(duckdb_)?worker\.py$/.test(part));
export const fileNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/**
 * * Default input frame: `<N>\n` and N bytes of JSON. The worker reads exactly N bytes; it does not depend on EOF. With input files (DAT-38), JSON declares
 * `files: {nome: tamanho}` and the bytes of each one come right after JSON, alphabetically in order of name, each one with exactly the declared size.
 */
export const frameJob = (json: string, files: Record<string, Buffer> = {}): Buffer =>
  Buffer.concat([Buffer.from(`${Buffer.byteLength(json)}\n`), Buffer.from(json, 'utf8'), ...Object.keys(files).sort().map(name => files[name]!)]);

/** Description of the entry tables in the JSON job: bytes come after it and files, in this order. */
export const describeTables = (tables: SandboxTable[]): Array<Pick<SandboxTable, 'name' | 'schema' | 'size'>> => tables.map(({ name, schema, size }) => ({ name, schema, size }));

/** Sends the tables at the pace at which the worker reads them, releasing each piece after writing, and returns the memory reserve at the end (or when the connection falls). */
async function sendTables(stream: Attached, job: SandboxTables): Promise<void> {
  let open = true;
  void stream.closed.then(() => { open = false; });
  try {
    for (const table of job.tables) {
      for (let chunk = table.chunks.shift(); chunk && open; chunk = table.chunks.shift()) {
        stream.send(chunk);
        await stream.drained?.();
      }
    }
  } finally {
    for (const table of job.tables) table.chunks.length = 0;
    job.release();
  }
}

/** Does the input file fit on the worker's limits and have a valid name? Otherwise, the job would never be accepted (deterministic). */
export const filesFit = (files: Record<string, Buffer>): boolean => {
  const names = Object.keys(files);
  return names.length <= MAX_FILE_COUNT && names.every(name => fileNamePattern.test(name)) && names.reduce((sum, name) => sum + files[name]!.length, 0) <= MAX_FILE_BYTES;
};

export type SandboxRunner = (args: SandboxArgs) => Promise<SandboxResult>;

// Worker codes (workers/python/worker.py). 152 = 128 + SIGXCPU (init as PID 1 passes the child's signal).
export const EXIT = { ok: 0, userError: 10, outputLimit: 11, badJob: 12, memory: 14, cpu: 15, cpuSignal: 152 } as const;

/** Byte-bang of `FILE <nome> <tamanho>` frames (up to 256 files): the default output limit is outputBytes + 4096 + this. */
export const FRAME_OVERHEAD = 256 * 128;
const frameHeader = /^FILE ([A-Za-z0-9][A-Za-z0-9_-]{0,63}\.parquet) (0|[1-9][0-9]{0,9})$/;

/**
 * * Separates the default output of the worker from file frames (`FILE <nome> <tamanho>`, bytes and a line break) and the last line. Frames come
 * before the end line and only count in sequence from the beginning; which does not follow the format to be read as file (and then the end line
 * summary does not check, which is function error). Nothing here is reliable for you: the function also writes in descriptor 1.
 */
export function parseOutput(stdout: Buffer): { files: SandboxFile[]; lastLine: string | null } {
  const files: SandboxFile[] = [];
  let pos = 0;
  while (stdout.subarray(pos, pos + 5).toString('latin1') === 'FILE ') {
    const eol = stdout.indexOf(0x0a, pos);
    if (eol < 0 || eol - pos > 200) break;
    const header = frameHeader.exec(stdout.subarray(pos, eol).toString('latin1'));
    if (!header) break;
    const start = eol + 1;
    const end = start + Number(header[2]);
    if (end >= stdout.length || stdout[end] !== 0x0a) break;
    files.push({ name: header[1]!, bytes: stdout.subarray(start, end) });
    pos = end + 1;
  }
  const lines = stdout.subarray(pos).toString('utf8').split('\n').filter(line => line.length > 0);
  return { files, lastLine: lines.at(-1) ?? null };
}

export interface Termination {
  /** Reason imposed by us before killing (timeout, cancellation, lost lease, too big output). */
  imposed: 'timeout' | 'canceled' | 'lost' | 'output_limit' | null;
  oomKilled: boolean;
  exitCode: number;
  /** Last line of stdout, if there was. */
  lastLine: string | null;
  /** Files in frames on output (parseOutput); the end line summary needs to describe them exactly. */
  files?: SandboxFile[];
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The end line summary (`files`) describes exactly the tables received: same order, name, size and SHA-256. */
function summaryMatches(summary: unknown, files: SandboxFile[]): boolean {
  const listed = summary === undefined ? [] : summary;
  if (!Array.isArray(listed) || listed.length !== files.length) return false;
  return files.every((file, index) => {
    const item = listed[index] as { name?: unknown; size?: unknown; sha256?: unknown } | null;
    return item !== null && typeof item === 'object' && item.name === file.name && item.size === file.bytes.length && item.sha256 === sha256(file.bytes);
  });
}

/** The order matters: what we imposed wins, then OOM; then the worker's output code. */
const errorClasses: ReadonlySet<string> = new Set(['parse', 'binder', 'catalog', 'conversion', 'constraint', 'out_of_range', 'unsupported_type', 'invalid_parameter', 'unsupported_statement', 'invalid_input', 'result_too_large', 'function', 'other']);
// Absolute path (Unix or Windows) and control characters (less line break and tab): the worker already cleans; here is the second lock, because the line comes from the container.
const absolutePath = /(?:[A-Za-z]:[\\/]|\/)(?:[^\s"'<>|:*?()[\]{},;]+[\\/])+[^\s"'<>|:*?()[\]{},;]*/g;
// eslint-disable-next-line no-control-regex
const controlChars = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
export const maxErrorMessage = 500;

/** Worker's `{"v":1,"ok":false,"error":{"class","message"}}` line -> secure, or undefined motive (out of format: generic error remains). */
export function parseUserError(line: string | null): UserErrorDetail | undefined {
  try {
    const parsed = JSON.parse(line ?? '') as { v?: unknown; ok?: unknown; error?: { class?: unknown; message?: unknown } };
    const error = parsed.error;
    if (parsed.v !== 1 || parsed.ok !== false || !error || typeof error.class !== 'string' || !errorClasses.has(error.class) || typeof error.message !== 'string') return undefined;
    const text = error.message.replace(/\r/g, '').replace(absolutePath, '<caminho>').replace(controlChars, '').trim();
    const message = [...text].slice(0, maxErrorMessage).join('');
    return message.length > 0 ? { errorClass: error.class as UserErrorDetail['errorClass'], message } : undefined;
  } catch {
    return undefined;
  }
}

export function classify(end: Termination): { outcome: SandboxOutcome; value?: unknown; files?: SandboxFile[]; error?: UserErrorDetail; profile?: Record<string, unknown> } {
  if (end.imposed) return { outcome: end.imposed };
  if (end.oomKilled) return { outcome: 'oom' };
  switch (end.exitCode) {
    case EXIT.ok: {
      // The worker guarantees the end line; the function that ends the process on its own does not produce it.
      try {
        const parsed = JSON.parse(end.lastLine ?? '') as { v?: number; ok?: boolean; result?: unknown; files?: unknown; profile?: unknown };
        const files = end.files ?? [];
        const profile = parsed.profile !== null && typeof parsed.profile === 'object' && !Array.isArray(parsed.profile) ? parsed.profile as Record<string, unknown> : undefined;
        if (parsed.v === 1 && parsed.ok === true && 'result' in parsed && summaryMatches(parsed.files, files)) return { outcome: 'ok', value: parsed.result, files, ...(profile ? { profile } : {}) };
      } catch { /* falls into function error */ }
      return { outcome: 'user_error' };
    }
    case EXIT.userError: {
      const error = parseUserError(end.lastLine);
      return error ? { outcome: 'user_error', error } : { outcome: 'user_error' };
    }
    case EXIT.outputLimit: return { outcome: 'output_limit' };
    case EXIT.memory: return { outcome: 'oom' };
    case EXIT.cpu: case EXIT.cpuSignal: return { outcome: 'cpu' };
    // Invalid Job or container that didn't even execute the command: our fault, not the function.
    case EXIT.badJob: case 125: case 126: case 127: return { outcome: 'infra' };
    // Dead from outside (SIGKILL without OOM or our order): someone killed the worker. Trying again is right.
    case 137: return { outcome: 'infra' };
    default: return { outcome: 'user_error' };
  }
}

/** Real Runner: Docker by restricted proxy. Always remove the container, even with error in the middle. */
export interface PreparedSandbox { id:string; stream:Attached; active?:()=>boolean; remove():Promise<void> }
export type PreparedProvider = (args:SandboxArgs)=>Promise<PreparedSandbox>;
export function dockerSandbox(client: DockerClient, prepared?:PreparedProvider): SandboxRunner {
  return async args => {
    const started = Date.now();
    const { profile } = args;
    let id: string | undefined;
    let warm:PreparedSandbox|undefined;
    // Status mutated by the handlers (object, for TypeScript flow analysis not narrow it).
    const run: { imposed: Termination['imposed']; stdout: Buffer; overflow: boolean } = { imposed: null, stdout: Buffer.alloc(0), overflow: false };
    const cleanup: Array<() => void> = [];
    try {
      const { inputs, files, tables, ...rest } = args.job;
      const fileInputs = files ?? {};
      const job = JSON.stringify({
        v: 1, ...rest, parameters: args.job.parameters, ...(inputs && Object.keys(inputs).length > 0 ? { inputs } : {}),
        ...(tables && tables.tables.length > 0 ? { tables: describeTables(tables.tables) } : {}),
        ...(Object.keys(fileInputs).length > 0 ? { files: Object.fromEntries(Object.keys(fileInputs).sort().map(name => [name, fileInputs[name]!.length])) } : {}),
        // memoryBytes and threads are from the duckdb engine (DuckDB limit below the container limit; one thread per CPU of the profile); python-sandbox ignores them.
        limits: {
          cpuSeconds: args.cpuSeconds, outputBytes: args.outputBytes, fileBytes: profile.sandbox.tmpfsBytes, memoryBytes: args.memoryBytes,
          threads: Math.max(1, Math.floor(profile.sandbox.nanoCpus / 1e9)), ...(args.maxResultRows !== undefined ? { maxRows: args.maxResultRows } : {}),
        },
      });
      // Job larger than the maximum entry of the worker is deterministic (repeat would give the same): refused before creating the container.
      // Admission already refuses by known size (source, parameters and secrets declared); that is the security network.
      // JSON's limit does not count the input files, which have their own limit (filesFit).
      if (Buffer.byteLength(job) > profile.sandbox.stdinMaxBytes || !filesFit(fileInputs) || (tables && tables.tables.reduce((sum, table) => sum + table.size, 0) > MAX_TABLE_BYTES)) return { outcome: 'user_error', reason: 'input_too_large', exitCode: null, durationMs: Date.now() - started };
      if(prepared && args.pool)warm=await prepared(args);
      id = warm?.id ?? await client.create(buildCreateBody(profile, { memoryBytes: args.memoryBytes, worker: args.worker }, args.attempt), `dc-${args.attempt}`);
      const containerId = id;
      const stream = warm?.stream ?? await client.attach(containerId);
      cleanup.push(() => stream.destroy());
      const stdoutCap = args.outputBytes + 4096 + FRAME_OVERHEAD;
      stream.onData((kind, chunk) => {
        // stderr is discarded: the rating uses the output code; nothing that the function prints is saved.
        if (kind !== 'stdout' || run.overflow) return;
        run.stdout = Buffer.concat([run.stdout, chunk]);
        if (run.stdout.length > stdoutCap) {
          run.overflow = true;
          run.imposed ??= 'output_limit';
          void client.kill(containerId).catch(() => {});
        }
      });
      const impose = (reason: NonNullable<Termination['imposed']>) => {
        run.imposed ??= reason;
        void client.kill(containerId).catch(() => {});
      };
      const timer = setTimeout(() => impose('timeout'), args.timeoutMs);
      cleanup.push(() => clearTimeout(timer));
      const onAbort = () => impose(args.signal?.reason === 'lost' ? 'lost' : 'canceled');
      if (args.signal) {
        if (args.signal.aborted) onAbort();
        else {
          args.signal.addEventListener('abort', onAbort, { once: true });
          cleanup.push(() => args.signal?.removeEventListener('abort', onAbort));
        }
      }
      // Aborted before starting: it does not start (kill in stopped container is harmless). Aborted during start: kills again.
      if (run.imposed) return { outcome: run.imposed, exitCode: null, durationMs: Date.now() - started };
      if(!warm)await client.start(containerId);
      if (run.imposed) await client.kill(containerId).catch(() => {});
      if(warm?.active&&!warm.active())throw new Error('host_lost');
      stream.send(frameJob(job, fileInputs));
      // Without waiting here: if the worker dies in the middle of the shipment, the end is the `wait` right below.
      if (tables) void sendTables(stream, tables).catch(() => {});
      const exitCode = await client.wait(containerId,args.timeoutMs+15000);
      // The flow ends along with the container; wait short for the rest of the output to arrive.
      await Promise.race([stream.closed, new Promise(resolve => setTimeout(resolve, 2000))]);
      const state = await client.inspect(containerId);
      const output = parseOutput(run.stdout);
      const verdict = classify({ imposed: run.imposed, oomKilled: state.OOMKilled, exitCode, lastLine: output.lastLine, files: output.files });
      return {
        outcome: verdict.outcome, exitCode, durationMs: Date.now() - started,
        ...(verdict.error ? { error: verdict.error } : {}),
        ...(verdict.outcome === 'ok' ? { value: verdict.value, resultDigest: digest(verdict.value), files: verdict.files ?? [], ...(verdict.profile ? { profile: verdict.profile } : {}) } : {}),
      };
    } catch {
      return { outcome: run.imposed === 'lost' || run.imposed === 'canceled' || run.imposed === 'timeout' ? run.imposed : 'infra', exitCode: null, durationMs: Date.now() - started };
    } finally {
      args.job.tables?.release();
      for (const undo of cleanup) undo();
      if (id) {
        const containerId = id;
        // Forced removal (kills if still alive) and anonymous volumes; fails here does not change the outcome.
        if(warm)await warm.remove();
        else await client.remove(containerId).catch(() => {});
      }
    }
  };
}
