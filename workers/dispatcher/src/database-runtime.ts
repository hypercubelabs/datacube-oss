// Updating of the seat runtime (database-python@N) in `runtime-register` (install.ts), which the `datacube up` rotates at each climb.
// The N review of the adapter is registered when it does not exist yet; the previous ones remain recorded (recycles and old installations) and only
// block the rise as long as they have runes in progress with another digest. Impotent: with N already registered with the same digest, nothing changes.
import type { TenantSession } from '../../../platform/db/src/index.ts';
import { getArtifact, databaseRuntimeVersion, databaseRuntimePreviousVersions, lockDatabaseRuntime } from '../../../platform/runs/src/index.ts';

export const DATABASE_RUNTIME_ID = 'database-python';

/**
 * * Before registering the current revision: lock runtime in workspace and check that no previous revision with another digest has run active.
 * Returns the revision to register and if it already exists (with approved digest); different digest in an already registered revision is installer error.
 */
export async function prepareDatabaseRuntimeUpgrade(session: TenantSession, tenantId: string, workspaceId: string, runtimeDigest: string): Promise<{ version: string; registered: boolean }> {
  await lockDatabaseRuntime(session, workspaceId);
  for (const previousVersion of databaseRuntimePreviousVersions) {
    const previous = await getArtifact(session, workspaceId, 'runtime', DATABASE_RUNTIME_ID, previousVersion);
    if (previous && previous.manifest.digest !== runtimeDigest) {
      const active = await session.query(`SELECT 1 FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2
        AND spec->'runtime'->>'id'=$3 AND spec->'runtime'->>'version'=$4
        AND state IN ('accepted','queued','preparing','running','committing','cancel_requested') LIMIT 1`, [tenantId, workspaceId, DATABASE_RUNTIME_ID, previousVersion]);
      if (active.rowCount) throw new Error(`Complete rungs of the runtime database-python@${previousVersion} before installing the ${databaseRuntimeVersion} version.`);
    }
  }
  const existing = await getArtifact(session, workspaceId, 'runtime', DATABASE_RUNTIME_ID, databaseRuntimeVersion);
  if (existing && existing.manifest.digest !== runtimeDigest) throw new Error('installed runtime differs from approved digest');
  return { version: databaseRuntimeVersion, registered: existing !== null };
}
