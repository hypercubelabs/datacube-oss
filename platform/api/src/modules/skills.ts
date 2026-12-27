// Skills no schema (DAT-248, R5F): GET/POST /v1/skills, GET/PATCH/DELETE /v1/skills/:id, GET/PUT /v1/skills/:id/files.
// The skill text is given: it never goes on track or receipt, and does not grant permission to those who read it.
import { unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const uuid = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const byId = { type: 'object', properties: { id: { type: 'string', pattern: uuid } }, required: ['id'], additionalProperties: false } as const;
const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const listQuery = { type: 'object', properties: { catalog: name, schema: name, q: { type: 'string', minLength: 1, maxLength: 128 }, owner: { type: 'string', enum: ['me'] }, limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false } as const;
const fileQuery = { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 255 } }, required: ['path'], additionalProperties: false } as const;

const module: ApiModule = { name: 'skills', register(app, context) {
  const skills = () => { if (!context.skills) throw new Refusal(503, 'dependency_unavailable'); return context.skills; };
  const key = (req: { headers: Record<string, unknown> }) => req.headers['idempotency-key'] as string;
  app.get<{ Querystring: { catalog?: string; schema?: string; q?: string; owner?: string; limit?: string; cursor?: string } }>('/v1/skills', { onRequest: authenticate(context), schema: { querystring: listQuery } }, req => withIdentity(context, req, sessionRequirement, ({ session, identity }) => {
    const { limit, ...rest } = req.query;
    return skills().list(session, identity, { ...rest, ...(limit !== undefined ? { limit: Number(limit) } : {}) }, { requestId: req.id });
  }));
  app.post('/v1/skills', { onRequest: authenticate(context) }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => skills().create(session, identity, req.body, key(req), { requestId: req.id })));
    return reply.code(201).header('etag', `"${body.revision}"`).header('location', `/v1/skills/${body.ref.id}`).send(body);
  });
  app.get<{ Params: { id: string } }>('/v1/skills/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => skills().get(session, identity, req.params.id, { requestId: req.id })));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
  app.patch<{ Params: { id: string } }>('/v1/skills/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => skills().setComment(session, identity, req.params.id, req.body, req.headers['if-match'], key(req), { requestId: req.id })));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
  app.delete<{ Params: { id: string } }>('/v1/skills/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => {
    unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => skills().remove(session, identity, req.params.id, req.headers['if-match'], key(req), { requestId: req.id })));
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string }; Querystring: { path: string } }>('/v1/skills/:id/files', { onRequest: authenticate(context), schema: { params: byId, querystring: fileQuery } }, async req =>
    unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => skills().readFile(session, identity, req.params.id, req.query.path, { requestId: req.id }))));
  app.put<{ Params: { id: string } }>('/v1/skills/:id/files', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => skills().replaceFiles(session, identity, req.params.id, req.body, req.headers['if-match'], key(req), { requestId: req.id })));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
} };
export default module;
