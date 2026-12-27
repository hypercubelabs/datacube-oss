// Agent Studio (DAT-133): Agent with ontology tools, semantic search, Function and Action (only proposed), published versions and log sessions.
import type { FastifyRequest } from 'fastify';
import { createStudioService, expectedRevision } from '@datacube/ai-studio';
import type { StudioAuth } from '@datacube/ai-studio';
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { tessFor } from '../tess-runtime.ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = (fields: string[]) => ({ type: 'object', required: fields, additionalProperties: false, properties: Object.fromEntries(fields.map(field => [field, id])) });
const query = { type: 'object', additionalProperties: false, properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 }, published: { enum: ['true', 'false'] } } };
const module: ApiModule = {
  name: 'agent-studio',
  register(app, context) {
    const service = () => {
      const security = context.security;
      if (!security?.ontology || !context.db) throw new Refusal(503, 'dependency_unavailable');
      return createStudioService({ policy: security.policy, tess: tessFor(context), ontology: security.ontology });
    };
    const authOf = (request: FastifyRequest): StudioAuth => fn => withIdentity(context, request, sessionRequirement, ({ session, identity }) => fn({ session, identity }));
    const ctx = (request: FastifyRequest) => ({ requestId: request.id });
    const key = (request: FastifyRequest) => assertIdempotencyKey(request.headers['idempotency-key']);
    const match = (request: FastifyRequest) => request.headers['if-match'];
    const auth = { onRequest: authenticate(context) };
    const one = { ...auth, schema: { params: params(['id']) } }, two = { ...auth, schema: { params: params(['id', 'sessionId']) } };
    const limitOf = (q: { limit?: string }) => (q.limit === undefined ? {} : { limit: Number(q.limit) });
    app.get<{ Querystring: { limit?: string; published?: string } }>('/v1/studio-agents', { ...auth, schema: { querystring: query } }, request => service().list(authOf(request), { ...limitOf(request.query), ...(request.query.published === 'true' ? { published: true } : {}) }, ctx(request)));
    app.post('/v1/studio-agents', auth, async (request, reply) => {
      const value = await service().create(authOf(request), request.body, key(request), ctx(request));
      return reply.code(201).header('etag', `"${value.revision}"`).header('location', `/v1/studio-agents/${value.id}`).send(value);
    });
    app.get<{ Params: { id: string } }>('/v1/studio-agents/:id', one, async (request, reply) => {
      const value = await service().get(authOf(request), request.params.id, ctx(request));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.put<{ Params: { id: string } }>('/v1/studio-agents/:id', one, async (request, reply) => {
      const value = await service().update(authOf(request), request.params.id, request.body, match(request), key(request), ctx(request));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.delete<{ Params: { id: string } }>('/v1/studio-agents/:id', one, async (request, reply) => {
      await service().deleteAgent(authOf(request), request.params.id, match(request), key(request), ctx(request));
      return reply.code(204).send();
    });
    app.post<{ Params: { id: string } }>('/v1/studio-agents/:id/publish', one, async (request, reply) => reply.code(201).send(await service().publish(authOf(request), request.params.id, match(request), key(request), ctx(request))));
    app.get<{ Params: { id: string } }>('/v1/studio-agents/:id/versions', one, request => service().versions(authOf(request), request.params.id, ctx(request)));
    app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/v1/studio-agents/:id/sessions', { ...one, schema: { params: params(['id']), querystring: query } }, request => service().sessions(authOf(request), request.params.id, limitOf(request.query), ctx(request)));
    app.post<{ Params: { id: string } }>('/v1/studio-agents/:id/sessions', one, async (request, reply) => {
      const value = await service().createSession(authOf(request), request.params.id, request.body, match(request), key(request), ctx(request));
      return reply.code(201).header('etag', `"${value.revision}"`).send(value);
    });
    app.get<{ Params: { id: string; sessionId: string } }>('/v1/studio-agents/:id/sessions/:sessionId', two, async (request, reply) => {
      const value = await service().session(authOf(request), request.params.id, request.params.sessionId, ctx(request));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.delete<{ Params: { id: string; sessionId: string } }>('/v1/studio-agents/:id/sessions/:sessionId', two, async (request, reply) => {
      await service().deleteSession(authOf(request), request.params.id, request.params.sessionId, match(request), key(request), ctx(request));
      return reply.code(204).send();
    });
    app.post<{ Params: { id: string; sessionId: string } }>('/v1/studio-agents/:id/sessions/:sessionId/messages', two, async (request, reply) => {
      const want = expectedRevision(match(request));
      const turn = await service().message(authOf(request), request.params.id, request.params.sessionId, request.body, match(request), key(request), ctx(request));
      return reply.header('etag', `"${want + 1}"`).send(turn);
    });
  },
};
export default module;
