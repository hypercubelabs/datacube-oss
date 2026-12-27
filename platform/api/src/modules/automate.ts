// DAT-132. Automate on objects belongs to Actions. It proposes Actions, runs pinned Function versions and sends notifications. Approval remains a human decision.
//   POST /v1/automate/automations (Idempotency-Key) 201, ETag identifies the revision.
//   GET /v1/automate/automations[/{id}].
//   GET /v1/automate/automations/{id}/runs lists run history. POST
//   /v1/automate/automations/{id}/pause|resume requires Idempotency-Key and If-Match.
// The evaluation runs on the common scheduler with the owner's ATUAL identity.
import { Refusal, isValid } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { createAutomateService,beforeArchiveAutomationAction } from '@datacube/automate';
import type { AutomateService } from '@datacube/automate';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiContext, ApiModule } from '../module.ts';
import { notificationsRuntime } from '../notifications-runtime.ts';

const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = { type: 'object', properties: { id }, required: ['id'], additionalProperties: false };
const querystring = { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 512 } }, additionalProperties: false };
type PageQuery = { limit?: string; cursor?: string };
type ListQuery=PageQuery&{archived?:'true'|'false'};
const listQuerystring={...querystring,properties:{...querystring.properties,archived:{type:'string',enum:['true','false']}}};
const page = (q: PageQuery) => ({ ...(q.limit === undefined ? {} : { limit: Number(q.limit) }), ...(q.cursor === undefined ? {} : { cursor: q.cursor }) });

/** Installation Automate Service (one per context); the approval box uses it to show which automation generated the proposal, with the readout of the owner. */
export function automateServiceOf(context: ApiContext): AutomateService {
  const security = context.security;
  if (!security?.actions || !security.actionPorts) throw new Refusal(503, 'dependency_unavailable');
  return context.automate ??= createAutomateService({
    policy: security.policy, ontology: security.ontology!, actions: security.actions, functions: security.actionPorts.functions,
    notifications: {
      destinationType: (s, who, destinationId, ctx) => notificationsRuntime(context).service.destinationType(s, who, destinationId, ctx),
      enqueue: (s, who, destinationId, runId, key, ctx) => notificationsRuntime(context).service.enqueueAutomation(s, who, { destinationId, runId }, key, ctx),
      status: (s, workspaceId, ids) => notificationsRuntime(context).service.deliveryStatus(s, workspaceId, ids),
    },
  });
}

const automate: ApiModule = {
  name: 'automate',
  register(app, context) {
    context.security?.actions?.registerActionLifecycleDependent('automate',{beforeArchive:beforeArchiveAutomationAction});
    const need = (): AutomateService => automateServiceOf(context);
    const auth = { onRequest: authenticate(context) };
    app.post('/v1/automate/automations', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().create(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', `"${value.revision}"`).header('location', `/v1/automate/automations/${value.ref.id}`).send(value);
    });
    app.get<{ Querystring: ListQuery }>('/v1/automate/automations', { ...auth, schema: { querystring:listQuerystring } }, request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, {...page(request.query),archived:request.query.archived==='true'}, { requestId: request.id })));
    app.get<{ Params: { id: string } }>('/v1/automate/automations/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.get<{ Params: { id: string }; Querystring: PageQuery }>('/v1/automate/automations/:id/runs', { ...auth, schema: { params, querystring } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().runs(session, identity, request.params.id, page(request.query), { requestId: request.id }))));
    for (const [command, state] of [['pause', 'paused'], ['resume', 'enabled']] as const) {
      app.post<{ Params: { id: string } }>(`/v1/automate/automations/:id/${command}`, { ...auth, schema: { params } }, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const header = request.headers['if-match'];
        if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header) || !isValid('AutomationCommand', request.body)) throw new Refusal(400, 'invalid_schema');
        const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().setState(session, identity, request.params.id, state, Number(header.slice(1, -1)), key, { requestId: request.id })));
        return reply.code(201).header('etag', `"${value.revision}"`).send(value);
      });
    }
    for(const command of ['archive','restore'] as const){
      app.post<{Params:{id:string}}>(`/v1/automate/automations/:id/${command}`,{...auth,schema:{params}},async(request,reply)=>{
        const key=assertIdempotencyKey(request.headers['idempotency-key']),header=request.headers['if-match'];
        if(typeof header!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(header)||!isValid('AutomationCommand',request.body))throw new Refusal(400,'invalid_schema');
        const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().setArchived(session,identity,request.params.id,command==='archive',Number(header.slice(1,-1)),key,{requestId:request.id})));
        return reply.code(command==='restore'?200:201).header('etag',`"${value.revision}"`).send(value);
      });
    }
    if (context.security?.catalog) (context.schedulables ??= []).push({ kind: 'automate', tick: (session, ctx) => need().tick(session, ctx) });
  },
};
export default automate;
