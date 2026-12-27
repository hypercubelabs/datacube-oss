// Metadata Backfill: Transformation only reads your queries; catalog records the files and audits.
import type { TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { registerQueryFile, lockWorkspace } from '@datacube/catalog';
import { internalQueryPrefix } from './model.ts';

export async function backfillQueryFiles(session: TenantSession, workspaceId: string, homes: ReadonlyMap<string, string>, actor: { principal: Principal; requestId: string }): Promise<string[]> {
  await lockWorkspace(session, workspaceId);
  const { rows } = await session.query<{ query_id: string; created_by: string; created_at: Date }>(
    `SELECT DISTINCT ON (query_id) query_id,created_by,created_at FROM transformacao.queries
      WHERE tenant_id=$1 AND workspace_id=$2 AND left(query_id, ${internalQueryPrefix.length}) <> '${internalQueryPrefix}' ORDER BY query_id,version_no`, [session.tenantId, workspaceId]);
  const added: string[] = [];
  for (const query of rows) {
    const home = homes.get(query.created_by);
    // Never assigns queries from someone else to the installation admin.
    if (home && await registerQueryFile(session, workspaceId, { queryId: query.query_id, ownerSubjectId: query.created_by, parentId: home, createdAt: query.created_at }, actor)) added.push(query.query_id);
  }
  return added;
}
