import { assertIdempotencyKey,beginIdempotent,finishIdempotent } from '@datacube/catalog';
import { assertValid,digest,Refusal } from '@datacube/contracts-ts';
import type { JobRun,JobRunRepairRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships } from '@datacube/identity';
import { indexUpsert } from '@datacube/search';
import { actor,jobParameters,runIdentity } from './settings.ts';
import { selectedDefinition } from './run-request.ts';
import { progress } from './execution.ts';
import { recordEvent } from './notifications.ts';
import { audit,jobAccess,revision } from './runtime.ts';
import type { Runtime,Context } from './runtime.ts';
import { loadJob,runColumns,runView,saveRun } from './store.ts';
import type { RunRow } from './store.ts';
import type { RepairContext } from './run-context.ts';

export async function repairRun(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,runId:string,body:unknown,expected:number,key:string,c:Context):Promise<JobRun>{
  assertIdempotencyKey(key);
  const request=assertValid('JobRunRepairRequest',body) as JobRunRepairRequest;
  const selection='tasks' in request?request.tasks:request.rerunTasks??'failed';
  const normalized={tasks:selection==='failed'?'failed':[...selection].sort(),parameters:request.parameters??{}};
  const job=await loadJob(s,i.principal.workspaceId,id,true);
  if(!job||job.tombstoned_at||!await jobAccess(s,i,job,'execute',rt.policy))throw new Refusal(404,'not_found');
  const row=(await s.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND run_id=$4 FOR UPDATE`,[s.tenantId,job.workspace_id,id,runId])).rows[0];
  if(!row)throw new Refusal(404,'not_found');
  const payload=digest({ws:job.workspace_id,id,runId,expected,kind:i.principal.subjectKind,request:normalized});
  const replay=await beginIdempotent<JobRun>(s,i.principal.subjectId,'job.run.repair',key,payload);
  if(replay.replay)return replay.replay;
  revision(job.revision,expected);
  if(row.definition.tasks.length<2||!['failed','canceled','timed_out','succeeded_with_failures'].includes(row.state))throw new Refusal(409,'invalid_transition');
  const chosen=selection==='failed'?row.definition.tasks.filter(t=>{
    const link=row.tasks.find(l=>l.taskId===t.id);
    return link?['failed','timed_out','canceled'].includes(link.state):!t.disabled;
  }).map(t=>t.id):selection;
  if(!chosen.length||chosen.some(id=>!row.definition.tasks.some(t=>t.id===id)||!job.definition.tasks.some(t=>t.id===id)))throw new Refusal(400,'invalid_schema',[{field:'tasks',reason:'invalid'}]);
  const parameters={...jobParameters(row.definition),...(request.parameters??{})};
  const definition=selectedDefinition(job.definition,{parameters,onlyTasks:chosen});
  const runAs=definition.runAs??job.owner_subject_id;
  const membership=(await findMemberships(s,runAs,job.workspace_id)).find(m=>m.state==='active');
  if(!membership)throw new Refusal(404,'not_found');
  const priorAttempts=(await s.query<{task_id:string;n:number}>('SELECT task_id,max(attempt)::int n FROM jobs.task_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 GROUP BY task_id',[s.tenantId,job.workspace_id,runId])).rows;
  const floor=Object.fromEntries(priorAttempts.map(a=>[a.task_id,a.n]));
  for(const link of row.tasks)if(link.execution)floor[link.taskId]=Math.max(floor[link.taskId]??0,link.attempt??1);
  const context:RepairContext={definition,run_as:runAs,run_as_kind:membership.subjectKind,purpose:job.purpose,run_as_author:job.run_as_author,notification_author:job.notification_author,
    taskIds:chosen,attemptFloor:floor,requestedBy:actor(i),configurationRevision:job.revision,jobRevision:job.revision+1,requestedAt:rt.now().toISOString()};
  if(!await runIdentity(rt,s,{...row,repair_context:context},c))throw new Refusal(404,'not_found');
  const number=(row.repair_number??0)+1;
  await s.query(`INSERT INTO jobs.run_repairs(tenant_id,workspace_id,run_id,number,context,previous)
    SELECT tenant_id,workspace_id,run_id,$4,$5,jsonb_build_object('state',state,'tasks',tasks,'failureCode',failure_code,'startedAt',coalesce(cycle_started_at,started_at),'finishedAt',finished_at,'cancelRequestedAt',cancel_requested_at,'stopReason',stop_reason)
    FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3`,[s.tenantId,job.workspace_id,runId,number,JSON.stringify(context)]);
  const active=Number((await s.query<{n:string}>("SELECT count(*) n FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND state='running'",[s.tenantId,job.workspace_id,id])).rows[0]!.n);
  const max=definition.maxConcurrentRuns??1;
  const state=max===0?'skipped':active>=max?(definition.queue?.enabled===false?'skipped':'queued'):'running';
  await s.query('UPDATE jobs.job_runs SET repair_number=$4,repair_context=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,job.workspace_id,runId,number,JSON.stringify(context)]);
  row.repair_number=number;row.repair_context=context;row.cycle_started_at=state==='running'?rt.now():null;
  row.tasks=row.tasks.filter(t=>!chosen.includes(t.taskId));row.state=state;row.finished_at=state==='skipped'?rt.now():null;row.cancel_requested_at=null;row.stop_reason=null;row.failure_code=null;
  // Job's ETag also serializes repair admissions; already admitted runs retain their contexts.
  await s.query('UPDATE jobs.jobs SET revision=revision+1,tick_failures=0,retry_after=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3',[s.tenantId,job.workspace_id,id]);
  job.revision++;
  await indexUpsert(s,{workspaceId:job.workspace_id,kind:'job',id,version:String(job.revision),title:job.definition.name,snippet:job.definition.description?.slice(0,300)||'job',ownerSubjectId:job.owner_subject_id,updatedAt:rt.now(),sourceRevision:job.revision,authorization:{revalidateCheck:'job'}});
  if(state==='running')recordEvent(row,'onStart',rt.now());
  if(state==='skipped')recordEvent(row,'onFailure',rt.now());
  await saveRun(s,row);await progress(rt,s,job,row,c);
  const result=runView(s,row);
  await audit(s,i,id,'job.run.repair',c,{runId,repair:number,tasks:chosen,configurationRevision:context.configurationRevision,jobRevision:job.revision});
  await finishIdempotent(s,i.principal.subjectId,'job.run.repair',key,payload,result);
  return result;
}
