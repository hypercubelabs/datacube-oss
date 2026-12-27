import type {DocumentAgentTrace} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';

// DAT-248 (MLX-02): Same structure as the model strokes (model-traces.ts). Only metadata and times; the input text is never saved.
export const DOCUMENT_AGENT_TRACE_DAYS=30;

export async function recordDocumentAgentTrace(s:TenantSession,ws:string,subject:string,trace:DocumentAgentTrace){
 // The id is derived from the idempotence key: repeating the same request does not duplicate the trace; an unfinished (replica em invoi) is completed by the order that ends.
 await s.query(`INSERT INTO tess.document_agent_traces(tenant_id,workspace_id,agent_id,version_no,trace_id,subject_id,started_at,trace)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8)
  ON CONFLICT (tenant_id,workspace_id,agent_id,version_no,trace_id) DO UPDATE SET started_at=EXCLUDED.started_at,trace=EXCLUDED.trace
  WHERE tess.document_agent_traces.trace->>'status'='unfinished' AND EXCLUDED.trace->>'status'<>'unfinished'`,[s.tenantId,ws,trace.agent.id,trace.version,trace.id,subject,trace.startedAt,JSON.stringify(trace)]);
}

export async function listDocumentAgentTraces(s:TenantSession,ws:string,agentId:string|null,traceId:string|null,limit:number){
 const result=await s.query<{agent_id:string;trace:DocumentAgentTrace}>(`SELECT agent_id,trace FROM tess.document_agent_traces
  WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::text IS NULL OR agent_id=$3) AND ($4::text IS NULL OR trace_id=$4)
  AND started_at>current_timestamp-interval '30 days' ORDER BY started_at DESC,trace_id DESC LIMIT $5`,[s.tenantId,ws,agentId,traceId,limit]);
 return result.rows;
}

export async function ownDocumentAgentTraceStats(s:TenantSession,ws:string,subject:string){
 const result=await s.query<{n:string;oldest:Date|null}>(`SELECT count(*) AS n,min(started_at) AS oldest FROM tess.document_agent_traces
  WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND started_at>current_timestamp-interval '30 days'`,[s.tenantId,ws,subject]);
 const row=result.rows[0]!;return {count:Number(row.n),oldest:row.oldest?row.oldest.toISOString():null};
}

export async function expireDocumentAgentTraces(s:TenantSession){
 const result=await s.query(`WITH expired AS (
  SELECT workspace_id,agent_id,version_no,trace_id FROM tess.document_agent_traces
  WHERE tenant_id=$1 AND started_at<=current_timestamp-interval '30 days'
  ORDER BY started_at LIMIT 1000
 ) DELETE FROM tess.document_agent_traces t USING expired e
 WHERE t.tenant_id=$1 AND (t.workspace_id,t.agent_id,t.version_no,t.trace_id)=(e.workspace_id,e.agent_id,e.version_no,e.trace_id)`,[s.tenantId]);
 return result.rowCount??0;
}
