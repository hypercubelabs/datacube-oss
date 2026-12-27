// Workspace policy has changed while run was working (creating a table already changes its version). Run is again authorized with the policy of now, as
// in a new admission: definition, credentials and entries. Input read only applies if today the run owner reads it INTEIRA (no filter, no mask, all the
// columns): then nothing he read before was no longer allowed. He denied, or reading is partial, returns the version of the admission and the catalog refuses the
// commit. Writing on the output the catalogue decides again always.
import type { TenantSession } from '@datacube/db';
import type { ExecutionSpec, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { catalogExecutionPolicyVersion } from '@datacube/policy';
import { getArtifactByDigest } from './registry.ts';
import { authorize } from './access.ts';
import type { Deps, RequestContext } from './deps.ts';

export async function readmit(deps: Deps, session: TenantSession, identity: ResolvedIdentity, spec: ExecutionSpec, ctx: RequestContext, readsInFull: (input: ResourceRef) => Promise<boolean>): Promise<string> {
  const { tenantId, workspaceId } = identity.principal;
  // The same stakes of the commit, in the same order: no policy enters between this decision and the record.
  for (const scope of ['metastore', workspaceId]) await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${tenantId}\n${scope}`]);
  const current = await catalogExecutionPolicyVersion(session, identity, [...spec.inputs, ...spec.outputs].map(table => table.resource), deps.policy.versionKey);
  if (current === spec.policyVersion) return current;
  const definition = await getArtifactByDigest(session, workspaceId, spec.definitionDigest);
  if (!definition || !await authorize(deps, session, identity, { tenantId, workspaceId, kind: definition.kind, id: definition.id, version: definition.version }, 'execute', ctx)) return spec.policyVersion;
  for (const secret of spec.secrets)
    if (!await authorize(deps, session, identity, { tenantId, workspaceId, kind: 'secret', id: secret.id, version: secret.revision }, 'use', ctx)) return spec.policyVersion;
  for (const input of spec.inputs) if (!await readsInFull(input.resource)) return spec.policyVersion;
  return current;
}
