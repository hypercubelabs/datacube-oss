// PRODUCTION snapshot reader for dataset projection -> objects of ontology (DAT-39): implements the `SnapshotReader` port of the ontology package over the `scan` of the Python
// adapter of Iceberg (PyIceberg and PyArrow, lock wheels with hash), The same one that already reads the run tickets.
//
// Why the adapter and not DuckDB: the DuckDB of SQL engine runs without external access (without httpfs, without network, without file) and only sees what the server has already filtered; it never reads the
// Lake. Who reads Parquet from Iceberg with the Polaris credentials is platform code of trust, and that code is the adapter. The projection is platform code,
// without policy (it publishes the lines under the TIPO policy of object, and the object exposes is authorized consultation of ontology): all columns, all lines.
//
// The reading is in flow: the adapter writes a line NDJSON per data line (each vector of TypedValue in the order of the columns of the schema) and this reader delivers them in batches,
// without joining the entire snapshot in memory (the dispatcher has few MiB). The adapter output code only arrives at the end: failure after lots already delivered makes the reading launch, and
// the projection (a subtransaction) undoes everything that it did with them. Python memory and time limit as on the rest of the bridge (python-adapter.ts).
import { StringDecoder } from 'node:string_decoder';
import { ProjectionError, maxProjectedRows } from '../../../platform/ontology/src/index.ts';
import type { SnapshotReader, SnapshotRowsRequest } from '../../../platform/ontology/src/index.ts';
import type { TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import { TOO_LARGE, spawnAdapter } from './python-adapter.ts';
import type { AdapterOptions } from './python-adapter.ts';

export interface SnapshotReaderOptions extends AdapterOptions {
  /** Lines per batch delivered to the projection. Standard 500. */
  batchRows?: number;
  /** Teto of lines read (the adapter to above it). Standard `maxProjectedRows` + 1: above that the projection itself already refuses (`too_large`). */
  maxRows?: number;
  /** NDJSON byte limit read. 1 GiB pattern: only passes in flow, and 500 thousand lines of 10 columns are already close to 250 MiB. */
  maxBytes?: number;
}

/** The snapshot no longer exists in the physical catalogue (the adapter came out with 5): passing failure or inconsistency, not bad given; the projection backs and tries again. */
export class SnapshotMissing extends Error {
  constructor() {
    super('snapshot missing in physical catalog');
    this.name = 'SnapshotMissing';
  }
}

export function createPythonSnapshotReader(options: SnapshotReaderOptions = {}): SnapshotReader {
  const batchRows = options.batchRows ?? 500;
  const maxRows = options.maxRows ?? maxProjectedRows + 1;
  const maxBytes = options.maxBytes ?? 1024 ** 3;
  // The time also counts what the projection takes to record each batch in the database: with 500 thousand lines are minutes.
  const timeoutMs = options.timeoutMs ?? 1_800_000;
  return {
    async *read(request: SnapshotRowsRequest): AsyncIterable<TypedValue[][]> {
      const schema = request.columns ? { ...request.schema, columns: request.columns.map(name => request.schema.columns.find(column => column.name === name)!) } : request.schema;
      const child = spawnAdapter('scan', { dataset: request.dataset, schema, snapshotId: request.snapshot.snapshotId, maxRows, maxBytes }, options);
      const exited = new Promise<number | null>(resolve => child.on('close', code => resolve(code)));
      child.on('error', () => {});
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      const decoder = new StringDecoder('utf8');
      let pending = '';
      let batch: TypedValue[][] = [];
      let errorPayload = false;
      // A data line is a vector; any other JSON on output is the adapter error response (e.g. {"error":"snapshot_not_found"}) and is worth the output code.
      const take = (line: string): void => {
        if (line.length === 0) return;
        const parsed: unknown = JSON.parse(line);
        if (Array.isArray(parsed)) batch.push(parsed as TypedValue[]);
        else errorPayload = true;
      };
      try {
        for await (const chunk of child.stdout) {
          pending += decoder.write(chunk as Buffer);
          for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
            take(pending.slice(0, end));
            pending = pending.slice(end + 1);
            if (batch.length >= batchRows) {
              const full = batch;
              batch = [];
              yield full;
            }
          }
        }
        pending += decoder.end();
        if (pending.length > 0) throw new Error('out of the truncated adapter');
        const code = await exited;
        if (code === 5) throw new SnapshotMissing();
        if (code === TOO_LARGE) throw new ProjectionError('too_large');
        if (code !== 0) throw new Error(`Iceberg scan failed (${code} code)`);
        if (errorPayload) throw new Error('Iceberg scan returned an error response with code 0');
        if (batch.length > 0) yield batch;
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    },
  };
}
