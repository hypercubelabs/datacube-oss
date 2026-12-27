// GET /v1/audit/{id}: reading an audit event. It goes through the identity and policy of DAT-30, like other
// protected routes:
//   1. authenticate(): valid token OIDC (signature, issuer, audience, validity). No token = 401.
//   2. withIdentity(): In the token tenant transaction, solves the Main in SERVIDOR (repeal, membership, scope).
//      Tenant and workspace leave Main, never header, parameter or body.
//   3. decideAndAudit(): the policy decides whether the subject can LER audit (resource `audit`, operation `read`, purpose
//      `audit-read`; deny by default) and the decision, allowed or denied, is recorded in the same transaction.
//   4. The query runs within withTenant (RLS of ADR-20) and filters also through the Main Workspace.
//      tenant or workspace and nonexistent event are indistinguishable: 404 in both cases.
// Without security configuration the route responds 503 (closed failure). Audit writing is @datacube/audit.
import { assertValid, Refusal } from '@datacube/contracts-ts';
import type { AuditEvent, PolicyCheck } from '@datacube/contracts-ts';
import { AUDIT_RETENTION_DAYS } from '@datacube/audit';
import { decideAndAudit } from '@datacube/policy';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idPattern = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';

/** Purpose and recourse to the policy rule granting audit reading. */
export const auditReadPurpose = 'audit-read';
export const auditResourceKind = 'audit';

// The fundacao.audit table does not keep these fields of the AuditEvent contract. Until they are recorded, the read completes them
// with "not registered" (nothing is invented about the original session) and with the retention declared by the track itself.
const notRecorded = 'not-recorded';

interface AuditRow {
  audit_id: string;
  tenant_id: string;
  workspace_id: string;
  subject_id: string;
  operation: string;
  resource_kind: string;
  resource_id: string;
  decision: 'allowed' | 'denied';
  policy_version: string;
  request_id: string;
  trace_id: string | null;
  payload_digest: string;
  occurred_at: Date;
  subject_kind: 'human' | 'service' | null;
  groups: string[] | null;
}

export function toAuditEvent(row: AuditRow, retentionDays = AUDIT_RETENTION_DAYS): AuditEvent {
  const occurredAt = row.occurred_at.toISOString();
  const retainUntil = new Date(row.occurred_at.getTime() + retentionDays * 86_400_000).toISOString();
  const scope = { tenantId: row.tenant_id, workspaceId: row.workspace_id };
  return assertValid<AuditEvent>('AuditEvent', {
    id: row.audit_id,
    ...scope,
    principal: {
      ...scope,
      subjectId: row.subject_id,
      subjectKind: row.subject_kind ?? 'human',
      groups: row.groups ?? [],
      purpose: notRecorded,
      sessionExpiresAt: occurredAt,
    },
    operation: row.operation,
    resource: { ...scope, kind: row.resource_kind, id: row.resource_id, version: notRecorded },
    decision: row.decision,
    policyVersion: row.policy_version,
    occurredAt,
    correlation: { requestId: row.request_id, traceId: row.trace_id ?? notRecorded },
    payloadDigest: row.payload_digest,
    retention: { class: 'audit', retainUntil, legalHold: false, deletionLedgerRequired: true },
  });
}

type Outcome = { event: AuditEvent } | { denied: true } | { missing: true };

const audit: ApiModule = {
  name: 'audit-read',
  register(app, context) {
    app.get<{ Params: { id: string } }>('/v1/audit/:id', {
      onRequest: authenticate(context),
      schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: idPattern } }, additionalProperties: false } },
    }, async (request, reply) => {
      const id = request.params.id;
      const outcome = await withIdentity<Outcome>(context, request, sessionRequirement, async ({ security, session, identity }) => {
        const { principal } = identity;
        const check: PolicyCheck = {
          resource: { tenantId: principal.tenantId, workspaceId: principal.workspaceId, kind: auditResourceKind, id, version: 'current' },
          operation: 'read',
          purpose: auditReadPurpose,
        };
        // Decision and track in the same transaction: if the audit fails, nothing is delivered.
        const { decision } = await decideAndAudit(session, identity, check, { requestId: request.id }, security.policy);
        if (!decision.allow) return { denied: true };
        // Identifier that is not UUID cannot exist: even 404 of "not found".
        if (!uuid.test(id)) return { missing: true };
        const { rows } = await session.query<AuditRow>(
          `SELECT a.audit_id, a.tenant_id, a.workspace_id, a.subject_id, a.operation, a.resource_kind, a.resource_id, a.decision,
                  a.policy_version, a.request_id, a.trace_id, a.payload_digest, a.occurred_at, m.subject_kind, m.groups
             FROM fundacao.audit a
             LEFT JOIN fundacao.memberships m
               ON m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id AND m.subject_id = a.subject_id
            WHERE a.audit_id = $1 AND a.workspace_id = $2`,
          [id.toLowerCase(), principal.workspaceId],
        );
        return rows[0] ? { event: toAuditEvent(rows[0]) } : { missing: true };
      });
      // The refusal is out of the transaction: the trail of the denied decision has already been confirmed.
      if ('denied' in outcome) throw new Refusal(403, 'forbidden');
      if ('missing' in outcome) throw new Refusal(404, 'not_found');
      // Audit is immutable: the identity of the event serves as ETag.
      reply.header('etag', `"${outcome.event.id}"`);
      return outcome.event;
    });
  },
};

export default audit;
