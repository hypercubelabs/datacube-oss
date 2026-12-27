// DAT-57: in the update bootstrap, create the Home of the existing admin and arrange only your queries.
// DAT-55: also applies Shared (`users` group manages) standard and purges what has spent 30 days in Recycle Bin.
import type { TenantSession } from '@datacube/db';
import { ensureWorkspaceHome, purgeExpiredDroppedTables, purgeExpiredTrash, retireQueryFiles } from '@datacube/catalog';
import { backfillDashboardFiles } from '@datacube/dashboards';
import { defaultWorkspaceId, grantMembership } from '@datacube/identity';
import { operationsFor, publishPolicy } from '@datacube/policy';
import { backfillQueryFiles, internalQueryPrefix } from '@datacube/queries';

/** Group of all people in workspace and its Shared rule. The administrator can change or revoke the rule by the Permissions screen; bootstrap never recreates it after it exists. */
export const usersGroup = 'users';
export const sharedUsersPolicyId = 'workspace-shared-users';

type Result = { homesCreated: string[]; queryFilesCreated: string[]; sampleFilesRetired: string[]; dashboardFilesMoved: string[]; trashPurged: string[]; sharedDefaultsPublished: boolean; usersGroupAdded: string[] };

export async function bootstrapWorkspace(session: TenantSession, workspaceId: string = defaultWorkspaceId): Promise<Result> {
  await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-first-admin'))");
  const principal = { tenantId: session.tenantId, workspaceId, subjectId: 'system-installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  const actor = { principal, requestId: 'installation-workspace' };
  const { rows } = await session.query<{ subject_id: string; email: string }>(
    `SELECT a.subject_id,a.email FROM fundacao.local_accounts a JOIN fundacao.memberships m
      ON m.tenant_id=a.tenant_id AND m.subject_id=a.subject_id AND m.workspace_id=$2
      WHERE a.tenant_id=$1 AND NOT a.provision_pending AND a.migration_digest IS NULL AND NOT a.pending_admin
        AND m.subject_kind='human' AND 'admin'=ANY(m.groups) AND m.revoked_at IS NULL`, [session.tenantId, workspaceId]);
  const homes = new Map<string, string>(), homesCreated: string[] = [];
  let sharedId: string | null = null;
  for (const row of rows) {
    const home = await ensureWorkspaceHome(session, workspaceId, { subjectId: row.subject_id, email: row.email }, actor);
    homes.set(row.subject_id, home.homeId);
    sharedId = home.sharedId;
    if (home.created) homesCreated.push(home.homeId);
  }
  const queryFilesCreated = await backfillQueryFiles(session, workspaceId, homes, actor);
  const dashboardFilesMoved = await backfillDashboardFiles(session, workspaceId, homes, actor);
  // Shared: The `users` group manages by default. Every active person enters the group (dempotent) and the rule is only published if it does not exist yet.
  const usersGroupAdded: string[] = [];
  let sharedDefaultsPublished = false;
  if (sharedId) {
    const members = (await session.query<{ subject_id: string; groups: string[] }>("SELECT subject_id, groups FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='human' AND state='active' AND NOT $3=ANY(groups)", [session.tenantId, workspaceId, usersGroup])).rows;
    for (const member of members) {
      await grantMembership(session, { actor: principal, requestId: 'installation-workspace' }, { workspaceId, subjectId: member.subject_id, subjectKind: 'human', groups: [...member.groups, usersGroup] });
      usersGroupAdded.push(member.subject_id);
    }
    const exists = (await session.query("SELECT 1 FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3 LIMIT 1", [session.tenantId, workspaceId, sharedUsersPolicyId])).rowCount;
    if (!exists) {
      await publishPolicy(session, { actor: principal, requestId: 'installation-workspace' }, { policyId: sharedUsersPolicyId, workspaceId, subject: { kind: 'group', id: usersGroup }, resource: { kind: 'folder', id: sharedId }, operations: operationsFor('folder', 'manage') });
      sharedDefaultsPublished = true;
    }
  }
  // Internal queries from the Catalog sample do not belong to Workspace: already registered exit the tree (the query and run stay).
  const sampleFilesRetired = await retireQueryFiles(session, workspaceId, internalQueryPrefix, actor);
  const trashPurged = await purgeExpiredTrash(session, workspaceId, actor);
  // Tables deleted more than 30 days ago enter the ledger and in the queue of physical cleaning (made in the background).
  await purgeExpiredDroppedTables(session, workspaceId, actor);
  return { homesCreated, queryFilesCreated, sampleFilesRetired, dashboardFilesMoved, trashPurged, sharedDefaultsPublished, usersGroupAdded };
}
