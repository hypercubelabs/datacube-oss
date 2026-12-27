import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { LineageBinding } from '@datacube/runs';

/** Internal selection after notebook authorization; IDs only feed the projection that masks each run. */
export async function notebookLineageRunIds(s:TenantSession,i:ResolvedIdentity,id:string,ctx:{requestId:string},catalog:CatalogService):Promise<string[]> {
  const asset=await catalog.getAsset(s,i,id,ctx);if(asset instanceof Denied||asset.kind!=='notebook')return [];
  return (await s.query<{run_id:string}>(`SELECT DISTINCT p->>'runId' AS run_id FROM transformacao.notebook_executions e CROSS JOIN LATERAL jsonb_array_elements(e.plan) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3 AND p->>'runId' IS NOT NULL`,[s.tenantId,i.principal.workspaceId,id])).rows.map(r=>r.run_id);
}

/** Only bindings captured in execution. Authorize notebook and placement before publishing nome/id. */
export async function notebookLineageBindings(s:TenantSession,i:ResolvedIdentity,runIds:string[],ctx:{requestId:string},catalog:CatalogService):Promise<LineageBinding[]> {
  if(!runIds.length)return [];
  const rows=(await s.query<{notebook_id:string;run_id:string}>(`SELECT DISTINCT notebook_id,p->>'runId' AS run_id
    FROM transformacao.notebook_executions e CROSS JOIN LATERAL jsonb_array_elements(e.plan) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND p->>'runId'=ANY($3::text[])`,[s.tenantId,i.principal.workspaceId,runIds])).rows;
  const nodes=new Map<string,LineageBinding['node']>();
  for(const r of rows){
    if(!nodes.has(r.notebook_id)){
      const asset=await catalog.getAsset(s,i,r.notebook_id,ctx);
      const placed=asset instanceof Denied||asset.kind!=='notebook'?null:await catalog.describeWorkspaceEntry(s,i,r.notebook_id,'notebook',ctx);
      nodes.set(r.notebook_id,!placed||placed instanceof Denied?{masked:true}:{kind:'notebook',id:r.notebook_id,name:placed.name,...(placed.path?{path:placed.path}:{})});
    }
  }
  return rows.map(r=>({runId:r.run_id,node:nodes.get(r.notebook_id)!}));
}
