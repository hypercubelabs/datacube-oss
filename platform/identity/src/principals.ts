// Directory derived from current memberships. Never consult IdP or expose local credentials.
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import { assertValid, Refusal } from '@datacube/contracts-ts';
import { identityWorkspace } from './management.ts';
import type { PrincipalPage } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from './service.ts';
import { findMemberships } from './memberships.ts';

export async function searchWorkspacePrincipals(session: TenantSession, workspaceId: string, q = ''): Promise<PrincipalPage> {
  await identityWorkspace(session,workspaceId);
  if (q.length > 256 || /[\u0000-\u001f\u007f]/.test(q)) throw new Refusal(400, 'invalid_schema');
  const { rows } = await session.query<{ kind: 'human' | 'group' | 'service'; id: string; displayName: string }>(`
    WITH active AS (SELECT subject_id, subject_kind, groups FROM fundacao.memberships
      WHERE tenant_id=$1 AND workspace_id=$2 AND state='active'), directory AS (
      SELECT m.subject_kind AS kind, m.subject_id::text AS id, coalesce(a.email, m.subject_id::text) AS "displayName"
        FROM active m LEFT JOIN fundacao.local_accounts a ON a.tenant_id=$1 AND a.subject_id=m.subject_id
       WHERE m.subject_kind IN ('human','service')
      UNION SELECT 'group', group_id, name FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND NOT deleted
    ) SELECT * FROM directory WHERE strpos(lower(id), lower($3))>0 OR strpos(lower("displayName"), lower($3))>0
      ORDER BY lower("displayName"), kind, id LIMIT 101`, [session.tenantId, workspaceId, q]);
  return assertValid('PrincipalPage', { items: rows.slice(0, 100), truncated: rows.length > 100 });
}

/** It exists in the PEDIDO workspace (the owner of an connected catalog lives in the source workspace): explicit reading of it (DAT-248 3b). */
export function workspacePrincipalExists(session: TenantSession, workspaceId: string, kind: 'human' | 'group', id: string): Promise<boolean> {
  return withWorkspaceScope(session, workspaceId, () => workspacePrincipalExistsIn(session, workspaceId, kind, id));
}
async function workspacePrincipalExistsIn(session: TenantSession, workspaceId: string, kind: 'human' | 'group', id: string): Promise<boolean> {
  await identityWorkspace(session,workspaceId);
  if (kind === 'group') return (await session.query('SELECT 1 FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=$3 AND NOT deleted',[session.tenantId,workspaceId,id])).rows.length>0;
  return (await session.query(`SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND state='active'
    AND subject_kind='human' AND subject_id=$3 LIMIT 1`, [session.tenantId, workspaceId, id])).rows.length > 0;
}

/** E-mail of active owner contact; no authentication material crosses this port. */
export async function workspacePrincipalEmail(s:TenantSession,ws:string,subject:string):Promise<string|null>{
 // Owner contact in the required workspace (the overall destination is in default): explicit reading of it (DAT-248 3b).
 return (await withWorkspaceScope(s,ws,()=>s.query<{email:string}>(`SELECT a.email FROM fundacao.local_accounts a JOIN fundacao.memberships m ON m.tenant_id=a.tenant_id AND m.subject_id=a.subject_id
 WHERE a.tenant_id=$1 AND m.workspace_id=$2 AND m.subject_id=$3 AND m.subject_kind='human' AND m.state='active' AND NOT a.provision_pending LIMIT 1`,[s.tenantId,ws,subject]))).rows[0]?.email??null;
}

/** Internal door to validate global administrative resources in canonical workspace. It does
 * not resolve login or admit delegation: it requires current administrative membership of the same sujeito/tenant. */
export async function workspaceAdminIdentity(s:TenantSession,i:ResolvedIdentity,ws:string):Promise<ResolvedIdentity|null>{
 if(i.principal.tenantId!==s.tenantId||i.delegate||i.principal.delegatedSubjectId)return null;
 const membership=(await findMemberships(s,i.principal.subjectId,ws)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind&&m.groups.includes('admin'));
 return membership?{...i,principal:{...i.principal,workspaceId:membership.workspaceId,groups:membership.groups}}:null;
}
