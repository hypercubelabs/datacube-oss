// For testing only (queries package, API and dispatcher): Saved query and engine policy rules for a group.
import type { TenantSession } from '@datacube/db';
import { publishPolicy } from '@datacube/policy';
import type { AdminContext } from '@datacube/runs';

/**
 * * Group rules for query: create, write, read and run queries, use catalogs and schemas (USE CATALOG and USE SCHEMA, prerequisite to
 * read a table by name, as in Datacube Catalog) and read each dataset with given columns.
 */
export async function allowQueries(session: TenantSession, ctx: AdminContext, workspaceId: string, group: string, datasets: Array<{ id: string; columns: string[]; rowFilterDigest?: string | null }>): Promise<void> {
  await publishPolicy(session, ctx, { policyId: `${group}-queries`, workspaceId, subject: { kind: 'group', id: group }, resource: { kind: 'query' }, operations: ['create', 'write', 'read', 'execute'] });
  await publishPolicy(session, ctx, { policyId: `${group}-use-catalogs`, workspaceId, subject: { kind: 'group', id: group }, resource: { kind: 'catalog' }, operations: ['use_catalog', 'use_schema'] });
  await publishPolicy(session, ctx, { policyId: `${group}-use-schemas`, workspaceId, subject: { kind: 'group', id: group }, resource: { kind: 'schema' }, operations: ['use_schema'] });
  for (const dataset of datasets) {
    await publishPolicy(session, ctx, { policyId: `${group}-read-${dataset.id}`, workspaceId, subject: { kind: 'group', id: group }, resource: { kind: 'dataset', id: dataset.id }, operations: ['read'], allowedColumns: dataset.columns, rowFilterDigest: dataset.rowFilterDigest ?? null });
  }
}
