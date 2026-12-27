// Functions on ontology (DAT-120): TypeScript or Python code with immutable published versions, reading objects and links as you call.
//   POST /v1/ontology-functions (Idempotency-Key) creates a Function without a
//   version. GET /v1/ontology-functions lists those visible to the caller. GET
//   /v1/ontology-functions/{id} ETag = revision
//   POST /v1/ontology-functions/{id}/versions (Idempotency-Key and If-Match) publishes the version (no increasing, immutable) GET
//   /v1/ontology-functions/{id}/versions[/{version}]
//   POST /v1/ontology-functions/{id}/executions (Idempotency-Key and If-Match), 202 draft test or call of published version GET
//   /v1/ontology-function-executions/{id} ETag = execution review; only those who asked to see it
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { createRunsService } from '@datacube/runs';
import { createFunctionsService } from '@datacube/functions';
import type { FunctionsService } from '@datacube/functions';
import { revisionFrom } from '@datacube/notebooks';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const idParam = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } as const;
const versionParam = { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$' } as const;
const etag = (revision: number) => `"${revision}"`;
const functionRequirement={...sessionRequirement,allowDelegation:true};
const ontologyFunctions: ApiModule = {
  name: 'ontology-functions',
  register(app, context) {
    let service: FunctionsService | undefined;
    const need = () => {
      const security = context.security;
      if (!security?.ontology) throw new Refusal(503, 'dependency_unavailable');
      service ??= createFunctionsService({ runs: context.runs ?? createRunsService({ policy: security.policy }), ontology: security.ontology, policy: security.policy });
      return service;
    };
    const routeOptions = (parameters: Record<string, object>) => ({ onRequest: authenticate(context), schema: { params: { type: 'object', properties: parameters, required: Object.keys(parameters), additionalProperties: false }, querystring: { type: 'object', additionalProperties: false } } });
    app.post('/v1/ontology-functions', { onRequest: authenticate(context), schema: { querystring: { type: 'object', additionalProperties: false } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().create(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(doc.revision)).header('location', `/v1/ontology-functions/${doc.id}`).send(doc);
    });
    app.get('/v1/ontology-functions', { onRequest: authenticate(context), schema: { querystring: { type: 'object', additionalProperties: false } } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, { requestId: request.id }))));
    app.get<{ Params: { id: string } }>('/v1/ontology-functions/:id', routeOptions({ id: idParam }), async (request, reply) => {
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(doc.revision)).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/ontology-functions/:id/draft', routeOptions({ id: idParam }), async (request, reply) => {
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().draft(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(doc.revision)).send(doc);
    });
    app.put<{ Params: { id: string } }>('/v1/ontology-functions/:id/draft', { ...routeOptions({ id: idParam }), bodyLimit: 600000 }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().saveDraft(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', etag(doc.revision)).send(doc);
    });
    app.patch<{ Params: { id: string } }>('/v1/ontology-functions/:id', routeOptions({ id: idParam }), async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().lifecycle(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', etag(doc.revision)).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/ontology-functions/:id/insights', routeOptions({ id: idParam }), async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().insights(session, identity, request.params.id, { requestId: request.id }))));
    app.post<{ Params: { id: string } }>('/v1/ontology-functions/:id/versions', { ...routeOptions({ id: idParam }), bodyLimit: 600000 }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().publish(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.code(201).header('location', `/v1/ontology-functions/${request.params.id}/versions/${doc.version}`).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/ontology-functions/:id/versions', routeOptions({ id: idParam }), async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().versions(session, identity, request.params.id, { requestId: request.id }))));
    app.get<{ Params: { id: string; version: string } }>('/v1/ontology-functions/:id/versions/:version', routeOptions({ id: idParam, version: versionParam }), async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().version(session, identity, request.params.id, request.params.version, { requestId: request.id }))));
    app.post<{ Params: { id: string } }>('/v1/ontology-functions/:id/executions', { ...routeOptions({ id: idParam }), bodyLimit: 600000 }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const execution = unwrap(await withIdentity(context, request, functionRequirement, ({ session, identity }) => need().execute(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.code(202).header('etag', etag(execution.revision)).header('location', `/v1/ontology-function-executions/${execution.id}`).send(execution);
    });
    app.get<{ Params: { id: string } }>('/v1/ontology-function-executions/:id', routeOptions({ id: idParam }), async (request, reply) => {
      const execution = unwrap(await withIdentity(context, request, functionRequirement, ({ session, identity }) => need().execution(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', etag(execution.revision)).send(execution);
    });
  },
};
export default ontologyFunctions;
