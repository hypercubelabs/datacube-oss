// DAT-248 (GOV-01): light owner port of Git folders for search (without loading whole Git service).
import type { TenantSession } from '@datacube/db';
/** The workspace folder linked to a repository is a Git folder; the search shows it and filters it as Git folder. */
export async function isGitFolder(s: TenantSession, workspaceId: string, folderId: string): Promise<boolean> {
  return (await s.query('SELECT 1 FROM fundacao.git_folders WHERE tenant_id=$1 AND workspace_id=$2 AND folder_id=$3', [s.tenantId, workspaceId, folderId])).rowCount !== 0;
}
