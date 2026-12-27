// DAT-136. Single approval box (owner Actions): GET /v1/approval-inbox?origin=&state=&limit=&cursor= — aggregate reading of Action proposals and memory suggestions, only what
// the session can decide (each owner filters). The decision does NOT pass through here: goes to /v1/action-proposals/{id}/applicable or /v1/memories/{id}/approve
import { Refusal } from '@datacube/contracts-ts';
import { hidden, unwrap } from '@datacube/catalog';
import { createInboxService } from '@datacube/automate';
import type { InboxService } from '@datacube/automate';
import { apiScopedContext, authenticate, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';
import { automateServiceOf } from './automate.ts';
import { memoryServiceOf } from './memories.ts';

const querystring = { type: 'object', additionalProperties: false, properties: {
  origin: { type: 'string', enum: ['action', 'memory'] }, state: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
  limit: { type: 'string', pattern: '^(?:[1-9][0-9]?|100)$' }, cursor: { type: 'string', minLength: 1, maxLength: 512 } } };
const acting = { scope: 'read', callerKind: 'any', allowDelegation: true } as const;

const approvalInbox: ApiModule = {
  name: 'approval-inbox',
  register(app, context) {
    let service: InboxService | undefined;
    const need = (): InboxService => {
      const security = context.security, memory = memoryServiceOf(context);
      if (!security?.actions || !memory) throw new Refusal(503, 'dependency_unavailable');
      return service ??= createInboxService({
        actions: security.actions, memory,
        automations: { get: async (s, i, id, ctx) => {
          // Without Automate mounted on this installation, the proposal remains visible; only the automation name does not appear.
          try { return await automateServiceOf(context).get(s, i, id, ctx); } catch (error) { if (error instanceof Refusal && error.status === 503) return hidden(); throw error; }
        } },
      });
    };
    app.get<{ Querystring: { origin?: 'action' | 'memory'; state?: 'pending' | 'approved' | 'rejected'; limit?: string; cursor?: string } }>('/v1/approval-inbox', { onRequest: authenticate(context), schema: { querystring } }, async request =>
      unwrap(await withIdentity(context, request, acting, async ({ session, identity }) => need().list(session, identity, {
        ...(request.query.origin ? { origin: request.query.origin } : {}), ...(request.query.state ? { state: request.query.state } : {}),
        ...(request.query.limit ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor ? { cursor: request.query.cursor } : {}),
      }, apiScopedContext(request)))));
  },
};
export default approvalInbox;
