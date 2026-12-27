// Run commit (DAT-36) ports on the logical catalog and storage: what `@datacube/runs` (createSnapshotCommitPublisher and input outputs)
// needs and this package knows how to do. It stays here, not in runs, so the execution does not depend on catalog or storage: it declares doors
// narrow and who mounts the process (API, dispatcher) connects the two ends. The types of doors are those of runs/src/publication.ts; the fitting is checked
// where they are connected.
import type { TenantSession } from '@datacube/db';
import { Denied, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { CommitReceipt, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import type { StorageGateway } from './gateway.ts';
import type { AttemptScope, StagedObject } from './gateway.ts';
import type { PolarisClient } from './iceberg.ts';
import { summaryKeys, tableIdentifier } from './naming.ts';
import { revertAttemptSnapshot } from './revert.ts';

/** Name of the snapshot summary field in which the publisher records commit (publisher.ts) fencing token. */
const fencingKey = 'datacube.fencing-token';

export interface CommitPorts {
  /** Admission: existence of the output dataset and snapshot-base of compare-and-swap. */
  outputs: { head(session: TenantSession, workspaceId: string, datasetId: string): Promise<{ snapshotId: string | null } | null> };
  publication: {
    catalog: {
      commit(session: TenantSession, identity: ResolvedIdentity, input: Parameters<CatalogService['commitSnapshot']>[2], ctx: { requestId: string; traceId?: string }): Promise<CommitReceipt>;
      readsInFull(session: TenantSession, identity: ResolvedIdentity, table: ResourceRef, ctx: { requestId: string; traceId?: string }): Promise<boolean>;
      receiptOfRun(session: TenantSession, workspaceId: string, datasetId: string, runId: string, runWorkspaceId?: string): Promise<CommitReceipt | null>;
    };
    staging: {
      list(scope: AttemptScope): Promise<StagedObject[]>;
      read(object: StagedObject): Promise<Uint8Array>;
      discard(scope: AttemptScope, dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>): Promise<void>;
    };
    physical: {
      published(dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>, runId: string): Promise<{ snapshotId: string; metadataDigest: string; attemptId: string; fencingToken: number } | null>;
      revert(dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>, runId: string, attemptId: string): Promise<{ snapshotId: string; parentSnapshotId: string | null } | null>;
    };
  };
}

export function commitPortsOf(storage: { gateway: StorageGateway; polaris: PolarisClient }, catalog: CatalogService): CommitPorts {
  return {
    outputs: { head: (session, workspaceId, datasetId) => catalog.datasetHead(session, workspaceId, datasetId) },
    publication: {
      catalog: {
        // The refusal becomes an exception: within the run commit the entire transaction is undone anyway.
        commit: async (session, identity, input, ctx) => unwrap(await catalog.commitSnapshot(session, identity, input, ctx)),
        async readsInFull(session, identity, table, ctx) {
          const access = await catalog.datasetAccess(session, identity, table.id, { ...ctx, datasetWorkspaceId: table.workspaceId });
          return !(access instanceof Denied) && access.unrestricted;
        },
        receiptOfRun: (session, workspaceId, datasetId, runId,runWorkspaceId) => catalog.receiptOfRun(session, workspaceId, datasetId, runId,runWorkspaceId),
      },
      staging: {
        list: scope => storage.gateway.listStaged(scope),
        read: object => storage.gateway.readStaged(object),
        // After `revert`: deletes the staging and try files in the table (the gateway refuses if the table still has snapshot of it, which is no longer the case).
        async discard(scope, dataset) {
          await storage.gateway.discardStaging(scope);
          await storage.gateway.discardAttempt(dataset, scope.runId, scope.attemptId);
        },
      },
      physical: {
        // What the physical guard catalog as published by a run, read from the snapshot summary. More than one snapshot of the same run, or incomplete summary, is
        // inconsistency: launches (the reconciler postpones the attempt instead of deciding in the dark).
        revert: (dataset, runId, attemptId) => revertAttemptSnapshot(storage.polaris, dataset, runId, attemptId),
        async published(dataset, runId) {
          const table = await storage.polaris.loadTable(tableIdentifier(dataset));
          if (!table) return null;
          const mine = table.snapshots.filter(snapshot => snapshot.summary[summaryKeys.runId] === runId);
          if (mine.length === 0) return null;
          if (mine.length > 1) throw new RangeError('more than one snapshot of the same run in the physical catalog');
          const summary = mine[0]!.summary;
          const fencingToken = Number(summary[fencingKey]);
          const snapshotId = summary[summaryKeys.snapshotId];
          const metadataDigest = summary[summaryKeys.metadataDigest];
          const attemptId = summary[summaryKeys.attemptId];
          if (!snapshotId || !metadataDigest || !attemptId || !Number.isSafeInteger(fencingToken) || fencingToken < 1) throw new RangeError('abstract of incomplete physical snapshot');
          return { snapshotId, metadataDigest, attemptId, fencingToken };
        },
      },
    },
  };
}
