import type {RegisteredModelTrace} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';

export async function recordModelTrace(s:TenantSession,ws:string,subject:string,model:string,version:number,trace:RegisteredModelTrace){
 await s.query(`INSERT INTO tess.model_traces(tenant_id,workspace_id,model_id,version_no,trace_id,subject_id,started_at,trace)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[s.tenantId,ws,model,version,trace.id,subject,trace.startedAt,JSON.stringify(trace)]);
}

export async function listModelTraces(s:TenantSession,ws:string,model:string,version:number,id:string|null,subject:string|null){
 const result=await s.query<{trace:RegisteredModelTrace}>(`SELECT trace FROM tess.model_traces
  WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND version_no=$4 AND ($5::text IS NULL OR trace_id=$5)
  AND ($6::text IS NULL OR subject_id=$6) AND started_at>current_timestamp-interval '30 days' ORDER BY started_at DESC,trace_id DESC LIMIT 50`,
  [s.tenantId,ws,model,version,id,subject]);
 return result.rows.map(row=>row.trace);
}

export async function expireModelTraces(s:TenantSession){
 const result=await s.query(`WITH expired AS (
  SELECT workspace_id,model_id,version_no,trace_id FROM tess.model_traces
  WHERE tenant_id=$1 AND started_at<=current_timestamp-interval '30 days'
  ORDER BY started_at LIMIT 1000
 ) DELETE FROM tess.model_traces t USING expired e
 WHERE t.tenant_id=$1 AND (t.workspace_id,t.model_id,t.version_no,t.trace_id)=(e.workspace_id,e.model_id,e.version_no,e.trace_id)`,[s.tenantId]);
 return result.rowCount??0;
}
