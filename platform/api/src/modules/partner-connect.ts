// Partner Connect (DAT-248, CON-16, slice 7): HTTP only here; the rule is in ../partner-connect/service.ts.
//   GET /v1/partner-connect/partners the seven partners, privileges of each and if workspace is already
//   connected GET /v1/partner-connections workspace connections (admin)
//   POST /v1/partner-connections (Idempotency-Key) connects: service account, token (once in response), privileges, warehouse;
//   201 + ETag GET /v1/partner-connections/{id} public connection summary (admin); never token
//   DELETE /v1/partner-connections/{id} (If-Match) disconnects: revoke token and privileges, disable account, delete the warehouse created here
import type { FastifyRequest } from 'fastify';
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import type { IdentityScope } from '../auth.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { catalog, connect, disconnect, get, list } from '../partner-connect/service.ts';

const id = { type: 'string', pattern: '^pc-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' };
const params = { type: 'object', required: ['id'], properties: { id }, additionalProperties: false };
const query = { type: 'object', additionalProperties: false, properties: { cursor: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9_.:-]*$' } } };
// Unexpected driver error does not forward values (the secret of the token passes through here once).
async function safe<T>(fn: () => Promise<T>): Promise<T> { try { return await fn(); } catch (error) { throw error instanceof Refusal ? error : new Refusal(503, 'dependency_unavailable'); } }

const partnerConnect: ApiModule = { name: 'partner-connect', register(app, context) {
  const auth = { onRequest: authenticate(context) }, deps = { runs: context.runs, sqlGateway: context.sqlGateway };
  const run = <T>(r: FastifyRequest, fn: (scope: IdentityScope) => Promise<T>) => safe(() => withIdentity(context, r, sessionRequirement, fn));
  app.get('/v1/partner-connect/partners', auth, r => run(r, ({ session, identity }) => catalog(session, identity)));
  app.get<{ Querystring: { cursor?: string } }>('/v1/partner-connections', { ...auth, schema: { querystring: query } }, r => run(r, ({ session, identity }) => list(deps, session, identity, r.query.cursor)));
  app.post('/v1/partner-connections', auth, async (r, reply) => {
    const key = assertIdempotencyKey(r.headers['idempotency-key']);
    const value = await run(r, ({ session, identity }) => connect(deps, session, identity, r.body, key, r.id));
    return reply.code(value.replayed ? 200 : 201).header('etag', value.connection.etag).header('location', `/v1/partner-connections/${value.connection.id}`).send(value);
  });
  app.get<{ Params: { id: string } }>('/v1/partner-connections/:id', { ...auth, schema: { params } }, async (r, reply) => {
    const value = await run(r, ({ session, identity }) => get(deps, session, identity, r.params.id));
    return reply.header('etag', value.etag).send(value);
  });
  app.delete<{ Params: { id: string } }>('/v1/partner-connections/:id', { ...auth, schema: { params } }, async (r, reply) => {
    const key = assertIdempotencyKey(r.headers['idempotency-key']);
    const value = await run(r, ({ session, identity }) => disconnect(deps, session, identity, r.params.id, r.headers['if-match'], key, r.id));
    return reply.header('etag', value.etag).send(value);
  });
} };
export default partnerConnect;
