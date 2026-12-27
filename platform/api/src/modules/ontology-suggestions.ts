// Suggest ontology with Tess (owner Ontology): POST /v1/ontology-suggestions, GET /v1/ontology-suggestions/{id} (advance request), POST .../cancel.
// At the time of Tess, GET asks the template router for names outside the order transaction and saves the branch in a second transaction.
// The request is from the one who created it; another person receives 404. The result is a normal ontology branch (ontology-branches.ts routes).
import { Refusal } from '@datacube/contracts-ts';
import { modelRouterWithVault } from '@datacube/ai-router';
import type { ModelRouter, WithScope } from '@datacube/ai-router';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import type { FastifyRequest } from 'fastify';
import type { ApiContext, ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { IdentityScope } from '../auth.ts';
import { createSuggestionService } from '../ontology-suggest.ts';
import type { SuggestionService } from '../ontology-suggest.ts';
import { nameWithTess } from '../ontology-suggest-tess.ts';
import type { NamingOutcome } from '../ontology-suggest-tess.ts';

const params = { type: 'object', properties: { id: { type: 'string', pattern: '^sg-[a-f0-9]{12}$' } }, required: ['id'], additionalProperties: false } as const;
const services = new WeakMap<ApiContext, SuggestionService>();
function serviceOf(context: ApiContext, scope: IdentityScope): SuggestionService {
  const found = services.get(context);
  if (found) return found;
  const { catalog, ontology, policy } = scope.security;
  if (!catalog || !ontology) throw new Refusal(503, 'dependency_unavailable');
  const runs = context.runs ?? createRunsService({ policy });
  const queries = createQueriesService({ runs, catalog, policy });
  const service = createSuggestionService({ catalog, queries, runs, ontology });
  services.set(context, service);
  return service;
}
/** Refusal becomes value within the transaction (the recorded state is confirmed) and only then is released. */
async function act<T>(context: ApiContext, request: FastifyRequest, fn: (service: SuggestionService, scope: IdentityScope) => Promise<T>): Promise<T> {
  const result = await withIdentity(context, request, sessionRequirement, async scope => {
    try { return await fn(serviceOf(context, scope), scope); } catch (e) { if (e instanceof Refusal && e.status < 500) return e; throw e; }
  });
  if (result instanceof Refusal) throw result;
  return result as T;
}

/** The Tess router (the context of the tests); without safety or seat, the step follows without Tess. */
function routerOf(context: ApiContext): ModelRouter | null {
  if (context.models) return context.models;
  if (!context.security || !context.db) return null;
  return modelRouterWithVault({ policy: context.security.policy, db: context.db }, context.secrets);
}
const naming = (view: { state: string; steps: Array<{ key: string; state: string }> }) => view.state === 'running' && view.steps.some(s => s.key === 'name' && s.state === 'running');

const ontologySuggestions: ApiModule = {
  name: 'ontology-suggestions',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    const ctx = (request: FastifyRequest) => ({ requestId: request.id });
    app.post('/v1/ontology-suggestions', auth, async (request, reply) => {
      const created = await act(context, request, (svc, { session, identity }) => svc.start(session, identity, request.body, ctx(request)));
      return reply.code(201).header('location', `/v1/ontology-suggestions/${created.id}`).send(created);
    });
    app.get<{ Params: { id: string } }>('/v1/ontology-suggestions/:id', { ...auth, schema: { params } }, async request => {
      const id = request.params.id;
      const viewed = await act(context, request, (svc, { session, identity }) => svc.get(session, identity, id, ctx(request)));
      if (!naming(viewed)) return viewed;
      const input = await act(context, request, (svc, { session, identity }) => svc.namingInput(session, identity, id, ctx(request)));
      if (!input) return viewed;
      const router = routerOf(context);
      const scope: WithScope = fn => withIdentity(context, request, sessionRequirement, ({ session, identity }) => fn({ session, identity }));
      let named: NamingOutcome = { outcome: 'unavailable', naming: null };
      if (router) {
        try { named = await nameWithTess(router, scope, input, ctx(request)); }
        catch (error) { request.log.warn({ err: error, suggestion: id }, 'ontology suggestion: Tess naming failed'); }
      }
      return act(context, request, (svc, { session, identity }) => svc.finish(session, identity, id, named, ctx(request)));
    });
    app.post<{ Params: { id: string } }>('/v1/ontology-suggestions/:id/cancel', { ...auth, schema: { params } }, async request =>
      act(context, request, (svc, { session, identity }) => svc.cancel(session, identity, request.params.id)));
  },
};
export default ontologySuggestions;
