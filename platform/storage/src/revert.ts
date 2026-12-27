// Undo what an attempt has published in the PHYSICAL catalog without the logical catalogue having registered (DAT-36).
//
// It happens when the process dies after the physical compare-and-swap and before the database COMMIT and the logical record, then it can no longer be done (the writing
// policy has been revoked, run has been cancelled). The `main` pointer was a snapshot ahead: any following writer would fail forever at the base (`stage`
// Checks that `main` is the expected snapshot). The output is NOT to adopt the orphan (this would circumvent the revocation): it is to return the `main` to his parent.
//
// A single commit, atomic: requirements `assert-table-uuid` and `assert-ref-snapshot-id` (`main` is still the orphan; If someone has advanced, Polaris refuses and nothing changes), then
// `set-snapshot-ref` from `main` to the parent (or `remove-snapshot-ref`, if the orphan was the first snapshot) and `remove-snapshots` from the orphan. Without the snapshot in the
// table, gateway can delete the try files (`discardAttempt` refuses while table still lists a snapshot of it).
import { PublishConflict, PublisherUnavailable } from '@datacube/catalog';
import type { ResourceRef } from '@datacube/contracts-ts';
import { icebergInteger, PolarisError } from './iceberg.ts';
import type { LoadedTable, PolarisClient, RestObject } from './iceberg.ts';
import { summaryKeys, tableIdentifier } from './naming.ts';

export interface RevertedSnapshot {
  /** Logical snapshot id that was undone. */
  snapshotId: string;
  /** Logical (or physical, if Datacube did not create it) Id of the snapshot to which `main` returned; null = the table was back without snapshot. */
  parentSnapshotId: string | null;
}

const logicalOf = (table: LoadedTable, physicalId: string | null): string | null =>
  physicalId === null ? null : table.snapshots.find(snapshot => snapshot.id === physicalId)?.summary[summaryKeys.snapshotId] ?? physicalId;

/**
 * * Undoes the snapshot that `runId`/`attemptId` has published. Returns null if the attempt has no snapshot in the table (nothing to undo, also in repetition).
 * Launch `PublishConflict` if `main` is no longer the orphan (someone has advanced, or the orphan is not the pointer: inconsistency to investigate, never moves blind)
 * and `PublisherUnavailable` if the physical catalogue does not respond reliably.
 */
export async function revertAttemptSnapshot(polaris: PolarisClient, dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>, runId: string, attemptId: string, options: { deadline?: number } = {}): Promise<RevertedSnapshot | null> {
  const identifier = tableIdentifier(dataset);
  const load = async (): Promise<LoadedTable | null> => {
    try {
      return await polaris.loadTable(identifier, options);
    } catch (error) {
      throw error instanceof PolarisError ? new PublisherUnavailable('Physical catalog unavailable', { cause: error }) : error;
    }
  };
  const table = await load();
  if (!table) return null;
  const mine = table.snapshots.filter(snapshot => snapshot.summary[summaryKeys.runId] === runId && snapshot.summary[summaryKeys.attemptId] === attemptId);
  if (mine.length === 0) return null;
  if (mine.length > 1) throw new RangeError('more than one snapshot of the same attempt in the physical catalog');
  const orphan = mine[0]!;
  // The orphan must be the current pointer. If he is not, `main` walked after him (or was never in him): to forcibly undo the work of another writer.
  if (table.mainSnapshotId !== orphan.id) throw new PublishConflict(logicalOf(table, table.mainSnapshotId));
  const restore: RestObject = orphan.parentId === null
    ? { action: 'remove-snapshot-ref', 'ref-name': 'main' }
    : { action: 'set-snapshot-ref', 'ref-name': 'main', type: 'branch', 'snapshot-id': icebergInteger(orphan.parentId) };
  const body = {
    requirements: [
      { type: 'assert-table-uuid', uuid: table.uuid },
      { type: 'assert-ref-snapshot-id', ref: 'main', 'snapshot-id': icebergInteger(orphan.id) },
    ] as RestObject[],
    updates: [restore, { action: 'remove-snapshots', 'snapshot-ids': [icebergInteger(orphan.id)] }] as RestObject[],
  };
  const outcome = await polaris.commit(identifier, body, options).catch((error: unknown) => {
    throw error instanceof PolarisError ? new PublisherUnavailable('The physical catalog refused to roll back the snapshot', { cause: error }) : error;
  });
  const result: RevertedSnapshot = { snapshotId: orphan.summary[summaryKeys.snapshotId] ?? orphan.id, parentSnapshotId: logicalOf(table, orphan.parentId) };
  if (outcome.outcome === 'committed') return result;
  // Unknown conflict or response: whoever says what happened is the table, read again.
  const after = await load();
  if (!after || !after.snapshots.some(snapshot => snapshot.id === orphan.id)) return result;
  if (outcome.outcome === 'conflict') throw new PublishConflict(logicalOf(after, after.mainSnapshotId));
  throw new PublisherUnavailable('Could not confirm the snapshot rollback in the physical catalog');
}
