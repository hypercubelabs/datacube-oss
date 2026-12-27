// Prepares, in the fake S3, what Python engine leaves for the publisher: files of an attempt and the descriptor (stage.json).
import { createHash } from 'node:crypto';
import { digest } from '@datacube/contracts-ts';
import type { ResourceRef } from '@datacube/contracts-ts';
import type { StageContent, StageDescriptor } from '../../src/descriptor.ts';
import { attemptPaths, icebergSnapshotId, keyOfLocation, summaryKeys, tableIdentifier } from '../../src/naming.ts';
import type { FakeAws } from './fake-aws.ts';
import type { FakePolaris } from './fake-polaris.ts';

export const dataset = (id = 'sales', tenantId = 'tenant-a', workspaceId = 'ws'): ResourceRef => ({ tenantId, workspaceId, kind: 'dataset', id, version: 'v1' });

export interface StageInput {
  operation?: 'append' | 'replace_snapshot';
  dataset: ResourceRef;
  runId: string;
  attemptId: string;
  snapshotId: string;
  expectedSnapshotId: string | null;
  /** Data file contents (change hash). */
  data?: string;
  schemaUpdate?: StageContent['schemaUpdate'];
  /** Additional data files (name within data/runs/<run>/<attempt>/ and content). */
  extraFiles?: Array<{ name: string; bytes: Buffer }>;
}

/** Saves the files and descriptor of the attempt. Returns the SnapshotCommit descriptor and `metadataDigest`. */
export function stage(aws: FakeAws, polaris: FakePolaris, input: StageInput): StageDescriptor {
  const identifier = tableIdentifier(input.dataset);
  const table = polaris.table(identifier);
  const tableKey = keyOfLocation(table.location, aws.bucket);
  const paths = attemptPaths(tableKey, input.runId, input.attemptId);
  const data = Buffer.from(input.data ?? `linhas de ${input.snapshotId}`);
  const manifestList = Buffer.from(`lista de manifestos de ${input.snapshotId}`);
  const dataKey = `${paths.data}part-0.parquet`;
  const listKey = `${paths.metadata}snap-${input.snapshotId}.avro`;
  aws.put(dataKey, data);
  const extras = (input.extraFiles ?? []).map(extra => {
    const key = `${paths.data}${extra.name}`;
    aws.put(key, extra.bytes);
    return { path: `s3://${aws.bucket}/${key}`, size: extra.bytes.length, sha256: createHash('sha256').update(extra.bytes).digest('hex') };
  });
  aws.put(listKey, manifestList);
  const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
  const content: StageContent = {
    version: 1,
    dataset: { tenantId: input.dataset.tenantId, workspaceId: input.dataset.workspaceId, id: input.dataset.id },
    table: { namespace: identifier.namespace, name: identifier.name, uuid: table.uuid, location: table.location },
    runId: input.runId,
    attemptId: input.attemptId,
    snapshotId: input.snapshotId,
    expectedSnapshotId: input.expectedSnapshotId,
    snapshot: {
      id: icebergSnapshotId(input.snapshotId),
      parentId: input.expectedSnapshotId === null ? null : icebergSnapshotId(input.expectedSnapshotId),
      sequenceNumber: table.lastSequence + 1,
      timestampMs: 1_761_000_000_000,
      manifestList: `s3://${aws.bucket}/${listKey}`,
      summary: { operation: input.operation === 'replace_snapshot' ? 'overwrite' : 'append', ...(input.operation ? { 'datacube.operation': input.operation } : {}), [summaryKeys.snapshotId]: input.snapshotId, [summaryKeys.runId]: input.runId, [summaryKeys.attemptId]: input.attemptId, 'added-records': '3' },
      schemaId: 0,
    },
    schemaUpdate: input.schemaUpdate ?? null,
    files: [
      { path: `s3://${aws.bucket}/${dataKey}`, size: data.length, sha256: sha(data) },
      { path: `s3://${aws.bucket}/${listKey}`, size: manifestList.length, sha256: sha(manifestList) },
      ...extras,
    ],
  };
  const descriptor: StageDescriptor = { content, digest: digest(content) };
  aws.put(paths.descriptor, JSON.stringify(descriptor));
  return descriptor;
}
