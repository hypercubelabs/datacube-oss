// Logical dataset catalog: DatasetVersion versions and compare-and-swap snapshot commit.
// The current snapshot of a dataset is the latest version in dados.datasets. The commit:
//   1. authorizes (write policy in dataset) and locks the line of the asset, which serializes commits of the same dataset;
//   2. repeat the same commit (the same key of idempotence of the same author and even SnapshotCommit) returns the same
//      receipt, no new snapshot; the same key with another commit is 409 `idempotency_conflict`;
//   3. CAS: `expectedSnapshotId` needs to be the current snapshot (null in the first commit), otherwise 409 `snapshot_conflict`;
//   4. the evolution of schema needs to be compatible (schema.ts), if not 422;
//   5. records the version, the lineage (only known references), the revision of the asset and the search index;
//   6. by LAST publishes in the physical catalogue (publisher.ts), immediately before COMMIT: failure there undoes everything.
// There is no transaction distributed between the database and the physical catalogue (semantics.md): if the process dies between
// the physical publication and COMMIT, the retry with the same key resets the commit and the publisher, idempotent, confirms the pointer.
// Lease, fencing and run status are validated by the run service before calling the catalog; the fencingToken
// catalog on the receipt.
import { randomUUID } from 'node:crypto';
import { decideCatalogAndAudit,catalogExecutionPolicyVersion } from '@datacube/policy';
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { CommitReceipt, DatasetVersion, LogicalSchema, ResourceRef, SnapshotCommit, SnapshotRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { extendCatalogOwnershipColumns } from './ownership.ts';
import { bumpAsset, loadAsset, syncAssetIndex } from './assets.ts';
import { insertLineage, assertLineageInput, resolveEdges } from './lineage.ts';
import { datasetColumns, datasetRef, lineageRef, runRef, snapshotRefOf } from './model.ts';
import type { DatasetRow } from './model.ts';
import { Denied, hidden } from './outcome.ts';
import { PublishConflict } from './publisher.ts';
import { snapshotPublish } from './protocols.ts';
import { authorize, resourceRef,catalogWorkspace } from './runtime.ts';
import { datasetContext } from './catalog-context.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { assertCompatibleEvolution, assertLogicalSchema } from './schema.ts';
import { invalid, parseVersionLabel, validated, versionLabel } from './util.ts';

const formats: ReadonlyArray<DatasetVersion['format']> = ['iceberg', 'parquet', 'csv', 'json'];

export interface CommitInput {
  /** Captured from ExecutionSpec by the publisher; it is not part of the public body SnapshotCommit. */
  execution?:{policyVersion:string;resources:ResourceRef[]};
  /** From the ExecutionSpec output, checked by the trusted publisher. Absent = legacy append. */
  operation?: 'append' | 'replace_snapshot';
  /** SnapshotCommit of contract v1. */
  commit: unknown;
  /** Logical schema declared output (ExecutionSpec.outputs), validated against the previous version. */
  schema: unknown;
  format: DatasetVersion['format'];
  /** Physical link (IcebergBinding) of the dataset, only the reference. */
  physicalBinding: unknown;
  /** `passed` default: the commit only arrives with `validatedOutputDigest`. */
  quality?: DatasetVersion['quality'];
  /** Line entries and columns; optional. Unknown reference does not turn edge. */
  lineage?: unknown;
}

/** Reconstructed commit (CommitReceipt) receipt of the recorded line: same in the first response and any repetition. */
export function receiptOf(session: TenantSession, workspaceId: string, row: DatasetRow): CommitReceipt {
  return assertValid<CommitReceipt>('CommitReceipt', {
    id: row.receipt_id,
    runId: row.producer_run_id,
    attemptId: row.attempt_id,
    fencingToken: Number(row.fencing_token),
    outputs: [snapshotRefOf(session, workspaceId, row)],
    outputChecksums: [row.validated_output_digest],
    committedAt: row.committed_at.toISOString(),
    lineageEventId: row.lineage_id,
    idempotencyKey: row.idempotency_key,
  });
}

const conflict = (field: string): Refusal => new Refusal(409, 'snapshot_conflict', [{ field, reason: 'conflict' }]);

export async function commitSnapshot(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, input: CommitInput, context: CatalogContext): Promise<CommitReceipt | Denied> {
  const { principal } = identity;
  const commit = validated<SnapshotCommit>('SnapshotCommit', input.commit, 'commit');
  const workspaceId = commit.dataset.workspaceId;
  // Same order of the owner transfer and tags: governance before asset.
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${workspaceId}`]);
  const schema = assertLogicalSchema(input.schema);
  if (!formats.includes(input.format)) throw invalid('format');
  const binding = validated<ResourceRef>('ResourceRef', input.physicalBinding, 'physicalBinding');
  if (binding.tenantId !== session.tenantId || binding.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  const provided = input.lineage === undefined ? undefined : assertLineageInput(input.lineage);
  if (commit.dataset.tenantId !== session.tenantId || commit.dataset.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  if (commit.dataset.kind !== 'dataset') throw invalid('dataset');
  if(workspaceId!==principal.workspaceId&&!input.execution)return new Denied(403,'forbidden');
  if(input.execution&&await catalogExecutionPolicyVersion(session,identity,input.execution.resources,rt.policy.versionKey)!==input.execution.policyVersion)return new Denied(403,'policy_revoked');
  const datasetId = commit.dataset.id;
  if (!rt.publisher) throw new Refusal(503, 'dependency_unavailable');

  const operation=input.operation??'append';
  const {decision} = await decideCatalogAndAudit(session,identity,{resource:resourceRef(session,workspaceId,'dataset',datasetId),operation:operation==='append'?'write':'replace_snapshot',purpose:principal.purpose},context,{...rt.policy,now:rt.now,...(operation==='replace_snapshot'?{allowExplicitSnapshotWrite:true}:{})});
  if (!decision.allow) return hidden();
  if(operation==='replace_snapshot'&&decision.rowFilterDigest!==null)return hidden();
  // The line of the locked asset serializes the commits of this dataset until the end of the transaction.
  const asset = await loadAsset(session, workspaceId, datasetId, true);
  if (!asset || asset.kind !== 'dataset') return hidden();

  // Repetition is only valid if everything that defines the commit is equal (not only SnapshotCommit): schema, shape, physical bond, quality and lineage.
  const commitDigest = digest({ commit, schema, format: input.format, physicalBinding: binding, quality: input.quality ?? 'passed', lineage: provided ?? null, ...(input.operation ? { operation: input.operation } : {}) });
  const prior = (await session.query<DatasetRow>(
    `SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND committed_by = $4 AND idempotency_key = $5`,
    [session.tenantId, workspaceId, datasetId, principal.subjectId, commit.idempotencyKey],
  )).rows[0];
  if (prior) {
    if (prior.commit_digest !== commitDigest) throw new Refusal(409, 'idempotency_conflict', [{ field: 'idempotencyKey', reason: 'conflict' }]);
    return receiptOf(session, workspaceId, prior);
  }

  const head = (await session.query<DatasetRow>(`SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1`, [session.tenantId, workspaceId, datasetId])).rows[0] ?? null;
  if (!snapshotPublish({ expectedSnapshotId: commit.expectedSnapshotId, currentSnapshotId: head?.snapshot_id ?? null }).accepted) throw conflict('expectedSnapshotId');
  const reused = await session.query('SELECT 1 FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND snapshot_id = $4', [session.tenantId, workspaceId, datasetId, commit.newSnapshotId]);
  if (reused.rowCount) throw conflict('newSnapshotId');
  const evolution = assertCompatibleEvolution(head?.schema_def ?? null, schema);

  const versionNo = (head?.version_no ?? 0) + 1;
  const now = rt.now();
  const retention = { class: 'snapshot', retainUntil: new Date(now.getTime() + rt.snapshotRetentionDays * 86_400_000).toISOString(), legalHold: false, deletionLedgerRequired: true };
  const edges = await resolveEdges(session, workspaceId, { datasetId, snapshotId: commit.newSnapshotId, schema }, provided,{identity,runtime:rt,context});
  const lineageId = randomUUID();
  const inserted = (await session.query<DatasetRow>(
    `INSERT INTO dados.datasets (tenant_id, workspace_id, dataset_id, version_no, schema_def, format, snapshot_id, snapshot_digest, expected_snapshot_id, producer_run_id, attempt_id, fencing_token,
       idempotency_key, commit_digest, validated_output_digest, receipt_id, lineage_id, classification, owner_subject_id, quality, retention, physical_binding, snapshot_operation, committed_by, committed_at,producer_workspace_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25,$26)
     RETURNING ${datasetColumns}`,
    [
      session.tenantId, workspaceId, datasetId, versionNo, JSON.stringify(schema), input.format, commit.newSnapshotId, commit.metadataDigest, commit.expectedSnapshotId, commit.runId, commit.attemptId, commit.fencingToken,
      commit.idempotencyKey, commitDigest, commit.validatedOutputDigest, randomUUID(), lineageId, asset.classification, asset.owner_subject_id, input.quality ?? 'passed', JSON.stringify(retention), JSON.stringify(binding), input.operation === 'replace_snapshot' ? 'overwrite' : 'append', principal.subjectId, now,principal.workspaceId,
    ],
  )).rows[0]!;
  await insertLineage(session, workspaceId, { lineageId, dataset: inserted, transformationDigest: provided?.transformationDigest ?? digest({ run: commit.runId, attempt: commit.attemptId }), edges, policyVersion: decision.policyVersion, recordedBy: principal.subjectId, observedAt: now });
  const revision = await bumpAsset(session, workspaceId, datasetId, now);
  await syncAssetIndex(session, workspaceId, { ...asset, revision, updated_at: now });
  await extendCatalogOwnershipColumns(session,workspaceId,asset.asset_id,principal,context);
  await record(session, {
    principal,
    operation: input.operation === 'replace_snapshot' ? 'catalog.snapshot.replace' : 'catalog.snapshot.commit',
    resource: { kind: 'dataset', id: datasetId, version: versionLabel(versionNo) },
    decision: 'allowed',
    policyVersion: decision.policyVersion,
    requestId: context.requestId,
    ...(context.traceId ? { traceId: context.traceId } : {}),
    payload: { operation: input.operation ?? 'append', expectedSnapshotId: commit.expectedSnapshotId, newSnapshotId: commit.newSnapshotId, runId: commit.runId, attemptId: commit.attemptId, inputs: edges.inputs.length, dropped: edges.dropped, schemaChanges: evolution.changes.length },
  });
  const receipt = receiptOf(session, workspaceId, inserted);
  // Last step before COMMIT: Physical CAS. Any failure launches and undoes the entire database.
  let published;
  try {
    published = await rt.publisher.publish({ dataset: commit.dataset, ...(input.operation ? { operation: input.operation } : {}), expectedSnapshotId: commit.expectedSnapshotId, newSnapshotId: commit.newSnapshotId, metadataDigest: commit.metadataDigest, runId: commit.runId, attemptId: commit.attemptId, fencingToken: commit.fencingToken });
  } catch (error) {
    if (error instanceof PublishConflict) throw conflict('expectedSnapshotId');
    throw new Refusal(503, 'dependency_unavailable');
  }
  if (published.snapshotId !== commit.newSnapshotId || published.metadataDigest !== commit.metadataDigest) throw new Refusal(503, 'dependency_unavailable');
  return receipt;
}

/**
 * * Current snapshot of a dataset for the execution service (admission of a run declaring output): the logical id of the snapshot of the latest version, or null if
 * the dataset has not yet commit. Return null if the asset does not exist, has been deleted or is not dataset. without politics: who calls is a code of trust that
 * has already decided access (the admission of run requires `write` of the Main before asking).
 */
export async function datasetHead(session: TenantSession, workspaceId: string, datasetId: string): Promise<{ snapshotId: string | null } | null> {
  const asset = await loadAsset(session, workspaceId, datasetId);
  if (!asset || asset.kind !== 'dataset') return null;
  const { rows } = await session.query<{ snapshot_id: string }>('SELECT snapshot_id FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1', [session.tenantId, workspaceId, datasetId]);
  return { snapshotId: rows[0]?.snapshot_id ?? null };
}

/** The current snapshot of a dataset with what a trusted consumer needs from it: version number, SnapshotRef, schema and commit instant. */
export interface DatasetHeadDetail {
  versionNo: number;
  snapshot: SnapshotRef;
  schema: LogicalSchema;
  committedAt: Date;
}

/**
 * * Dataset current snapshot detail for trusted platform consumers (the projection of ontology): null if dataset does
 * not exist, has been deleted (tombstone or ledger), is not dataset or has not yet commit. No policy at this layer.
 * The caller reads the complete dataset as platform code and must enforce the policy for the data exposed to users.
 */
export async function datasetHeadDetail(session: TenantSession, workspaceId: string, datasetId: string): Promise<DatasetHeadDetail | null> {
  const asset = await loadAsset(session, workspaceId, datasetId);
  if (!asset || asset.kind !== 'dataset') return null;
  const { rows } = await session.query<DatasetRow>(`SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1`, [session.tenantId, workspaceId, datasetId]);
  const head = rows[0];
  if (!head) return null;
  return { versionNo: head.version_no, snapshot: snapshotRefOf(session, workspaceId, head), schema: head.schema_def, committedAt: head.committed_at };
}

/**
 * * The receipt a run already has for the dataset, if his commit was registered (any attempt). It is what the reconciler consults before repeating an
 * attempt: commit already registered = lost response, does not repeat. without politics (code of trust), and the receipt is the same as the first answer gave.
 */
export async function receiptOfRun(session: TenantSession, workspaceId: string, datasetId: string, runId: string,runWorkspaceId=workspaceId): Promise<CommitReceipt | null> {
  const { rows } = await session.query<DatasetRow>(
    `SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND producer_run_id = $4 AND coalesce(producer_workspace_id,workspace_id)=$5 ORDER BY version_no LIMIT 1`,
    [session.tenantId, workspaceId, datasetId, runId,runWorkspaceId],
  );
  return rows[0] ? receiptOf(session, workspaceId, rows[0]) : null;
}

/**
 * * GET /v1/datasets/{id}/versions/{version}. Requires dataset reading; the returned schema only has columns that the
 * policy allows (no column appears neither in schema), and policy that grants the dataset without any column is 403.
 */
export async function getDatasetVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, datasetId: string, label: string, context: CatalogContext, materialization = false): Promise<DatasetVersion | Denied> {
  const resolved=await datasetContext(session,identity,datasetId,context);
  if(resolved instanceof Denied)return resolved;
  context=resolved;
  const workspaceId = catalogWorkspace(identity,context);
  const number = parseVersionLabel(label);
  const asset = await loadAsset(session, workspaceId, datasetId);
  if (!asset || asset.kind !== 'dataset' || number === null) return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', datasetId), 'read', context);
  if (decision instanceof Denied) return decision;
  const { rows } = await session.query<DatasetRow>(`SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND version_no = $4`, [session.tenantId, workspaceId, datasetId, number]);
  const row = rows[0];
  if (!row) return hidden();
  const allowed = new Set(decision.allowedColumns);
  const columns = row.schema_def.columns.filter(column => allowed.has(column.name));
  if (columns.length === 0) return new Denied(403, 'forbidden');
  return assertValid<DatasetVersion>('DatasetVersion', {
    ref: datasetRef(session, workspaceId, row),
    schema: { columns: materialization ? row.schema_def.columns : columns, schemaVersion: row.schema_def.schemaVersion },
    format: row.format,
    snapshot: snapshotRefOf(session, workspaceId, row),
    producerRun: runRef(session, row.producer_workspace_id??workspaceId, row.producer_run_id),
    classification: row.classification,
    ownerSubjectId: row.owner_subject_id,
    quality: row.quality,
    lineage: lineageRef(session, workspaceId, row.lineage_id),
    retention: row.retention,
    physicalBinding: row.physical_binding,
  });
}
