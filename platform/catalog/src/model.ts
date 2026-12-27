// Map dados.datasets rows to the ResourceRef and SnapshotRef types required by the v1 contract.
import type { TenantSession } from '@datacube/db';
import type { DatasetVersion, LogicalSchema, ResourceRef, SnapshotRef } from '@datacube/contracts-ts';
import { resourceRef } from './runtime.ts';
import { versionLabel } from './util.ts';

export interface DatasetRow {
  dataset_id: string;
  version_no: number;
  schema_def: LogicalSchema;
  format: DatasetVersion['format'];
  snapshot_id: string;
  snapshot_digest: string;
  expected_snapshot_id: string | null;
  producer_run_id: string;
  producer_workspace_id?:string|null;
  attempt_id: string;
  fencing_token: string;
  idempotency_key: string;
  commit_digest: string;
  validated_output_digest: string;
  receipt_id: string;
  lineage_id: string;
  classification: DatasetVersion['classification'];
  owner_subject_id: string;
  quality: DatasetVersion['quality'];
  retention: DatasetVersion['retention'];
  physical_binding: ResourceRef;
  snapshot_operation: 'append' | 'overwrite' | null;
  committed_by: string;
  committed_at: Date;
}

export const datasetColumns = `dataset_id, version_no, schema_def, format, snapshot_id, snapshot_digest, expected_snapshot_id, producer_run_id, producer_workspace_id, attempt_id, fencing_token, idempotency_key,
  commit_digest, validated_output_digest, receipt_id, lineage_id, classification, owner_subject_id, quality, retention, physical_binding, snapshot_operation, committed_by, committed_at`;

/** ResourceRef of a dataset version (`v3`). It also serves as the `resource` in that version’s SnapshotRef. */
export const datasetRef = (session: TenantSession, workspaceId: string, row: Pick<DatasetRow, 'dataset_id' | 'version_no'>): ResourceRef =>
  resourceRef(session, workspaceId, 'dataset', row.dataset_id, versionLabel(row.version_no));

export const snapshotRefOf = (session: TenantSession, workspaceId: string, row: Pick<DatasetRow, 'dataset_id' | 'version_no' | 'snapshot_id' | 'snapshot_digest'>): SnapshotRef => ({
  resource: datasetRef(session, workspaceId, row),
  snapshotId: row.snapshot_id,
  digest: row.snapshot_digest,
});

export const runRef = (session: TenantSession, workspaceId: string, runId: string): ResourceRef => resourceRef(session, workspaceId, 'run', runId, 'v1');
export const lineageRef = (session: TenantSession, workspaceId: string, lineageId: string): ResourceRef => resourceRef(session, workspaceId, 'lineage', lineageId, 'v1');
