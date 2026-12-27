// Internal port for owner Functions. Only estado/recibo/tempos, no identity,
// arguments, spec, logs or results. Owner authorizes Function before call.
import type { TenantSession } from '@datacube/db';
export interface FunctionRunObservation { run_id: string; state: string; receipt: { attemptId: string; outputChecksums: string[] } | null; duration_millis: number | null; finished_at: Date | null }
export async function functionRunObservations(s: TenantSession, workspaceId: string, ids: string[]): Promise<FunctionRunObservation[]> {
  if (!ids.length) return [];
  return (await s.query<FunctionRunObservation>(`SELECT run_id, state, receipt, finished_at,
    CASE WHEN finished_at IS NULL THEN NULL ELSE GREATEST(0, floor(extract(epoch FROM (finished_at-created_at))*1000))::float8 END AS duration_millis
    FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=ANY($3::text[])`, [s.tenantId, workspaceId, ids])).rows;
}
