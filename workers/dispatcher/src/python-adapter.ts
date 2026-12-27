// Bridge with Iceberg Python adapter (adapters/engines/iceberg-publisher): `stage` prepares a snapshot of an output and `scan` reads a snapshot
// as typed lines. It is platform code of trust (PyIceberg and PyArrow, with Polaris credentials), so it runs on the dispatcher outside the sandbox.
// request goes in JSON by default input; the configuration (Polaris, S3) comes from the environment, as in the adapter itself. Error messages never leave here:
// only the output code, which is the adapter contract (0 ok, 3 different base, 4 already prepared attempt, 5 nonexistent snapshot, 6 exit that does not match with
// the declared schema, 7 too large).
//
// The adapter processes user data (the Parquet that the sandbox delivered) and reads entire snapshots: so it has memory limit. Python applies
// RLIMIT_DATA at the beginning, with the DATACUBE_ADAPTER_MEMORY_BYTES value (standard 3 GiB), and confers the line, column and byte limits decompressed from Parquet
// by footer before reading data; `scan` reads in batches and for the order limits. Blowing anyone leaves with code 7 (never is infrastructure failure that
// repeats 3 times). On this side, the default output of the subprocess also has limit.
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileRefused } from './files.ts';
import type { ParquetRowsFn } from './files.ts';
import { ScanNotFound, ScanTooLarge } from './inputs.ts';
import type { ScanFn, ScanStreamFn } from './inputs.ts';
import type { StageFn, StageRequest, StageResult } from './staging.ts';

export interface AdapterOptions {
  /** Python interpreter (`python` standard). */
  python?: string;
  /** Arguments before the command (`stage`/`scan`). Standard `['-m', 'datacube_iceberg']`; the tests exchange for a script that mimics the adapter. */
  entry?: string[];
  /** Folders with lock wheels and adapter code. Default: `src` of the adapter of this repository plus DATACUBE_PYDEPS. */
  pythonPath?: string[];
  env?: NodeJS.ProcessEnv;
  /** Maximum time of one call, ms. Standard 120 000. */
  timeoutMs?: number;
  /** Python subprocess (RLIMIT_DATA) data memory tete in bytes. Standard 3 GiB. */
  memoryBytes?: number;
  /** Default output limit that the dispatcher accepts to store in bytes. Standard 16 MiB. Above that the subprocess is killed and the call counts as "too big" (7). */
  maxOutputBytes?: number;
}

export interface AdapterRun {
  code: number | null;
  signal?: NodeJS.Signals | null;
  stdout: Buffer;
}

/** Adapter exit code (and from this bridge, when the exit goes from the limit) to "too big". */
export const TOO_LARGE = 7;

/** Adapter infrastructure failure: only takes the output code and signal (never output or request) for dispatcher diagnosis. */
export class AdapterFailure extends Error {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  constructor(command: string, run: AdapterRun) {
    super(`o ${command} do Iceberg falhou (código ${run.code}${run.signal ? `, sinal ${run.signal}` : ''})`);
    this.name = 'AdapterFailure';
    this.code = run.code;
    this.signal = run.signal ?? null;
  }
}

/**
 * * Arrow threads and allocater. The adapter runs under RLIMIT_DATA (and pids_limit of the container): Arrow creates a CPU pool per host VISIBLE core and
 * jemalloc/mimalloc reserves arenas per core, which breaks the limit and makes pthread_create fail ("Resource temporarily unavailable", abort by the
 * way). System allocater and few threads fit on the 256 MiB limit of the compose.
 */
const threadLimits = { ARROW_DEFAULT_MEMORY_POOL: 'system', ARROW_IO_THREADS: '2', OMP_NUM_THREADS: '2', OPENBLAS_NUM_THREADS: '1' };

/** Batch preparation time: 500 thousand lines pass through the storage network in a single processor. */
const stageLinesTimeoutMs = 15 * 60_000;

const adapterSource = fileURLToPath(new URL('../../../adapters/engines/iceberg-publisher/src', import.meta.url));

/** Up `python -m datacube_iceberg <comando>` with the request in the default input (already sent and closed; without request, caller writes). The default output is from the caller; the default error is discarded. */
export function spawnAdapter(command: 'stage' | 'stage-lines' | 'scan' | 'rows', request: unknown, options: AdapterOptions = {}): ChildProcessByStdio<Writable, Readable, null> {
  const env = options.env ?? process.env;
  const paths = options.pythonPath ?? [...(env.DATACUBE_PYDEPS ? [env.DATACUBE_PYDEPS] : []), adapterSource];
  // The `rows` parser handles untrusted file bytes and must never receive dispatcher or catalog credentials.
  const childEnv = command === 'rows' ? { PATH: env.PATH ?? env.Path } : env;
  const child = spawn(options.python ?? 'python', [...(options.entry ?? ['-m', 'datacube_iceberg']), command], {
    env: { ...childEnv, PYTHONPATH: paths.join(delimiter), PYTHONDONTWRITEBYTECODE: '1', DATACUBE_ADAPTER_MEMORY_BYTES: String(options.memoryBytes ?? 3 * 1024 ** 3), ...threadLimits },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  if (request !== undefined) child.stdin.end(JSON.stringify(request));
  return child;
}

/** Runs `python -m datacube_iceberg <comando>` with the request in the default input. */
export function runAdapter(command: 'stage' | 'scan' | 'rows', request: unknown, options: AdapterOptions = {}): Promise<AdapterRun> {
  const child = spawnAdapter(command, request, options);
  const cap = options.maxOutputBytes ?? 16 * 1024 * 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  let overflow = false;
  child.stdout.on('data', chunk => {
    if (overflow) return;
    size += (chunk as Buffer).length;
    if (size > cap) {
      overflow = true;
      chunks.length = 0;
      child.kill('SIGKILL');
      return;
    }
    chunks.push(chunk as Buffer);
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Iceberg adapter exceeded time')); }, options.timeoutMs ?? 120_000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve(overflow || (command === 'rows' && signal !== null) ? { code: TOO_LARGE, stdout: Buffer.alloc(0) } : { code, signal, stdout: Buffer.concat(chunks) });
    });
  });
}

/**
 * * `stage-lines`: the first line request and a line of data per line, with the countdown at the end. Without this countdown the adapter refuses what it received,
 * then a reading that stopped in the middle never saw an incomplete snapshot.
 */
function runStageLines(request: Extract<StageRequest, { feed: unknown }>, options: AdapterOptions): Promise<AdapterRun> {
  const { feed, ...head } = request;
  const child = spawnAdapter('stage-lines', undefined, options);
  const chunks: Buffer[] = [];
  child.stdout.on('data', chunk => { chunks.push(chunk as Buffer); });
  const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? stageLinesTimeoutMs);
  let gone = false;
  const closed = new Promise<AdapterRun>((resolve, reject) => {
    child.on('error', error => { gone = true; reject(error); });
    child.on('close', (code, signal) => { gone = true; resolve({ code, signal, stdout: Buffer.concat(chunks) }); });
  }).finally(() => clearTimeout(timer));
  const send = async (text: string): Promise<void> => {
    if (gone) throw new AdapterGone();
    if (child.stdin.write(text)) return;
    // Those who closed without reading the rest already have the answer (changed base, for example): the wait ends with the process.
    await Promise.race([new Promise<void>(resolve => child.stdin.once('drain', resolve)), closed.then(() => { throw new AdapterGone(); })]);
  };
  const fed = (async () => {
    let rows = 0;
    await send(`${JSON.stringify(head)}\n`);
    await feed(async batch => { rows += batch.length; if (batch.length) await send(`${batch.map(row => JSON.stringify(row)).join('\n')}\n`); });
    await send(`${JSON.stringify({ rows })}\n`);
    child.stdin.end();
  })().catch(error => {
    if (error instanceof AdapterGone) return;
    child.kill('SIGKILL');
    throw error;
  });
  return Promise.all([closed, fed]).then(([run]) => run);
}

/** The adapter process ended before receiving all lines; his output code tells the reason. */
class AdapterGone extends Error {}

/** Adapter `stage` as StageFn. Codes 3, 4, 6 and 7 are known and deterministic responses; any other error is infrastructure failure. */
export function pythonStage(options: AdapterOptions = {}): StageFn {
  return async (request: StageRequest): Promise<StageResult> => {
    const run = request.feed ? await runStageLines(request, options) : await runAdapter('stage', request, options);
    if (run.code === 0) {
      const parsed = JSON.parse(run.stdout.toString('utf8')) as { metadataDigest?: unknown };
      if (typeof parsed.metadataDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(parsed.metadataDigest)) throw new Error('Stage response without metadataDigest');
      return { ok: true, metadataDigest: parsed.metadataDigest };
    }
    if (run.code === 6) return { ok: false, error: 'schema_mismatch' };
    if (run.code === 7) return { ok: false, error: 'too_large' };
    if (run.code === 3) return { ok: false, error: 'base_mismatch' };
    if (run.code === 4) return { ok: false, error: 'attempt_already_staged' };
    throw new AdapterFailure('stage', run);
  };
}

/** Adapter `scan` like ScanFn: the typed lines of a snapshot in NDJSON. Above the orders limits launches ScanTooLarge. */
export function pythonScan(options: AdapterOptions = {}): ScanFn {
  return async request => {
    // The legitimate exit fits in maxBytes more slack; above that the dispatcher kills the subprocess and treats as too big.
    const run = await runAdapter('scan', request, { maxOutputBytes: request.maxBytes + 64 * 1024, ...options });
    if (run.code === 5) return null;
    if (run.code === TOO_LARGE) throw new ScanTooLarge();
    if (run.code !== 0) throw new AdapterFailure('scan', run);
    return run.stdout;
  };
}

/**
 * *`scan` in flow and compact (only values): the adapter writes at the pace where the dispatcher reads, so neither Python nor Node saves the entire table. The output code only
 * comes to the end: the reading that fails after pieces already delivered throws, and whoever received them discards.
 */
export function pythonScanStream(options: AdapterOptions = {}): ScanStreamFn {
  return async function* (request) {
    const child = spawnAdapter('scan', { ...request, compact: true }, options);
    const exited = new Promise<AdapterRun>(resolve => {
      child.on('close', (code, signal) => resolve({ code, signal, stdout: Buffer.alloc(0) }));
      child.on('error', () => resolve({ code: null, stdout: Buffer.alloc(0) }));
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? 120_000);
    // The adapter error response ({"error":...}) exits by the same output: the first byte separates (data line starts with bracket).
    let failed = false;
    try {
      let first = true;
      for await (const chunk of child.stdout) {
        if (first) { first = false; failed = (chunk as Buffer)[0] !== 0x5b; }
        if (!failed) yield chunk as Buffer;
      }
      const run = await exited;
      if (run.code === 5) throw new ScanNotFound();
      if (run.code === TOO_LARGE) throw new ScanTooLarge();
      if (run.code !== 0 || failed) throw new AdapterFailure('scan', run);
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  };
}

/**
 * *`rows` adapter (DAT-38): normalizes Parquet that a ENVIOU person on the compact lines that the sandbox intake function reads. Wheel here, outside the
 * sandbox (PyArrow), with the footer limits and the adapter memory limit. Unreadable or uncertified file (6) and above the limits (7) are
 * deterministic file refusals; any other code is infrastructure.
 */
export function pythonParquetRows(options: AdapterOptions = {}): ParquetRowsFn {
  return async (bytes, limits) => {
    const run = await runAdapter('rows', { parquet: bytes.toString('base64'), maxRows: limits.maxRows, maxBytes: limits.maxBytes }, { maxOutputBytes: limits.maxBytes + 64 * 1024, ...options });
    if (run.code === 6) throw new FileRefused('invalid');
    if (run.code === TOO_LARGE) throw new FileRefused('too_large');
    if (run.code !== 0) throw new AdapterFailure('normalizador de Parquet', run);
    return run.stdout;
  };
}
