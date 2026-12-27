// Dependencies shared by the ontology operations, the snapshot reading port and the policy decision that guards each operation.
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { CatalogService } from '@datacube/catalog';
import { Denied, hidden } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { LogicalSchema, PolicyDecision, ResourceRef, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyTimingObserver } from './timing.ts';

export interface OntologyContext {
  requestId: string;
  traceId?: string;
  /** Only fixed and lasting stages; observer restricted to this call. */
  onTiming?: OntologyTimingObserver;
  /** DAT-248 (ONT-05): what outside the ontology guard ids of objects of type (proposals, comments, automations), informed by the owners. */
  keyDependents?: (typeId: string) => Promise<readonly { what: string; count: number }[]>;
}

export interface SnapshotRowsRequest {
  tenantId: string;
  workspaceId: string;
  dataset: ResourceRef;
  snapshot: SnapshotRef;
  schema: LogicalSchema;
  /** Only these columns in this order (default: all `schema` ones). The API reader accepts larger tables when reading few (DAT-345). */
  columns?: readonly string[];
}

/**
 * * Reading a dataset snapshot by PLATAFORMA CODE (the projection): all columns and rows, without policy, in batches. Each line is a vector of
 * TypedValue in the order of `schema.columns`. The object of exposing this data is the object, with the type policy, and never this reader.
 * The implementation of production (Parquet of Iceberg by the SQL engine) arrives with the task of the DuckDB engine; the package brings only
 * the port and a memory implementation for the tests (testing.ts). Without configured reader the projection is turned off.
 */
export interface SnapshotReader {
  read(request: SnapshotRowsRequest): AsyncIterable<TypedValue[][]>;
}

import type {InterfaceActionPort} from './interface-implementations.ts';

import type {BranchActionPort} from './branches.ts';

export interface Runtime {
  interfaceActions?: InterfaceActionPort;
  branchActions?: BranchActionPort;
  cursorKey: Uint8Array;
  policy: DecideOptions;
  catalog: CatalogService;
  reader: SnapshotReader | null;
  cursorTtlSeconds: number;
  /** Above how many objects publish a version leaves the work to the worker (projection.ts, leftToWorker). Standard 50,000. */
  publishObjects?: number;
  now: () => Date;
}

/** Reference to a session scope resource, in the form PolicyCheck requests. */
export function policyRef(session: TenantSession, workspaceId: string, kind: string, id: string, version = 'current'): ResourceRef {
  return { tenantId: session.tenantId, workspaceId, kind, id, version };
}

/**
 * * Audited policy decision (in the same transaction). Returns the decision when allowed; otherwise `Denied` with the refusal indicated
 * by `onDeny` (404 for an id-addressed appeal, 403 for creation).
 */
export async function authorize(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, resource: ResourceRef, operation: string, context: OntologyContext, onDeny: () => Denied = hidden): Promise<PolicyDecision | Denied> {
  const { decision } = await decideAndAudit(
    session,
    identity,
    { resource, operation, purpose: identity.principal.purpose },
    context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId },
    { ...rt.policy, now: rt.now },
  );
  return decision.allow ? decision : onDeny();
}
