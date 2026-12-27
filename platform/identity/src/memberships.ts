// Memberships: Subject -> tenant/workspace/papelis (groups). Service accounts are members with
// subject_kind = 'service'. Readings and writing always happen in a TenantSession (RLS per tenant).
// The writing functions are administrative (installation, future console) and record audit in the same transaction.
import type { TenantSession } from '@datacube/db';
import { idPattern, withAccountScope } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { identityWorkspaceLock } from './management.ts';
import type { Principal } from '@datacube/contracts-ts';

export interface Membership {
  tenantId: string;
  workspaceId: string;
  subjectId: string;
  subjectKind: 'human' | 'service';
  groups: string[];
  state: 'active' | 'revoked';
  revision: number;
}

interface Row {
  tenant_id: string;
  workspace_id: string;
  subject_id: string;
  subject_kind: 'human' | 'service';
  groups: string[];
  state: 'active' | 'revoked';
  revision: number;
}

const toMembership = (row: Row): Membership => ({
  tenantId: row.tenant_id,
  workspaceId: row.workspace_id,
  subjectId: row.subject_id,
  subjectKind: row.subject_kind,
  groups: row.groups,
  state: row.state,
  revision: row.revision,
});

const columns = 'tenant_id, workspace_id, subject_id, subject_kind, groups, state, revision';
// SET-12: membership with expired (temporary access of support) is valid as revoked already in the reading, without waiting for the scan.
const readColumns = "tenant_id, workspace_id, subject_id, subject_kind, groups, CASE WHEN state='active' AND expires_at IS NOT NULL AND expires_at<=clock_timestamp() THEN 'revoked' ELSE state END AS state, revision";

/**
 * * Subject members in the session (all, active or not) tenant optionally from a workspace. CONTA
 * query by definition (DAT-248 3b): who is this subject in each workspace, including the origin of a shared catalog, the
 * installation `default` and the list of its workspaces. Therefore, it exits RLS by workspace (withAccountScope); the filter
 * per subject and by workspace continues in SQL.
 */
export async function findMemberships(session: TenantSession, subjectId: string, workspaceId?: string): Promise<Membership[]> {
  const { rows } = await withAccountScope(session, () => workspaceId === undefined
    ? session.query<Row>(`SELECT ${readColumns} FROM fundacao.memberships WHERE tenant_id = $1 AND subject_id = $2 ORDER BY workspace_id`, [session.tenantId, subjectId])
    : session.query<Row>(`SELECT ${readColumns} FROM fundacao.memberships WHERE tenant_id = $1 AND subject_id = $2 AND workspace_id = $3`, [session.tenantId, subjectId, workspaceId]));
  return rows.map(toMembership);
}

/** It retains the service association until the commit of an already calculated publication. */
export async function lockActiveServiceMembership(session:TenantSession,workspaceId:string,subjectId:string):Promise<boolean>{
  const {rows}=await session.query(`SELECT 1 FROM fundacao.memberships
    WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND subject_kind='service' AND state='active' FOR SHARE`,
  [session.tenantId,workspaceId,subjectId]);
  return rows.length===1;
}

export interface GrantInput {
  workspaceId: string;
  subjectId: string;
  subjectKind: 'human' | 'service';
  groups?: string[];
  /** Access time (temporary support); absent = no time limit. Re-recording the concession without time-limit removes the previous deadline. */
  expiresAt?: Date | null;
}

export interface AdminContext {
  /** Who carries out the administrative operation (will go to the audit). */
  actor: Principal;
  requestId: string;
}

function assertGroups(groups: string[]): string[] {
  if (groups.length > 1000 || groups.some(group => !idPattern.test(group))) throw new RangeError('groups outside the identifier pattern');
  return [...new Set(groups)].sort();
}

export async function ensureMembershipGroups(session:TenantSession,workspaceId:string,groups:string[],createdBy:string) {
  for (const group of [...new Set([...groups,'admin','users'])]) await session.query(
    'INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES($1,$2,$3::text,$3::text,$4) ON CONFLICT(tenant_id,workspace_id,group_id) DO NOTHING',
    [session.tenantId,workspaceId,group,createdBy]);
  if ((await session.query('SELECT 1 FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=ANY($3) AND deleted',[session.tenantId,workspaceId,groups])).rows.length) throw new RangeError('excluded group');
}

/**
 * Grant or reactivate membership. Reject changes to an existing human or service identity type.
 * Reactivation increments the revision. Record the audit event.
 */
export async function grantMembership(session: TenantSession, context: AdminContext, input: GrantInput): Promise<Membership> {
  await identityWorkspaceLock(session,input.workspaceId);
  const groups = assertGroups([...(input.groups ?? []), ...(input.subjectKind === 'human' ? ['users'] : [])]);
  await ensureMembershipGroups(session,input.workspaceId,groups,context.actor.subjectId);
  const { rows } = await session.query<Row>(
    `INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind, groups, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, workspace_id, subject_id) DO UPDATE
       SET groups = EXCLUDED.groups, state = 'active', revoked_at = NULL, expires_at = EXCLUDED.expires_at, revision = fundacao.memberships.revision + 1
       WHERE fundacao.memberships.subject_kind = EXCLUDED.subject_kind
     RETURNING ${columns}`,
    [session.tenantId, input.workspaceId, input.subjectId, input.subjectKind, groups, input.expiresAt ?? null],
  );
  const row = rows[0];
  if (!row) throw new Error('existing membership with other type of subject');
  await record(session, {
    principal: context.actor,
    operation: 'identity.membership.grant',
    resource: { kind: 'membership', id: input.subjectId },
    decision: 'allowed',
    policyVersion: NO_POLICY,
    requestId: context.requestId,
    payload: { workspaceId: input.workspaceId, subjectKind: input.subjectKind, groups, revision: row.revision, ...(input.expiresAt ? { expiresAt: input.expiresAt.toISOString() } : {}) },
  });
  return toMembership(row);
}

/** Repeat membership: the next request of the subject in this workspace is refused (403). Return false if it was already revoked or does not exist. */
export async function revokeMembership(session: TenantSession, context: AdminContext, target: { workspaceId: string; subjectId: string }): Promise<boolean> {
  await identityWorkspaceLock(session,target.workspaceId);
  const { rows } = await session.query<{ revision: number }>(
    `UPDATE fundacao.memberships SET state = 'revoked', revoked_at = clock_timestamp(), revision = revision + 1
      WHERE tenant_id = $1 AND workspace_id = $2 AND subject_id = $3 AND state = 'active'
      RETURNING revision`,
    [session.tenantId, target.workspaceId, target.subjectId],
  );
  if (rows.length === 0) return false;
  // DAT-248 (reviewed #776, P3): the person's "last used" cannot point to a workspace from which it came out.
  await session.query('UPDATE fundacao.local_accounts SET last_workspace = NULL WHERE tenant_id = $1 AND subject_id = $2 AND last_workspace = $3', [session.tenantId, target.subjectId, target.workspaceId]);
  await record(session, {
    principal: context.actor,
    operation: 'identity.membership.revoke',
    resource: { kind: 'membership', id: target.subjectId },
    decision: 'allowed',
    policyVersion: NO_POLICY,
    requestId: context.requestId,
    payload: { workspaceId: target.workspaceId, revision: rows[0]!.revision },
  });
  return true;
}
