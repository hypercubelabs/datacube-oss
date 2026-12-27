// Trusted port for cache coordinator; never exposed by API.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ExecutionSpec } from '@datacube/contracts-ts';
import { Refusal } from '@datacube/contracts-ts';
import { selectRun } from './store.ts';

export async function getSubmittedSpec(session: TenantSession, identity: ResolvedIdentity, runId: string): Promise<{ spec: ExecutionSpec; revision: number }> {
  const row = await selectRun(session, identity.principal.workspaceId, runId);
  if (!row || row.subject_id !== identity.principal.subjectId) throw new Refusal(404, 'not_found');
  return { spec: row.spec, revision: row.revision };
}
