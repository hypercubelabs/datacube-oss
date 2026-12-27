// Foreign catalog (DAT-248, CON-05, Warehouse Federation): metastore catalog on a tested database connection; HTTP only here.
//   GET /v1/foreign-catalogs the visible to the person (link and policy of the catalog) POST /v1/foreign-catalogs
//   (Idempotency-Key) creates about the connection (CREATE CATALOG + USE CONNECTION); 201 + ETag + Location
//   GET /v1/foreign-catalogs/{name} detail (ETag = revision) GET
//   /v1/foreign-catalogs/{name}/tables?schema= foreign tables that the person reads GET
//   /v1/foreign-catalogs/{name}/tables/{schema}/{table} detail of a table (columns discovered and origin)
// The federated consultation has no proper route: it is POST /v1/queries with `fcat.schema.tabela` in SQL (module Queries, federated door).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { createRunsService } from '@datacube/runs';
import { createForeignCatalogService } from '../../../ingestion/src/foreign-catalog-service.ts';
import type { ForeignCatalogService } from '../../../ingestion/src/foreign-catalog-service.ts';
import type { ApiContext } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { databaseServiceOf } from './database-connections.ts';

const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' } as const;
const byName = { type: 'object', properties: { name }, required: ['name'], additionalProperties: false } as const;
const byTable = { type: 'object', properties: { name, schema: name, table: name }, required: ['name', 'schema', 'table'], additionalProperties: false } as const;
const listQuery = { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 }, schema: { type: 'string', minLength: 1, maxLength: 128 } }, additionalProperties: false } as const;
const query = (q: { limit?: string; cursor?: string; schema?: string }) => ({ ...q, ...(q.limit !== undefined ? { limit: Number(q.limit) } : { limit: undefined }) });

const services = new WeakMap<ApiContext, ForeignCatalogService | null>();
/** A context service of the API (the query module uses the same as a federated port). null without security/catalogue configured. */
export function foreignCatalogServiceOf(context: ApiContext): ForeignCatalogService | null {
  if (services.has(context)) return services.get(context)!;
  const security = context.security, database = databaseServiceOf(context);
  const service = security?.catalog && database ? createForeignCatalogService({ catalog: security.catalog, runs: context.runs ?? createRunsService({ policy: security.policy }), policy: security.policy, database }) : null;
  services.set(context, service);
  return service;
}

export function registerForeignCatalogs(app: FastifyInstance, context: ApiContext) {
  const need = () => { const service = foreignCatalogServiceOf(context); if (!service) throw new Refusal(503, 'dependency_unavailable'); return service; }, trace = (r: FastifyRequest) => ({ requestId: r.id });
  app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/foreign-catalogs', { onRequest: authenticate(context), schema: { querystring: listQuery } }, req => withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().list(session, identity, query(req.query), trace(req))));
  app.post('/v1/foreign-catalogs', { onRequest: authenticate(context) }, async (req, reply) => {
    const key = assertIdempotencyKey(req.headers['idempotency-key']);
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().create(session, identity, req.body, key, trace(req))));
    return reply.code(201).header('etag', `"${body.revision}"`).header('location', `/v1/foreign-catalogs/${body.name}`).send(body);
  });
  app.get<{ Params: { name: string } }>('/v1/foreign-catalogs/:name', { onRequest: authenticate(context), schema: { params: byName } }, async (req, reply) => {
    const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().get(session, identity, req.params.name, trace(req))));
    return reply.header('etag', `"${body.revision}"`).send(body);
  });
  app.get<{ Params: { name: string }; Querystring: { limit?: string; cursor?: string; schema?: string } }>('/v1/foreign-catalogs/:name/tables', { onRequest: authenticate(context), schema: { params: byName, querystring: listQuery } }, async req => unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().tables(session, identity, req.params.name, query(req.query), trace(req)))));
  app.get<{ Params: { name: string; schema: string; table: string } }>('/v1/foreign-catalogs/:name/tables/:schema/:table', { onRequest: authenticate(context), schema: { params: byTable } }, async req => unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().table(session, identity, { catalog: req.params.name, schema: req.params.schema, table: req.params.table }, trace(req)))));
}
