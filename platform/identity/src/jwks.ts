// IdP JWKS with exhale cache. Keys never come from token (jku/jwk/x5c are ignored and rejected);
// only the address configured by the operator. Closed failure: no valid key and no other, protected
// operation refuses (503); an expired key is never used "only this time".
import { importJWK } from 'jose';
import type { CryptoKey, JWK } from 'jose';
import type { SigningAlgorithm } from './config.ts';
import { IdentityUnavailable, TokenRejected } from './errors.ts';

export interface JwksDocument {
  body: unknown;
  /** max-age of the answer, when there is. */
  maxAgeSeconds?: number;
}
export type JwksFetcher = (uri: string) => Promise<JwksDocument>;

export interface JwksCacheOptions {
  uri: string;
  fetcher: JwksFetcher;
  /** Clock in milliseconds (injectable in tests). */
  now?: () => number;
  defaultTtlSeconds: number;
  minTtlSeconds: number;
  maxTtlSeconds: number;
  refreshCooldownSeconds: number;
  failureBackoffSeconds: number;
}

interface Entry {
  alg: SigningAlgorithm;
  key: CryptoKey;
}
interface State {
  keys: Map<string, Entry>;
  expiresAt: number;
}

const maxKeys = 20;
const kidPattern = /^[A-Za-z0-9._~:-]{1,128}$/;
// Members that only exist in private or symmetric key: a JWKS with them is IdP configuration error.
const forbiddenMembers = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k', 'priv'];
const b64url = /^[A-Za-z0-9_-]+$/;

function modulusBits(n: string): number {
  return Buffer.from(n, 'base64url').length * 8;
}

/** Signature algorithm that the public key supports, or null if the key is not used to Datacube. */
export function algorithmOf(jwk: Record<string, unknown>): SigningAlgorithm | null {
  for (const member of forbiddenMembers) if (member in jwk) return null;
  if (jwk.use !== undefined && jwk.use !== 'sig') return null;
  if (jwk.key_ops !== undefined && !(Array.isArray(jwk.key_ops) && jwk.key_ops.includes('verify'))) return null;
  let alg: SigningAlgorithm | null = null;
  if (jwk.kty === 'RSA' && typeof jwk.n === 'string' && typeof jwk.e === 'string' && b64url.test(jwk.n) && b64url.test(jwk.e)) {
    if (modulusBits(jwk.n) >= 2048) alg = 'RS256';
  } else if (jwk.kty === 'EC' && jwk.crv === 'P-256' && typeof jwk.x === 'string' && typeof jwk.y === 'string' && b64url.test(jwk.x) && b64url.test(jwk.y)) {
    alg = 'ES256';
  } else if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && typeof jwk.x === 'string' && b64url.test(jwk.x)) {
    alg = 'EdDSA';
  }
  if (alg === null) return null;
  if (jwk.alg !== undefined && jwk.alg !== alg) return null;
  return alg;
}

async function parse(body: unknown, allowed: readonly SigningAlgorithm[]): Promise<Map<string, Entry>> {
  const keys = new Map<string, Entry>();
  const doc = body as { keys?: unknown } | null;
  if (typeof doc !== 'object' || doc === null || !Array.isArray(doc.keys)) throw new Error('invalid jwks');
  const seen = new Set<string>();
  const dropped = new Set<string>();
  for (const raw of doc.keys.slice(0, maxKeys)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const jwk = raw as Record<string, unknown>;
    const kid = jwk.kid;
    if (typeof kid !== 'string' || !kidPattern.test(kid)) continue;
    // repeated kid is ambiguous: neither key is valid.
    if (seen.has(kid)) { dropped.add(kid); continue; }
    seen.add(kid);
    const alg = algorithmOf(jwk);
    if (alg === null || !allowed.includes(alg)) continue;
    try {
      keys.set(kid, { alg, key: await importJWK(jwk as unknown as JWK, alg) as CryptoKey });
    } catch {
      // key that library does not accept does not enter
    }
  }
  for (const kid of dropped) keys.delete(kid);
  return keys;
}

export class JwksCache {
  private readonly options: JwksCacheOptions;
  private readonly allowed: readonly SigningAlgorithm[];
  private readonly now: () => number;
  private state: State | null = null;
  private inflight: Promise<void> | null = null;
  private lastAttempt = Number.NEGATIVE_INFINITY;
  private lastFailure = Number.NEGATIVE_INFINITY;
  /** How many searches were made to IdP (observable in the tests). */
  fetches = 0;

  constructor(options: JwksCacheOptions, allowed: readonly SigningAlgorithm[]) {
    this.options = options;
    this.allowed = allowed;
    this.now = options.now ?? Date.now;
  }

  /** Check key for `kid` and token header algorithm. */
  async getKey(kid: string, alg: SigningAlgorithm): Promise<CryptoKey> {
    const { options } = this;
    if (!this.state || this.now() >= this.state.expiresAt) {
      // Absent or expired cache: no bem-sucedida search there is no key.
      if (this.now() - this.lastFailure < options.failureBackoffSeconds * 1000) throw new IdentityUnavailable();
      try {
        await this.refresh();
      } catch {
        throw new IdentityUnavailable();
      }
    }
    let entry = this.state?.keys.get(kid);
    if (!entry && this.now() - this.lastAttempt >= options.refreshCooldownSeconds * 1000) {
      // unknown kid: possible key rotation. A search, at most one per interval; failed to maintain cache.
      try {
        await this.refresh();
      } catch {
        // continues with cache still valid; kid remains unknown
      }
      entry = this.state?.keys.get(kid);
    }
    if (!entry) throw new TokenRejected('unknown_kid');
    if (entry.alg !== alg) throw new TokenRejected('alg');
    return entry.key;
  }

  private refresh(): Promise<void> {
    // One search at a time: Simultaneous requests share the same answer.
    this.inflight ??= this.load().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async load(): Promise<void> {
    const { options } = this;
    this.lastAttempt = this.now();
    this.fetches += 1;
    try {
      const document = await options.fetcher(options.uri);
      const keys = await parse(document.body, this.allowed);
      const ttl = Math.min(options.maxTtlSeconds, Math.max(options.minTtlSeconds, document.maxAgeSeconds ?? options.defaultTtlSeconds));
      this.state = { keys, expiresAt: this.now() + ttl * 1000 };
    } catch (error) {
      this.lastFailure = this.now();
      throw error;
    }
  }
}

export interface HttpFetcherOptions {
  timeoutMs: number;
  maxBytes: number;
}

/** Search JWKS for HTTP(S): no redirection, with timeframe and byte limit, only JSON. */
export function httpJwksFetcher(options: HttpFetcherOptions): JwksFetcher {
  return async uri => {
    const response = await fetch(uri, {
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs),
      headers: { accept: 'application/json' },
    });
    if (response.status !== 200) throw new Error('jwks: status inesperado');
    const type = response.headers.get('content-type') ?? '';
    if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(type)) throw new Error('jwks: unexpected content type');
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > options.maxBytes) throw new Error('jwks: resposta grande demais');
    if (!response.body) throw new Error('jwks: resposta vazia');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > options.maxBytes) {
        await reader.cancel();
        throw new Error('jwks: resposta grande demais');
      }
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    const control = response.headers.get('cache-control') ?? '';
    const match = /(?:^|[,\s])max-age=(\d{1,9})(?:[,\s]|$)/i.exec(control);
    const noCache = /(?:^|[,\s])(?:no-store|no-cache)(?:[,\s]|$)/i.test(control);
    return { body, maxAgeSeconds: noCache ? 0 : match ? Number(match[1]) : undefined };
  };
}
