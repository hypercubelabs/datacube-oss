import { digest, Refusal } from '@datacube/contracts-ts';
import type { JobCreateRequest, ParameterValues, Principal,LogicalColumn,TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { findMemberships, workspaceAdminIdentity } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, operationsFor } from '@datacube/policy';
import { executionIdentity } from '@datacube/runs';
import { jobAccess, invalid } from './runtime.ts';
import type { Runtime, Context } from './runtime.ts';
import type { JobRow, RunRow } from './store.ts';
import { activeContext } from './run-context.ts';
import { validTimeZone } from './timezone.ts';

export type Actor = Pick<Principal,'subjectId'|'subjectKind'|'purpose'>;
export const actor = (i:ResolvedIdentity):Actor => ({subjectId:i.principal.subjectId,subjectKind:i.principal.subjectKind,purpose:i.principal.purpose});
export async function resolveActor(rt:Runtime,s:TenantSession,ws:string,a:Actor) {
  return executionIdentity(s,{tenantId:s.tenantId,workspaceId:ws,...a,groups:[],sessionExpiresAt:new Date(rt.now().getTime()+300000).toISOString()},{refreshPrincipal:true});
}
/** Membership proves existence, never permission to assume another identity. */
export async function canAssignRunAs(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,ctx:Context,selfExecution=false):Promise<boolean> {
  if(i.delegate||i.principal.delegatedSubjectId)return false;
  const target=(await findMemberships(s,id,i.principal.workspaceId)).find(m=>m.state==='active');
  if(!target)return false;
  // Implicit executor of the service itself, including legacy: does not take on another subject.
  if(selfExecution&&id===i.principal.subjectId&&target.subjectKind===i.principal.subjectKind)return true;
  if(target.subjectKind==='human')return id===i.principal.subjectId&&i.principal.subjectKind==='human'
    ||i.principal.subjectKind==='human'&&!!await workspaceAdminIdentity(s,i,i.principal.workspaceId);
  const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'service_principal',id,version:String(target.revision)},operation:'use',purpose:i.principal.purpose},ctx,rt.policy);
  return decision.allow&&decision.rowFilterDigest===null;
}
export function preserveTaskRuntimes(body: JobCreateRequest, prior: JobRow) {
  for (const task of body.tasks) {
    const previous = prior.definition.tasks.find(t => t.id === task.id && t.kind === task.kind);
    if (!task.runtime && previous?.runtime) task.runtime = previous.runtime;
  }
}
function executionSettings(job: JobCreateRequest) {
  return {
    runAs: job.runAs ?? null,
    parameters: job.parameters ?? [],
    compute: job.compute ?? null,
    gitSource: job.gitSource ?? null,
    tasks: job.tasks.map(({ notifications, ...task }) => task),
  };
}
export function executionSettingsChanged(body: JobCreateRequest, prior: JobRow): boolean {
  return digest(executionSettings(body)) !== digest(executionSettings(prior.definition));
}
const notificationSettings = (job: JobCreateRequest) => [
  job.notifications, job.emailNotifications, job.tasks.map(task => [task.id, task.notifications]),
];
export function notificationSettingsChanged(body: JobCreateRequest, prior: JobRow): boolean {
  return digest(notificationSettings(body)) !== digest(notificationSettings(prior.definition));
}
/** In the issue, only what has changed is checked again: changing the name does not ask for access to what the job already uses. */
export async function validateSettings(rt:Runtime,s:TenantSession,i:ResolvedIdentity,b:JobCreateRequest,ctx:Context,prior?:JobRow):Promise<Refusal|null> {
  if(new Set(b.parameters?.map(p=>p.name)).size!==(b.parameters?.length??0))throw invalid('parameters');
  if(b.health?.durationWarningSeconds&&b.health.rules?.length&&b.health.rules[0]!.value!==b.health.durationWarningSeconds)throw invalid('health');
  if(b.compute?.kind==='serverless'&&b.compute.performanceOptimized)return new Refusal(422,'capability_unsupported',[{field:'compute.performanceOptimized',reason:'unsupported'}]);
  const runAs=b.runAs??prior?.owner_subject_id??i.principal.subjectId;
  const execution=!prior||executionSettingsChanged(b,prior);
  if(execution){
    if(prior)for(const op of operationsFor('job','manage'))if(!await jobAccess(s,i,prior,op,rt.policy))return new Refusal(404,'not_found');
    if(!await canAssignRunAs(rt,s,i,runAs,ctx,b.runAs===undefined)){
      // Whoever manages the job already sees the current identity; a new identity continues without confirming if it exists.
      if(prior&&runAs===(prior.definition.runAs??prior.owner_subject_id))return new Refusal(403,'forbidden',[],{message:'This job runs as an identity that you cannot use, so you cannot change its tasks, parameters or compute. Change Run as to yourself, or ask a workspace admin.'});
      return new Refusal(404,'not_found',[],{message:'The Run as identity does not exist or you cannot use it.'});
    }
  }
  if(execution&&b.compute?.kind==='pool'){
    const pool=await rt.runs.getComputePool(s,i,b.compute.poolId,ctx);
    if(!pool.ok)return pool.refusal;
    const {decision}=await decideAndAudit(s,i,{resource:pool.value.pool.ref,operation:'execute',purpose:i.principal.purpose},ctx,rt.policy);
    if(!decision.allow||decision.rowFilterDigest!==null)return new Refusal(404,'not_found');
  }
  // Git settings (DAT-278 JOB-07): reference valid in Git; notebook task coming from Git asks for the Git settings of the job.
  const ref=b.gitSource?.reference;
  if(ref&&(ref.kind==='commit'?!/^[0-9a-fA-F]{7,40}$/.test(ref.value):/(^[-/.])|[\s~^:?*[\\]|\.\.|@\{|\/\/|\.lock$|[/.]$/.test(ref.value)))throw invalid('gitSource.reference');
  for(const task of b.tasks){
    if(task.kind==='notebook'&&task.notebook.source==='GIT'&&!b.gitSource)throw invalid('tasks.notebook.source');
    if(task.kind==='python_script'&&task.pythonScript.source==='GIT'&&!b.gitSource)throw invalid('tasks.pythonScript.source');
    // Loop over this task (DAT-278 JOB-03): Only queries and notebooks repeat with {{input}}.
    if(task.forEach&&(task.kind==='pipeline'||task.kind==='visual_preparation'))return new Refusal(422,'capability_unsupported',[{field:'tasks.forEach',reason:'unsupported'}]);
    if(task.timeoutSeconds!==undefined&&task.metricThresholds?.timeoutSeconds!=null&&task.timeoutSeconds!==task.metricThresholds.timeoutSeconds)throw invalid('tasks.timeoutSeconds');
  }
  const notify=!prior||notificationSettingsChanged(b,prior);
  const destinations=!notify?[]:[b.notifications,...b.tasks.map(t=>t.notifications)].flatMap(n=>Object.values(n??{}).flatMap(v=>Array.isArray(v)?v:[]));
  for(const id of new Set(destinations)){
    if(!rt.notifications)return new Refusal(503,'dependency_unavailable');
    try{await rt.notifications.check(s,i,id,ctx);}catch(e){if(e instanceof Refusal&&[401,403,404].includes(e.status))return e;throw e;}
  }
  // Schedule in the chosen spindle (R2A, SQL-05): IANA zone that the server knows.
  if(b.schedule&&!validTimeZone(b.schedule.timezone))throw invalid('schedule.timezone');
  // Job E-mails (R2A, SQL-05): Only with a e-mail (SMTP) destination that savers can use; without it, refusal tells the reason.
  if(notify&&Object.values(b.emailNotifications??{}).some(list=>list.length)){
    if(!rt.notifications?.checkMail)return new Refusal(503,'dependency_unavailable',[{field:'emailNotifications',reason:'unsupported'}],{message:'Email notifications are not configured in this installation.'});
    try{await rt.notifications.checkMail(s,i,ctx);}catch(e){if(e instanceof Refusal&&[401,403,404,422].includes(e.status))return e;throw e;}
  }
  return null;
}
export function jobParameters(b:JobCreateRequest):Record<string,string>{return Object.fromEntries((b.parameters??[]).map(p=>[p.name,p.default]));}
/** Python script parameters (sys.argv), as in the reference: {{job.parameters.<name>}}, receive job parameter value. */
export function scriptArguments(b:JobCreateRequest,args:string[]):string[]{const job=jobParameters(b);return args.map(a=>a.replace(/\{\{\s*job\.parameters\.([A-Za-z0-9_.-]{1,128})\s*\}\}/g,(match,name:string)=>Object.hasOwn(job,name)?job[name]!:match));}
export function taskParameters(b:JobCreateRequest,values:ParameterValues,columns?:LogicalColumn[]):ParameterValues {
  const out={...values};
  for(const [k,value] of Object.entries(jobParameters(b))){
    const column=columns?.find(c=>c.name===k);
    if(columns&&!column)continue;
    const type=column?.type??'string';
    if(type==='boolean'){if(!['true','false'].includes(value))throw invalid('parameters');out[k]={type,value:value==='true'};}
    else if(['string','integer','decimal','double','date'].includes(type))out[k]={type,value} as TypedValue;
    else if(type==='timestamp')out[k]={type,value,timezone:column?.timezone??'UTC'};
    else throw invalid('parameters');
  }
  return out;
}
export async function runIdentity(rt:Runtime,s:TenantSession,row:RunRow,ctx:Context,authorize=true){
  const active=activeContext(row);
  if(authorize){const configured=await resolveActor(rt,s,row.workspace_id,active.run_as_author);if(!configured||!await canAssignRunAs(rt,s,configured,active.run_as,ctx,active.definition.runAs===undefined))return null;}
  return resolveActor(rt,s,row.workspace_id,{subjectId:active.run_as,subjectKind:active.run_as_kind,purpose:active.purpose});
}
