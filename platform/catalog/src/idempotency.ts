// Idepotence of public mutations (Idempotency-Key): tenant scope + subject + operation + key in
// fundacao.idempotency. Same scope and even payload returns the recorded result; same scope and different payload is 409
// `idempotency_conflict`. An advisory transaction lock serializes two requests with the same key: the second reads only
// after the first confirmed (or undone), so there are never two effects for the same key.
import type { TenantSession } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';

export const idempotencyRetentionHours = 24;

interface Stored {
  payload_digest: string;
  receipt: { result?: unknown };
  fresh: boolean;
}

export type IdempotencyStart<T> = { replay: T } | { replay: null };

/** Call before producing the effect. `replay` non-zero = return this result and do nothing else. */
export async function beginIdempotent<T>(session: TenantSession, subject: string, operation: string, key: string, payloadDigest: string): Promise<IdempotencyStart<T>> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${session.tenantId}\n${subject}\n${operation}\n${key}`]);
  const { rows } = await session.query<Stored>(
    'SELECT payload_digest, receipt, expires_at > clock_timestamp() AS fresh FROM fundacao.idempotency WHERE tenant_id = $1 AND subject_id = $2 AND operation = $3 AND key = $4',
    [session.tenantId, subject, operation, key],
  );
  const found = rows[0];
  if (!found) return { replay: null };
  if (!found.fresh) {
    // Receive expired (withheld for 24 h): the key goes back to full new.
    await session.query('DELETE FROM fundacao.idempotency WHERE tenant_id = $1 AND subject_id = $2 AND operation = $3 AND key = $4', [session.tenantId, subject, operation, key]);
    return { replay: null };
  }
  if (found.payload_digest !== payloadDigest) throw new Refusal(409, 'idempotency_conflict', [{ field: 'idempotency-key', reason: 'conflict' }]);
  return { replay: found.receipt.result as T };
}

/** Save the result in the same effect transaction. */
export async function finishIdempotent(session: TenantSession, subject: string, operation: string, key: string, payloadDigest: string, result: unknown,context?:{catalogScope:import('@datacube/policy').CanonicalCatalog;consumerWorkspaceId:string}): Promise<void> {
  await session.query(
    `INSERT INTO fundacao.idempotency (tenant_id, subject_id, operation, key, payload_digest, receipt, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp() + make_interval(hours => $7))`,
    [session.tenantId, subject, operation, key, payloadDigest, JSON.stringify({ result,...context }), idempotencyRetentionHours],
  );
}

/** The Idempotency-Key header key has to fit in the contract (1 to 128 characters, without control). */
export function assertIdempotencyKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 1 || key.length > 128 || /[\u0000-\u001f\u007f]/.test(key)) throw new Refusal(400, 'invalid_schema', [{ field: 'idempotency-key', reason: key === undefined ? 'required' : 'invalid' }]);
  return key;
}
