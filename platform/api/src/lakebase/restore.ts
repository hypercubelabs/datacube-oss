// Reconcile point-in-time restores (DAT-248, CMP-05). A branch created with at starts in CREATING while the
// sidecar loads the database. Mark the branch ACTIVE on success or FAILED with a message on failure or timeout.
// Reconcile when listing or reading branches and during scheduler scans. Lock each branch row FOR UPDATE to
// serialize reconcilers. Transient infrastructure failures leave the branch in CREATING for the next pass.
import type { TenantSession } from '@datacube/db';
import type { LakebaseHost } from './host.ts';
import type { LakebaseRestoreJobs } from './restore-jobs.ts';

/** A job that the engine did not finish or refuse in 3 hours (its limit is 1 hour) is reported lost. */
export const RESTORE_STALE_MS = 3 * 3600_000;

interface Pending { branch_id: string; database: string; created_at: Date }

export async function reconcileBranch(
  s: TenantSession, host: LakebaseHost, jobs: LakebaseRestoreJobs, workspaceId: string, project: { project_id: string; physical: string }, branchId: string, now: Date,
): Promise<'ACTIVE' | 'FAILED' | 'CREATING' | null> {
  // Lock the project before branch (the same order of creating and deleting): two branch reconcilers from the same project do not see themselves
  // as pending at the same time, then the bond of the load role with the owner does not remain nor is taken from a restoration yet in line.
  await s.query('SELECT 1 FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 FOR UPDATE', [s.tenantId, workspaceId, project.project_id]);
  const found = (await s.query<Pending & { state: string }>(
    'SELECT branch_id, database, created_at, state FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4 FOR UPDATE',
    [s.tenantId, workspaceId, project.project_id, branchId])).rows[0];
  if (!found || found.state !== 'CREATING') return found ? (found.state as 'ACTIVE' | 'FAILED') : null;
  const result = await jobs.result(branchId);
  const stale = now.getTime() - found.created_at.getTime() > RESTORE_STALE_MS;
  if (!result && !stale) return 'CREATING';
  const others = Number((await s.query<{ n: string }>(
    "SELECT count(*) AS n FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND state='CREATING' AND branch_id<>$4",
    [s.tenantId, workspaceId, project.project_id, branchId])).rows[0]!.n) > 0;
  const ok = result?.state === 'ok';
  try { await host.finishRestore(project.physical, found.database, ok, others); }
  catch { return 'CREATING'; } // server unavailable: try again in the next pass
  if (ok) {
    await s.query("UPDATE dados.lakebase_branches SET state='ACTIVE', message=NULL, compute_state='ACTIVE', compute_changed_at=clock_timestamp(), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4",
      [s.tenantId, workspaceId, project.project_id, branchId]);
  } else {
    const message = (result?.message || 'The restore did not finish in time: the Datacube Database restore engine may not be running.').slice(0, 2000);
    await s.query("UPDATE dados.lakebase_branches SET state='FAILED', message=$5, revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4",
      [s.tenantId, workspaceId, project.project_id, branchId, message]);
  }
  await jobs.remove(branchId).catch(() => undefined);
  return ok ? 'ACTIVE' : 'FAILED';
}

/** Scheduler scan: Reconciliate, at most, some of the tenant's CREATING branches by pass. */
export async function sweepRestores(session: TenantSession, host: LakebaseHost | null, jobs: LakebaseRestoreJobs | null, now: Date = new Date()): Promise<void> {
  if (!host || !jobs) return;
  const { rows } = await session.query<{ workspace_id: string; project_id: string; branch_id: string; physical: string }>(
    `SELECT b.workspace_id, b.project_id, b.branch_id, p.physical
       FROM dados.lakebase_branches b JOIN dados.lakebase_projects p USING (tenant_id, workspace_id, project_id)
      WHERE b.tenant_id = $1 AND b.state = 'CREATING' ORDER BY b.created_at, b.branch_id LIMIT 5`, [session.tenantId]);
  for (const row of rows) await reconcileBranch(session, host, jobs, row.workspace_id, { project_id: row.project_id, physical: row.physical }, row.branch_id, now);
  // Security network: link of the load role left in this tenant's design without any pending restoration (e.g. commit that failed after creating
  // the destination). Without CREATING in the project, no one needs it.
  for (const physical of await host.restoreAccessOpen().catch(() => [] as string[])) {
    const project = (await session.query<{ workspace_id: string; project_id: string }>(
      'SELECT workspace_id, project_id FROM dados.lakebase_projects WHERE tenant_id=$1 AND physical=$2 FOR UPDATE', [session.tenantId, physical])).rows[0];
    if (!project) continue;
    const pending = Number((await session.query<{ n: string }>(
      "SELECT count(*) AS n FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND state='CREATING'", [session.tenantId, project.workspace_id, project.project_id])).rows[0]!.n);
    if (pending === 0) await host.closeRestoreAccess(physical).catch(() => undefined);
  }
}
