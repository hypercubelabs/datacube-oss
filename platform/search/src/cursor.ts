// Opaque signed cursor for search (DAT-30) and catalog results (DAT-32).
// Encode base64url(JSON { v, ...bindings, n, e }) + "." + base64url(HMAC-SHA256). Bind tenant, workspace,
// subject, policy version, filters and order, plus snapshot and result for result pages.
// Reject mismatched contexts and any modification to the signed bytes.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';

/** Cursor links: short keys and text (or null) values. The keyset also needs to match. */
export type CursorBinding = Record<string, string | null>;

export const cursorMaxLength = 2048;

/** Global position between fonts: binary name, source, ID. No data is used before MAC. */
export type CursorKeyset = readonly [string, string, string];
export function validateCursorKeyset(value: unknown): CursorKeyset {
  if (!Array.isArray(value) || value.length !== 3 || typeof value[0] !== 'string' || [...value[0]].length > 256 || !value[0].length || typeof value[1] !== 'string' || !/^[a-z][a-z-]{0,31}$/.test(value[1]) || typeof value[2] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value[2])) throw invalidCursor('invalid');
  return value as unknown as CursorKeyset;
}

export function signKeysetCursor(key: Uint8Array, purpose: CursorPurpose, binding: CursorBinding, after: CursorKeyset, expiresAtMs: number): string {
  const cursor = signCursor(key, purpose, {...binding, k: 'workspace-keyset-v1', a: JSON.stringify(validateCursorKeyset(after))}, 0, expiresAtMs);
  if (cursor.length > cursorMaxLength) throw invalidCursor('invalid');
  return cursor;
}

export function verifyKeysetCursor(key: Uint8Array, purpose: CursorPurpose, cursor: string, expected: CursorBinding, nowMs: number, options: VerifyOptions = {}): CursorKeyset {
  // Only extract the limited string; do not interpret the position or query data before signing.
  let after: unknown;
  try { if (cursor.length > cursorMaxLength) throw invalidCursor('invalid'); after = JSON.parse(Buffer.from(cursor.split('.')[0]!, 'base64url').toString('utf8')).a; }
  catch { throw invalidCursor('invalid'); }
  if (typeof after !== 'string' || after.length > cursorMaxLength) throw invalidCursor('invalid');
  if (verifyCursor(key, purpose, cursor, {...expected, k: 'workspace-keyset-v1', a: after}, nowMs, options) !== 0) throw invalidCursor('invalid');
  try { return validateCursorKeyset(JSON.parse(after)); } catch { throw invalidCursor('invalid'); }
}

/**
 * * Purpose of the cursor. Each one signs with a SUBCHAVE itself derived from the installation's secret (HMAC of the label),
 * then a search cursor does not count as a catalog result (and vice-versa) even if one day the links coincide.
 */
export type CursorPurpose = 'search-cursor' | 'result-cursor' | 'object-cursor' | 'ontology-cursor' | 'workspace-cursor';

const subkey = (key: Uint8Array, purpose: CursorPurpose): Buffer => createHmac('sha256', key).update(`datacube/cursor/${purpose}`).digest();
const mac = (key: Uint8Array, purpose: CursorPurpose, payload: string): Buffer => createHmac('sha256', subkey(key, purpose)).update(payload).digest();

export const invalidCursor = (reason: 'invalid' | 'expired'): Refusal => new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason }]);

/** Sign a cursor with the connections, the shift already delivered (`offset`) and the end of validity (ms since the time). */
export function signCursor(key: Uint8Array, purpose: CursorPurpose, binding: CursorBinding, offset: number, expiresAtMs: number): string {
  const payload = Buffer.from(JSON.stringify({ ...binding, v: 1, n: offset, e: expiresAtMs })).toString('base64url');
  return `${payload}.${mac(key, purpose, payload).toString('base64url')}`;
}

export interface VerifyOptions {
  /**
   * * Links whose divergence means "win" (start the query), not "invalid". Default: none. The policy
   * version (`p`) enters here: changed the policy, the cursor issued before ceases to hold.
   */
  staleKeys?: string[];
}

/**
 * * Adulted cursor, of another sujeito/consulta/resultado or expired is refused with 400; the exact reason is not detailed
 * beyond `invalid` or `expired`. Returns the displacement already delivered.
 */
export function verifyCursor(key: Uint8Array, purpose: CursorPurpose, cursor: string, expected: CursorBinding, nowMs: number, options: VerifyOptions = {}): number {
  const parts = cursor.split('.');
  if (cursor.length > cursorMaxLength || parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]!) || !/^[A-Za-z0-9_-]+$/.test(parts[1]!)) throw invalidCursor('invalid');
  const given = Buffer.from(parts[1]!, 'base64url');
  const wanted = mac(key, purpose, parts[0]!);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw invalidCursor('invalid');
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw invalidCursor('invalid');
    body = parsed as Record<string, unknown>;
  } catch {
    throw invalidCursor('invalid');
  }
  const offset = body.n;
  const expiresAt = body.e;
  if (body.v !== 1 || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) throw invalidCursor('invalid');
  // The same set of keys: a search cursor never serves for a result (and vice-versa), even with the same subject.
  const keys = Object.keys(body).filter(name => name !== 'v' && name !== 'n' && name !== 'e').sort();
  const wantedKeys = Object.keys(expected).sort();
  if (keys.length !== wantedKeys.length || keys.some((name, index) => name !== wantedKeys[index])) throw invalidCursor('invalid');
  const stale = new Set(options.staleKeys ?? []);
  for (const name of wantedKeys) if (!stale.has(name) && body[name] !== expected[name]) throw invalidCursor('invalid');
  for (const name of stale) if (body[name] !== expected[name]) throw invalidCursor('expired');
  if (expiresAt <= nowMs) throw invalidCursor('expired');
  return offset;
}
