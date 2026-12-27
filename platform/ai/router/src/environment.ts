// Model router from the environment (DAT-43). Nothing here connects Jev, OpenAI Decisions or automatic mode: there is no variable for this.
//   DATACUBE_MODEL_CLOUD_HOSTS public hosts accepted for cloud provider, separated by comma (https, port 443). Empty or absent: no destination in the cloud (closed failure).
//   DATACUBE_MODEL_LOCAL_HOSTS accepted destinations for the local model (llama.cpp), each `host:porta` (`llama-local:8080`, `127.0.0.1:8080`, `[::1]:8080`), separated by comma.
//                                Only the listed host port is valid. Empty or missing: no local destination (closed failure).
//   DATACUBE_MODELS_OFFLINE true: installation without external network for models; local model only (false standard).
//   DATACUBE_MODEL_EGRESS_PROXY internal HTTP gateway address. Configured = CONNECT+TLS only by it, without direct fallback.
import type { Database } from '@datacube/db';
import type { DecideOptions } from '@datacube/policy';
import { providerVault } from '@datacube/secrets';
import type { SecretsService } from '@datacube/secrets';
import { createCloudTransport, createLlamaTransport, createModelRouter, parseListedHost } from './index.ts';
import type { ModelRouter } from './index.ts';
import type { ModelRouterOptions, PlatformModelResolver } from './service.ts';

/** The composition receives the service; only the router builds and uses the provider.* capacity. */
export function modelRouterWithVault(options: ModelRouterOptions, vault?: SecretsService): ModelRouter {
  return createModelRouter({...options,...(vault ? {secrets:providerVault(vault)} : {})});
}

export class ModelsEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelsEnvError';
  }
}

const hostPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[?[0-9a-f:]+\]?)$/i;

function hostsOf(name: string, value: string | undefined): string[] {
  const hosts = (value ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
  for (const host of hosts) if (!hostPattern.test(host)) throw new ModelsEnvError(`${name}: host inválido`);
  return hosts;
}

/** Local template destination list: each `host:porta` item. No port (or invalid port) is error, never "any port". */
function localHostsOf(value: string | undefined): string[] {
  const entries = (value ?? '').split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);
  for (const entry of entries) if (!parseListedHost(entry)) throw new ModelsEnvError('DATACUBE_MODEL_LOCAL_HOSTS: use host:porta em cada item');
  return entries;
}

export interface ModelsDeps {
  policy: DecideOptions;
  db: Database;
  secrets: SecretsService;
  /** Platform configuration (DAT-179 T7): Tess model and Decision API. */
  platformModel?: PlatformModelResolver;
  log?: (event: string, fields: Record<string, string | number | null>) => void;
}

export function modelRouterFromEnv(env: Record<string, string | undefined>, deps: ModelsDeps): ModelRouter {
  const cloudHosts = hostsOf('DATACUBE_MODEL_CLOUD_HOSTS', env.DATACUBE_MODEL_CLOUD_HOSTS);
  const localHosts = localHostsOf(env.DATACUBE_MODEL_LOCAL_HOSTS);
  const offline = env.DATACUBE_MODELS_OFFLINE;
  if (offline !== undefined && offline !== '' && offline !== 'true' && offline !== 'false') throw new ModelsEnvError('DATACUBE_MODELS_OFFLINE: use true ou false');
  let hosted;
  try { hosted = createCloudTransport({ allow: { hosts: cloudHosts }, ...(env.DATACUBE_MODEL_EGRESS_PROXY === undefined ? {} : { proxy: env.DATACUBE_MODEL_EGRESS_PROXY }) }); }
  catch { throw new ModelsEnvError('DATACUBE_MODEL_EGRESS_PROXY: endereço interno inválido'); }
  return createModelRouter({
    policy: deps.policy,
    db: deps.db,
    // The router only receives the narrow port (provider key), never the instance of the vault that the execution service also uses.
    secrets: providerVault(deps.secrets),
    offline: offline === 'true',
    transports: {
      hosted,
      local: createLlamaTransport({ hosts: localHosts }),
    },
    ...(deps.platformModel ? { platformModel: deps.platformModel } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });
}
