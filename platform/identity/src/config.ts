// Validated identity setting once, on the climb. The operator fixes emitter, audience and JWKS; there is no
// dynamic endpoint discovery (nothing that the token or IdP responds changes where we search for keys).
import { idPattern } from '@datacube/db';

export type SigningAlgorithm = 'RS256' | 'ES256' | 'EdDSA';
export const defaultAlgorithms: readonly SigningAlgorithm[] = ['RS256', 'ES256', 'EdDSA'];

export interface IdentityConfig {
  /** Exact value expected in the `iss` (literal comparison without normalization). */
  issuer: string;
  /** Value that the `aud` clay must contain. */
  audience: string;
  /** IdP JWKS address, configured by the operator. https, or http loopback only / with allowInsecureHttp. */
  jwksUri: string;
  /** Accepted algorithms (closed list; never `none` or HMAC). Pattern: RS256, ES256, EdDSA. */
  algorithms?: SigningAlgorithm[];
  /** Watch tolerance for exp/nbf/iat in seconds (0 to 300). Standard 60. */
  clockSkewSeconds?: number;
  /** Maximum life accepted from a token (exp - iat) in seconds (60 to 604800). Standard 86400. */
  maxTokenLifetimeSeconds?: number;
  jwks?: {
    /** TTL when the answer doesn't bring max-age. Standard 300. */
    defaultTtlSeconds?: number;
    minTtlSeconds?: number;
    maxTtlSeconds?: number;
    /** Minimum interval between searches fired by unknown `kid`. 30 pattern. */
    refreshCooldownSeconds?: number;
    /** After a failed search, wait before trying again. 5 pattern. */
    failureBackoffSeconds?: number;
    timeoutMs?: number;
    maxBytes?: number;
  };
  /** Allows JWKS at http out of loopback (private compose network). False pattern. */
  allowInsecureHttp?: boolean;
  /** Names of the lims that IdP fills out for Datacube. */
  claims?: { tenant?: string; workspace?: string; scope?: string };
  /** Tenant/workspace when the token does not bring them (installation of a tenant only). */
  defaultTenantId?: string;
  defaultWorkspaceId?: string;
  /** Scopes required by route type; null disconnects requirement (IdP that does not emit `scope`). */
  scopes?: { read?: string | null; internal?: string | null };
  /** Purpose of the Main, secured by the server. */
  purposes?: { human?: string; service?: string };
}

export interface ResolvedIdentityConfig {
  issuer: string;
  audience: string;
  jwksUri: string;
  algorithms: SigningAlgorithm[];
  clockSkewSeconds: number;
  maxTokenLifetimeSeconds: number;
  jwks: { defaultTtlSeconds: number; minTtlSeconds: number; maxTtlSeconds: number; refreshCooldownSeconds: number; failureBackoffSeconds: number; timeoutMs: number; maxBytes: number };
  claims: { tenant: string; workspace: string; scope: string };
  defaultTenantId: string | null;
  defaultWorkspaceId: string | null;
  scopes: { read: string | null; internal: string | null };
  purposes: { human: string; service: string };
}

export class IdentityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentityConfigError';
  }
}

function int(label: string, value: number | undefined, fallback: number, min: number, max: number): number {
  const chosen = value ?? fallback;
  if (!Number.isInteger(chosen) || chosen < min || chosen > max) throw new IdentityConfigError(`${label} fora do intervalo ${min}..${max}`);
  return chosen;
}

function text(label: string, value: string | undefined, fallback: string): string {
  const chosen = value ?? fallback;
  if (typeof chosen !== 'string' || chosen.length < 1 || chosen.length > 200) throw new IdentityConfigError(`Invalid ${label}`);
  return chosen;
}

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

/** JWKS comes from the operator; still refuses credentials in the URL and http out of loopback without explicit consent. */
export function assertJwksUri(uri: string, allowInsecureHttp: boolean): URL {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new IdentityConfigError('Invalid jwksUri');
  }
  if (url.username || url.password) throw new IdentityConfigError('jwksUri cannot contain credentials');
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && (allowInsecureHttp || loopback.has(url.hostname))) return url;
  throw new IdentityConfigError('jwksUri precisa ser https (ou http em loopback / com allowInsecureHttp)');
}

export function resolveConfig(config: IdentityConfig): ResolvedIdentityConfig {
  if (typeof config.issuer !== 'string' || config.issuer.length < 1 || config.issuer.length > 2048) throw new IdentityConfigError('Invalid issuer');
  try {
    new URL(config.issuer);
  } catch {
    throw new IdentityConfigError('issuer precisa ser uma URI (contrato Session.issuer)');
  }
  if (typeof config.audience !== 'string' || config.audience.length < 1 || config.audience.length > 512) throw new IdentityConfigError('Invalid audience');
  assertJwksUri(config.jwksUri, config.allowInsecureHttp === true);
  const algorithms = [...(config.algorithms ?? defaultAlgorithms)];
  if (algorithms.length === 0 || algorithms.some(a => !defaultAlgorithms.includes(a))) throw new IdentityConfigError('algorithms: só RS256, ES256 e EdDSA');
  for (const [label, value] of [['defaultTenantId', config.defaultTenantId], ['defaultWorkspaceId', config.defaultWorkspaceId]] as const) {
    if (value !== undefined && !idPattern.test(value)) throw new IdentityConfigError(`${label} does not match the identifier format`);
  }
  const jwks = config.jwks ?? {};
  const minTtl = int('jwks.minTtlSeconds', jwks.minTtlSeconds, 30, 1, 3600);
  const maxTtl = int('jwks.maxTtlSeconds', jwks.maxTtlSeconds, 3600, minTtl, 86_400);
  return {
    issuer: config.issuer,
    audience: config.audience,
    jwksUri: config.jwksUri,
    algorithms,
    clockSkewSeconds: int('clockSkewSeconds', config.clockSkewSeconds, 60, 0, 300),
    maxTokenLifetimeSeconds: int('maxTokenLifetimeSeconds', config.maxTokenLifetimeSeconds, 86_400, 60, 604_800),
    jwks: {
      defaultTtlSeconds: int('jwks.defaultTtlSeconds', jwks.defaultTtlSeconds, 300, minTtl, maxTtl),
      minTtlSeconds: minTtl,
      maxTtlSeconds: maxTtl,
      refreshCooldownSeconds: int('jwks.refreshCooldownSeconds', jwks.refreshCooldownSeconds, 30, 0, 3600),
      failureBackoffSeconds: int('jwks.failureBackoffSeconds', jwks.failureBackoffSeconds, 5, 0, 600),
      timeoutMs: int('jwks.timeoutMs', jwks.timeoutMs, 3000, 100, 30_000),
      maxBytes: int('jwks.maxBytes', jwks.maxBytes, 65_536, 1024, 1_048_576),
    },
    claims: {
      tenant: text('claims.tenant', config.claims?.tenant, 'datacube_tenant'),
      workspace: text('claims.workspace', config.claims?.workspace, 'datacube_workspace'),
      scope: text('claims.scope', config.claims?.scope, 'scope'),
    },
    defaultTenantId: config.defaultTenantId ?? null,
    defaultWorkspaceId: config.defaultWorkspaceId ?? null,
    scopes: {
      read: config.scopes?.read === undefined ? 'datacube.read' : config.scopes.read,
      internal: config.scopes?.internal === undefined ? 'datacube.internal' : config.scopes.internal,
    },
    purposes: { human: text('purposes.human', config.purposes?.human, 'interactive'), service: text('purposes.service', config.purposes?.service, 'service') },
  };
}
