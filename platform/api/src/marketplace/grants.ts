import {digest} from '@datacube/contracts-ts';
import type {Principal} from '@datacube/contracts-ts';
import {findMemberships} from '@datacube/identity';
import {catalogBindingAccess,publishPolicy} from '@datacube/policy';
import {executionIdentity} from '@datacube/runs';
import {audit} from './shared.ts';
import type {Context} from './shared.ts';
import type {Publication} from './sources.ts';

/** Called only after validating publication, consent and living authority under canonical locks. */
export async function recipientAllowed(c:Context,publication:Publication,principal:Principal){
 if(principal.tenantId!==c.s.tenantId||principal.workspaceId!==c.i.principal.workspaceId||principal.subjectKind!=='human'||principal.delegatedSubjectId)return false;
 const identity=await executionIdentity(c.s,principal,{refreshPrincipal:true});if(!identity)return false;
 for(const target of publication.targets){
  if(!(await findMemberships(c.s,principal.subjectId,target.workspaceId)).some(m=>m.state==='active'&&m.subjectKind==='human'))return false;
  if(!await catalogBindingAccess(c.s,identity,{tenantId:c.s.tenantId,workspaceId:target.workspaceId,kind:target.kind,id:target.id,version:'current'},'read'))return false;
 }
 return true;
}
export async function issueGrants(c:Context,publication:Publication,accessId:string,subjectId:string){
 for(const target of publication.targets){
  const policyId='marketplace-'+digest({accessId,workspaceId:target.workspaceId,kind:target.kind,id:target.id}).slice(7);
  await publishPolicy(c.s,{actor:c.i.principal,requestId:c.requestId},{policyId,workspaceId:target.workspaceId,subject:{kind:'human',id:subjectId},resource:{kind:target.kind,id:target.id},operations:target.operations,allowedColumns:target.columns});
  await c.s.query(`INSERT INTO dados.marketplace_grants(tenant_id,workspace_id,access_id,policy_workspace_id,policy_id,resource_kind,resource_id)
   VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[c.s.tenantId,c.i.principal.workspaceId,accessId,target.workspaceId,policyId,target.kind,target.id]);
 }
 await audit(c,'grant',accessId,true,{publication:digest(publication),targets:publication.targets.length});
}
interface GrantRow {policy_id:string;workspace_id:string;subject_kind:'human'|'service'|'group';subject_id:string;resource_kind:string;resource_id:string;operations:string[]}
/** Includes the derivatives grants recorded by preserveTableGovernance in each new_version. */
export async function revokeGrants(c:Context,filter:{accessId:string}|{listingId:string}){
 const byAccess='accessId'in filter,value=byAccess?filter.accessId:filter.listingId;
 const rows=(await c.s.query<GrantRow>(`SELECT p.policy_id,p.workspace_id,p.subject_kind,p.subject_id,p.resource_kind,p.resource_id,p.operations
  FROM dados.marketplace_grants g JOIN dados.marketplace_access a ON a.tenant_id=g.tenant_id AND a.workspace_id=g.workspace_id AND a.access_id=g.access_id
  JOIN fundacao.effective_policies p ON p.tenant_id=g.tenant_id AND p.workspace_id=g.policy_workspace_id AND p.policy_id=g.policy_id
  WHERE g.tenant_id=$1 AND g.workspace_id=$2 AND a.${byAccess?'access_id':'listing_id'}=$3
  AND (p.expires_at IS NULL OR p.expires_at>clock_timestamp()) ORDER BY p.workspace_id,p.policy_id`,[c.s.tenantId,c.i.principal.workspaceId,value])).rows;
 for(const row of rows)await publishPolicy(c.s,{actor:c.i.principal,requestId:c.requestId},{policyId:row.policy_id,workspaceId:row.workspace_id,subject:{kind:row.subject_kind,id:row.subject_id},resource:{kind:row.resource_kind,id:row.resource_id},operations:row.operations,expiresAt:new Date(0)});
 await audit(c,'revoke',value,true,{grants:rows.length});
}
