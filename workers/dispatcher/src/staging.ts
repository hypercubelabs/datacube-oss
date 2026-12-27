// Preparation of outputs from an attempt (DAT-36): what the dispatcher does with the files that the worker delivered, before asking for commit.
//   1. scope: only `<dataset declarado>.parquet` (any other name, or the lack of the declared, refuses the attempt);
//   2. staging by run/attempt: each file goes to storage with the SHA-256 checked (the worker continues without network; the person who talks to S3 is the dispatcher);
//   3. `stage`: Iceberg adapter (PyArrow/PyIceberg, platform's trusted code) reads Parquet, CONFERE the schema against declared and records
//      data, manifests and snapshot descriptor without moving the ref `main`;
//   4. commit manifesto in staging: what has been validated (files, declared schema, snapshot and descriptor digest). It is he who publishes the
//      `@datacube/runs` rereads, within the commit transaction, to only publish what has passed through here.
// None of this publishes: the commit is the one who publishes (CAS logical and physical in the same transaction).
import { createHash } from 'node:crypto';
import { digest } from '../../../platform/contracts-ts/src/canonical.ts';
import type { ExecutionSpec, SnapshotCommit, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import { buildManifest, commitKeyOf, manifestName, maxStagedOutputs, schemaDigest } from '../../../platform/runs/src/index.ts';
import type { StorageGateway } from '../../../platform/storage/src/index.ts';
import type { SandboxFile } from './sandbox.ts';

export interface PrepareInput {
  tenantId: string;
  workspaceId: string;
  runId: string;
  attemptId: string;
  fencingToken: number;
  spec: ExecutionSpec;
  files: SandboxFile[];
}

/** The attempt cannot publish what it produced (outside the scope, schema that does not confer, basis that changed): deterministic, repeating would give the same. */
export class PreparationRejected extends Error {
  readonly reason: 'out_of_scope' | 'missing_output' | 'schema_mismatch' | 'base_changed' | 'too_large';
  constructor(reason: PreparationRejected['reason']) {
    super(`exit refused: ${reason}`);
    this.name = 'PreparationRejected';
    this.reason = reason;
  }
}

export interface OutputPreparer {
  /** Saves to the staging, prepares the snapshot and returns the `SnapshotCommit` ready for commit route. Launches PreparationRejected or infrastructure error. */
  prepare(input: PrepareInput): Promise<SnapshotCommit>;
  /** Cleanup of what ESTA attempt left and did not publish (saging and files in the table). Never deletes what was published. */
  discard(scope: { tenantId: string; workspaceId: string; runId: string; attemptId: string }, spec: ExecutionSpec): Promise<void>;
}

/** Request of the `stage` adapter (the form of adapters/engines/iceberg-publisher) and the answers that the dispatcher understands. */
interface StageBase {
  operation?: 'append' | 'replace_snapshot';
  dataset: { tenantId: string; workspaceId: string; kind: string; id: string; version: string };
  runId: string;
  attemptId: string;
  snapshotId: string;
  expectedSnapshotId: string | null;
  schema: ExecutionSpec['outputs'][number]['schema'];
}

/** Saves a lot of lines; the promise only comes back when the adapter consumed enough to receive more. */
export type RowWriter = (rows: TypedValue[][]) => Promise<void>;

/** Exclusive entries: workinger file on base64, typed lines of internal materialization, or `feed`, which writes them in batches without joining them (DAT-345). */
export type StageRequest = StageBase & (
  | { parquet: string; rows?: never; feed?: never }
  | { rows: TypedValue[][]; parquet?: never; feed?: never }
  | { feed: (write: RowWriter) => Promise<void>; rows?: never; parquet?: never }
);

export type StageResult = { ok: true; metadataDigest: string } | { ok: false; error: 'schema_mismatch' | 'base_mismatch' | 'attempt_already_staged' | 'too_large' };

/** Runs the `stage` adapter. In production is Python process; in tests, a stunt. Infrastructure failure launches. */
export type StageFn = (request: StageRequest) => Promise<StageResult>;

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function createOutputPreparer(options: { gateway: StorageGateway; stage: StageFn }): OutputPreparer {
  const { gateway, stage } = options;
  return {
    async prepare(input) {
      const { spec } = input;
      const output = spec.outputs[0];
      if (!output || spec.outputs.length !== 1) throw new PreparationRejected('out_of_scope');
      const expected = `${output.resource.id}.parquet`;
      // 1. Scope: nothing but what is declared, and the declared must exist.
      if (input.files.length > maxStagedOutputs || input.files.some(file => file.name !== expected)) throw new PreparationRejected('out_of_scope');
      const file = input.files.find(candidate => candidate.name === expected);
      if (!file) throw new PreparationRejected('missing_output');
      const scope = { tenantId: input.tenantId, workspaceId: input.workspaceId, runId: input.runId, attemptId: input.attemptId };
      // 2. Stagging with the hash conferred (the gateway rereads the recorded object and recalculates).
      const staged = await gateway.putStaged(scope, file.name, file.bytes, sha256(file.bytes));
      // 3. The adapter confers schema and prepares snapshot. Logical id is by attempt: two attempts never dispute the same.
      const snapshotId = `snapshot-${input.attemptId}`;
      const staging = await stage({
        ...(output.operation ? { operation: output.operation } : {}),
        dataset: output.resource, runId: input.runId, attemptId: input.attemptId, snapshotId, expectedSnapshotId: output.expectedSnapshot, schema: output.schema,
        parquet: Buffer.from(file.bytes).toString('base64'),
      });
      if (!staging.ok) {
        if (staging.error === 'schema_mismatch') throw new PreparationRejected('schema_mismatch');
        if (staging.error === 'base_mismatch') throw new PreparationRejected('base_changed');
        if (staging.error === 'too_large') throw new PreparationRejected('too_large');
        throw new Error('the attempt already had a snapshot prepared');
      }
      // 4. The manifest is the last recorded object: it only exists after everything has passed.
      const manifest = buildManifest({
        ...(output.operation ? { operation: output.operation } : {}),
        runId: input.runId, attemptId: input.attemptId, dataset: output.resource.id, snapshotId, expectedSnapshotId: output.expectedSnapshot, metadataDigest: staging.metadataDigest,
        schemaDigest: schemaDigest(output.schema), outputs: [{ name: file.name, size: staged.size, sha256: staged.sha256 }],
      });
      const body = Buffer.from(JSON.stringify(manifest));
      await gateway.putStaged(scope, manifestName, body, sha256(body));
      return {
        dataset: output.resource, expectedSnapshotId: output.expectedSnapshot, newSnapshotId: snapshotId, metadataDigest: staging.metadataDigest, runId: input.runId,
        attemptId: input.attemptId, fencingToken: input.fencingToken, idempotencyKey: commitKeyOf(input.attemptId), validatedOutputDigest: manifest.outputDigest,
      };
    },

    async discard(scope, spec) {
      await gateway.discardStaging(scope);
      for (const output of spec.outputs) {
        // Refuses (IntegrityError) if the table has snapshot of this attempt: what was published is never discarded here.
        await gateway.discardAttempt(output.resource, scope.runId, scope.attemptId).catch(() => undefined);
      }
    },
  };
}

/** Digest of what the worker delivered, to the dispatcher track (never content). */
export const filesDigest = (files: SandboxFile[]): string => digest(files.map(file => ({ name: file.name, size: file.bytes.length, sha256: sha256(file.bytes) })));
