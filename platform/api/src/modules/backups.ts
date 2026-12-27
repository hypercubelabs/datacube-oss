// GET /v1/backups/{id} and GET /v1/restore-plans/{id}: the receipt of a backup and the progress of a restoration (Operation group, DAT-35).
// Only administrator, and by the same layers as other protected routes (DAT-30):
//   1. authenticate(): valid OIDC token. No token = 401.
//   2. withIdentity(): In the token tenant transaction, the Main is resolved in SERVIDOR (repeal, membership, scope).
//   3. Administrator: The Main needs to be from the `admin` group (the group that the bootstrap token gives to the first administrator). This is
//      a code lock, not a policy rule: no published rule opens backup to those who are not administrator. The refusal is on the trail.
//   4. decideAndAudit(): In addition to administrator, a policy rule needs to allow reading the resource (`backup` or `restore-plan`, operation
//      `read`, `backup-read` purpose; deny by default), and the decision, allowed or denied, is recorded in the same transaction.
//   5. The query runs within withTenant (RLS of ADR-20). Registration of another tenant and nonexistent registration are indistinguishable: 404.
// Receipts do not carry keys or secrets (the manifest only points to the key file, kept aside). Without security configured the
// route answers 503 (closed failure). Writing is from CLI tool (migration runner role); the application reads only these tables.
import { digest, Refusal } from '@datacube/contracts-ts';
import type { Backup, PolicyCheck, RestorePlan } from '@datacube/contracts-ts';
import { NO_POLICY, record } from '@datacube/audit';
import { getBackup, getRestorePlan } from '@datacube/backup';
import { decideAndAudit } from '@datacube/policy';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const idPattern = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';

/** Main Group that can read backups and restoration plans. */
export const adminGroup = 'admin';
/** Purpose of the policy rule granting reading. */
export const backupReadPurpose = 'backup-read';
export const backupResourceKind = 'backup';
export const restorePlanResourceKind = 'restore-plan';

type Outcome<T> = { value: T } | { denied: true } | { missing: true };

const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: idPattern } }, additionalProperties: false } as const;

const backups: ApiModule = {
  name: 'backups',
  register(app, context) {
    async function read<T extends Backup | RestorePlan>(request: Parameters<typeof withIdentity>[1], kind: string, id: string, load: (scope: { tenantId: string; workspaceId: string }, session: Parameters<typeof getBackup>[0]) => Promise<T | null>): Promise<Outcome<T>> {
      return withIdentity<Outcome<T>>(context, request, sessionRequirement, async ({ security, session, identity }) => {
        const { principal } = identity;
        if (!principal.groups.includes(adminGroup)) {
          await record(session, { principal, operation: 'operacao.backup.read', resource: { kind, id }, decision: 'denied', policyVersion: NO_POLICY, requestId: request.id, payload: { reason: 'not-admin' } });
          return { denied: true };
        }
        const check: PolicyCheck = { resource: { tenantId: principal.tenantId, workspaceId: principal.workspaceId, kind, id, version: 'current' }, operation: 'read', purpose: backupReadPurpose };
        // Decision and track in the same transaction: if the audit fails, nothing is delivered.
        const { decision } = await decideAndAudit(session, identity, check, { requestId: request.id }, security.policy);
        if (!decision.allow) return { denied: true };
        const value = await load({ tenantId: principal.tenantId, workspaceId: principal.workspaceId }, session);
        return value ? { value } : { missing: true };
      });
    }

    app.get<{ Params: { id: string } }>('/v1/backups/:id', { onRequest: authenticate(context), schema: { params } }, async (request, reply) => {
      const id = request.params.id;
      const outcome = await read<Backup>(request, backupResourceKind, id, (scope, session) => getBackup(session, id, scope));
      // The refusal is out of the transaction: the trail of the denied decision has already been confirmed.
      if ('denied' in outcome) throw new Refusal(403, 'forbidden');
      if ('missing' in outcome) throw new Refusal(404, 'not_found');
      // The manifesto is immutable: his digest serves as ETag.
      reply.header('etag', `"${outcome.value.manifestDigest}"`);
      return outcome.value;
    });

    app.get<{ Params: { id: string } }>('/v1/restore-plans/:id', { onRequest: authenticate(context), schema: { params } }, async (request, reply) => {
      const id = request.params.id;
      const outcome = await read<RestorePlan>(request, restorePlanResourceKind, id, (scope, session) => getRestorePlan(session, id, scope));
      if ('denied' in outcome) throw new Refusal(403, 'forbidden');
      if ('missing' in outcome) throw new Refusal(404, 'not_found');
      // The plan changes at each step of the restoration: ETag is the digest of current content.
      reply.header('etag', `"${digest(outcome.value)}"`);
      return outcome.value;
    });
  },
};

export default backups;
