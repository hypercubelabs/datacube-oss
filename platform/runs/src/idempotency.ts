// Idepotence (fundacao.idempotency): tenant scope + subject + operation + key (contract v1). Even payload returns the
// recorded receipt; different payload is 409. The caller has already serialized the operation (input lock or run line lock),
// so two equal requests in parallel do not compete with the INSERT.
import type { TenantSession } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';

export interface StoredReceipt {
  payloadDigest: string;
  receipt: Record<string, unknown>;
}

export const idempotencyKeyPattern = /^[\x21-\x7e]{1,128}$/;

/** In effect key receipt, or null. Overcoming receipt is deleted so the key can be reused. */
export async function findReceipt(session: TenantSession, subjectId: string, operation: string, key: string, now: Date): Promise<StoredReceipt | null> {
  await session.query('DELETE FROM fundacao.idempotency WHERE tenant_id = $1 AND subject_id = $2 AND operation = $3 AND key = $4 AND expires_at <= $5', [session.tenantId, subjectId, operation, key, now]);
  const { rows } = await session.query<{ payload_digest: string; receipt: Record<string, unknown> }>(
    'SELECT payload_digest, receipt FROM fundacao.idempotency WHERE tenant_id = $1 AND subject_id = $2 AND operation = $3 AND key = $4', [session.tenantId, subjectId, operation, key]);
  return rows[0] ? { payloadDigest: rows[0].payload_digest, receipt: rows[0].receipt } : null;
}

/** Existing key with another payload: 409 `idempotency_conflict`. Returns the receipt when the payload is the same. */
export async function replayOrConflict(session: TenantSession, subjectId: string, operation: string, key: string, payloadDigest: string, now: Date): Promise<StoredReceipt | null> {
  const previous = await findReceipt(session, subjectId, operation, key, now);
  if (previous && previous.payloadDigest !== payloadDigest) throw new Refusal(409, 'idempotency_conflict');
  return previous;
}

export async function storeReceipt(session: TenantSession, subjectId: string, operation: string, key: string, payloadDigest: string, receipt: Record<string, unknown>, now: Date, hours: number): Promise<void> {
  await session.query(
    'INSERT INTO fundacao.idempotency (tenant_id, subject_id, operation, key, payload_digest, receipt, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)',
    [session.tenantId, subjectId, operation, key, payloadDigest, JSON.stringify(receipt), now, new Date(now.getTime() + hours * 3_600_000)]);
}

/** Serializes the tenant operations under the same name (admission, removal from queue). The lock ends with the transaction. */
export async function lockTenant(session: TenantSession, name: string): Promise<void> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`runs.${name}:${session.tenantId}`]);
}
