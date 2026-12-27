// Package Facade: Connects the configuration, clock, policy and extension points (secrets, commit publisher) to
// operations. Each method rotates DENTRO from a tenant transaction opened by caller (withTenant/withIdentity).
import { requireServerless } from './serverless-defaults.ts';
import type { ServerlessWorkload } from './serverless-defaults.ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { DecideOptions } from '@datacube/policy';
import type { CancelRequest, ExecutionRequest, ExecutionSpec, Lease, SnapshotCommit } from '@datacube/contracts-ts';
import { claimWithComputePolicy } from './compute-claim.ts';
import { connectionPool } from './compute-connection.ts';
import { physicalRunListing, mayCancelPhysicalRun } from './run-listing.ts';
import { reconcileComputePools } from './compute-lifecycle.ts';
import { manageComputePool, transferComputePoolOwner } from './compute-management.ts';
import { listComputeSizes } from './compute-limits.ts';
import type { ComputeAction, ComputeWriteContext } from './compute-management.ts';
import { cancelRun,cancelRevokedRun,cancelBoundRun } from './cancel.ts';
import { getComputePoolDetail, listComputePools, listEngines } from './compute-read.ts';
import type { ComputePageQuery } from './compute-read.ts';
import type { CancelContext } from './cancel.ts';
import { resolveRunsConfig } from './config.ts';
import type { RunsConfig } from './config.ts';
import type { CommitPublisher, Deps, MetricDependencyGuard, OutputCatalog, RequestContext, SecretCatalog, ServiceActor } from './deps.ts';
import { getRunTimedOut, getAttempt, getEngineCapabilities, getPool, getRun, listRuns } from './read.ts';
import { listQueryRuns } from './query-history.ts';
import { datasetInsights } from './dataset-insights.ts';
import type { DatasetInsightsPorts } from './dataset-insights.ts';
import { listLineage, hasLineageRun, prefetchDatasetLineage } from './lineage.ts';
import type { LineageFilter,LineagePorts } from './lineage.ts';
import type { QueryRunFilter } from './query-history.ts';
import { reconcileExpired } from './reconcile.ts';
import { requestCapacity, submitRun, submitSpec } from './submit.ts';
import type { SubmitContext } from './submit.ts';
import { commitAttempt, finishAttempt, heartbeat, noPublication } from './worker.ts';
import { completeCachedQuery } from './cached.ts';
import { getSubmittedSpec } from './submitted-spec.ts';
import type { CommitContext, FinishReport } from './worker.ts';
import { validateMetricDependencies } from '@datacube/queries/metric-guard';

export interface RunsServiceOptions {
  config?: Partial<RunsConfig>;
  now?: () => Date;
  /** Policy version key, validity of decisions (the same as API). */
  policy: DecideOptions;
  /** Confirms that the SecretRefs that the definition states exist. Without this, a secret definition is refused (closed failure). */
  secrets?: SecretCatalog | null;
  /** DAT-36 extension point (snapshot, receipt and lineage). Pattern: no publication. */
  publisher?: CommitPublisher;
  /** Output datasets on admission (existence, permission and snapshot-base). Default: none; definition declaring output is refused. */
  outputs?: OutputCatalog | null;
  metricDependencyGuard?: MetricDependencyGuard | null;
}

export function createRunsService(options: RunsServiceOptions) {
  const deps: Deps = {
    config: resolveRunsConfig(options.config),
    now: options.now ?? (() => new Date()),
    policy: options.policy,
    secrets: options.secrets ?? null,
    publisher: options.publisher ?? noPublication,
    outputs: options.outputs ?? null,
    metricDependencyGuard: options.metricDependencyGuard ?? ((session, identity, dependencies, context) => validateMetricDependencies(session, identity, dependencies, options.policy, context)),
  };
  return {
    config: deps.config,
    connectionPool:(s:TenantSession,i:ResolvedIdentity,id:string,c:RequestContext)=>connectionPool(deps,s,i,id,c),
    listingSource:physicalRunListing(deps),
    mayCancel:(s:TenantSession,i:ResolvedIdentity,id:string,c:RequestContext)=>mayCancelPhysicalRun(deps,s,i,id,c),
    datasetInsights: (s:TenantSession,i:ResolvedIdentity,root:import('@datacube/contracts-ts').ResourceRef,ports:DatasetInsightsPorts,ctx:RequestContext) => datasetInsights(deps,s,i,root,ports,ctx),
    listLineage: (s:TenantSession,i:ResolvedIdentity,root:import('@datacube/contracts-ts').ResourceRef,q:LineageFilter,ports:LineagePorts,ctx:RequestContext) => listLineage(deps,s,i,root,q,ports,ctx),
    /** DAT-241: Execution facts of several datasets in a query only, for the following listLineage of the same transaction. */
    prefetchDatasetLineage: (s:TenantSession,roots:readonly import('@datacube/contracts-ts').ResourceRef[]) => prefetchDatasetLineage(s,roots),
    hasLineageRun: (s:TenantSession,i:ResolvedIdentity,root:import('@datacube/contracts-ts').ResourceRef,runId:string,describe:LineagePorts['describe'],runWorkspaceId?:string) => hasLineageRun(s,i,root,runId,describe,runWorkspaceId),
    manageComputePool: (session: TenantSession, identity: ResolvedIdentity, action: ComputeAction, id: string | null, body: unknown, ctx: ComputeWriteContext) => manageComputePool(deps,session,identity,action,id,body,ctx),
    /** DAT-279 (CMP-09): SQL warehouse Assign new owner. */
    transferComputePoolOwner: (session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, ctx: ComputeWriteContext) => transferComputePoolOwner(deps,session,identity,id,body,ctx),
    /** DAT-279 (CMP-07): Form sizes and what the installation accepts for the engine. */
    listComputeSizes: (session: TenantSession, identity: ResolvedIdentity, engineId: string, ctx: RequestContext) => listComputeSizes(deps,session,identity,engineId,ctx),
    now: deps.now,
    // Client routes (user session). Return Outcome: The route launches the refusal only after the audit commit.
    requestCapacity: (s:TenantSession,i:ResolvedIdentity,runtime:import('@datacube/contracts-ts').ResourceRef,ctx:RequestContext) => requestCapacity(deps,s,i,runtime,ctx),
    /** Default Interactive/Automated Compute: Whoever starts a load without chosen compute checks here before admitting. */
    requireServerless: (session: TenantSession, identity: ResolvedIdentity, workload: ServerlessWorkload, ctx: RequestContext) => requireServerless(deps, session, identity, workload, ctx),
    submit: (session: TenantSession, identity: ResolvedIdentity, request: ExecutionRequest, ctx: SubmitContext) => submitRun(deps, session, identity, request, ctx),
    completeCachedQuery: (session: TenantSession, identity: ResolvedIdentity, runId: string, expectedRevision: number, origin: import('./cached.ts').CachedOrigin, clone: (newRun: import('@datacube/contracts-ts').ResourceRef, spec: ExecutionSpec) => Promise<boolean>, ctx: SubmitContext) => completeCachedQuery(deps, session, identity, runId, expectedRevision, origin, clone, ctx),
    getSubmittedSpec: (session: TenantSession, identity: ResolvedIdentity, runId: string) => getSubmittedSpec(session, identity, runId),
    getRun: (session: TenantSession, identity: ResolvedIdentity, runId: string, ctx: RequestContext) => getRun(deps, session, identity, runId, ctx),
    listRuns: (session: TenantSession, identity: ResolvedIdentity, query: { status?: string; limit?: number; cursor?: string }, ctx: RequestContext) => listRuns(deps, session, identity, query, ctx),
    listQueryRuns: (session: TenantSession, identity: ResolvedIdentity, query: QueryRunFilter, ctx: RequestContext) => listQueryRuns(deps, session, identity, query, ctx),
    timedOut: (s:TenantSession,i:ResolvedIdentity,id:string,c:RequestContext)=>getRunTimedOut(deps,s,i,id,c),
    getAttempt: (session: TenantSession, identity: ResolvedIdentity, runId: string, attemptId: string, ctx: RequestContext) => getAttempt(deps, session, identity, runId, attemptId, ctx),
    cancel: (session: TenantSession, identity: ResolvedIdentity, runId: string, body: CancelRequest, ctx: CancelContext) => cancelRun(deps, session, identity, runId, body, ctx),
    cancelRevoked: (s:TenantSession,ws:string,id:string,expected:Pick<import('@datacube/contracts-ts').Principal,'subjectId'|'subjectKind'>,ctx:RequestContext)=>cancelRevokedRun(deps,s,ws,id,expected,ctx),
    cancelBound: (s:TenantSession,ws:string,id:string,expected:{subjectId:string;specDigest:string;poolId:string},ctx:RequestContext)=>cancelBoundRun(deps,s,ws,id,expected,ctx),
    getEngineCapabilities: (session: TenantSession, identity: ResolvedIdentity, engineId: string, ctx: RequestContext) => getEngineCapabilities(deps, session, identity, engineId, ctx),
    getComputePool: (session: TenantSession, identity: ResolvedIdentity, poolId: string, ctx: RequestContext) => getPool(deps, session, identity, poolId, ctx),
    listComputePools: (session: TenantSession, identity: ResolvedIdentity, query: ComputePageQuery, ctx: RequestContext) => listComputePools(deps, session, identity, query, ctx),
    getComputePoolDetail: (session: TenantSession, identity: ResolvedIdentity, poolId: string, query: ComputePageQuery, ctx: RequestContext) => getComputePoolDetail(deps, session, identity, poolId, query, ctx),
    listEngines: (session: TenantSession, identity: ResolvedIdentity, query: ComputePageQuery, ctx: RequestContext) => listEngines(deps, session, identity, query, ctx),
    // Internal routes (service account) and dispatcher.
    submitSpec: (session: TenantSession, identity: ResolvedIdentity, engineId: string, spec: ExecutionSpec, ctx: SubmitContext, engineRevision?: number) => submitSpec(deps, session, identity, engineId, spec, ctx, engineRevision),
    claim: (session: TenantSession, actor: ServiceActor, claimOptions: { engineId?: string; requestId: string; availableMemoryBytes?: number; readyPools?:{workspaceId:string;poolId:string}[] }) => claimWithComputePolicy(deps, session, actor, claimOptions),
    heartbeat: (session: TenantSession, actor: ServiceActor, workspaceId: string, runId: string, lease: Lease, ifMatch?: number) => heartbeat(deps, session, actor, workspaceId, runId, lease, ifMatch),
    finish: (session: TenantSession, actor: ServiceActor, workspaceId: string, runId: string, report: FinishReport, ctx: RequestContext) => finishAttempt(deps, session, actor, workspaceId, runId, report, ctx),
    commit: (session: TenantSession, actor: ServiceActor, workspaceId: string, runId: string, body: SnapshotCommit, ctx: CommitContext) => commitAttempt(deps, session, actor, workspaceId, runId, body, ctx),
    reconcile: async (session: TenantSession, reconcileOptions: { requestId: string; limit?: number }) => {
      const workspaces = (await session.query<{workspace_id:string}>('SELECT DISTINCT workspace_id FROM fundacao.compute_pools WHERE tenant_id=$1 ORDER BY workspace_id',[session.tenantId])).rows;
      for (const row of workspaces) await reconcileComputePools(session,row.workspace_id,deps.now());
      const report = await reconcileExpired(deps,session,reconcileOptions);
      for (const row of workspaces) await reconcileComputePools(session,row.workspace_id,deps.now());
      return report;
    },
  };
}

export type RunsService = ReturnType<typeof createRunsService>;
