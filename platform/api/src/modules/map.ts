import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { changeDrawing, createDrawing, getDrawing, listDrawings } from '../../../apps/src/map-drawings.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = { type: 'object', required: ['id'], additionalProperties: false, properties: { id } };
function expected(value: unknown) {
  if (typeof value !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(value)) throw new Refusal(400, 'invalid_schema');
  return Number(value.slice(1, -1));
}
const map: ApiModule = {
  name: 'map',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/map-drawings', { ...auth, schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } } } } }, req =>
      withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => listDrawings(session, identity, { ...(req.query.limit ? { limit: Number(req.query.limit) } : {}), ...(req.query.cursor ? { cursor: req.query.cursor } : {}) }, security.policy.versionKey)));
    app.post('/v1/map-drawings', auth, async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']);
      const result = await withIdentity(context, req, sessionRequirement, ({ session, identity }) => createDrawing(session, identity, req.body, key, { requestId: req.id }));
      return reply.code(201).header('etag', `"${result.revision}"`).send(result);
    });
    app.get<{ Params: { id: string } }>('/v1/map-drawings/:id', { ...auth, schema: { params } }, async (req, reply) => {
      const result = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => getDrawing(session, identity, req.params.id)));
      return reply.header('etag', `"${result.revision}"`).send(result);
    });
    for (const method of ['PUT', 'DELETE'] as const) app.route<{ Params: { id: string } }>({ method, url: '/v1/map-drawings/:id', ...auth, schema: { params }, handler: async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']), revision = expected(req.headers['if-match']);
      if (method === 'DELETE' && req.body != null) throw new Refusal(400, 'invalid_schema');
      const result = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => changeDrawing(session, identity, req.params.id, req.body, revision, key, method === 'DELETE', { requestId: req.id })));
      if ('revision' in result) reply.header('etag', `"${result.revision}"`);
      return reply.send(result);
    } });
  },
};
export default map;
