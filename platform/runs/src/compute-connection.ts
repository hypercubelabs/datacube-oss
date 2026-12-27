// K-A: same admission authorization, before revealing the external endpoint.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { authorize } from './access.ts';
import { computePermissionTarget } from './compute-management.ts';
import { getComputePool, getEngine } from './registry.ts';
import { accept, refuse } from './deps.ts';
import type { Deps, RequestContext } from './deps.ts';

export async function connectionPool(deps:Deps,s:TenantSession,i:ResolvedIdentity,id:string,c:RequestContext) {
  const target=await computePermissionTarget(s,i.principal.workspaceId,id);
  if(!target)return refuse(404,'not_found');
  const found=await getComputePool(s,i.principal.workspaceId,target.id??id,deps.now());
  if(!found||!await authorize(deps,s,i,found.pool.ref,'read',c))return refuse(404,'not_found');
  if(!await authorize(deps,s,i,found.pool.ref,'execute',c))return refuse(403,'forbidden');
  const engine=await getEngine(s,i.principal.workspaceId,found.pool.engine.id);
  if(!engine||engine.state!=='enabled'||engine.engine.dialect!=='duckdb')return refuse(422,'capability_unsupported');
  return accept(found);
}
