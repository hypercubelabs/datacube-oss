import {withPipelineType} from '../workspace-entry-metadata.ts';
// Logical Catalogue (DAT-32): Active and Worksspace versions, dataset version, paginated result and lineage.
//   POST /v1/assets (Idempotency-Key) GET /v1/assets/{id}
//   ETag = asset revision POST /v1/assets/{id}/versions
//   (Idempotency-Key and If-Match = asset revision) GET /v1/assets/{id}/versions/{version}
//   GET
//   /v1/datasets/{id}/versions/{version}
//   GET  /v1/results/{id}?cursor&limit&order&filter
//   GET  /v1/lineage/{id}
// All route: token checked before body (401), Main mounted on server (nothing of body or Query chooses tenant,
// workspace, subject or roles) and policy decision audited in the same transaction. Denied and nonexistent by id
// responds equal (404). Policy refusal is released after transaction commit, for the trail of denial to survive.
// The snapshot commit has no route here: the caller is the run service (which validates lease and fencing), in process.
import {readLineageGraph} from './catalog-graph.ts';
import { Refusal } from '@datacube/contracts-ts';
import { Denied, assertIdempotencyKey, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { createRunsService } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';
import { createDatasetInsightsService } from './catalog-insights.ts';
import { readLineage, lineageQuerySchema } from './catalog-lineage.ts';
import type { LineageQuery } from './catalog-lineage.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;

/** Catalogue missing in configuration (or no seat): closed failure, like the rest of protected routes. */
function catalogOf(security: SecurityRuntime): CatalogService {
  if (!security.catalog) throw new Refusal(503, 'dependency_unavailable');
  return security.catalog;
}

const etag = (revision: number): string => `"${revision}"`;

/** If-Match with the revision of the asset in quotation marks (`"3"`), such as ETag returned by readings. */
function revisionFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

const resultQuery = {
  type: 'object',
  properties: {
    cursor: { type: 'string', minLength: 1, maxLength: 2048 },
    // No coercion of types in the API: the whole arrives as text and is converted below.
    limit: { type: 'string', pattern: '^[0-9]{1,4}$' },
    order: { type: 'string', minLength: 3, maxLength: 160, pattern: '^[^\u0000]+$' },
    filter: {
      anyOf: [
        { type: 'string', minLength: 5, maxLength: 512, pattern: '^[^\u0000]+$' },
        { type: 'array', maxItems: 4, items: { type: 'string', minLength: 5, maxLength: 512, pattern: '^[^\u0000]+$' } },
      ],
    },
  },
  additionalProperties: false,
} as const;
const historyQuery = { type: 'object', properties: { cursor: { type: 'string', minLength: 1, maxLength: 512 }, limit: { type: 'string', pattern: '^[0-9]{1,3}$' } }, additionalProperties: false } as const;

const catalog: ApiModule = {
  name: 'catalog',
  register(app, context) {
    let insights: ReturnType<typeof createDatasetInsightsService> | undefined;
    const insightsOf = (security: SecurityRuntime) => {
      const catalog = catalogOf(security);
      const runs = context.runs ?? createRunsService({ policy: security.policy });
      insights ??= createDatasetInsightsService({runs,catalog,policy:security.policy});
      return insights;
    };
    app.post('/v1/assets', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const asset = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).createAsset(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(asset.revision)).header('location', `/v1/assets/${asset.ref.id}`).send(asset);
    });

    app.get<{ Params: { id: string } }>('/v1/assets/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const asset = await withIdentity(context, request, sessionRequirement, async ({ security, session, identity }) =>
        withPipelineType(session, identity.principal.workspaceId, unwrap(await catalogOf(security).getWorkspaceEntry(session, identity, request.params.id, { requestId: request.id }))));
      return reply.header('etag', etag(asset.revision)).send(asset);
    });

    app.post<{ Params: { id: string } }>('/v1/assets/:id/versions', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const revision = revisionFrom(request.headers['if-match']);
      const version = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).createVersion(session, identity, request.params.id, request.body, revision, key, { requestId: request.id })));
      return reply.code(201).header('location', `/v1/assets/${version.ref.id}/versions/${version.ref.version}`).send(version);
    });

    app.get<{ Params: { id: string; version: string } }>('/v1/assets/:id/versions/:version', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam, version: idParam } } } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).getVersion(session, identity, request.params.id, request.params.version, { requestId: request.id }))));

    app.get<{ Params: { id: string; version: string } }>('/v1/datasets/:id/versions/:version', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam, version: idParam } } } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).getDatasetVersion(session, identity, request.params.id, request.params.version, { requestId: request.id }))));

    app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>('/v1/datasets/:id/history', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } }, querystring: historyQuery } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).getDatasetHistory(session, identity, request.params.id, { ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }), ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }) }, { requestId: request.id }))));

    app.get<{ Params: { id: string };Querystring:{catalog?:string} }>('/v1/datasets/:id/insights', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } },querystring:{type:'object',properties:{catalog:{type:'string',minLength:1,maxLength:120}},additionalProperties:false} } }, async request => {
      const result = await withIdentity(context, request, sessionRequirement, async ({ security, session, identity }) => {
        return insightsOf(security).get(session, identity, request.params.id, request.id,request.query.catalog);
      });
      return unwrap(result);
    });

    app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string; order?: string; filter?: string | string[] } }>('/v1/results/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } }, querystring: resultQuery } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).readResult(session, identity, request.params.id, {
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.limit !== undefined ? { limit: Number(request.query.limit) } : {}),
          ...(request.query.order !== undefined ? { order: request.query.order } : {}),
          ...(request.query.filter !== undefined ? { filter: Array.isArray(request.query.filter) ? request.query.filter : [request.query.filter] } : {}),
        }, { requestId: request.id }))));

    app.get('/v1/lineage-graph', { onRequest: authenticate(context), schema:{querystring:{type:'object',properties:{},additionalProperties:false}} }, async request =>
      withIdentity(context, request, sessionRequirement, ({security,session,identity}) =>
        readLineageGraph(context,security,session,identity,{requestId:request.id},context.onLineageTiming?timing=>{try{context.onLineageTiming?.({...timing,requestId:request.id});}catch{}}:undefined)));
    app.get<{ Params: { id: string }; Querystring: Omit<LineageQuery,'columns'>&{columns?:string|string[]} }>('/v1/lineage/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } },querystring:lineageQuerySchema } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        readLineage({catalog:catalogOf(security),...(context.runs?{runs:context.runs}:{}),policy:security.policy},session,identity,request.params.id,{...request.query,...(request.query.columns?{columns:Array.isArray(request.query.columns)?request.query.columns:[request.query.columns]}:{})} as LineageQuery,{requestId:request.id}))));
  },
};

export default catalog;
