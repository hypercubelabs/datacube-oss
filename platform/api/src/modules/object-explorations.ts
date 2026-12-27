// Object Explorer (DAT-248, front EXP): saved explorations and lists, personal folders and Search around on a set of objects.
//   GET /v1/object-explorations ?limit&cursor that of the person and those shared with him (types
//   he reads) POST /v1/object-explorations (Idempotency-Key) creates; ETag = review
//   GET /v1/object-explorations/{id} ETag = revision PUT /v1/object-explorations/{id}
//   (Idempotency-Key and If-Match) owner or Can edit DELETE
//   /v1/object-explorations/{id} (Idempotency-Key and If-Match) owner or Can manage; 204
//   GET /v1/object-exploration-folders ?limit&cursor only those of the person
//   POST /v1/object-exploration-folders (Idempotency-Key) PUT
//   /v1/object-exploration-folders/{id} (Idempotency-Key and If-Match)
//   DELETE /v1/object-exploration-folders/{id} (Idempotency-Key and If-Match) the farms return
//   to the root; 204 POST /v1/objects:around Search around (read; without Idempotency-Key)
// Share is GET/PUT /v1/permissions/exploration/{id} (module permissions). Denied and nonexistent answer 404.
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import type { OntologyService } from '@datacube/ontology';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';

const params = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } } } as const;
const pageQuery = { type: 'object', additionalProperties: false, properties: { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } } } as const;
type PageQuery = { limit?: string; cursor?: string };
const page = (query: PageQuery) => ({ ...(query.limit === undefined ? {} : { limit: Number(query.limit) }), ...(query.cursor === undefined ? {} : { cursor: query.cursor }) });

function ontologyOf(security: SecurityRuntime): OntologyService {
  if (!security.ontology) throw new Refusal(503, 'dependency_unavailable');
  return security.ontology;
}
/** If-Match with quotation marks revision (`"3"`), such as the TEag of readings. */
function revisionFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}
const etag = (revision: number) => `"${revision}"`;

const objectExplorations: ApiModule = {
  name: 'object-explorations',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    const call = <T>(request: Parameters<typeof withIdentity>[1], fn: (ontology: OntologyService, scope: Parameters<Parameters<typeof withIdentity<T>>[3]>[0]) => Promise<T>) =>
      withIdentity<T>(context, request, sessionRequirement, scope => fn(ontologyOf(scope.security), scope));

    app.get<{ Querystring: PageQuery }>('/v1/object-explorations', { ...auth, schema: { querystring: pageQuery } }, async request =>
      call(request, (o, { session, identity }) => o.listExplorations(session, identity, page(request.query), { requestId: request.id })));
    app.post('/v1/object-explorations', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await call(request, (o, { session, identity }) => o.createExploration(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/object-explorations/${created.id}`).send(created);
    });
    app.get<{ Params: { id: string } }>('/v1/object-explorations/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const found = unwrap(await call(request, (o, { session, identity }) => o.getExploration(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(found.revision)).send(found);
    });
    app.put<{ Params: { id: string } }>('/v1/object-explorations/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const saved = unwrap(await call(request, (o, { session, identity }) => o.updateExploration(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', etag(saved.revision)).send(saved);
    });
    app.delete<{ Params: { id: string } }>('/v1/object-explorations/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      unwrap(await call(request, (o, { session, identity }) => o.deleteExploration(session, identity, request.params.id, expected, key, { requestId: request.id })));
      return reply.code(204).send();
    });

    app.get<{ Querystring: PageQuery }>('/v1/object-exploration-folders', { ...auth, schema: { querystring: pageQuery } }, async request =>
      call(request, (o, { session, identity }) => o.listExplorationFolders(session, identity, page(request.query))));
    app.post('/v1/object-exploration-folders', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = await call(request, (o, { session, identity }) => o.createExplorationFolder(session, identity, request.body, key, { requestId: request.id }));
      return reply.code(201).header('etag', etag(created.revision)).send(created);
    });
    app.put<{ Params: { id: string } }>('/v1/object-exploration-folders/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const saved = unwrap(await call(request, (o, { session, identity }) => o.updateExplorationFolder(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', etag(saved.revision)).send(saved);
    });
    app.delete<{ Params: { id: string } }>('/v1/object-exploration-folders/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      unwrap(await call(request, (o, { session, identity }) => o.deleteExplorationFolder(session, identity, request.params.id, expected, key, { requestId: request.id })));
      return reply.code(204).send();
    });

    app.post('/v1/objects::around', auth, async (request, reply) => {
      const result = unwrap(await call(request, (o, { session, identity }) => o.searchAround(session, identity, request.body, { requestId: request.id })));
      return reply.header('cache-control', 'no-store').send(result);
    });
  },
};

export default objectExplorations;
