// Common dependencies of execution operations and the types that sew them.
import { Refusal } from '@datacube/contracts-ts';
import type { Principal, ResourceRef, SecretRef, SnapshotCommit, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { DecideOptions } from '@datacube/policy';
import type { RunsConfig } from './config.ts';
import type { AttemptRow, RunRow } from './store.ts';

export type MetricDependencyGuard = (session: TenantSession, identity: import('@datacube/identity').ResolvedIdentity, dependencies: Array<{resource:import('@datacube/contracts-ts').ResourceRef;digest:string;requiredColumns:string[]}> | undefined, context: RequestContext) => Promise<boolean>;

/**
 * * Who confirms that a SecretRef can be used by a run. Returns the size of the value (bytes of UTF-8 text) when the revision exists,
 * has not been revoked and the vault can decipher it (has the installation key); null in any other case. Without key, the definition that
 * declares secret is refused on admission, rather than failing to execute. Implemented by @datacube/secrets (no dependency between packages).
 */
export interface SecretCatalog {
  lookup(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<{ bytes: number } | null>;
}

/**
 * * Who can tell, on admission, if an output dataset exists and where snapshot it is (the basis of the compare-and-swap commit).
 * Returns current snapshot (null: the dataset has not yet commit) or null if the dataset does not exist (or has been deleted).
 * Implemented on the logical catalogue (`commitPortsOf`, `@datacube/storage`); without it, definition declaring output is refused.
 */
export interface OutputCatalog {
  head(session: TenantSession, workspaceId: string, datasetId: string): Promise<{ snapshotId: string | null } | null>;
}

/**
 * * PONTO EXTENDMENT DAT-36. Called DENTRO of the commit transaction, after validating fencing, lease and state and before the run
 * turns `succeeded`: who publishes snapshots, records the receipt and the lineage does everything here, in the same transaction,
 * and returns what CommitReceipt loads. If launched, none of the commit persists (without partial receipt). The standard publisher
 * (noPublication) only accepts run without outputs; the real one is `createSnapshotCommitPublisher` (publication.ts).
 */
export interface CommitPublisher {
  publish(session: TenantSession, input: PublishInput): Promise<PublishResult>;
  /**
   * * The reconciler calls this before repeating or terminating a run attempt with exits whose lease won: the commit may have
   * happened (lost response, or the process died after the physical commit and before the COMMIT of the database). Returns the commit
   * result when it already happened (and if missing, completes the logical record) or null when nothing was published. Spins inside
   * a SAVEPOINT: if you launch, the reconciler undoes what she has written and leaves the attempt as it is for the next round.
   */
  recover?(session: TenantSession, input: RecoverInput): Promise<PublishResult | null>;
  /**
   * * The reconciler calls this before closing unsuccessfully (lost, limit, cancellation) an attempt to run with exits, and after `recover` has not completed the
   * commit: if the attempt advanced the physical pointer without the logical catalog having registered it, returns the `main` to the parent of the orphaned
   * snapshot by compare-and-swap (never adopts the orphan: this would circumvent the revocation), removes snapshot and discards staging and try files. If CAS
   * fails, launch: reconciler postpones and attempt is not abandoned. Without anything to undo, returns `reverted: null`.
   */
  abandon?(session: TenantSession, input: RecoverInput): Promise<AbandonResult>;
}

export interface AbandonResult {
  /** The orphaned physical snapshot that was undone (his logical id and the parent to which the `main` returned), or null if nothing had been published. */
  reverted: { snapshotId: string; parentSnapshotId: string | null } | null;
}

export interface RecoverInput {
  run: RunRow;
  attempt: AttemptRow;
  now: Date;
  requestId: string;
}

export interface PublishInput {
  run: RunRow;
  attempt: AttemptRow;
  commit: SnapshotCommit;
  now: Date;
  requestId: string;
  /**
   * * What the engine produced and does not fit in SnapshotCommit: the result of an SQL query (DAT-39). Only the dispatcher, in process, the delivery (the HTTP commit route does not take attachment),
   * and only the publisher of the engine that awaits it reads it; the digest of the annex is the `validatedOutputDigest` of the commit, which the publisher confers.
   */
  attachment?: unknown;
  /** Policy version with which the commit is accepted, for those who publish right before registering (readmit.ts). Without it is worth admission. */
  readmit?: (identity: ResolvedIdentity, readsInFull: (input: ResourceRef) => Promise<boolean>) => Promise<string>;
}

export interface PublishResult {
  outputs: SnapshotRef[];
  outputChecksums: string[];
  /** Id of the lineage event; without it the commit uses the `run.succeeded` event id of the outbox. */
  lineageEventId?: string;
}

export interface Deps {
  config: RunsConfig;
  now: () => Date;
  policy: DecideOptions;
  secrets: SecretCatalog | null;
  publisher: CommitPublisher;
  /** Output datasets for admission. null: definition declaring output is refused (closed failure). */
  outputs: OutputCatalog | null;
  /** Injected by the composition; avoid runs -> queries -> runs in module time. */
  metricDependencyGuard: MetricDependencyGuard | null;
}

export interface RequestContext {
  launchTrigger?: 'manual' | 'api';
  requestId: string;
  traceId?: string;
}

/** Result that loads the refusal instead of launching it: the route only launches after the transaction confirms the audit trail. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal };
export const accept = <T>(value: T): Outcome<T> => ({ ok: true, value });
export const refuse = (status: ConstructorParameters<typeof Refusal>[0], code: ConstructorParameters<typeof Refusal>[1], details: ConstructorParameters<typeof Refusal>[2] = []): Outcome<never> => ({ ok: false, refusal: new Refusal(status, code, details) });

/** Service account that withdraws, renews and confirms attempts. `workerId` is just an instance label. */
export interface ServiceActor {
  subjectId: string;
  workerId: string;
}

/** The system's main synthetic (reconciliation) for the audit trail. */
export function systemPrincipal(tenantId: string, workspaceId: string, subjectId: string, now: Date, purpose = 'maintenance'): Principal {
  return { tenantId, workspaceId, subjectId, subjectKind: 'service', groups: [], purpose, sessionExpiresAt: new Date(now.getTime() + 3_600_000).toISOString() };
}
