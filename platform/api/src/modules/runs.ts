// Execution (DAT-34, A06): /v1/runs* (includes list GET /v1/runs?status&limit&cursor, DAT-55), /v1/engines/{id}/capabilities, /v1/compute-pools/{id} for user and
// /v1/internal/engines/{id}/submit, /v1/internal/runs/{id}/heartbeat, /v1/internal/runs/{id}/commit for service account only
// (common user receives 403, as in /v1/internal/policy/check). Order: authentication (401) -> chamador/escopo (403) ->
// headers and body (400) -> operation. Tenant, workspace, subject and roles come from Main mounted on the server.
// The domain rule is in @datacube/runs; here there is only HTTP: headers, ETag, Location, status and Problem Details.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { idPattern } from '@datacube/db';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { CancelRequest, ExecutionRequest, ExecutionSpec, Lease, Run, SnapshotCommit, RunListingItem } from '@datacube/contracts-ts';
import { Denied } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { createQueriesService, editorStatementPrefix, isInternalQuery } from '@datacube/queries';
import type { QueriesService } from '@datacube/queries';
import { attemptEtag, createRunsService, etag, idempotencyKeyPattern, runDescription } from '@datacube/runs';
import type { ComputeAction, Outcome, RunListingSource, RunsService } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
import { listRunActivities, resolveRunActivity } from '../run-listing.ts';
import type { RunFilters } from '../run-listing.ts';
import { authenticate, internalRequirement, sessionRequirement, withIdentity } from '../auth.ts';

const idSchema = { type: 'string', pattern: idPattern.source } as const;
const byId = { type: 'object', properties: { id: idSchema }, required: ['id'], additionalProperties: false } as const;
const computeListQuery = {
  type: 'object', properties: {
    limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 },
  }, additionalProperties: false,
} as const;
const computePage = (query: { limit?: string; cursor?: string }) => ({
  ...(query.limit !== undefined ? { limit: Number(query.limit) } : {}), ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
});
const runListQuery = {
  type: 'object',
  properties: {
    limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 },
    status: { type: 'string', enum: ['accepted', 'queued', 'preparing', 'running', 'committing', 'succeeded', 'succeeded_with_failures', 'skipped', 'timed_out', 'cancel_requested', 'failed', 'canceled', 'expired'] },
    name:{type:'string',maxLength:4096},runAs:{type:'string',maxLength:256},type:{type:'string',enum:['all','job','pipeline']},pipelineType:{type:'string',enum:['etl','ingestion','mv_st','database_table_sync']},errorCode:{type:'string',maxLength:128},runId:{type:'string',maxLength:128},from:{type:'string',format:'date-time'},to:{type:'string',format:'date-time'},
  },
  additionalProperties: false,
} as const;
const byRunAttempt = { type: 'object', properties: { id: idSchema, attemptId: idSchema }, required: ['id', 'attemptId'], additionalProperties: false } as const;
const runKindQuery={type:'object',properties:{kind:{type:'string',enum:['run','job-run','pipeline-execution','declarative-update']}},additionalProperties:false};

const invalid = (field: string, reason: 'required' | 'invalid' = 'invalid'): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason }]);

/** Idempotency-Key: 1 to 128 printable ASCII characters. Required in client writings. */
function idempotencyKey(request: FastifyRequest, required: boolean): string | undefined {
  const raw = request.headers['idempotency-key'];
  if (raw === undefined) {
    if (required) throw invalid('header.idempotency-key', 'required');
    return undefined;
  }
  if (typeof raw !== 'string' || !idempotencyKeyPattern.test(raw)) throw invalid('header.idempotency-key');
  return raw;
}

/** If-Match uses the strong ETag `"<revision>"` defined by the contract. */
function ifMatch(request: FastifyRequest, required: boolean): number | undefined {
  const raw = request.headers['if-match'];
  if (raw === undefined) {
    if (required) throw invalid('header.if-match', 'required');
    return undefined;
  }
  const match = typeof raw === 'string' ? /^"([0-9]{1,10})"$/.exec(raw) : null;
  const revision = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(revision) || revision < 1 || revision > 2_147_483_647) throw invalid('header.if-match');
  return revision;
}

/** Refuse returned by domain (audit already confirmed) rises as Refusal only here, after the end of transaction. */
function unwrap<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw outcome.refusal;
  return outcome.value;
}

const runs: ApiModule = {
  name: 'runs',
  register(app, context) {
    // Without security configured the authentication hook already responds 503 before any handler; the service is never used.
    const service: RunsService | undefined = context.runs ?? (context.security ? createRunsService({ policy: context.security.policy }) : undefined);
    const need = (): RunsService => {
      if (!service) throw new Refusal(503, 'dependency_unavailable');
      return service;
    };
    const trace = (request: FastifyRequest) => ({ requestId: request.id });
    const sources=()=>[described(need().listingSource),...context.runListingSources??[]];
    // M3 (DAT-248) navigation: Physical execution opened by Runs screen (or by Recents) tells what it ran and who asked, such as job and pipeline.
    // The name comes out only with the current file reading (consult, notebook...); the SQL Editor excerpt takes the source query, only for those who have turned it.
    let queries: QueriesService | undefined;
    const describeRun=async(session:TenantSession,identity:ResolvedIdentity,run:Run,requestId:string):Promise<Run>=>{
      const found=await runDescription(session,identity.principal.workspaceId,run.ref.id);
      if(!found)return run;
      const definition=found.definition,catalog=context.security?.catalog;
      let assetId:string|null=catalog?definition?.id??null:null;
      if(catalog&&assetId&&definition!.kind==='query'&&assetId.startsWith(editorStatementPrefix)){
        queries??=createQueriesService({runs:need(),catalog,policy:context.security!.policy});
        assetId=(await queries.statementOrigin(session,identity,assetId,{requestId}))?.id??null;
      }else if(assetId&&isInternalQuery(assetId))assetId=null;
      const asset=catalog&&assetId?await catalog.getAsset(session,identity,assetId,{requestId}):null;
      const name=asset&&!(asset instanceof Denied)&&asset.kind===definition!.kind?asset.name:null;
      return {...run,name,...(definition?.kind?{definitionKind:definition.kind}:{}),runAs:found.subjectId};
    };
    // The list and GET per id return the same object (RunPage): the description enters the physical source after the run has been read.
    const described=(source:RunListingSource):RunListingSource=>({...source,
      get:async(session,identity,id,c)=>{const item=await source.get(session,identity,id,c);return item?describeRun(session,identity,item as Run,c.requestId):item;},
      scan:async(session,identity,position,window,limit,c)=>(await source.scan(session,identity,position,window,limit,c)).map(candidate=>({...candidate,read:async()=>{const item=await candidate.read();return item?describeRun(session,identity,item as Run,c.requestId):item;}})),
    });
    const ok = (reply: FastifyReply, status: number, tag: string, location?: string): FastifyReply => {
      reply.code(status).header('ETag', tag);
      return location ? reply.header('Location', location) : reply;
    };

    // --- cliente ---

    app.post('/v1/runs', { onRequest: authenticate(context) }, async (request, reply) => {
      const outcome = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
        const key = idempotencyKey(request, true)!;
        if (!isValid('ExecutionRequest', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
        // Direct call: notebook and file are interactive load, the other settings are automated; SQL query runs in warehouse.
        const execution = request.body as ExecutionRequest, kind = execution.definition.kind;
        if (kind !== 'query') await need().requireServerless(session, identity, kind === 'notebook' || kind === 'file' ? 'interactive' : 'automated', trace(request));
        return need().submit(session, identity, execution, { key, ...trace(request) });
      });
      const { run } = unwrap(outcome);
      return ok(reply, 202, etag(run.revision), `/v1/runs/${run.ref.id}`).send(run);
    });

    app.get<{ Querystring: Omit<RunFilters,'limit'> & {limit?:string} }>('/v1/runs', { onRequest: authenticate(context), schema: { querystring: runListQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => listRunActivities(session,identity,sources(),{
        ...request.query,...(request.query.limit!==undefined?{limit:Number(request.query.limit)}:{limit:25}),
      },context.security!.policy.versionKey,need().now(),request.id)));

    app.get<{ Params: { id: string };Querystring:{kind?:string} }>('/v1/runs/:id', { onRequest: authenticate(context), schema: { params: byId,querystring:runKindQuery } }, async (request, reply) => {
      const found=await withIdentity(context,request,sessionRequirement,({session,identity})=>resolveRunActivity(session,identity,sources(),request.params.id,request.query.kind,request.id));
      if(!found)throw new Refusal(404,'not_found');
      return ok(reply,200,etag(found.item.revision)).header('Cache-Control','no-store').send(found.item);
    });

    app.post<{ Params: { id: string };Querystring:{kind?:string} }>('/v1/runs/:id/cancel', { onRequest: authenticate(context), schema: { params: byId,querystring:runKindQuery } }, async (request, reply) => {
      const outcome = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
        const key = idempotencyKey(request, true)!;
        const match = ifMatch(request, true)!;
        if (!isValid('CancelRequest', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
        if((request.body as CancelRequest).expectedRevision!==match)throw new Refusal(409,'revision_conflict');
        const physical=()=>need().cancel(session, identity, request.params.id, request.body as CancelRequest, { key, ifMatch: match, ...trace(request) });
        if(request.query.kind==='run')return physical();
        const found=await resolveRunActivity(session,identity,sources(),request.params.id,request.query.kind,request.id);
        if(!found){if(!request.query.kind)return physical();throw new Refusal(404,'not_found');}
        if(found.source.kind==='run')return physical();
        // A large cancel without read also makes the physical ID a real candidate.
        if(!request.query.kind&&await need().mayCancel(session,identity,request.params.id,trace(request)))throw new Refusal(409,'revision_conflict');
        if(!found.source.cancel)throw new Refusal(422,'capability_unsupported');
        if((request.body as CancelRequest).reason!=='user')throw invalid('reason');
        return {ok:true as const,value:{run:await found.source.cancel(session,identity,request.params.id,match,key,trace(request))}};
      });
      const {run}=unwrap<{run:RunListingItem}>(outcome);
      return ok(reply, 202, etag(run.revision), `/v1/runs/${run.ref.id}`).send(run);
    });

    app.get<{ Params: { id: string; attemptId: string } }>('/v1/runs/:id/attempts/:attemptId', { onRequest: authenticate(context), schema: { params: byRunAttempt } }, async (request, reply) => {
      const attempt = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getAttempt(session, identity, request.params.id, request.params.attemptId, trace(request))));
      return ok(reply, 200, attemptEtag(attempt)).send(attempt);
    });

    app.get<{ Params: { id: string } }>('/v1/engines/:id/capabilities', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const { engine, revision } = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getEngineCapabilities(session, identity, request.params.id, trace(request))));
      return ok(reply, 200, etag(revision)).send(engine);
    });

    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/compute-pools', { onRequest: authenticate(context), schema: { querystring: computeListQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listComputePools(session, identity, computePage(request.query), trace(request))));

    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/engines', { onRequest: authenticate(context), schema: { querystring: computeListQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listEngines(session, identity, computePage(request.query), trace(request))));

    app.get<{ Params: { id: string }; Querystring: { limit?: string; cursor?: string } }>('/v1/compute-pools/:id', { onRequest: authenticate(context), schema: { params: byId, querystring: computeListQuery } }, async (request, reply) => {
      const { pool, revision } = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getComputePoolDetail(session, identity, request.params.id, computePage(request.query), trace(request))));
      // The projection changes with heartbeat/fila without changing the administrative review.
      return ok(reply, 200, etag(revision)).header('Cache-Control','no-store').send(pool);
    });

    // DAT-279 (CMP-07): SQL warehouse form sizes with which this installation accepts for the engine.
    app.get<{ Params: { id: string } }>('/v1/engines/:id/sizes', { onRequest: authenticate(context), schema: { params: byId } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listComputeSizes(session, identity, request.params.id, trace(request)))));

    // DAT-279 (CMP-09): Assign new owner (If-Match = pool revision, Idempotency-Key).
    app.put<{ Params: { id: string } }>('/v1/compute-pools/:id/owner', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => {
        const key = idempotencyKey(request, true)!;
        const match = ifMatch(request, true)!;
        return need().transferComputePoolOwner(session, identity, request.params.id, request.body ?? null, { key, ifMatch: match, ...trace(request) });
      }));
      return ok(reply, 200, etag(result.revision)).send(result.pool);
    });

    for (const [method,path,action] of [
      ['POST','/v1/compute-pools','create'], ['PATCH','/v1/compute-pools/:id','update'], ['DELETE','/v1/compute-pools/:id','delete'],
      ['POST','/v1/compute-pools/:id/start','start'], ['POST','/v1/compute-pools/:id/stop','stop'],
    ] as const) app.route<{Params:{id?:string}}>({method,url:path,onRequest:authenticate(context),...(action==='create'?{}:{schema:{params:byId}}),handler:async(request,reply)=>{
      const result=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>{
        const key=idempotencyKey(request,true)!;
        const match=action==='create'?undefined:ifMatch(request,true)!;
        if(['start','stop','delete'].includes(action) && request.body !== undefined && (request.body === null || typeof request.body !== 'object' || Array.isArray(request.body) || Object.keys(request.body).length)) throw invalid('body');
        return need().manageComputePool(session,identity,action as ComputeAction,request.params.id??null,request.body??null,{key,ifMatch:match,...trace(request)});
      }));
      if(action==='delete') return reply.code(204).header('ETag',etag(result.revision)).send();
      return ok(reply,action==='create'?201:200,etag(result.revision),action==='create'?'/v1/compute-pools/'+result.pool.ref.id:undefined).send(result.pool);
    }});

    // --- internal (service account only) ---

    app.post<{ Params: { id: string } }>('/v1/internal/engines/:id/submit', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const outcome = await withIdentity(context, request, internalRequirement, async ({ session, identity }) => {
        const key = idempotencyKey(request, true)!;
        const engineRevision = ifMatch(request, false);
        if (!isValid('ExecutionSpec', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
        return need().submitSpec(session, identity, request.params.id, request.body as ExecutionSpec, { key, ...trace(request) }, engineRevision);
      });
      const { run } = unwrap(outcome);
      return ok(reply, 202, etag(run.revision), `/v1/runs/${run.ref.id}`).send(run);
    });

    app.post<{ Params: { id: string } }>('/v1/internal/runs/:id/heartbeat', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const result = await withIdentity(context, request, internalRequirement, async ({ session, identity }) => {
        idempotencyKey(request, false);
        const revision = ifMatch(request, false);
        if (!isValid('Lease', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
        const lease = request.body as Lease;
        if (lease.runId !== request.params.id) throw new Refusal(400, 'invalid_schema', [{ field: 'body.runId', reason: 'conflict' }]);
        const caller = identity.delegate?.subjectId ?? identity.principal.subjectId;
        return need().heartbeat(session, { subjectId: caller, workerId: lease.workerId }, identity.principal.workspaceId, request.params.id, lease, revision);
      });
      // Cancellation request: the lease is not renewed and the worker needs to stop (conflict with the state of run).
      if (result.status === 'cancel_requested') throw new Refusal(409, 'invalid_transition');
      return ok(reply, 201, etag(result.run.revision)).send(result.lease);
    });

    app.post<{ Params: { id: string } }>('/v1/internal/runs/:id/commit', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const result = await withIdentity(context, request, internalRequirement, async ({ session, identity }) => {
        const key = idempotencyKey(request, true)!;
        const revision = ifMatch(request, false);
        if (!isValid('SnapshotCommit', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
        const body = request.body as SnapshotCommit;
        if (body.runId !== request.params.id) throw new Refusal(400, 'invalid_schema', [{ field: 'body.runId', reason: 'conflict' }]);
        const caller = identity.delegate?.subjectId ?? identity.principal.subjectId;
        // workerId is only a label; the service account is the one that withdrew the attempt (checked in the database).
        return need().commit(session, { subjectId: caller, workerId: caller }, identity.principal.workspaceId, request.params.id, body, { key, ...(revision !== undefined ? { ifMatch: revision } : {}), ...trace(request) });
      });
      return ok(reply, 201, etag(result.run.revision)).send(result.receipt);
    });
  },
};

export default runs;
