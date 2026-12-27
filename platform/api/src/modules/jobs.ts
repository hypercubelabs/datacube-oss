import { createHmac } from 'node:crypto';
import { notificationsRuntime } from '../notifications-runtime.ts';
import { assertIdempotencyKey } from '@datacube/catalog';
import { isValid, Refusal } from '@datacube/contracts-ts';
import { idPattern } from '@datacube/db';
import { createJobScanner, createJobsScheduler, createJobsService } from '@datacube/jobs';
import type { JobsService } from '@datacube/jobs';
import { readSecret } from '@datacube/installation';
import { createPipelinesService } from '@datacube/pipelines';
import { createQueriesService } from '@datacube/queries';
import { createNotebooksService } from '@datacube/notebooks';
import { gitVault } from '@datacube/secrets';
import { createGitCredentials } from '../git/credentials.ts';
import { createJobGitCheckout } from '../git/job-checkout.ts';
import { gitNetworkFromEnv } from '../git/transport.ts';
import { volumeArrival } from '@datacube/volumes';
import type { Outcome } from '@datacube/runs';
import { authenticate, sessionRequirement, withIdentity, isApiAuthenticated } from '../auth.ts';
import type { ApiContext, ApiModule } from '../module.ts';

const identifier = { type: 'string', pattern: idPattern.source };
const byId = { type: 'object', properties: { id: identifier }, required: ['id'], additionalProperties: false };
const byRun = { type: 'object', properties: { id: identifier, runId: identifier }, required: ['id', 'runId'], additionalProperties: false };
const pagination = { type: 'object', properties: { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false };
type PageQuery = { limit?: string; cursor?: string };
const page = (q: PageQuery) => ({ ...(q.limit === undefined ? {} : { limit: Number(q.limit) }), ...(q.cursor === undefined ? {} : { cursor: q.cursor }) });
function unwrap<T>(outcome: Outcome<T>): T { if (!outcome.ok) throw outcome.refusal; return outcome.value; }
function expected(value: unknown): number {
  const match = typeof value === 'string' ? /^"([1-9][0-9]{0,8})"$/.exec(value) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: value === undefined ? 'required' : 'invalid' }]);
  return Number(match[1]);
}
function command(body: unknown): void {
  if (body !== undefined && !isValid('JobCommand', body)) throw new Refusal(400, 'invalid_schema');
}
/**
 * * The API Jobs Service. Notebook Task: the notebook service (code owner and executions). Code in Git (DAT-248, JOB-07): the same network and
 * the same safe as Git folders; the credentials are those of the people who run the job.
 */
export function apiJobsService(context: ApiContext): JobsService | undefined {
  const security = context.security, runs = context.runs;
  if (!security?.catalog || !runs) return undefined;
  const catalog = security.catalog;
  const notebooks = createNotebooksService({ runs, catalog, policy: security.policy, queries: createQueriesService({ catalog, policy: security.policy, runs }),
    cursorKey: createHmac('sha256', security.policy.versionKey).update('datacube/notebook-cursors/v1').digest() });
  const git = createJobGitCheckout({ network: context.gitNetwork !== undefined ? context.gitNetwork : gitNetworkFromEnv(process.env),
    credentials: createGitCredentials({ vault: context.secrets ? gitVault(context.secrets) : null, policy: security.policy }), catalog, notebooks, policy: security.policy });
  return createJobsService({
    policy: security.policy, runs, catalog, notebooks, git,
    volumes: { arrival: (s, i, url) => volumeArrival(s, i, url, security.policy) },
    notifications:{check:async(s,i,id,ctx)=>notificationsRuntime(context).service.checkUse(s,i,id,ctx),enqueue:(s,i,destinationId,id,runId,event,key,ctx)=>notificationsRuntime(context).service.enqueue(s,i,{destinationId,source:{kind:'job',id,runId,event}},key,ctx),
      // R2A (SQL-05): e-mails from the job by SMTP from a e-mail destination that the saved can use (the same Notify channel with alerts people).
      checkMail:async(s,i,ctx)=>{if(!await notificationsRuntime(context).service.mailDestination(s,i,ctx))throw new Refusal(422,'capability_unsupported',[{field:'emailNotifications',reason:'unsupported'}],{message:'No email (SMTP) notification destination is set up or shared with you, so the job cannot send email notifications.'});},
      mail:(s,i,to,id,runId,event,key,ctx)=>notificationsRuntime(context).service.enqueueMail(s,i,{to,source:{kind:'job',id,runId,event}},key,ctx)},
    queries: createQueriesService({ catalog, policy: security.policy, runs }),
    pipelines: context.pipelines ?? createPipelinesService({ catalog, policy: security.policy, runs }),
  });
}
const jobs: ApiModule = {
  name: 'jobs',
  register(app, context) {
    const systemUrl = readSecret(process.env, 'DATACUBE_JOBS_SYSTEM_DATABASE_URL');
    const needScheduler = () => { if (!context.jobs && !systemUrl) throw new Refusal(503, 'dependency_unavailable'); };
    const service = context.jobs ?? apiJobsService(context);
    const need = () => { if (!service) throw new Refusal(503, 'dependency_unavailable'); return service; };
    if(service){
      const source=service.listingSource;
      source.cancel=async(s,i,id,revision,key,c)=>{
        const found=await source.get(s,i,id,c);
        if(!found||!('jobId' in found)||!found.jobId)throw new Refusal(404,'not_found');
        unwrap(await service.cancelRun(s,i,found.jobId,id,revision,key,c));
        return (await source.get(s,i,id,c))!;
      };
      (context.runListingSources??=[]).push(source);
    }
    const schedulables = context.schedulables ??= [];
    if (service) schedulables.push({ kind: 'jobs', tick: (session, ctx) => service.tick(session, ctx) });
    app.get<{ Querystring: PageQuery }>('/v1/jobs', { onRequest: authenticate(context), schema: { querystring: pagination } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, page(request.query), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }))));
    app.post('/v1/jobs', { onRequest: authenticate(context) }, async (request, reply) => {
      if ((request.body as { schedule?: unknown; trigger?: unknown } | null)?.schedule || (request.body as { trigger?: unknown } | null)?.trigger) needScheduler();
      const job = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().create(session, identity, request.body, assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.code(201).header('etag', `"${job.revision}"`).header('location', `/v1/jobs/${job.ref.id}`).send(job);
    });
    app.get<{ Params: { id: string } }>('/v1/jobs/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const job = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.header('etag', `"${job.revision}"`).send(job);
    });
    app.put<{ Params: { id: string } }>('/v1/jobs/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      if ((request.body as { schedule?: unknown; trigger?: unknown } | null)?.schedule || (request.body as { trigger?: unknown } | null)?.trigger) needScheduler();
      const job = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().update(session, identity, request.params.id, request.body,
        expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.header('etag', `"${job.revision}"`).send(job);
    });
    app.delete<{ Params: { id: string } }>('/v1/jobs/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const job = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().remove(session, identity, request.params.id,
        expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' })));
      return reply.header('etag', `"${job.revision}"`).send(job);
    });
    app.post<{ Params: { id: string } }>('/v1/jobs/:id/runs', { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
      const run = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => {
        if(request.body!==undefined&&!isValid('JobRunStartRequest',request.body))throw new Refusal(400,'invalid_schema');
        needScheduler();
        return need().start(session, identity, request.params.id, expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' },request.body);
      }));
      return reply.code(202).header('location', `/v1/jobs/${run.job.id}/runs/${run.ref.id}`).send(run);
    });
    app.post<{Params:{id:string;runId:string}}>('/v1/jobs/:id/runs/:runId/repair',{onRequest:authenticate(context),schema:{params:byRun}},async(request,reply)=>{
      if(!isValid('JobRunRepairRequest',request.body))throw new Refusal(400,'invalid_schema');
      needScheduler();
      const run=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().repair(session,identity,request.params.id,request.params.runId,request.body,expected(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})));
      return reply.code(202).header('location',`/v1/jobs/${run.job.id}/runs/${run.ref.id}`).send(run);
    });
    app.get<{ Params: { id: string }; Querystring: PageQuery }>('/v1/jobs/:id/runs', { onRequest: authenticate(context), schema: { params: byId, querystring: pagination } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listRuns(session, identity, request.params.id, page(request.query), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }))));
    app.get<{ Params: { id: string; runId: string } }>('/v1/jobs/:id/runs/:runId', { onRequest: authenticate(context), schema: { params: byRun } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getRun(session, identity, request.params.id, request.params.runId, { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' }))));
    app.post<{ Params: { id: string; runId: string } }>('/v1/jobs/:id/runs/:runId/cancel', { onRequest: authenticate(context), schema: { params: byRun } }, async (request, reply) => {
      const run = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => {
        command(request.body);
        return need().cancelRun(session, identity, request.params.id, request.params.runId, expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' });
      }));
      return reply.send(run);
    });
    for (const action of ['pause', 'resume'] as const) {
      app.post<{ Params: { id: string } }>(`/v1/jobs/:id/${action}`, { onRequest: authenticate(context), schema: { params: byId } }, async (request, reply) => {
        const job = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => {
          command(request.body);
          if (action === 'resume') needScheduler();
          return need().setSchedule(session, identity, request.params.id, action === 'resume', expected(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id, launchTrigger:isApiAuthenticated(request)?'api':'manual' });
        }));
        return reply.header('etag', `"${job.revision}"`).send(job);
      });
    }
    // Configuration opt-in. No discovery credentials cron is not accepted silently.
    if (!systemUrl) app.log.warn('DATACUBE_JOBS_SYSTEM_DATABASE_URL ausente: agendador de Jobs e Alertas desligado');
    if (systemUrl && context.db) {
      const scanner = createJobScanner({ connectionString: systemUrl });
      const scheduler = createJobsScheduler({ db: context.db, schedulables, scanner,
        independentKinds:['automate', ...(schedulables.some(item => item.kind === 'lakebase-synced') ? ['lakebase-synced'] : []), ...(schedulables.some(item => item.kind === 'lakebase-activity') ? ['lakebase-activity'] : []), ...(schedulables.some(item => item.kind === 'lakebase-cdf') ? ['lakebase-cdf'] : []), ...(schedulables.some(item => item.kind === 'lakebase-access') ? ['lakebase-access'] : [])],
        independentScanners: { 'lakebase-activity': { tenants: () => scanner.lakebaseActivityTenants(!!context.lakebase) }, 'lakebase-cdf': { tenants: () => scanner.lakebaseCdfTenants() }, 'lakebase-access': { tenants: () => scanner.lakebaseAccessTenants() } },
        enabled: async () => {
          if (context.gate && !(await context.gate.check()).open) return false;
          for (const check of context.readiness) await check.check();
          return true;
        },
        onError: () => app.log.error('jobs: falha transitória ao processar agenda; nova tentativa no próximo tick'),
      });
      app.addHook('onReady', async () => { scheduler.start(); });
      app.addHook('onClose', async () => { await scheduler.close(); await scanner.close(); });
    }
  },
};
export default jobs;
