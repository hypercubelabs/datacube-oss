// Transactional audit trail (DAT-30, A04). record() records in the same transaction as the protected operation:
// if the recording fails, the exception goes up and the withTenant undoes the entire operation (nothing without track).
// Only the payload digest is recorded, never the content (SEC-11: no body, SQL, parameter or secret on track).
import type { TenantSession } from '@datacube/db';
import { assertValid, digest } from '@datacube/contracts-ts';
import type { AuditEvent, Principal } from '@datacube/contracts-ts';

/** policy_version of administrative operations that do not undergo policy assessment (installation, revocation). */
export const NO_POLICY = 'none';

/** Declared retention in AuditEvent; the application of the deadline (expung, immutable backup) is from the operation (A07). */
export const AUDIT_RETENTION_DAYS = 365;

/** Audit has not been recorded. The recipient cannot complete the protected operation. */
export class AuditFailure extends Error {
  constructor(cause?: unknown) {
    // Without the driver error text: it can contain SQL, values or column names.
    super('unsaved audit', cause === undefined ? undefined : { cause });
    this.name = 'AuditFailure';
  }
}

export interface AuditInput {
  /** tenantId needs to be the one in the session where the track is recorded. */
  principal: Principal;
  /** Stable name of operation, e.g. `policy.check`, `search.query`, `identity.membership.revoke`. */
  operation: string;
  resource: { kind: string; id: string; version?: string };
  decision: 'allowed' | 'denied';
  policyVersion: string;
  requestId: string;
  traceId?: string;
  /** Any serializable value; only the canonical digest is recorded. */
  payload: unknown;
}

interface AuditRow {
  audit_id: string;
  occurred_at: Date;
}

/**
 * * Saves an audit event in the session transaction and returns the AuditEvent from the v1
 * contract. Any failure (out of default, unavailable database, other tenant session) launches AuditFailure.
 */
export async function record(session: TenantSession, input: AuditInput): Promise<AuditEvent> {
  const { principal } = input;
  if (principal.tenantId !== session.tenantId) throw new AuditFailure();
  let row: AuditRow;
  const payloadDigest = digest(input.payload);
  try {
    const result = await session.query<AuditRow>(
      `INSERT INTO fundacao.audit (tenant_id, workspace_id, subject_id, operation, resource_kind, resource_id, decision, policy_version, request_id, trace_id, payload_digest)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING audit_id, occurred_at`,
      [session.tenantId, principal.workspaceId, principal.subjectId, input.operation, input.resource.kind, input.resource.id, input.decision, input.policyVersion, input.requestId, input.traceId ?? null, payloadDigest],
    );
    if (result.rows.length !== 1) throw new AuditFailure();
    row = result.rows[0]!;
  } catch (error) {
    throw error instanceof AuditFailure ? error : new AuditFailure(error);
  }
  const occurredAt = row.occurred_at.toISOString();
  const retainUntil = new Date(row.occurred_at.getTime() + AUDIT_RETENTION_DAYS * 86_400_000).toISOString();
  try {
    return assertValid<AuditEvent>('AuditEvent', {
      id: row.audit_id,
      tenantId: session.tenantId,
      workspaceId: principal.workspaceId,
      principal,
      operation: input.operation,
      resource: { tenantId: session.tenantId, workspaceId: principal.workspaceId, kind: input.resource.kind, id: input.resource.id, version: input.resource.version ?? 'current' },
      decision: input.decision,
      policyVersion: input.policyVersion,
      occurredAt,
      correlation: { requestId: input.requestId, traceId: input.traceId ?? input.requestId },
      payloadDigest,
      retention: { class: 'audit', retainUntil, legalHold: false, deletionLedgerRequired: true },
    });
  } catch (error) {
    throw new AuditFailure(error);
  }
}
