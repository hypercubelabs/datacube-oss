// Storage Gateway: staging by run/attempt with verified checksum, materialized results and discard than an attempt
// recorded and did not publish. Only trust code calls these functions (the run service, the publisher): nothing here
// decides user access; this is policy (credentials.ts and reader.ts).
//
// Everything that enters is checked by SHA-256: the caller announces hash, the gateway recalculates before recording, the S3
// checks the Content-MD5 and hash signed, and after recording the gateway reads the object back through the metadata (HEAD) to confirm
// size and hash. Object that does not check is deleted and operation fails: nothing partial stays in the staging.
import { parseDescriptor,verifyDescriptor } from './descriptor.ts';
import { Refusal } from '@datacube/contracts-ts';
import type { ResourceRef } from '@datacube/contracts-ts';
import type { PolarisClient } from './iceberg.ts';
import { attemptPaths, resultKey, stagingPrefix, summaryKeys, tableIdentifier, tableKeyOf } from './naming.ts';
import type { ResultHeader } from './reader.ts';
import { S3Error } from './s3.ts';
import type { PutResult, S3Client } from './s3.ts';
import { sha256Hex } from './sigv4.ts';

export interface StagedObject {
  key: string;
  size: number;
  sha256: string;
}

export interface AttemptScope {
  tenantId: string;
  workspaceId: string;
  runId: string;
  attemptId: string;
}

/** Recorded object does not match what was announced or what the storage kept. */
export class IntegrityError extends Error {
  constructor(reason: string) {
    super(`Storage integrity: ${reason}`);
    this.name = 'IntegrityError';
  }
}

const objectName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const sha256Pattern = /^[a-f0-9]{64}$/;

export class StorageGateway {
  private readonly s3: S3Client;
  private readonly polaris: PolarisClient;

  constructor(options: { s3: S3Client; polaris: PolarisClient }) {
    this.s3 = options.s3;
    this.polaris = options.polaris;
  }

  /**
   * * Save `bytes` to `staging/<tenant>/<workspace>/<run>/<attempt>/<name>` if the announced SHA-256 is content. After recording reloads
   * the object and recalculates hash (`deep`, default): it does not depend on the storage returning the metadata back.
   */
  async putStaged(scope: AttemptScope, name: string, bytes: Uint8Array, expectedSha256: string, options: { deep?: boolean } = {}): Promise<StagedObject> {
    if (!objectName.test(name)) throw new RangeError('invalid object name');
    if (!sha256Pattern.test(expectedSha256)) throw new RangeError('invalid sha256');
    // Before recording: the announced hash needs to be the content received.
    if (sha256Hex(bytes) !== expectedSha256) throw new Refusal(400, 'invalid_schema', [{ field: 'checksum', reason: 'invalid' }]);
    const key = `${stagingPrefix(scope.tenantId, scope.workspaceId, scope.runId, scope.attemptId)}${name}`;
    const put = await this.s3.putObject(key, bytes, { metadata: { 'dc-run': scope.runId.slice(0, 64).replace(/[^A-Za-z0-9._-]/g, '_') } });
    const staged: StagedObject = { key, size: put.size, sha256: put.sha256 };
    try {
      await this.verifyStaged([staged], { deep: options.deep ?? true });
    } catch (error) {
      // Nothing partial in staging: the object that does not confer is removed.
      await this.s3.deleteObject(key).catch(() => {});
      throw error;
    }
    return staged;
  }

  /**
   * * Checks each object against what was announced: size and hash stored in the recording (`x-amz-meta-dc-sha256`) and,
   * with `deep`, the hash recalculated on the content read back (takes corruption at rest, not only in transit).
   */
  async verifyStaged(objects: StagedObject[], options: { deep?: boolean } = {}): Promise<void> {
    for (const object of objects) {
      const head = await this.s3.headObject(object.key);
      if (!head) throw new IntegrityError('objeto ausente');
      if (head.size !== object.size) throw new IntegrityError('tamanho diferente do anunciado');
      if (head.metadata['dc-sha256'] !== undefined && head.metadata['dc-sha256'] !== object.sha256) throw new IntegrityError('hash guardado diferente do anunciado');
      if (options.deep && sha256Hex(await this.s3.getObject(object.key)) !== object.sha256) throw new IntegrityError('Content does not match the description');
    }
  }

  /**
   * * The attempt staging objects, with the SHA-256 that the recording left in the metadata (empty when the object does not have it: the conference of those who
   * use refusal). There are few (at most 256 files of the attempt plus the manifest), then one HEAD per object suffices.
   */
  async listStaged(scope: AttemptScope): Promise<StagedObject[]> {
    const objects: StagedObject[] = [];
    for await (const listed of this.s3.listObjects(stagingPrefix(scope.tenantId, scope.workspaceId, scope.runId, scope.attemptId))) {
      const head = await this.s3.headObject(listed.key);
      if (head) objects.push({ key: listed.key, size: head.size, sha256: head.metadata['dc-sha256'] ?? '' });
    }
    return objects;
  }

  /** Delete everything the worker left in the attempt (after commit or quit). Returns as many objects. */
  async discardStaging(scope: AttemptScope): Promise<number> {
    return this.s3.deletePrefix(stagingPrefix(scope.tenantId, scope.workspaceId, scope.runId, scope.attemptId));
  }

  /**
   * * Deletes the files that an attempt has recorded in the table and not published (data, manifests and descriptor). Refuses if the table
   * has a snapshot of that run and attempt: what was published only comes out by retention and deletion of the dataset, never here.
   */
  /** Recovers stage already saved for retry after fall; does not change or delete files. */
  async readAttemptDescriptor(dataset: Pick<ResourceRef,'tenantId'|'workspaceId'|'id'>,runId:string,attemptId:string,snapshotId:string,expectedSnapshotId:string|null):Promise<string|null>{
    const table=await this.polaris.loadTable(tableIdentifier(dataset));if(!table)return null;
    const paths=attemptPaths(tableKeyOf(table.location,this.s3.bucket,dataset),runId,attemptId);
    const head=await this.s3.headObject(paths.descriptor);if(!head)return null;
    const descriptor=parseDescriptor(await this.s3.getObject(paths.descriptor,{maxBytes:4*1024*1024}));
    verifyDescriptor(descriptor,{dataset,runId,attemptId,newSnapshotId:snapshotId,expectedSnapshotId,metadataDigest:descriptor.digest,bucket:this.s3.bucket,table:{uuid:table.uuid,location:table.location}});
    return descriptor.digest;
  }

  async discardAttempt(dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>, runId: string, attemptId: string): Promise<{ deleted: number }> {
    const table = await this.polaris.loadTable(tableIdentifier(dataset));
    if (!table) return { deleted: 0 };
    if (table.snapshots.some(snapshot => snapshot.summary[summaryKeys.runId] === runId && snapshot.summary[summaryKeys.attemptId] === attemptId)) {
      throw new IntegrityError('Cannot discard an attempt that has published a snapshot');
    }
    const paths = attemptPaths(tableKeyOf(table.location, this.s3.bucket, dataset), runId, attemptId);
    return { deleted: (await this.s3.deletePrefix(paths.data)) + (await this.s3.deletePrefix(paths.metadata)) };
  }

  /** Saves the materialized result (head + NDJSON lines) to `results/...`, with the hash checked. */
  async putResult(tenantId: string, workspaceId: string, resultId: string, header: ResultHeader, rowsNdjson: Uint8Array): Promise<PutResult> {
    if (header.snapshot.resource.tenantId !== tenantId||header.snapshot.resource.kind!=='dataset'||header.run.tenantId!==tenantId||header.run.workspaceId!==workspaceId||header.run.kind!=='run') throw new Refusal(403, 'forbidden');
    const head = new TextEncoder().encode(`${JSON.stringify(header)}\n`);
    const body = new Uint8Array(head.length + rowsNdjson.length);
    body.set(head, 0);
    body.set(rowsNdjson, head.length);
    const key = resultKey(tenantId, workspaceId, resultId);
    const put = await this.s3.putObject(key, body, { contentType: 'application/x-ndjson' });
    const stored = await this.s3.headObject(key);
    if (!stored || stored.size !== body.length || stored.metadata['dc-sha256'] !== put.sha256) {
      await this.s3.deleteObject(key).catch(() => {});
      throw new IntegrityError('Stored result mismatch');
    }
    return put;
  }

  /** Deletes a materialized result that has already been read (the parts of a large input). Delete what does not exist is harmless. */
  async discardResult(tenantId: string, workspaceId: string, resultId: string): Promise<void> {
    await this.s3.deleteObject(resultKey(tenantId, workspaceId, resultId));
  }

  /** Legible staging object back (checked by hash). */
  async readStaged(object: StagedObject): Promise<Uint8Array> {
    let bytes: Uint8Array;
    try {
      bytes = await this.s3.getObject(object.key);
    } catch (error) {
      if (error instanceof S3Error && error.code === 'NoSuchKey') throw new IntegrityError('objeto ausente');
      throw error;
    }
    if (bytes.length !== object.size || sha256Hex(bytes) !== object.sha256) throw new IntegrityError('Content does not match the description');
    return bytes;
  }
}
