// DAT-103: Data Quality Monitoring. Fine routes over quality/api.ts; the contract is in contracts/src/data-quality.mjs.
import { assertIdempotencyKey } from '@datacube/catalog';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { notificationsRuntime } from '../notifications-runtime.ts';
import { Refusal } from '@datacube/contracts-ts';
import type { FastifyRequest } from 'fastify';
import type { ApiContext, ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { IdentityScope } from '../auth.ts';
import { createQualityService } from '../quality/api.ts';
import type { QualityService } from '../quality/api.ts';
import { metadataRevision } from './object-metadata.ts';

const catalogPattern = '^(?:[a-z0-9][a-z0-9_]{0,62}|cat:[a-f0-9]{32})$';
const idPattern = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const pName = { type: 'object', properties: { fullName: { type: 'string', pattern: '^[A-Za-z0-9_:.-]{3,200}$' } }, required: ['fullName'], additionalProperties: false } as const;
const pCatalog = { type: 'object', properties: { catalog: { type: 'string', pattern: catalogPattern } }, required: ['catalog'], additionalProperties: false } as const;
const pTarget = { type: 'object', properties: { target: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}:(assign|dismiss)$' } }, required: ['target'], additionalProperties: false } as const;
const pJob = { type: 'object', properties: { id: { type: 'string', pattern: idPattern } }, required: ['id'], additionalProperties: false } as const;
const scope = { type: 'object', properties: { catalog: { type: 'string', pattern: catalogPattern }, schema: { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' } }, additionalProperties: false } as const;
const incidentsQuery = { ...scope, properties: { ...scope.properties, status: { type: 'string', enum: ['unhealthy', 'healthy', 'error'] } } } as const;
const metricsQuery = { type: 'object', properties: { kind: { type: 'string', enum: ['profile', 'drift'] }, refresh: { type: 'string', pattern: idPattern } }, additionalProperties: false } as const;
const etag = (r: number) => `"${r}"`;

/** Refusal becomes value within the transaction (the audit trail is confirmed) and only then is released. */
async function act<T>(context: ApiContext, request: FastifyRequest, fn: (scope: IdentityScope) => Promise<T>): Promise<T> {
  const result = await withIdentity(context, request, sessionRequirement, async scopeValue => {
    try { return await fn(scopeValue); } catch (e) { if (e instanceof Refusal && e.status < 500) return e; throw e; }
  });
  if (result instanceof Refusal) throw result;
  return result as T;
}
const key = (request: FastifyRequest) => assertIdempotencyKey(request.headers['idempotency-key']);
const revisionOrZero = (raw: unknown): number => raw === '"0"' ? 0 : metadataRevision(raw);

const services = new WeakMap<ApiContext, QualityService>();
export function qualityOf(context: ApiContext): QualityService {
  const found = services.get(context);
  if (found) return found;
  const security = context.security;
  if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
  const runs = context.runs ?? createRunsService({ policy: security.policy });
  const queries = createQueriesService({ runs, catalog: security.catalog, policy: security.policy });
  let notifications = context.notifications;
  if (!notifications && context.db) { try { notifications = notificationsRuntime(context).service; } catch { /* Unconfigured notifications: destination alerts are unavailable */ } }
  const service = createQualityService({ catalog: security.catalog, runs, queries, policy: security.policy, ...(notifications ? { notifications } : {}) });
  services.set(context, service);
  return service;
}

const dataQuality: ApiModule = {
  name: 'data-quality',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    const ctxOf = (request: FastifyRequest) => ({ requestId: request.id });
    app.get<{ Params: { fullName: string } }>('/v1/data-quality/schemas/:fullName', { ...auth, schema: { params: pName } }, async (request, reply) => {
      const result = await act(context, request, ({ session, identity }) => qualityOf(context).getSchema(session, identity, request.params.fullName, ctxOf(request)));
      return reply.header('etag', etag(result.revision)).send(result);
    });
    app.put<{ Params: { fullName: string } }>('/v1/data-quality/schemas/:fullName', { ...auth, schema: { params: pName } }, async (request, reply) => {
      const result = await act(context, request, ({ session, identity }) => qualityOf(context).putSchema(session, identity, request.params.fullName, request.body, revisionOrZero(request.headers['if-match']), key(request), ctxOf(request)));
      return reply.header('etag', etag(result.revision)).send(result);
    });
    app.delete<{ Params: { fullName: string } }>('/v1/data-quality/schemas/:fullName', { ...auth, schema: { params: pName } }, async (request, reply) => {
      await act(context, request, ({ session, identity }) => qualityOf(context).deleteSchema(session, identity, request.params.fullName, metadataRevision(request.headers['if-match']), key(request), ctxOf(request)));
      return reply.code(204).send();
    });
    app.get<{ Params: { catalog: string } }>('/v1/data-quality/catalogs/:catalog/schemas', { ...auth, schema: { params: pCatalog } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).catalogSchemas(session, identity, request.params.catalog, ctxOf(request))));
    app.put<{ Params: { catalog: string } }>('/v1/data-quality/catalogs/:catalog/schemas', { ...auth, schema: { params: pCatalog } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).putCatalogSchemas(session, identity, request.params.catalog, request.body, key(request), ctxOf(request))));
    app.get<{ Querystring: { catalog?: string; schema?: string } }>('/v1/data-quality/overview', { ...auth, schema: { querystring: scope } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).overview(session, identity, request.query, ctxOf(request))));
    app.get<{ Querystring: { catalog?: string; schema?: string; status?: 'unhealthy' | 'healthy' | 'error' } }>('/v1/data-quality/incidents', { ...auth, schema: { querystring: incidentsQuery } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).incidents(session, identity, request.query, ctxOf(request))));
    app.get<{ Querystring: { catalog?: string; schema?: string } }>('/v1/data-quality/incidents/resolved', { ...auth, schema: { querystring: scope } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).resolved(session, identity, request.query, ctxOf(request))));
    // `{tableId}:assign` and `{tableId}:dismiss`: Fastify does not distinguish two suffixes from the same parameter, so the action is separated here.
    app.post<{ Params: { target: string } }>('/v1/data-quality/incidents/:target', { ...auth, schema: { params: pTarget } }, request => {
      const cut = request.params.target.lastIndexOf(':'), action = request.params.target.slice(cut + 1);
      if (cut < 1 || (action !== 'assign' && action !== 'dismiss')) throw new Refusal(404, 'not_found');
      return act(context, request, ({ session, identity }) => qualityOf(context).review(session, identity, request.params.target.slice(0, cut), action, key(request), ctxOf(request)));
    });
    app.get<{ Params: { fullName: string } }>('/v1/data-quality/tables/:fullName', { ...auth, schema: { params: pName } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).tableDetail(session, identity, request.params.fullName, ctxOf(request))));
    app.post('/v1/data-quality/health', auth, request => act(context, request, ({ session, identity }) => qualityOf(context).health(session, identity, request.body, ctxOf(request))));
    app.get<{ Params: { fullName: string } }>('/v1/data-quality/tables/:fullName/monitor', { ...auth, schema: { params: pName } }, async (request, reply) => {
      const result = await act(context, request, ({ session, identity }) => qualityOf(context).profile.get(session, identity, request.params.fullName, ctxOf(request)));
      return reply.header('etag', etag(result.revision)).send(result);
    });
    app.post<{ Params: { fullName: string } }>('/v1/data-quality/tables/:fullName/monitor', { ...auth, schema: { params: pName } }, async (request, reply) => {
      const result = await act(context, request, ({ session, identity }) => qualityOf(context).profile.create(session, identity, request.params.fullName, request.body, key(request), ctxOf(request)));
      return reply.code(201).header('etag', etag(result.revision)).send(result);
    });
    app.put<{ Params: { fullName: string } }>('/v1/data-quality/tables/:fullName/monitor', { ...auth, schema: { params: pName } }, async (request, reply) => {
      const result = await act(context, request, ({ session, identity }) => qualityOf(context).profile.update(session, identity, request.params.fullName, request.body, metadataRevision(request.headers['if-match']), key(request), ctxOf(request)));
      return reply.header('etag', etag(result.revision)).send(result);
    });
    app.delete<{ Params: { fullName: string } }>('/v1/data-quality/tables/:fullName/monitor', { ...auth, schema: { params: pName } }, async (request, reply) => {
      await act(context, request, ({ session, identity }) => qualityOf(context).profile.remove(session, identity, request.params.fullName, metadataRevision(request.headers['if-match']), key(request), ctxOf(request)));
      return reply.code(204).send();
    });
    app.post<{ Params: { fullName: string } }>('/v1/data-quality/tables/:fullName/monitor/refreshes', { ...auth, schema: { params: pName } }, async (request, reply) =>
      reply.code(202).send(await act(context, request, ({ session, identity }) => qualityOf(context).profile.refresh(session, identity, request.params.fullName, key(request), ctxOf(request)))));
    app.get<{ Params: { fullName: string } }>('/v1/data-quality/tables/:fullName/monitor/refreshes', { ...auth, schema: { params: pName } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).profile.refreshes(session, identity, request.params.fullName, ctxOf(request))));
    app.get<{ Params: { fullName: string }; Querystring: { kind?: 'profile' | 'drift'; refresh?: string } }>('/v1/data-quality/tables/:fullName/monitor/metrics', { ...auth, schema: { params: pName, querystring: metricsQuery } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).profile.metrics(session, identity, request.params.fullName, request.query, ctxOf(request))));
    app.get<{ Params: { id: string } }>('/v1/jobs/:id/output-tables', { ...auth, schema: { params: pJob } }, request =>
      act(context, request, ({ session, identity }) => qualityOf(context).outputTables(session, identity, request.params.id, ctxOf(request))));
    if (context.security?.catalog) (context.schedulables ??= []).push({ kind: 'data-quality', tick: (session, ctx) => qualityOf(context).tick(session, ctx) });
  },
};
export default dataQuality;
