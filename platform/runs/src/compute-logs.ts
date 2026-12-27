// DAT-248 (E6-20): "Permanently purge cluster logs" (Settings › Workspace admin › Advanced › Storage) in Datacube. Caller checks administrator and
// audit; here only the cleaning, by the table owner function (migration fundacao/0076): the finished executions metric portraits and the record
// The workers' hours of life are spent (it is the consumption of Account Console › Usage).
import type { TenantSession } from '@datacube/db';

export interface ComputeLogsPurge { purged: number; profiles: number; processes: number }

export async function purgeComputeLogs(session: TenantSession, workspaceId: string): Promise<ComputeLogsPurge> {
  const row = (await session.query<{ profiles: number; processes: number }>('SELECT profiles, processes FROM fundacao.purge_compute_logs($1)', [workspaceId])).rows[0];
  const profiles = row?.profiles ?? 0, processes = row?.processes ?? 0;
  return { purged: profiles + processes, profiles, processes };
}
