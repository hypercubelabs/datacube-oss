// Actions (DAT-42): definition, proposal, human Approving and invocation (ADR-23).
//   POST /v1/action-definitions (Idempotency-Key; If-Match = current version, optional) 201, ETag = version, ONLY person session (DAT-50) GET
//   /v1/action-definitions/{id} ETag = version number GET/PUT
//   /v1/action-definitions/{id}/location Workspace folder where the Action is (DAT-248)
//   POST /v1/action-proposals                   (Idempotency-Key)                      201, ETag = revision of
//   proposal GET /v1/action-proposals/{id} ETag = revision of proposal
//   POST /v1/action-proposals/{id}/approx (Idempotency-Key and If-Match = revision of proposal) 201, only person session
//   GET /v1/approvals/{id} ETag = review of approval POST
//   /v1/action-invocations (Idempotency-Key) 202 with the local receipt already confirmed, only the person who approved GET
//   /v1/action-invocations/{id}
//   GET /v1/action-invocations?action=&object=&type=&proposal=&since=&limit=&cursor=executs applied (Log, object history, Usage)
// All route: token checked before body (401), Main mounted on server (nothing of body or Query chooses tenant, workspace, subject or roles) and decision of
// The three writings accept token with delegation (Tess) to propose; approve and invoke go the same way and the Service refuses
// who is not a person in their own session (403, with the attempt on the trail). The refusal is released after the transaction commit, for the trail and state `expired`/`invalidated`
// survive. PostgreSQL transitory conflict repeats the entire transaction at most 3 times. There is no writeback route or automation: 404 responds.
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { ActionLocationRequest } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { retryTransient } from '@datacube/actions';
import type { ActionListQuery, ActionsService, ExecutionListQuery, ProposalListQuery } from '@datacube/actions';
import type { Requirement } from '@datacube/identity';
import type { ApiModule } from '../module.ts';
import { authenticate, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';
import { createFunctionsService } from '@datacube/functions';
import { createRunsService } from '@datacube/runs';
import { notificationsRuntime } from '../notifications-runtime.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;
const listProperties = { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } } as const;
type ListQuery = { limit?: string; cursor?: string };
const listQuery = (query: ListQuery): ActionListQuery => ({ ...(query.limit !== undefined ? { limit: Number(query.limit) } : {}), ...(query.cursor !== undefined ? { cursor: query.cursor } : {}) });

/** Reading scope, without requiring a person: accepts delegation (Tess proposes and reads on behalf of the person who asked). Who is NOT a person is refused by the service, with the trail. */
const acting: Requirement = { scope: 'read', callerKind: 'any', allowDelegation: true };

/** Actions missing in configuration (or no database): closed failure, like the rest of the protected routes. */
function workspaceOf(security: SecurityRuntime) {
  if (!security.catalog) throw new Refusal(503, 'dependency_unavailable');
  return security.catalog;
}
function actionsOf(security: SecurityRuntime): ActionsService {
  if (!security.actions) throw new Refusal(503, 'dependency_unavailable');
  return security.actions;
}

const etag = (value: number): string => `"${value}"`;

/** Optional If-Match: missing = creates v1 (null). */
const optionalNumberFrom = (header: unknown): number | null => (header === undefined ? null : numberFrom(header));

/** If-Match with the number in quotation marks (`"2"`), such as ETag returned by readings. */
function numberFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

const actions: ApiModule = {
  name: 'actions',
  register(app, context) {
    // DAT-126: Connects Actions ports to the Owners Functions and Notifications (created only when used).
    let functionsService: ReturnType<typeof createFunctionsService> | undefined;
    context.security?.actionPorts?.attach({
      functions: () => {
        const security = context.security;
        if (!security?.ontology) throw new Refusal(503, 'dependency_unavailable');
        return functionsService ??= createFunctionsService({ runs: context.runs ?? createRunsService({ policy: security.policy }), ontology: security.ontology, policy: security.policy });
      },
      notifications: () => context.notifications ?? notificationsRuntime(context).service,
    });
    app.get<{ Querystring: ListQuery&{archived?:'true'|'false'} }>('/v1/action-definitions', { onRequest: authenticate(context), schema: { querystring: { type: 'object', properties: {...listProperties,archived:{type:'string',enum:['true','false']}}, additionalProperties: false } } }, async request =>
      withIdentity(context, request, acting, ({ security, session, identity }) => actionsOf(security).listDefinitions(session, identity, {...listQuery(request.query),archived:request.query.archived==='true'}, { requestId: request.id })));

    app.get<{ Querystring: ListQuery & { state?: ProposalListQuery['state']; mine?: 'true' | 'false';archived?:'true'|'false' } }>('/v1/action-proposals', {
      onRequest: authenticate(context), schema: { querystring: { type: 'object', properties: { ...listProperties, state: { type: 'string', enum: ['pending', 'preview', 'approved', 'rejected', 'expired', 'invalidated'] }, mine: { type: 'string', enum: ['true', 'false'] },archived:{type:'string',enum:['true','false']} }, additionalProperties: false } },
    }, async request => withIdentity(context, request, acting, ({ security, session, identity }) => actionsOf(security).listProposals(session, identity,
      { ...listQuery(request.query),archived:request.query.archived==='true', ...(request.query.state !== undefined ? { state: request.query.state } : {}), ...(request.query.mine !== undefined ? { mine: request.query.mine === 'true' } : {}) }, { requestId: request.id })));

    app.get<{ Querystring: ListQuery }>('/v1/approvals', { onRequest: authenticate(context), schema: { querystring: { type: 'object', properties: listProperties, additionalProperties: false } } }, async request =>
      withIdentity(context, request, acting, ({ security, session, identity }) => actionsOf(security).listApprovals(session, identity, listQuery(request.query), { requestId: request.id })));

    app.get<{ Params: { id: string };Querystring:{archived?:'true'|'false'} }>('/v1/action-definitions/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } },querystring:{type:'object',properties:{archived:{type:'string',enum:['true','false']}},additionalProperties:false} } }, async (request, reply) => {
      const definition = unwrap(await withIdentity(context, request, acting, ({ security, session, identity }) =>
        request.query.archived==='true'?actionsOf(security).getArchivedDefinition(session,identity,request.params.id,{requestId:request.id}):actionsOf(security).getDefinition(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(definition.revision)).send(definition.value);
    });

    // DAT-248 ("Choose location", like the pasta/projeto of the Palantir Foundry feature): the place of Action in Workspace. Who guard is the
    // Workspace tree; Actions are decided: reading the site requires reading the Action, changing requires `create` to publish (person in own session) and
    // written to the destination folder. No folder chosen, `folder` and `path` are null.
    const locationParams = { type: 'object', properties: { id: idParam }, required: ['id'], additionalProperties: false } as const;
    app.get<{ Params: { id: string } }>('/v1/action-definitions/:id/location', { onRequest: authenticate(context), schema: { params: locationParams } }, async request =>
      withIdentity(context, request, acting, async ({ security, session, identity }) => {
        const ctx = { requestId: request.id };
        unwrap(await actionsOf(security).locationAccess(session, identity, request.params.id, false, ctx));
        return workspaceOf(security).workspaceContentLocation(session, identity, { id: request.params.id, kind: 'action' }, ctx);
      }));
    app.put<{ Params: { id: string } }>('/v1/action-definitions/:id/location', { onRequest: authenticate(context), schema: { params: locationParams } }, async request => {
      if (!isValid('ActionLocationRequest', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'parent', reason: 'invalid' }]);
      const parent = (request.body as ActionLocationRequest).parent;
      return retryTransient(() => withIdentity(context, request, acting, async ({ security, session, identity }) => {
        const ctx = { requestId: request.id };
        if (parent.kind !== 'folder' || parent.tenantId !== session.tenantId || parent.workspaceId !== identity.principal.workspaceId) throw new Refusal(404, 'not_found', [{ field: 'parent', reason: 'invalid' }]);
        const access = unwrap(await actionsOf(security).locationAccess(session, identity, request.params.id, true, ctx));
        return workspaceOf(security).placeWorkspaceContent(session, identity, { id: request.params.id, kind: 'action', name: access.name, parentId: parent.id }, ctx);
      }));
    });

    app.post('/v1/action-definitions', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = optionalNumberFrom(request.headers['if-match']);
      const created = unwrap(await retryTransient(() => withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).createDefinition(session, identity, request.body, expected, key, { requestId: request.id }))));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/action-definitions/${created.value.ref.id}`).send(created.value);
    });

    app.post('/v1/action-proposals', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      // Rule calculated by Function: asks for execution (fixed version), waits for the result out of transaction and only then proposes with it.
      let body = request.body;
      const started = unwrap(await retryTransient(() => withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).startFunctionRuns(session, identity, request.body, key, { requestId: request.id }))));
      if (Object.keys(started).length) {
        const deadline = Date.now() + 40_000;
        for (;;) {
          const state = await withIdentity(context, request, acting, ({ security, session, identity }) => actionsOf(security).functionRunsState(session, identity, started, { requestId: request.id }));
          if (state.state === 'failed') throw new Refusal(422, 'invalid_schema', [{ field: 'function', reason: 'invalid' }], { message: state.message });
          if (state.state === 'ready') break;
          if (Date.now() > deadline) throw new Refusal(503, 'dependency_unavailable', [{ field: 'function', reason: 'conflict' }], { message: 'The Function is taking too long. Try again in a moment.' });
          await new Promise(resolve => setTimeout(resolve, 300));
        }
        body = { ...(request.body as object), functionRuns: started };
      }
      const created = unwrap(await retryTransient(() => withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).createProposal(session, identity, body, key, { requestId: request.id }))));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/action-proposals/${created.value.ref.id}`).send(created.value);
    });

    app.get<{ Params: { id: string } }>('/v1/action-proposals/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const proposal = unwrap(await withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).getProposal(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(proposal.revision)).send(proposal.value);
    });

    app.post<{Params:{id:string}}>('/v1/action-definitions/:id/lifecycle',{onRequest:authenticate(context),schema:{params:{type:'object',properties:{id:idParam},required:['id'],additionalProperties:false}}},async(request,reply)=>{
      const key=assertIdempotencyKey(request.headers['idempotency-key']),expected=numberFrom(request.headers['if-match']);if(expected===undefined)throw new Refusal(400,'invalid_schema');
      const result=unwrap(await retryTransient(()=>withIdentity(context,request,acting,({security,session,identity})=>actionsOf(security).setActionArchived(session,identity,request.params.id,request.body,expected,key,{requestId:request.id}))));return reply.code(201).header('etag',etag(result.value.lifecycleRevision!)).send(result.value);
    });

    app.post<{Params:{id:string}}>('/v1/action-proposals/:id/lifecycle',{onRequest:authenticate(context),schema:{params:{type:'object',properties:{id:idParam},required:['id'],additionalProperties:false}}},async(request,reply)=>{
      const key=assertIdempotencyKey(request.headers['idempotency-key']),expected=numberFrom(request.headers['if-match']);if(expected===undefined)throw new Refusal(400,'invalid_schema');
      const result=unwrap(await retryTransient(()=>withIdentity(context,request,acting,({security,session,identity})=>actionsOf(security).setProposalArchived(session,identity,request.params.id,request.body,expected,key,{requestId:request.id}))));
      return reply.code(201).header('etag',etag(result.value.archiveRevision!)).send(result.value);
    });

    app.post<{ Params: { id: string } }>('/v1/action-proposals/:id/approval', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = numberFrom(request.headers['if-match']);
      const decided = unwrap(await retryTransient(() => withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).decideProposal(session, identity, request.params.id, request.body, expected, key, { requestId: request.id }))));
      // DAT-187. With `apply: true` (the approval box sends) approve also applies, how to accept a proposal in the Foundry; without it are worth the two steps of the Action form. Approval is already confirmed; if the application is refused, the reason shall be kept in the approval
      // (the box shows "failed" and the person can try again by the tender form) and the answer remains that of approval.
      if (decided.value.state === 'approved' && (request.body as { apply?: boolean }).apply === true) {
        const approvalId = decided.value.ref.id;
        try {
          unwrap(await retryTransient(() => withIdentity(context, request, acting, ({ security, session, identity }) =>
            actionsOf(security).applyApproval(session, identity, approvalId, { requestId: request.id }))));
        } catch (error) {
          const reason = error instanceof Refusal ? error.code : 'apply_failed';
          request.log.warn({ approvalId, reason }, 'aplicação da Action recusada depois da aprovação');
          try {
            await withIdentity(context, request, acting, ({ security, session, identity }) => actionsOf(security).recordApplyFailure(session, identity, approvalId, reason));
          } catch { /* the state is "approved, not applied" */ }
        }
      }
      return reply.code(201).header('etag', etag(decided.revision)).header('location', `/v1/approvals/${decided.value.ref.id}`).send(decided.value);
    });

    app.get<{ Params: { id: string } }>('/v1/approvals/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const approval = unwrap(await withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).getApproval(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(approval.revision)).send(approval.value);
    });

    app.post('/v1/action-invocations', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const invoked = unwrap(await retryTransient(() => withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).invoke(session, identity, request.body, key, { requestId: request.id }))));
      // The contract says 202 + Location of the monitor; the local transaction has already confirmed, so the body brings the state `committed` and the receipt.
      return reply.code(202).header('etag', etag(invoked.revision)).header('location', `/v1/action-invocations/${invoked.value.ref.id}`).send(invoked.value);
    });

    app.post<{ Params: { id: string } }>('/v1/action-effects/:id/resend', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      assertIdempotencyKey(request.headers['idempotency-key']);
      const effect = unwrap(await retryTransient(() => withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).resendEffect(session, identity, request.params.id, { requestId: request.id }))));
      return reply.code(202).send(effect);
    });

    app.get<{ Querystring: ListQuery & { action?: string; object?: string; type?: string; proposal?: string; since?: string } }>('/v1/action-invocations', {
      onRequest: authenticate(context), schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...listProperties,
        action: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' }, object: idParam, type: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' }, proposal: idParam,
        since: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,3})?Z$' } } } },
    }, async request => unwrap(await withIdentity(context, request, acting, ({ security, session, identity }) => {
      const q = request.query, query: ExecutionListQuery = { ...listQuery(q), ...(q.action !== undefined ? { action: q.action } : {}), ...(q.object !== undefined ? { object: q.object } : {}),
        ...(q.type !== undefined ? { type: q.type } : {}), ...(q.proposal !== undefined ? { proposal: q.proposal } : {}), ...(q.since !== undefined ? { since: q.since } : {}) };
      return actionsOf(security).listExecutions(session, identity, query, { requestId: request.id });
    })));

    // DAT-270 (ANL-03): Actions process on objects of a type (Vertex Process tab), the same reading of executions.
    app.get<{ Querystring: { type: string; since?: string } }>('/v1/action-process', {
      onRequest: authenticate(context), schema: { querystring: { type: 'object', additionalProperties: false, required: ['type'], properties: {
        type: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' }, since: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,3})?Z$' } } } },
    }, async (request, reply) => reply.header('cache-control', 'no-store').send(unwrap(await withIdentity(context, request, acting, ({ security, session, identity }) =>
      actionsOf(security).actionProcess(session, identity, { type: request.query.type, ...(request.query.since !== undefined ? { since: request.query.since } : {}) }, { requestId: request.id })))));

    app.get<{ Params: { id: string } }>('/v1/action-invocations/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const invocation = unwrap(await withIdentity(context, request, acting, ({ security, session, identity }) =>
        actionsOf(security).getInvocation(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(invocation.revision)).send(invocation.value);
    });
  },
};

export default actions;
