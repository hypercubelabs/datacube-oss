import { createNotebooksService } from '@datacube/notebooks';
import { actor, executionSettingsChanged, notificationSettingsChanged, preserveTaskRuntimes, validateSettings } from './settings.ts';
import { runRequest } from './run-request.ts';
import {bindJobRuntimes} from './runtimes.ts';
import { jobRunListing } from './run-listing.ts';
import { repairRun } from './repair.ts';
import { flushEvents, readEvent } from './notifications.ts';
import { createHmac } from 'node:crypto';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { assertValid, digest, isValid, uid, Refusal } from '@datacube/contracts-ts';
import type { Job, JobCreateRequest, JobPage, JobRun, JobRunPage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { accept, refuse } from '@datacube/runs';
import type { Outcome } from '@datacube/runs';
import { indexRemove, indexUpsert, signCursor, verifyCursor } from '@datacube/search';
import { latestOccurrenceInZone, nextOccurrenceInZone } from './timezone.ts';
import { fireTrigger, firstDue, scheduleAfterUpdate, validateTrigger } from './triggers.ts';
import { progress, requestCancel, startRun } from './execution.ts';
import { audit, invalid, jobActor, jobAccess, revision, validateTargets } from './runtime.ts';
import type { DecideOptions } from '@datacube/policy';
import type { Context, JobsOptions, Runtime } from './runtime.ts';
import { jobColumns, jobView, loadJob, runColumns, runView, saveRun } from './store.ts';
import type { JobRow, RunRow } from './store.ts';

export interface PageRequest { limit?: number; cursor?: string }
/** Owner's public door: jobs are deprived to the creator and tombstones are not searchable. */
export async function searchJob(session: TenantSession, identity: ResolvedIdentity, id: string, policy?:DecideOptions) {
  const row = await loadJob(session, identity.principal.workspaceId, id);
  return row && !row.tombstoned_at && await jobAccess(session,identity,row,'read',policy) ? { ownerSubjectId: row.owner_subject_id, updatedAt: row.created_at, title: row.definition.name } : null;
}
export function createJobsService(options: JobsOptions) {
  const rt: Runtime = { ...options, now: options.now ?? (() => new Date()) };
  if (!rt.notebooks && rt.catalog) rt.notebooks = createNotebooksService({catalog:rt.catalog,queries:rt.queries,runs:rt.runs,policy:rt.policy,now:rt.now,cursorKey:createHmac('sha256',rt.policy.versionKey).update('datacube/notebook-cursors/v1').digest()});
  async function page(session: TenantSession, identity: ResolvedIdentity, request: PageRequest, path: string) {
    const limit = request.limit ?? 20;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
    const p = identity.principal;
    const policy = await currentPolicyVersion(session, p.workspaceId, rt.policy.versionKey);
    const key = createHmac('sha256', rt.policy.versionKey).update('datacube/jobs/cursor/v1').digest();
    const binding = { t: session.tenantId, w: p.workspaceId, s: p.subjectId, p: policy, f: digest({ path, limit, kind: p.subjectKind, groups: [...p.groups].sort(), purpose: p.purpose }) };
    const offset = request.cursor === undefined ? 0 : verifyCursor(key, 'result-cursor', request.cursor, binding, rt.now().getTime(), { staleKeys: ['p'] });
    return { limit, offset, cursor: (n: number) => signCursor(key, 'result-cursor', binding, n, rt.now().getTime() + 600_000) };
  }
  return {
    listingSource:jobRunListing(rt),
    async repair(s:TenantSession,i:ResolvedIdentity,id:string,runId:string,body:unknown,expected:number,key:string,c:Context):Promise<Outcome<JobRun>> {return accept(await repairRun(rt,s,i,id,runId,body,expected,key,c));},
    notificationEvent:(s:TenantSession,i:ResolvedIdentity,id:string,runId:string,event:string,ctx:Context)=>readEvent(rt,s,i,id,runId,event,ctx),
    async create(session: TenantSession, identity: ResolvedIdentity, value: unknown, key: string, ctx: Context): Promise<Outcome<Job>> {
      if (identity.delegate || identity.principal.tenantId !== session.tenantId) return refuse(403, 'forbidden');
      if (!isValid('JobCreateRequest', value)) throw invalid('body');
      assertIdempotencyKey(key);
      const body = structuredClone(value as JobCreateRequest);
      const settingsRefusal=await validateSettings(rt,session,identity,body,ctx)??await validateTrigger(rt,session,identity,body);if(settingsRefusal){await audit(session,identity,'jobs','job.settings',ctx,{reason:settingsRefusal.code},false);return {ok:false,refusal:settingsRefusal};}
      const payload = digest(body);
      const replay = await beginIdempotent<Job>(session, identity.principal.subjectId, 'job.create', key, digest({ ws: identity.principal.workspaceId, payload }));
      if (replay.replay) return accept(replay.replay);
      const refusal = await validateTargets(rt, session, identity, body, ctx);
      if (refusal) return { ok: false, refusal };
      const now = rt.now();
      const next = firstDue(body, now);
      const row: JobRow = { workspace_id: identity.principal.workspaceId, job_id: uid(), owner_subject_id: identity.principal.subjectId, owner_kind: identity.principal.subjectKind,
        purpose: identity.principal.purpose, run_as_author:actor(identity),notification_author:actor(identity),definition: body, schedule_state: next ? 'active' : 'none', next_run_at: next, revision: 1, created_at: now, tombstoned_at: null };
      await session.query(`INSERT INTO jobs.jobs (tenant_id, workspace_id, job_id, owner_subject_id, owner_kind, purpose, definition, schedule_state, next_run_at, created_at,run_as_author,notification_author,trigger_watermark)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [session.tenantId, row.workspace_id, row.job_id, row.owner_subject_id, row.owner_kind, row.purpose, JSON.stringify(body), row.schedule_state, next, now,JSON.stringify(row.run_as_author),JSON.stringify(row.notification_author),body.trigger?.kind==='file_arrival'?now:null]);
      const result = jobView(session, row);
      await bindJobRuntimes(session,row.workspace_id,row.job_id,row.revision,body);
      await indexUpsert(session, { workspaceId: row.workspace_id, kind: 'job', id: row.job_id, version: String(row.revision), title: row.definition.name, snippet: row.definition.description?.slice(0,300) || 'job', ownerSubjectId: row.owner_subject_id, updatedAt: row.created_at, sourceRevision: row.revision, authorization: { revalidateCheck: 'job' } });
      await audit(session, identity, row.job_id, 'job.create', ctx, { tasks: body.tasks.length, scheduled: !!next, trigger: body.trigger?.kind ?? (body.schedule ? 'cron' : null) });
      await finishIdempotent(session, identity.principal.subjectId, 'job.create', key, digest({ ws: row.workspace_id, payload }), result);
      return accept(result);
    },
    /**
     * * Checks a job without recording anything (Validate of bundles, DAT-248 WSP-02): the same checks as create (or update, with
     * id), including Run as, notebooks, .py files, queries and jobs pipelines. Returns the refusal that the save would give, or null.
     */
    async check(session: TenantSession, identity: ResolvedIdentity, value: unknown, ctx: Context, id?: string): Promise<Refusal | null> {
      if (identity.delegate || identity.principal.tenantId !== session.tenantId) return new Refusal(403, 'forbidden');
      if (!isValid('JobCreateRequest', value)) throw invalid('body');
      const body = structuredClone(value as JobCreateRequest);
      const prior = id ? await loadJob(session, identity.principal.workspaceId, id) : null;
      if (id && (!prior || prior.tombstoned_at)) return new Refusal(404, 'not_found');
      if (prior) preserveTaskRuntimes(body, prior);
      try { return await validateSettings(rt, session, identity, body, ctx, prior ?? undefined) ?? await validateTrigger(rt, session, identity, body, prior ?? undefined) ?? (!prior || executionSettingsChanged(body, prior) ? await validateTargets(rt, session, identity, body, ctx) : null); }
      catch (error) { if (error instanceof Refusal) return error; throw error; }
    },
    /** What a person can do with a job (for the bundles' plan): there is (without tonestone), read and manage (Can Manage: save and delete). */
    async access(session: TenantSession, identity: ResolvedIdentity, id: string): Promise<{ exists: boolean; read: boolean; manage: boolean; revision: number | null }> {
      const row = await loadJob(session, identity.principal.workspaceId, id);
      if (!row || row.tombstoned_at) return { exists: false, read: false, manage: false, revision: null };
      const read = await jobAccess(session, identity, row, 'read', rt.policy);
      let manage = read;
      for (const op of ['execute', 'write', 'delete', 'publish', 'grant']) if (manage && !await jobAccess(session, identity, row, op, rt.policy)) manage = false;
      return { exists: true, read, manage, revision: read ? row.revision : null };
    },
    async get(session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<Outcome<Job>> {
      const row = await loadJob(session, identity.principal.workspaceId, id);
      if (!row || !await jobAccess(session,identity,row,'read',rt.policy) || row.tombstoned_at) return refuse(404, 'not_found');
      await audit(session, identity, id, 'job.read', ctx, {});
      return accept(jobView(session, row));
    },
    async list(session: TenantSession, identity: ResolvedIdentity, request: PageRequest, ctx: Context): Promise<Outcome<JobPage>> {
      if (identity.delegate) return refuse(403, 'forbidden');
      const p = await page(session, identity, request, '/v1/jobs');
      const visible:JobRow[]=[];let offset=p.offset,scanned=0,more=false;
      outer:while(true){
        const rows=(await session.query<JobRow>(`SELECT ${jobColumns} FROM jobs.jobs WHERE tenant_id=$1 AND workspace_id=$2 AND tombstoned_at IS NULL ORDER BY created_at DESC,job_id COLLATE "C" DESC LIMIT 100 OFFSET $3`,[session.tenantId,identity.principal.workspaceId,offset])).rows;
        for(const row of rows){
          if(++scanned>10000)throw new Refusal(429,'quota_exceeded');
          if(await jobAccess(session,identity,row,'read',rt.policy)){
            if(visible.length===p.limit){more=true;break outer;}
            visible.push(row);
          }
          offset++;
        }
        if(rows.length<100)break;
      }
      await audit(session,identity,'jobs','job.list',ctx,{count:visible.length});
      return accept(assertValid('JobPage',{items:visible.map(row=>jobView(session,row)),nextCursor:more?p.cursor(offset):null}));
    },
    async update(session: TenantSession, identity: ResolvedIdentity, id: string, value: unknown, expected: number, key: string, ctx: Context): Promise<Outcome<Job>> {
      assertIdempotencyKey(key);
      if (!isValid('JobCreateRequest', value)) throw invalid('body');
      const row = await loadJob(session, identity.principal.workspaceId, id, true);
      if (!row || !await jobAccess(session,identity,row,'write',rt.policy) || row.tombstoned_at) return refuse(404, 'not_found');
      for(const op of ['read','execute','write','delete','publish','grant'])if(!await jobAccess(session,identity,row,op,rt.policy))return refuse(404,'not_found');
      const body = structuredClone(value as JobCreateRequest);
      const payload = digest({ ws: row.workspace_id, id, expected, body });
      preserveTaskRuntimes(body, row);
      // A metadata only issue does not re-check the targets of the tasks and preserves the absence of runtime in legacy tasks.
      const execution = executionSettingsChanged(body, row);
      const settingsRefusal=await validateSettings(rt,session,identity,body,ctx,row)??await validateTrigger(rt,session,identity,body,row);if(settingsRefusal)return {ok:false,refusal:settingsRefusal};
      const replay = await beginIdempotent<Job>(session, identity.principal.subjectId, 'job.update', key, payload);
      if (replay.replay) return accept(replay.replay);
      revision(row.revision, expected);
      const refusal = execution ? await validateTargets(rt, session, identity, body, ctx) : null;
      if (refusal) return { ok: false, refusal };
      if (execution) row.run_as_author = actor(identity);
      if (notificationSettingsChanged(body, row)) row.notification_author = actor(identity);
      const scheduling = scheduleAfterUpdate(row, body, rt.now());
      row.definition = body; row.revision++; row.schedule_state = scheduling.state;
      await bindJobRuntimes(session,row.workspace_id,row.job_id,row.revision,body);
      row.next_run_at = scheduling.next;
      row.trigger_watermark = scheduling.watermark;
      await session.query(`UPDATE jobs.jobs SET definition=$4, revision=$5, schedule_state=$6, next_run_at=$7,
        retry_after=CASE WHEN $11::boolean THEN NULL ELSE retry_after END,
        tick_failures=CASE WHEN $11 THEN 0 ELSE tick_failures END,
        pause_reason=CASE WHEN $11 THEN NULL ELSE pause_reason END,
        run_as_author=$8,notification_author=$9,trigger_watermark=$10 WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
        [session.tenantId, row.workspace_id, id, JSON.stringify(body), row.revision, row.schedule_state, row.next_run_at,JSON.stringify(row.run_as_author),JSON.stringify(row.notification_author),row.trigger_watermark,scheduling.resetBackoff]);
      const result = jobView(session, row);
      await indexUpsert(session, { workspaceId: row.workspace_id, kind: 'job', id: row.job_id, version: String(row.revision), title: row.definition.name, snippet: row.definition.description ?? 'job', ownerSubjectId: row.owner_subject_id, updatedAt: rt.now(), sourceRevision: row.revision, authorization: { revalidateCheck: 'job' } });
      await audit(session, identity, id, 'job.update', ctx, { revision: row.revision, tasks: body.tasks.length });
      await finishIdempotent(session, identity.principal.subjectId, 'job.update', key, payload, result);
      return accept(result);
    },
    async remove(session: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, ctx: Context): Promise<Outcome<Job>> {
      assertIdempotencyKey(key);
      const row = await loadJob(session, identity.principal.workspaceId, id, true);
      // The owner can still receive the durable receipt from the same DELETE after the tombstone.
      if (!row || !await jobAccess(session,identity,row,'delete',rt.policy)) return refuse(404, 'not_found');
      const payload = digest({ ws: row.workspace_id, id, expected });
      const replay = await beginIdempotent<Job>(session, identity.principal.subjectId, 'job.delete', key, payload);
      if (replay.replay) return accept(replay.replay);
      if (row.tombstoned_at) return refuse(404, 'not_found');
      revision(row.revision, expected);
      row.tombstoned_at = rt.now(); row.schedule_state = 'paused'; row.next_run_at = null; row.revision++;
      await session.query('UPDATE jobs.jobs SET tombstoned_at=$4, schedule_state=$5, next_run_at=NULL, revision=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3', [session.tenantId, row.workspace_id, id, row.tombstoned_at, row.schedule_state, row.revision]);
      await indexRemove(session, { workspaceId: row.workspace_id, kind: 'job', id });
      const result = jobView(session, row);
      await audit(session, identity, id, 'job.delete', ctx, { revision: row.revision });
      await finishIdempotent(session, identity.principal.subjectId, 'job.delete', key, payload, result);
      return accept(result);
    },
    async setSchedule(session: TenantSession, identity: ResolvedIdentity, id: string, active: boolean, expected: number, key: string, ctx: Context): Promise<Outcome<Job>> {
      assertIdempotencyKey(key);
      const row = await loadJob(session, identity.principal.workspaceId, id, true);
      if (!row || !await jobAccess(session,identity,row,'write',rt.policy) || row.tombstoned_at) return refuse(404, 'not_found');
      const operation = active ? 'job.resume' : 'job.pause';
      const payload = digest({ ws: row.workspace_id, id, expected });
      const replay = await beginIdempotent<Job>(session, identity.principal.subjectId, operation, key, payload);
      if (replay.replay) return accept(replay.replay);
      const planned = !!(row.definition.schedule || row.definition.trigger);
      if (!planned && !(active && row.schedule_state === 'paused')) return refuse(409, 'invalid_transition');
      revision(row.revision, expected);
      row.schedule_state = active ? (planned ? 'active' : 'none') : 'paused';
      // Resumption starts in the future; the pause does not create a back row (nor does it fire through files arrived during the break).
      row.next_run_at = active ? firstDue(row.definition, rt.now()) : null;
      row.revision++;
      if (active && row.definition.trigger?.kind === 'file_arrival') await session.query('UPDATE jobs.jobs SET trigger_watermark=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3', [session.tenantId, row.workspace_id, id, rt.now()]);
      await session.query(`UPDATE jobs.jobs SET schedule_state=$4, next_run_at=$5, revision=$6,
        retry_after=CASE WHEN $7::boolean THEN NULL ELSE retry_after END,
        tick_failures=CASE WHEN $7 THEN 0 ELSE tick_failures END,
        pause_reason=CASE WHEN $7 THEN NULL ELSE pause_reason END
        WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`, [session.tenantId, row.workspace_id, id, row.schedule_state, row.next_run_at, row.revision, active]);
      const result = jobView(session, row);
      await audit(session, identity, id, operation, ctx, { revision: row.revision });
      await finishIdempotent(session, identity.principal.subjectId, operation, key, payload, result);
      return accept(result);
    },
    async start(session: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, ctx: Context, body:unknown={}): Promise<Outcome<JobRun>> {
      assertIdempotencyKey(key);
      const request=runRequest(body);
      const row = await loadJob(session, identity.principal.workspaceId, id, true);
      if (!row || !await jobAccess(session,identity,row,'execute',rt.policy) || row.tombstoned_at) return refuse(404, 'not_found');
      // Before S9 only the owner started runs. Store the receipt of this format
      // avoids executing a repeated call again after the update.
      if(row.owner_subject_id===identity.principal.subjectId&&row.owner_kind===identity.principal.subjectKind){
        const prior=(await session.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND owner_subject_id=$2 AND occurrence=$3 AND trigger IN ('manual','api')`,[session.tenantId,row.owner_subject_id,`manual:${key}`])).rows[0];
        if(prior){
            if(prior.job_id!==id||prior.workspace_id!==row.workspace_id||prior.expected_revision!==expected||(prior.request_digest??digest({}))!==digest(request))throw new Refusal(409,'idempotency_conflict');
          await audit(session,identity,id,'job.run.start',ctx,{runId:prior.run_id,replay:true});
          return accept(runView(session,prior));
        }
      }
      const result=await startRun(rt, session, row, `manual-v2:${digest({actor:identity.principal.subjectId,kind:identity.principal.subjectKind,ws:row.workspace_id,job:id,key}).slice(7)}`, expected, null, ctx,request);
      await audit(session,identity,id,'job.run.start',ctx,{runId:result.ref.id});
      return accept(result);
    },
    async startModelDeployment(session:TenantSession,identity:ResolvedIdentity,id:string,modelId:string,version:number,ctx:Context):Promise<Outcome<JobRun>> {
      const ws=identity.principal.workspaceId;
      const row=await loadJob(session,ws,id,true);
      if(!row||row.tombstoned_at||!await jobAccess(session,identity,row,'execute',rt.policy))return refuse(404,'not_found');
      const occurrence='model-deployment:'+digest({ws,id,modelId,version}).slice(7);
      const result=await startRun(rt,session,row,occurrence,row.revision,null,{...ctx,launchTrigger:'api'},
        {parameters:{datacube_model_id:modelId,datacube_model_version:String(version)}});
      await audit(session,identity,id,'job.run.start',ctx,{runId:result.ref.id,modelId,version});
      return accept(result);
    },
    async getRun(session: TenantSession, identity: ResolvedIdentity, id: string, runId: string, ctx: Context): Promise<Outcome<JobRun>> {
      const job = await loadJob(session, identity.principal.workspaceId, id);
      if (!job || !await jobAccess(session,identity,job,'read',rt.policy) || job.tombstoned_at) return refuse(404, 'not_found');
      const row = (await session.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND run_id=$4`, [session.tenantId, job.workspace_id, id, runId])).rows[0];
      if (!row) return refuse(404, 'not_found');
      await audit(session, identity, id, 'job.run.read', ctx, { runId });
      return accept(runView(session, row));
    },
    async listRuns(session: TenantSession, identity: ResolvedIdentity, id: string, request: PageRequest, ctx: Context): Promise<Outcome<JobRunPage>> {
      const job = await loadJob(session, identity.principal.workspaceId, id);
      if (!job || !await jobAccess(session,identity,job,'read',rt.policy) || job.tombstoned_at) return refuse(404, 'not_found');
      const p = await page(session, identity, request, `/v1/jobs/${id}/runs`);
      const rows = (await session.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3
        ORDER BY created_at DESC, run_id COLLATE "C" DESC LIMIT $4 OFFSET $5`, [session.tenantId, job.workspace_id, id, p.limit + 1, p.offset])).rows;
      await audit(session, identity, id, 'job.run.list', ctx, { count: Math.min(rows.length, p.limit) });
      return accept(assertValid('JobRunPage', { items: rows.slice(0, p.limit).map(row => runView(session, row)), nextCursor: rows.length > p.limit ? p.cursor(p.offset + p.limit) : null }));
    },
    async cancelRun(session: TenantSession, identity: ResolvedIdentity, id: string, runId: string, expected: number, key: string, ctx: Context): Promise<Outcome<JobRun>> {
      assertIdempotencyKey(key);
      const job = await loadJob(session, identity.principal.workspaceId, id, true);
      if (!job || !await jobAccess(session,identity,job,'execute',rt.policy) || job.tombstoned_at) return refuse(404, 'not_found');
      const row = (await session.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND run_id=$4 FOR UPDATE`, [session.tenantId, job.workspace_id, id, runId])).rows[0];
      if (!row) return refuse(404, 'not_found');
      const payload = digest({ ws: job.workspace_id, id, runId, expected });
      const replay = await beginIdempotent<JobRun>(session, identity.principal.subjectId, 'job.run.cancel', key, payload);
      if (replay.replay) return accept(replay.replay);
      revision(job.revision, expected);
      if (!['running','queued'].includes(row.state)) return refuse(409, 'invalid_transition');
      if (!row.cancel_requested_at) { row.cancel_requested_at = rt.now(); await saveRun(session, row); }
      await requestCancel(rt, session, job, row, ctx);
      const result = runView(session, row);
      await audit(session, identity, id, 'job.run.cancel', ctx, { runId, state: row.state });
      await finishIdempotent(session, identity.principal.subjectId, 'job.run.cancel', key, payload, result);
      return accept(result);
    },
    /** A transaction by tenant/tick. SKIP LOCKED coordinates instances; pause and manual use the same
     * lock. Delay only admits the latest occurrence expired; the next part of now.
     */
    async tick(session: TenantSession, ctx: Context, limit = 20): Promise<{ deferred: number }> {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
      const jobs = (await session.query<JobRow>(`SELECT ${jobColumns} FROM jobs.jobs j WHERE tenant_id=$1 AND tick_failures < 5 AND (retry_after IS NULL OR retry_after <= $2) AND
        ((schedule_state='active' AND next_run_at <= $2) OR EXISTS (SELECT 1 FROM jobs.job_runs r WHERE r.tenant_id=j.tenant_id AND r.workspace_id=j.workspace_id AND r.job_id=j.job_id AND r.state IN ('running','queued')))
        ORDER BY next_run_at NULLS LAST, job_id LIMIT $3 FOR UPDATE OF j SKIP LOCKED`, [session.tenantId, rt.now(), limit])).rows;
      let deferred = 0;
      for (const job of jobs) {
        await session.query('SAVEPOINT job_tick');
        try {
          const pending = (await session.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND state IN ('running','queued') ORDER BY created_at, run_id LIMIT $4 FOR UPDATE`, [session.tenantId, job.workspace_id, job.job_id, limit])).rows;
          for (const row of pending) await progress(rt, session, job, row, ctx);
          if (job.schedule_state === 'active' && job.next_run_at && job.next_run_at <= rt.now() && job.definition.trigger) {
            const fired = await fireTrigger(rt, session, job, ctx);
            await session.query('UPDATE jobs.jobs SET next_run_at=$4, trigger_watermark=coalesce($5, trigger_watermark) WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3', [session.tenantId, job.workspace_id, job.job_id, fired.next, fired.watermark ?? null]);
          } else if (job.schedule_state === 'active' && job.next_run_at && job.next_run_at <= rt.now()) {
            const at = rt.now();
            const { cron, timezone } = job.definition.schedule!;
            const scheduled = latestOccurrenceInZone(cron, at, timezone);
            await startRun(rt, session, job, `cron:${scheduled.toISOString()}`, job.revision, scheduled, ctx);
            const next = nextOccurrenceInZone(cron, at, timezone);
            await session.query('UPDATE jobs.jobs SET next_run_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3', [session.tenantId, job.workspace_id, job.job_id, next]);
          }
          await session.query('UPDATE jobs.jobs SET retry_after=NULL, tick_failures=0 WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3', [session.tenantId, job.workspace_id, job.job_id]);
        } catch (error) {
          // Unavailable dependency does not undo other jobs or fill the lot forever.
          await session.query('ROLLBACK TO SAVEPOINT job_tick');
          const reason = error instanceof Refusal ? error.code : 'dependency_unavailable';
          const updated = (await session.query<{ tick_failures: number }>(`UPDATE jobs.jobs SET tick_failures=tick_failures+1,
            retry_after=CASE WHEN tick_failures+1 >= 5 THEN NULL ELSE $4::timestamptz END,
            schedule_state=CASE WHEN tick_failures+1 >= 5 THEN 'paused' ELSE schedule_state END,
            next_run_at=CASE WHEN tick_failures+1 >= 5 THEN NULL ELSE next_run_at END,
            revision=revision+CASE WHEN tick_failures+1 >= 5 THEN 1 ELSE 0 END,
            pause_reason=CASE WHEN tick_failures+1 >= 5 THEN $5 ELSE NULL END
            WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 RETURNING tick_failures`,
          [session.tenantId, job.workspace_id, job.job_id, new Date(rt.now().getTime() + 30_000), `tick_failure_limit:${reason}`])).rows[0]!;
          if (updated.tick_failures >= 5) await audit(session, jobActor(session, job, rt.now()), job.job_id, 'job.pause.automatic', ctx, { reason, consecutiveFailures: updated.tick_failures }, false);
          deferred++;
        }
        await session.query('RELEASE SAVEPOINT job_tick');
      }
      await flushEvents(rt,session,ctx);
      return { deferred };
    },
  };
}
export type JobsService = ReturnType<typeof createJobsService>;
