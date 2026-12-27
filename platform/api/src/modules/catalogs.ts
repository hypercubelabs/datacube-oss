// Catalog, schematics and tables as in Catalog Explorer (DAT-55):
//   GET /v1/catalogs ?limit&cursor catalogs that policy lets read, by name
//   POST /v1/catalogs (Idempotency-Key) {name } GET
//   /v1/catalogs/{catalog}/schemas ?limit&cursor
//   POST /v1/catalogs/{catalog}/schemes (Idempotency-Key) {name } GET
//   /v1/catalogs/{catalog}/schemas/{schema}/tables ?limit&cursor tables with published version that the policy lets read
//   GET /v1/tables/{catalog}/{schema}/{table} detail: columns allowed, owner, dates, version and snapshot GET
//   /v1/tables/{catalog}/{schema}/{table}/sample ?limit (1 to 100, standard 100) 202 + Truckdb engine run; lines exit in GET /v1/results/{run}?limit=N
// Names: lowercase, digits and `_`. All route: token checked before (401), Main mounted on the server, policy decision audited in the same transaction; refusal is released
// after commit (negade and nonexistent respond equal, 404). Sample NOT reads data on its own: it saves (once per table and person) the query
// `SELECT * ... LIMIT 100` of the dataset and executes it by the normal query path (`execute` policy, input = current snapshot), then the engine only sees the columns and lines that the person
// can read. It requires, in addition to reading the table, `create`, `read` and `execute` in type `query` (the administrator has).
import { createHash } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import { Denied, assertIdempotencyKey, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { createRunsService, etag as runEtag } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { createQueriesService, tableSampleQueryId } from '@datacube/queries';
import type { QueriesService } from '@datacube/queries';
import { createQueryHistoryService } from '@datacube/queryhistory';
import { createVolumesService } from '@datacube/volumes';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';
import { sharingCatalogsOf, settleSharing } from './open-sharing-catalogs.ts';

const nameParam = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' } as const;
const catalogParam = { type:'string',pattern:'^(?:[a-z0-9][a-z0-9_]{0,62}|cat:[a-f0-9]{32})$' } as const;
const listQuery = {
  type: 'object',
  properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 512 } },
  additionalProperties: false,
} as const;
const sampleQuery = { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' } }, additionalProperties: false } as const;
const MiB = 1024 ** 2;
const sampleBudget = { cpuMillis: 30_000, memoryBytes: 256 * MiB, timeoutSeconds: 60, inputBytes: MiB, outputBytes: MiB, egressHosts: [], maxCalls: 0 };

function catalogOf(security: SecurityRuntime | undefined): CatalogService {
  if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
  return security.catalog;
}

const page = (query: { limit?: string; cursor?: string }) => ({
  ...(query.limit !== undefined ? { limit: Number(query.limit) } : {}), ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
});

const metadataRevision = (value: unknown): number => {
  if (typeof value !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(value);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
};
const metadataEtag = (revision: number): string => `"${revision}"`;

const catalogs: ApiModule = {
  name: 'catalogs',
  register(app, context) {
    let queries: QueriesService | undefined;
    const queriesOf = (): QueriesService => {
      const security = context.security;
      const catalog = catalogOf(security);
      const runs: RunsService = context.runs ?? createRunsService({ policy: security!.policy });
      queries ??= createQueriesService({ runs, catalog, policy: security!.policy });
      return queries;
    };
    const auth = { onRequest: authenticate(context) };
    app.get<{Params:{catalog:string}}>('/v1/catalogs/:catalog/workspaces',{...auth,schema:{params:{type:'object',properties:{catalog:catalogParam},required:['catalog'],additionalProperties:false}}},async(request,reply)=>{
      const found=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>catalogOf(security).getCatalogWorkspaces(session,identity,request.params.catalog,{requestId:request.id})));
      return reply.header('etag',metadataEtag(found.revision)).send(found);
    });
    app.put<{Params:{catalog:string}}>('/v1/catalogs/:catalog/workspaces',{...auth,schema:{params:{type:'object',properties:{catalog:catalogParam},required:['catalog'],additionalProperties:false}}},async(request,reply)=>{
      const found=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>catalogOf(security).putCatalogWorkspaces(session,identity,request.params.catalog,request.body,metadataRevision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})));
      return reply.header('etag',metadataEtag(found.revision)).send(found);
    });
    const deleteQuery={type:'object',properties:{force:{type:'string',enum:['true','false']}},additionalProperties:false} as const;
    const cleanupVolumes=async(request:Parameters<typeof withIdentity>[1],ids:string[],storageWorkspaceId?:string)=>{
      const security=context.security;
      if(!security?.storage?.s3||!security.catalog)return;
      const volumes=createVolumesService({policy:security.policy,s3:security.storage.s3,catalog:security.catalog});
      for(const id of ids)await withIdentity(context,request,sessionRequirement,({session,identity})=>volumes.drainCleanup(session,storageWorkspaceId??identity.principal.workspaceId,id)).catch(()=>undefined);
    };
    app.delete<{Params:{catalog:string};Querystring:{force?:string}}>('/v1/catalogs/:catalog',{...auth,schema:{params:{type:'object',properties:{catalog:catalogParam},required:['catalog'],additionalProperties:false},querystring:deleteQuery}},async(request,reply)=>{
      const result=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>catalogOf(security).deleteNamespace(session,identity,{catalog:request.params.catalog},metadataRevision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),request.query.force==='true',{requestId:request.id})));
      await cleanupVolumes(request,result.volumeIds,result.storageWorkspaceId);return reply.code(204).send();
    });
    app.delete<{Params:{catalog:string;schema:string};Querystring:{force?:string}}>('/v1/catalogs/:catalog/schemas/:schema',{...auth,schema:{params:{type:'object',properties:{catalog:catalogParam,schema:nameParam},required:['catalog','schema'],additionalProperties:false},querystring:deleteQuery}},async(request,reply)=>{
      const result=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>catalogOf(security).deleteNamespace(session,identity,request.params,metadataRevision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),request.query.force==='true',{requestId:request.id})));
      await cleanupVolumes(request,result.volumeIds,result.storageWorkspaceId);return reply.code(204).send();
    });

    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/catalogs', { ...auth, schema: { querystring: listQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).listCatalogs(session, identity, page(request.query), { requestId: request.id })));

    app.post('/v1/catalogs', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).createCatalog(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('location', `/v1/catalogs/${created.name}/schemas`).send(created);
    });

    app.get<{ Params: { catalog: string }; Querystring: { limit?: string; cursor?: string } }>('/v1/catalogs/:catalog/schemas', { ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam } }, querystring: listQuery } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).listSchemas(session, identity, request.params.catalog, page(request.query), { requestId: request.id }))));

    app.post<{ Params: { catalog: string } }>('/v1/catalogs/:catalog/schemas', { ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam } } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).createSchema(session, identity, request.params.catalog, request.body, key, { requestId: request.id })));
      return reply.code(201).header('location', `/v1/catalogs/${created.catalog}/schemas/${created.name}/tables`).send(created);
    });

    app.get<{ Params: { catalog: string; schema: string }; Querystring: { limit?: string; cursor?: string } }>('/v1/catalogs/:catalog/schemas/:schema/tables', {
      ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam, schema: nameParam } }, querystring: listQuery },
    }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).listTables(session, identity, request.params.catalog, request.params.schema, page(request.query), { requestId: request.id }))));

    const tableParams = { type: 'object', properties: { catalog: catalogParam, schema: nameParam, table: nameParam } } as const;
    type TableParams = { catalog: string; schema: string; table: string };

    app.get<{ Params: TableParams }>('/v1/tables/:catalog/:schema/:table', { ...auth, schema: { params: tableParams } }, async (request, reply) => {
      // Popularity is not calculated here: it only comes out in GET /v1/datasets/{id}/insights.
      const result = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        catalogOf(security).getTable(session, identity, request.params, { requestId: request.id,includeStorageDetails:true }));
      const table = unwrap(result);
      const revision = 'metadataRevision' in table && typeof table.metadataRevision === 'number' ? table.metadataRevision : 1;
      return reply.header('etag', `"${revision}"`).send(table);
    });

    app.get<{ Params: TableParams; Querystring: { limit?: string } }>('/v1/tables/:catalog/:schema/:table/sample', { ...auth, schema: { params: tableParams, querystring: sampleQuery } }, async (request, reply) => {
      const limit = request.query.limit === undefined ? 100 : Number(request.query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
      // Shared table (DAT-248, CON-06): the previous is read from the provider now, 200 with the lines (the front accepts 200 with lines or 202 with run).
      // Network out of transaction (settleSharing): the transaction only authorizes and opens the token; the preview is downloaded later and gravada/reconferida in another.
      const shared = await settleSharing(context, request, async ({ session, identity }) => {
        const cat = catalogOf(context.security!), seen = await cat.getCatalogMetadata(session, identity, request.params.catalog, { requestId: request.id });
        if (seen instanceof Denied || !(await cat.isSharingCatalog(session, seen.ref.workspaceId, seen.ref.id))) return null;
        const service = sharingCatalogsOf(context); if (!service) throw new Refusal(503, 'dependency_unavailable');
        return service.rows(session, identity, request.params, limit, { requestId: request.id });
      });
      if (shared) return reply.header('Cache-Control', 'no-store').send(shared);
      const outcome = await withIdentity(context, request, sessionRequirement, async ({ security, session, identity }) => {
        const cat = catalogOf(security);
        const ctx = { requestId: request.id };
        const found = await cat.tableAccess(session, identity, request.params, ctx);
        if (found instanceof Denied) return found;
        const { datasetId, access } = found;
        const { tenantId, workspaceId, subjectId } = identity.principal;
        const service = queriesOf();
        // R2 suffix: the old derivation can point to a Workspace asset already removed (created before internal flag), which denies save forever.
        const queryId = tableSampleQueryId(createHash('sha256').update(`${access.snapshot.resource.workspaceId}\n${datasetId}\n${subjectId}`).digest('hex'));
        const existing = await service.get(session, identity, queryId, null, ctx);
        if (existing instanceof Denied) {
          const saved = await service.save(session, identity, {
            queryId, sql: `SELECT * FROM "${datasetId}" LIMIT 100`, dialect: 'duckdb', parameters: null,
            datasets: [{ ...access.snapshot.resource,version:'current' }],
          }, `sample-save:${queryId}`, { ...ctx, internal: true });
          if (saved instanceof Denied) return saved;
        }
        // One run per table, snapshot, person and minute: click again at the same time returns the same run.
        const key = `sample:${createHash('sha256').update(`${access.snapshot.resource.workspaceId}|${datasetId}|${access.snapshot.snapshotId}|${subjectId}|${Math.floor(Date.now() / 60_000)}`).digest('hex')}`;
        return service.run(session, identity, {
          query: { tenantId, workspaceId, kind: 'query', id: queryId, version: '1' }, parameters: {}, inputs: [access.snapshot], budget: sampleBudget,
        }, key, ctx);
      });
      const failed = outcome instanceof Denied ? outcome : 'ok' in outcome && outcome.ok ? null : (outcome as unknown as Denied);
      // The refusal to admit goes up as Refusal only here, after the audit trail commit.
      if (failed) throw failed.refusal;
      const { run } = (outcome as Extract<typeof outcome, { ok: true }>).value;
      return reply.code(202).header('etag', runEtag(run.revision)).header('location', `/v1/runs/${run.ref.id}`)
        .header('link', `</v1/results/${run.ref.id}?limit=${limit}>; rel="results"`).send(run);
    });

    // DAT-70: Details and CAS editing of metadata. These routes are separated from the GET table (DAT-69 integrates
    // it with popularity); hydration of table detail is done by the service wrapper without touching tables.ts.
    app.get<{ Params: { catalog: string } }>('/v1/catalogs/:catalog', { ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam }, required: ['catalog'], additionalProperties: false } } }, async (request, reply) => {
      const found = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).getCatalogMetadata(session, identity, request.params.catalog, { requestId: request.id })));
      return reply.header('etag', metadataEtag(found.metadataRevision ?? 1)).send(found);
    });
    app.put<{ Params: { catalog: string } }>('/v1/catalogs/:catalog', { ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam }, required: ['catalog'], additionalProperties: false } } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).updateCatalogMetadata(session, identity, request.params.catalog, request.body, metadataRevision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id })));
      return reply.header('etag', metadataEtag(result.metadataRevision ?? 1)).send(result);
    });
    app.get<{ Params: { catalog: string; schema: string } }>('/v1/catalogs/:catalog/schemas/:schema', { ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam, schema: nameParam }, required: ['catalog', 'schema'], additionalProperties: false } } }, async (request, reply) => {
      const found = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).getSchemaMetadata(session, identity, request.params.catalog, request.params.schema, { requestId: request.id })));
      return reply.header('etag', metadataEtag(found.metadataRevision ?? 1)).send(found);
    });
    app.put<{ Params: { catalog: string; schema: string } }>('/v1/catalogs/:catalog/schemas/:schema', { ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam, schema: nameParam }, required: ['catalog', 'schema'], additionalProperties: false } } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).updateSchemaMetadata(session, identity, request.params.catalog, request.params.schema, request.body, metadataRevision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id })));
      return reply.header('etag', metadataEtag(result.metadataRevision ?? 1)).send(result);
    });
    // DROP TABLE (DAT-55): If-Match is the table's GET ETag; the table returns by /v1/dropped-tables/{id}/restore in up to 30 days.
    app.delete<{ Params: TableParams }>('/v1/tables/:catalog/:schema/:table', { ...auth, schema: { params: tableParams } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).dropTable(session, identity, request.params, metadataRevision(request.headers['if-match']), key, { requestId: request.id })));
      return reply.code(204).send();
    });
    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/dropped-tables', { ...auth, schema: { querystring: listQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).listDroppedTables(session, identity, { ...(request.query.limit !== undefined ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}) }, { requestId: request.id })));
    app.post<{ Params: { id: string } }>('/v1/dropped-tables/:id/restore', { ...auth, schema: { params: { type: 'object', properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } }, required: ['id'], additionalProperties: false } } }, async (request, reply) => {
      assertIdempotencyKey(request.headers['idempotency-key']);
      const table = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).restoreDroppedTable(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', `"${table.metadataRevision ?? 1}"`).send(table);
    });
    app.put<{ Params: TableParams }>('/v1/tables/:catalog/:schema/:table', { ...auth, schema: { params: tableParams } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).updateTableMetadata(session, identity, request.params, request.body, metadataRevision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id })));
      return reply.header('etag', metadataEtag(result.metadataRevision!)).send(result);
    });
    app.put<{ Params: TableParams & { column: string } }>('/v1/tables/:catalog/:schema/:table/columns/:column', { ...auth, schema: { params: { type: 'object', properties: { catalog: catalogParam, schema: nameParam, table: nameParam, column: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } }, required: ['catalog', 'schema', 'table', 'column'], additionalProperties: false } } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).updateColumnMetadata(session, identity, request.params, request.params.column, request.body, metadataRevision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id })));
      return reply.header('etag', metadataEtag(result.revision)).send(result);
    });
  },
};

export default catalogs;
