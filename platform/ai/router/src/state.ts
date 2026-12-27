// Mounts the RouterState of a decision from the database, DENTRO of the identity transaction: current routing policy, current version
// of each model allowed and current revision of each provider, plus the caller access to each model (policy rule `model`/`invoke`,
// that goes through the intersection with the delegated service when there is delegation). Nothing is stored in cache: each reading reflects the database
// of now, and that is why revoking (access rule, provider off, new policy) is worth the following decision.
import type { Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { RouteRefusal } from './errors.ts';
import type { RouterState } from './rules.ts';
import { currentModels, currentPolicy, currentProviders, toModel, toPolicy, toProvider } from './store.ts';

export interface StateRuntime {
  policy: DecideOptions;
  offline: () => boolean;
}

export async function loadState(rt: StateRuntime, session: TenantSession, identity: ResolvedIdentity, policyId: string): Promise<RouterState> {
  const principal: Principal = identity.principal;
  const workspaceId = principal.workspaceId;
  const policyRow = await currentPolicy(session, workspaceId, policyId);
  if (!policyRow) throw new RouteRefusal('policy_unavailable');
  const policy = toPolicy(session.tenantId, workspaceId, policyRow);
  const modelRows = await currentModels(session, workspaceId, [...new Set(policy.allowedModels.map(ref => ref.id))]);
  const models = modelRows.map(row => toModel(session.tenantId, workspaceId, row));
  const providers = (await currentProviders(session, workspaceId, [...new Set(modelRows.map(row => row.provider_id))])).map(row => toProvider(session.tenantId, workspaceId, row));
  const accessible = new Set<string>();
  for (const model of models) {
    // It is only worth asking what could still be a candidate; the rest already falls into the filters.
    if (!model.allowed) continue;
    const decision = await decide(session, identity, { resource: { tenantId: session.tenantId, workspaceId, kind: 'model', id: model.ref.id, version: model.ref.version }, operation: 'invoke', purpose: principal.purpose }, rt.policy);
    if (decision.allow) accessible.add(model.ref.id);
  }
  return {
    principal: { tenantId: principal.tenantId, workspaceId },
    authorized: true,
    expiresAt: Date.parse(principal.sessionExpiresAt),
    offline: rt.offline(),
    policy,
    providers,
    models,
    accessible,
  };
}
