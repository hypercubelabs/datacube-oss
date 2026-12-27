import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { FunctionOutput, FunctionParameter, OntologyFunctionExecution, PolicyDecision } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyService } from '@datacube/ontology';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import type { ActionsService } from '@datacube/actions';
import { appRef } from './model.ts';

export interface Context { requestId: string; traceId?: string }
/** DAT-266 (ONT-18): port for owner Functions, used by the Function widget. Without it, the widget responds 503. */
export interface AppFunctionsPort {
  /** Signature of the published version; null if it does not exist, has been deleted or the person cannot execute it. */
  inspect(s: TenantSession, who: ResolvedIdentity, functionId: string, version: string, ctx: Context): Promise<{ parameters: FunctionParameter[]; output: FunctionOutput; deprecated: boolean } | null>;
  /** Ask for the call of the fixed version with these arguments (dempotent by the key). */
  start(s: TenantSession, who: ResolvedIdentity, functionId: string, version: string, args: Record<string, unknown>, key: string, ctx: Context): Promise<OntologyFunctionExecution | Denied>;
  /** Execution of the person himself; Denied whether it is not hers or not. */
  execution(s: TenantSession, who: ResolvedIdentity, executionId: string, ctx: Context): Promise<OntologyFunctionExecution | Denied>;
  bind(s: TenantSession, workspaceId: string, functionId: string, binding: { id: string; name: string; version: string }): Promise<void>;
  unbind(s: TenantSession, workspaceId: string, functionId: string, consumerId: string): Promise<void>;
}
export interface AppsOptions {
  policy: DecideOptions;
  catalog: Pick<CatalogService, 'createAsset' | 'getAsset' | 'updateAsset' | 'readResult'> & Partial<Pick<CatalogService,'trashEntry'|'isAssetLive'>>;
  ontology: Pick<OntologyService, 'queryObjects' | 'countObjects'>;
  workshopOntology?: Pick<OntologyService, 'getObject' | 'facetObjects' | 'aggregateObjects' | 'geoObjects'>;
  objectViewOntology?: Pick<OntologyService,'objectViewType'|'objectViewWritable'|'objectViewBindingState'>;
  actions?: Pick<ActionsService, 'createProposal' | 'getProposal' | 'getDefinition'> & Partial<Pick<ActionsService,'admitActions'>>;
  queries: Pick<QueriesService, 'get' | 'run'>;
  functions?: AppFunctionsPort;
  now?: () => Date;
}
export type Runtime = AppsOptions & { now: () => Date };

/** The Foundation's asset confers exclusion and feeds the search; there is no SQL of another owner here. */
export async function access(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, operation: string, ctx: Context): Promise<PolicyDecision | Denied> {
  const asset = await rt.catalog.getAsset(s, identity, id, ctx);
  if (asset instanceof Denied || asset.kind !== 'app') return hidden();
  const { decision } = await decideAndAudit(s, identity, { resource: appRef(s, identity.principal.workspaceId, id, 'current'), operation, purpose: identity.principal.purpose }, ctx, rt.policy);
  // Apps has no semantics for row filter; do not silently ignore it.
  return decision.allow && decision.rowFilterDigest === null ? decision : hidden();
}

export async function audit(s: TenantSession, identity: ResolvedIdentity, id: string, operation: string, policyVersion: string, ctx: Context, payload: object): Promise<void> {
  await record(s, { principal: identity.principal, operation, resource: { kind: 'app', id }, decision: 'allowed', policyVersion, ...ctx, payload });
}
