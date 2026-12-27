// Standard concessions of the `workspace` catalog, as in the reference: all users of the workspace (`users` group) receive USE CATALOG in the catalog
// and, in the `default` scheme, USE SCHEMA, CREATE TABLE, CREATE VOLUME and CREATE FUNCTION. SELECT and any data reading is left out: read a
// table continues to ask for SELECT on it. (CREATE MODEL and CREATE MATERIALIZED VIEW, which the reference also grants, do not exist in this installation.)
// Saves by same path from the Permissions tab (publishPolicy, immutable version and audit) and with the id that dialogue uses for the same privilege,
// then the line appears there as a direct, editable concession. It only creates the rule that never existed: a revoked concession continues in the
// table (version with expires_at) and is never reopened, nor by a new `datacube up`.
import type { TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { operationsFor, privilegePolicyId, publishPolicy } from '@datacube/policy';
import type { PermissionLevel } from '@datacube/policy';
import { defaultCatalog, defaultSchema, schemaResourceId } from './names.ts';

export const workspaceUsersGroup = 'users';

export const workspaceCatalogDefaults: ReadonlyArray<{ kind: 'catalog' | 'schema'; id: string; level: PermissionLevel }> = [
  { kind: 'catalog', id: defaultCatalog, level: 'USE CATALOG' },
  { kind: 'schema', id: schemaResourceId(defaultCatalog, defaultSchema), level: 'USE SCHEMA' },
  { kind: 'schema', id: schemaResourceId(defaultCatalog, defaultSchema), level: 'CREATE TABLE' },
  { kind: 'schema', id: schemaResourceId(defaultCatalog, defaultSchema), level: 'CREATE VOLUME' },
  { kind: 'schema', id: schemaResourceId(defaultCatalog, defaultSchema), level: 'CREATE FUNCTION' },
];

/**
 * * Grant the standards in workspace, if the `workspace` catalog and the `default` scheme exist on it. Returns the published ids now (empty when
 * nothing was missing). Impotent and safe to run every bootstrap.
 */
export async function grantWorkspaceCatalogDefaults(session: TenantSession, workspaceId: string, actor: { principal: Principal; requestId: string }): Promise<string[]> {
  const exists = (await session.query<{ catalog: boolean; schema: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3) AS catalog,
            EXISTS (SELECT 1 FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4) AS schema`,
    [session.tenantId, workspaceId, defaultCatalog, defaultSchema])).rows[0]!;
  const subject = { kind: 'group' as const, id: workspaceUsersGroup };
  const wanted = workspaceCatalogDefaults.filter(g => g.kind === 'catalog' ? exists.catalog : exists.schema)
    .map(g => ({ ...g, policyId: privilegePolicyId(workspaceId, g.kind, g.id, subject, g.level) }));
  if (!wanted.length) return [];
  // The same lock on publishPolicy before reading: two boottraps together do not publish the same rule twice.
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${session.tenantId}\nmetastore`]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${session.tenantId}\n${workspaceId}`]);
  const present = new Set((await session.query<{ policy_id: string }>('SELECT DISTINCT policy_id FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=ANY($3::text[])',
    [session.tenantId, workspaceId, wanted.map(g => g.policyId)])).rows.map(r => r.policy_id));
  const granted: string[] = [];
  for (const g of wanted.filter(w => !present.has(w.policyId))) {
    await publishPolicy(session, { actor: actor.principal, requestId: actor.requestId }, { policyId: g.policyId, workspaceId, subject, resource: { kind: g.kind, id: g.id }, operations: operationsFor(g.kind, g.level), allowedColumns: [] });
    granted.push(g.policyId);
  }
  return granted;
}
