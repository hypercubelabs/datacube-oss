// Token OIDC (access token JWT) validation by JWKS: signature, algorithm, kid, issuer, audience, exp, nbf, iat, maximum
// life and form of the lims. Do not consult the database: revocation and membership are checked later in transaction.
import { createHash } from 'node:crypto';
import { decodeProtectedHeader, errors, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { idPattern } from '@datacube/db';
import type { ResolvedIdentityConfig, SigningAlgorithm } from './config.ts';
import { TokenRejected } from './errors.ts';
import type { TokenRejection } from './errors.ts';
import type { JwksCache } from './jwks.ts';

export interface VerifiedToken {
  /** Claim `sub`, already in the pattern of the contract identifier. */
  subject: string;
  /** Tenant/workspace declared by IdP (dic validated later against memberships, never authority). */
  tenantId: string | null;
  workspaceId: string | null;
  scopes: string[];
  /** `act.sub` (RFC 8693): service acting on behalf of `subject`. */
  actor: string | null;
  jti: string | null;
  sid: string | null;
  /** Seconds since the time. */
  issuedAt: number | null;
  /** `auth_time` signed: authentication moment, distinct from the token issue; no fallback for iat. */
  authenticatedAt: number | null;
  expiresAt: number;
  /**
   * Identify a token for revocation using the hex SHA-256 digest of its signed `header.payload` without storing the token.
   * Exclude the signature so equivalent signature encodings accepted by the verifier share the same revocation record.
   */
  fingerprint: string;
}

const maxTokenBytes = 8192;
const bearer = /^Bearer ([A-Za-z0-9._~+/=-]+)$/i;
const compact = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const kidPattern = /^[A-Za-z0-9._~:-]{1,128}$/;

/** Canonic base64url segment: decode and encode again returns exactly the received text (without bits remaining). */
export const isCanonicalBase64url = (segment: string): boolean => Buffer.from(segment, 'base64url').toString('base64url') === segment;

// Headers that carry key or extension within the token itself: we never trust them.
const forbiddenHeaders = ['jku', 'jwk', 'x5u', 'x5c', 'x5t', 'x5t#S256', 'crit', 'zip', 'b64'];

function reject(reason: TokenRejection): never {
  throw new TokenRejected(reason);
}

function claimText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length >= 1 && value.length <= max ? value : null;
}

function scopesOf(value: unknown): string[] {
  if (typeof value === 'string') return value.split(/\s+/).filter(Boolean).slice(0, 100);
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').slice(0, 100);
  return [];
}

function idClaim(payload: JWTPayload, name: string): string | null {
  const value = payload[name];
  if (value === undefined || value === null) return null;
  // Present but out of the pattern: ill-formed token, not a value to ignore.
  if (typeof value !== 'string' || !idPattern.test(value)) reject('claims');
  return value;
}

export interface TokenVerifier {
  verify(authorization: string | undefined): Promise<VerifiedToken>;
}

export function createTokenVerifier(config: ResolvedIdentityConfig, jwks: JwksCache, now: () => Date = () => new Date()): TokenVerifier {
  return {
    async verify(authorization) {
      const match = typeof authorization === 'string' ? bearer.exec(authorization) : null;
      const token = match?.[1];
      if (!token || token.length > maxTokenBytes || !compact.test(token)) reject('malformed');
      const [headerSegment, payloadSegment, signatureSegment] = token.split('.') as [string, string, string];
      // Same sequence of bytes with different text is variant of the same token: it refuses each token to have one shape.
      if (![headerSegment, payloadSegment, signatureSegment].every(isCanonicalBase64url)) reject('malformed');
      let header;
      try {
        header = decodeProtectedHeader(token);
      } catch {
        reject('malformed');
      }
      const alg = header.alg;
      if (typeof alg !== 'string' || !(config.algorithms as readonly string[]).includes(alg)) reject('alg');
      for (const name of forbiddenHeaders) if (name in header) reject('malformed');
      if (typeof header.kid !== 'string' || !kidPattern.test(header.kid)) reject('kid');
      const key = await jwks.getKey(header.kid, alg as SigningAlgorithm);
      const current = now();
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, key, {
          algorithms: [alg],
          issuer: config.issuer,
          audience: config.audience,
          clockTolerance: config.clockSkewSeconds,
          currentDate: current,
          requiredClaims: ['exp', 'sub'],
        }));
      } catch (error) {
        if (error instanceof errors.JWTExpired) reject('expired');
        if (error instanceof errors.JWTClaimValidationFailed) {
          if (error.claim === 'iss') reject('issuer');
          if (error.claim === 'aud') reject('audience');
          if (error.claim === 'nbf') reject('not_yet_valid');
          reject('claims');
        }
        if (error instanceof errors.JWSSignatureVerificationFailed) reject('signature');
        reject('malformed');
      }
      const nowSeconds = Math.floor(current.getTime() / 1000);
      const expiresAt = payload.exp;
      if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) reject('claims');
      const issuedAt = payload.iat;
      if (issuedAt !== undefined && (typeof issuedAt !== 'number' || !Number.isFinite(issuedAt) || issuedAt > nowSeconds + config.clockSkewSeconds)) reject('claims');
      const authenticatedAt = payload.auth_time;
      if (authenticatedAt !== undefined && (typeof authenticatedAt !== 'number' || !Number.isSafeInteger(authenticatedAt) || authenticatedAt < 0 || authenticatedAt > nowSeconds || (typeof issuedAt === 'number' && authenticatedAt > issuedAt))) reject('claims');
      // Maximum life: token issued long ago or with exaggerated validity is not worth, even signed.
      if (expiresAt - (issuedAt ?? nowSeconds) > config.maxTokenLifetimeSeconds) reject('lifetime');
      const subject = payload.sub;
      if (typeof subject !== 'string' || !idPattern.test(subject)) reject('claims');
      let actor: string | null = null;
      if (payload.act !== undefined) {
        const act = payload.act as unknown;
        if (typeof act !== 'object' || act === null || Array.isArray(act)) reject('claims');
        const { sub: actorSubject, act: nested } = act as { sub?: unknown; act?: unknown };
        // One layer of delegation: long chains do not have permission semantics defined.
        if (nested !== undefined || typeof actorSubject !== 'string' || !idPattern.test(actorSubject)) reject('claims');
        actor = actorSubject;
      }
      return {
        subject,
        tenantId: idClaim(payload, config.claims.tenant),
        workspaceId: idClaim(payload, config.claims.workspace),
        scopes: scopesOf(payload[config.claims.scope]),
        actor,
        jti: claimText(payload.jti, 256),
        sid: claimText(payload.sid, 256),
        issuedAt: typeof issuedAt === 'number' ? issuedAt : null,
        authenticatedAt: typeof authenticatedAt === 'number' ? authenticatedAt : null,
        expiresAt,
        fingerprint: createHash('sha256').update(`${headerSegment}.${payloadSegment}`).digest('hex'),
      };
    },
  };
}
