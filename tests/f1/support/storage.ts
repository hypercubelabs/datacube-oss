// Real installation storage (Polaris + SeaweedFS) for the suite: the same TypeScript code and the same Python adapter (PyIceberg and PyArrow) as API
// and dispatcher use. No F1_STORAGE=real (local test without Docker) nothing here is called.
import { readFileSync } from 'node:fs';
import { createStorage, safe, storageConfigFromEnv, tableIdentifier } from '../../../platform/storage/src/index.ts';
import type { Storage } from '../../../platform/storage/src/index.ts';
import type { LogicalSchema, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import { runAdapter } from '../../../workers/dispatcher/src/python-adapter.ts';
import type { AdapterOptions } from '../../../workers/dispatcher/src/python-adapter.ts';
import { config, secret } from './config.ts';

/** Storage variables like API receive them: address and Polaris environment credentials, S3 secret file keys. */
export function storageEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    DATACUBE_STORAGE_ACCESS_KEY: secret('s3_gateway_access_key'),
    DATACUBE_STORAGE_SECRET_KEY: secret('s3_gateway_secret_key'),
  };
}

export function openStorage(): Storage | null {
  if (config().storage !== 'real') return null;
  const settings = storageConfigFromEnv(storageEnv());
  if (!settings) throw new Error('actual storage request, but DATACUBE_POLARIS_* is not set in the test container environment');
  return createStorage(settings);
}

export const adapterOptions = (): AdapterOptions => ({ env: { ...process.env, DATACUBE_POLARIS_CATALOG: 'datacube' } });

export interface DatasetKey {
  tenantId: string;
  workspaceId: string;
  id: string;
}

const ref = (dataset: DatasetKey) => ({ tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, kind: 'dataset', id: dataset.id, version: 'current' });

/** Adapter `stage`: Record attempt data and manifests on SeaweedFS and return `metadataDigest` from SnapshotCommit. */
export async function stageRows(dataset: DatasetKey, input: { runId: string; attemptId: string; snapshotId: string; expectedSnapshotId: string | null; schema: LogicalSchema; rows: TypedValue[][] }): Promise<string> {
  const run = await runAdapter('stage', { dataset: ref(dataset), ...input }, adapterOptions());
  if (run.code !== 0) throw new Error(`stage failed (${run.code} code): ${run.stdout.toString('utf8').trim().slice(0, 200)}`);
  return (JSON.parse(run.stdout.toString('utf8')) as { metadataDigest: string }).metadataDigest;
}

/** Values from the first column of a snapshot (or current), read from Polaris by the adapter; null if snapshot does not exist. */
export async function scanFirstColumn(dataset: DatasetKey, schema: LogicalSchema, snapshotId?: string): Promise<string[] | null> {
  const run = await runAdapter('scan', { dataset: ref(dataset), schema, maxRows: 10_000, maxBytes: 4_000_000, ...(snapshotId ? { snapshotId } : {}) }, adapterOptions());
  if (run.code === 5) return null;
  if (run.code !== 0) throw new Error(`scan failed (${run.code} code)`);
  return run.stdout.toString('utf8').split('\n').filter(Boolean).map(line => String((JSON.parse(line) as Array<{ value: unknown }>)[0]!.value)).sort();
}

/**
 * * Deletes what test datasets left in storage: the table in Polaris and everything under the workspace namespace in SeaweedFS
 * (warehouse/<namespace>/), plus staging and tenant results. Only applies to gate tenants (the caller checks the prefix).
 */
export async function deletePhysical(storage: Storage, datasets: DatasetKey[]): Promise<{ tables: number; objects: number; leftovers: string[] }> {
  let tables = 0;
  let objects = 0;
  const leftovers: string[] = [];
  const spaces = new Set<string>();
  for (const dataset of datasets) {
    spaces.add(`${dataset.tenantId}\n${dataset.workspaceId}`);
    if (await storage.polaris.dropTable(tableIdentifier(dataset)).catch(() => false)) tables += 1;
    // Test table left over in Polaris without dataset in the logical catalog would be a divergence for the next backup: the gate says if this happened.
    if ((await storage.polaris.loadTable(tableIdentifier(dataset)).catch(() => null)) !== null) leftovers.push(dataset.id);
  }
  const tenants = new Set<string>();
  for (const space of spaces) {
    const [tenantId, workspaceId] = space.split('\n') as [string, string];
    tenants.add(tenantId);
    objects += await storage.s3.deletePrefix(`warehouse/${tableIdentifier({ tenantId, workspaceId, id: 'x' }).namespace[0]}/`);
  }
  for (const tenantId of tenants) {
    objects += await storage.s3.deletePrefix(`staging/${safe(tenantId)}/`);
    objects += await storage.s3.deletePrefix(`results/${safe(tenantId)}/`);
  }
  return { tables, objects, leftovers };
}

export const readFile = (path: string): string => readFileSync(path, 'utf8');
