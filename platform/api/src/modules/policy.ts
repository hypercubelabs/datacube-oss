// POST /v1/internal/policy/check: PolicyDecision for an authorized service. Internal interface: only service account (token
// of the service itself, or of the subject with `act` pointing the service). Common user receives 403.
// Order: Authentication (401) -> Caller is Service (403) -> Valid Body (400) -> Resource Scope (403) -> Audited Decision.
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { PolicyCheck, PolicyDecision } from '@datacube/contracts-ts';
import { currentPolicyVersion, decideAndAudit } from '@datacube/policy';
import { record } from '@datacube/audit';
import type { ApiModule } from '../module.ts';
import { authenticate, internalRequirement, withIdentity } from '../auth.ts';

type Outcome = { decision: PolicyDecision } | { crossScope: true };

const policy: ApiModule = {
  name: 'policy',
  register(app, context) {
    app.post('/v1/internal/policy/check', { onRequest: authenticate(context) }, async request => {
      const outcome = await withIdentity<Outcome>(context, request, internalRequirement, async ({ security, session, identity }) => {
        // The body is only PolicyCheck (additionalProperties: false): a Main or Tenant in the body is not accepted.
        if (!isValid('PolicyCheck', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
        const check = request.body as PolicyCheck;
        const { principal } = identity;
        if (check.resource.tenantId !== principal.tenantId || check.resource.workspaceId !== principal.workspaceId) {
          // Reference of another tenant/workspace: registered refusal (the transaction confirms the trail) and 403 out of it.
          await record(session, {
            principal: { ...principal, purpose: check.purpose },
            operation: 'policy.check',
            resource: { kind: check.resource.kind, id: check.resource.id, version: check.resource.version },
            decision: 'denied',
            policyVersion: await currentPolicyVersion(session, principal.workspaceId, security.policy.versionKey),
            requestId: request.id,
            payload: { operation: check.operation, purpose: check.purpose, reason: 'cross_scope' },
          });
          return { crossScope: true };
        }
        const { decision } = await decideAndAudit(session, identity, check, { requestId: request.id }, security.policy);
        return { decision };
      });
      if ('crossScope' in outcome) throw new Refusal(403, 'forbidden');
      return outcome.decision;
    });
  },
};

export default policy;
