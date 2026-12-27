// Build lineage in dados.lineage only from a known catalog commit receipt. Link only verified snapshots.
// Skip cross-tenant references, missing datasets and mismatched digests or versions. Mark lineage partial
// when references are missing or unknown if no inputs remain. At read time, check current access to each
// referenced dataset and its columns so lineage reveals only what the reader can see in the dataset.
import { propagateGovernedTags } from './governed-tags.ts';
import { inheritMarkings } from './markings-lineage.ts';
import { randomUUID } from 'node:crypto';
import { idPattern } from '@datacube/db';
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import { assertValid, isValid } from '@datacube/contracts-ts';
import type { Lineage, LogicalSchema, PolicyDecision, SnapshotRef } from '@datacube/contracts-ts';
import { currentPolicyVersion, decide } from '@datacube/policy';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadAsset } from './assets.ts';
import { datasetColumns, lineageRef, runRef, snapshotRefOf } from './model.ts';
import type { DatasetRow } from './model.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { invalid, versionLabel } from './util.ts';

export const maxLineageInputs = 200;
export const maxLineageColumns = 1000;

export interface LineageInput {
  transformationDigest: string;
  inputs: SnapshotRef[];
  columns: Array<{ input: string; output: string }>;
}

export interface ResolvedEdges {
  inputs: SnapshotRef[];
  columns: Array<{ input: string; output: string }>;
  completeness: Lineage['completeness'];
  /** How many inputs and pairs of columns were discarded because they were unknown. */
  dropped: number;
}

const digestPattern = /^sha256:[a-f0-9]{64}$/;

/** Validates the format of the informed lineage (never trusts the format or quantity). */
export function assertLineageInput(value: unknown, field = 'lineage'): LineageInput {
  const input = value as Partial<LineageInput> | null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid(field);
  if (typeof input.transformationDigest !== 'string' || !digestPattern.test(input.transformationDigest)) throw invalid(field);
  if (!Array.isArray(input.inputs) || input.inputs.length > maxLineageInputs || !input.inputs.every(ref => isValid('SnapshotRef', ref))) throw invalid(field);
  const pairs = input.columns;
  if (!Array.isArray(pairs) || pairs.length > maxLineageColumns || !pairs.every(pair => typeof pair === 'object' && pair !== null && Object.keys(pair).sort().join() === 'input,output' && idPattern.test(pair.input) && idPattern.test(pair.output))) throw invalid(field);
  return { transformationDigest: input.transformationDigest, inputs: input.inputs, columns: pairs };
}

const edgeKey = (workspaceId:string,datasetId: string, snapshotId: string): string => `${workspaceId}\n${datasetId}\n${snapshotId}`;

/** Which of the entries you have informed about are (by dataset, snapshot, digest and version label). */
async function knownInputs(session: TenantSession, workspaceId: string, refs: SnapshotRef[]): Promise<Map<string, DatasetRow>> {
  const wanted = refs.filter(ref => ref.resource.tenantId === session.tenantId && ref.resource.kind === 'dataset');
  if (wanted.length === 0) return new Map();
  const { rows } = await session.query<DatasetRow&{workspace_id:string}>(
    `SELECT workspace_id,${datasetColumns} FROM dados.datasets
      WHERE tenant_id = $1 AND (workspace_id,dataset_id, snapshot_id) IN (SELECT * FROM unnest($2::text[],$3::text[], $4::text[]))`,
    [session.tenantId,wanted.map(ref=>ref.resource.workspaceId), wanted.map(ref => ref.resource.id), wanted.map(ref => ref.snapshotId)],
  );
  return new Map(rows.map(row => [edgeKey(row.workspace_id,row.dataset_id, row.snapshot_id), row]));
}

/**
 * * Converts the line into CONHECIDAS edges. Discards (without error and without revealing the reason) everything that the
 * catalogue does not recognize and the output itself as input; pairs of columns only stay if the output is in the schema of the output and
 * the entry into some known input schema.
 */
export async function resolveEdges(session: TenantSession, workspaceId: string, output: { datasetId: string; snapshotId: string; schema: LogicalSchema }, provided: LineageInput | undefined,foreign?:{identity:ResolvedIdentity;runtime:Runtime;context:CatalogContext}): Promise<ResolvedEdges> {
  if (!provided || (provided.inputs.length === 0 && provided.columns.length === 0)) return { inputs: [], columns: [], completeness: 'unknown', dropped: 0 };
  const permitted:SnapshotRef[]=[];
  for(const ref of provided.inputs){
    if(ref.resource.workspaceId===workspaceId)permitted.push(ref);
    else if(foreign&&!(await authorize(foreign.runtime,session,foreign.identity,ref.resource,'read',foreign.context) instanceof Denied))permitted.push(ref);
  }
  const known = await knownInputs(session, workspaceId, permitted);
  const seen = new Set<string>();
  const inputs: SnapshotRef[] = [];
  const inputColumns = new Set<string>();
  let dropped = 0;
  for (const ref of provided.inputs) {
    const key = edgeKey(ref.resource.workspaceId,ref.resource.id, ref.snapshotId);
    const row = known.get(key);
    const isSelf = ref.resource.workspaceId===workspaceId&&ref.resource.id === output.datasetId && ref.snapshotId === output.snapshotId;
    if (!row || isSelf || row.snapshot_digest !== ref.digest || ref.resource.version !== versionLabel(row.version_no)) {
      dropped++;
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    inputs.push(snapshotRefOf(session, ref.resource.workspaceId, row));
    for (const column of row.schema_def.columns) inputColumns.add(column.name);
  }
  const outputColumns = new Set(output.schema.columns.map(column => column.name));
  const columns: ResolvedEdges['columns'] = [];
  for (const pair of provided.columns) {
    if (inputColumns.has(pair.input) && outputColumns.has(pair.output)) columns.push({ input: pair.input, output: pair.output });
    else dropped++;
  }
  const completeness: Lineage['completeness'] = inputs.length === 0 ? 'unknown' : dropped > 0 ? 'partial' : 'complete';
  return { inputs, columns, completeness, dropped };
}

export interface LineageWrite {
  lineageId: string;
  dataset: Pick<DatasetRow, 'dataset_id' | 'version_no' | 'snapshot_id' | 'snapshot_digest' | 'producer_run_id' | 'producer_workspace_id' | 'attempt_id'>;
  transformationDigest: string;
  edges: ResolvedEdges;
  policyVersion: string;
  recordedBy: string;
  observedAt: Date;
}

export async function insertLineage(session: TenantSession, workspaceId: string, write: LineageWrite): Promise<void> {
  const output = snapshotRefOf(session, workspaceId, write.dataset);
  await session.query(
    `INSERT INTO dados.lineage (tenant_id, workspace_id, lineage_id, dataset_id, version_no, run_id, attempt_id, transformation_digest, inputs, outputs, columns, completeness, observed_at, policy_version, recorded_by,run_workspace_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,$16)`,
    [
      session.tenantId, workspaceId, write.lineageId, write.dataset.dataset_id, write.dataset.version_no, write.dataset.producer_run_id, write.dataset.attempt_id, write.transformationDigest,
      JSON.stringify(write.edges.inputs), JSON.stringify([output]), JSON.stringify(write.edges.columns), write.edges.completeness, write.observedAt, write.policyVersion, write.recordedBy,write.dataset.producer_workspace_id??workspaceId,
    ],
  );
  await propagateGovernedTags(session,workspaceId,write.dataset.dataset_id,write.edges.inputs.filter(i=>i.resource.workspaceId===workspaceId).map(i=>i.resource.id),write.recordedBy);
  // Markings (DAT-117): the derivative inherits the marking of the entries (required); removal only by explicit action.
  await inheritMarkings(session,workspaceId,write.dataset.dataset_id,write.recordedBy);
}

interface LineageRow {
  lineage_id: string;
  dataset_id: string;
  version_no: number;
  run_id: string;
  run_workspace_id?:string|null;
  attempt_id: string;
  transformation_digest: string;
  inputs: SnapshotRef[];
  outputs: SnapshotRef[];
  columns: Array<{ input: string; output: string }>;
  completeness: Lineage['completeness'];
  observed_at: Date;
}

/**
 * * Registers a lineage observation for a CONHECIDO (`receiptId`) commit receipt. Unknown receipt responds as nonexistent
 * (404), without creating anything. Callers need to be able to write in the receipt dataset.
 */
export async function recordLineage(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: { receiptId: string; lineage: unknown }, context: CatalogContext): Promise<Lineage | Denied> {
  const { principal } = identity;
  const provided = assertLineageInput(request.lineage);
  const { rows } = await session.query<DatasetRow>(`SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND receipt_id = $3`, [session.tenantId, principal.workspaceId, request.receiptId]);
  const commit = rows[0];
  if (!commit || !(await loadAsset(session, principal.workspaceId, commit.dataset_id))) return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, 'dataset', commit.dataset_id), 'write', context);
  if (decision instanceof Denied) return decision;
  const edges = await resolveEdges(session, principal.workspaceId, { datasetId: commit.dataset_id, snapshotId: commit.snapshot_id, schema: commit.schema_def }, provided);
  const lineageId = randomUUID();
  const observedAt = rt.now();
  await insertLineage(session, principal.workspaceId, { lineageId, dataset: commit, transformationDigest: provided.transformationDigest, edges, policyVersion: decision.policyVersion, recordedBy: principal.subjectId, observedAt });
  await record(session, { principal, operation: 'catalog.lineage.record', resource: { kind: 'lineage', id: lineageId, version: 'v1' }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { receiptId: request.receiptId, inputs: edges.inputs.length, dropped: edges.dropped, completeness: edges.completeness } });
  return assertValid<Lineage>('Lineage', {
    ref: lineageRef(session, principal.workspaceId, lineageId),
    run: runRef(session, commit.producer_workspace_id??principal.workspaceId, commit.producer_run_id),
    attemptId: commit.attempt_id,
    transformationDigest: provided.transformationDigest,
    inputs: edges.inputs,
    outputs: [snapshotRefOf(session, principal.workspaceId, commit)],
    columns: edges.columns,
    completeness: edges.completeness,
    observedAt: observedAt.toISOString(),
    policyVersion: decision.policyVersion,
  });
}

const readable = (decision: PolicyDecision): boolean => decision.allow && decision.allowedColumns.length > 0;

/**
 * * GET /v1/lineage/{id}. Requires reading of the event output dataset; inputs and outputs from datasets that the reader cannot read
 * disappear, as well as pairs of columns outside what the policy allows. If something is missing, the lineage ceases to be `complete`.
 */
export async function getLineage(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, lineageId: string, context: CatalogContext): Promise<Lineage | Denied> {
  const { principal } = identity;
  const { rows } = await session.query<LineageRow>(
    `SELECT lineage_id, dataset_id, version_no, run_id, run_workspace_id,attempt_id, transformation_digest, inputs, outputs, columns, completeness, observed_at
       FROM dados.lineage WHERE tenant_id = $1 AND workspace_id = $2 AND lineage_id = $3`,
    [session.tenantId, principal.workspaceId, lineageId],
  );
  const row = rows[0];
  // Deleted output dataset (tombstone or ledger): his lineage is no longer useful.
  if (!row || !(await loadAsset(session, principal.workspaceId, row.dataset_id))) return hidden();
  const primary = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, 'dataset', row.dataset_id), 'read', context);
  if (primary instanceof Denied) return primary;
  if (!readable(primary)) return hidden();
  const decisions = new Map<string, PolicyDecision>([[row.dataset_id, primary]]);
  const decisionFor = async (datasetId: string): Promise<PolicyDecision> => {
    let decision = decisions.get(datasetId);
    if (!decision) {
      decision = await decide(session, identity, { resource: resourceRef(session, principal.workspaceId, 'dataset', datasetId), operation: 'read', purpose: principal.purpose }, { ...rt.policy, now: rt.now });
      decisions.set(datasetId, decision);
    }
    return decision;
  };
  // Input whose dataset has been deleted goes away, like the one the reader cannot read.
  const alive = new Set((await session.query<{ asset_id: string }>(
    `SELECT a.asset_id FROM fundacao.assets a WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.asset_id = ANY($3::text[]) AND a.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = a.tenant_id AND l.workspace_id = a.workspace_id AND l.resource_kind = a.kind AND l.resource_id = a.asset_id)`,
    [session.tenantId, principal.workspaceId, row.inputs.map(ref => ref.resource.id)],
  )).rows.map(entry => entry.asset_id));
  const visibleInputs: SnapshotRef[] = [];
  const allowedInputColumns = new Set<string>();
  for (const ref of row.inputs) {
    // The legacy GET only offers local references. The S6 list is the door of shared nodes.
    if(ref.resource.tenantId!==session.tenantId||ref.resource.workspaceId!==principal.workspaceId||ref.resource.kind!=='dataset')continue;
    if (!alive.has(ref.resource.id)) continue;
    const decision = await decisionFor(ref.resource.id);
    if (!readable(decision)) continue;
    visibleInputs.push(ref);
    for (const column of decision.allowedColumns) allowedInputColumns.add(column);
  }
  const allowedOutputColumns = new Set(primary.allowedColumns);
  const visibleOutputs = row.outputs.filter(ref => ref.resource.tenantId===session.tenantId&&ref.resource.workspaceId===principal.workspaceId&&ref.resource.kind==='dataset'&&ref.resource.id === row.dataset_id);
  const columns = row.columns.filter(pair => allowedInputColumns.has(pair.input) && allowedOutputColumns.has(pair.output));
  const redacted = visibleInputs.length !== row.inputs.length || columns.length !== row.columns.length;
  const policyVersion = await currentPolicyVersion(session, principal.workspaceId, rt.policy.versionKey);
  return assertValid<Lineage>('Lineage', {
    ref: lineageRef(session, principal.workspaceId, row.lineage_id),
    run: runRef(session, row.run_workspace_id??principal.workspaceId, row.run_id),
    attemptId: row.attempt_id,
    transformationDigest: row.transformation_digest,
    inputs: visibleInputs,
    outputs: visibleOutputs,
    columns,
    completeness: redacted && row.completeness === 'complete' ? 'partial' : row.completeness,
    observedAt: row.observed_at.toISOString(),
    policyVersion,
  });
}
