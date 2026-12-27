import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import type { OntologyService } from '@datacube/ontology';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';

function service(security: SecurityRuntime): OntologyService {
  if (!security.ontology) throw new Refusal(503, 'dependency_unavailable');
  return security.ontology;
}
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } as const;
const params = { type: 'object', required: ['id'], additionalProperties: false, properties: { id } } as const;
const pages = { type: 'object', additionalProperties: false, properties: {limit: {type: 'string', pattern: '^[1-9][0-9]{0,2}$'}, cursor: {type: 'string', minLength: 1, maxLength: 2048}} } as const;
function expected(value: unknown): number {
  if (typeof value !== 'string') throw new Refusal(400, 'invalid_schema', [{field: 'if-match', reason: 'required'}]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(value);
  if (!match) throw new Refusal(400, 'invalid_schema', [{field: 'if-match', reason: 'invalid'}]);
  return Number(match[1]);
}
const registry: ApiModule = {
  name: 'property-registry',
  register(app, context) {
    for (const [path, kind] of [['value-types', 'value-type'], ['shared-properties', 'shared-property']] as const) {
      app.get<{Querystring: {limit?: string; cursor?: string}}>(`/v1/${path}`, {onRequest: authenticate(context), schema: {querystring: pages}}, async request =>
        withIdentity(context, request, sessionRequirement, ({security, session, identity}) => service(security).listRegistry(session, identity, kind, {...(request.query.limit === undefined ? {} : {limit: Number(request.query.limit)}), ...(request.query.cursor === undefined ? {} : {cursor: request.query.cursor})}, {requestId: request.id})));
      app.get<{Params: {id: string}}>(`/v1/${path}/:id`, {onRequest: authenticate(context), schema: {params}}, async (request, reply) => {
        const item = unwrap(await withIdentity(context, request, sessionRequirement, ({security, session, identity}) => service(security).getRegistry(session, identity, kind, request.params.id, {requestId: request.id})));
        return reply.header('etag', `"${item.revision}"`).send(item);
      });
      app.post(`/v1/${path}`, {onRequest: authenticate(context)}, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const item = unwrap(await withIdentity(context, request, sessionRequirement, ({security, session, identity}) => service(security).saveRegistry(session, identity, kind, request.body, null, null, key, {requestId: request.id})));
        return reply.code(201).header('etag', `"${item.revision}"`).header('location', `/v1/${path}/${item.id}`).send(item);
      });
      app.post<{Params: {id: string}}>(`/v1/${path}/:id/versions`, {onRequest: authenticate(context), schema: {params}}, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']), revision = expected(request.headers['if-match']);
        const item = unwrap(await withIdentity(context, request, sessionRequirement, ({security, session, identity}) => service(security).saveRegistry(session, identity, kind, request.body, revision, request.params.id, key, {requestId: request.id})));
        return reply.code(201).header('etag', `"${item.revision}"`).header('location', `/v1/${path}/${item.id}`).send(item);
      });
    }
  },
};
export default registry;
