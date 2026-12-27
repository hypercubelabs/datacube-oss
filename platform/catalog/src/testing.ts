// False test publisher (not part of the production API). Keeps in mind the physical pointer of each dataset and fulfills
// the contract of publisher.ts: Physical CAS, idempotent repetition, unavailability and injectable conflict.
import { PublishConflict, PublisherUnavailable } from './publisher.ts';
import type { PublishRequest, PublishResult, SnapshotPublisher } from './publisher.ts';

interface Pointer {
  snapshotId: string;
  metadataDigest: string;
}

const keyOf = (request: Pick<PublishRequest, 'dataset'>): string => `${request.dataset.tenantId}/${request.dataset.workspaceId}/${request.dataset.id}`;

export class FakeSnapshotPublisher implements SnapshotPublisher {
  /** Calls received, in order (including those refused). */
  readonly calls: PublishRequest[] = [];
  private readonly pointers = new Map<string, Pointer>();
  private failures: Error[] = [];

  /** Current physical pointer of the dataset (null = table without snapshot). */
  current(dataset: PublishRequest['dataset']): string | null {
    return this.pointers.get(keyOf({ dataset }))?.snapshotId ?? null;
  }

  /** Places the physical pointer without going through the catalog (simulates another writer or divergence). */
  seed(dataset: PublishRequest['dataset'], snapshotId: string, metadataDigest: string): void {
    this.pointers.set(keyOf({ dataset }), { snapshotId, metadataDigest });
  }

  /** The next call to `publish` releases this error (once). No argument: PublisherUnavailable. */
  failNext(error: Error = new PublisherUnavailable()): void {
    this.failures.push(error);
  }

  async publish(request: PublishRequest): Promise<PublishResult> {
    this.calls.push(request);
    const failure = this.failures.shift();
    if (failure) throw failure;
    const key = keyOf(request);
    const pointer = this.pointers.get(key);
    if (pointer && pointer.snapshotId === request.newSnapshotId && pointer.metadataDigest === request.metadataDigest) {
      return { snapshotId: pointer.snapshotId, metadataDigest: pointer.metadataDigest, alreadyPublished: true };
    }
    if ((pointer?.snapshotId ?? null) !== request.expectedSnapshotId) throw new PublishConflict(pointer?.snapshotId ?? null);
    this.pointers.set(key, { snapshotId: request.newSnapshotId, metadataDigest: request.metadataDigest });
    return { snapshotId: request.newSnapshotId, metadataDigest: request.metadataDigest, alreadyPublished: false };
  }
}
