// Reading the platform configuration by those who consume it (DAT-179 T7): Tess (model), the Decision API and the sending of e-mail.
// Order by field: 1) .env value of the process (DATACUBE_PLATFORM_*, or *_FILE), 2) record value, 3) nothing: the caller follows today's behavior.
// Change is valid by field: `reload` is reread soon (short cache), `restart` is frozen in the value seen in the process start and only changes with restart.
// Those who read here never consult the registration of providers and models of IA/ML (Serving) screens.
import { readFileSync } from 'node:fs';
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { fieldOf, validateValue } from './platform-config.ts';
import type { PlatformConfig } from './platform-config.ts';

export type ValueSource = 'env' | 'registry' | 'default';
export interface ResolvedValue { value: string | null; source: ValueSource }
export interface ResolvedSecret { ref: SecretRef | null; envText: string | null; source: ValueSource }

export interface PlatformReaderOptions {
  config: PlatformConfig;
  env?: Record<string, string | undefined>;
  now?: () => number;
  /** Cache validity of `reload` fields (default 2 s). */
  ttlMs?: number;
  readFile?: (path: string) => string;
}

export function createPlatformReader(options: PlatformReaderOptions) {
  const { config } = options;
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 2000;
  const readFile = options.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  const live = new Map<string, { at: number; tenant: string; entry: ResolvedValue }>();
  const frozen = new Map<string, ResolvedValue>();
  const frozenRefs = new Map<string, SecretRef | null>();

  function fromEnv(key: string): string | null {
    const f = fieldOf(key);
    if (!f) return null;
    try {
      const file = env[`${f.env}_FILE`];
      const raw = file ? readFile(file).trim() : env[f.env]?.trim();
      return raw ? validateValue(f, raw) : null;
    } catch { return null; }
  }

  /** Field value that's no secret. */
  async function value(s: TenantSession, key: string): Promise<ResolvedValue> {
    const f = fieldOf(key);
    if (!f || f.kind === 'secret') return { value: null, source: 'default' };
    const cached = f.apply === 'restart' ? frozen.get(s.tenantId + key) : undefined;
    if (cached) return cached;
    const hit = live.get(key);
    if (f.apply === 'reload' && hit && hit.tenant === s.tenantId && now() - hit.at < ttlMs) return hit.entry;
    const e = fromEnv(key);
    const entry: ResolvedValue = e !== null ? { value: e, source: 'env' } : await (async () => {
      const v = await config.value(s, key);
      return v !== null ? { value: v, source: 'registry' as const } : { value: null, source: 'default' as const };
    })();
    if (f.apply === 'restart') frozen.set(s.tenantId + key, entry); else live.set(key, { at: now(), tenant: s.tenantId, entry });
    if (entry.source === 'registry') await config.markApplied(s, [key]);
    return entry;
  }

  /** Secret: safe reference (record) or process .env text. Never cache text. */
  async function secret(s: TenantSession, key: string): Promise<ResolvedSecret> {
    const f = fieldOf(key);
    if (!f || f.kind !== 'secret') return { ref: null, envText: null, source: 'default' };
    const e = fromEnv(key);
    if (e !== null) return { ref: null, envText: e, source: 'env' };
    let ref: SecretRef | null;
    if (f.apply === 'restart') {
      if (!frozenRefs.has(s.tenantId + key)) { frozenRefs.set(s.tenantId + key, await config.secretRef(s, key)); await config.markApplied(s, [key]); }
      ref = frozenRefs.get(s.tenantId + key) ?? null;
    } else { ref = await config.secretRef(s, key); if (ref) await config.markApplied(s, [key]); }
    return { ref, envText: null, source: ref ? 'registry' : 'default' };
  }

  async function openSecret(s: TenantSession, actor: Principal, requestId: string, r: ResolvedSecret): Promise<string | null> {
    if (r.envText !== null) return r.envText;
    return r.ref ? config.openRef(s, actor, requestId, r.ref) : null;
  }

  return {
    value, secret, openSecret,
    /** Tess model: address and name (reload) and key (reference). Absent field = today's behavior. */
    async tessModel(s: TenantSession) {
      const [baseUrl, model, key] = await Promise.all([value(s, 'tess.model.base_url'), value(s, 'tess.model.name'), secret(s, 'tess.model.api_key')]);
      return { baseUrl, model, key };
    },
    async decision(s: TenantSession) {
      const [baseUrl, key] = await Promise.all([value(s, 'decision.base_url'), secret(s, 'decision.api_key')]);
      return { baseUrl, key };
    },
    /** SMTP of the platform: `restart` fields frozen in the match. Complete = all present; incomplete = follows today's behavior. */
    async email(s: TenantSession) {
      const [host, port, username, from, password] = await Promise.all([value(s, 'email.smtp_host'), value(s, 'email.smtp_port'), value(s, 'email.username'), value(s, 'email.from'), secret(s, 'email.password')]);
      return { host, port, username, from, password };
    },
    /** Forget the cache of `reload` fields. `restart` only change with another process. */
    clear() { live.clear(); },
  };
}
export type PlatformReader = ReturnType<typeof createPlatformReader>;

/** The platform configuration is from the Tenant `installation`, not the tenant of the person asking: the reader always opens a short transaction in that tenant. */
export const installationTenant = 'installation';
export type WithInstallation = <T>(fn: (s: TenantSession) => Promise<T>) => Promise<T>;
const asInstallation = (principal: Principal): Principal => ({ ...principal, tenantId: installationTenant, workspaceId: 'default' });

/** Router Solver: mounts, by call, what the platform configuration changes (Tess or Decision API). Without anything configured returns null: it is worth today's registration. */
export function platformModelResolver(reader: PlatformReader, config: PlatformConfig, withInstallation: WithInstallation) {
  return async (_s: TenantSession, principal: Principal, requestId: string, role: 'tess' | 'decision') => {
    const cfg = await withInstallation(async s => role === 'tess' ? await reader.tessModel(s) : { ...(await reader.decision(s)), model: { value: null, source: 'default' as const } });
    const baseUrl = cfg.baseUrl.value, model = cfg.model.value, key = cfg.key;
    if (baseUrl === null && model === null && !key.ref && key.envText === null) return null;
    // Key coming from the .env of the process (without registration): saved only in this call, in memory, and delivered when opening.
    const envText = key.envText;
    const envRef = { provider: 'local', id: `platform.${role}.env`, revision: '0' } as SecretRef;
    const secret = key.ref ?? (envText !== null ? envRef : null);
    const actor = asInstallation(principal);
    return {
      baseUrl, model, secret,
      open: async (ref: SecretRef) => envText !== null && ref.id === envRef.id ? envText : withInstallation(s => config.openRef(s, actor, requestId, ref)),
      live: async (ref: SecretRef) => (envText !== null && ref.id === envRef.id) || withInstallation(s => config.refLive(s, ref)),
    };
  };
}
