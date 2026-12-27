// Snapshot Publisher: the border between the logical catalogue (PostgreSQL) and the physical catalogue (Iceberg/Polaris).
// DAT-33 implements this real interface; here only the contract and a fake for testing (see testing.ts).
//
// Contract, in a few lines:
//  - `publish` is the PHYSICAL COMPARE-AND-SWAP: advances the pointer from the `expectedSnapshotId` table to `newSnapshotId`
//    (in Iceberg REST, the assert-ref-snapshot-id requirement followed by the `main` ref update).
//  - If the physical pointer is not `expectedSnapshotId`, it launches `PublishConflict` (with current snapshot, if known).
//  - It's IDEMPOTENTE: if the physical pointer is already `newSnapshotId` with the same `metadataDigest`, it returns without changing anything
//    (`alreadyPublished: true`). Without this, a lost response between the publication and the COMMIT of the database would stop the retry.
//  - Unavailability, time out or response that the publisher cannot guarantee: launches `PublisherUnavailable`.
//    The catalog undoes the transaction and nothing is registered as commit.
//  - You need to have your own time limit: it's called with the dataset line locked in the database.
// The catalog calls `publish` last, after validating everything that can be validated in the database, immediately before COMMIT.
import type { ResourceRef } from '@datacube/contracts-ts';

export interface PublishRequest {
  operation?: 'append' | 'replace_snapshot';
  /** The dataset (soft catalog asset) within the scope of the session's tenant and workspace. */
  dataset: ResourceRef;
  expectedSnapshotId: string | null;
  newSnapshotId: string;
  /** Table metadata digest in the new snapshot (what the engine recorded and the physical catalog will point out). */
  metadataDigest: string;
  runId: string;
  attemptId: string;
  fencingToken: number;
}

export interface PublishResult {
  snapshotId: string;
  metadataDigest: string;
  /** true when the physical catalog was already in `newSnapshotId` with the same digest (safe repeat). */
  alreadyPublished: boolean;
}

export interface SnapshotPublisher {
  publish(request: PublishRequest): Promise<PublishResult>;
}

/** The physical pointer was not in `expectedSnapshotId`: another commit passed ahead (or catalogues diverged). */
export class PublishConflict extends Error {
  readonly currentSnapshotId: string | null;
  constructor(currentSnapshotId: string | null) {
    super('snapshot conflict in physical catalog');
    this.name = 'PublishConflict';
    this.currentSnapshotId = currentSnapshotId;
  }
}

export class PublisherUnavailable extends Error {
  constructor(message = 'Physical catalog unavailable', options?: ErrorOptions) {
    super(message, options);
    this.name = 'PublisherUnavailable';
  }
}
