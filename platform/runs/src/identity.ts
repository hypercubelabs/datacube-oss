// IMPLEMENTATION Identity (DAT-39): Anyone running a run on behalf of someone (the dispatcher) needs to decide policy as the server has decided on admission, including with the service
// DELEGADO. The main of the ExecutionSpec guard only the delegate id (`delegatedSubjectId`, recorded on admission from the resolved identity); his groups are read again AGORA in
// membership (active and service account), then revoke the service cuts execution and policy is valid by the intersection of the subject with the delegate, who is responsible for the
// (policy/src/index.ts). If the delegate does not resolve (repeated membership, absent, of another type), returns null: whoever calls FALHA FECHADO, never falls for the entire access of the owner.
import type { TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { findMemberships } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';

export async function executionIdentity(session: TenantSession, principal: Principal, options: { refreshPrincipal?: boolean } = {}): Promise<ResolvedIdentity | null> {
  if (principal.tenantId !== session.tenantId) return null;
  if (options.refreshPrincipal) {
    const own = (await findMemberships(session, principal.subjectId, principal.workspaceId))
      .find(membership => membership.state === 'active' && membership.subjectKind === principal.subjectKind);
    if (!own) return null;
    principal = { ...principal, groups: own.groups };
  }
  let delegate: ResolvedIdentity['delegate'] = null;
  if (principal.delegatedSubjectId !== undefined) {
    const found = (await findMemberships(session, principal.delegatedSubjectId, principal.workspaceId))
      .find(membership => membership.state === 'active' && membership.subjectKind === 'service' && membership.workspaceId === principal.workspaceId);
    if (!found) return null;
    delegate = { subjectId: found.subjectId, groups: found.groups };
  }
  return { principal, delegate, token: { jti: null, sid: null, fingerprint: '0'.repeat(64), expiresAt: 0 } };
}
