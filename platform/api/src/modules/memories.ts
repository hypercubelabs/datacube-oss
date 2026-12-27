import { createMemoryService } from '@datacube/ai-memory';
import { conversationOriginAccess } from '@datacube/ai-tess';
import type { MemoryListRequest } from '@datacube/ai-memory';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { isValid, Refusal } from '@datacube/contracts-ts';
import type { ApiContext, ApiModule } from '../module.ts';
import { apiScopedContext, authenticate, withIdentity } from '../auth.ts';
const byId = { type: 'object', properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } }, required: ['id'], additionalProperties: false };
const acting = { scope: 'read', callerKind: 'any', allowDelegation: true } as const;
const revision = (header: unknown): number => {
    if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header))
        throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
    return Number(header.slice(1, -1));
};
const configured = (name: string): number | undefined => {
    const value = process.env[name];
    if (value === undefined) return undefined;
    if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) throw new RangeError(`Invalid ${name}`);
    return Number(value);
};
/** Installation memory service (one per API context); the approval box (DAT-136) uses the same to always decide for the owner. */
const shared = new WeakMap<object, ReturnType<typeof createMemoryService>>();
export function memoryServiceOf(context: ApiContext): ReturnType<typeof createMemoryService> | undefined {
    const security = context.security;
    if (!security) return undefined;
    let service = shared.get(context);
    if (!service) {
        service = createMemoryService({
            policy: security.policy, ontology: security.ontology, catalog: security.catalog,
            originAccess: conversationOriginAccess(security.policy),
            maxPersonal: configured('DATACUBE_MEMORY_MAX_PERSONAL'),
            maxShared: configured('DATACUBE_MEMORY_MAX_SHARED'),
            minimumConfidence: configured('DATACUBE_MEMORY_MINIMUM_CONFIDENCE'),
        });
        shared.set(context, service);
    }
    return service;
}
const memories: ApiModule = {
    name: 'memories',
    register(app, context) {
        const service = memoryServiceOf(context);
        const need = () => { if (!service)
            throw new Refusal(503, 'dependency_unavailable'); return service; };
        app.post('/v1/memories', { onRequest: authenticate(context) }, async (request, reply) => {
            const key = assertIdempotencyKey(request.headers['idempotency-key']);
            const result = unwrap(await withIdentity(context, request, acting, ({ session, identity }) => need().remember(session, identity, request.body, key, apiScopedContext(request))));
            return reply.code(201).header('etag', `"${result.ref.version.slice(1)}"`).header('location', `/v1/memories/${result.ref.id}`).send(result);
        });
        app.post('/v1/memories::recall', { onRequest: authenticate(context) }, async (request) => withIdentity(context, request, acting, ({ session, identity }) => need().recall(session, identity, request.body, apiScopedContext(request))));
        app.get<{
            Querystring: Omit<MemoryListRequest, 'limit'> & {
                limit?: string;
            };
        }>('/v1/memories', { onRequest: authenticate(context), schema: { querystring: { type: 'object', additionalProperties: false, properties: { scope: { type: 'string', enum: ['personal', 'project', 'workspace', 'object'] }, state: { type: 'string', enum: ['active', 'pending', 'superseded'] }, binding: { type: 'string', maxLength: 128 }, limit: { type: 'string', pattern: '^(?:[1-9][0-9]?|100)$' } } } } }, async (request) => withIdentity(context, request, acting, ({ session, identity }) => need().list(session, identity, { ...request.query, ...(request.query.limit ? { limit: Number(request.query.limit) } : { limit: 20 }) }, apiScopedContext(request))));
        app.get<{
            Params: {
                id: string;
            };
        }>('/v1/memories/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
            const result = unwrap(await withIdentity(context, request, acting, ({ session, identity }) => need().get(session, identity, request.params.id, apiScopedContext(request))));
            return reply.header('etag', `"${result.ref.version.slice(1)}"`).send(result);
        });
        app.get<{
            Params: {
                id: string;
            };
        }>('/v1/memories/:id/history', { onRequest: authenticate(context), schema: { params: byId } }, async (request) => unwrap(await withIdentity(context, request, acting, ({ session, identity }) => need().history(session, identity, request.params.id, apiScopedContext(request)))));
        for (const decision of ['approve', 'reject'] as const)
            app.post<{
                Params: {
                    id: string;
                };
            }>(`/v1/memories/:id/${decision}`, { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
                if (!isValid('MemoryDecisionRequest', request.body))
                    throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
                const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
                const result = unwrap(await withIdentity(context, request, acting, ({ session, identity }) => need()[decision](session, identity, request.params.id, expected, key, apiScopedContext(request), (request.body as { reason?: string }).reason)));
                return reply.code(201).header('etag', `"${result.ref.version.slice(1)}"`).send(result);
            });
        app.post<{
            Params: {
                id: string;
            };
        }>('/v1/memories/:id/forget', { onRequest: authenticate(context), schema: { params: byId } }, async (request) => {
            const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
            return unwrap(await withIdentity(context, request, acting, ({ session, identity }) => need().forget(session, identity, request.params.id, request.body, expected, key, apiScopedContext(request))));
        });
    },
};
export default memories;
