import { digest } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import type { SnapshotReader, SnapshotRowsRequest } from './runtime.ts';

const limits = { bytes: 32 * 1024 * 1024, rows: 100_000, cells: 500_000, entries: 8 };
type Usage = { bytes: number; rows: number; cells: number };
type Candidate = Usage & { batches: TypedValue[][][] };

/** Conservative logical size: UTF-16, slots, objects, arrays and their
 * keys. To the limit, before serializar/copiar; excessive depth only prevents admission.
 */
function logicalBytes(value: unknown, remaining: number, depth = 0): number {
  if (remaining < 0 || depth > 128) return Infinity;
  if (typeof value === 'string') return 32 + value.length * 2;
  if (value === null || typeof value !== 'object') return 16;
  let bytes = Array.isArray(value) ? 64 + value.length * 16 : 96;
  if (bytes > remaining) return Infinity;
  if (Array.isArray(value)) {
    for (const item of value) {
      bytes += logicalBytes(item, remaining - bytes, depth + 1);
      if (bytes > remaining) return Infinity;
    }
  } else {
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      bytes += 64 + key.length * 2;
      bytes += logicalBytes((value as Record<string, unknown>)[key], remaining - bytes, depth + 1);
      if (bytes > remaining) return Infinity;
    }
  }
  return bytes;
}

/** Exclusive to a settleRelations. Only saves checked physical batches, never
 * heads, policy, validation of relationships or derivative IDs.
 */
export class SnapshotReadMemo implements SnapshotReader {
  private readonly entries = new Map<string, Candidate>();
  private retained: Usage = { bytes: 0, rows: 0, cells: 0 };
  private candidate: Candidate | undefined;
  private active = false;
  private disposed = false;
  private readonly source: SnapshotReader;

  constructor(source: SnapshotReader) { this.source = source; }

  dispose(): void {
    this.disposed = true;
    this.entries.clear();
    this.candidate = undefined;
    this.retained = { bytes: 0, rows: 0, cells: 0 };
  }

  async *read(request: SnapshotRowsRequest): AsyncIterable<TypedValue[][]> {
    // No deduplication of promises or competing candidates. An overlapping reading
    // maintains the original physical flow and does not participate in the memo.
    if (this.disposed || this.active) {
      yield* this.source.read(request);
      return;
    }
    this.active = true;
    try {
      const requestBytes = logicalBytes(request, limits.bytes);
      if (requestBytes > limits.bytes) {
        yield* this.source.read(request);
        return;
      }
      const stableRequest = structuredClone(request);
      const key = digest(stableRequest); // includes all fields and order of columns
      const cached = this.entries.get(key);
      if (cached) {
        for (const batch of cached.batches) yield structuredClone(batch);
        return;
      }
      const entryBytes = requestBytes + 512; // external batch key, input and array
      if (this.entries.size < limits.entries && this.retained.bytes + entryBytes <= limits.bytes) {
        this.candidate = { bytes: entryBytes, rows: 0, cells: 0, batches: [] };
      }
      for await (const batch of this.source.read(stableRequest)) {
        const candidate = this.candidate;
        if (candidate) {
          let cells = 0;
          for (const row of batch) {
            cells += row.length;
            if (this.retained.cells + candidate.cells + cells > limits.cells) break;
          }
          const rows = batch.length;
          const bytes = this.retained.rows + candidate.rows + rows <= limits.rows
            && this.retained.cells + candidate.cells + cells <= limits.cells
            ? 16 + logicalBytes(batch, limits.bytes - this.retained.bytes - candidate.bytes - 16)
            : Infinity;
          if (this.retained.bytes + candidate.bytes + bytes > limits.bytes) {
            candidate.batches.length = 0;
            this.candidate = undefined; // over does not refuse or interrupt reading
          } else {
            candidate.bytes += bytes;
            candidate.rows += rows;
            candidate.cells += cells;
            // Before the yield: reader can reuse buffers and consumer can mutate.
            candidate.batches.push(structuredClone(batch));
          }
        }
        yield batch;
      }
      // Only reached after EOF NATURAL: storage checks integrity
      // after the last yield. return/throw consumer never gets here.
      if (this.candidate && !this.disposed) {
        this.entries.set(key, this.candidate);
        this.retained.bytes += this.candidate.bytes;
        this.retained.rows += this.candidate.rows;
        this.retained.cells += this.candidate.cells;
      }
    } finally {
      this.candidate = undefined;
      this.active = false;
    }
  }
}
