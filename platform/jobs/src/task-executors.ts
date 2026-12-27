import { unwrap, createFilesService } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { JobGitSource, JobTask, ResourceRef, ProblemCode, RuntimeSelection } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { Runtime, Context } from './runtime.ts';
import type { RunRow } from './store.ts';
import { taskParameters, scriptArguments } from './settings.ts';
import { activeContext } from './run-context.ts';

export interface TaskTarget { kind:'query'|'versioned_pipeline'|'notebook'|'declarative'|'python_script'|'visual_preparation'; ref:ResourceRef; revision?:number;runtime?:RuntimeSelection;path?:string;
  /** Git Notebook (JOB-07): the commit sought; other execution tasks use the same. */
  commit?:string }
/** Git code task: job, execution, Git settings and commit already fixed by another task of the same execution. */
export interface TaskGitContext { jobId:string; runId:string; source:JobGitSource|undefined; commit:string|null }
function pinned(task:JobTask,selected:RuntimeSelection){
 if(task.runtime&&digest(task.runtime)!==digest(selected))throw unsupported('tasks.runtime');
 return selected;
}
const value = <T>(v:{ok:true;value:T}|{ok:false;refusal:Refusal}):T=>{if(!v.ok)throw v.refusal;return v.value;};
const terminal = new Set(['succeeded','failed','canceled','expired']);
const unsupported = (field:string)=>new Refusal(422,'capability_unsupported',[{field,reason:'unsupported'}]);
const hidden = ()=>new Refusal(404,'not_found');
const cause=(code:string|null|undefined):ProblemCode=>code&&isValid('JobRunTask',{taskId:'cause',execution:null,state:'failed',failureCode:code})?code as ProblemCode:'invalid_transition';
const scoped = (s:TenantSession,i:ResolvedIdentity,r:ResourceRef)=>{if(r.tenantId!==s.tenantId||r.workspaceId!==i.principal.workspaceId)throw hidden();};

/** The first start fixes the objeto/verson; retry never solves a reused name again. */
export async function resolveTaskTarget(rt:Runtime,s:TenantSession,i:ResolvedIdentity,task:JobTask,c:Context,git?:TaskGitContext):Promise<TaskTarget>{
  if(task.kind==='query'){
    scoped(s,i,task.query);
    // latestVersion (R2A, SQL-05): the latest version saved at the beginning of the execution; from there the execution is set on it, as the one fixed.
    const q=unwrap(await rt.queries.get(s,i,task.query.id,task.latestVersion?null:task.query.version,c));
    if(q.state!=='published')throw new Refusal(409,'invalid_transition');
    const runtime=await rt.queries.runtimeFor(s,i,q.ref.id,q.ref.version,{...c,...(task.runtime?{runtime:task.runtime}:{})});
    return {kind:'query',ref:q.ref,runtime};
  }
  if(task.kind==='notebook'){
    if(task.notebook.source==='GIT'){
      // DAT-248 (JOB-07): The code comes from the provider at the beginning of the execution (git credentials of those who run) on an ephemeral notebook.
      if(!git?.source)throw new Refusal(400,'invalid_schema',[{field:'tasks.notebook.source',reason:'invalid'}]);
      if(!rt.git||!rt.notebooks)throw new Refusal(503,'dependency_unavailable',[],{message:'Running code from a Git provider needs Git folders, which this installation does not have turned on.'});
      const out=await rt.git.notebook(s,i,{jobId:git.jobId,runId:git.runId,taskId:task.id,source:git.source,path:task.notebook.path,commit:git.commit},c);
      const doc=unwrap(await rt.notebooks.get(s,i,out.ref.id,out.ref.version,c));
      return {kind:'notebook',ref:doc.version.ref,commit:out.commit,runtime:pinned(task,doc.runtime??{name:'python-3.12',version:'1'})};
    }
    if(!rt.catalog||!rt.notebooks)throw new Refusal(503,'dependency_unavailable');
    const entry=unwrap(await rt.catalog.resolveWorkspacePath(s,i,task.notebook.path,c));
    if(entry.kind!=='notebook')throw hidden();
    const doc=unwrap(await rt.notebooks.get(s,i,entry.ref.id,null,c));
    return {kind:'notebook',ref:doc.version.ref,runtime:pinned(task,doc.runtime??{name:'python-3.12',version:'1'})};
  }
  if(task.kind==='python_script'){
    // Python script (JOB-01): the .py of workspace on the path; the first start fixes the file (id) and the revision running.
    if(task.pythonScript.source==='GIT')throw unsupported('pythonScript.source');
    if(!rt.catalog||!rt.notebooks)throw new Refusal(503,'dependency_unavailable');
    const entry=unwrap(await rt.catalog.resolveWorkspacePath(s,i,task.pythonScript.path,c));
    if(entry.kind!=='file')throw hidden();
    const file=unwrap(await createFilesService(rt.catalog).get(s,i,entry.ref.id,c));
    if(file.language!=='python')throw new Refusal(422,'capability_unsupported',[{field:'pythonScript.path',reason:'unsupported'}],{message:`${file.name} is not a Python file (.py).`});
    return {kind:'python_script',ref:{...file.ref,version:String(file.revision)},path:task.pythonScript.path,runtime:pinned(task,task.runtime??{name:'python-3.12',version:'1'})};
  }
  // DAT-281 (VDP-02): Visual data prep Schedule. The recipe is reread at each occurrence (valuing the newest save version);
  // The runtime is Run all, no choice in the task.
  if(task.kind==='visual_preparation'){
    if(task.runtime)throw unsupported('tasks.runtime');
    const recipe=await rt.pipelines.visualPrep.get(s,i,task.visualPreparation.id,c);
    if(!recipe.canRun)throw new Refusal(403,'forbidden',[{field:'visualPreparation.id',reason:'denied'}]);
    return {kind:'visual_preparation',ref:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'pipeline',id:recipe.id,version:recipe.version},revision:recipe.revision};
  }
  if('pipelineId' in task.pipeline){
    const p=await rt.pipelines.declarative.get(s,i,task.pipeline.pipelineId,c);
    if(p.definition.mode!=='triggered')throw unsupported('pipeline.mode');
    return {kind:'declarative',ref:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'pipeline',id:p.id,version:String(p.revision)},revision:p.revision,runtime:pinned(task,{name:p.definition.runtime.id,version:p.definition.runtime.version})};
  }
  scoped(s,i,task.pipeline);
  const p=value(await rt.pipelines.getVersion(s,i,task.pipeline.id,task.pipeline.version,c));
  if(p.state!=='published')throw new Refusal(409,'invalid_transition');
  return {kind:'versioned_pipeline',ref:task.pipeline,revision:p.revision,runtime:pinned(task,{name:p.runtime.id,version:p.runtime.version})};
}

/** Loop over this task: {input} in the values of the parameters turns the value of iteration. */
export const withInput=<T>(params:T,input:string):T=>JSON.parse(JSON.stringify(params??{}),(_key,value)=>typeof value==='string'?value.split('{{input}}').join(input):value);
export async function startTask(rt:Runtime,s:TenantSession,i:ResolvedIdentity,row:RunRow,task:JobTask,target:TaskTarget,attempt:number,c:Context,iteration?:{index:number;input:string}):Promise<ResourceRef>{
  const active=activeContext(row);
  if(iteration)task=task.kind==='notebook'?{...task,notebook:{...task.notebook,parameters:withInput(task.notebook.parameters??{},iteration.input)}}:task.kind==='python_script'?{...task,pythonScript:{...task.pythonScript,parameters:withInput(task.pythonScript.parameters??[],iteration.input)}}:'parameters' in task?{...task,parameters:withInput(task.parameters,iteration.input)} as JobTask:task;
  const ctx={...c,serverless:'automated' as const,...(active.definition.compute?.kind==='pool'?{computePoolId:active.definition.compute.poolId}:{})};
  const key=`job-${digest({run:row.run_id,task:task.id,attempt,...(iteration?{iteration:iteration.index}:{})}).slice(7)}`;
  if(task.kind==='query'){
    if(await rt.queries.inTrash(s,row.workspace_id,target.ref.id))throw new Refusal(409,'query_in_trash');
    const saved=unwrap(await rt.queries.get(s,i,target.ref.id,target.ref.version,ctx));
    return value(await rt.queries.run(s,i,{query:target.ref,parameters:taskParameters(active.definition,task.parameters,saved.parameters.schema.columns),budget:task.budget},key,{...ctx,...(task.runtime?{runtime:task.runtime}:{})})).run.ref;
  }
  if(task.kind==='notebook'){
    if(!rt.notebooks)throw new Refusal(503,'dependency_unavailable');
    const doc=unwrap(await rt.notebooks.get(s,i,target.ref.id,target.ref.version,ctx));
    pinned(task,doc.runtime??{name:'python-3.12',version:'1'});
    const execution=unwrap(await rt.notebooks.execute(s,i,target.ref.id,{version:target.ref.version,parameters:taskParameters(active.definition,task.notebook.parameters??{})},doc.revision,key,ctx));
    return execution.ref;
  }
  if(task.kind==='python_script'){
    if(!rt.notebooks)throw new Refusal(503,'dependency_unavailable');
    // The revision fixed at the first start is the one that runs; file edited after this refuses with 409, as the version of the notebook.
    const execution=unwrap(await rt.notebooks.files.execute(s,i,target.ref.id,{revision:Number(target.ref.version),parameters:scriptArguments(active.definition,task.pythonScript.parameters??[]),...(target.runtime&&!(target.runtime.name==='python-3.12'&&target.runtime.version==='1')?{runtime:target.runtime}:{})},key,ctx,{path:target.path??task.pythonScript.path}));
    return execution.ref;
  }
  if(task.kind==='visual_preparation')return (await rt.pipelines.visualPrep.run(s,i,target.ref.id,target.revision!,key,ctx)).ref;
  if('pipelineId' in task.pipeline){
    const p=await rt.pipelines.declarative.get(s,i,target.ref.id,ctx);
    if(p.definition.mode!=='triggered')throw unsupported('pipeline.mode');
    const u=await rt.pipelines.declarative.start(s,i,p.id,{fullRefresh:task.pipeline.fullRefresh},target.revision!,key,ctx);
    return {tenantId:s.tenantId,workspaceId:row.workspace_id,kind:'declarative-update',id:u.id,version:'1'};
  }
  if(!('parameters' in task))throw hidden();
  return value(await rt.pipelines.start(s,i,target.ref.id,{version:target.ref.version,parameters:taskParameters(active.definition,task.parameters),budget:task.budget},target.revision!,key,ctx)).ref;
}

export interface TaskProgress { state:'running'|'succeeded'|'failed'|'canceled'|'timed_out'; failureCode:ProblemCode|null }
export async function observeTask(rt:Runtime,s:TenantSession,i:ResolvedIdentity,target:TaskTarget,execution:ResourceRef,c:Context,advance=true):Promise<TaskProgress>{
  if(execution.kind==='run'){
    const r=value(await rt.runs.getRun(s,i,execution.id,c));
    if(!terminal.has(r.state))return {state:'running',failureCode:null};
    return {state:r.state==='succeeded'?'succeeded':r.state==='canceled'?'canceled':value(await rt.runs.timedOut(s,i,execution.id,c))?'timed_out':'failed',failureCode:r.failure?.code??(r.state==='expired'?'lease_expired':r.state==='succeeded'?null:'invalid_transition')};
  }
  if(execution.kind==='notebook-execution'){
    if(!rt.notebooks)throw new Refusal(503,'dependency_unavailable');
    let e=unwrap(await rt.notebooks.execution(s,i,target.ref.id,execution.id,c));
    const next=e.cells.findIndex(cell=>cell.state==='pending');
    if(advance&&e.state==='running'&&next>=0&&e.cells.slice(0,next).every(cell=>cell.state==='succeeded'))e=unwrap(await rt.notebooks.advance(s,i,target.ref.id,execution.id,{},e.revision,`job-nb-${execution.id}-${e.revision}`,c));
    const failed=e.cells.find(cell=>['failed','expired','canceled'].includes(cell.state));
    const timedOut=failed?.run?value(await rt.runs.timedOut(s,i,failed.run.id,c)):false;
    return {state:timedOut?'timed_out':e.state,failureCode:e.state==='failed'?(timedOut?'lease_expired':cause(failed?.failureCode)):null};
  }
  if(execution.kind==='file-execution'){
    if(!rt.notebooks)throw new Refusal(503,'dependency_unavailable');
    const e=unwrap(await rt.notebooks.files.execution(s,i,target.ref.id,execution.id,c));
    if(e.state==='running')return {state:'running',failureCode:null};
    const timedOut=e.run&&e.state!=='succeeded'?value(await rt.runs.timedOut(s,i,e.run.id,c)):false;
    return {state:e.state==='succeeded'?'succeeded':e.state==='canceled'?'canceled':timedOut?'timed_out':'failed',failureCode:e.state==='succeeded'||e.state==='canceled'?null:timedOut?'lease_expired':cause(e.failureCode==='script_error'?'function_error':e.failureCode)};
  }
  if(execution.kind==='declarative-update'){
    await rt.pipelines.declarative.getUpdate(s,i,target.ref.id,execution.id,c);
    await rt.pipelines.declarative.reconcile(s,i.principal.workspaceId,execution.id,c,advance);
    const e=await rt.pipelines.declarative.getUpdate(s,i,target.ref.id,execution.id,c);
    const timedOut=e.state==='failed'&&await rt.pipelines.declarative.timedOut(s,i,target.ref.id,execution.id,c);
    return {state:e.state==='completed'?'succeeded':timedOut?'timed_out':e.state==='failed'?'failed':e.state==='canceled'?'canceled':'running',failureCode:e.state==='failed'?(timedOut?'lease_expired':cause(e.failureCode)):null};
  }
  let e=value(await rt.pipelines.getExecution(s,i,execution.id,c));
  const observed=value(await rt.pipelines.observeExecution(s,i,execution.id,c));
  if((advance||observed.terminalOnly)&&e.state==='running'&&observed.readyToAdvance)e=value(await rt.pipelines.advance(s,i,execution.id,{retryFailed:false},e.revision,`job-pipeline-${execution.id}-${e.revision}`,c));
  return {state:e.state==='failed'&&observed.timedOut?'timed_out':e.state,failureCode:e.state==='failed'?observed.failureCode??'invalid_transition':null};
}

export async function cancelTask(rt:Runtime,s:TenantSession,row:RunRow,execution:ResourceRef,i:ResolvedIdentity|null,c:Context):Promise<boolean>{
  const active=activeContext(row),caller={subjectId:active.run_as,subjectKind:active.run_as_kind};
  if(execution.kind==='notebook-execution')return (await rt.notebooks?.cancelCoordinatedExecution(s,row.workspace_id,execution.id,caller,c))??true;
  if(execution.kind==='file-execution')return (await rt.notebooks?.files.cancelCoordinated(s,row.workspace_id,execution.id,caller,c))??true;
  if(execution.kind==='declarative-update')return (await rt.pipelines.declarative.cancelCoordinatedExecution(s,row.workspace_id,execution.id,caller,c))??true;
  if(execution.kind==='pipeline-execution')return (await rt.pipelines.cancelCoordinatedExecution(s,row.workspace_id,execution.id,caller,c))??true;
  if(!i){const state=await rt.runs.cancelRevoked(s,row.workspace_id,execution.id,caller,c);return !state||!terminal.has(state);}
  const found=await rt.runs.getRun(s,i,execution.id,c);
  if(!found.ok)return true;
  if(terminal.has(found.value.state))return false;
  if(['committing','cancel_requested'].includes(found.value.state))return true;
  const stopped=await rt.runs.cancel(s,i,execution.id,{reason:'user',expectedRevision:found.value.revision},{...c,key:`job-cancel-${row.run_id}-${execution.id}`,ifMatch:found.value.revision});
  return !stopped.ok||!terminal.has(stopped.value.run.state);
}
