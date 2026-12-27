// Dependencies shared by the operations of the catalogue and the policy decision that keeps them.
import { decideCatalogAndAudit } from '@datacube/policy';
import type { CanonicalCatalog } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { TenantSession } from '@datacube/db';
import type { PolicyDecision, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import type { SnapshotPublisher } from './publisher.ts';
import type { TableStorageDetails } from './table-details.ts';
import type { SqlPolicyFunctions } from './data-policies.ts';
import type { NamespaceVolumes } from './namespace-governance.ts';
import { Denied, hidden } from './outcome.ts';
import { catalogContextCurrent } from './catalog-context.ts';

export interface CatalogContext {
  requestId: string;
  traceId?: string;
  /** Internal context solved by the Catalog; never comes from HTTP body. Main preserves consumer workspace. */
  catalogScope?: CanonicalCatalog;
  /** Address of a dataset reference previously captured by the caller service. */
  datasetWorkspaceId?: string;
  /** Only the detail GET requests physical I/O; search and resolution of names remain local. */
  includeStorageDetails?: boolean;
  /** Metadata only (table details): ABAC policy conflict does not hide the table of those who need corrigi-lo; no line exits. */
  metadataOnly?: boolean;
  /**
   * * Scheme of the table that the dataset will be (`catalog.schema`). As in Datacube Catalog, CREATE TABLE in this scheme is enough to create its dataset:
   * createAsset itself checks the `create` operation in the scheme when dataset creation in workspace is missing. It never comes from the HTTP body.
   */
  tableSchema?: { catalog: string; schema: string };
}

export const catalogWorkspace=(identity:ResolvedIdentity,context:CatalogContext):string=>context.catalogScope?.storageWorkspaceId??identity.principal.workspaceId;

export interface Runtime {
  assetTrashDependents?: Map<string,AssetTrashDependent>;
  namespaceDependents?: Map<string,NamespaceDependent>;
  tableDetails?: TableStorageDetails;
  namespaceVolumes?: NamespaceVolumes;
  sqlFunctions?:SqlPolicyFunctions;
  cursorKey: Uint8Array;
  policy: DecideOptions;
  publisher: SnapshotPublisher | null;
  /** Validity of the result cursor in seconds (30 to 3600). */
  cursorTtlSeconds: number;
  /** Snapshot retention confirmed in days. */
  snapshotRetentionDays: number;
  now: () => Date;
}
export interface AssetTrashDependent {
 beforeRestoreBatch?(session:TenantSession,identity:ResolvedIdentity,assets:readonly {kind:string;id:string}[],context:CatalogContext):Promise<void>;
 beforeTrash(session:TenantSession,identity:ResolvedIdentity,asset:{kind:string;id:string},context:CatalogContext):Promise<void>;
}
/** Trusted port of another owner: participates in the same transaction/lock of namespace. */
export interface NamespaceDependent {
 afterRename?(session:TenantSession,identity:ResolvedIdentity,scope:{catalog:string;schema?:string},next:string,context:CatalogContext):Promise<void>;
 beforeDelete(session:TenantSession,identity:ResolvedIdentity,scope:{catalog:string;schema?:string},force:boolean,context:CatalogContext&{namespacePolicyVersion:string}):Promise<void>;
}

/** Reference to a session scope resource, in the form PolicyCheck requests. */
export function resourceRef(session: TenantSession, workspaceId: string, kind: string, id: string, version = 'current'): ResourceRef {
  return { tenantId: session.tenantId, workspaceId, kind, id, version };
}

/**
 * * Audited policy decision (in the same transaction). Returns the decision when allowed; otherwise `Denied` with the
 * refusal indicated by `onDeny` (404 for an id-addressed appeal, 403 for creation).
 */
export async function authorize(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, resource: ResourceRef, operation: string, context: CatalogContext, onDeny: () => Denied = hidden): Promise<PolicyDecision | Denied> {
  if(!await catalogContextCurrent(session,context))return hidden();
  const { decision } = await decideCatalogAndAudit(
    session,
    identity,
    { resource, operation, purpose: identity.principal.purpose },
    context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId },
    { ...rt.policy, now: rt.now },
  );
  return decision.allow ? decision : onDeny();
}
