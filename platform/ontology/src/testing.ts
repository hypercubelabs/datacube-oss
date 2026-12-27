// Test support (not part of the production API): memory snapshot reader and the `dataset.snapshot_committed` event as the run commit saves
// it on the outbox (runs/src/publication.ts), to exercise the projection without Iceberg.
import type { TenantSession } from '@datacube/db';
import type { CommitReceipt, TypedValue } from '@datacube/contracts-ts';
import type { SnapshotReader, SnapshotRowsRequest } from './runtime.ts';

const keyOf = (request: { tenantId: string; workspaceId: string; dataset: { id: string }; snapshot: { snapshotId: string } }): string => `${request.tenantId}/${request.workspaceId}/${request.dataset.id}/${request.snapshot.snapshotId}`;

export class MemorySnapshotReader implements SnapshotReader {
  /** Readings requested, in order. */
  readonly reads: SnapshotRowsRequest[] = [];
  private readonly data = new Map<string, TypedValue[][]>();
  private failures: Error[] = [];
  /** Lines per batch delivered (to exercise the projection in lots). */
  batch = 300;

  seed(scope: { tenantId: string; workspaceId: string }, datasetId: string, snapshotId: string, rows: TypedValue[][]): void {
    this.data.set(keyOf({ ...scope, dataset: { id: datasetId }, snapshot: { snapshotId } }), rows.map(row => [...row]));
  }

  /** The next reading launches this error (once). */
  failNext(error: Error): void {
    this.failures.push(error);
  }

  async *read(request: SnapshotRowsRequest): AsyncIterable<TypedValue[][]> {
    this.reads.push(request);
    const failure = this.failures.shift();
    if (failure) throw failure;
    const rows = this.data.get(keyOf(request));
    if (!rows) throw new Error(`snapshot without data in the test reader: ${keyOf(request)}`);
    const positions = request.columns?.map(name => request.schema.columns.findIndex(column => column.name === name));
    for (let at = 0; at < rows.length; at += this.batch) yield rows.slice(at, at + this.batch).map(row => positions ? positions.map(position => row[position]!) : row);
  }
}

/** Saves the event that a run commit saves (even run publisher format) in the output box. Returns event_id. */
export async function emitSnapshotCommitted(session: TenantSession, input: { workspaceId: string; receipt: CommitReceipt; requestId?: string }): Promise<string> {
  const [output] = input.receipt.outputs;
  const version = Number(/^v(\d+)$/.exec(output!.resource.version)?.[1] ?? 1);
  const cause = input.requestId ?? 'test-commit';
  const { rows } = await session.query<{ event_id: string }>(
    `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
     VALUES ($1, $2, $3, $4, 'dataset.snapshot_committed', $5, $5, $6::jsonb) RETURNING event_id`,
    [session.tenantId, input.workspaceId, output!.resource.id, version, cause, JSON.stringify({ resource: output!.resource, change: 'state_changed', digest: output!.digest, snapshotId: output!.snapshotId, runId: input.receipt.runId, receiptId: input.receipt.id })],
  );
  return rows[0]!.event_id;
}
