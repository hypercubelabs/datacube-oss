import { Refusal } from '@datacube/contracts-ts';
import type { JobTask, JobRunTask } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { Runtime,Context } from './runtime.ts';
import type { RunRow } from './store.ts';
import { resolveTaskTarget,startTask,observeTask,cancelTask } from './task-executors.ts';
import type { TaskTarget, TaskProgress } from './task-executors.ts';
import { insertAttempt,loadAttempt,runCommit,saveAttempt,taskEvent } from './task-attempts.ts';
import type { TaskAttempt } from './task-attempts.ts';
import { activeContext,cycleStartedAt } from './run-context.ts';

export async function advanceTasks(rt:Runtime,s:TenantSession,i:ResolvedIdentity,row:RunRow,c:Context):Promise<void>{
  const active=activeContext(row);
  const gitOf=async(task:JobTask)=>task.kind==='notebook'&&task.notebook.source==='GIT'?{jobId:row.job_id,runId:row.run_id,source:active.definition.gitSource,commit:await runCommit(s,row)}:undefined;
  const begin=async(task:JobTask,attempt:number,target?:TaskTarget|null)=>{
    // Recycle Bin Query: the job continues to exist and the task fails with the right reason. Without this the resolution
    // (which does not see consultation in Recycle Bin) answered not_found before startTask check.
    if(task.kind==='query'&&task.query.workspaceId===row.workspace_id&&await rt.queries.inTrash(s,row.workspace_id,task.query.id))throw new Refusal(409,'query_in_trash');
    const resolved=target??await resolveTaskTarget(rt,s,i,task,c,await gitOf(task));
    const execution=task.forEach?null:await startTask(rt,s,i,row,task,resolved,attempt,c);
    const document:JobRunTask={taskId:task.id,execution,state:'running',attempt,startedAt:rt.now().toISOString(),finishedAt:null,nextRetryAt:null,failureCode:null,...(resolved.commit?{gitCommit:resolved.commit}:{}),
      ...(task.forEach?{iterations:task.forEach.inputs.map((input,index)=>({index,input,execution:null,state:'pending' as const,failureCode:null}))}:{})};
    const a:TaskAttempt={target:resolved,document,events:{},stop_requested:false,repair_number:row.repair_number??0};
    taskEvent(row,task,a,'onStart',rt.now());await insertAttempt(s,row,a);
    if(task.forEach){await loop(task,document,a);a.document={...document};await saveAttempt(s,row,a);}
    const index=row.tasks.findIndex(t=>t.taskId===task.id);
    if(index<0)row.tasks.push(document);else row.tasks[index]=document;
  };
  // Loop over this task: observes live iterations and starts pending up to the concurrency limit.
  // All rotate; the task ends when none is alive and fails if any has failed.
  const loop=async(task:JobTask,link:JobRunTask,a:TaskAttempt):Promise<TaskProgress|null>=>{
    const its=link.iterations??[];
    for(const it of its)if(it.execution&&['running','cancel_requested'].includes(it.state)){
      const r=await observeTask(rt,s,i,a.target!,it.execution,c,true);
      if(r.state!=='running'){it.state=r.state;it.failureCode=r.failureCode;}
    }
    if(!a.stop_requested){
      let running=its.filter(it=>['running','cancel_requested'].includes(it.state)).length;
      for(const it of its){
        if(running>=(task.forEach?.concurrency??1))break;
        if(it.state!=='pending')continue;
        it.execution=await startTask(rt,s,i,row,task,a.target!,link.attempt??1,c,{index:it.index,input:it.input});it.state='running';running++;
      }
    }
    if(its.some(it=>['running','cancel_requested'].includes(it.state)||(!a.stop_requested&&it.state==='pending')))return null;
    const failed=its.find(it=>['failed','timed_out','canceled'].includes(it.state));
    for(const it of its)if(it.state==='pending'){it.state='canceled';}
    if(!failed)return {state:'succeeded',failureCode:null};
    return {state:failed.state==='timed_out'?'timed_out':failed.state==='canceled'?'canceled':'failed',failureCode:failed.failureCode??'invalid_transition'};
  };
  const stopLoop=async(link:JobRunTask):Promise<boolean>=>{
    let pending=false;
    for(const it of link.iterations??[]){
      if(it.state==='pending'){it.state='canceled';continue;}
      if(!it.execution||!['running','cancel_requested'].includes(it.state))continue;
      const live=await cancelTask(rt,s,row,it.execution,i,c);
      it.state=live?'cancel_requested':'canceled';pending||=!!live;
    }
    return pending;
  };
  for(const task of active.definition.tasks){
    const link=row.tasks.find(t=>t.taskId===task.id);
    if(link&&['succeeded','skipped'].includes(link.state))continue;
    if(!link){
      if(task.disabled){row.tasks.push({taskId:task.id,execution:null,state:'skipped'});continue;}
      await begin(task,(row.repair_context?.attemptFloor[task.id]??0)+1);return;
    }
    let a=await loadAttempt(s,row,task.id,link.attempt??1);
    if(!a){
      // Occurrence started before upgrade; the old types already have fixed reference.
      a={target:await resolveTaskTarget(rt,s,i,task,c,await gitOf(task)),document:{...link},events:{},stop_requested:false};
      await insertAttempt(s,row,a);
    }
    if(link.state==='retry_wait'){
      if(link.nextRetryAt&&rt.now().getTime()<Date.parse(link.nextRetryAt))return;
      await begin(task,(link.attempt??1)+1,a.target);return;
    }
    if((!link.execution&&!link.iterations)||!a.target)throw new Error('unexecuted attempt captured');
    const elapsed=(rt.now().getTime()-Date.parse(link.startedAt??cycleStartedAt(row)!.toISOString()))/1000;
    const timeout=task.timeoutSeconds??task.metricThresholds?.timeoutSeconds??0;
    const expired=timeout>0&&elapsed>=timeout;
    let result:TaskProgress=a.stop_requested?{state:'running' as const,failureCode:null}:link.iterations?(await loop(task,link,a))??{state:'running',failureCode:null}:await observeTask(rt,s,i,a.target,link.execution!,c,!expired);
    const warning=task.metricThresholds?.rules[0]?.value;
    if(result.state==='running'&&warning&&elapsed>warning)taskEvent(row,task,a,'onDurationWarning',rt.now());
    if(a.stop_requested||(expired&&result.state==='running')){
      a.stop_requested=true;
      const pending=link.iterations?await stopLoop(link):await cancelTask(rt,s,row,link.execution!,i,c);
      if(pending){link.state='cancel_requested';a.document={...link};await saveAttempt(s,row,a);return;}
      result={state:'timed_out' as const,failureCode:'lease_expired' as const};
    }
    if(result.state==='running'){await saveAttempt(s,row,a);return;}
    link.state=result.state;link.failureCode=result.failureCode;link.finishedAt=rt.now().toISOString();
    const max=task.retries?.max??0;
    const cycleAttempt=(link.attempt??1)-(row.repair_context?.attemptFloor[task.id]??0);
    const retry=['failed','timed_out'].includes(result.state)&&!['policy_revoked','not_found','forbidden','unauthenticated','revision_conflict'].includes(result.failureCode??'')&&(result.state!=='timed_out'||task.retries?.retryOnTimeout===true)&&(max===-1||cycleAttempt<=max);
    a.document={...link};
    taskEvent(row,task,a,result.state==='succeeded'?'onSuccess':'onFailure',rt.now(),retry);
    await saveAttempt(s,row,a);
    if(retry){link.state='retry_wait';link.nextRetryAt=new Date(rt.now().getTime()+(task.retries?.minIntervalSeconds??0)*1000).toISOString();return;}
    if(result.state!=='succeeded'){row.state='failed';row.failure_code=result.failureCode??'invalid_transition';row.finished_at=rt.now();return;}
  }
  const incomplete=row.definition.tasks.some(task=>!task.disabled&&!row.tasks.some(link=>link.taskId===task.id&&['succeeded','skipped'].includes(link.state)));
  row.state=incomplete||row.tasks.some(t=>['failed','timed_out','canceled'].includes(t.state))?'succeeded_with_failures':'succeeded';row.finished_at=rt.now();
}
