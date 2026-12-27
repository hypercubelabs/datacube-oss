import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { aiSearchEndpoints } from '../ai-search-endpoints.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';
import { semanticFor } from '../semantic-runtime.ts';

type Params = { id: string };
type Query = { cursor?: string; limit?: string };
const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } } };
const indexRead = [['GET', '/v1/semantic-indexes']] as const;
const etag = (revision: number) => `"${revision}"`;
function expected(header: unknown) {
  const match = typeof header === 'string' ? /^"([1-9][0-9]{0,8})"$/.exec(header) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

const module: ApiModule = {
  name: 'ai-search-endpoints',
  register(app, context) {
    const prefix = '/v1/ai-search/endpoints';
    const auth = { onRequest: authenticate(context) };
    const identified = { ...auth, schema: { params } };
    const service = () => {
      if (!context.security) throw new Refusal(503, 'dependency_unavailable');
      return aiSearchEndpoints(context.security.policy, semanticFor(context));
    };
    app.get<{ Querystring: Query }>(prefix, auth, request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
        service().list(session, identity, {
          cursor: request.query.cursor, limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
        }, { requestId: request.id }), indexRead));
    app.get<{ Params: Params }>(prefix + '/:id', identified, async (request, reply) => {
      const row = await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
        service().get(session, identity, request.params.id, { requestId: request.id }), indexRead);
      return reply.header('etag', etag(row.revision)).send(row);
    });
    app.post(prefix, auth, async (request, reply) => {
      const row = await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
        service().create(session, identity, request.body, assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id }), indexRead);
      return reply.code(201).header('etag', etag(row.revision)).header('location', prefix + '/' + row.ref.id).send(row);
    });
    for (const method of ['PATCH', 'DELETE'] as const) app.route<{ Params: Params }>({
      method, url: prefix + '/:id', ...identified,
      async handler(request, reply) {
        const row = await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
          service().change(session, identity, request.params.id, request.body, expected(request.headers['if-match']),
            assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id }, method === 'DELETE'),
        method === 'PATCH' ? indexRead : []);
        return row ? reply.header('etag', etag(row.revision)).send(row) : reply.code(204).send();
      },
    });
    app.post<{ Params: Params }>(prefix + '/:id/query', identified, async (request, reply) => {
      const search = await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
        service().query(session, identity, request.params.id, request.body, expected(request.headers['if-match']),
          assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id }),
      [['GET', prefix + '/' + request.params.id]]);
      return reply.code(202).header('location', '/v1/semantic-searches/' + search.id).send(search);
    });
  },
};
export default module;
