// Checkpoints (DAT-124): justification before seeing or exporting sensitive data. Session routes; refusal by privilege audit before error.
//   GET    /v1/checkpoints/rules                                  regras (admin)
//   POST   /v1/checkpoints/rules                                  { scopeKind, scopeId, action, promptType, reasons?, validityMinutes } (admin)
//   DELETE /v1/checkpoints/rules/{id}                             (admin)
//   GET /v1/checkpoints/requirements/{kind}/{id}?action= requirement and situation for those who could
//   already access POST /v1/checkpoints/justifications {kind, id, action, text?, reaction? } record justification
//   POST /v1/checkpoints/access {kind, id, action } exportar/baixar port: 200 with current justification, except
//   403 GET /v1/checkpoints/justifications record of justifications (admin)
import { createCheckpointsService, unwrap } from '@datacube/catalog';
import type { CheckpointsService } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const ref = { type: 'string', minLength: 1, maxLength: 400 } as const;
const params = (properties: object) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const asBody = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Refusal(400, 'invalid_schema'); return v as Record<string, unknown>; };

const checkpoints: ApiModule = {
  name: 'checkpoints',
  register(app, context) {
    let service: CheckpointsService | undefined;
    const need = (): CheckpointsService => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      return service ??= createCheckpointsService(security.policy);
    };
    const auth = { onRequest: authenticate(context) };
    const run = <T>(request: { id: string }, fn: (svc: CheckpointsService, scope: Parameters<Parameters<typeof withIdentity>[3]>[0], ctx: { requestId: string }) => Promise<T>) =>
      withIdentity(context, request as Parameters<typeof withIdentity>[1], sessionRequirement, scope => fn(need(), scope, { requestId: request.id }));

    app.get('/v1/checkpoints/rules', auth, async request => unwrap(await run(request, (svc, { session, identity }, ctx) => svc.listRules(session, identity, ctx))));
    app.post('/v1/checkpoints/rules', auth, async (request, reply) => {
      const b = asBody(request.body);
      return reply.code(201).send(unwrap(await run(request, (svc, { session, identity }, ctx) => svc.saveRule(session, identity, b, ctx))));
    });
    app.delete<{ Params: { id: string } }>('/v1/checkpoints/rules/:id', { ...auth, schema: { params: params({ id: ref }) } }, async (request, reply) => {
      unwrap(await run(request, (svc, { session, identity }, ctx) => svc.deleteRule(session, identity, request.params.id, ctx)));
      return reply.code(204).send();
    });
    app.get<{ Params: { kind: string; id: string }; Querystring: { action?: string } }>('/v1/checkpoints/requirements/:kind/:id', { ...auth, schema: { params: params({ kind: { type: 'string', enum: ['dataset', 'object-type'] }, id: ref }) } }, async request =>
      unwrap(await run(request, (svc, { session, identity }, ctx) => svc.requirement(session, identity, request.params.kind, request.params.id, request.query.action ?? 'view', ctx))));
    app.post('/v1/checkpoints/justifications', auth, async (request, reply) => {
      const b = asBody(request.body);
      return reply.code(201).send(unwrap(await run(request, (svc, { session, identity }, ctx) => svc.justify(session, identity, b, ctx))));
    });
    app.post('/v1/checkpoints/access', auth, async request => {
      const b = asBody(request.body);
      return unwrap(await run(request, (svc, { session, identity }, ctx) => svc.access(session, identity, b, ctx)));
    });
    app.get<{ Querystring: { kind?: string; id?: string; subject?: string; action?: string; limit?: string; cursor?: string } }>('/v1/checkpoints/justifications', auth, async request => {
      const q = request.query;
      const limit = q.limit === undefined ? 50 : Number(q.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
      return unwrap(await run(request, (svc, { session, identity }, ctx) => svc.listJustifications(session, identity, { ...q, limit }, ctx)));
    });
  },
};
export default checkpoints;
