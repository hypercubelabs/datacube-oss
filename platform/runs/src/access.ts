// Authorization of execution operations. Deny by default: run owner reads and cancels what is yours; anyone else with
// only policy rule (audited decision). Refuse returns 404 on run (does not reveal that it exists) and 403 on the rest.
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, isItemAdmin } from '@datacube/policy';
import type { ResourceRef } from '@datacube/contracts-ts';
import type { Deps, RequestContext } from './deps.ts';
import type { RunRow } from './store.ts';
import { runRef } from './store.ts';

/** Audited policy decision for the solved subject (with delegation is worth the intersection, as in the whole product). */
export async function authorize(deps: Deps, session: TenantSession, identity: ResolvedIdentity, resource: ResourceRef, operation: string, ctx: RequestContext): Promise<boolean> {
  const { decision } = await decideAndAudit(
    session, identity, { resource, operation, purpose: identity.principal.purpose },
    { requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}) }, deps.policy);
  if(decision.allow)return true;
  if(resource.kind==='compute_pool'&&resource.tenantId===session.tenantId&&resource.workspaceId===identity.principal.workspaceId&&await isItemAdmin(session,identity,'compute_pool')){
    await record(session,{principal:identity.principal,operation:'compute_pool.authorize',resource:{kind:resource.kind,id:resource.id},decision:'allowed',policyVersion:decision.policyVersion,requestId:ctx.requestId,payload:{operation,admin:true}});
    return true;
  }
  return false;
}

/** Who acts for real on the internal routes: the service account (the `act` of the delegation, or the subject himself). */
export const callerOf = (identity: ResolvedIdentity): string => identity.delegate?.subjectId ?? identity.principal.subjectId;

/** Owner, or `operation` rule of policy on the run. */
export async function canAccessRun(deps: Deps, session: TenantSession, identity: ResolvedIdentity, row: Pick<RunRow, 'run_id' | 'workspace_id' | 'subject_id'>, operation: 'read' | 'cancel', ctx: RequestContext): Promise<boolean> {
  if (row.subject_id === identity.principal.subjectId && identity.principal.workspaceId === row.workspace_id) {
    // With delegation the owner continues to need permission from the service: the intersection of the two.
    if (!identity.delegate) return true;
  }
  return authorize(deps, session, identity, runRef(session.tenantId, row), operation, ctx);
}
