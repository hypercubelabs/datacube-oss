import { lockWorkspace } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import { indexRemove, indexUpsert } from '@datacube/search';

export const hostedAppKind = 'hosted_app';

interface HostedAppIndexRow {
  app_id: string;
  name: string;
  created_by: string;
  revision: number;
  updated_at: Date;
}

const fields = 'app_id,name,created_by,revision,updated_at';
const entry = (workspaceId: string, row: HostedAppIndexRow) => ({
  workspaceId, kind: hostedAppKind, id: row.app_id, title: row.name,
  version: 'r' + row.revision, snippet: 'App', sourceRevision: row.revision,
  ownerSubjectId: row.created_by, updatedAt: row.updated_at,
});

/** Save (or remove, if the App no longer exists) the search entry of the hosted App in the same transaction as the writing. */
export async function indexHostedApp(session: TenantSession, workspaceId: string, id: string) {
  const row = (await session.query<HostedAppIndexRow>(
    `SELECT ${fields} FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3`,
    [session.tenantId, workspaceId, id],
  )).rows[0];
  if (!row) await indexRemove(session, { workspaceId, kind: hostedAppKind, id });
  else await indexUpsert(session, entry(workspaceId, row));
}

export async function removeHostedAppFromSearch(session: TenantSession, workspaceId: string, id: string) {
  await indexRemove(session, { workspaceId, kind: hostedAppKind, id });
}

export async function rebuildHostedAppsSearch(session: TenantSession, workspaceId: string) {
  await lockWorkspace(session, workspaceId);
  const { rows } = await session.query<HostedAppIndexRow>(
    `SELECT ${fields} FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY app_id`,
    [session.tenantId, workspaceId],
  );
  for (const row of rows) await indexUpsert(session, entry(workspaceId, row));
  return rows.length;
}
