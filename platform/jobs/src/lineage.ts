import type { DecideOptions } from '@datacube/policy';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ResourceRef } from '@datacube/contracts-ts';
import type { LineageBinding } from '@datacube/runs';
import { searchJob } from './service.ts';

export async function jobLineageRunIds(s:TenantSession,i:ResolvedIdentity,id:string,pipelineRuns:(ids:string[],rootReadable:()=>Promise<boolean>)=>Promise<string[]>,policy?:DecideOptions):Promise<string[]> {
  const readable=async()=>!!await searchJob(s,i,id,policy);if(!await readable())return [];
  const refs=(await s.query<{execution:ResourceRef}>(`SELECT t->'execution' AS execution FROM jobs.job_runs r CROSS JOIN LATERAL jsonb_array_elements(r.tasks) t
    WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND jsonb_typeof(t->'execution')='object'`,[s.tenantId,i.principal.workspaceId,id])).rows.map(r=>r.execution).filter(r=>r.tenantId===s.tenantId&&r.workspaceId===i.principal.workspaceId);
  return [...new Set([...refs.filter(r=>r.kind==='run').map(r=>r.id),...await pipelineRuns(refs.filter(r=>r.kind==='pipeline-execution').map(r=>r.id),readable)])];
}

export async function jobLineageBindings(s:TenantSession,i:ResolvedIdentity,runIds:string[],pipelineRuns:(executionId:string,runIds:string[])=>Promise<string[]>,policy?:DecideOptions):Promise<LineageBinding[]> {
  if(!runIds.length)return [];
  const rows=(await s.query<{job_id:string;execution:ResourceRef}>(`SELECT DISTINCT job_id,t->'execution' AS execution
    FROM jobs.job_runs r CROSS JOIN LATERAL jsonb_array_elements(r.tasks) t WHERE tenant_id=$1 AND workspace_id=$2
      AND (t->'execution'->>'kind'='pipeline-execution' OR (t->'execution'->>'kind'='run' AND t->'execution'->>'id'=ANY($3::text[])))`,[s.tenantId,i.principal.workspaceId,runIds])).rows;
  const nodes=new Map<string,LineageBinding['node']>(),result:LineageBinding[]=[];
  for(const r of rows){
    // The owner gives access before returning any reference or job name.
    if(!nodes.has(r.job_id)){const job=await searchJob(s,i,r.job_id,policy);nodes.set(r.job_id,job?{kind:'job',id:r.job_id,name:job.title}:{masked:true});}
    if(r.execution.tenantId!==s.tenantId||r.execution.workspaceId!==i.principal.workspaceId)continue;
    const matched=r.execution.kind==='run'?[r.execution.id]:await pipelineRuns(r.execution.id,runIds);
    for(const runId of matched)if(runIds.includes(runId))result.push({runId,node:nodes.get(r.job_id)!});
  }
  return result;
}
