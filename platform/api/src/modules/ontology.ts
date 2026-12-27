// Ontology (DAT-41): object types and their versions, objects, authorized consultation and relationships.
// DAT-59: GET /v1/object-types, /v1/object-types/{id}, /v1/objects e /v1/objects/{id}/relations.
//   POST /v1/object-types (Idempotency-Key) creates the type with v1 POST
//   /v1/object-types/{id}/versions (Idempotency-Key and If-Match = current version number) GET
//   /v1/object-types/{id}/versions/{version} ETag = version number
//   DELETE /v1/object-types/{id} (If-Match = current version number) DAT-111: excludes type (ledger); 409 if action or link
//   uses it GET /v1/objects/{id} ETag = revision of the object
//   POST /v1/objects:query
//   GET /v1/relations/{id} ETag = revision of the relation
//   POST /v1/objects:graph and /v1/objects:geo module ontology-analysis (DAT-95)
// All route: token checked before body (401), Main mounted on server (nothing of body or Query chooses tenant, workspace, subject or
// roles) and policy decision audited in the same transaction. Denied and nonexistent by id respond equal (404). Political rejection is launched
// after the transaction commit, for the trail of denial to survive. There is no route that writes object: operational writing is of the shares.
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import type { OntologyContext, OntologyService } from '@datacube/ontology';
import { automationsWatchingType } from '@datacube/automate';
import { objectCommentThreads } from '@datacube/queries';
import type { TenantSession } from '@datacube/db';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;
const pageProperties = { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } } as const;
const pageSchema = { type: 'object', additionalProperties: false, properties: pageProperties } as const;
interface PageQuery { limit?: string; cursor?: string }
const pageRequest = (query: PageQuery) => ({ ...(query.limit === undefined ? {} : { limit: Number(query.limit) }), ...(query.cursor === undefined ? {} : { cursor: query.cursor }) });

/** DAT-248 (ONT-05): what outside the ontology guard ids of objects of type, asked each owner (proposals, comments, automations). */
const keyDependentsOf = (security: SecurityRuntime, session: TenantSession, workspaceId: string) => async (typeId: string) => [
  { what: 'action proposal', count: security.actions ? await security.actions.proposalsOnType(session, workspaceId, typeId) : 0 },
  { what: 'comment thread', count: await objectCommentThreads(session, workspaceId, typeId) },
  { what: 'automation', count: await automationsWatchingType(session, workspaceId, typeId) },
];

/** Absent ontology in configuration (or no database): closed failure, like the rest of protected routes. */
function ontologyOf(security: SecurityRuntime): OntologyService {
  if (!security.ontology) throw new Refusal(503, 'dependency_unavailable');
  return security.ontology;
}

const etag = (value: number): string => `"${value}"`;

/** If-Match with the number in quotation marks (`"3"`), such as ETag returned by readings. */
function numberFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

const versionOf = (ref: { version: string }): number => Number(ref.version.slice(1));

const ontology: ApiModule = {
  name: 'ontology',
  register(app, context) {
    app.get<{ Querystring: PageQuery & { q?: string; group?: string } }>('/v1/object-types', { onRequest: authenticate(context), schema: { querystring: { ...pageSchema, properties: { ...pageProperties, q: { type: 'string', maxLength: 256 }, group: idParam } } } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).listTypes(session, identity, { ...pageRequest(request.query), ...(request.query.q === undefined ? {} : { q: request.query.q }), ...(request.query.group === undefined ? {} : { group: request.query.group }) }, { requestId: request.id })));

    app.get<{ Querystring: PageQuery }>('/v1/object-type-groups', { onRequest: authenticate(context), schema: { querystring: pageSchema } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).listTypeGroups(session, identity, pageRequest(request.query))));

    app.get<{ Params: { id: string } }>('/v1/object-type-groups/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).getTypeGroup(session, identity, request.params.id))));

    app.post('/v1/object-type-groups', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).createTypeGroup(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('location', `/v1/object-type-groups/${created.ref.id}`).send(created);
    });

    app.get<{ Params: { id: string }; Querystring: PageQuery }>('/v1/object-types/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } }, querystring: pageSchema } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).getType(session, identity, request.params.id, pageRequest(request.query), { requestId: request.id }))));

    // DAT-111: If-Match type deletion; actions that use the type come from the stock owner (without the share service, none).
    app.delete<{ Params: { id: string } }>('/v1/object-types/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const expected = numberFrom(request.headers['if-match']);
      unwrap(await withIdentity(context, request, sessionRequirement, async ({ security, session, identity }) =>
        ontologyOf(security).deleteType(session, identity, request.params.id, expected,
          security.actions ? await security.actions.actionsUsingType(session, identity.principal.workspaceId, request.params.id) : [], { requestId: request.id })));
      return reply.code(204).send();
    });

    // DAT-248 (ONT-01, ONT-02): Health issues and Cleanup of Ontology Manager, calculated at each reading on the types that the person reads.
    app.get('/v1/ontology-health', { onRequest: authenticate(context) }, async (request, reply) =>
      reply.header('cache-control', 'no-store').send(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).ontologyHealth(session, identity, { requestId: request.id }))));
    app.get('/v1/ontology-cleanup', { onRequest: authenticate(context) }, async (request, reply) =>
      reply.header('cache-control', 'no-store').send(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).ontologyCleanup(session, identity, async typeId => security.actions ? security.actions.actionsUsingType(session, identity.principal.workspaceId, typeId) : [], { requestId: request.id }))));

    // DAT-248 (ONT-11): "Sync now" from Data sources tab. Do not create version: asks the projection worker for current snapshot of the sources.
    app.post<{ Params: { id: string } }>('/v1/object-types/:id/sync', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = numberFrom(request.headers['if-match']);
      const current = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).requestTypeSync(session, identity, request.params.id, expected, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(versionOf(current.ref))).send(current);
    });

    app.post<{Params:{id:string;property:string}}>('/v1/objects/:id/time-series/:property/query',{onRequest:authenticate(context),schema:{params:{type:'object',properties:{id:idParam,property:idParam}}}},async request =>
      unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontologyOf(security).queryTimeSeries(session,identity,request.params.id,request.params.property,request.body,{requestId:request.id}))));

    app.get<{ Querystring: PageQuery & { type: string; q?: string } }>('/v1/objects', { onRequest: authenticate(context), schema: { querystring: { type: 'object', required: ['type'], additionalProperties: false, properties: { ...pageProperties, type: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' }, q: { type: 'string', maxLength: 256 } } } } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).listObjects(session, identity, { ...pageRequest(request.query), type: request.query.type, ...(request.query.q === undefined ? {} : { q: request.query.q }) }, { requestId: request.id }))));

    app.get<{ Params: { id: string }; Querystring: PageQuery }>('/v1/objects/:id/relations', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } }, querystring: pageSchema } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).listRelations(session, identity, request.params.id, pageRequest(request.query), { requestId: request.id }))));

    app.post('/v1/object-types', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).createType(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(versionOf(created.ref))).header('location', `/v1/object-types/${created.ref.id}/versions/${created.ref.version}`).send(created);
    });

    app.get<{ Params: { id: string } }>('/v1/object-types/:id/writeback', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).getWritebackStatus(session, identity, request.params.id, { requestId: request.id }))));

    app.post<{ Params: { id: string } }>('/v1/object-types/:id/writeback', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = numberFrom(request.headers['if-match']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).configureWriteback(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(versionOf(created.ref))).header('location', `/v1/object-types/${created.ref.id}/versions/${created.ref.version}`).send(created);
    });

    app.post<{ Params: { id: string } }>('/v1/object-types/:id/versions', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const started = performance.now();
      const onTiming: NonNullable<OntologyContext['onTiming']> = (stage, durationMs) => {
        try { context.onOntologyTiming?.({ stage, durationMs, requestId: request.id }); }
        catch { /* logging does not interfere with publication or original error */ }
      };
      try {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = numberFrom(request.headers['if-match']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).createTypeVersion(session, identity, request.params.id, request.body, expected, key, { requestId: request.id, onTiming, keyDependents: keyDependentsOf(security, session, identity.principal.workspaceId) })));
      return reply.code(201).header('etag', etag(versionOf(created.ref))).header('location', `/v1/object-types/${created.ref.id}/versions/${created.ref.version}`).send(created);
      } finally {
        // Includes acquisition/identity and commit/limpeza of withIdentity; it is not the client network time.
        onTiming('version.request', performance.now() - started);
      }
    });

    app.get<{ Params: { id: string; version: string } }>('/v1/object-types/:id/versions/:version', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam, version: idParam } } } }, async (request, reply) => {
      const version = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).getTypeVersion(session, identity, request.params.id, request.params.version, { requestId: request.id })));
      return reply.header('etag', etag(versionOf(version.ref))).send(version);
    });

    app.get<{ Params: { id: string } }>('/v1/objects/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const record = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).getObject(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(record.object.revision)).send(record);
    });

    // Dois-pontos literal on the way: find-my-way asks for `::`.
    app.post('/v1/objects::query', { onRequest: authenticate(context) }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).queryObjects(session, identity, request.body, { requestId: request.id }))));

    app.get<{ Params: { id: string } }>('/v1/relations/:id', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const relation = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        ontologyOf(security).getRelation(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(relation.revision)).send(relation);
    });
  },
};

export default ontology;
