// API security configuration from the environment. Without DATACUBE_OIDC_* the API rises without `security` and every
// protected route responds 503; incomplete or invalid configuration is climb error (the API does not go up "half open").
import { createIdentityService } from '@datacube/identity';
import type { IdentityConfig } from '@datacube/identity';
import { createSearchService } from '@datacube/search';
import { hiddenByMarkings } from '@datacube/policy';
import { createCatalogService,catalogSearchScope } from '@datacube/catalog';
import { retireNamespaceVolumes,reindexNamespaceVolumes } from '@datacube/volumes';
import { resolveSqlPolicyFunction } from '@datacube/runs';
import { createOntologyService, objectLiveCheck } from '@datacube/ontology';
import { createActionsService } from '@datacube/actions';
import { lazyActionPorts } from './action-ports.ts';
import { searchRevalidators } from './search-revalidators.ts';
import { searchFilters } from './search-filters.ts';
import { searchPopularity } from './search-popularity.ts';
import { createSnapshotReader } from '@datacube/storage';
import type { Storage } from '@datacube/storage';
import type { SecurityRuntime } from './auth.ts';

export class SecurityEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityEnvError';
  }
}

const oidc = ['DATACUBE_OIDC_ISSUER', 'DATACUBE_OIDC_AUDIENCE', 'DATACUBE_OIDC_JWKS_URI'] as const;

/** `storage` (DAT-33) brings the Iceberg/Polaris publisher from the snapshot commit and the storage gateway; without it the commit answers 503. */
export function securityFromEnv(env: Record<string, string | undefined>, storage?: Storage): SecurityRuntime | null {
  const present = oidc.filter(name => env[name]);
  if (present.length === 0) return null;
  if (present.length !== oidc.length) throw new SecurityEnvError(`defina ${oidc.join(', ')} juntas`);
  const keyText = env.DATACUBE_CURSOR_KEY;
  const cursorKey = keyText ? Buffer.from(keyText, 'base64') : Buffer.alloc(0);
  if (cursorKey.length < 32) throw new SecurityEnvError('DATACUBE_CURSOR_KEY must be a base64-encoded installation secret of at least 32 bytes');
  const policyKey = env.DATACUBE_POLICY_KEY ? Buffer.from(env.DATACUBE_POLICY_KEY, 'base64') : Buffer.alloc(0);
  if (policyKey.length < 32) throw new SecurityEnvError('DATACUBE_POLICY_KEY must be a base64-encoded installation secret of at least 32 bytes, distinct from DATACUBE_CURSOR_KEY');
  // One key per purpose: reuse it on cursors and policy version couple two uses of HMAC.
  if (policyKey.equals(cursorKey)) throw new SecurityEnvError('DATACUBE_POLICY_KEY e DATACUBE_CURSOR_KEY precisam ser diferentes');
  const config: IdentityConfig = {
    issuer: env.DATACUBE_OIDC_ISSUER!,
    audience: env.DATACUBE_OIDC_AUDIENCE!,
    jwksUri: env.DATACUBE_OIDC_JWKS_URI!,
    allowInsecureHttp: env.DATACUBE_OIDC_ALLOW_INSECURE_HTTP === 'true',
    ...(env.DATACUBE_DEFAULT_TENANT ? { defaultTenantId: env.DATACUBE_DEFAULT_TENANT } : {}),
    ...(env.DATACUBE_DEFAULT_WORKSPACE ? { defaultWorkspaceId: env.DATACUBE_DEFAULT_WORKSPACE } : {}),
    // IdP that does not emit `scope` (like Dex): DATACUBE_OIDC_SCOPES=off turns off the requirement; membership and policy continue to apply.
    ...(env.DATACUBE_OIDC_SCOPES === 'off' ? { scopes: { read: null, internal: null } } : {}),
  };
  try {
    // The catalog uses the same search cursor secret. No configured storage there is no publisher: the snapshot commit answers 503.
    const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey },sqlFunctions:resolveSqlPolicyFunction,namespaceVolumes:{retire:retireNamespaceVolumes,reindex:reindexNamespaceVolumes}, ...(storage ? { publisher: storage.publisher,tableDetails:storage.tableDetails } : {}) });
    // Ontology uses the same cursor secret (the `ontology-cursor` purpose has its own subkey). Without a snapshot reader configured the projection is turned off.
    const ontology = createOntologyService({ cursorKey, policy: { versionKey: policyKey }, catalog, ...(storage?{reader:createSnapshotReader({polaris:storage.polaris,s3:storage.s3})}:{}) });
    // The actions use ontology (reading, writing with If-Match) and the same policy version key; external effect and automation do not exist.
    const actionPorts = lazyActionPorts();
    const actions = createActionsService({ ontology, policy: { versionKey: policyKey }, functions: actionPorts.functions, notifications: actionPorts.notifications });
    // The search (Fundation) does not read the schema of ontology: objects enter the index with authorization recorded by the owner and the live conference is his door.
    const search = createSearchService({
      cursorKey, policyVersionKey: policyKey,
      catalogScope:(s,i)=>catalogSearchScope(s,i,policyKey),
      live: { [objectLiveCheck]: (session, workspaceId, ids) => ontology.liveObjects(session, workspaceId, ids) },
      // Foundation delegates ACL, existence and ancestor checks to the owner of each dados or catalog namespace.
      revalidate: searchRevalidators(catalog,actions,policyKey),
      filters:searchFilters(catalog,{versionKey:policyKey}),
      hidden:hiddenByMarkings,
      popularity:searchPopularity(catalog,{versionKey:policyKey},cursorKey),
    });
    return { identity: createIdentityService({ config }), search, policy: { versionKey: policyKey }, catalog, ontology, actions, actionPorts, ...(storage ? { storage: storage.bind(catalog, cursorKey),sharingReader:createSnapshotReader({polaris:storage.polaris,s3:storage.s3}) } : {}) };
  } catch (error) {
    throw new SecurityEnvError(error instanceof Error ? error.message : 'Invalid security configuration');
  }
}
