import { digest } from '@datacube/contracts-ts';
import type { JobTask, JobRunTask } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { RunRow } from './store.ts';
import type { TaskTarget } from './task-executors.ts';
import { activeContext } from './run-context.ts';

export interface TaskAttempt { target:TaskTarget|null; document:JobRunTask; events:RunRow['events']; stop_requested:boolean;repair_number?:number }
const pending=(a:TaskAttempt)=>Object.values(a.events).some(e=>e.destinations.some(d=>!e.deliveries[d]));
export async function loadAttempt(s:TenantSession,row:RunRow,taskId:string,attempt:number):Promise<TaskAttempt|null>{
  return (await s.query<TaskAttempt>('SELECT target,document,events,stop_requested,repair_number FROM jobs.task_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND task_id=$4 AND attempt=$5 FOR UPDATE',[s.tenantId,row.workspace_id,row.run_id,taskId,attempt])).rows[0]??null;
}
/** Git commit already searched for another task of this execution (JOB-07): all tasks of an execution use the same commit. */
export async function runCommit(s:TenantSession,row:RunRow):Promise<string|null>{
  return (await s.query<{commit:string}>("SELECT target->>'commit' AS commit FROM jobs.task_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND target->>'commit' IS NOT NULL ORDER BY attempt, task_id LIMIT 1",[s.tenantId,row.workspace_id,row.run_id])).rows[0]?.commit??null;
}
export async function insertAttempt(s:TenantSession,row:RunRow,a:TaskAttempt){
  await s.query('INSERT INTO jobs.task_attempts(tenant_id,workspace_id,run_id,task_id,attempt,target,document,events,notification_pending,stop_requested,repair_number) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[s.tenantId,row.workspace_id,row.run_id,a.document.taskId,a.document.attempt??1,JSON.stringify(a.target),JSON.stringify(a.document),JSON.stringify(a.events),pending(a),a.stop_requested,a.repair_number??0]);
}
export async function saveAttempt(s:TenantSession,row:RunRow,a:TaskAttempt){
  await s.query('UPDATE jobs.task_attempts SET document=$6,events=$7,notification_pending=$8,stop_requested=$9 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND task_id=$4 AND attempt=$5',[s.tenantId,row.workspace_id,row.run_id,a.document.taskId,a.document.attempt??1,JSON.stringify(a.document),JSON.stringify(a.events),pending(a),a.stop_requested]);
}
export function taskEvent(row:RunRow,task:JobTask,a:TaskAttempt,event:'onStart'|'onSuccess'|'onFailure'|'onDurationWarning',now:Date,retrying=false){
  if(event==='onFailure'&&retrying&&task.notifications?.alertOnLastAttempt)return;
  const destinations=task.notifications?.[event]??[];
  if(!destinations.length)return;
  const key=`task-${digest(task.id).slice(7)}-${a.document.attempt??1}-${event}`;
  const active=activeContext(row);
  a.events[key]??={name:`${active.definition.name} / ${task.id}`,state:event==='onDurationWarning'?'duration_warning':a.document.state,at:now.toISOString(),destinations,deliveries:{},author:active.notification_author};
}
