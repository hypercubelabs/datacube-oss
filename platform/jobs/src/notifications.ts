import { Refusal, digest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { resolveActor } from './settings.ts';
import { jobAccess } from './runtime.ts';
import type { Runtime,Context } from './runtime.ts';
import { loadJob,runColumns,saveRun } from './store.ts';
import type { RunRow } from './store.ts';
import { saveAttempt } from './task-attempts.ts';
import type { TaskAttempt } from './task-attempts.ts';
import { activeContext } from './run-context.ts';

export function recordEvent(row:RunRow,event:'onStart'|'onSuccess'|'onFailure'|'onDurationWarning',now:Date){
  const key=row.repair_number?`repair-${row.repair_number}-${event}`:event;
  if(row.events[key])return;
  const active=activeContext(row),notifications=active.definition.notifications;
  if(row.state==='skipped'&&notifications?.noAlertForSkipped||row.state==='canceled'&&notifications?.noAlertForCanceled)return;
  const destinations=notifications?.[event]??[],emails=active.definition.emailNotifications?.[event]??[];
  if(!destinations.length&&!emails.length)return;
  row.events[key]={name:active.definition.name,state:event==='onDurationWarning'?'duration_warning':row.state,at:now.toISOString(),destinations,...(emails.length?{emails}:{}),deliveries:{},author:active.notification_author};
}
export async function readEvent(rt:Runtime,s:TenantSession,i:ResolvedIdentity,jobId:string,runId:string,event:string,ctx:Context){
  const job=await loadJob(s,i.principal.workspaceId,jobId);
  if(!job||job.tombstoned_at||!await jobAccess(s,i,job,'read',rt.policy))return null;
  const row=(await s.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND run_id=$4`,[s.tenantId,i.principal.workspaceId,jobId,runId])).rows[0];
  if(!row)return null;
  const captured=row.events[event]??(await s.query<{event:RunRow['events'][string]}>("SELECT events->$4 AS event FROM jobs.task_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND events ? $4 LIMIT 1",[s.tenantId,row.workspace_id,runId,event])).rows[0]?.event;
  if(!captured)return null;
  const author=captured.author??row.notification_author;
  if(author.subjectId!==i.principal.subjectId||author.subjectKind!==i.principal.subjectKind)return null;
  return {name:captured.name.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,200)||'Job',state:captured.state,runId,at:captured.at};
}
/** Outbox near the transition; delivery failure never undoes an execution result. */
export async function flushEvents(rt:Runtime,s:TenantSession,ctx:Context){
  if(!rt.notifications)return;
  const candidates=(await s.query<{workspace_id:string;job_id:string;run_id:string}>(`SELECT workspace_id,job_id,run_id FROM jobs.job_runs WHERE tenant_id=$1 AND notification_pending ORDER BY created_at,run_id LIMIT 20`,[s.tenantId])).rows;
  for(const candidate of candidates){
    // Same order as the coordinator: job before run. Never wait another job with batch locks.
    const locked=await s.query('SELECT job_id FROM jobs.jobs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 FOR UPDATE SKIP LOCKED',[s.tenantId,candidate.workspace_id,candidate.job_id]);
    if(!locked.rowCount)continue;
    const row=(await s.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND notification_pending FOR UPDATE`,[s.tenantId,candidate.workspace_id,candidate.run_id])).rows[0];
    if(!row)continue;
    const attempts=(await s.query<TaskAttempt>('SELECT target,document,events,stop_requested FROM jobs.task_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND notification_pending ORDER BY task_id,attempt LIMIT 50 FOR UPDATE',[s.tenantId,row.workspace_id,row.run_id])).rows;
    for(const events of [row.events,...attempts.map(a=>a.events)])for(const [event,captured] of Object.entries(events))for(const destination of captured.destinations){
      if(captured.deliveries[destination])continue;
      await s.query('SAVEPOINT job_notification');
      try{
        const i=await resolveActor(rt,s,row.workspace_id,captured.author??row.notification_author);
        if(!i||!await readEvent(rt,s,i,row.job_id,row.run_id,event,ctx))throw new Refusal(404,'not_found');
        const delivery=await rt.notifications.enqueue(s,i,destination,row.job_id,row.run_id,event,`job-event-${digest({run:row.run_id,event,destination}).slice(7)}`,ctx);
        captured.deliveries[destination]=delivery.id;
      }catch(error){
        await s.query('ROLLBACK TO SAVEPOINT job_notification');
        if(error instanceof Refusal&&[401,403,404,422].includes(error.status))captured.deliveries[destination]='denied';
      }
      await s.query('RELEASE SAVEPOINT job_notification');
    }
    // E-mails of the job (R2A, SQL-05): a delivery to all the addresses of the event, as the author of the notification.
    for(const [event,captured] of Object.entries(row.events)){
      if(!captured.emails?.length||captured.deliveries.email)continue;
      await s.query('SAVEPOINT job_notification');
      try{
        const i=await resolveActor(rt,s,row.workspace_id,captured.author??row.notification_author);
        if(!i||!rt.notifications.mail||!await readEvent(rt,s,i,row.job_id,row.run_id,event,ctx))throw new Refusal(404,'not_found');
        captured.deliveries.email=(await rt.notifications.mail(s,i,captured.emails,row.job_id,row.run_id,event,`job-mail-${digest({run:row.run_id,event}).slice(7)}`,ctx)).id;
      }catch(error){
        await s.query('ROLLBACK TO SAVEPOINT job_notification');
        if(error instanceof Refusal&&[401,403,404,422].includes(error.status))captured.deliveries.email='denied';
      }
      await s.query('RELEASE SAVEPOINT job_notification');
    }
    for(const attempt of attempts)await saveAttempt(s,row,attempt);
    await saveRun(s,row);
  }
}
