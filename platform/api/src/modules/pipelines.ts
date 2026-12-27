import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { idPattern } from '@datacube/db';
import { createPipelinesService } from '@datacube/pipelines';
import type { PipelinesService } from '@datacube/pipelines';
import type { Outcome } from '@datacube/runs';
import { authenticate, sessionRequirement, withIdentity, isApiAuthenticated } from '../auth.ts';
import type { ApiModule } from '../module.ts';
import { registerDeclarative } from './declarative-pipelines.ts';

const idSchema = { type: 'string', pattern: idPattern.source };
const byId = { type: 'object', properties: { id: idSchema }, required: ['id'], additionalProperties: false };
const byVersion = { type: 'object', properties: { id: idSchema, version: idSchema }, required: ['id', 'version'], additionalProperties: false };
const pagination = { type: 'object', properties: { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false };
type PageQuery = { limit?: string; cursor?: string };
const pageRequest = (query: PageQuery) => ({ ...(query.limit === undefined ? {} : { limit: Number(query.limit) }), ...(query.cursor === undefined ? {} : { cursor: query.cursor }) });
function expected(raw: unknown): number {
  const match = typeof raw === 'string' ? /^"([1-9][0-9]{0,8})"$/.exec(raw) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: raw === undefined ? 'required' : 'invalid' }]);
  return Number(match[1]);
}
function unwrap<T>(result: Outcome<T>): T {
  if (!result.ok) throw result.refusal;
  return result.value;
}
const pipelines: ApiModule = {
  name: 'pipelines',
  register(app, context) {
    const service = context.pipelines ?? (context.runs && context.security?.catalog
      ? createPipelinesService({ policy: context.security.policy, catalog: context.security.catalog, runs: context.runs }) : undefined);
    const need = (): PipelinesService => {
      if (!service) throw new Refusal(503, 'dependency_unavailable');
      return service;
    };
    registerDeclarative(app, context, need);
    if(service)(context.runListingSources??=[]).push(...service.listingSources);
    app.get<{ Querystring: PageQuery }>('/v1/pipelines', { onRequest: authenticate(context), schema: { querystring: pagination } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, pageRequest(request.query), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }))));
    app.get<{ Params: { id: string }; Querystring: PageQuery }>('/v1/pipelines/:id/runs', { onRequest: authenticate(context), schema: { params: byId, querystring: pagination } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listRuns(session, identity, request.params.id, pageRequest(request.query), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }))));
    app.post('/v1/pipelines', { onRequest: authenticate(context) }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
        need().createVersion(session, identity, request.body, null, assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.code(201).header('etag', `"${result.revision}"`).header('location', `/v1/pipelines/${result.ref.id}/versions/${result.ref.version}`).send(result);
    });
    app.post<{ Params: { id: string } }>('/v1/pipelines/:id/versions', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => {
        if ((request.body as { pipelineId?: unknown } | null)?.pipelineId !== request.params.id) throw new Refusal(400, 'invalid_schema');
        return need().createVersion(session, identity, request.body, expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' });
      }));
      return reply.code(201).header('etag', `"${result.revision}"`).header('location', `/v1/pipelines/${result.ref.id}/versions/${result.ref.version}`).send(result);
    });
    app.get<{ Params: { id: string; version: string } }>('/v1/pipelines/:id/versions/:version', { onRequest: authenticate(context), schema: { params: byVersion } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getVersion(session, identity, request.params.id, request.params.version, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.header('etag', `"${result.revision}"`).send(result);
    });
    app.post<{ Params: { id: string; version: string } }>('/v1/pipelines/:id/versions/:version', { onRequest: authenticate(context), schema: { params: byVersion } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().editVersion(session, identity, request.params.id, request.params.version, request.body, expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.code(201).header('etag', `"${result.revision}"`).send(result);
    });
    app.post<{ Params: { id: string; version: string } }>('/v1/pipelines/:id/versions/:version/publish', { onRequest: authenticate(context), schema: { params: byVersion } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => {
        if (request.body !== undefined && (request.body === null || typeof request.body !== 'object' || Array.isArray(request.body) || Object.keys(request.body).length)) throw new Refusal(400, 'invalid_schema');
        return need().publish(session, identity, request.params.id, request.params.version, expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' });
      }));
      return reply.code(201).header('etag', `"${result.revision}"`).send(result);
    });
    app.post<{ Params: { id: string } }>('/v1/pipelines/:id/executions', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().start(session, identity, request.params.id, request.body, expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.code(202).header('etag', `"${result.revision}"`).header('location', `/v1/pipelines/executions/${result.ref.id}`).send(result);
    });
    app.get<{ Params: { id: string } }>('/v1/pipelines/executions/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getExecution(session, identity, request.params.id, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.header('etag', `"${result.revision}"`).send(result);
    });
    app.post<{ Params: { id: string } }>('/v1/pipelines/executions/:id/advance', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().advance(session, identity, request.params.id, request.body, expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.code(202).header('etag', `"${result.revision}"`).header('location', `/v1/pipelines/executions/${result.ref.id}`).send(result);
    });
  },
};
export default pipelines;
