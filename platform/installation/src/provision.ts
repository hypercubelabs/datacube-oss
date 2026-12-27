// Provisioning of a workspace within the account (DAT-248, ADR-28): a withTenant(conta) transaction. The POST /v1/account/workspaces route ( API account module) calls this function; `createdBy` records who asked without making it administrator.
// Bootstrap and the first administrator use the same parts with the `default` workspace.
import type { TenantSession } from '@datacube/db';
import { ensureMembershipGroups, grantMembership, identityWorkspaceLock } from '@datacube/identity';
import { seedWorkspaceCompute } from '@datacube/runs';
import { seedWorkspaceCatalog } from './catalog-names.ts';
import { seedWorkspacePolicies } from './first-admin.ts';
import { bootstrapWorkspace } from './workspace.ts';

export interface ProvisionWorkspaceInput { workspaceId: string; name: string; adminSubject?: string; createdBy?: string }
const defaultQueryLimits = { timeoutSeconds: 300, maxRows: 10000 };

/**
 * * Creates workspace: `provisioning` registry, settings, administrative policies, standard catalog/scheme, factory computing (engines, runtimes and pools, DAT-290) and, if there is `adminSubject`,
 * `admin` membership with Home and Shared rule. `active` last, in the same commit. Impotent: repeat does not duplicate anything.
 */
export async function provisionWorkspace(session: TenantSession, input: ProvisionWorkspaceInput): Promise<void> {
  const { workspaceId, name, adminSubject, createdBy } = input;
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`workspace-create:${session.tenantId}`]);
  const by = adminSubject ?? 'system-installer';
  const created = await session.query("INSERT INTO fundacao.workspaces (tenant_id, workspace_id, name, state, created_by) VALUES ($1, $2, $3, 'provisioning', $4) ON CONFLICT (tenant_id, workspace_id) DO NOTHING", [session.tenantId, workspaceId, name, createdBy ?? by]);
  // It already exists and is active: nothing to redo (publishPolicy would open new versions).
  if (!created.rowCount && (await session.query("SELECT 1 FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2 AND state='active'", [session.tenantId, workspaceId])).rowCount) return;
  await session.query("INSERT INTO fundacao.workspace_settings (tenant_id, workspace_id, name, default_timezone, query_limits) VALUES ($1, $2, $3, 'UTC', $4) ON CONFLICT (tenant_id, workspace_id) DO NOTHING", [session.tenantId, workspaceId, name, JSON.stringify(defaultQueryLimits)]);
  const principal = { tenantId: session.tenantId, workspaceId, subjectId: by, subjectKind: (adminSubject ? 'human' : 'service') as 'human' | 'service', groups: ['admin'], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  const context = { actor: principal, requestId: `workspace-provision-${workspaceId}` };
  await identityWorkspaceLock(session, workspaceId);
  await ensureMembershipGroups(session, workspaceId, ['admin', 'users'], by);
  if (adminSubject) await grantMembership(session, context, { workspaceId, subjectId: adminSubject, subjectKind: 'human', groups: ['admin'] });
  await seedWorkspacePolicies(session, workspaceId, context);
  await seedWorkspaceCatalog(session, workspaceId, { principal, requestId: context.requestId });
  await bootstrapWorkspace(session, workspaceId);
  await seedWorkspaceCompute(session, workspaceId, context.requestId);
  await session.query("UPDATE fundacao.workspaces SET state='active', revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND state='provisioning'", [session.tenantId, workspaceId]);
}
