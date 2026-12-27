// Description of the prepared snapshot (stage.json). The engine (adapters/engines/iceberg-publisher) records the data files,
// manifests and manifests list of an attempt within the table location and does NOT move the ref `main`: only describes, in this
// file, the snapshot that the publisher should add. The publisher (publisher.ts) checks everything and does the physical commit.
//
// The descriptor digest is `metadataDigest` of SnapshotCommit: SHA-256 of the canonical form (ordered keys, without spaces, same as
// contracts-ts) of the `content` field. The snapshot summary does NOT include `datacube.metadata-digest` here (the digest does not
// may be within what it summarizes; the publisher adds it to the summary at the time of publishing, and it is for him
// that a lost commit response is recognized later.
import { digest } from '@datacube/contracts-ts';
import type { ResourceRef } from '@datacube/contracts-ts';
import { attemptPaths, icebergSnapshotId, keyOfLocation, summaryKeys, tableIdentifier, tableKeyOf } from './naming.ts';

/** Maximum files from an attempt: the publisher checks each (HEAD and hash) within the deadline, with the dataset line locked in the database. */
export const maxStagedFiles = 256;

export interface StagedSnapshot {
  /** Physical id (integer in text). */
  id: string;
  parentId: string | null;
  sequenceNumber: number;
  timestampMs: number;
  manifestList: string;
  summary: Record<string, string>;
  schemaId: number;
}

export interface StagedFile {
  /** URI s3://bucket/chave. */
  path: string;
  size: number;
  /** SHA-256 in hexadecimal of the recorded content. */
  sha256: string;
}

export interface StageContent {
  version: 1;
  dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>;
  table: { namespace: string[]; name: string; uuid: string; location: string };
  runId: string;
  attemptId: string;
  /** Logical Ids (the ones of SnapshotCommit). */
  snapshotId: string;
  expectedSnapshotId: string | null;
  snapshot: StagedSnapshot;
  /** Schema evolution of the same commit (schema Iceberg in JSON REST), or null. */
  schemaUpdate: { schema: Record<string, unknown>; lastColumnId: number } | null;
  files: StagedFile[];
}

export interface StageDescriptor {
  content: StageContent;
  digest: string;
}

export class DescriptorError extends Error {
  constructor(reason: string) {
    super(`invalid snapshot descriptor: ${reason}`);
    this.name = 'DescriptorError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const physicalId = /^[1-9][0-9]{0,15}$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;

/** Read the descriptor and give FORMA (nothing else): fields, types and patterns. The consistency with the request is verifyDescriptor. */
export function parseDescriptor(bytes: Uint8Array): StageDescriptor {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new DescriptorError('Invalid JSON');
  }
  if (!isRecord(raw) || !isRecord(raw.content) || !isText(raw.digest, digestPattern)) throw new DescriptorError('faltam content e digest');
  const c = raw.content;
  const ds = c.dataset;
  const table = c.table;
  const snap = c.snapshot;
  if (c.version !== 1) throw new DescriptorError('Unknown version');
  if (!isRecord(ds) || !isText(ds.tenantId, idPattern) || !isText(ds.workspaceId, idPattern) || !isText(ds.id, idPattern)) throw new DescriptorError('dataset');
  if (!isRecord(table) || !Array.isArray(table.namespace) || table.namespace.length !== 1 || typeof table.namespace[0] !== 'string' || typeof table.name !== 'string' || typeof table.uuid !== 'string' || typeof table.location !== 'string') throw new DescriptorError('tabela');
  if (!isText(c.runId, idPattern) || !isText(c.attemptId, idPattern) || !isText(c.snapshotId, idPattern)) throw new DescriptorError('run, attempt ou snapshot');
  if (c.expectedSnapshotId !== null && !isText(c.expectedSnapshotId, idPattern)) throw new DescriptorError('expectedSnapshotId');
  if (!isRecord(snap) || !isText(snap.id, physicalId) || (snap.parentId !== null && !isText(snap.parentId, /^[1-9][0-9]{0,18}$/)) || !Number.isSafeInteger(snap.sequenceNumber) || !Number.isSafeInteger(snap.timestampMs) || typeof snap.manifestList !== 'string' || !Number.isSafeInteger(snap.schemaId) || !isRecord(snap.summary)) throw new DescriptorError('snapshot');
  for (const [name, value] of Object.entries(snap.summary)) if (typeof value !== 'string' || name.length > 128) throw new DescriptorError('resumo do snapshot');
  const update = c.schemaUpdate;
  if (update !== null && (!isRecord(update) || !isRecord(update.schema) || !Number.isSafeInteger(update.lastColumnId) || !Number.isSafeInteger(update.schema['schema-id']))) throw new DescriptorError('schemaUpdate');
  if (!Array.isArray(c.files) || c.files.length === 0 || c.files.length > maxStagedFiles) throw new DescriptorError('arquivos');
  for (const file of c.files) {
    if (!isRecord(file) || typeof file.path !== 'string' || !Number.isSafeInteger(file.size) || (file.size as number) < 0 || !isText(file.sha256, /^[a-f0-9]{64}$/)) throw new DescriptorError('arquivo');
  }
  return { content: c as unknown as StageContent, digest: raw.digest };
}

export interface DescriptorExpectation {
  dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>;
  runId: string;
  attemptId: string;
  newSnapshotId: string;
  expectedSnapshotId: string | null;
  metadataDigest: string;
  bucket: string;
  /** Table as the physical catalogue describes it now. */
  table: { uuid: string; location: string };
}

/**
 * * Consistency of the descriptor with the application for publication and the physical table. Launches DescriptorError in
 * the first deviation. Each conference closes a door: digest (adulted content or other commit), identity (other dataset, run or attempt),
 * ids (soft/physical mapping), base (snapshot-pai equal to expected) and paths (nothing outside the attempt area).
 */
export function verifyDescriptor(descriptor: StageDescriptor, expected: DescriptorExpectation): void {
  const c = descriptor.content;
  if (digest(c) !== descriptor.digest) throw new DescriptorError('Content digest mismatch');
  if (descriptor.digest !== expected.metadataDigest) throw new DescriptorError('digest diferente do metadataDigest do commit');
  if (c.dataset.tenantId !== expected.dataset.tenantId || c.dataset.workspaceId !== expected.dataset.workspaceId || c.dataset.id !== expected.dataset.id) throw new DescriptorError('dataset diferente do commit');
  if (c.runId !== expected.runId || c.attemptId !== expected.attemptId) throw new DescriptorError('run ou attempt diferente do commit');
  if (c.snapshotId !== expected.newSnapshotId || c.expectedSnapshotId !== expected.expectedSnapshotId) throw new DescriptorError('snapshot lógico diferente do commit');
  const identifier = tableIdentifier(expected.dataset);
  if (c.table.name !== identifier.name || c.table.namespace[0] !== identifier.namespace[0]) throw new DescriptorError('tabela diferente da do dataset');
  if (c.table.uuid !== expected.table.uuid || c.table.location !== expected.table.location) throw new DescriptorError('tabela recriada ou movida desde o preparo');
  if (c.snapshot.id !== icebergSnapshotId(expected.newSnapshotId)) throw new DescriptorError('The physical snapshot ID does not match the mapped logical ID');
  const parent = expected.expectedSnapshotId === null ? null : icebergSnapshotId(expected.expectedSnapshotId);
  if (c.snapshot.parentId !== parent) throw new DescriptorError('snapshot-pai diferente do esperado');
  const summary = c.snapshot.summary;
  if (summaryKeys.metadataDigest in summary) throw new DescriptorError('The summary cannot include the digest');
  if (typeof summary.operation !== 'string') throw new DescriptorError('resumo sem operation');
  if (summary[summaryKeys.snapshotId] !== expected.newSnapshotId || summary[summaryKeys.runId] !== expected.runId || summary[summaryKeys.attemptId] !== expected.attemptId) throw new DescriptorError('Missing commit ID in summary');
  const area = attemptPaths(tableKeyOf(expected.table.location, expected.bucket, expected.dataset), expected.runId, expected.attemptId);
  const inside = (path: string): boolean => {
    try {
      const key = keyOfLocation(path, expected.bucket);
      return !key.split('/').includes('..') && (key.startsWith(area.data) || key.startsWith(area.metadata));
    } catch {
      return false;
    }
  };
  if (!inside(c.snapshot.manifestList)) throw new DescriptorError('Manifest list outside the attempt directory');
  if (!c.files.every(file => inside(file.path))) throw new DescriptorError('File outside the attempt directory');
  // The manifest list is part of what has been recorded (and checked): if it is not in the files, the digest does not cover it.
  if (!c.files.some(file => file.path === c.snapshot.manifestList)) throw new DescriptorError('The list of files does not include the manifest list');
}
