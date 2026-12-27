import type { LakebaseConnectionActivityHistory } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { LakebaseHost } from './host.ts';

export const activityWindows = { hour: 1, day: 24, week: 168 } as const;
export type ActivityWindow = keyof typeof activityWindows;

export async function sampleLakebaseActivity(session: TenantSession, host: LakebaseHost | null) {
  if (host) {
    const { rows } = await session.query<{ workspace_id: string; project_id: string; physical: string }>(`
      SELECT workspace_id, project_id, physical FROM dados.lakebase_projects
       WHERE tenant_id = $1 AND state = 'ready' AND compute_state = 'ACTIVE'
         AND next_activity_sample_at <= current_timestamp
       ORDER BY next_activity_sample_at, workspace_id, project_id
       LIMIT 2 FOR NO KEY UPDATE SKIP LOCKED`, [session.tenantId]);
    const samples = await Promise.all(rows.map(row => host.connectionActivity(row.physical)));
    for (const [index, project] of rows.entries()) {
      const scope = [session.tenantId, project.workspace_id, project.project_id];
      const sample = samples[index];
      if (sample) {
        // Uses the catalog clock for cadence and window, including with external PostgreSQL.
        await session.query(`INSERT INTO dados.lakebase_activity_samples
          (tenant_id, workspace_id, project_id, observed_at, total, active, idle, idle_in_transaction, unclassified, database_limit)
          VALUES ($1, $2, $3, current_timestamp, $4, $5, $6, $7, $8, $9)`,
        [...scope, sample.total, sample.active, sample.idle, sample.idleInTransaction, sample.unclassified, sample.databaseLimit]);
      }
      await session.query(`UPDATE dados.lakebase_projects
        SET next_activity_sample_at = current_timestamp + interval '5 minutes'
        WHERE tenant_id = $1 AND workspace_id = $2 AND project_id = $3`, scope);
    }
  }

  await session.query(`WITH expired AS (
    SELECT workspace_id, project_id, observed_at FROM dados.lakebase_activity_samples
     WHERE tenant_id = $1 AND observed_at <= current_timestamp - interval '168 hours'
     ORDER BY observed_at, workspace_id, project_id LIMIT 1000
  ) DELETE FROM dados.lakebase_activity_samples s USING expired
     WHERE s.tenant_id = $1 AND (s.workspace_id, s.project_id, s.observed_at) =
       (expired.workspace_id, expired.project_id, expired.observed_at)`, [session.tenantId]);
}

type Activity = LakebaseConnectionActivityHistory['items'][number];
export async function readLakebaseActivityHistory(session: TenantSession, workspace: string, project: string, window: ActivityWindow): Promise<LakebaseConnectionActivityHistory> {
  const { rows } = await session.query<Omit<Activity, 'observedAt'> & { observedAt: Date }>(`
    SELECT observed_at AS "observedAt", total, active, idle, idle_in_transaction AS "idleInTransaction",
           unclassified, database_limit AS "databaseLimit"
      FROM dados.lakebase_activity_samples
     WHERE tenant_id = $1 AND workspace_id = $2 AND project_id = $3
       AND observed_at > current_timestamp - $4 * interval '1 hour' AND observed_at <= current_timestamp
     ORDER BY observed_at LIMIT 2016`, [session.tenantId, workspace, project, activityWindows[window]]);
  return { window, items: rows.map(row => ({ ...row, observedAt: row.observedAt.toISOString() })) };
}
