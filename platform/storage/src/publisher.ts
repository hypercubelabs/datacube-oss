// Photo poster on Polaris (Iceberg REST): the actual implementation of DAT-32 SnapshotPublisher.
//
// `publish` is the physical compare-and-swap. The engine has already recorded data, manifests and manifests from an attempt and left the
// descriptor (descriptor.ts) next to it; here the snapshot enters the table and the ref `main` advances into a SINGLE so-called atomic:
//     Requirements: assert-table-uuid, assert-ref-snapshot-id(main = base) [+ evolving assert-current-schema-id]
//     updates: [add-schema, set-current-schema,] add-snapshot, set-snapshot-ref(main)
// If the `main` pointer is not the expected base, the Polaris refuses (409) and nothing changes. Two writers with the same base: one wins,
// the other gets PublishConflict, and whoever loses prepares again about the new snapshot.
//
// ID mapping (naming.ts): the catalog logical id (`newSnapshotId`) becomes the physical id as a deterministic rule and is recorded
// in the snapshot summary (`datacube.snapshot-id`), along with the descriptor digest (`datacube.metadata-digest`).
//
// Lost commit answer: the publisher does not know if Polaris has recorded. He reads the table: if `main` is already the new snapshot, with
// digest and logical id in the abstract and exactly a snapshot with this logical id, returns `alreadyPublished: true`; if `main` is still
// the basis, the commit did not happen and repeats (CAS prevents double application); if `main` is something else, PublishConflict.
// Unavailability, time-out, descriptor or file that does not check: PublisherUnavailable (the catalog undoes the transaction).
import { PublishConflict, PublisherUnavailable } from '@datacube/catalog';
import type { PublishRequest, PublishResult, SnapshotPublisher } from '@datacube/catalog';
import { DescriptorError, parseDescriptor, verifyDescriptor } from './descriptor.ts';
import type { StageDescriptor } from './descriptor.ts';
import { icebergInteger, PolarisError } from './iceberg.ts';
import type { LoadedTable, PolarisClient, RestObject } from './iceberg.ts';
import { ByteBudget } from './budget.ts';
import { attemptPaths, icebergSnapshotId, keyOfLocation, summaryKeys, tableIdentifier, tableKeyOf } from './naming.ts';
import type { TableIdentifier } from './naming.ts';
import { S3Error } from './s3.ts';
import type { S3Client } from './s3.ts';
import { sha256Hex } from './sigv4.ts';

export interface PolarisPublisherOptions {
  polaris: PolarisClient;
  s3: S3Client;
  /**
   * * Total limit of a `publish`, in ms. The dataset line is locked and the database transaction stopped: the pool closes idle transaction in
   * 30 s (db/src/tenant.ts), so the budget is lower BEM. Standard 15 000. What's left of him is the limit of each call to S3 and Polaris.
   */
  timeoutMs?: number;
  /** How many times do you send commit when the result gets unknown. Default 3. */
  commitAttempts?: number;
  /**
   * * `sha256` reloads each file and checks hash (up to `verifyLimitBytes` per file; above that only size); `size` only checks size.
   * Standard sha256.
   */
  verify?: 'sha256' | 'size';
  /** Largest file reread to hash. Default and maximum: `verifyBudgetBytes` (a file that does not fit in the limit is never read). */
  verifyLimitBytes?: number;
  /**
   * * Teto, bytes, than simultaneous rereadings keep in memory to the same TEMPO (each guard the entire file, and the fetch reaches ~2x while
   * mounting). The API runs with mem_limit 384m. Standard 32 MiB.
   */
  verifyBudgetBytes?: number;
  now?: () => number;
}

/** Files checked at the same time (the memory is limited to the part by the byte limit in flight). */
const fileConcurrency = 8;
export const defaultVerifyBudgetBytes = 32 * 1024 * 1024;

const unavailable = (message: string, cause?: unknown): PublisherUnavailable => new PublisherUnavailable(message, cause === undefined ? undefined : { cause });

export class PolarisSnapshotPublisher implements SnapshotPublisher {
  private readonly polaris: PolarisClient;
  private readonly s3: S3Client;
  private readonly timeoutMs: number;
  private readonly commitAttempts: number;
  private readonly verify: 'sha256' | 'size';
  private readonly verifyLimitBytes: number;
  private readonly budget: ByteBudget;
  private readonly now: () => number;

  constructor(options: PolarisPublisherOptions) {
    this.polaris = options.polaris;
    this.s3 = options.s3;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.commitAttempts = options.commitAttempts ?? 3;
    this.verify = options.verify ?? 'sha256';
    this.budget = new ByteBudget(options.verifyBudgetBytes ?? defaultVerifyBudgetBytes);
    this.verifyLimitBytes = Math.min(options.verifyLimitBytes ?? this.budget.limit, this.budget.limit);
    this.now = options.now ?? (() => Date.now());
    if (!Number.isInteger(this.commitAttempts) || this.commitAttempts < 1 || this.commitAttempts > 10) throw new RangeError('commitAttempts out of 1..10');
  }

  async publish(request: PublishRequest): Promise<PublishResult> {
    const deadline = this.now() + this.timeoutMs;
    const guard = (): void => {
      if (this.now() > deadline) throw unavailable('tempo esgotado ao publicar o snapshot');
    };
    const identifier = tableIdentifier(request.dataset);
    const physicalNew = icebergSnapshotId(request.newSnapshotId);
    const physicalBase = request.expectedSnapshotId === null ? null : icebergSnapshotId(request.expectedSnapshotId);
    const published = (alreadyPublished: boolean): PublishResult => ({ snapshotId: request.newSnapshotId, metadataDigest: request.metadataDigest, alreadyPublished });

    let table = await this.load(identifier, deadline);
    if (this.isPublished(table, request, physicalNew)) return published(true);
    if (table.mainSnapshotId !== physicalBase) throw new PublishConflict(logicalOf(table, table.mainSnapshotId));

    guard();
    const descriptor = await this.stagedSnapshot(table, request, deadline, guard);
    const body = this.commitRequest(table, descriptor, request, physicalBase);

    for (let attempt = 1; attempt <= this.commitAttempts; attempt += 1) {
      guard();
      let outcome;
      try {
        outcome = await this.polaris.commit(identifier, body, { deadline });
      } catch (error) {
        throw unavailable('The physical catalog rejected the commit', error);
      }
      if (outcome.outcome === 'committed') {
        if (outcome.table.mainSnapshotId !== physicalNew) throw unavailable('The commit response does not identify the new snapshot');
        return published(false);
      }
      // Unknown conflict or result: whoever says what happened is the pointer, read again.
      guard();
      table = await this.load(identifier, deadline);
      if (this.isPublished(table, request, physicalNew)) return published(true);
      if (table.mainSnapshotId !== physicalBase || outcome.outcome === 'conflict') throw new PublishConflict(logicalOf(table, table.mainSnapshotId));
    }
    throw unavailable('Could not confirm the commit outcome');
  }

  private async load(identifier: TableIdentifier, deadline: number): Promise<LoadedTable> {
    try {
      const table = await this.polaris.loadTable(identifier, { deadline });
      if (!table) throw unavailable('Dataset table missing from the physical catalog');
      return table;
    } catch (error) {
      if (error instanceof PublisherUnavailable) throw error;
      throw unavailable(error instanceof PolarisError ? 'Physical catalog unavailable' : 'falha ao ler a tabela', error);
    }
  }

  /**
   * * Is the pointer already in the new snapshot? Only worth with the same logical id and digest in the summary and with a snapshot with
   * this logical id in the table. Even physical id with another digest is conflict (the catalogs diverged), never "ever published".
   */
  private isPublished(table: LoadedTable, request: PublishRequest, physicalNew: string): boolean {
    if (table.mainSnapshotId !== physicalNew) return false;
    const snapshot = table.snapshots.find(candidate => candidate.id === physicalNew);
    // Logical id, digest, run and attempt of the abstract: the same physical id with any different is another commit (or collision), never "ever published".
    if (
      !snapshot ||
      snapshot.summary[summaryKeys.snapshotId] !== request.newSnapshotId ||
      snapshot.summary[summaryKeys.metadataDigest] !== request.metadataDigest ||
      snapshot.summary[summaryKeys.runId] !== request.runId ||
      snapshot.summary[summaryKeys.attemptId] !== request.attemptId ||
      (snapshot.summary['datacube.operation'] ?? 'append') !== (request.operation ?? 'append')
    ) {
      throw new PublishConflict(logicalOf(table, physicalNew));
    }
    if (table.snapshots.filter(candidate => candidate.summary[summaryKeys.snapshotId] === request.newSnapshotId).length !== 1) throw unavailable('Multiple snapshots have the same logical ID');
    return true;
  }

  /** Reads the descriptor of the attempt, confere-o with the request and table and checks the recorded files (size and generally hash). */
  private async stagedSnapshot(table: LoadedTable, request: PublishRequest, deadline: number, guard: () => void): Promise<StageDescriptor> {
    const bucket = this.s3.bucket;
    try {
      // Require the directory derived from the dataset. Polaris cannot override the source path for dataset files.
      const tableKey = tableKeyOf(table.location, bucket, request.dataset);
      const bytes = await this.s3.getObject(attemptPaths(tableKey, request.runId, request.attemptId).descriptor, { deadline });
      const descriptor = parseDescriptor(bytes);
      if ((descriptor.content.snapshot.summary['datacube.operation'] ?? 'append') !== (request.operation ?? 'append')) throw new DescriptorError('Physical operation does not match the authorized output');
      verifyDescriptor(descriptor, {
        dataset: request.dataset,
        runId: request.runId,
        attemptId: request.attemptId,
        newSnapshotId: request.newSnapshotId,
        expectedSnapshotId: request.expectedSnapshotId,
        metadataDigest: request.metadataDigest,
        bucket,
        table: { uuid: table.uuid, location: table.location },
      });
      // In small lots and with the deadline given before each lot (and as the limit of each call): no loop goes from the budget.
      const files = descriptor.content.files;
      for (let start = 0; start < files.length; start += fileConcurrency) {
        guard();
        await Promise.all(files.slice(start, start + fileConcurrency).map(async file => {
          const key = keyOfLocation(file.path, bucket);
          const head = await this.s3.headObject(key, { deadline });
          if (!head || head.size !== file.size) throw new DescriptorError('arquivo ausente ou com tamanho diferente do preparado');
          // Above the limit only size is checked (read everything would burst the time frame and memory): documented in README.
          if (this.verify !== 'sha256' || file.size > this.verifyLimitBytes) return;
          // The bytes in flight of all the read-throughs together never go beyond the limit: those who cannot fit wait for another to finish.
          const release = await this.budget.acquire(file.size);
          try {
            guard();
            if (sha256Hex(await this.s3.getObject(key, { deadline })) !== file.sha256) throw new DescriptorError('hash de arquivo diferente do preparado');
          } finally {
            release();
          }
        }));
      }
      return descriptor;
    } catch (error) {
      if (error instanceof DescriptorError) throw unavailable(error.message, error);
      if (error instanceof RangeError) throw unavailable('The table location does not match the dataset', error);
      if (error instanceof S3Error) throw unavailable(error.code === 'NoSuchKey' ? 'snapshot não preparado para este attempt' : 'armazenamento de objetos indisponível', error);
      throw error;
    }
  }

  private commitRequest(table: LoadedTable, descriptor: StageDescriptor, request: PublishRequest, physicalBase: string | null): { requirements: RestObject[]; updates: RestObject[] } {
    const { snapshot, schemaUpdate } = descriptor.content;
    const requirements: RestObject[] = [
      { type: 'assert-table-uuid', uuid: table.uuid },
      { type: 'assert-ref-snapshot-id', ref: 'main', 'snapshot-id': physicalBase === null ? null : icebergInteger(physicalBase) },
    ];
    const updates: RestObject[] = [];
    if (schemaUpdate) {
      requirements.push({ type: 'assert-current-schema-id', 'current-schema-id': table.currentSchemaId });
      updates.push({ action: 'add-schema', schema: schemaUpdate.schema, 'last-column-id': schemaUpdate.lastColumnId });
      // -1 = the schema added in this same request (the server assigns id; PyIceberg sends the same thing).
      updates.push({ action: 'set-current-schema', 'schema-id': -1 });
    }
    // The summary takes the digest (which could not be within what it summarizes) and the commit's fencing token, for audit.
    const summary = { ...snapshot.summary, [summaryKeys.metadataDigest]: request.metadataDigest, 'datacube.fencing-token': String(request.fencingToken) };
    updates.push({
      action: 'add-snapshot',
      snapshot: {
        'snapshot-id': icebergInteger(snapshot.id),
        ...(snapshot.parentId === null ? {} : { 'parent-snapshot-id': icebergInteger(snapshot.parentId) }),
        'sequence-number': snapshot.sequenceNumber,
        'timestamp-ms': snapshot.timestampMs,
        'manifest-list': snapshot.manifestList,
        summary,
        'schema-id': snapshot.schemaId,
      },
    });
    updates.push({ action: 'set-snapshot-ref', 'ref-name': 'main', type: 'branch', 'snapshot-id': icebergInteger(snapshot.id) });
    return { requirements, updates };
  }
}

/** Physical snapshot logic Id: the recorded in the abstract, or physical id itself (snapshot that Datacube did not create). */
function logicalOf(table: LoadedTable, physicalId: string | null): string | null {
  if (physicalId === null) return null;
  return table.snapshots.find(snapshot => snapshot.id === physicalId)?.summary[summaryKeys.snapshotId] ?? physicalId;
}
