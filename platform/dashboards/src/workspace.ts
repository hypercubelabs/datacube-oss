// Metadata Backfill: Applications/Dashboards only know which apps are dashboards; the catalog moves the file and audits.
import type { TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { attachAppFile, lockWorkspace } from '@datacube/catalog';

/** Live Dashboards without paste go to the home of the owner. Owner without Home stays out (never goes to someone else's home). Impotent. */
export async function backfillDashboardFiles(session: TenantSession, workspaceId: string, homes: ReadonlyMap<string, string>, actor: { principal: Principal; requestId: string }): Promise<string[]> {
  await lockWorkspace(session, workspaceId);
  const { rows } = await session.query<{ app_id: string; owner_subject_id: string }>(
    `SELECT l.app_id, a.owner_subject_id FROM aplicacoes_dashboards.dashboard_layouts l
       JOIN fundacao.assets a ON a.tenant_id=l.tenant_id AND a.workspace_id=l.workspace_id AND a.asset_id=l.app_id
      WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.deleted_at IS NULL AND a.kind='app' AND a.parent_id IS NULL AND a.deleted_at IS NULL ORDER BY l.app_id`, [session.tenantId, workspaceId]);
  const moved: string[] = [];
  for (const row of rows) {
    const home = homes.get(row.owner_subject_id);
    if (home && await attachAppFile(session, workspaceId, { appId: row.app_id, ownerSubjectId: row.owner_subject_id, parentId: home }, actor)) moved.push(row.app_id);
  }
  return moved;
}
