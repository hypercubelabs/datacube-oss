// Common dependence on intake operations and policy decisions that guard them (the same form as the catalogue: decision audited in the transaction).
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { TenantSession } from '@datacube/db';
import type { CatalogService } from '@datacube/catalog';
import { Denied, hidden } from '@datacube/catalog';
import type { PolicyDecision, ResourceRef } from '@datacube/contracts-ts';
import { findMemberships } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import type { RunsService } from '@datacube/runs';
import { executionIdentity as resolveExecutionIdentity } from '@datacube/runs';
import type { StorageGateway } from '@datacube/storage';
import type { IngestionLimits } from './model.ts';

export interface IngestionContext {
  requestId: string;
  traceId?: string;
}

export interface Runtime {
  catalog: CatalogService;
  runs: RunsService;
  /** Storage Staging (DAT-33). Without it the upload answers 503: nothing is accepted without recording with the hash checked. */
  gateway: StorageGateway | null;
  policy: DecideOptions;
  limits: IngestionLimits;
  now: () => Date;
  /** Reference to the python-sandbox engine runtime published in the workspace (admission finds the engine by its digest). */
  runtimeRef: (tenantId: string, workspaceId: string) => ResourceRef;
}

export const connectorKind = 'connector';
export const ingestionKind = 'ingestion';

export const resourceOf = (session: TenantSession, workspaceId: string, kind: string, id: string, version = 'current'): ResourceRef => ({ tenantId: session.tenantId, workspaceId, kind, id, version });

/** Audited policy decision; allowed returns the decision, denied returns the specified refusal (404 by default: denied and nonexistent respond equal). */
export async function authorize(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, resource: ResourceRef, operation: string, context: IngestionContext, onDeny: () => Denied = hidden): Promise<PolicyDecision | Denied> {
  const { decision } = await decideAndAudit(
    session, identity, { resource, operation, purpose: identity.principal.purpose },
    context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId },
    { ...rt.policy, now: rt.now },
  );
  return decision.allow ? decision : onDeny();
}

/**
 * * With whom the load is executed: the Main recorded on the shipment (who sent or, after the decision on schema, who decided), RELIDO on membership now.
 * Repealed or nonexistent membership is `null` (the charge does not depart: the permission that was valid in the shipment has ended); The main session may
 * have already won, so the validity is that of a short execution of the system on his behalf. Never the identity of those who just read the receipt.
 */
export async function executionIdentity(session: TenantSession, principal: ResolvedIdentity['principal'], now: Date): Promise<ResolvedIdentity | null> {
  if (principal.tenantId !== session.tenantId) return null;
  const [membership] = await findMemberships(session, principal.subjectId, principal.workspaceId);
  if (!membership || membership.state !== 'active' || membership.subjectKind !== principal.subjectKind) return null;
  return resolveExecutionIdentity(session, { ...principal, groups: membership.groups, sessionExpiresAt: new Date(now.getTime() + 10 * 60_000).toISOString() });
}
