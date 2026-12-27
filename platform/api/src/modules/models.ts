// Models, providers and routing (DAT-43, A10):
//   POST /v1/providers (Idempotency-Key) creates the provider in revision 1; the key enters by `apiKey` and never returns POST
//   /v1/providers/{id}/revisions (Idempotency-Key and If-Match = current revision)
//   POST /v1/providers/{id}/test connection test: a minimum call by router; returns ok, latency and a fixed (keyless, no template
//   text) GET /v1/providers/{id} ETag = revision
//   POST /v1/models and /v1/models/{id}/versions and GET /v1/models/{id} ETag = version number POST
//   /v1/routing-policies and /v1/routing-policies/{id}/versions and GET /v1/routing-policies/{id}
//   POST /v1/routing-decisions the decision that the rules would now make, without calling model (admin simulation) GET
//   /v1/model-invocations/{id} the author reads yours; reading the other requires the `read-any` rule
// The only route you call model here is the provider's connection test (a minimum call); the actual invocation is Tess, in process.
// All route: token checked before body (401), Main mounted on server (nothing of body or Query chooses tenant, workspace, subject
// or roles) and policy decision audited in the same transaction. Denied and nonexistent by id respond equal (404). The refusal by
// policy leaves after commit, for the trail of denial to survive. `automatic` mode, decision makers and `decider` answer 422
// `capability_unsupported` (field and motive in Problem) while Jev, OpenAI Decisions and automatics are off.
import {workspaceOption} from '@datacube/settings';
import type { FastifyRequest } from 'fastify';
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { RouteRefusal, createModelRouter, invocationEtag, refusalOf } from '@datacube/ai-router';
import {logicFor} from '../logic-runtime.ts';
import type { ModelRouter, WithScope } from '@datacube/ai-router';
import type { ApiModule } from '../module.ts';
import { apiScopedContext, authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { tessFor } from '../tess-runtime.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;
const byId = { type: 'object', properties: { id: idParam }, required: ['id'], additionalProperties: false } as const;
const etag = (value: number): string => `"${value}"`;

/** If-Match with the number in quotation marks (`"3"`), such as ETag returned by readings. */
function numberFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

const versionOf = (ref: { version: string }): number => Number(ref.version.slice(1));

const models: ApiModule = {
  name: 'models',
  register(app, context) {
    // Without security or no database the authentication hook already responds 503 before any handler; the service is never used.
    const service: ModelRouter | undefined = context.models ?? (context.security && context.db ? createModelRouter({ policy: context.security.policy, db: context.db }) : undefined);
    const need = (): ModelRouter => {
      if (!service) throw new Refusal(503, 'dependency_unavailable');
      return service;
    };
    const ctx = apiScopedContext;
    /** Identity is reconfirmed to each call: revoked, the next reading already denies. */
    const authFor = (request: FastifyRequest): WithScope => fn => withIdentity(context, request, sessionRequirement, ({ session, identity }) => fn({ session, identity }));
    const refuse = async <T>(promise: Promise<T>): Promise<T> => {
      try {
        return await promise;
      } catch (error) {
        throw error instanceof RouteRefusal ? refusalOf(error) : error;
      }
    };

    // --- provedores ---
    app.post('/v1/providers', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().createProvider(session, identity, request.body, key, ctx(request))));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/providers/${created.ref.id}`).send(created);
    });
    app.post<{ Params: { id: string } }>('/v1/providers/:id/revisions', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = numberFrom(request.headers['if-match']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().reviseProvider(session, identity, request.params.id, request.body, expected, key, ctx(request))));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/providers/${created.ref.id}`).send(created);
    });
    app.get<{ Params: { id: string } }>('/v1/providers/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const provider = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getProvider(session, identity, request.params.id, ctx(request))));
      return reply.header('etag', etag(provider.revision)).send(provider);
    });

    // Connection test (Settings > Workspace admin > Advanced > Tess): a minimum call by the router, with the policy informed, to check key,
    // destination and model. Answer 200 whenever the test has run; `ok:false` only brings a fixed reason (never provider text nor key).
    // Those who do not read the provider receive 404, as in reading; the budget is a call of few tokens.
    app.post<{ Params: { id: string } }>('/v1/providers/:id/test', { onRequest: authenticate(context), schema: { params: byId } }, async request => {
      const body = request.body as { policy?: unknown } | null;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'policy' || typeof body.policy !== 'string' || !new RegExp(identifier).test(body.policy)) {
        throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      }
      const policy = body.policy;
      const provider = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getProvider(session, identity, request.params.id, ctx(request))));
      const outcome = (ok: boolean, reason: string | null, latencyMillis: number | null = null) => ({ ok, provider: provider.ref, latencyMillis, reason });
      if (!provider.allowed) return outcome(false, 'disabled');
      if (provider.kind === 'hosted' && !provider.credential) return outcome(false, 'no_key');
      // Policy must choose a DESTE provider model; otherwise the test would prove another way.
      try {
        const decision = await need().decide(authFor(request), { policy, mode: 'ask', classification: 'public', inputTokens: 64, outputTokens: 32, hasContext: false }, ctx(request));
        const model = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getModel(session, identity, decision.selected.id, ctx(request))));
        if (model.provider.id !== provider.ref.id) return outcome(false, 'not_in_use');
      } catch (error) {
        if (error instanceof RouteRefusal) return outcome(false, error.code === 'no_allowed_candidate' ? 'not_in_use' : 'denied');
        throw error;
      }
      const base = { tenantId: provider.ref.tenantId, workspaceId: provider.ref.workspaceId, version: 'v1' };
      const started = Date.now();
      try {
        await need().invoke(authFor(request), {
          policy, mode: 'ask', classification: 'public', hasContext: false, maxOutputTokens: 32,
          messages: [{ role: 'system', content: 'Connection test. Reply with the single word OK.' }, { role: 'user', content: 'ping' }],
          agent: { ...base, kind: 'agent', id: 'provider-test' }, conversation: { ...base, kind: 'conversation', id: `provider-test-${request.id}`.slice(0, 128) }, promptTemplate: { ...base, kind: 'agent', id: 'provider-test' },
          sources: [], memoryIds: [],
          budget: { cpuMillis: 1000, memoryBytes: 1048576, timeoutSeconds: 20, inputBytes: 4096, outputBytes: 4096, egressHosts: [new URL(provider.endpoint).hostname], maxCalls: 1 },
        }, ctx(request));
        return outcome(true, null, Date.now() - started);
      } catch (error) {
        if (!(error instanceof RouteRefusal)) throw error;
        const reason = error.code === 'secret_unavailable' ? 'no_key' : error.code === 'destination_denied' || error.code === 'adapter_unavailable' ? 'blocked' : error.code === 'attempts_exhausted' ? 'provider_error' : 'denied';
        return outcome(false, reason, Date.now() - started);
      }
    });

    // --- models ---
    app.post('/v1/models', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().createModel(session, identity, request.body, key, ctx(request))));
      return reply.code(201).header('etag', etag(versionOf(created.ref))).header('location', `/v1/models/${created.ref.id}`).send(created);
    });
    app.post<{ Params: { id: string } }>('/v1/models/:id/versions', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = numberFrom(request.headers['if-match']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().reviseModel(session, identity, request.params.id, request.body, expected, key, ctx(request))));
      return reply.code(201).header('etag', etag(versionOf(created.ref))).header('location', `/v1/models/${created.ref.id}`).send(created);
    });
    app.get<{ Params: { id: string } }>('/v1/models/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const model = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getModel(session, identity, request.params.id, ctx(request))));
      return reply.header('etag', etag(versionOf(model.ref))).send(model);
    });

    // --- routing policies ---
    app.post('/v1/routing-policies', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().createRoutingPolicy(session, identity, request.body, key, ctx(request))));
      return reply.code(201).header('etag', etag(versionOf(created.ref))).header('location', `/v1/routing-policies/${created.ref.id}`).send(created);
    });
    app.post<{ Params: { id: string } }>('/v1/routing-policies/:id/versions', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = numberFrom(request.headers['if-match']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().reviseRoutingPolicy(session, identity, request.params.id, request.body, expected, key, ctx(request))));
      return reply.code(201).header('etag', etag(versionOf(created.ref))).header('location', `/v1/routing-policies/${created.ref.id}`).send(created);
    });
    app.get<{ Params: { id: string } }>('/v1/routing-policies/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const policy = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getRoutingPolicy(session, identity, request.params.id, ctx(request))));
      return reply.header('etag', etag(versionOf(policy.ref))).send(policy);
    });

    // --- decision and reading of the invocation ---
    app.post('/v1/routing-decisions', { onRequest: authenticate(context) }, async request =>
      refuse(need().decide(fn=>authFor(request)(async scope=>{
        if((request.body as {policy?:unknown}|null)?.policy==='serving'&&await workspaceOption(scope.session,scope.identity.principal.workspaceId,'enforceUnityGateway'))throw new Refusal(403,'forbidden');
        return fn(scope);
      }), request.body, ctx(request))));
    app.get<{ Params: { id: string } }>('/v1/model-invocations/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const invocation = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getInvocation(session, identity, request.params.id, ctx(request))));
      const visible = invocation.conversation.kind === 'logic-run'
        ? await logicFor(context).validateModelInvocation(authFor(request),invocation,ctx(request))
        : await tessFor(context).validateModelInvocation(authFor(request),invocation,ctx(request));
      return reply.header('etag', invocationEtag(visible)).send(visible);
    });
  },
};

export default models;
