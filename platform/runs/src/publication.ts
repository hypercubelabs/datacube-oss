// Publication of a run commit (DAT-36, A06): the actual implementation of the `CommitPublisher` extension point of DAT-34.
//
// Within the commit transaction, after fencing, leasing and status (worker.ts), this publisher:
//   1. checks the ESCOPO: the commit dataset is in `ExecutionSpec.outputs` (with spec basis) and is not run input;
//   2. checks the STAGING of the attempt: the manifesto recorded by the preparation (declared schema, digests, files), the objects (name within the
//      scope, size and SHA-256 reread) and the `validatedOutputDigest` commit; any divergence refuses, even if the body of the commit is consistent;
//   3. calls the logical catalog (`commitSnapshot`): current `write` policy, CAS logic by `expectedSnapshotId`, version, RECIBO, LINHAGEM (entrys of
//      Spec, run, output) and audit, and finally the physical CAS in Polaris (PolarisSnapshotPublisher), immediately before the COMMIT of the database;
//   4. Save the `dataset.snapshot_committed` event to the outbox. All in the same transaction: if any step fails, nothing of the commit persists.
//
// Order × COMMIT of the database: The physical catalogue is the last step before COMMIT (who knows how to publish again is the publisher, who is idempotent).
//   - before step 3: nothing was published;
//   - the physical CAS fails or is left unanswered: the transaction undoes; the physical pointer has not walked, or is read again in repetition (lost response);
//   - the process dies after the physical CAS and before the COMMIT: the database undoes; the physical pointer was a snapshot ahead of the logical catalog. `recover`
//     (called by the reconciler, before repeating the attempt) finds the snapshot by the run in the summary, redo this same commit (the publisher only confirms
//     the pointer) and concludes the run: exactly a snapshot, no new attempt;
//   - the COMMIT of the database happens and the answer is lost: the repetition with the same key returns the same receipt (worker.ts), without new snapshot.
//   - the attempt will be ABANDONADA (defaulted lease, limit, cancellation, permanent refusal of registration) after having advanced the physical pointer: `abandon` DEVOLVE o
//     `main` to the parent of the orphaned snapshot by compare-and-swap (assert-ref-snapshot-id = the orphan), removes the snapshot, audits and only then discards the staging and files.
//     If the CAS back fails, launch and the attempt is not abandoned. The orphan is never adopted: the logical record requires the current writing policy (repealed, does not apply).
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { CommitReceipt, ExecutionSpec, LogicalSchema, ResourceRef, SnapshotCommit, SnapshotRef } from '@datacube/contracts-ts';
import type { AbandonResult, CommitPublisher, PublishInput, PublishResult, RecoverInput, RequestContext } from './deps.ts';
import { executionIdentity } from './identity.ts';
import { noPublication } from './worker.ts';

/** Name of the manifesto that the preparation records in the trial staging, next to the output files. */
export const manifestName = 'commit-manifest.json';
/** The same limit for the publisher's (Iceberg's descriptor) and the worker's attempt. */
export const maxStagedOutputs = 256;

export interface StagedOutput {
  /** `<dataset>.parquet`. */
  name: string;
  size: number;
  sha256: string;
}

/**
 * * What the preparation (the only one that reads Parquet with PyArrow and runs Iceberg `stage`) attests after checking the output against the declared schema:
 * the files that the worker delivered, the snapshot he prepared ( logical id, base, Digest of the descriptor) and digest of the declared schema.
 */
export interface CommitManifest {
  version: 1;
  operation?: 'append' | 'replace_snapshot';
  runId: string;
  attemptId: string;
  dataset: string;
  snapshotId: string;
  expectedSnapshotId: string | null;
  metadataDigest: string;
  schemaDigest: string;
  outputs: StagedOutput[];
  outputDigest: string;
}

/** Digest of the output files: `validatedOutputDigest` of SnapshotCommit and `outputChecksums` of the receipt. */
export const outputsDigest = (outputs: readonly StagedOutput[]): string => digest({ outputs });
export const schemaDigest = (schema: LogicalSchema): string => digest(schema);

export function buildManifest(input: Omit<CommitManifest, 'version' | 'outputDigest'>): CommitManifest {
  return { version: 1, ...input, outputDigest: outputsDigest(input.outputs) };
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const outputName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.parquet$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Read the manifest and check the FORMA (nothing but it). Consistency with the commit is `checkStaged`. */
export function parseManifest(bytes: Uint8Array): CommitManifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!isRecord(raw) || Object.keys(raw).filter(key => key !== 'operation').sort().join() !== 'attemptId,dataset,expectedSnapshotId,metadataDigest,outputDigest,outputs,runId,schemaDigest,snapshotId,version' || raw.version !== 1) return null;
  if (raw.operation !== undefined && raw.operation !== 'append' && raw.operation !== 'replace_snapshot') return null;
  const text = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value);
  if (!text(raw.runId, idPattern) || !text(raw.attemptId, idPattern) || !text(raw.dataset, idPattern) || !text(raw.snapshotId, idPattern)) return null;
  if (raw.expectedSnapshotId !== null && !text(raw.expectedSnapshotId, idPattern)) return null;
  if (!text(raw.metadataDigest, digestPattern) || !text(raw.schemaDigest, digestPattern) || !text(raw.outputDigest, digestPattern)) return null;
  if (!Array.isArray(raw.outputs) || raw.outputs.length === 0 || raw.outputs.length > maxStagedOutputs) return null;
  const outputs: StagedOutput[] = [];
  for (const item of raw.outputs) {
    if (!isRecord(item) || Object.keys(item).sort().join() !== 'name,sha256,size') return null;
    if (!text(item.name, outputName) || !text(item.sha256, /^[a-f0-9]{64}$/) || typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size < 0) return null;
    outputs.push({ name: item.name, size: item.size, sha256: item.sha256 });
  }
  return { version: 1, ...(raw.operation ? { operation: raw.operation } : {}), runId: raw.runId, attemptId: raw.attemptId, dataset: raw.dataset, snapshotId: raw.snapshotId, expectedSnapshotId: raw.expectedSnapshotId as string | null, metadataDigest: raw.metadataDigest, schemaDigest: raw.schemaDigest, outputs, outputDigest: raw.outputDigest };
}

/** Object of the trial staging, as the storage gateway describes it (`sha256` is what stayed in the metadata on the recording). */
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

/** Staging by run and attempt (StorageGateway). `read` RECALCULA the SHA-256 of the content and refuses if it is not the object. */
export interface StagingPort {
  list(scope: AttemptScope): Promise<StagedObject[]>;
  read(object: StagedObject): Promise<Uint8Array>;
  /** Deletes the trial staging and files she has saved in the table. Only after `physical.revert`: the gateway refuses if the table still has its snapshot. */
  discard(scope: AttemptScope, dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>): Promise<void>;
}

export interface CommitInput {
  execution?:{policyVersion:string;resources:ResourceRef[]};
  operation?: 'append' | 'replace_snapshot';
  commit: SnapshotCommit;
  schema: LogicalSchema;
  format: 'iceberg';
  physicalBinding: ResourceRef;
  quality: 'passed';
  lineage: { transformationDigest: string; inputs: SnapshotRef[]; columns: Array<{ input: string; output: string }> };
}

/** The logical catalogue (`@datacube/catalog`): commitSnapshot launches the refusal instead of returning `Denied`. */
export interface CatalogPort {
  commit(session: TenantSession, identity: ResolvedIdentity, input: CommitInput, ctx: RequestContext): Promise<CommitReceipt>;
  /** The subject reads the entire table today: no line filter, no mask and with all columns. */
  readsInFull(session: TenantSession, identity: ResolvedIdentity, table: ResourceRef, ctx: RequestContext): Promise<boolean>;
  /** The receipt this run already has in the logical catalog for the dataset, if any. */
  receiptOfRun(session: TenantSession, workspaceId: string, datasetId: string, runId: string, runWorkspaceId?: string): Promise<CommitReceipt | null>;
}

/** The snapshot that the physical catalogue saves as published by a run (read from the snapshot summary in Polaris). */
export interface PhysicalCommit {
  snapshotId: string;
  metadataDigest: string;
  attemptId: string;
  fencingToken: number;
}

export interface PhysicalPort {
  published(dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>, runId: string): Promise<PhysicalCommit | null>;
  /**
   * * Undo what the attempt published in the physical catalogue without logical record: a single commit with the `assert-ref-snapshot-id` requirement (`main` is still the orphan
   * snapshot) that returns `main` to the parent (or removes ref, if the orphan was first) and removes the snapshot. Returns the undo, or null if the attempt has no snapshot. Launch if
   * the `main` is no longer the orphan (someone has advanced), if the catalog is out of the air or if there is more than one snapshot of the run.
   */
  revert(dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>, runId: string, attemptId: string): Promise<{ snapshotId: string; parentSnapshotId: string | null } | null>;
}

export interface PublicationPorts {
  catalog: CatalogPort;
  staging: StagingPort;
  physical: PhysicalPort;
}

const refused = (status: 403 | 409 | 422, code: 'forbidden' | 'snapshot_conflict' | 'invalid_schema', field: string, reason: 'denied' | 'conflict' | 'invalid'): Refusal => new Refusal(status, code, [{ field, reason }]);
const outOfScope = (field: string): Refusal => refused(403, 'forbidden', field, 'denied');
const invalidStaging = (field = 'staging'): Refusal => refused(422, 'invalid_schema', field, 'invalid');

/** Idempotence key of the commit of an attempt: the same on the route, the dispatcher and the recovery. */
export const commitKeyOf = (attemptId: string): string => `commit-${attemptId}`;

/** The commit to which the spec gives right: the dataset is in `outputs`, based on the spec, and is not input. Returns the declared output. */
function scopeOf(session: TenantSession, run: PublishInput['run'], commit: SnapshotCommit): ExecutionSpec['outputs'][number] {
  const { spec } = run;
  const same = commit.dataset.tenantId === session.tenantId && commit.dataset.kind === 'dataset';
  const output = same ? spec.outputs.find(candidate => candidate.resource.id === commit.dataset.id&&candidate.resource.workspaceId===commit.dataset.workspaceId&&candidate.resource.tenantId===commit.dataset.tenantId&&candidate.resource.version===commit.dataset.version) : undefined;
  // Outside the publishing scope: the dataset is not a declared output, or is also input from the run ("input used as output").
  if (!output || spec.inputs.some(input => input.resource.id === commit.dataset.id)) throw outOfScope('body.dataset');
  if (commit.runId !== run.run_id) throw outOfScope('body.runId');
  if (commit.expectedSnapshotId !== output.expectedSnapshot) throw refused(409, 'snapshot_conflict', 'body.expectedSnapshotId', 'conflict');
  return output;
}

/**
 * * The staging of the attempt must be exactly what the preparation attested: manifest with the same identity, same snapshot and same schema
 * declared; only scope files (`<dataset declarado>.parquet`), all listed, with size and SHA-256 checked (content is reread and hash recalculated).
 */
async function checkStaged(ports: PublicationPorts, session: TenantSession, input: Pick<PublishInput, 'run' | 'attempt'>, commit: SnapshotCommit, output: ExecutionSpec['outputs'][number]): Promise<CommitManifest> {
  const { run, attempt } = input;
  const scope: AttemptScope = { tenantId: session.tenantId, workspaceId: run.workspace_id, runId: run.run_id, attemptId: attempt.attempt_id };
  const objects = (await ports.staging.list(scope)).map(object => ({ ...object, name: object.key.slice(object.key.lastIndexOf('/') + 1) }));
  const manifestObject = objects.find(object => object.name === manifestName);
  if (!manifestObject) throw invalidStaging();
  const manifest = parseManifest(await ports.staging.read(manifestObject));
  if (!manifest || manifest.outputDigest !== outputsDigest(manifest.outputs)) throw invalidStaging();
  const mine = manifest.runId === run.run_id && manifest.attemptId === attempt.attempt_id && manifest.dataset === output.resource.id;
  const sameCommit = manifest.snapshotId === commit.newSnapshotId && manifest.expectedSnapshotId === commit.expectedSnapshotId && manifest.metadataDigest === commit.metadataDigest;
  if (!mine || !sameCommit) throw invalidStaging('body.metadataDigest');
  if (manifest.schemaDigest !== schemaDigest(output.schema)) throw invalidStaging('schema');
  if ((manifest.operation ?? 'append') !== (output.operation ?? 'append')) throw invalidStaging('operation');
  if (manifest.outputDigest !== commit.validatedOutputDigest) throw invalidStaging('body.validatedOutputDigest');
  const allowed = new Set(run.spec.outputs.map(declared => `${declared.resource.id}.parquet`));
  const data = objects.filter(object => object.name !== manifestName);
  // Archive out of scope in staging or manifesto: refused even if the manifesto list and receipt is consistent.
  if (data.some(object => !allowed.has(object.name)) || manifest.outputs.some(listed => !allowed.has(listed.name))) throw outOfScope('staging');
  if (data.length !== manifest.outputs.length || data.length > maxStagedOutputs) throw invalidStaging();
  for (const listed of manifest.outputs) {
    const object = data.find(candidate => candidate.name === listed.name);
    if (!object || object.size !== listed.size || object.sha256 !== listed.sha256) throw invalidStaging();
    await ports.staging.read(object);
  }
  return manifest;
}

/** Tell them the dataset has a new version. Who publishes outside a run (the writing back from ontology) uses the same event. */
export async function emitCommitted(session: TenantSession, run: Pick<PublishInput['run'], 'workspace_id' | 'trace_id' | 'run_id'>, receipt: CommitReceipt, cause: string): Promise<void> {
  const [output] = receipt.outputs;
  await session.query(
    `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
     VALUES ($1, $2, $3, $4, 'dataset.snapshot_committed', $5, $6, $7::jsonb)`,
    [
      session.tenantId, run.workspace_id, output!.resource.id, Number(/^v(\d+)$/.exec(output!.resource.version)?.[1] ?? 1), cause, run.trace_id,
      JSON.stringify({ resource: output!.resource, change: 'state_changed', digest: output!.digest, snapshotId: output!.snapshotId, runId: run.run_id, receiptId: receipt.id }),
    ],
  );
}

export function createSnapshotCommitPublisher(ports: PublicationPorts): CommitPublisher {
  async function commitOutputs(session: TenantSession, input: Pick<PublishInput, 'run' | 'attempt' | 'requestId' | 'readmit'>, commit: SnapshotCommit): Promise<PublishResult> {
    const { run, attempt } = input;
    const output = scopeOf(session, run, commit);
    await checkStaged(ports, session, input, commit, output);
    // The main spec was mounted by the server on admission: it is he who writes (the policy is now in force). The delegated service, if there was, is solved again and worth
    // the intersection; delegate who no longer solves the commit (closed failure).
    const identity = await executionIdentity(session, run.spec.principal, { refreshPrincipal:true });
    if (identity === null) throw new Refusal(403, 'policy_revoked', [{ field: 'run.outputs', reason: 'denied' }]);
    const policyVersion = input.readmit ? await input.readmit(identity, table => ports.catalog.readsInFull(session, identity, table, { requestId: input.requestId, traceId: run.trace_id })) : run.spec.policyVersion;
    const receipt = await ports.catalog.commit(session, identity, {
      execution:{policyVersion,resources:[...run.spec.inputs.map(i=>i.resource),...run.spec.outputs.map(o=>o.resource)]},
      commit,
      ...(output.operation ? { operation: output.operation } : {}),
      schema: output.schema,
      format: 'iceberg',
      physicalBinding: { tenantId: session.tenantId, workspaceId: output.resource.workspaceId, kind: 'iceberg-binding', id: `binding-${output.resource.id}`, version: 'v1' },
      quality: 'passed',
      // Lineing: the entries of the spec (snapshots that the catalog knows), run and try (on receipt) and output (the snapshot itself).
      lineage: { transformationDigest: run.spec.definitionDigest, inputs: run.spec.inputs, columns: [] },
    }, { requestId: input.requestId, traceId: run.trace_id });
    if (receipt.runId !== run.run_id || receipt.attemptId !== attempt.attempt_id || receipt.outputs.length !== 1) throw new Refusal(503, 'dependency_unavailable');
    await emitCommitted(session, run, receipt, input.requestId);
    return { outputs: receipt.outputs, outputChecksums: [commit.validatedOutputDigest], lineageEventId: receipt.lineageEventId };
  }

  return {
    async abandon(session, input: RecoverInput): Promise<AbandonResult> {
      const { run, attempt } = input;
      const [output] = run.spec.outputs;
      if (!output) return { reverted: null };
      const dataset = { tenantId: session.tenantId, workspaceId: output.resource.workspaceId, id: output.resource.id };
      // Existing Logic Record: Nothing is orphaned (run should have been completed by `recover`); it does not undo registered commit.
      if (await ports.catalog.receiptOfRun(session, output.resource.workspaceId, output.resource.id, run.run_id,run.workspace_id)) return { reverted: null };
      const reverted = await ports.physical.revert(dataset, run.run_id, attempt.attempt_id);
      await ports.staging.discard({ tenantId: session.tenantId, workspaceId: run.workspace_id, runId: run.run_id, attemptId: attempt.attempt_id }, dataset);
      return { reverted };
    },

    async publish(session, input) {
      // Run without declared outputs: the DAT-34 "without publication" commit, unchanged.
      if (input.run.spec.outputs.length === 0) return noPublication.publish(session, input);
      return commitOutputs(session, input, input.commit);
    },

    async recover(session, input: RecoverInput) {
      const { run, attempt } = input;
      const [output] = run.spec.outputs;
      if (!output) return null;
      const known = await ports.catalog.receiptOfRun(session, output.resource.workspaceId, output.resource.id, run.run_id,run.workspace_id);
      if (known) return { outputs: known.outputs, outputChecksums: known.outputChecksums, lineageEventId: known.lineageEventId };
      const physical = await ports.physical.published({ tenantId: session.tenantId, workspaceId: output.resource.workspaceId, id: output.resource.id }, run.run_id);
      if (!physical) return null;
      // The physical pointer walked through this run but the logical catalog did not record: only if it is from this attempt. Another would be inconsistency to
      // investigate, and a common exception (not a refusal) makes the ADIAR reconciliator attempt instead of following as if nothing had been published.
      if (physical.attemptId !== attempt.attempt_id) throw new RangeError('physical snapshot of another attempt of the same run');
      // The token fencing recorded in the snapshot summary must be that of this attempt: another would be a snapshot that this attempt did not publish.
      if (physical.fencingToken !== Number(attempt.fencing_token)) throw new RangeError('physical snapshot fencing token different from that of the attempt');
      const staged = await ports.staging.list({ tenantId: session.tenantId, workspaceId: run.workspace_id, runId: run.run_id, attemptId: attempt.attempt_id });
      const manifestObject = staged.find(object => object.key.endsWith(`/${manifestName}`));
      const manifest = manifestObject ? parseManifest(await ports.staging.read(manifestObject)) : null;
      // Without the manifesto, there is no way to prove what has been validated: nothing is concluded in silence (nor is it followed as if nothing had been published).
      if (!manifest || manifest.snapshotId !== physical.snapshotId || manifest.metadataDigest !== physical.metadataDigest) throw new RangeError('without the manifesto proving what has been validated');
      const commit: SnapshotCommit = {
        dataset: output.resource, expectedSnapshotId: output.expectedSnapshot, newSnapshotId: physical.snapshotId, metadataDigest: physical.metadataDigest, runId: run.run_id,
        attemptId: attempt.attempt_id, fencingToken: physical.fencingToken, idempotencyKey: commitKeyOf(attempt.attempt_id), validatedOutputDigest: manifest.outputDigest,
      };
      return commitOutputs(session, { run, attempt, requestId: input.requestId }, commit);
    },
  };
}
