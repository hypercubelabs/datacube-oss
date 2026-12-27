import { registerWorkspaceIdentity } from './workspace-identity.ts';
// GET /v1/installation: version, profile and components (name, version, image digest, health). No secrets.
// Without configured security (missing context.security) the route is open, because it only exposes what CLI itself prints in
// `datacube status` and compact installation is only reachable by 127.0.0.1. With configured security (DATACUBE_OIDC_*) it
// requires valid session (verified token and Main resolved on the server, with revocation and membership) and uses the main
// tenant and workspace in references; without token, 401.
import { Refusal } from '@datacube/contracts-ts';
import { buildInstallation, loadManifest } from '@datacube/installation';
import type { Health, InstallationManifest } from '@datacube/installation';
import type { ApiContext, ApiModule, ReadinessCheck } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

export type Probe = () => Promise<void>;

export interface InstallationModuleOptions {
  /** Default: read from environment (DATACUBE_INSTALLATION_FILE and DATACUBE_IMAGES_LOCK_FILE) when registering route. */
  manifest?: () => InstallationManifest | undefined;
  /** Other services probes, by name of Compose service. Standard: DATACUBE_HEALTH_PROBES (name=url,name=url). */
  probes?: Record<string, Probe>;
  timeoutMs?: number;
  /** Default: read from environment (DATACUBE_POLARIS_*, DATACUBE_STORAGE_*). */
  storage?: { catalog: string; root: string; region: string; provider: 'local' | 'aws' };
}

export function httpProbe(url: string, timeoutMs: number): Probe {
  return async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    await response.arrayBuffer();
    if (!response.ok) throw new Error('probe unsuccessful');
  };
}

export function probesFromEnvironment(env: NodeJS.ProcessEnv, timeoutMs: number): Record<string, Probe> {
  const probes: Record<string, Probe> = {};
  for (const item of (env.DATACUBE_HEALTH_PROBES ?? '').split(',').map(part => part.trim()).filter(Boolean)) {
    const eq = item.indexOf('=');
    if (eq <= 0) throw new Error('DATACUBE_HEALTH_PROBES: use name=url');
    probes[item.slice(0, eq)] = httpProbe(item.slice(eq + 1), timeoutMs);
  }
  return probes;
}

async function settled(run: () => Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
  try {
    await Promise.race([run(), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Table storage of this installation, the same variables as @datacube/storage reads; without Polaris, nothing. */
export function storageFromEnvironment(env: NodeJS.ProcessEnv): { catalog: string; root: string; region: string; provider: 'local' | 'aws' } | undefined {
  if (!env.DATACUBE_POLARIS_ENDPOINT) return undefined;
  // Local storage (SeaweedFS in Compose) also supports S3. Only amazonaws.com and its subdomains
  // identify AWS endpoints. The region setting applies only to AWS.
  let host = '';
  try { host = new URL(env.DATACUBE_STORAGE_ENDPOINT ?? '').hostname; } catch { /* no valid endpoint: local */ }
  const provider = host === 'amazonaws.com' || host.endsWith('.amazonaws.com') ? 'aws' : 'local';
  return { catalog: env.DATACUBE_POLARIS_CATALOG ?? 'datacube', root: `s3://${env.DATACUBE_STORAGE_BUCKET ?? 'datacube'}/warehouse`, region: env.DATACUBE_STORAGE_REGION ?? 'us-east-1', provider };
}

function find(checks: ReadinessCheck[], name: string): ReadinessCheck | undefined {
  return checks.find(check => check.name === name);
}

export function createInstallationModule(options: InstallationModuleOptions = {}): ApiModule {
  return {
    name: 'installation',
    register(app, context: ApiContext) {
      registerWorkspaceIdentity(app,context);
      const timeoutMs = options.timeoutMs ?? context.readinessTimeoutMs ?? 2000;
      const manifest = (options.manifest ?? (() => loadManifest(process.env)))();
      const storage = 'storage' in options ? options.storage : storageFromEnvironment(process.env);
      const probes = options.probes ?? probesFromEnvironment(process.env, timeoutMs);
      const handler = async (request: Parameters<typeof withIdentity>[1]) => {
        const tenant = context.security
          ? await withIdentity(context, request, sessionRequirement, async ({ identity }) => ({ tenantId: identity.principal.tenantId, workspaceId: identity.principal.workspaceId }))
          : undefined;
        if (!manifest) throw new Refusal(503, 'dependency_unavailable');
        const database = find(context.readiness, 'database');
        const migrations = find(context.readiness, 'migrations');
        const names = Object.keys(probes);
        const [databaseOk, migrationsOk, ...probed] = await Promise.all([
          database ? settled(() => database.check(), timeoutMs) : Promise.resolve(false),
          migrations ? settled(() => migrations.check(), timeoutMs) : Promise.resolve(true),
          ...names.map(name => settled(probes[name]!, timeoutMs)),
        ]);
        const health: Record<string, Health> = { api: 'healthy', postgres: databaseOk ? 'healthy' : 'unavailable' };
        names.forEach((name, index) => { health[name] = probed[index] ? 'healthy' : 'unavailable'; });
        return buildInstallation({ manifest, health, migrationsApplied: migrationsOk, ...(storage ? { storage } : {}), ...(tenant ? { tenantId: tenant.tenantId, workspaceId: tenant.workspaceId } : {}) });
      };
      // With securely configured the token is checked before anything else (401 without touching the database).
      if (context.security) app.get('/v1/installation', { onRequest: authenticate(context) }, handler);
      else app.get('/v1/installation', handler);
    },
  };
}

export default createInstallationModule();
