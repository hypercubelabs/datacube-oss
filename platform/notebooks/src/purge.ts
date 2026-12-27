// DAT-248 (SET-16): purge of the workspace notebooks' version history (Settings › Workspace admin › Advanced › Storage).
// Caller checks that it is the workspace administrator. Saved versions before cut come out for good; the current version of each notebook stays.
import type { TenantSession } from '@datacube/db';

export const REVISION_TIMEFRAMES = { '24h': '24 hours', '7d': '7 days', '14d': '14 days', '30d': '30 days', '60d': '60 days', '90d': '90 days' } as const;
export type RevisionTimeframe = keyof typeof REVISION_TIMEFRAMES;

export async function purgeNotebookRevisions(s: TenantSession, workspaceId: string, timeframe: RevisionTimeframe): Promise<{ purged: number; notebooks: number }> {
  const interval = REVISION_TIMEFRAMES[timeframe];
  if (!interval) throw new Error('timeframe');
  // The date of each version is that of the version of the catalogue created together (notebooks/src/service.ts, putVersion).
  const rows = (await s.query<{ notebook_id: string; version_no: number }>(
    `SELECT v.notebook_id, v.version_no FROM transformacao.notebook_versions v
       JOIN transformacao.notebooks n ON n.tenant_id=v.tenant_id AND n.workspace_id=v.workspace_id AND n.notebook_id=v.notebook_id
       JOIN fundacao.versions f ON f.tenant_id=v.tenant_id AND f.workspace_id=v.workspace_id AND f.asset_id=v.notebook_id AND f.version_no=v.version_no
      WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND n.current_version <> 'v' || v.version_no AND f.created_at < clock_timestamp() - $3::interval`,
    [s.tenantId, workspaceId, interval])).rows;
  if (!rows.length) return { purged: 0, notebooks: 0 };
  const purged = (await s.query<{ purged: number }>('SELECT transformacao.purge_notebook_revisions($1, $2::text[], $3::integer[]) AS purged',
    [workspaceId, rows.map(r => r.notebook_id), rows.map(r => r.version_no)])).rows[0]?.purged ?? 0;
  return { purged, notebooks: new Set(rows.map(r => r.notebook_id)).size };
}
