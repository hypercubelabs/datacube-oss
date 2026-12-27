import type { FastifyInstance, FastifyRequest } from 'fastify';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { createRunsService } from '@datacube/runs';
import { createDatabaseService } from '../../../ingestion/src/database-service.ts';
import { createDatabaseSchedules } from '../../../ingestion/src/database-schedules.ts';
import { destinationsFromEnv } from '../../../ingestion/src/database-egress.ts';
import { managedEgressFromEnv } from '../../../ingestion/src/managed-egress.ts';
import { VENDOR_DRIVERS, vendorDriverStatus } from '../../../ingestion/src/database-vendor-drivers.ts';
import type { DatabaseService } from '../../../ingestion/src/database-service.ts';
import type { ApiContext } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
const byId = { type: 'object', properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } }, required: ['id'], additionalProperties: false } as const;
const listQuery = { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false } as const;
const revision = (header: unknown) => { const match = typeof header === 'string' ? /^"([1-9][0-9]{0,9})"$/.exec(header) : null; if (!match)
    throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: header === undefined ? 'required' : 'invalid' }]); return Number(match[1]); };
const query = (q: {
    limit?: string;
    cursor?: string;
}) => ({ ...q, ...(q.limit !== undefined ? { limit: Number(q.limit) } : { limit: undefined }) });
const services = new WeakMap<ApiContext, DatabaseService | null>();
/** A context connection service of the API; the foreign catalog (and the federated query of the query module) uses the same. null without security/catalogue. */
export function databaseServiceOf(context: ApiContext): DatabaseService | null {
    if (services.has(context)) return services.get(context)!;
    const security = context.security;
    const service = security?.catalog ? createDatabaseService({ catalog: security.catalog, runs: context.runs ?? createRunsService({ policy: security.policy }), policy: security.policy, destinations: destinationsFromEnv(process.env), enabled: process.env.DATACUBE_DATABASE_CONNECTORS === 'on', ...(process.env.DATACUBE_DATABASE_VENDOR_DRIVERS ? { vendorDriversDir: process.env.DATACUBE_DATABASE_VENDOR_DRIVERS } : {}), testLoopback: managedEgressFromEnv(process.env).testLoopback, ...(context.secrets ? { secrets: context.secrets } : {}) }) : null;
    services.set(context, service);
    return service;
}
export function registerDatabaseConnections(app: FastifyInstance, context: ApiContext) {
    const service = databaseServiceOf(context);
    const need = () => { if (!service)
        throw new Refusal(503, 'dependency_unavailable'); return service; }, trace = (r: FastifyRequest) => ({ requestId: r.id });
    const schedules = service ? createDatabaseSchedules(service) : null;
    const needSchedules = () => { if (!schedules) throw new Refusal(503, 'dependency_unavailable'); return schedules; };
    if (schedules) (context.schedulables ??= []).push({ kind: 'database', tick: session => schedules.tick(session) });
    app.get<{Querystring:{limit?:string;cursor?:string}}>('/v1/database-schedules', {onRequest:authenticate(context),schema:{querystring:listQuery}}, req => withIdentity(context,req,sessionRequirement,({session,identity})=>needSchedules().list(session,identity,query(req.query),trace(req))));
    app.post('/v1/database-schedules', {onRequest:authenticate(context)}, async(req,reply)=>{
      const key=assertIdempotencyKey(req.headers['idempotency-key']);
      const body=unwrap(await withIdentity(context,req,sessionRequirement,({session,identity})=>needSchedules().create(session,identity,req.body,key,trace(req))));
      return reply.code(201).header('etag',`"${body.revision}"`).header('location',`/v1/database-schedules/${body.ref.id}`).send(body);
    });
    app.get<{Params:{id:string}}>('/v1/database-schedules/:id',{onRequest:authenticate(context),schema:{params:byId}},async(req,reply)=>{
      const body=unwrap(await withIdentity(context,req,sessionRequirement,({session,identity})=>needSchedules().get(session,identity,req.params.id,trace(req))));
      return reply.header('etag',`"${body.revision}"`).send(body);
    });
    for(const [action,state] of [['pause','paused'],['resume','active']] as const) app.post<{Params:{id:string}}>(`/v1/database-schedules/:id/${action}`,{onRequest:authenticate(context),schema:{params:byId,body:{type:'object',additionalProperties:false,properties:{}}}},async(req,reply)=>{
      const key=assertIdempotencyKey(req.headers['idempotency-key']),rev=revision(req.headers['if-match']);
      const body=unwrap(await withIdentity(context,req,sessionRequirement,({session,identity})=>needSchedules().setState(session,identity,req.params.id,state,rev,key,trace(req))));
      return reply.header('etag',`"${body.revision}"`).send(body);
    });
    // Drivers that Hypercube does not redistribute (Teradata): the font card shows whether the administrator has already installed and, if not, the motive. Only state, no path or secret.
    app.get('/v1/database-drivers', { onRequest: authenticate(context) }, req => withIdentity(context, req, sessionRequirement, async () => ({ items: VENDOR_DRIVERS.map(driver => vendorDriverStatus(process.env.DATACUBE_DATABASE_VENDOR_DRIVERS, driver)) })));
    app.post('/v1/database-connections', { onRequest: authenticate(context) }, async (req, reply) => { const key = assertIdempotencyKey(req.headers['idempotency-key']); const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().create(session, identity, req.body, key, trace(req)))); return reply.code(201).header('etag', `"${body.revision}"`).header('location', `/v1/database-connections/${body.ref.id}`).send(body); });
    // Editing access data (host, port, database, user, name); optional password. Same creation destination rule.
    app.patch<{ Params: { id: string } }>('/v1/database-connections/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => { const key = assertIdempotencyKey(req.headers['idempotency-key']), rev = revision(req.headers['if-match']); const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().update(session, identity, req.params.id, req.body, rev, key, trace(req)))); return reply.header('etag', `"${body.revision}"`).send(body); });
    // Password change (DAT-55): text is only valid in this body; the server records it in the vault and returns the connection with the new reference (never password).
    app.put<{ Params: { id: string } }>('/v1/database-connections/:id/password', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => { const key = assertIdempotencyKey(req.headers['idempotency-key']), rev = revision(req.headers['if-match']); const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().changePassword(session, identity, req.params.id, req.body, rev, key, trace(req)))); return reply.header('etag', `"${body.revision}"`).send(body); });
    app.get<{
        Querystring: {
            limit?: string;
            cursor?: string;
        };
    }>('/v1/database-connections', { onRequest: authenticate(context), schema: { querystring: listQuery } }, req => withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().list(session, identity, query(req.query), trace(req))));
    app.get<{
        Params: {
            id: string;
        };
    }>('/v1/database-connections/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => { const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().get(session, identity, req.params.id, trace(req)))); return reply.header('etag', `"${body.revision}"`).send(body); });
    for (const kind of ['test', 'ingestions'] as const)
        app.post<{
            Params: {
                id: string;
            };
        }>(`/v1/database-connections/:id/${kind}`, { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => { const key = assertIdempotencyKey(req.headers['idempotency-key']), rev = revision(req.headers['if-match']); const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().submit(session, identity, req.params.id, kind === 'test' ? 'test' : 'ingestion', req.body, key, rev, trace(req)))); return reply.code(202).header('etag', `"${body.revision}"`).header('location', `/v1/database-ingestions/${body.ref.id}`).send(body); });
    for (const kind of ['schemas', 'tables'])
        app.get<{
            Params: {
                id: string;
            };
            Querystring: {
                schema?: string;
                limit?: string;
                cursor?: string;
            };
        }>(`/v1/database-connections/:id/${kind}`, { onRequest: authenticate(context), schema: { params: byId, querystring: kind === 'tables' ? { ...listQuery, properties: { ...listQuery.properties, schema: { type: 'string', minLength: 1, maxLength: 128 } }, required: ['schema'] } : listQuery } }, async (req) => unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().schemas(session, identity, req.params.id, { ...query(req.query), ...(kind === 'tables' ? { schema: req.query.schema! } : {}) }, trace(req)))));
    app.get<{
        Params: {
            id: string;
        };
    }>('/v1/database-ingestions/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (req, reply) => { const body = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().getOperation(session, identity, req.params.id, trace(req)))); return reply.header('etag', `"${body.revision}"`).send(body); });
    return service;
}
