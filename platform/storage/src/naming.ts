// Derive physical object paths and table names from logical IDs. Distinct IDs produce distinct names using only [a-z0-9_-].
// The Python implementation in adapters/engines/iceberg-publisher/src/datacube_iceberg/naming.py follows the same rules.
// Both test suites use adapters/engines/iceberg-publisher/tests/vectors/naming.json.
import { createHash } from 'node:crypto';
import type { ResourceRef } from '@datacube/contracts-ts';

/** Lowercase letters and digits stay; every other UTF-8 byte turns `_` + 2 tiny hexadecimals (`_` itself also). */
export function safe(text: string): string {
  let out = '';
  for (const byte of Buffer.from(text, 'utf8')) {
    const char = String.fromCharCode(byte);
    out += /[a-z0-9]/.test(char) ? char : `_${byte.toString(16).padStart(2, '0')}`;
  }
  return out;
}

export interface TableIdentifier {
  namespace: string[];
  name: string;
}

/**
 * * Iceberg table of a dataset: a namespace by tenant and workspace, a table by dataset. The hyphen never leaves `safe`, so
 * `t-<tenant>-w-<workspace>` has no other possible reading.
 */
export function tableIdentifier(dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>): TableIdentifier {
  return { namespace: [`t-${safe(dataset.tenantId)}-w-${safe(dataset.workspaceId)}`], name: `d-${safe(dataset.id)}` };
}

export const maxIcebergSnapshotId = 2n ** 53n - 1n;

/**
 * * Physical Id (Iceberg) of a logical snapshot. Iceberg uses a 64-bit integer that the recordr chooses before recording
 * the manifest, and the logical catalog uses free text (`id` of the contract). The rule is deterministic, without
 * mapping table: - logical id that is already a positive integer of up to 2^53-1 is worth as it is (the snapshot of a table
 * that already existed, or a numerical id
 * chosen by the engine); - any other text turns the first 52 bits of SHA-256 `datacube/iceberg-snapshot/v1/<id>`
 * (never zero). It is below 2^53 on purpose: JSON and JavaScript represent this lossless interval. Logical id is also
 * recorded in the snapshot summary (`datacube.snapshot-id`), so reverse mapping is a read, not a calculation.
 */
export function icebergSnapshotId(logicalId: string): string {
  if (/^[1-9][0-9]{0,15}$/.test(logicalId) && BigInt(logicalId) <= maxIcebergSnapshotId) return logicalId;
  const hash = createHash('sha256').update(`datacube/iceberg-snapshot/v1/${logicalId}`).digest();
  const value = (BigInt(hash.readUIntBE(0, 6)) << 4n) | BigInt(hash[6]! >> 4);
  return (value === 0n ? 1n : value).toString();
}

/** Snapshot summary keys that the publisher records and the engine reads back. */
export const summaryKeys = {
  snapshotId: 'datacube.snapshot-id',
  metadataDigest: 'datacube.metadata-digest',
  runId: 'datacube.run-id',
  attemptId: 'datacube.attempt-id',
} as const;

/** `s3://bucket/a/b` -> `a/b` (also accepted s3a://). Launch if the bucket is not expected. */
export function keyOfLocation(location: string, bucket: string): string {
  const match = /^s3a?:\/\/([^/]+)\/(.*)$/.exec(location);
  if (!match || match[1] !== bucket) throw new RangeError('location outside Datacube budget');
  return match[2]!.replace(/\/+$/, '');
}

/** Root of the tables in the bucket: `default-base-location` of the Datacube catalog is s3://<bucket>/warehouse. */
export const warehousePrefix = 'warehouse';

/** Required dataset table key warehouse/<namespace>/<table>, derived from tableIdentifier without a trailing slash. */
export function expectedTableKey(dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>): string {
  const identifier = tableIdentifier(dataset);
  return `${warehousePrefix}/${identifier.namespace[0]}/${identifier.name}`;
}

/**
 * * Key of the location that Polaris reports, CONFERIDA versus the expected: equal to or within the table folder (integer segment:
 * `d-sales2` is not `d-sales`). Location at the warehouse or namespace level, or other table, is refused: from it would leave a
 * credential (or a disposal) with range over data from other datasets.
 */
export function tableKeyOf(location: string, bucket: string, dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>): string {
  const key = keyOfLocation(location, bucket);
  const expected = expectedTableKey(dataset);
  if (key !== expected && !key.startsWith(`${expected}/`)) throw new RangeError('location of table outside warehouse/<namespace>/<table>');
  return key;
}

export interface AttemptPaths {
  /** Prefixes (terminated in `/`) where an attempt records data and metadata within the table location. */
  data: string;
  metadata: string;
  /** Ready snapshot descriptor key (stage.json). */
  descriptor: string;
}

/**
 * * Where the engine records what an attempt produces: within the location of the table (it is only there that the engine credentials reach),
 * in subfolders by run and attempt. Delete an attempt that has not published is delete these two prefixes.
 */
export function attemptPaths(tableKey: string, runId: string, attemptId: string): AttemptPaths {
  const base = tableKey.replace(/\/+$/, '');
  const tail = `runs/${safe(runId)}/${safe(attemptId)}/`;
  return { data: `${base}/data/${tail}`, metadata: `${base}/metadata/${tail}`, descriptor: `${base}/metadata/${tail}stage.json` };
}

/** Materialized result object (line typed in NDJSON), read per page by gateway. */
export function resultKey(tenantId: string, workspaceId: string, resultId: string): string {
  return `results/${safe(tenantId)}/${safe(workspaceId)}/${safe(resultId)}.ndjson`;
}

/** Input prefix of an attempt, for what the worker delivers before the commit. */
export function stagingPrefix(tenantId: string, workspaceId: string, runId: string, attemptId: string): string {
  return `staging/${safe(tenantId)}/${safe(workspaceId)}/${safe(runId)}/${safe(attemptId)}/`;
}
