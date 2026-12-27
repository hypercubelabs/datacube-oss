import { insertZerobus, reserveZerobus } from '../../../ingestion/src/zerobus.ts';
import { zerobusBodyLimit } from '../../../ingestion/src/zerobus-records.ts';
import {isCustomPipeline,startCustomPipeline} from '../../../ingestion/src/custom-projection.ts';
import { registerCustomConnectors } from './custom-connectors.ts';
import { startTabularConnector } from '../../../ingestion/src/tabular-connectors.ts';
import { registerODataConnections } from './odata-connections.ts';
import { registerDatabaseConnections } from './database-connections.ts';
import { registerForeignCatalogs } from './foreign-catalogs.ts';
import { registerObjectStorageConnections } from './object-storage-connections.ts';
// File Ingestion (DAT-38, A08): File connectors and uploads.
//   POST /v1/connectors (Idempotency-Key) creates the connector and destination
//   dataset GET /v1/connectors ?limit&cursor
//   GET /v1/connectors/{id} ETag = revision
//   POST /v1/ingestions?connector&name (Idempotency-Key) body = bytes of file (application/octet-stream); 202 + Location
//   of receipt GET /v1/ingestions ?connector&limit&cursor
//   GET /v1/ingestions/{id} ETag = revision of shipment
//   POST /v1/ingestions/{id}/drift-decision       (Idempotency-Key, If-Match opcional) { decision: evolve | new_version | reject }
//   POST /v1/ingestion-uploads                     (Idempotency-Key) { connector, name, size, sha256? }: abre o envio em partes (Add data › Create table)
//   GET /v1/ingestion-uploads/{id} ETag = revision of session PUT
//   /v1/ingestion-uploads/{id}/chunks/{offset} (If-Match) body = up to 512 KiB of file, from `offset` (the gateway refuses body above 1 MiB)
//   POST /v1/ingestion-uploads/{id}/complete (Idempotency-Key, optional If-Match) the mounted file becomes a upload; 202 + Location of
//   receipt DELETE /v1/ingestion-uploads/{id} gives up and deletes parts (204)
// All route: token checked before body (401), Main mounted on server and policy decision audited in the same transaction. The declared file size above
// limit is refused before reading the body; without Content-Length, parser cuts at the limit. Type, hash and quarantine are service (@datacube/ingestion).
import type { FastifyRequest } from 'fastify';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { CHUNK_BYTES, createIngestionService } from '@datacube/ingestion';
import type { DriftDecision, IngestionService } from '@datacube/ingestion';
import { Refusal } from '@datacube/contracts-ts';
import { createRunsService } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;
const byId = { type: 'object', properties: { id: idParam }, required: ['id'], additionalProperties: false } as const;
const listQuery = {
  type: 'object',
  properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 512 } },
  additionalProperties: false,
} as const;
const receiptListQuery = { ...listQuery, properties: { ...listQuery.properties, connector: idParam } } as const;
const uploadQuery = {
  type: 'object',
  properties: { connector: idParam, name: { type: 'string', minLength: 1, maxLength: 255 } },
  required: ['connector', 'name'],
  additionalProperties: false,
} as const;
const chunkParams = {
  type: 'object',
  properties: { id: idParam, offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,9})$' } },
  required: ['id', 'offset'],
  additionalProperties: false,
} as const;
const decisionBody = {
  type: 'object',
  properties: { decision: { type: 'string', enum: ['evolve', 'new_version', 'reject'] } },
  required: ['decision'],
  additionalProperties: false,
} as const;

const etag = (revision: number): string => `"${revision}"`;

/** If-Match with the quotation marks revision, such as ETag returned by readings. Optional: when it comes, it is checked. */
function revisionFrom(header: unknown): number | undefined {
  if (header === undefined) return undefined;
  const match = typeof header === 'string' ? /^"([1-9][0-9]{0,9})"$/.exec(header) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

/** X-Content-SHA256: the hash that you send calculated (`<hex>` or `sha256:<hex>`). Optional; crooked format is 400. */
function checksumFrom(header: unknown): string | undefined {
  if (header === undefined) return undefined;
  const match = typeof header === 'string' ? /^(?:sha256:)?([a-fA-F0-9]{64})$/.exec(header) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'x-content-sha256', reason: 'invalid' }]);
  return match[1]!.toLowerCase();
}

const ingestion: ApiModule = {
  name: 'ingestion',
  register(app, context) {
    const tabular={database:registerDatabaseConnections(app,context),odata:registerODataConnections(app,context)};
    registerForeignCatalogs(app,context);
    const custom=registerCustomConnectors(app,context);
    const security = context.security;
    // Without security configured the authentication hook already responds 503 before any handler; the service is never used.
    const service: IngestionService | undefined = context.ingestion ?? (security?.catalog
      ? createIngestionService({
        catalog: security.catalog, runs: context.runs ?? createRunsService({ policy: security.policy }), policy: security.policy,
        ...(security.storage ? { gateway: security.storage.gateway } : {}),
      })
      : undefined);
    registerObjectStorageConnections(app, context, service);
    const need = (): IngestionService => {
      if (!service) throw new Refusal(503, 'dependency_unavailable');
      return service;
    };
    const trace = (request: FastifyRequest) => ({ requestId: request.id });

    // The bytes of the file arrive as Buffer, at the connector limit (one more byte is detected and rejected). Only this module accepts application/octet-stream.
    const maxBytes = service?.limits.maxFileBytes ?? 1_048_576;
    app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: maxBytes + 1 }, (_request, body, done) => done(null, body));

    void app.register(async scope => {
      scope.removeContentTypeParser('application/json');
      scope.addContentTypeParser('application/json',{parseAs:'buffer',bodyLimit:zerobusBodyLimit},(_request,body,done)=>done(null,body));
      scope.post<{Params:{table:string}}>('/zerobus/v1/tables/:table/insert',{
        onRequest:authenticate(context),bodyLimit:zerobusBodyLimit,
      },async (request,reply)=>{
        if (!Buffer.isBuffer(request.body)) throw new Refusal(400,'invalid_schema');
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const runtime = need().runtime;
        const raw=request.body;
        const batchId=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>
          reserveZerobus(runtime,session,identity,request.params.table,raw,trace(request))));
        const run=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>
          insertZerobus(runtime,session,identity,request.params.table,raw,key,trace(request),batchId)));
        return reply.code(200).header('location','/v1/runs/'+encodeURIComponent(run.id)).send({});
      });
    });

    app.post('/v1/connectors', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const spec = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().createConnector(session, identity, request.body, key, trace(request))));
      return reply.code(201).header('etag', etag(Number(spec.ref.version))).header('location', `/v1/connectors/${spec.ref.id}`).send(spec);
    });

    app.get<{ Querystring: { limit?: string; cursor?: string;archived?:'true'|'false' } }>('/v1/connectors', { onRequest: authenticate(context), schema: { querystring: {...listQuery,properties:{...listQuery.properties,archived:{type:'string',enum:['true','false']}}} } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listConnectors(session, identity, {archived:request.query.archived==='true',
        ...(request.query.limit !== undefined ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
      }, trace(request))));

    app.post<{Params:{id:string}}>('/v1/connectors/:id/lifecycle',{onRequest:authenticate(context),schema:{params:byId}},async(request,reply)=>{
      const key=assertIdempotencyKey(request.headers['idempotency-key']),revision=revisionFrom(request.headers['if-match']);if(revision===undefined)throw new Refusal(400,'invalid_schema');
      const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().setConnectorArchived(session,identity,request.params.id,request.body,revision,key,trace(request))));
      return reply.code(201).header('etag',etag(Number(value.ref.version))).send(value);
    });

    app.post<{Params:{id:string}}>('/v1/connectors/:id/start',{onRequest:authenticate(context),schema:{params:byId,body:{type:'object',additionalProperties:false,properties:{}}}},async(request,reply)=>{
      const key=assertIdempotencyKey(request.headers['idempotency-key']),expected=revisionFrom(request.headers['if-match']);
      if(expected===undefined)throw new Refusal(400,'invalid_schema');
      const started=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>isCustomPipeline(request.params.id)
        ?startCustomPipeline(need().runtime,custom,session,identity,request.params.id,expected,key,trace(request))
        :startTabularConnector(need().runtime,tabular,session,identity,request.params.id,expected,key,trace(request))));
      return reply.code(202).header('etag',etag(started.revision)).header('location',`/v1/runs/${started.ref.id}?kind=run`).send(started);
    });

    app.get<{ Params: { id: string } }>('/v1/connectors/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const { spec, revision } = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getConnector(session, identity, request.params.id, trace(request))));
      return reply.header('etag', etag(revision)).send(spec);
    });

    app.post<{ Querystring: { connector: string; name: string } }>('/v1/ingestions', {
      schema: { querystring: uploadQuery },
      // After authentication and before reading the body: declared size above limit is refused without receiving a byte.
      onRequest: [authenticate(context), async request => {
        const declared = Number(request.headers['content-length'] ?? 0);
        if (Number.isFinite(declared) && declared > maxBytes) throw new Refusal(422, 'quota_exceeded', [{ field: 'file.size', reason: 'invalid' }]);
      }],
    }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const announced = checksumFrom(request.headers['x-content-sha256']);
      const bytes = request.body;
      if (!Buffer.isBuffer(bytes)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'required' }]);
      // If COMMIT fails after the file goes to staging, the upload line does not exist and the object would be orphaned: deletes (only if the line does not exist).
      let staged: { tenantId: string; workspaceId: string; importId: string } | undefined;
      let receipt;
      try {
        ({ receipt } = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
          need().upload(session, identity, {
            connectorId: request.query.connector, fileName: request.query.name, bytes, key, ...(announced ? { expectedSha256: announced } : {}),
            onStaged: importId => { staged = { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, importId }; },
          }, trace(request)))));
      } catch (error) {
        if (staged && context.db) await need().discardOrphan(context.db, staged).catch(() => false);
        throw error;
      }
      return reply.code(202).header('etag', etag(receipt.revision)).header('location', `/v1/ingestions/${receipt.ref.id}`).send(receipt);
    });

    // Parted shipping (Add data › Create table). Each part fits in the gateway (512 KiB); the entire file goes up to the connector limit (`maxFileBytes`).
    app.post('/v1/ingestion-uploads', { onRequest: authenticate(context), bodyLimit: 4096 }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().createUpload(session, identity, request.body, key, trace(request))));
      return reply.code(201).header('etag', etag(value.revision)).header('location', `/v1/ingestion-uploads/${value.ref.id}`).send(value);
    });

    app.get<{ Params: { id: string } }>('/v1/ingestion-uploads/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getUpload(session, identity, request.params.id)));
      return reply.header('etag', etag(value.revision)).send(value);
    });

    app.put<{ Params: { id: string; offset: string } }>('/v1/ingestion-uploads/:id/chunks/:offset', {
      schema: { params: chunkParams }, bodyLimit: CHUNK_BYTES,
      // Part larger than 512 KiB is refused before reading the body.
      onRequest: [authenticate(context), async request => {
        const declared = Number(request.headers['content-length'] ?? 0);
        if (Number.isFinite(declared) && declared > CHUNK_BYTES) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      }],
    }, async (request, reply) => {
      const bytes = request.body;
      if (!Buffer.isBuffer(bytes)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'required' }]);
      const revision = revisionFrom(request.headers['if-match']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
        need().putChunk(session, identity, request.params.id, Number(request.params.offset), bytes, revision)));
      return reply.header('etag', etag(value.revision)).send(value);
    });

    app.post<{ Params: { id: string } }>('/v1/ingestion-uploads/:id/complete', { onRequest: authenticate(context), schema: { params: byId }, bodyLimit: 1024 }, async (request, reply) => {
      assertIdempotencyKey(request.headers['idempotency-key']);
      const revision = revisionFrom(request.headers['if-match']);
      // As in uploading at once: if COMMIT fails after the file goes to the upload staging, the orphan object is deleted.
      let staged: { tenantId: string; workspaceId: string; importId: string } | undefined;
      let receipt;
      try {
        ({ receipt } = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
          need().completeUpload(session, identity, request.params.id, revision, trace(request), importId => { staged = { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, importId }; }))));
      } catch (error) {
        if (staged && context.db) await need().discardOrphan(context.db, staged).catch(() => false);
        throw error;
      }
      return reply.code(202).header('etag', etag(receipt.revision)).header('location', `/v1/ingestions/${receipt.ref.id}`).send(receipt);
    });

    app.delete<{ Params: { id: string } }>('/v1/ingestion-uploads/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().abortUpload(session, identity, request.params.id)));
      return reply.code(204).send();
    });

    app.get<{ Querystring: { connector?: string; limit?: string; cursor?: string } }>('/v1/ingestions', { onRequest: authenticate(context), schema: { querystring: receiptListQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listReceipts(session, identity, {
        ...(request.query.connector !== undefined ? { connector: request.query.connector } : {}),
        ...(request.query.limit !== undefined ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
      }, trace(request))));

    app.get<{ Params: { id: string } }>('/v1/ingestions/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const receipt = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getReceipt(session, identity, request.params.id, trace(request))));
      return reply.header('etag', etag(receipt.revision)).send(receipt);
    });

    app.post<{ Params: { id: string }; Body: { decision: DriftDecision } }>('/v1/ingestions/:id/drift-decision', { onRequest: authenticate(context), schema: { params: byId, body: decisionBody } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const revision = revisionFrom(request.headers['if-match']);
      const receipt = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) =>
        need().decideDrift(session, identity, request.params.id, request.body.decision, key, revision, trace(request))));
      return reply.code(202).header('etag', etag(receipt.revision)).header('location', `/v1/ingestions/${receipt.ref.id}`).send(receipt);
    });
  },
};

export default ingestion;
