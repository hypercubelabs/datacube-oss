// Markings (DAT-117): Mandatory controls that follow the lineage. Session routes; refusal by privilege audit before error.
//   GET /v1/markings categories and markings visible to the user (members only to whom it
//   administers) POST /v1/marking-categories {name, description? } (admin)
//   POST /v1/markings { categoryId, name, description? }
//   (admin). DELETE /v1/markings/{id} only if unused (admin).
//   PUT /v1/markings/{id}/members {principalKind, principalId, role } (manager or admin) DELETE
//   /v1/markings/{id}/members/{kind}/{principalId}/{roll}
//   GET /v1/markings/resources/{kind}/{id} effective markings (dataset or object-type)
//   PUT /v1/markings/resources/dataset/{id}/{markingId} applies (applier + writing) POST
//   /v1/markings/resources/dataset/{id}/{markingId}/remove { Reason } removes (removal + writing), audited
import { createMarkingsService, unwrap } from '@datacube/catalog';
import type { MarkingsService } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } as const;
const ref = { type: 'string', minLength: 1, maxLength: 400 } as const;
const params = (properties: object) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const asBody = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Refusal(400, 'invalid_schema'); return v as Record<string, unknown>; };

const markings: ApiModule = {
  name: 'markings',
  register(app, context) {
    let service: MarkingsService | undefined;
    const need = (): MarkingsService => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      return service ??= createMarkingsService(security.policy);
    };
    const auth = { onRequest: authenticate(context) };
    const run = <T>(request: { id: string }, fn: (svc: MarkingsService, scope: Parameters<Parameters<typeof withIdentity>[3]>[0], ctx: { requestId: string }) => Promise<T>) => (req: Parameters<typeof withIdentity>[1]) =>
      withIdentity(context, req, sessionRequirement, scope => fn(need(), scope, { requestId: request.id }));

    app.get('/v1/markings', auth, async request => unwrap(await run(request, (svc, { session, identity }, ctx) => svc.list(session, identity, ctx))(request)));
    app.post('/v1/marking-categories', auth, async (request, reply) => {
      const b = asBody(request.body);
      return reply.code(201).send(unwrap(await run(request, (svc, { session, identity }, ctx) => svc.createCategory(session, identity, b as never, ctx))(request)));
    });
    app.post('/v1/markings', auth, async (request, reply) => {
      const b = asBody(request.body);
      return reply.code(201).send(unwrap(await run(request, (svc, { session, identity }, ctx) => svc.createMarking(session, identity, b as never, ctx))(request)));
    });
    app.delete<{ Params: { id: string } }>('/v1/marking-categories/:id', { ...auth, schema: { params: params({ id }) } }, async (request,reply) => {
      unwrap(await run(request, (svc, { session, identity }, ctx) => svc.deleteCategory(session, identity, request.params.id, ctx))(request));
      return reply.code(204).send();
    });
    app.delete<{ Params: { id: string } }>('/v1/markings/:id', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      unwrap(await run(request, (svc, { session, identity }, ctx) => svc.deleteMarking(session, identity, request.params.id, ctx))(request));
      return reply.code(204).send();
    });
    app.put<{ Params: { id: string } }>('/v1/markings/:id/members', { ...auth, schema: { params: params({ id }) } }, async request => {
      const b = asBody(request.body);
      return unwrap(await run(request, (svc, { session, identity }, ctx) => svc.setMember(session, identity, request.params.id, b as never, true, ctx))(request));
    });
    app.delete<{ Params: { id: string; kind: string; principalId: string; role: string } }>('/v1/markings/:id/members/:kind/:principalId/:role', { ...auth, schema: { params: params({ id, kind: { type: 'string' }, principalId: ref, role: { type: 'string' } }) } }, async (request, reply) => {
      unwrap(await run(request, (svc, { session, identity }, ctx) => svc.setMember(session, identity, request.params.id, { principalKind: request.params.kind, principalId: request.params.principalId, role: request.params.role }, false, ctx))(request));
      return reply.code(204).send();
    });
    app.get<{ Params: { kind: string; id: string } }>('/v1/markings/resources/:kind/:id', { ...auth, schema: { params: params({ kind: { type: 'string', enum: ['dataset', 'object-type'] }, id: ref }) } }, async request =>
      unwrap(await run(request, (svc, { session, identity }, ctx) => svc.ofResource(session, identity, request.params.kind as 'dataset' | 'object-type', request.params.id, ctx))(request)));
    app.put<{ Params: { id: string; markingId: string } }>('/v1/markings/resources/dataset/:id/:markingId', { ...auth, schema: { params: params({ id: ref, markingId: id }) } }, async request =>
      unwrap(await run(request, (svc, { session, identity }, ctx) => svc.apply(session, identity, request.params.id, request.params.markingId, ctx))(request)));
    app.post<{ Params: { id: string; markingId: string } }>('/v1/markings/resources/dataset/:id/:markingId/remove', { ...auth, schema: { params: params({ id: ref, markingId: id }) } }, async (request, reply) => {
      const b = asBody(request.body);
      return reply.code(201).send(unwrap(await run(request, (svc, { session, identity }, ctx) => svc.remove(session, identity, request.params.id, request.params.markingId, b.reason, ctx))(request)));
    });
  },
};
export default markings;
