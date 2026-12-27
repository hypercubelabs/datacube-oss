// Short capacity attached to an attempt: `dccap1.<payload>.<assinatura>`. The token only says "this attempt (run, attempt,
// fencing) can ask for the secrets that run declares, until instant X"; the decision of each resolution returns to database and
// Token stolen after the attempt to be overcome opens nothing.
import { sign, verifySignature } from './crypto.ts';
import type { KeyEntry } from './keys.ts';

export interface CapabilityClaims {
  tenantId: string;
  workspaceId: string;
  runId: string;
  attemptId: string;
  fencingToken: number;
  /** Expision, seconds since the time. */
  expiresAt: number;
}

const prefix = 'dccap1';
const b64 = (bytes: Buffer): string => bytes.toString('base64url');

export function encodeCapability(key: KeyEntry, claims: CapabilityClaims): string {
  const payload = b64(Buffer.from(JSON.stringify({ v: 1, t: claims.tenantId, w: claims.workspaceId, r: claims.runId, a: claims.attemptId, f: claims.fencingToken, e: claims.expiresAt }), 'utf8'));
  const body = `${prefix}.${payload}`;
  return `${body}.${b64(sign(key, body))}`;
}

/** Check signature and format. Do not look at the clock or database: caller checks validity and duration. */
export function decodeCapability(key: KeyEntry, token: string): CapabilityClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== prefix || parts[1]!.length > 1024 || parts[2]!.length > 128) return null;
  if (!verifySignature(key, `${parts[0]}.${parts[1]}`, Buffer.from(parts[2]!, 'base64url'))) return null;
  try {
    const raw = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    const { v, t, w, r, a, f, e } = raw;
    if (v !== 1 || typeof t !== 'string' || typeof w !== 'string' || typeof r !== 'string' || typeof a !== 'string' || !Number.isSafeInteger(f) || !Number.isSafeInteger(e)) return null;
    return { tenantId: t, workspaceId: w, runId: r, attemptId: a, fencingToken: f as number, expiresAt: e as number };
  } catch {
    return null;
  }
}
