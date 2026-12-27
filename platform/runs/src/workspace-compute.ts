// Factory computing of a workspace (DAT-290). The installer registers engines, runtimes and pools in the `default` workspace from the verified adapters;
// the other workspaces of the account receive a copy of that record. The API does not have the adapters or the signature key: the source is the database.
import type { TenantSession } from '@datacube/db';
import type { ArtifactManifest, Budget, EngineAdapter, Principal, RuntimeVersion } from '@datacube/contracts-ts';
import { defaultWorkspaceId, findMemberships, grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { getArtifact, registerArtifact, registerComputePool, registerEngine } from './registry.ts';
import { getRuntimeVersion, registerRuntimeVersion } from './runtimes.ts';

/** The factory computing system is registered; its pools are the installer's (compact-pools.ts). */
export const installerSubject = 'installation-cli';
/** Service account running runs: Without it in workspace, no run of it walks. */
export const dispatcherSubject = 'svc-dispatcher';
/** Definition that ingestion validates before loading a file (platform/ingestion); id loads the content digest. */
const seededDefinitions = 'ingest-validate-%';

export interface WorkspaceComputeResult { engines: number; pools: string[] }

/** Admission requires read+execute in the pool: Factory pools are born with Can use for the `users` group (DAT-79). */
export async function publishInstallerPoolUse(s: TenantSession, actor: Principal, requestId: string, workspaceId: string, poolId: string): Promise<void> {
  await publishPolicy(s, { actor, requestId }, { policyId: `users-use-pool-${poolId}`, workspaceId, subject: { kind: 'group', id: 'users' }, resource: { kind: 'compute_pool', id: poolId }, operations: ['read', 'execute'] });
}

/**
 * * Leaves workspace with the same `default` factory engines, runtimes and pools. Impotent: when updating the installation, new engine and runtime arrive
 * at every workspace; pool that already exists (even deleted or adjusted by the administrator) is never played. The pool
 * is born stopped and wakes up at the first query: a new workspace does not reserve the capacity of others.
 */
export async function seedWorkspaceCompute(s: TenantSession, workspaceId: string, requestId: string): Promise<WorkspaceComputeResult> {
  const result: WorkspaceComputeResult = { engines: 0, pools: [] };
  if (workspaceId === defaultWorkspaceId) return result;
  // The same installer lock: the copy never reads a half record.
  await s.query("SELECT pg_advisory_xact_lock(hashtext('datacube-runtime-install'))");
  const engines = (await s.query<{ engine_id: string; capabilities: EngineAdapter }>(
    "SELECT engine_id, capabilities FROM fundacao.engines WHERE tenant_id=$1 AND workspace_id=$2 AND state='enabled' ORDER BY engine_id", [s.tenantId, defaultWorkspaceId])).rows;
  if (!engines.length) return result;
  const actor: Principal = { tenantId: s.tenantId, workspaceId, subjectId: installerSubject, subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() };
  const ctx = { actor, requestId };
  for (const { engine_id: id, capabilities } of engines) {
    const { ref: _ref, ...descriptor } = capabilities;
    await registerEngine(s, ctx, workspaceId, { id, ...descriptor });
    result.engines += 1;
  }
  const artifacts = (await s.query<{ manifest: ArtifactManifest; content: string | null }>(
    `SELECT a.manifest, a.content FROM fundacao.artifacts a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND (a.artifact_id LIKE $3 OR a.kind='runtime' AND EXISTS(
       SELECT 1 FROM fundacao.engines e WHERE e.tenant_id=a.tenant_id AND e.workspace_id=a.workspace_id AND e.state='enabled' AND e.capabilities->>'runtimeDigest'=a.manifest->>'digest'))
     ORDER BY a.artifact_id, a.version`, [s.tenantId, defaultWorkspaceId, seededDefinitions])).rows;
  for (const { manifest, content } of artifacts) {
    const present = await getArtifact(s, workspaceId, manifest.kind, manifest.ref.id, manifest.ref.version);
    if (present && present.manifest.digest !== manifest.digest) throw new Error(`factory artifact ${manifest.ref.id}@${manifest.ref.version} diverges in workspace ${workspaceId}`);
    // The signature covers the digest, which does not change; only the address becomes the workspace.
    if (!present) await registerArtifact(s, manifest.kind === 'runtime' ? ctx : { ...ctx, owner: 'ingestion' }, { manifest: { ...manifest, ref: { ...manifest.ref, workspaceId } }, ...(content === null ? {} : { content }) });
  }
  const runtimes = (await s.query<{ descriptor: RuntimeVersion }>(
    `SELECT r.descriptor FROM fundacao.runtime_versions r JOIN fundacao.engines e ON e.tenant_id=r.tenant_id AND e.workspace_id=r.workspace_id AND e.engine_id=r.descriptor->>'engineId'
      WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND r.retired_at IS NULL AND e.state='enabled' AND e.capabilities->>'runtimeDigest'=r.descriptor->>'digest' ORDER BY r.name, r.version`, [s.tenantId, defaultWorkspaceId])).rows;
  for (const { descriptor } of runtimes) if (!await getRuntimeVersion(s, workspaceId, descriptor)) await registerRuntimeVersion(s, ctx, descriptor);
  if (!(await findMemberships(s, dispatcherSubject, workspaceId)).length) await grantMembership(s, ctx, { workspaceId, subjectId: dispatcherSubject, subjectKind: 'service', groups: [] });
  const pools = (await s.query<{ pool_id: string; engine_id: string; budget: Budget }>(
    `SELECT p.pool_id, p.engine_id, p.budget FROM fundacao.compute_pools p JOIN fundacao.engines e USING(tenant_id,workspace_id,engine_id)
      WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.created_by=$3 AND p.created_by_kind='service' AND e.state='enabled'
        AND NOT EXISTS(SELECT 1 FROM fundacao.compute_pools mine WHERE mine.tenant_id=p.tenant_id AND mine.workspace_id=$4 AND mine.pool_id=p.pool_id) ORDER BY p.pool_id`,
    [s.tenantId, defaultWorkspaceId, installerSubject, workspaceId])).rows;
  for (const pool of pools) {
    await registerComputePool(s, ctx, workspaceId, { poolId: pool.pool_id, engineId: pool.engine_id, state: 'stopped', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: pool.budget });
    await s.query("UPDATE fundacao.compute_pools SET stopped_reason='auto_stop', min_processes=0, auto_stop_minutes=1 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3", [s.tenantId, workspaceId, pool.pool_id]);
    await publishInstallerPoolUse(s, actor, requestId, workspaceId, pool.pool_id);
    result.pools.push(pool.pool_id);
  }
  return result;
}
