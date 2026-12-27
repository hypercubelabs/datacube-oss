import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { LineageBinding } from '@datacube/runs';
import { searchAppKind } from './search.ts';

export async function dashboardLineageRunIds(s:TenantSession,i:ResolvedIdentity,id:string,ctx:{requestId:string},catalog:CatalogService):Promise<string[]> {
  if(await searchAppKind(s,i,id,ctx,catalog)!=='dashboard')return [];
  return (await s.query<{run_id:string}>('SELECT DISTINCT run_id FROM aplicacoes.widget_runs WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[s.tenantId,i.principal.workspaceId,id])).rows.map(r=>r.run_id);
}

export async function dashboardLineageBindings(s:TenantSession,i:ResolvedIdentity,runIds:string[],ctx:{requestId:string},catalog:CatalogService):Promise<LineageBinding[]> {
  if(!runIds.length)return [];
  const rows=(await s.query<{app_id:string;run_id:string}>('SELECT DISTINCT app_id,run_id FROM aplicacoes.widget_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=ANY($3::text[])',[s.tenantId,i.principal.workspaceId,runIds])).rows;
  const nodes=new Map<string,LineageBinding['node']|null>();
  for(const r of rows)if(!nodes.has(r.app_id)){
    const kind=await searchAppKind(s,i,r.app_id,ctx,catalog);
    if(kind&&kind!=='dashboard'){nodes.set(r.app_id,null);continue;}
    const placed=kind==='dashboard'?await catalog.describeWorkspaceEntry(s,i,r.app_id,'app',ctx):null;
    nodes.set(r.app_id,!placed||placed instanceof Denied?{masked:true}:{kind:'dashboard',id:r.app_id,name:placed.name,...(placed.path?{path:placed.path}:{})});
  }
  return rows.flatMap(r=>{const node=nodes.get(r.app_id);return node?[{runId:r.run_id,node}]:[];});
}
