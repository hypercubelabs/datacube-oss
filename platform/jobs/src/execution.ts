import { advanceTasks } from './task-progress.ts';
import { selectedDefinition } from './run-request.ts';
import { activeContext,cycleStartedAt } from './run-context.ts';
import { cancelTask } from './task-executors.ts';
import { loadAttempt,saveAttempt,taskEvent } from './task-attempts.ts';
import { findMemberships } from '@datacube/identity';
import { runIdentity } from './settings.ts';
import { recordEvent } from './notifications.ts';
import { digest, uid, Refusal } from '@datacube/contracts-ts';
import type { JobRun, JobRunStartRequest, ProblemCode } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { audit, jobActor } from './runtime.ts';
import type { Context, Runtime } from './runtime.ts';
import { runColumns, runView, saveRun } from './store.ts';
import type { JobRow, RunRow } from './store.ts';

/** Job lock secure caller. Link, owner run and progress are a single COMMIT.
 * Infrastructure crash undoes the transaction, keeping occurrence recoverable. Definitive
 * refusal undoes partial effects and preserves an explicit result in the job.
 */
export async function progress(rt: Runtime, session: TenantSession, job: JobRow, row: RunRow, ctx: Context): Promise<void> {
  if (row.cancel_requested_at) { await requestCancel(rt, session, job, row, ctx); return; }
  if(row.state==='queued'){
    const queuedAt=row.repair_context?Date.parse(row.repair_context.requestedAt):row.created_at.getTime();
    if(rt.now().getTime()-queuedAt>=48*3600000){row.state='skipped';row.finished_at=rt.now();recordEvent(row,'onFailure',rt.now());await saveRun(session,row);return;}
    const active=Number((await session.query<{n:string}>("SELECT count(*) AS n FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND state='running'",[session.tenantId,row.workspace_id,row.job_id])).rows[0]!.n);
    const max=job.definition.maxConcurrentRuns??1;
    if(max===0){row.state='skipped';row.finished_at=rt.now();recordEvent(row,'onFailure',rt.now());await saveRun(session,row);return;}
    if(active>=max)return;
    row.state='running';if(row.repair_number)row.cycle_started_at=rt.now();else row.started_at=rt.now();recordEvent(row,'onStart',rt.now());await saveRun(session,row);
  }
  if (row.state !== 'running') return;
  const active=activeContext(row),started=cycleStartedAt(row);
  const elapsed=started?(rt.now().getTime()-started.getTime())/1000:0;
  const timeout=active.definition.timeoutSeconds??0;
  if(timeout>0&&elapsed>=timeout){row.stop_reason='timeout';row.cancel_requested_at=rt.now();await requestCancel(rt,session,job,row,ctx);return;}
  const warning=active.definition.health?.rules?.[0]?.value??active.definition.health?.durationWarningSeconds;
  if(warning&&elapsed>warning){recordEvent(row,'onDurationWarning',rt.now());await saveRun(session,row);}
  const identity = await runIdentity(rt,session,row,ctx);
  if(!identity&&row.tasks.some(t=>!['succeeded','failed','canceled','skipped','timed_out'].includes(t.state))){row.stop_reason='policy_revoked';row.cancel_requested_at=rt.now();await requestCancel(rt,session,job,row,ctx);return;}
  let failure: ProblemCode | null = identity ? null : 'policy_revoked';
  const before = structuredClone(row);
  if (identity) {
    await session.query('SAVEPOINT job_progress');
    try {
      // Living review can change or be tombstonated while the occurrence waits.
      await advanceTasks(rt, session, identity, row, ctx);
    } catch (error) {
      if (!(error instanceof Refusal) || error.status === 503 || error.status === 429) throw error;
      failure = error.code;
    }
    if (failure) {
      await session.query('ROLLBACK TO SAVEPOINT job_progress');
      Object.assign(row, before);
    }
    await session.query('RELEASE SAVEPOINT job_progress');
  }
  if(failure&&row.tasks.some(t=>!['succeeded','failed','canceled','skipped','timed_out'].includes(t.state))){
    row.stop_reason='policy_revoked';row.failure_code=failure;row.cancel_requested_at=rt.now();
    await requestCancel(rt,session,job,row,ctx);return;
  }
  if (failure) { row.state = 'failed'; row.failure_code = failure; row.finished_at = rt.now(); }
  if(['succeeded','succeeded_with_failures'].includes(row.state))recordEvent(row,'onSuccess',rt.now());
  if(row.state==='failed')recordEvent(row,'onFailure',rt.now());
  if (JSON.stringify(before) === JSON.stringify(row)) { await saveRun(session,row); return; }
  await saveRun(session, row);
  // The identity of the revoked owner is not used for authorization; it only assigns the trail failure.
  const actor = identity ?? jobActor(session, job, rt.now());
  await audit(session, actor, job.job_id, 'job.run.progress', ctx, { runId: row.run_id, state: row.state, failureCode: row.failure_code, tasks: row.tasks.length }, row.state !== 'failed');
}

/** Asks the royal executors to cancel and only concludes when there is no living child. */
export async function requestCancel(rt: Runtime, session: TenantSession, job: JobRow, row: RunRow, ctx: Context): Promise<void> {
  const identity = await runIdentity(rt,session,row,ctx,false);
  if(!row.tasks.length){row.state=row.stop_reason==='timeout'?'timed_out':row.stop_reason==='policy_revoked'?'failed':'canceled';row.failure_code=row.stop_reason==='policy_revoked'?(row.failure_code??'policy_revoked'):null;row.finished_at=rt.now();recordEvent(row,'onFailure',rt.now());await saveRun(session,row);return;}

  let pending = false;
  for (const link of row.tasks) {
    if (['succeeded','failed','canceled','skipped','timed_out'].includes(link.state)) continue;
    let linkPending = link.execution && link.state!=='retry_wait' ? await cancelTask(rt,session,row,link.execution,identity,ctx) : false;
    // Loop over this task: each living iteration gets the cancellation; pending does not begin.
    if (link.iterations && link.state!=='retry_wait') for (const it of link.iterations) {
      if (it.state==='pending') { it.state='canceled'; continue; }
      if (!it.execution || !['running','cancel_requested'].includes(it.state)) continue;
      const live = await cancelTask(rt,session,row,it.execution,identity,ctx);
      it.state = live ? 'cancel_requested' : 'canceled'; linkPending ||= !!live;
    }
    link.state=linkPending?'cancel_requested':'canceled';
    if(!linkPending)link.finishedAt=rt.now().toISOString();
    const a=await loadAttempt(session,row,link.taskId,link.attempt??1);
    if(a&&a.document.state!=='failed'&&a.document.state!=='timed_out'){
      a.document={...link};
      if(!linkPending){const task=activeContext(row).definition.tasks.find(t=>t.id===link.taskId);if(task)taskEvent(row,task,a,'onFailure',rt.now());}
      await saveAttempt(session,row,a);
    }
    pending ||= !!linkPending;
  }
  if (!pending) { row.state = row.stop_reason==='timeout'?'timed_out':row.stop_reason==='policy_revoked'?'failed':'canceled';row.failure_code=row.stop_reason==='policy_revoked'?(row.failure_code??'policy_revoked'):null; row.finished_at = rt.now();recordEvent(row,'onFailure',rt.now()); }
  await saveRun(session, row);
}

export async function startRun(rt: Runtime, session: TenantSession, job: JobRow, occurrence: string, expected: number, scheduled: Date | null, ctx: Context, request:JobRunStartRequest={}, kind:'cron'|'periodic'|'continuous'|'file_arrival'='cron'): Promise<JobRun> {
  if (!scheduled) await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`job.start\n${session.tenantId}\n${job.owner_subject_id}\n${occurrence}`]);
  const previous = scheduled
    ? (await session.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND occurrence=$4`, [session.tenantId, job.workspace_id, job.job_id, occurrence])).rows[0]
    : (await session.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND owner_subject_id=$2 AND occurrence=$3 AND trigger IN ('manual','api')`, [session.tenantId, job.owner_subject_id, occurrence])).rows[0];
  if (previous) {
    if (previous.job_id !== job.job_id || previous.workspace_id !== job.workspace_id || previous.expected_revision !== expected || (previous.request_digest??digest({}))!==digest(request)) throw new Refusal(409, 'idempotency_conflict');
    return runView(session, previous);
  }
  if (!scheduled && job.revision !== expected) throw new Refusal(409, 'revision_conflict');
  const runAs=job.definition.runAs??job.owner_subject_id;
  const membership=(await findMemberships(session,runAs,job.workspace_id))[0];
  if(!membership)throw new Refusal(404,'not_found');
  const active=Number((await session.query<{n:string}>("SELECT count(*) AS n FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND state='running'",[session.tenantId,job.workspace_id,job.job_id])).rows[0]!.n);
  const max=job.definition.maxConcurrentRuns??1;
  const state=max===0?'skipped':active>=max?(job.definition.queue?.enabled===false?'skipped':'queued'):'running';
  const row: RunRow = { workspace_id: job.workspace_id, job_id: job.job_id, run_id: uid(), occurrence, expected_revision: expected,
    trigger: scheduled ? kind : ctx.launchTrigger??'manual', scheduled_for: scheduled, state, tasks: [], definition: selectedDefinition(job.definition,request), request_digest:digest(request), failure_code: null, cancel_requested_at: null, created_at: rt.now(), finished_at: state==='skipped'?rt.now():null,
    run_as:runAs,run_as_kind:membership.subjectKind,purpose:job.purpose,run_as_author:job.run_as_author,notification_author:job.notification_author,started_at:state==='running'?rt.now():null,events:{},stop_reason:null };
  if(state==='running')recordEvent(row,'onStart',rt.now());
  if(state==='skipped')recordEvent(row,'onFailure',rt.now());
  await session.query(`INSERT INTO jobs.job_runs (tenant_id, workspace_id, job_id, run_id, occurrence, expected_revision, trigger, scheduled_for, created_at, owner_subject_id, definition,state,run_as,run_as_kind,purpose,run_as_author,notification_author,started_at,finished_at,request_digest)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`, [session.tenantId, row.workspace_id, row.job_id, row.run_id, occurrence, expected, row.trigger, scheduled, row.created_at, job.owner_subject_id, JSON.stringify(row.definition),row.state,row.run_as,row.run_as_kind,row.purpose,JSON.stringify(row.run_as_author),JSON.stringify(row.notification_author),row.started_at,row.finished_at,row.request_digest]);
  await saveRun(session,row);
  await progress(rt, session, job, row, ctx);
  return runView(session, row);
}
