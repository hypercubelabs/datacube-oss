import { createFilesService, unwrap, assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
function positive(value: unknown, max = 2147483647): number {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,9}$/.test(value) || Number(value) > max) throw new Refusal(400, 'invalid_schema');
  return Number(value);
}

const files: ApiModule = {
  name: 'files',
  register(app, context) {
    const options = { onRequest: authenticate(context), bodyLimit: 6300000 };
    app.post('/v1/files', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => createFilesService(security.catalog!).create(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', `"${doc.revision}"`).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/files/:id', options, async (request, reply) => {
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => createFilesService(security.catalog!).get(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', `"${doc.revision}"`).send(doc);
    });
    app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>('/v1/files/:id/versions', options, async (request, reply) => {
      const { before, limit } = request.query;
      const page = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        createFilesService(security.catalog!).versions(session, identity, request.params.id,
          before === undefined ? undefined : positive(before), limit === undefined ? 20 : positive(limit, 100), { requestId: request.id })));
      return reply.header('cache-control', 'no-store').send(page);
    });
    app.get<{ Params: { id: string; revision: string } }>('/v1/files/:id/versions/:revision', options, async (request, reply) => {
      const version = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        createFilesService(security.catalog!).version(session, identity, request.params.id, positive(request.params.revision), { requestId: request.id })));
      return reply.header('cache-control', 'no-store').send(version);
    });
    app.put<{ Params: { id: string } }>('/v1/files/:id', options, async (request, reply) => {
      const match = request.headers['if-match'];
      if (typeof match !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(match)) throw new Refusal(400, 'invalid_schema');
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => createFilesService(security.catalog!).save(session, identity, request.params.id, request.body, Number(match.slice(1, -1)), { requestId: request.id })));
      return reply.header('etag', `"${doc.revision}"`).send(doc);
    });
  },
};
export default files;
