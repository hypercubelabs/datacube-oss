import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal, isValid } from '@datacube/contracts-ts';
import { idPattern } from '@datacube/db';
import type { PipelinesService } from '@datacube/pipelines';
import { authenticate, sessionRequirement, withIdentity, isApiAuthenticated } from '../auth.ts';
import type { ApiContext } from '../module.ts';
import type { FastifyInstance } from 'fastify';
const id = { type: 'string', pattern: idPattern.source };
const params = { type: 'object', properties: { id }, required: ['id'], additionalProperties: false };
const updateParams = { type: 'object', properties: { id, updateId: id }, required: ['id', 'updateId'], additionalProperties: false };
const query = { type: 'object', properties: { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false };
type Q = { limit?: string; cursor?: string };
function revision(raw: unknown): number { const m = typeof raw === 'string' ? /^"([1-9][0-9]{0,8})"$/.exec(raw) : null; if (!m) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: raw === undefined ? 'required' : 'invalid' }]); return Number(m[1]); }
export function registerDeclarative(app: FastifyInstance, context: ApiContext, need: () => PipelinesService) {
  const onRequest = authenticate(context);
  const root = '/v1/declarative-pipelines';
  app.get<{ Querystring: Q }>(root, { onRequest, schema: { querystring: query } }, request => withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.list(s, i, { ...(request.query.limit ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor ? { cursor: request.query.cursor } : {}) }, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
  app.post(root, { onRequest }, async (request, reply) => {
    const result = await withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.create(s, i, request.body, assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }));
    return reply.code(201).header('etag', `"${result.revision}"`).header('location', `${root}/${result.id}`).send(result);
  });
  app.get<{ Params: { id: string } }>(`${root}/:id`, { onRequest, schema: { params } }, async (request, reply) => {
    const result = await withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.get(s, i, request.params.id, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }));
    return reply.header('etag', `"${result.revision}"`).send(result);
  });
  app.patch<{ Params: { id: string } }>(`${root}/:id`, { onRequest, schema: { params } }, async (request, reply) => {
    const result = await withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.edit(s, i, request.params.id, request.body, revision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }));
    return reply.header('etag', `"${result!.revision}"`).send(result);
  });
  app.delete<{ Params: { id: string } }>(`${root}/:id`, { onRequest, schema: { params } }, async (request, reply) => {
    await withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.remove(s, i, request.params.id, revision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }));
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>(`${root}/:id/updates`, { onRequest, schema: { params } }, async (request, reply) => {
    const result = await withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.start(s, i, request.params.id, request.body, revision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }));
    return reply.code(202).header('etag', `"${result.revision}"`).header('location', `${root}/${request.params.id}/updates/${result.id}`).send(result);
  });
  app.get<{ Params: { id: string; updateId: string } }>(`${root}/:id/updates/:updateId`, { onRequest, schema: { params: updateParams } }, async (request, reply) => {
    const result = await withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.getUpdate(s, i, request.params.id, request.params.updateId, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }));
    return reply.header('etag', `"${result.revision}"`).send(result);
  });
  app.post<{ Params: { id: string; updateId: string } }>(`${root}/:id/updates/:updateId/stop`, { onRequest, schema: { params: updateParams } }, async (request, reply) => {
    if (!isValid('DeclarativeCommand', request.body)) throw new Refusal(400, 'invalid_schema');
    const result = await withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.stop(s, i, request.params.id, request.params.updateId, revision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }));
    return reply.code(202).header('etag', `"${result.revision}"`).header('location', `${root}/${request.params.id}/updates/${result.id}`).send(result);
  });
  for (const kind of ['updates', 'events'] as const) app.get<{ Params: { id: string }; Querystring: Q }>(`${root}/:id/${kind}`, { onRequest, schema: { params, querystring: query } }, request => withIdentity<unknown>(context, request, sessionRequirement, async ({ session: s, identity: i }) => need().declarative[kind](s, i, request.params.id, { ...(request.query.limit ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor ? { cursor: request.query.cursor } : {}) }, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
  app.get<{ Params: { id: string }; Querystring: { updateId?: string } }>(`${root}/:id/graph`, { onRequest, schema: { params, querystring: { type: 'object', properties: { updateId: id }, additionalProperties: false } } }, request => withIdentity(context, request, sessionRequirement, ({ session: s, identity: i }) => need().declarative.graph(s, i, request.params.id, request.query.updateId, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
}
