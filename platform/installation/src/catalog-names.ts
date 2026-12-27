// Catalog of names in the installation (DAT-55): guarantees the `workspace` catalog and the `default` schema and gives `workspace.default.<nome do conector normalizado>` to datasets that
// have no name (created before the catalog). Runs on the bootstrap of each `datacube up`; Impotent, nothing is erased and those who already have a name never change.
// Standard concepts of the `workspace` catalog (as in reference): in the new installation and, once in those already in existence, in every workspace that has the
// catalog; to which someone has revoked does not return (catalog/src/workspace-grants.ts).
import type { TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { defaultWorkspaceId } from '@datacube/identity';
import { backfillTableNames, ensureDefaultNamespaces, grantWorkspaceCatalogDefaults } from '@datacube/catalog';

type Actor = { principal: Principal; requestId: string };

/** `workspace` catalog and `default` schema of a workspace, with the standard (dempotent) concessions. Used by bootstrap and provisionWorkspace. */
export async function seedWorkspaceCatalog(session: TenantSession, workspaceId: string, actor: Actor): Promise<void> {
  await ensureDefaultNamespaces(session, workspaceId, actor);
  await grantWorkspaceCatalogDefaults(session, workspaceId, { principal: { ...actor.principal, workspaceId }, requestId: 'installation-catalog-defaults' });
}

export async function bootstrapCatalog(session: TenantSession): Promise<string[]> {
  const principal = { tenantId: 'installation', workspaceId: defaultWorkspaceId, subjectId: 'system-installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  const actor = { principal, requestId: 'installation-catalog-names' };
  await ensureDefaultNamespaces(session, defaultWorkspaceId, actor);
  const workspaces = (await session.query<{ workspace_id: string }>("SELECT workspace_id FROM dados.catalogs WHERE tenant_id=$1 AND catalog_name='workspace' ORDER BY workspace_id", [session.tenantId])).rows;
  for (const { workspace_id } of workspaces) await grantWorkspaceCatalogDefaults(session, workspace_id, { principal: { ...principal, workspaceId: workspace_id }, requestId: 'installation-catalog-defaults' });
  return backfillTableNames(session, defaultWorkspaceId, actor);
}
