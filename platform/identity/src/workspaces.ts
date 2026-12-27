// Account workspaces (DAT-248, ADR-28): workspace = (tenant, workspace_id). Internal reading, no HTTP route yet.
// The table has RLS per tenant; the session (TenantSession) is already attached to the account.
import type { TenantSession } from '@datacube/db';
import { withAccountScope } from '@datacube/db';

/** Only place with the initial workspace of every account. */
export const defaultWorkspaceId = 'default';

export interface WorkspaceRecord {
  tenantId: string;
  workspaceId: string;
  name: string;
  state: 'provisioning' | 'active' | 'failed' | 'deleting';
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface Row { tenant_id: string; workspace_id: string; name: string; state: WorkspaceRecord['state']; revision: number; created_by: string; created_at: Date; updated_at: Date }
const toRecord = (r: Row): WorkspaceRecord => ({ tenantId: r.tenant_id, workspaceId: r.workspace_id, name: r.name, state: r.state, revision: r.revision, createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString() });

export async function listWorkspaces(session: TenantSession): Promise<WorkspaceRecord[]> {
  const { rows } = await session.query<Row>('SELECT * FROM fundacao.workspaces WHERE tenant_id=$1 ORDER BY created_at, workspace_id', [session.tenantId]);
  return rows.map(toRecord);
}

export async function getWorkspace(session: TenantSession, workspaceId: string): Promise<WorkspaceRecord | null> {
  const { rows } = await session.query<Row>('SELECT * FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2', [session.tenantId, workspaceId]);
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Ensures the line of workspace `default` (dempowerful): workspace_settings name when there is. Used by bootstrap and first administrator. */
export async function ensureDefaultWorkspace(session: TenantSession, createdBy: string): Promise<boolean> {
  const { rowCount } = await session.query(
    `INSERT INTO fundacao.workspaces (tenant_id, workspace_id, name, created_by)
     VALUES ($1::text, $2::text, coalesce(nullif(btrim((SELECT name FROM fundacao.workspace_settings WHERE tenant_id=$1::text AND workspace_id=$2::text)), ''), $2::text), $3::text)
     ON CONFLICT (tenant_id, workspace_id) DO NOTHING`, [session.tenantId, defaultWorkspaceId, createdBy]);
  return !!rowCount;
}

/**
 * * Workspaces ATIVOS where the subject has membership ATIVO (top selector, GET /v1/session). Never returns workspace without membership.
 * Account reading by definition (RLS by workspace is not valid for "where I am a member"), with the filter per subject in SQL.
 */
export async function listMemberWorkspaces(session: TenantSession, subjectId: string): Promise<Array<{ workspaceId: string; name: string }>> {
  const { rows } = await withAccountScope(session, () => session.query<{ workspace_id: string; name: string }>(
    `SELECT w.workspace_id, w.name FROM fundacao.workspaces w
       JOIN fundacao.memberships m ON m.tenant_id = w.tenant_id AND m.workspace_id = w.workspace_id
      WHERE w.tenant_id = $1 AND m.subject_id = $2 AND m.state = 'active' AND w.state = 'active'
      ORDER BY lower(w.name), w.workspace_id`, [session.tenantId, subjectId]));
  return rows.map(row => ({ workspaceId: row.workspace_id, name: row.name }));
}
