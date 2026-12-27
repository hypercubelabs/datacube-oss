import type { FastifyRequest } from 'fastify';
import { Refusal } from '@datacube/contracts-ts';
import { createVolumesService, maxPartBytes } from '@datacube/volumes';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } as const;
const byId = { type: 'object', properties: { id }, required: ['id'], additionalProperties: false } as const;
const byUpload = { ...byId, properties: { id, uploadId: id }, required: ['id', 'uploadId'] } as const;
const byPart = { ...byId, properties: { id, uploadId: id, partNumber: { type: 'string', pattern: '^(?:[1-9]|1[0-6])$' } }, required: ['id', 'uploadId', 'partNumber'] } as const;
const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' } as const;
const namespace = { type: 'object', properties: { catalog: name, schema: name }, required: ['catalog', 'schema'], additionalProperties: false } as const;
const page = { type: 'object', properties: { cursor: { type: 'string', maxLength: 2048 }, limit: { type: 'string', pattern: '^[0-9]{1,3}$' } }, additionalProperties: false } as const;
const path = { type: 'string', minLength: 1, maxLength: 1024 } as const;
const entryQuery = { type: 'object', properties: { path }, required: ['path'], additionalProperties: false } as const;
type Query = { cursor?: string; limit?: string };
type Id = { id: string };
type Upload = Id & { uploadId: string };
const trace = (r: FastifyRequest) => ({ requestId: r.id });
const key = (r: FastifyRequest) => ({ ...trace(r), key: assertIdempotencyKey(r.headers['idempotency-key']) });
const mutation = (r: FastifyRequest) => {
  const m = typeof r.headers['if-match'] === 'string' ? /^"([1-9][0-9]{0,9})"$/.exec(r.headers['if-match']) : null;
  if (!m) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: r.headers['if-match'] === undefined ? 'required' : 'invalid' }]);
  return { ...key(r), revision: Number(m[1]) };
};
const query = (q: Query) => ({ ...(q.cursor ? { cursor: q.cursor } : {}), ...(q.limit !== undefined ? { limit: Number(q.limit) } : {}) });
const etag = (revision: number) => `"${revision}"`;
const volumes: ApiModule = {
  name: 'volumes',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    const need = () => {
      const s = context.security;
      if (!s?.storage?.s3 || !s.catalog) throw new Refusal(503, 'dependency_unavailable');
      return createVolumesService({ policy: s.policy, s3: s.storage.s3, catalog: s.catalog });
    };
    const cleanup = async (r: FastifyRequest, id: string,storageWorkspaceId?:string) => {
      // This second transaction only starts after the mutation commit. Failed keeps the queue persisted.
      await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().drainCleanup(session, storageWorkspaceId??identity.principal.workspaceId, id)).catch(() => undefined);
    };
    app.get<{ Params: { catalog: string; schema: string }; Querystring: Query }>('/v1/catalogs/:catalog/schemas/:schema/volumes', { ...auth, schema: { params: namespace, querystring: page } }, async r =>
      unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().list(session, identity, r.params.catalog, r.params.schema, query(r.query), trace(r)))));
    app.post<{ Params: { catalog: string; schema: string } }>('/v1/catalogs/:catalog/schemas/:schema/volumes', { ...auth, schema: { params: namespace } }, async (r, reply) => {
      const ctx = key(r);
      const v = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().create(session, identity, r.params.catalog, r.params.schema, r.body, ctx)));
      return reply.code(201).header('etag', etag(v.revision)).header('location', `/v1/volumes/${v.ref.id}`).send(v);
    });
    app.get<{ Params: Id }>('/v1/volumes/:id', { ...auth, schema: { params: byId } }, async (r, reply) => {
      const v = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().get(session, identity, r.params.id, trace(r))));
      return reply.header('etag', etag(v.revision)).send(v);
    });
    // Rename and Change Owner of Volume (DAT-248: CAT-23, CAT-25).
    app.patch<{ Params: Id }>('/v1/volumes/:id', { ...auth, schema: { params: byId } }, async (r, reply) => {
      const ctx = mutation(r);
      const v = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().update(session, identity, r.params.id, r.body, ctx)));
      return reply.header('etag', etag(v.revision)).send(v);
    });
    app.delete<{ Params: Id }>('/v1/volumes/:id', { ...auth, schema: { params: byId } }, async (r, reply) => {
      const ctx = mutation(r);
      const removed=unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().remove(session, identity, r.params.id, ctx)));
      await cleanup(r, r.params.id,removed.workspaceId);
      return reply.code(204).send();
    });
    app.get<{ Params: Id; Querystring: Query & { path?: string } }>('/v1/volumes/:id/entries', { ...auth, schema: { params: byId, querystring: { ...page, properties: { ...page.properties, path: { type: 'string', maxLength: 1024 } } } } }, async r =>
      unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().listEntries(session, identity, r.params.id, r.query.path ?? '', query(r.query), trace(r)))));
    app.post<{ Params: Id }>('/v1/volumes/:id/directories', { ...auth, schema: { params: byId } }, async (r, reply) => {
      const ctx = mutation(r);
      const entry = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().directory(session, identity, r.params.id, r.body, ctx)));
      await cleanup(r, r.params.id);
      return reply.code(201).send(entry);
    });
    app.delete<{ Params: Id; Querystring: { path: string } }>('/v1/volumes/:id/entries', { ...auth, schema: { params: byId, querystring: entryQuery } }, async (r, reply) => {
      const ctx = mutation(r);
      unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().deleteEntry(session, identity, r.params.id, r.query.path, ctx)));
      await cleanup(r, r.params.id);
      return reply.code(204).send();
    });
    app.get<{ Params: Id; Querystring: { path: string } }>('/v1/volumes/:id/files', { ...auth, schema: { params: byId, querystring: entryQuery } }, async (r, reply) => {
      const f = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().readFile(session, identity, r.params.id, r.query.path, trace(r))));
      return reply.type('application/octet-stream').header('content-disposition', 'attachment').header('x-content-type-options', 'nosniff').header('cache-control', 'no-store').header('x-content-sha256', f.sha256).header('etag', etag(f.revision)).send(Buffer.from(f.bytes));
    });
    app.post<{ Params: Id }>('/v1/volumes/:id/uploads', { ...auth, schema: { params: byId } }, async (r, reply) => {
      const ctx = mutation(r);
      const u = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().createUpload(session, identity, r.params.id, r.body, ctx)));
      return reply.code(201).header('etag', etag(u.revision)).header('location', `/v1/volumes/${r.params.id}/uploads/${u.ref.id}`).send(u);
    });
    app.get<{ Params: Upload }>('/v1/volumes/:id/uploads/:uploadId', { ...auth, schema: { params: byUpload } }, async (r, reply) => {
      const u = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().getUpload(session, identity, r.params.id, r.params.uploadId, trace(r))));
      return reply.header('etag', etag(u.revision)).send(u);
    });
    // Encapsulated Parser: does not depend on the order of registration or changes the limit of intake.
    app.register(async child => {
      if (child.hasContentTypeParser('application/octet-stream')) child.removeContentTypeParser('application/octet-stream');
      child.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: maxPartBytes }, (_r, body, done) => done(null, body));
      child.put<{ Params: Upload & { partNumber: string } }>('/v1/volumes/:id/uploads/:uploadId/parts/:partNumber', {
        schema: { params: byPart }, bodyLimit: maxPartBytes,
        onRequest: [authenticate(context), async r => { if (Number(r.headers['content-length']) > maxPartBytes) throw new Refusal(422, 'quota_exceeded'); }],
      }, async (r, reply) => {
        const ctx = mutation(r);
        if (!Buffer.isBuffer(r.body)) throw new Refusal(400, 'invalid_schema');
        const bytes = r.body;
        const u = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().putPart(session, identity, r.params.id, r.params.uploadId, Number(r.params.partNumber), bytes, ctx)));
        await cleanup(r, r.params.id);
        return reply.header('etag', etag(u.revision)).send(u);
      });
    });
    app.post<{ Params: Upload }>('/v1/volumes/:id/uploads/:uploadId/complete', { ...auth, schema: { params: byUpload } }, async (r, reply) => {
      const ctx = mutation(r);
      const entry = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().complete(session, identity, r.params.id, r.params.uploadId, r.body, ctx)));
      await cleanup(r, r.params.id);
      return reply.code(201).send(entry);
    });
    app.delete<{ Params: Upload }>('/v1/volumes/:id/uploads/:uploadId', { ...auth, schema: { params: byUpload } }, async (r, reply) => {
      const ctx = mutation(r);
      unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => need().abort(session, identity, r.params.id, r.params.uploadId, ctx)));
      await cleanup(r, r.params.id);
      return reply.code(204).send();
    });
  },
};
export default volumes;
