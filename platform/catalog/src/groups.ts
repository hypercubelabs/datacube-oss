// Nested groups (DAT-102b): who is a member of a child group is a parent member, transiently. Used by is_account_group_member() and is_member().
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';
import { identityWorkspace } from '@datacube/identity';

export { expandNestedGroups } from '@datacube/policy';
import { expandNestedGroups } from '@datacube/policy';
const idOk=(v:string)=>/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
export async function listGroupNesting(s:TenantSession,workspaceId:string){
  return (await s.query<{parent_group:string;child_group:string;created_by:string;created_at:Date}>('SELECT * FROM dados.group_nesting WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY parent_group,child_group',[s.tenantId,workspaceId])).rows
    .map(r=>({parent:r.parent_group,child:r.child_group,createdBy:r.created_by,createdAt:new Date(r.created_at).toISOString()}));
}
/** Workspace administrator only; both groups need to exist; cycle is refused (409). */
export async function setGroupNesting(s:TenantSession,workspaceId:string,actor:string,admin:boolean,parent:string,child:string,add:boolean){
  if(!admin)throw new Refusal(403,'forbidden');
  if(!idOk(parent)||!idOk(child)||parent===child)throw new Refusal(400,'invalid_schema');
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`group-nesting\n${s.tenantId}\n${workspaceId}`]);
  await identityWorkspace(s,workspaceId);
  const known=(await s.query<{group_id:string}>("SELECT group_id FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=ANY($3::text[]) AND NOT deleted",[s.tenantId,workspaceId,[parent,child]])).rows.length;
  if(known!==2)throw new Refusal(404,'not_found');
  if(add){
    // The child cannot contain the parent (cycle) anymore.
    if((await descendants(s,workspaceId,child)).has(parent))throw new Refusal(409,'revision_conflict');
    await s.query('INSERT INTO dados.group_nesting(tenant_id,workspace_id,parent_group,child_group,created_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[s.tenantId,workspaceId,parent,child,actor]);
  }else await s.query('DELETE FROM dados.group_nesting WHERE tenant_id=$1 AND workspace_id=$2 AND parent_group=$3 AND child_group=$4',[s.tenantId,workspaceId,parent,child]);
}
async function descendants(s:TenantSession,workspaceId:string,group:string):Promise<Set<string>>{
  const rows=(await withWorkspaceScope(s,workspaceId,()=>s.query<{parent_group:string;child_group:string}>('SELECT parent_group,child_group FROM dados.group_nesting WHERE tenant_id=$1 AND workspace_id=$2',[s.tenantId,workspaceId]))).rows;
  const out=new Set<string>();for(let grew=true,front=new Set([group]);grew;){grew=false;for(const r of rows)if(front.has(r.parent_group)&&!out.has(r.child_group)){out.add(r.child_group);front.add(r.child_group);grew=true;}}
  return out;
}
