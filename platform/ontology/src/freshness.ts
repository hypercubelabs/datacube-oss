// Freshness of a type: compares the last projection with the current snapshot of the source dataset and the current version of the type.
//   fresh the last projection started from the current snapshot of the dataset and the current version of
//   the stale type there is newer snapshot (or younger type version) not yet designed, or the type was never designed
//   processing (not used: the projection runs in a transaction only, so no reader sees the medium of it)
//   inconsistent and tombstone are of the OBJETO (life cycle), not of the type; see objects.ts
// The index and the object are never the source of truth of freshness: it is recalculated at each reading.
import { digest } from '@datacube/contracts-ts';
import { sourceRefs } from './model.ts';
import type { CatalogService } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { SnapshotRef } from '@datacube/contracts-ts';
import type { TypeRow } from './model.ts';

export interface RunRow {
  run_id: string;
  type_version_no: number;
  dataset_id: string;
  source_version_no: number | null;
  source_vector?: Array<{datasetId:string;snapshot:SnapshotRef|null}> | null;
  snapshot_id: string | null;
  snapshot_digest: string | null;
  outcome: 'projected' | 'unchanged' | 'source_deleted';
  rows_read: number;
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
  blocked: number;
  watermark: Date;
  finished_at: Date;
}

export const runColumns = 'run_id, type_version_no, dataset_id, source_version_no, snapshot_id, snapshot_digest, outcome, rows_read, created, updated, unchanged, removed, blocked, watermark, finished_at, source_vector';

/** The last projection of the type (of any version of the type), or null if it was never designed. */
export async function latestRun(session: TenantSession, workspaceId: string, typeId: string): Promise<RunRow | null> {
  const { rows } = await session.query<RunRow>(
    `SELECT ${runColumns} FROM ontologia.projection_runs WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = $3 ORDER BY finished_at DESC, run_id DESC LIMIT 1`,
    [session.tenantId, workspaceId, typeId],
  );
  return rows[0] ?? null;
}

export interface Freshness {
  state: 'fresh' | 'stale';
  /** Custom commit instant of the last projected snapshot (null = never designed). */
  watermark: Date | null;
  /** The snapshot of the last run you designed when there was. */
  projected: SnapshotRef | null;
  /** Version of the already designed dataset and current (null if the dataset no longer exists). */
  projectedVersion: number | null;
  currentVersion: number | null;
  lastRun: RunRow | null;
  vectorDigest: string;
}

export async function freshnessOf(catalog: CatalogService, session: TenantSession, workspaceId: string, head: TypeRow): Promise<Freshness> {
  const run = await latestRun(session, workspaceId, head.type_id);
  const refs=sourceRefs(head);
  const datasets=await Promise.all(refs.map(ref=>catalog.datasetHeadDetail(session,workspaceId,ref.id)));
  const current=datasets[0]??null;
  const vector=refs.map((ref,index)=>({datasetId:ref.id,snapshot:datasets[index]?.snapshot??null}));
  const projected: SnapshotRef | null = run && run.snapshot_id && run.snapshot_digest && run.source_version_no ? { resource: { tenantId: session.tenantId, workspaceId, kind: 'dataset', id: run.dataset_id, version: `v${run.source_version_no}` }, snapshotId: run.snapshot_id, digest: run.snapshot_digest } : null;
  const previous=run?.source_vector??(projected?[{datasetId:run!.dataset_id,snapshot:projected}]:null);
  const upToDate=!!run && datasets.every(Boolean) && run.type_version_no===head.version_no && !!previous && digest(previous)===digest(vector);
  return {
    state: upToDate ? 'fresh' : 'stale',
    watermark: run?.watermark ?? null,
    projected,
    projectedVersion: run?.source_version_no ?? null,
    currentVersion: current?.versionNo ?? null,
    lastRun: run,
    vectorDigest: digest({current:vector,projected:previous}),
  };
}
