// Accreditations, external locations and external metadata of Catalog (DAT-248: CAT-01, CAT-03, CAT-09): Catalog › Connect / Settings › External Locations and Credits.
// The secret key goes to the installation vault (context.secrets); without an open safe, the access key passerkey answers 503.
import { createExternalDataService, createMetastoreService, unwrap } from '@datacube/catalog';
import type { Denied } from '@datacube/catalog';
import type { ExternalLocation, ExternalLocationPage, StorageCredential, StorageCredentialPage } from '@datacube/contracts-ts';
import { Refusal } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const byName = { type: 'object', properties: { name: { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' } }, required: ['name'], additionalProperties: false } as const;
const listQuery = { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false } as const;
type ListQuery = { Querystring: { limit?: string; cursor?: string } };
type One = StorageCredential | ExternalLocation | Denied;

const module: ApiModule = { name: 'external-data', register(app, context) {
  const service = (policy: { versionKey: Uint8Array }) => createExternalDataService({ policy, vault: context.secrets });
  const page = (q: ListQuery['Querystring']) => ({ ...(q.limit !== undefined ? { limit: Number(q.limit) } : {}), ...(q.cursor !== undefined ? { cursor: q.cursor } : {}) });
  for (const [path, kind] of [['/v1/storage-credentials', 'credential'], ['/v1/external-locations', 'location']] as const) {
    app.get<ListQuery>(path, { onRequest: authenticate(context), schema: { querystring: listQuery } }, req => withIdentity(context, req, sessionRequirement, ({ security, session, identity }): Promise<StorageCredentialPage | ExternalLocationPage> => {
      const s = service(security.policy), ctx = { requestId: req.id };
      return kind === 'credential' ? s.listCredentials(session, identity, page(req.query), ctx) : s.listLocations(session, identity, page(req.query), ctx);
    }));
    app.post(path, { onRequest: authenticate(context) }, async (req, reply) => {
      const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }): Promise<One> => {
        const s = service(security.policy), ctx = { requestId: req.id }, key = req.headers['idempotency-key'] as string;
        return kind === 'credential' ? s.createCredential(session, identity, req.body, key, ctx) : s.createLocation(session, identity, req.body, key, ctx);
      }));
      return reply.code(201).header('etag', `"${body.revision}"`).header('location', `${path}/${body.name}`).send(body);
    });
    app.get<{ Params: { name: string } }>(`${path}/:name`, { onRequest: authenticate(context), schema: { params: byName } }, async (req, reply) => {
      const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }): Promise<One> => {
        const s = service(security.policy), ctx = { requestId: req.id };
        return kind === 'credential' ? s.getCredential(session, identity, req.params.name, ctx) : s.getLocation(session, identity, req.params.name, ctx);
      }));
      return reply.header('etag', `"${body.revision}"`).send(body);
    });
    app.delete<{ Params: { name: string } }>(`${path}/:name`, { onRequest: authenticate(context), schema: { params: byName } }, async (req, reply) => {
      unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => {
        const s = service(security.policy), ctx = { requestId: req.id }, key = req.headers['idempotency-key'] as string;
        return kind === 'credential' ? s.deleteCredential(session, identity, req.params.name, req.headers['if-match'], key, ctx) : s.deleteLocation(session, identity, req.params.name, req.headers['if-match'], key, ctx);
      }));
      return reply.code(204).send();
    });
  }
  // External methadata (CAT-09): GET list and one, POST (admin of the metastore), DELETE with If-Match and Idempotency-Key.
  app.get<ListQuery>('/v1/external-metadata', { onRequest: authenticate(context), schema: { querystring: listQuery } }, req => withIdentity(context, req, sessionRequirement, ({ security, session, identity }) =>
    service(security.policy).listExternalMetadata(session, identity, page(req.query), { requestId: req.id })));
  app.post('/v1/external-metadata', { onRequest: authenticate(context) }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => service(security.policy).createExternalMetadata(session, identity, req.body, req.headers['idempotency-key'] as string, { requestId: req.id })));
    return reply.code(201).header('etag', `"${body.revision}"`).header('location', `/v1/external-metadata/${body.name}`).send(body);
  });
  app.get<{ Params: { name: string } }>('/v1/external-metadata/:name', { onRequest: authenticate(context), schema: { params: byName } }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => service(security.policy).getExternalMetadata(session, identity, req.params.name, { requestId: req.id })));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
  app.delete<{ Params: { name: string } }>('/v1/external-metadata/:name', { onRequest: authenticate(context), schema: { params: byName } }, async (req, reply) => {
    unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => service(security.policy).deleteExternalMetadata(session, identity, req.params.name, req.headers['if-match'], req.headers['idempotency-key'] as string, { requestId: req.id })));
    return reply.code(204).send();
  });
  // External metadata lineage ("Create lineage relationship"): GET list, POST alloy (Idempotency-Key), DELETE /:id off.
  const lineageId = { type: 'object', properties: { name: byName.properties.name, id: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' } }, required: ['name', 'id'], additionalProperties: false } as const;
  app.get<{ Params: { name: string } }>('/v1/external-metadata/:name/lineage', { onRequest: authenticate(context), schema: { params: byName } }, async req =>
    unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => service(security.policy).listExternalLineage(session, identity, req.params.name, { requestId: req.id }))));
  app.post<{ Params: { name: string } }>('/v1/external-metadata/:name/lineage', { onRequest: authenticate(context), schema: { params: byName } }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => service(security.policy).createExternalLineage(session, identity, req.params.name, req.body, req.headers['idempotency-key'] as string, { requestId: req.id })));
    return reply.code(201).header('location', `/v1/external-metadata/${req.params.name}/lineage/${body.id}`).send(body);
  });
  app.delete<{ Params: { name: string; id: string } }>('/v1/external-metadata/:name/lineage/:id', { onRequest: authenticate(context), schema: { params: lineageId } }, async (req, reply) => {
    unwrap(await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => service(security.policy).deleteExternalLineage(session, identity, req.params.name, req.params.id, req.headers['idempotency-key'] as string, { requestId: req.id })));
    return reply.code(204).send();
  });
  // Catelog Secrets in schema (CAT-02): GET ?catalog=&schema=, POST, GET/DELETE/:id. Value never returns.
  const secrets = () => { if (!context.catalogSecrets) throw new Refusal(503, 'dependency_unavailable'); return context.catalogSecrets; };
  const byId = { type: 'object', properties: { id: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' } }, required: ['id'], additionalProperties: false } as const;
  const secretQuery = { type: 'object', properties: { ...listQuery.properties, catalog: byName.properties.name, schema: byName.properties.name }, required: ['catalog', 'schema'], additionalProperties: false } as const;
  app.get<{ Querystring: { catalog: string; schema: string; limit?: string; cursor?: string } }>('/v1/catalog-secrets', { onRequest: authenticate(context), schema: { querystring: secretQuery } }, req => withIdentity(context, req, sessionRequirement, ({ session, identity }) =>
    secrets().list(session, identity, { catalog: req.query.catalog, schema: req.query.schema, ...page(req.query) }, { requestId: req.id })));
  app.post('/v1/catalog-secrets', { onRequest: authenticate(context) }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => secrets().create(session, identity, req.body, req.headers['idempotency-key'] as string, { requestId: req.id })));
    return reply.code(201).header('etag', `"${body.revision}"`).header('location', `/v1/catalog-secrets/${body.ref.id}`).send(body);
  });
  app.get<{ Params: { id: string } }>('/v1/catalog-secrets/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => secrets().get(session, identity, req.params.id, { requestId: req.id })));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
  app.delete<{ Params: { id: string } }>('/v1/catalog-secrets/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => {
    unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => secrets().remove(session, identity, req.params.id, req.headers['if-match'], req.headers['idempotency-key'] as string, { requestId: req.id })));
    return reply.code(204).send();
  });
  // Installation Metastore (CAT-10): Settings › Metastore. GET for any member; PATCH (If-Match + Idempotency-Key) changes name and owner.
  const metastore = (policy: { versionKey: Uint8Array }) => createMetastoreService({ policy });
  app.get('/v1/metastore', { onRequest: authenticate(context) }, async (req, reply) => {
    const body = await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => metastore(security.policy).get(session, identity));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
  app.patch('/v1/metastore', { onRequest: authenticate(context) }, async (req, reply) => {
    const body = await withIdentity(context, req, sessionRequirement, ({ security, session, identity }) => metastore(security.policy).update(session, identity, req.body, req.headers['if-match'], req.headers['idempotency-key'] as string, { requestId: req.id }));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
} };
export default module;
