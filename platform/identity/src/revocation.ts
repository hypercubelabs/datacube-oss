// Repeal of token and session. The following request is fundacao.revocations (a primary key search):
// The Commission has not yet adopted a proposal for a directive on the protection of the environment.
// Only hashes are recorded: jti, sid and the token itself never become clear.
import { createHash } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import type { AdminContext } from './memberships.ts';
import type { VerifiedToken } from './token.ts';

export type RevocationKind = 'jti' | 'sid' | 'token';
export type RevocationReason = 'user_request' | 'administrative' | 'security';

export interface RevocationRef {
  kind: RevocationKind;
  value: string;
}

export function referenceHash(ref: RevocationRef): string {
  return `sha256:${createHash('sha256').update(`${ref.kind}:${ref.value}`).digest('hex')}`;
}

/** References by which a token can be revoked: the print of the signed content (always; does not change with variants of the signature), its jti and, for the entire session, sid. */
export function refsOf(token: Pick<VerifiedToken, 'fingerprint' | 'jti' | 'sid'>, scope: 'token' | 'session'): RevocationRef[] {
  const refs: RevocationRef[] = [{ kind: 'token', value: token.fingerprint }];
  if (token.jti) refs.push({ kind: 'jti', value: token.jti });
  if (scope === 'session' && token.sid) refs.push({ kind: 'sid', value: token.sid });
  return refs;
}

/**
 * * As far as the `exp` is concerned, the verifier accepts a token up to `exp` + clock tolerance (configurable up
 * to 300 s), then a revocation that ends in `exp` would let the revoked token come back to life. 300 seconds
 * of the highest configurable tolerance + 60 s off.
 */
export const revocationRetentionMarginSeconds = 360;

export interface RevokeInput {
  /** token/sesson owner. */
  subjectId: string;
  refs: RevocationRef[];
  reason: RevocationReason;
  /**
   * * Instante where the token (or session) would no longer be acceptable without revocation: the `exp` of the token, or the end
   * of the maximum life of the session. The clock tolerance margin is added in here (revocationRetentionMarginSeconds).
   */
  expiresAt: Date;
}

/** It registers the revocation (dempotent by reference) and audit in the same transaction. */
export async function revoke(session: TenantSession, context: AdminContext, input: RevokeInput): Promise<number> {
  let created = 0;
  const retainUntil = new Date(input.expiresAt.getTime() + revocationRetentionMarginSeconds * 1000);
  for (const ref of input.refs) {
    const result = await session.query(
      `INSERT INTO fundacao.revocations (tenant_id, kind, reference_hash, subject_id, reason, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, kind, reference_hash) DO NOTHING`,
      [session.tenantId, ref.kind, referenceHash(ref), input.subjectId, input.reason, retainUntil],
    );
    created += result.rowCount ?? 0;
  }
  await record(session, {
    principal: context.actor,
    operation: 'identity.token.revoke',
    resource: { kind: 'subject', id: input.subjectId },
    decision: 'allowed',
    policyVersion: NO_POLICY,
    requestId: context.requestId,
    payload: { kinds: input.refs.map(ref => ref.kind), reason: input.reason },
  });
  return created;
}

/** Has the token (by fingerprint, jti or sid) been revoked and does the revocation still matter? */
export async function isRevoked(session: TenantSession, token: Pick<VerifiedToken, 'fingerprint' | 'jti' | 'sid'>): Promise<boolean> {
  const refs = refsOf(token, 'session');
  const { rows } = await session.query(
    `SELECT 1 FROM fundacao.revocations
      WHERE tenant_id = $1 AND expires_at > clock_timestamp()
        AND (kind, reference_hash) IN (SELECT * FROM unnest($2::text[], $3::text[]))
      LIMIT 1`,
    [session.tenantId, refs.map(ref => ref.kind), refs.map(referenceHash)],
  );
  return rows.length > 0;
}

/** Deletes no longer important deletions (token won anyway). */
export async function purgeExpiredRevocations(session: TenantSession): Promise<number> {
  const result = await session.query('DELETE FROM fundacao.revocations WHERE tenant_id = $1 AND expires_at <= clock_timestamp()', [session.tenantId]);
  return result.rowCount ?? 0;
}
