// The administration screens of the workspace (Account Console): only human administrator, without delegation, with the existing
// project policy (without parallel ACL). Those who do not pass receive 404 on the route, as in /v1/workspace-settings.
import { record, NO_POLICY } from '@datacube/audit';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';

/** Version of the policy that you released, or null (already audited as denied). */
export async function workspaceAdminGate(session: TenantSession, identity: ResolvedIdentity, policy: DecideOptions, requestId: string, audited: string, operation: 'read' | 'write'): Promise<string | null> {
  const p = identity.principal;
  if (identity.delegate || !p.groups.includes('admin')) {
    await record(session, { principal: p, operation: audited, resource: { kind: 'project', id: p.workspaceId }, decision: 'denied', policyVersion: NO_POLICY, requestId, payload: { reason: 'admin_required' } });
    return null;
  }
  const { decision } = await decideAndAudit(session, identity, { resource: { tenantId: p.tenantId, workspaceId: p.workspaceId, kind: 'project', id: p.workspaceId, version: 'current' }, operation, purpose: p.purpose }, { requestId }, policy);
  return decision.allow && decision.rowFilterDigest === null ? decision.policyVersion : null;
}
