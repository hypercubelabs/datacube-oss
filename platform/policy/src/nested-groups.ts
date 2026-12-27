// Nested groups (DAT-102b). Child membership confers transitive membership in every ancestor group.
// Data owns dados.group_nesting. Expand memberships here for decide, ABAC and catalog governance functions.
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';

export async function expandNestedGroups(s: TenantSession, workspaceId: string, groups: readonly string[]): Promise<string[]> {
  const result = new Set(groups);
  if (!groups.length) return [...result];
  const rows = (await withWorkspaceScope(s, workspaceId, () => s.query<{ parent_group: string; child_group: string }>('SELECT parent_group,child_group FROM dados.group_nesting WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, workspaceId]))).rows;
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (result.has(r.child_group) && !result.has(r.parent_group)) { result.add(r.parent_group); grew = true; } }
  return [...result];
}
