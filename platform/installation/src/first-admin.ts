import type { TenantSession } from '@datacube/db';
import { defaultWorkspaceId, ensureDefaultWorkspace, grantMembership } from '@datacube/identity';
import type { VerifiedToken } from '@datacube/identity';
import type { Principal } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { grantUsersTess } from './users-tess.ts';
import { firstAdminRequestId, recordInstallationAdmin } from './installation-admin.ts';

/** DAT-91: metric_view enters to the admin create and publish Metric Views; bootstrap backfill grants to existing installations. DAT-55: assistant-response, agent, conversation, model-invocation and agent-invocation are the types that Tess creates, reads and invokes; without them the admin received 404 in /v1/tess. Types of resource with administrative grant and the base operations; `ingest` only exists for the connector (ingestion/upload.ts and decide.ts) and `replace_snapshot` for the dataset (ingestion/connectors.ts, upload.ts and catalog/datasets.ts). */
export const adminKinds = ['function', 'project', 'folder', 'file', 'dataset', 'pipeline', 'notebook', 'action', 'run', 'runtime', 'engine', 'compute_pool', 'ai-search-endpoint', 'notification_destination', 'provider', 'model', 'routing-policy', 'query', 'connector', 'ingestion', 'catalog', 'schema', 'app', 'object-type', 'object-interface', 'ontology-branch', 'value-type', 'shared-property', 'workspace-identity', 'assistant-response', 'agent', 'conversation', 'model-invocation', 'agent-invocation', 'semantic-index', 'logic-function', 'logic-run', 'metric_view'] as const;
const baseOperations = ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'invoke', 'publish'];
// Administration of Workspace objects includes granting access; upgrade publishes missing operation.
const workspaceManagedKinds = ['function','folder','file','notebook','query','app','alert','tess_agent','job','pipeline','compute_pool','notification_destination'];
// `replace_snapshot` (replace table content, "Overwrite existing table") only exists for dataset and never comes from generic `write` type (DAT-58).
// New Module Types: `app` (Applications and Dashboards: create, read, write, publish, delete), `object-type` (Ontology: create, write; data reading continues requiring explicit columns) and `action` with
// `propose` and `approve` (Actions). The four eyes are the rule of the module of shares (approver does not invoke; `separationOfDuties` of the definition separates proposer and approveer), not from the concession.
export const adminOperations = (kind: string): string[] => (['schema', 'catalog'].includes(kind) ? [...baseOperations, 'create_volume', 'create_function'] : kind === 'connector' ? [...baseOperations, 'ingest'] : kind === 'dataset' ? [...baseOperations, 'replace_snapshot'] : kind === 'action' ? [...baseOperations, 'propose', 'approve'] : kind === 'ontology-branch' ? [...baseOperations, 'approve', 'grant'] : workspaceManagedKinds.includes(kind) ? [...baseOperations, 'grant'] : baseOperations);

/** Administrative policies of a workspace: one `installation-admin-<kind>` per type, for the `admin` group. Impotent by the normal path of publishPolicy. */
export async function seedWorkspacePolicies(session: TenantSession, workspaceId: string, context: { actor: Principal; requestId: string }): Promise<void> {
  for (const kind of adminKinds) {
    await publishPolicy(session, context, { policyId: `installation-admin-${kind}`, workspaceId, subject: { kind: 'group', id: 'admin' }, resource: { kind }, operations: adminOperations(kind) });
  }
}

/** Receives only token already verified by IdP; tenant installation transaction. */
export async function provisionFirstAdmin(session: TenantSession, token: VerifiedToken): Promise<void> {
  if (token.actor || (token.tenantId && token.tenantId !== 'installation') || (token.workspaceId && token.workspaceId !== defaultWorkspaceId)) throw new Error('invalid context');
  await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-first-admin'))");
  const { rows } = await session.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id = $1 AND workspace_id = $2 AND subject_kind = 'human' LIMIT 1", ['installation', defaultWorkspaceId]);
  if (rows.length) throw new Error();
  await ensureDefaultWorkspace(session, token.subject);
  const actor = { tenantId: 'installation', workspaceId: defaultWorkspaceId, subjectId: token.subject, subjectKind: 'human' as const, groups: ['admin'], purpose: 'bootstrap', sessionExpiresAt: new Date(token.expiresAt * 1000).toISOString() };
  await grantMembership(session, { actor, requestId: 'installation-first-admin' }, { workspaceId: defaultWorkspaceId, subjectId: token.subject, subjectKind: 'human', groups: ['admin'] });
  // Explicit administrative permissions. Columns never win wildcard: tabular reading requires own grant.
  await seedWorkspacePolicies(session, defaultWorkspaceId, { actor, requestId: 'installation-first-admin' });
  // DAT-179 T7: The installation administrator (other than the workspace admin) is the first installer.
  await recordInstallationAdmin(session, token.subject, token.subject, 'bootstrap', firstAdminRequestId);
  await grantUsersTess(session);
}
