import {Denied,hidden} from '@datacube/catalog';
import {digest} from '@datacube/contracts-ts';
import type {ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {parseTypeVersion,typeIdPattern} from './ids.ts';
import {typeAccess} from './query.ts';
import {freshnessOf} from './freshness.ts';
import type {OntologyContext,Runtime} from './runtime.ts';

/** Private reading frontier: including empty consultations depend on ACL and current projection. */
export async function queryEvidence(rt:Runtime,s:TenantSession,i:ResolvedIdentity,type:ResourceRef,ctx:OntologyContext):Promise<{digest:string}|Denied>{
  if(type.tenantId!==s.tenantId||type.workspaceId!==i.principal.workspaceId||type.kind!=='object-type'||!typeIdPattern.test(type.id))return hidden();
  const version=type.version==='current'?undefined:parseTypeVersion(type.version);
  if(version===null)return hidden();
  const access=await typeAccess(rt,s,i,type.id,version,'read',ctx);
  if(access instanceof Denied)return access;
  const freshness=await freshnessOf(rt.catalog,s,i.principal.workspaceId,access.head);
  if(freshness.state!=='fresh')return hidden();
  return {digest:digest({type:{id:access.row.type_id,version:access.row.version_no,definition:access.row.definition},
    columns:[...access.decision.allowedColumns].sort(),filter:access.decision.rowFilterDigest,rowFilter:access.rowFilter,
    obligations:[...access.decision.obligations].sort(),purpose:access.decision.purpose,sourceVector:freshness.vectorDigest})};
}
