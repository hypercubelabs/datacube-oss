import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { CatalogService } from '@datacube/catalog';
import type { LineageBinding } from '@datacube/runs';
import { describePipeline } from './describe.ts';

export async function pipelineLineageRunIds(s:TenantSession,i:ResolvedIdentity,id:string,ctx:{requestId:string},catalog:CatalogService):Promise<string[]> {
  if(!await describePipeline(s,i,id,ctx,catalog))return [];
  return (await s.query<{run_id:string}>(`SELECT DISTINCT p->'run'->>'id' AS run_id FROM transformacao.pipeline_executions e CROSS JOIN LATERAL jsonb_array_elements(e.steps) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3 AND p->'run'->>'kind'='run'
    UNION SELECT p->>'runId' FROM transformacao.declarative_updates e CROSS JOIN LATERAL jsonb_array_elements(e.nodes) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3 AND p->>'runId' IS NOT NULL
    UNION SELECT run_id FROM transformacao.visual_preparation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3`,[s.tenantId,i.principal.workspaceId,id])).rows.map(r=>r.run_id);
}

/** Internal bridge of job execution authorized: without nomes/specs and without new run authorization. */
export async function jobPipelineRunIds(s:TenantSession,i:ResolvedIdentity,ids:string[],rootReadable:()=>Promise<boolean>):Promise<string[]> {
  if(!ids.length||!await rootReadable())return [];
  return (await s.query<{run_id:string}>(`SELECT DISTINCT p->'run'->>'id' AS run_id FROM transformacao.pipeline_executions e CROSS JOIN LATERAL jsonb_array_elements(e.steps) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=ANY($3::text[]) AND p->'run'->>'kind'='run'`,[s.tenantId,i.principal.workspaceId,ids])).rows.map(r=>r.run_id);
}

/** Private correlation to the owner; the only runIds returned have already been provided by the caller. */
export async function runsInPipelineExecution(s:TenantSession,i:ResolvedIdentity,executionId:string,runIds:string[]):Promise<string[]> {
  if(!runIds.length)return [];
  return (await s.query<{run_id:string}>(`SELECT DISTINCT p->'run'->>'id' AS run_id
    FROM transformacao.pipeline_executions e CROSS JOIN LATERAL jsonb_array_elements(e.steps) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND p->'run'->>'kind'='run' AND p->'run'->>'id'=ANY($4::text[])`,
    [s.tenantId,i.principal.workspaceId,executionId,runIds])).rows.map(r=>r.run_id);
}
export async function pipelineLineageBindings(s:TenantSession,i:ResolvedIdentity,runIds:string[],ctx:{requestId:string},catalog:CatalogService):Promise<LineageBinding[]> {
  if(!runIds.length)return [];
  const rows=(await s.query<{pipeline_id:string;run_id:string}>(`SELECT DISTINCT pipeline_id,p->'run'->>'id' AS run_id
    FROM transformacao.pipeline_executions e CROSS JOIN LATERAL jsonb_array_elements(e.steps) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND p->'run'->>'kind'='run' AND p->'run'->>'id'=ANY($3::text[])
    UNION SELECT DISTINCT pipeline_id,p->>'runId' FROM transformacao.declarative_updates e CROSS JOIN LATERAL jsonb_array_elements(e.nodes) p
    WHERE tenant_id=$1 AND workspace_id=$2 AND p->>'runId'=ANY($3::text[])
    UNION SELECT recipe_id AS pipeline_id,run_id FROM transformacao.visual_preparation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=ANY($3::text[])`,[s.tenantId,i.principal.workspaceId,runIds])).rows;
  const nodes=new Map<string,LineageBinding['node']>();
  for(const r of rows)if(!nodes.has(r.pipeline_id)){
    const found=await describePipeline(s,i,r.pipeline_id,ctx,catalog);
    nodes.set(r.pipeline_id,found?{kind:'pipeline',id:r.pipeline_id,name:found.name,...(found.path?{path:found.path}:{})}:{masked:true});
  }
  return rows.map(r=>({runId:r.run_id,node:nodes.get(r.pipeline_id)!}));
}
