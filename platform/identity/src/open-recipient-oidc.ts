// CAT-07: Federation OIDC of the recipient Open. The token is signed by the IdP of the DESTINATOR (not the installation): signature by JWKS
// of the registered issuer, iss, aud fixed by the Datacube, exp/nbf/iat, maximum life, subject's claim and required lims. Non-consultation
// the database: liveness of the recipient (repeal, opt-in, assignment) is checked later in transaction. Token is never saved or logged.
import { decodeProtectedHeader, errors, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { defaultAlgorithms } from './config.ts';
import type { SigningAlgorithm } from './config.ts';
import { TokenRejected } from './errors.ts';
import type { TokenRejection } from './errors.ts';
import type { JwksCache } from './jwks.ts';
import { isCanonicalBase64url } from './token.ts';

export interface RecipientOidcPolicy {
  issuer: string;
  audience: string;
  subjectClaim: string;
  subject: string;
  requiredClaims: Readonly<Record<string, string>>;
}
export interface RecipientOidcVerification { subject: string; expiresAt: number; issuedAt: number }

const maxTokenBytes = 8192;
const bearer = /^Bearer ([A-Za-z0-9._~+/=-]+)$/i;
const compact = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const kidPattern = /^[A-Za-z0-9._~:-]{1,128}$/;
const forbiddenHeaders = ['jku', 'jwk', 'x5u', 'x5c', 'x5t', 'x5t#S256', 'crit', 'zip', 'b64'];
/** Maximum life of the recipient token: one day, as a reasonable IdP access token. */
export const recipientTokenMaxLifetimeSeconds = 86_400;
export const recipientClockSkewSeconds = 60;
/** Fixed form of the audience: Datacube chooses it and the recipient configures it in IdP. The recipient id (UUID) is at the end. */
export const recipientAudiencePrefix = 'datacube:open-sharing:';

function reject(reason: TokenRejection): never { throw new TokenRejected(reason); }

/** The request bearer is a compact JWT (not a PAT dcpat)? Only form; nothing is checked here. */
export function recipientJwtOf(authorization: string | undefined): string | null {
  const match = typeof authorization === 'string' ? bearer.exec(authorization) : null;
  const token = match?.[1];
  if (!token || token.length > maxTokenBytes || !compact.test(token) || token.startsWith('dcpat.')) return null;
  return token;
}

/** Read the unverified audience only to select the tenant and recipient for verification. Return the tenant and ID or null. */
export function recipientAudienceOf(token: string): { tenantId: string; recipientId: string; audience: string } | null {
  const segment = token.split('.')[1];
  if (!segment || !isCanonicalBase64url(segment)) return null;
  let payload: unknown;
  try { payload = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')); } catch { return null; }
  if (typeof payload !== 'object' || payload === null) return null;
  const raw = (payload as { aud?: unknown }).aud;
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
  // One Datacube hearing: two candidates would be ambiguous and are refused.
  const ours = list.filter(v => v.startsWith(recipientAudiencePrefix) && v.length <= 256);
  if (ours.length !== 1) return null;
  const audience = ours[0]!;
  const match = /^datacube:open-sharing:([A-Za-z0-9][A-Za-z0-9_.:-]{0,127}):([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(audience);
  if (!match) return null;
  return { tenantId: match[1]!, recipientId: match[2]!, audience };
}

const claimEquals = (value: unknown, expected: string): boolean =>
  typeof value === 'string' ? value === expected : Array.isArray(value) ? value.length === 1 && value[0] === expected : false;

/** Checks the token against the recipient policy. Launches TokenRejected (401) or IdentityUnavailable (503, JWKS off-air). */
export async function verifyRecipientOidcToken(token: string, policy: RecipientOidcPolicy, jwks: JwksCache, now: () => Date = () => new Date()): Promise<RecipientOidcVerification> {
  if (token.length > maxTokenBytes || !compact.test(token)) reject('malformed');
  const [headerSegment, payloadSegment, signatureSegment] = token.split('.') as [string, string, string];
  if (![headerSegment, payloadSegment, signatureSegment].every(isCanonicalBase64url)) reject('malformed');
  let header: ReturnType<typeof decodeProtectedHeader>;
  try { header = decodeProtectedHeader(token); } catch { reject('malformed'); }
  const alg = header.alg;
  if (typeof alg !== 'string' || !(defaultAlgorithms as readonly string[]).includes(alg)) reject('alg');
  for (const name of forbiddenHeaders) if (name in header) reject('malformed');
  if (typeof header.kid !== 'string' || !kidPattern.test(header.kid)) reject('kid');
  const key = await jwks.getKey(header.kid, alg as SigningAlgorithm);
  const current = now();
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, key, {
      algorithms: [alg], issuer: policy.issuer, audience: policy.audience, clockTolerance: recipientClockSkewSeconds, currentDate: current,
      requiredClaims: ['exp', 'iat', 'sub'],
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
  const expiresAt = payload.exp, issuedAt = payload.iat;
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || typeof issuedAt !== 'number' || !Number.isFinite(issuedAt)) reject('claims');
  if (issuedAt > nowSeconds + recipientClockSkewSeconds || expiresAt - issuedAt > recipientTokenMaxLifetimeSeconds) reject('lifetime');
  // The audience needs to be exactly the recipient's (string or list of an element): `aud` with multiple audiences is refused.
  if (!claimEquals(payload.aud, policy.audience)) reject('audience');
  if (!claimEquals(payload[policy.subjectClaim], policy.subject)) reject('claims');
  for (const [name, expected] of Object.entries(policy.requiredClaims)) if (!claimEquals(payload[name], expected)) reject('claims');
  const subject = payload.sub;
  if (typeof subject !== 'string' || subject.length < 1 || subject.length > 512) reject('claims');
  return { subject, expiresAt, issuedAt };
}
