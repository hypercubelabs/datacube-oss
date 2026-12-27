import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, Denied, unwrap } from '@datacube/catalog';
import { createAppsService,beforeArchiveAppAction } from '@datacube/apps';
import type { AppFunctionsPort, AppsService } from '@datacube/apps';
import { bindFunctionConsumer, createFunctionsService, unbindFunctionConsumer } from '@datacube/functions';
import type { FunctionsService } from '@datacube/functions';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';

const idParam = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const etag = (revision: number) => `"${revision}"`;
function revision(header: unknown): number {
  if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(header.slice(1, -1));
}
const apps: ApiModule = {
  name: 'apps',
  register(app, context) {
    let service: AppsService | undefined, functionsService: FunctionsService | undefined;
    // DAT-266 (ONT-18): Function widget. Function runs by owner Functions (sandbox and budget of it), with the identity of the one who sees it.
    const functionsOf = (): FunctionsService => {
      const security = context.security;
      if (!security?.ontology) throw new Refusal(503, 'dependency_unavailable');
      return functionsService ??= createFunctionsService({ runs: context.runs ?? createRunsService({ policy: security.policy }), ontology: security.ontology, policy: security.policy });
    };
    const functions: AppFunctionsPort = {
      async inspect(s, who, id, version, ctx) {
        const found = await functionsOf().inspect(s, who, id, version, ctx);
        return found ? { parameters: found.parameters, output: found.output, deprecated: found.deprecated } : null;
      },
      async start(s, who, id, version, args, key, ctx) {
        const svc = functionsOf(), fn = await svc.get(s, who, id, ctx);
        return fn instanceof Denied ? fn : svc.execute(s, who, id, { mode: 'call', version, arguments: args }, fn.revision, key, ctx);
      },
      execution: (s, who, executionId, ctx) => functionsOf().execution(s, who, executionId, ctx),
      bind: (s, workspaceId, functionId, b) => bindFunctionConsumer(s, workspaceId, functionId, { kind: 'workshop', id: b.id, name: b.name, version: b.version, resourceKind: 'app' }),
      unbind: (s, workspaceId, functionId, consumerId) => unbindFunctionConsumer(s, workspaceId, functionId, 'workshop', consumerId),
    };
    function need(): AppsService {
      const security = context.security;
      if (!security?.catalog || !security.ontology) throw new Refusal(503, 'dependency_unavailable');
      service ??= createAppsService({ policy: security.policy, catalog: security.catalog, ontology: security.ontology,
        workshopOntology: security.ontology, objectViewOntology: security.ontology, actions: security.actions, functions,
        queries: createQueriesService({ policy: security.policy, catalog: security.catalog, runs: context.runs ?? createRunsService({ policy: security.policy }) }) });
      return service;
    }
    context.security?.actions?.registerActionLifecycleDependent('apps',{beforeArchive:async(s,ws,id)=>{const catalog=context.security?.catalog;if(!catalog)throw new Refusal(503,'dependency_unavailable');await beforeArchiveAppAction(s,ws,id,catalog);}});
    context.security?.catalog?.registerAssetTrashDependent('app-actions',{beforeTrash:async()=>{},beforeRestoreBatch:async(s,i,assets,c)=>{const ids=assets.filter(v=>v.kind==='app').map(v=>v.id);if(ids.length)await need().admitRestoredApps(s,i,ids,c);}});
    const auth = { onRequest: authenticate(context) };
    app.delete<{Params:{id:string}}>('/v1/apps/:id',{...auth,schema:{params:params({id:idParam})}},async(request,reply)=>{
      assertIdempotencyKey(request.headers['idempotency-key']);
      unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().trash(session,identity,request.params.id,revision(request.headers['if-match']),{requestId:request.id})));
      return reply.code(204).send();
    });
    // DAT-248 (ONT-17): ?view=panel reads and publishes the panel view; without the parameter, the full view of always.
    const viewQuery={type:'object',properties:{view:{type:'string',enum:['full','panel']}},additionalProperties:false};
    app.get<{Params:{id:string};Querystring:{view?:'full'|'panel'}}>('/v1/object-types/:id/view-layout',{...auth,schema:{params:params({id:idParam}),querystring:viewQuery}},async(request,reply)=>{
      const result=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().getObjectView(session,identity,request.params.id,{requestId:request.id},request.query.view)));
      return reply.header('etag',etag(result.revision)).header('cache-control','no-store').send(result);
    });
    app.post<{Params:{id:string};Querystring:{view?:'full'|'panel'}}>('/v1/object-types/:id/view-layout/versions',{...auth,schema:{params:params({id:idParam}),querystring:viewQuery}},async(request,reply)=>{
      const header=request.headers['if-match'];if(typeof header!=='string'||!/^"(?:0|[1-9][0-9]{0,8})"$/.test(header))throw new Refusal(400,'invalid_schema');
      const key=assertIdempotencyKey(request.headers['idempotency-key']);
      const result=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().publishObjectView(session,identity,request.params.id,request.body,Number(header.slice(1,-1)),key,{requestId:request.id},request.query.view)));
      return reply.code(201).header('etag',etag(result.revision)).send(result);
    });
    app.post<{ Params: { id: string; widgetId: string } }>('/v1/apps/:id/widgets/:widgetId/proposals', { ...auth, schema: { params: params({ id: idParam, widgetId: idParam }) } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revision(request.headers['if-match']);
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().proposeWidget(session, identity, request.params.id, request.params.widgetId, request.body, expected, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(result.revision)).header('cache-control', 'no-store').send(result.value);
    });
    app.post<{ Params: { id: string; widgetId: string } }>('/v1/apps/:id/widgets/:widgetId/executions', { ...auth, schema: { params: params({ id: idParam, widgetId: idParam }) } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revision(request.headers['if-match']);
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().runFunctionWidget(session, identity, request.params.id, request.params.widgetId, request.body, expected, key, { requestId: request.id })));
      return reply.code(202).header('cache-control', 'no-store').send(result);
    });
    app.post('/v1/apps', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().create(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(result.application.revision)).header('location', `/v1/apps/${result.application.ref.id}/draft`).send(result);
    });
    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/apps', {
      ...auth, schema: { querystring: { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false } },
    }, async request => withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, {
      ...(request.query.limit !== undefined ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
    }, { requestId: request.id })));
    for (const suffix of ['', '/draft', '/published', '/versions/:version']) {
      app.get<{ Params: { id: string; version?: string } }>(`/v1/apps/:id${suffix}`, { ...auth, schema: { params: params({ id: idParam, ...(suffix.includes(':version') ? { version: { type: 'string', pattern: '^v[1-9][0-9]{0,8}$' } } : {}) }) } }, async (request, reply) => {
        const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, request.params.version ?? (suffix === '/published' ? 'published' : 'draft'), { requestId: request.id })));
        return reply.header('etag', etag(result.application.revision)).send(suffix === '' ? result.application : result);
      });
    }
    for (const publish of [false, true]) {
      app.post<{ Params: { id: string } }>(`/v1/apps/:id/${publish ? 'publish' : 'draft'}`, { ...auth, schema: { params: params({ id: idParam }) } }, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const expected = revision(request.headers['if-match']);
        if (publish && request.body !== undefined && request.body !== null) throw new Refusal(400, 'invalid_schema');
        const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => publish
          ? need().publish(session, identity, request.params.id, expected, key, { requestId: request.id })
          : need().edit(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
        return reply.code(201).header('etag', etag(result.application.revision)).send(result);
      });
    }
    for (const run of [false, true]) {
      // Regex closes the parameter name before the literal suffix :read in find-my-way.
      app.post<{ Params: { id: string; widgetId: string } }>(`/v1/apps/:id/widgets/${run ? ':widgetId/runs' : ':widgetId([A-Za-z0-9_.:-]+)::read'}`, { ...auth, schema: { params: params({ id: idParam, widgetId: idParam }) } }, async (request, reply) => {
        const key = run ? assertIdempotencyKey(request.headers['idempotency-key']) : '';
        const expected = run ? revision(request.headers['if-match']) : 0;
        const result = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => run
          ? need().runWidget(session, identity, request.params.id, request.params.widgetId, request.body, expected, key, { requestId: request.id })
          : need().readWidget(session, identity, request.params.id, request.params.widgetId, request.body, { requestId: request.id }));
        if (result instanceof Denied) throw result.refusal;
        return reply.code(run ? 201 : 200).header('cache-control', 'no-store').send(result);
      });
    }
  },
};
export default apps;
