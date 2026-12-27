// Job detail and creation on the real Jobs API. A job is created together with its first task (the server needs at least
// one); afterwards it can be edited (name, description, tags, trigger, tasks), run, paused, resumed, cancelled and deleted. Every write
// carries If-Match with the revision read just before and an Idempotency-Key.
import {S} from '../core/store.js';
import {jobsApi} from '../services/jobs-api.js';
import {taskId,triggerBodies,triggerText,queryTask,parseJobTags,parametersJson,parametersFromJson,cloneName} from '../services/job-bodies.js';
import {phrase, t} from '../core/i18n.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {renderOverlay} from '../shell/render.js';
import {esc,focus} from '../core/utils.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {activityApi,favoriteKey} from '../services/activity-api.js';
import {jobTags} from '../services/job-tags.js';
import {personLabel,loadPeople} from '../services/people.js';
import {declarativePipelines} from '../services/declarative-pipelines.js';
import {notebookTask,pythonScriptTask,scriptParametersText,pipelineTask,visualPrepTask,taskExtras,TASK_TYPE_OF,parameterRows,forEachBody} from '../services/job-bodies.js';
import {runView} from '../services/runs-api.js';
import {JC,JCI,JCS} from './job-config.js';
import {OP,OPI,OPS} from './object-permissions.js';
import {RRS} from './run-repair.js';
import {runRepairDialog} from './run-repair.js';
import {jobPanelModal} from '../components/job-detail.js';
import {openRun} from './runs.js';
import {forgetLineage} from '../components/lineage-section.js';
import {setUrlParams} from '../services/url-state.js';
import {bundleApi,bundleError} from '../services/bundle-api.js';
const sessions=new Map();
let readController,serial=0,pollTimer;
const clone=value=>structuredClone(value);
const defaultJobName=()=>{const d=new Date(),p=n=>String(n).padStart(2,'0');return phrase`New Job ${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;};
const createState=key=>({key,status:'idle',supported:true,job:null,notebooks:[],runs:null,runsStatus:'idle',isNew:key==='new-job',draftJobId:'',tab:'Tasks',nameDraft:key==='new-job'?defaultJobName():'',dirtyScopes:[],saving:false,error:null,newSchedule:null,editingName:false,favorite:false,collapsed:{},zoom:1,runsBefore:'',runsPage:1});
export function jobDetailState(){return S.ui.jobDetail||=createState('new-job');}
const active=u=>S.ui.jobDetail===u&&S.ui.route==='jobs-and-pipelines'&&(S.ui.params?.id===u.key||u.key==='new-job'&&S.ui.params?.create==='job');
const paint=u=>{if(active(u)){render();if(S.ui.overlay?.type==='jobDetailPanel')renderOverlay();}};
export const jobPaint=paint;
export function flushJobDetailDraft(){return true;}
export function cancelJobDetail(){serial++;readController?.abort();readController=null;clearTimeout(pollTimer);return true;}
// Saved trigger as a form draft: the minute/hour/day cron shapes the Simple form writes, anything else as Advanced.
// A trigger of the scheduler (DAT-278): every N seconds or weeks as Simple, Continuous and File arrival with their fields.
const savedTrigger=trigger=>{const base={triggerType:'Scheduled',scheduleType:'Simple',interval:'5',unit:'minutes',cron:''};if(trigger.kind==='periodic')return {...base,interval:String(trigger.interval),unit:trigger.unit};if(trigger.kind==='continuous')return {...base,triggerType:'Continuous'};return {...base,triggerType:'File arrival',url:trigger.url,minTime:trigger.minTimeBetweenTriggersSeconds?String(trigger.minTimeBetweenTriggersSeconds):'',waitAfter:trigger.waitAfterLastChangeSeconds?String(trigger.waitAfterLastChangeSeconds):''};};
const planText=draft=>{const plan=triggerBodies(draft);return plan.trigger?triggerText(plan.trigger):label(plan.schedule);};
const scheduleFromSaved=(schedule,trigger)=>{if(trigger?.kind)return savedTrigger(trigger);const cron=schedule?.cron||'',m=/^(\*|\*\/(\d+)) \* \* \* \*$/.exec(cron),h=/^0 (\*|\*\/(\d+)) \* \* \*$/.exec(cron),d=/^0 0 (\*|\*\/(\d+)) \* \*$/.exec(cron),pick=(x,unit)=>({scheduleType:'Simple',interval:x[2]||'1',unit,cron:''});return m?pick(m,'minutes'):h?pick(h,'hours'):d?pick(d,'days'):{scheduleType:'Advanced',interval:'5',unit:'minutes',cron:cron};};
const label=schedule=>{if(!schedule)return '';const m=/^(\*|\*\/(\d+)) \* \* \* \*$/.exec(schedule.cron),h=/^0 (\*|\*\/(\d+)) \* \* \*$/.exec(schedule.cron),d=/^0 0 (\*|\*\/(\d+)) \* \*$/.exec(schedule.cron),every=(x,unit)=>x[1]==='*'?phrase`Every ${phrase(unit)}`:phrase`Every ${x[2]} ${phrase(unit)}s`;return m?every(m,'minute'):h?every(h,'hour'):d?every(d,'day'):schedule.cron+' ('+(schedule.timezone||'UTC')+')';};
// A run of this job as a row of the shared runs table (same view as the Runs page).
// Run as: the e-mail from the workspace directory (GET /v1/principals), the same one the Runs page shows (runAsName), never the internal id.
const projectRun=(run,job)=>runView({...run.raw,jobName:job?.name||'',jobId:job?.id||'',type:'job',runAsName:run.raw?.runAs?personLabel(run.raw.runAs):null});
const projectJob=job=>({id:job.id,name:job.name,owner:job.owner,runAs:job.config?.runAs?personLabel(job.config.runAs):job.owner,type:'Job',description:job.description||'',tags:job.tags||[],parameters:parameterRows(job.config?.parameters),schedule:job.trigger?triggerText(job.trigger):job.schedule?label(job.schedule):'',scheduleState:job.scheduleState,nextRunAt:job.nextRunAt,etag:job.etag,revision:job.revision,raw:job,
 tasks:job.tasks.map(t=>({id:t.id,name:t.id,taskType:TASK_TYPE_OF[t.kind]||'Query',queryId:t.kind==='query'?t.query.id:'',notebookPath:t.notebook?.path||'',notebookSource:t.notebook?.source==='GIT'?'GIT':'WORKSPACE',scriptPath:t.pythonScript?.path||'',scriptArgs:scriptParametersText(t.pythonScript?.parameters),pipelineId:t.pipeline?.pipelineId||'',fullRefresh:!!t.pipeline?.fullRefresh,visualPreparationId:t.visualPreparation?.id||'',
  parameters:Object.entries(t.parameters||t.notebook?.parameters||{}).map(([key,v])=>({key,value:String(v?.value??v)})),retries:t.retries||null,notifications:t.notifications||null,metricThresholds:t.metricThresholds||null,disabled:!!t.disabled,loop:!!t.forEach,loopInputs:t.forEach?JSON.stringify(t.forEach.inputs):'',loopConcurrency:String(t.forEach?.concurrency??1)}))});
// The Lineage panel reads a saved graph: when an execution ends, it is read again to show the tables that it used.
function forgetOldLineage(u){const done=u.runs.filter(r=>r.state!=='running'&&r.state!=='cancel_requested').map(r=>r.id).join();if(u.lineageRuns===done)return;u.lineageRuns=done;forgetLineage('job',u.job.id);}
export async function jobRefreshRuns(u){return refreshRuns(u);}
async function refreshRuns(u){if(!u.job?.id)return;const id=u.job.id;u.runsStatus='loading';try{const [found]=await Promise.all([jobsApi.runs(id),loadPeople()]);const runs=found.map(run=>projectRun(run,u.job));if(u.job?.id!==id)return;u.runs=runs;u.runsStatus='success';forgetOldLineage(u);const live=runs.find(r=>r.state==='running'||r.state==='cancel_requested');u.runningRunId=live?.id||null;u.cancelRequested=live?.state==='cancel_requested';}catch(error){u.runsStatus='error';u.runsError=error.message;}
 clearTimeout(pollTimer);if(u.runningRunId&&active(u))pollTimer=setTimeout(async()=>{if(!active(u))return;await refreshRuns(u);paint(u);},2000);}
export async function loadJobDetail(){
 cancelJobDetail();const token=++serial,controller=readController=new AbortController(),p=S.ui.params||{},key=p.id||'new-job';let u=sessions.get(key);if(!u){u=createState(key);sessions.set(key,u);}S.ui.jobDetail=u;u.status='loading';u.error=null;paint(u);if(p.id&&p.run)void openRun(p.run);
 try{
  if(!p.id&&p.create!=='job')throw new Error(phrase('This creation flow is not available in this installation yet'));
  const [record,queries,favorites,pipelines,tagList,link]=await Promise.all([p.id?jobsApi.get(p.id,controller.signal):Promise.resolve(null),jobsApi.queries(controller.signal),p.id?activityApi.favoriteKeys(controller.signal).catch(()=>new Set()):Promise.resolve(new Set()),declarativePipelines.list(controller.signal).catch(()=>[]),p.id?jobTags.get(p.id,controller.signal).catch(()=>null):Promise.resolve(null),p.id?bundleApi.jobLink(p.id,controller.signal).catch(()=>null):Promise.resolve(null)]);
  if(token!==serial||controller.signal.aborted)return;
  if(record)void activityApi.record('job',p.id);
  u.favorite=!!p.id&&favorites.has(favoriteKey('job',p.id));if(p.tab==='Runs')u.tab='Runs';else if(p.id&&!p.run&&u.tab==='Runs')setUrlParams('jobs-and-pipelines',{tab:'Runs'});u.queries=queries;u.notebooks=queries;u.pipelines=pipelines.filter(item=>item.definition?.mode!=='continuous').map(item=>({id:item.id,name:item.definition?.name||item.id}));u.tagRows=tagList?tagList.tags.filter(t=>!t.system):null;u.bundle=link?.bundle||null;u.isNew=!p.id;u.job=record?projectJob(record):{type:'Job',name:u.nameDraft,tasks:[],parameters:[]};u.supported=true;
  if(record){u.nameDraft=record.name;u.scheduleLabel=u.job.schedule;await refreshRuns(u);}else{u.runs=null;u.runsStatus='idle';u.scheduleLabel=u.newSchedule?planText(u.newSchedule):'';}
  if(token!==serial||controller.signal.aborted)return;
  u.status='success';
 }catch(error){if(controller.signal.aborted||token!==serial)return;u.status='error';u.error=error.message;}
 if(token===serial)paint(u);
}
// Job deployed by a bundle (DAT-248 WSP-02), as in the reference product: UI_LOCKED locks the page (edit the source and redeploy), except the
// development deployment of your own, whose edits are also written to the YAML of its resource (Edit bundle resources). EDITABLE: disconnected.
export const bundleLocked=u=>!!u?.bundle&&u.bundle.editMode==='UI_LOCKED'&&!u.bundle.writesYaml;
const fileHref=id=>'#/editor?id=file-'+encodeURIComponent(id);
// After a save: the notification says the edit was applied to the bundle configuration and links to the YAML file.
async function toBundle(u,record,done){
 const b=u.bundle;if(!b?.writesYaml||!u.job?.id){if(done)toast(done);return;}
 try{const job=record||await jobsApi.get(u.job.id),out=await bundleApi.writeJobYaml(job.id,job.revision);u.bundle=out.link?.bundle||b;toast(t('jobs.bundle.applied',{file:b.file}),false,{placement:'side',icon:'success',title:done||undefined,link:{href:fileHref(out.file.ref.id),label:t('jobs.bundle.openSource',{file:b.file})}});}
 catch(error){toast(t('jobs.bundle.notApplied',{reason:bundleError(error)}),true);}
}
export const jobToBundle=toBundle;
// One write of an existing job: re-read for the revision, PUT the patched job, show what the server answered.
async function updateJob(u,patch,{close,done}={}){const fresh=await jobsApi.get(u.job.id),record=await jobsApi.update(fresh,patch);u.job=projectJob(record);u.nameDraft=record.name;u.scheduleLabel=u.job.schedule;u.error=null;if(close)closeScope(u,close);await toBundle(u,record,done);return record;}
export const jobUpdate=updateJob;
// The reason the server wrote is worth more than the status phrase.
const reason=error=>error.serverMessage?.trim()||error.message;
export const jobConflict=error=>error.status===409||error.status===412?phrase('This job changed somewhere else. Reload it and try again.'):reason(error);
const conflict=jobConflict;
function mark(u,scope){if(!u.dirtyScopes.includes(scope))u.dirtyScopes.push(scope);}
function closeScope(u,scope){u.dirtyScopes=u.dirtyScopes.filter(s=>s!==scope);if(scope==='task')Object.assign(u,{editTask:false,taskDraft:undefined,selectedTaskId:undefined,selectedTaskIndex:undefined,taskError:null});else{Object.assign(u,{panel:null,draft:null,scheduleDraft:undefined,scheduleError:null,descriptionDraft:undefined,tagsDraft:undefined,panelError:null});if(S.ui.overlay?.type==='jobDetailPanel'){const opener=closeOverlay();renderOverlay();focus(opener);}}paint(u);}
async function submit(fn,errorField='error'){const u=jobDetailState();if(u.saving)return;u.saving=true;u[errorField]=null;paint(u);try{await fn(u);}catch(error){u[errorField]=reason(error);}u.saving=false;paint(u);}
function action(fn){try{return fn(jobDetailState());}catch(error){const u=jobDetailState();u.error=error.message;paint(u);}}
function applySaved(u,record){const oldKey=u.key;sessions.delete(oldKey);u.job=projectJob(record);u.key=record.id;u.isNew=false;u.nameDraft=record.name;u.scheduleLabel=u.job.schedule;u.newSchedule=null;u.dirtyScopes=[];u.runs=[];u.runsStatus='success';sessions.set(u.key,u);S.ui.jobDetail=u;location.hash='#/jobs-and-pipelines?id='+encodeURIComponent(u.key);}
const JD_BASE={
 async jobDetailCopyId(el){const id=el.dataset.value||'';if(!id)return;try{await navigator.clipboard.writeText(id);toast(phrase('Job ID copied'));}catch{toast(phrase('Copy is unavailable in this browser'),true);}},
 jobDetailTab(el){const u=jobDetailState();if(!['Tasks','Runs'].includes(el.dataset.value))return;u.tab=el.dataset.value;setUrlParams('jobs-and-pipelines',{tab:u.tab==='Runs'?'Runs':''});paint(u);},
 jobDetailAddTask(el){return action(u=>{if(u.editTask){paint(u);return;}u.taskDraft={name:'',taskType:['Query','Notebook','Python script','Pipeline'].includes(el?.dataset?.value)?el.dataset.value:'Query',queryId:'',notebookPath:'',notebookSource:'WORKSPACE',scriptPath:'',scriptArgs:'',pipelineId:'',fullRefresh:false,parameters:[]};u.editTask=true;u.selectedTaskId=null;u.selectedTaskIndex=null;mark(u,'task');paint(u);});},
 jobDetailSelectTask(el){return action(u=>{const tasks=u.job?.tasks;if(!Array.isArray(tasks))throw new Error(phrase('Unsupported tasks format'));const index=Number(el.dataset.index),task=tasks[index];if(!task)throw new Error(phrase('Task no longer exists'));u.taskDraft={...clone(task),existingId:u.isNew?undefined:task.id,readOnly:u.isNew||bundleLocked(u)};u.selectedTaskId=task.id;u.selectedTaskIndex=index;u.editTask=true;paint(u);});},
 jobDetailEditName(el){const u=jobDetailState();if(bundleLocked(u))return;u.editingName=true;paint(u);focus('.job-detail-title-form input');document.querySelector('.job-detail-title-form input')?.select();},
 async jobDetailFavorite(){const u=jobDetailState();if(u.isNew||!u.job?.id)return;const on=!u.favorite;u.favorite=on;paint(u);try{await activityApi.setFavorite('job',u.job.id,on);}catch(error){u.favorite=!on;paint(u);toast(error.message,true);}},
 jobDetailSection(el){const u=jobDetailState(),key=el.dataset.value,open=key in u.collapsed?!u.collapsed[key]:key!=='advanced';u.collapsed[key]=open;paint(u);},
 jobDetailZoom(el){const u=jobDetailState(),kind=el.dataset.value;u.zoom=kind==='zoomIn'?Math.min(2,(u.zoom||1)+0.25):kind==='zoomOut'?Math.max(0.5,(u.zoom||1)-0.25):1;paint(u);},
 // Loop over this task: turns the task into a loop (Inputs and Concurrency in the editor) or back into a single task.
 jobDetailLoopTask(){return action(u=>{const d=u.taskDraft;if(!u.editTask||!d||d.readOnly||d.taskType==='Pipeline'||d.taskType==='Visual data prep')return;d.loop=!d.loop;d.loopInputs??='';d.loopConcurrency??='1';mark(u,'task');paint(u);});},
 jobDetailCloneTask(){return action(u=>{const d=u.taskDraft;if(!u.editTask||!d?.existingId)return;u.taskDraft={name:d.name+'_copy',taskType:d.taskType,queryId:d.queryId,notebookPath:d.notebookPath,notebookSource:d.notebookSource,scriptPath:d.scriptPath||'',scriptArgs:d.scriptArgs||'',pipelineId:d.pipelineId,fullRefresh:d.fullRefresh,parameters:clone(d.parameters||[]),retries:clone(d.retries),notifications:clone(d.notifications),metricThresholds:clone(d.metricThresholds),loop:!!d.loop,loopInputs:d.loopInputs||'',loopConcurrency:d.loopConcurrency||'1'};u.selectedTaskId=null;u.selectedTaskIndex=null;mark(u,'task');paint(u);});},
 // UI | JSON of the task parameters: the rows become one JSON object and back; JSON that does not parse keeps the JSON open with the reason.
 jobDetailParamsMode(el){const u=jobDetailState(),d=u.taskDraft,mode=el.dataset.value==='json'?'json':'ui';if(!d||d.readOnly||(d.paramsMode||'ui')===mode)return;try{if(mode==='json')d.paramsJson=parametersJson(d.parameters);else d.parameters=parametersFromJson(d.paramsJson);d.paramsMode=mode;u.taskError=null;}catch(error){u.taskError=error.message;}paint(u);},
 jobDetailSidebar(){const u=jobDetailState();u.sidebarCollapsed=!u.sidebarCollapsed;paint(u);focus('.job-detail-collapse-sidebar');},
 // Clone (menu of the job): dialog with the name of the copy; the copy is created from the job read just before.
 jobDetailCloneOpen(el){const u=jobDetailState();if(u.isNew||!u.job?.id)return;closeOverlay();openOverlay('jobDetailClone',el);Object.assign(S.ui.overlay,{name:cloneName(u.job.name),error:null,saving:false});renderOverlay();focus('.job-clone-name');document.querySelector('.job-clone-name')?.select();},
 jobDetailRunsPage(el){const u=jobDetailState(),p=Number(el.dataset.value);if(Number.isInteger(p)&&p>=1){u.runsPage=p;paint(u);}},
 jobDetailCancelTask(){return closeScope(jobDetailState(),'task');},
 jobDetailLegacyPanel(el){return action(u=>{const which=el.dataset.value;if(!['schedule','description'].includes(which))return;if(which==='description'){u.panel='description';u.descriptionDraft=u.job.description||'';mark(u,'description');paint(u);return;}u.panel='schedule';if(u.scheduleDraft===undefined)u.scheduleDraft=u.isNew?(u.newSchedule?clone(u.newSchedule):{scheduleType:'Simple',interval:'5',unit:'minutes',cron:''}):scheduleFromSaved(u.job.raw?.schedule,u.job.raw?.trigger);mark(u,'schedule');paint(u);});},

 jobDetailRetry:loadJobDetail,
 async jobDetailRetryRuns(){const u=jobDetailState();await refreshRuns(u);paint(u);},
 async jobDetailRun(){const u=jobDetailState();try{if(!u.job?.raw)throw new Error(phrase('Create the job before running it'));u.saving=true;paint(u);const fresh=await jobsApi.get(u.job.id);await jobsApi.run(fresh);u.tab='Runs';setUrlParams('jobs-and-pipelines',{tab:'Runs'});u.saving=false;u.error=null;await refreshRuns(u);paint(u);}catch(error){u.saving=false;u.error=conflict(error);paint(u);}},
 async jobDetailCancelRun(){const u=jobDetailState();if(!u.runningRunId||u.cancelRequested||u.saving||!u.job?.raw)return;u.saving=true;paint(u);try{const fresh=await jobsApi.get(u.job.id);await jobsApi.cancelRun(fresh,u.runningRunId);u.error=null;toast(phrase('Cancel requested'));await refreshRuns(u);}catch(error){u.error=conflict(error);}u.saving=false;paint(u);},
 jobDetailMenu(el){const u=jobDetailState();if(u.isNew)return;openOverlay('jobDetailMenu',el);renderOverlay();},
 jobDetailDeleteOpen(el){const u=jobDetailState();if(u.isNew||bundleLocked(u))return;closeOverlay();openOverlay('jobDetailDelete',el);Object.assign(S.ui.overlay,{error:null,saving:false});renderOverlay();},
 // Disconnect from source (the reference product): confirmation with the red Disconnect; the job page edits the job until the next deploy.
 jobDetailDisconnectOpen(el){const u=jobDetailState();if(u.bundle?.editMode!=='UI_LOCKED')return;closeOverlay();openOverlay('jobDetailDisconnect',el);Object.assign(S.ui.overlay,{error:null,saving:false});renderOverlay();},
 jobDetailOverlayClose(){const opener=closeOverlay();renderOverlay();focus(opener);},
 async jobDetailDeleteTask(){return submit(async u=>{const id=u.taskDraft?.existingId,tasks=u.job?.raw?.tasks||[];if(!id)return;if(tasks.length<2)throw new Error(phrase('A job needs at least one task. Delete the job instead.'));await updateJob(u,{tasks:tasks.filter(t=>t.id!==id)},{close:'task',done:phrase('Task deleted')});},'taskError');},
 async jobDetailRemoveSchedule(){return submit(async u=>{if(!u.job?.raw?.schedule&&!u.job?.raw?.trigger)return;await updateJob(u,{schedule:null},{close:'schedule',done:phrase('Trigger removed')});});},
 async jobDetailSchedule(el){const u=jobDetailState(),verb=el.dataset.value;if(!['pause','resume'].includes(verb)||!u.job?.raw||u.saving)return;u.saving=true;paint(u);try{const fresh=await jobsApi.get(u.job.id),record=await jobsApi.setState(fresh,verb);u.job=projectJob(record);u.scheduleLabel=u.job.schedule;u.error=null;await toBundle(u,record,verb==='pause'?phrase('Schedule paused'):phrase('Schedule resumed'));}catch(error){u.error=conflict(error);}u.saving=false;paint(u);}
};
export const jobLegacyPanel=el=>JD_BASE.jobDetailLegacyPanel(el);
export const jobRunNow=()=>JD_BASE.jobDetailRun();
export const JD={...JD_BASE,...JC,...OP};
// Overlays of the job page: the menu of the header and the confirmation of the delete.
const popover=body=>`<div class="popover" role="menu" data-pop-root tabindex="-1">${body}</div>`;
export function jobDetailOverlay(o){
 if(o.type==='jobDetailPanel'){const u=jobDetailState();return jobPanelModal(u.job,u);}
 if(o.type==='jobDetailRepair')return runRepairDialog(o);
 if(o.type==='jobDetailRunMenu')return popover(`<button class="menu-item" role="menuitem" data-a="jobDetailRunNow">${phrase`Run now`}</button><button class="menu-item" role="menuitem" data-a="jobDetailRunSettings">${phrase`Run now with different settings`}</button>`);
 if(o.type==='jobDetailMenu'){const locked=bundleLocked(jobDetailState());return popover(`<button class="menu-item" role="menuitem" data-a="jobDetailCloneOpen">${phrase`Clone`}</button><button class="menu-item" role="menuitem" data-a="jobDetailDeleteOpen" ${locked?`disabled title="${esc(t('jobs.bundle.lockedTitle'))}"`:''}>${phrase`Delete job`}</button>`);}
 if(o.type==='jobDetailDisconnect'){const u=jobDetailState(),b=u.bundle||{};return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="job-disconnect-title"><header><h2 id="job-disconnect-title">${esc(t('jobs.bundle.disconnectTitle'))}</h2><button class="icon-btn" data-a="jobDetailOverlayClose" aria-label="${esc(t('jobs.close'))}">×</button></header><form data-submit="jobDetailDisconnect"><p>${esc(t('jobs.bundle.disconnectText',{job:u.job?.name||'',name:b.name||t('jobs.bundle.someBundle'),target:b.target||''}))}</p>${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="jobDetailOverlayClose">${esc(t('jobs.cancel'))}</button><button class="btn danger" type="submit" ${o.saving?'disabled':''}>${esc(o.saving?t('jobs.working'):t('jobs.bundle.disconnectAction'))}</button></footer></form></section></div>`;}
 if(o.type==='jobDetailClone')return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="job-clone-title"><header><h2 id="job-clone-title">${esc(t('jobs.cloneTitle'))}</h2><button class="icon-btn" data-a="jobDetailOverlayClose" aria-label="${esc(t('jobs.close'))}">×</button></header><form data-submit="jobDetailCloneConfirm"><label class="form-field"><span>${esc(t('jobs.cloneNameLabel'))}</span><input class="job-clone-name" name="name" value="${esc(o.name||'')}" data-in="jobDetailCloneName" maxlength="4096" required autocomplete="off"></label><p>${esc(t('jobs.cloneNote'))}</p>${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="jobDetailOverlayClose">${esc(t('jobs.cancel'))}</button><button class="btn primary" type="submit" ${o.saving?'disabled':''}>${esc(o.saving?t('jobs.working'):t('jobs.cloneAction'))}</button></footer></form></section></div>`;
 if(o.type==='jobDetailDelete')return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="job-delete-title"><header><h2 id="job-delete-title">${phrase`Delete job`}</h2><button class="icon-btn" data-a="jobDetailOverlayClose" aria-label="${phrase`Close`}">×</button></header><form data-submit="jobDetailDeleteConfirm"><p>${phrase`Delete`} <strong>${esc(jobDetailState().job?.name||phrase('this job'))}</strong>${phrase`? Its schedule stops and it leaves the Jobs list. Run history is kept for audit.`}</p>${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="jobDetailOverlayClose">${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving?'disabled':''}>${o.saving?phrase('Working…'):phrase('Delete')}</button></footer></form></section></div>`;
 return '';
}
const JDI_BASE={
 jobDetailParamsJson(el){const d=jobDetailState().taskDraft;if(d&&!d.readOnly)d.paramsJson=el.value;},
 jobDetailCloneName(el){const o=S.ui.overlay;if(o?.type==='jobDetailClone')o.name=el.value;},
 jobDetailName(el,event){const u=jobDetailState();u.nameDraft=el.value;if(event?.type==='change'&&el.form&&el.value.trim())el.form.requestSubmit();},
 jobDetailRunsBefore(el,event){if(event?.type!=='change')return;const u=jobDetailState();u.runsBefore=el.value;u.runsPage=1;paint(u);},
 jobDetailField(el){return action(u=>{const field=el.dataset.field,isSchedule=el.closest('form')?.dataset.submit==='jobDetailSaveSchedule';if(isSchedule){if(!['scheduleType','interval','unit','cron','timezone','triggerType','url','minTime','waitAfter'].includes(field))return;u.scheduleDraft||={};u.scheduleDraft[field]=el.value;if(['scheduleType','triggerType'].includes(field))paint(u);}else{if(!['taskName','taskType','queryId','notebookPath','notebookSource','scriptPath','scriptArgs','pipelineId','fullRefresh','loopInputs','loopConcurrency'].includes(field)||u.taskDraft?.readOnly)return;u.taskDraft||={parameters:[]};u.taskDraft[field==='taskName'?'name':field]=field==='fullRefresh'?el.checked:el.value;if(field==='taskType'||field==='notebookSource')paint(u);}});}
};
export const JDI={...JDI_BASE,...JCI,...OPI};
const JDS_BASE={
 async jobDetailCloneConfirm(form){const o=S.ui.overlay,u=jobDetailState();if(o?.type!=='jobDetailClone'||o.saving||!u.job?.id)return;o.name=String(new FormData(form).get('name')??o.name);o.saving=true;o.error=null;renderOverlay();try{const fresh=await jobsApi.get(u.job.id),copy=await jobsApi.clone(fresh,o.name);closeOverlay();toast(t('jobs.cloned'));location.hash='#/jobs-and-pipelines?id='+encodeURIComponent(copy.id);}catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=error.message;renderOverlay();focus('.job-clone-name');}},
 async jobDetailDisconnect(){const o=S.ui.overlay,u=jobDetailState();if(o?.type!=='jobDetailDisconnect'||o.saving||!u.job?.id)return;o.saving=true;o.error=null;renderOverlay();try{const fresh=await jobsApi.get(u.job.id),link=await bundleApi.disconnect(u.job.id,fresh.revision);u.bundle=link.bundle;if(u.taskDraft)u.taskDraft.readOnly=u.isNew;closeOverlay();renderOverlay();toast(t('jobs.bundle.disconnected'));paint(u);}catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=bundleError(error);renderOverlay();}},
 async jobDetailDeleteConfirm(){const o=S.ui.overlay,u=jobDetailState();if(o?.type!=='jobDetailDelete'||o.saving||!u.job?.raw)return;o.saving=true;o.error=null;renderOverlay();try{const fresh=await jobsApi.get(u.job.id);await jobsApi.remove(fresh);sessions.delete(u.key);S.ui.jobDetail=null;closeOverlay();toast(phrase('Job deleted'));location.hash='#/jobs-and-pipelines';}catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=conflict(error);renderOverlay();}},
 jobDetailSaveName(form){const f=Object.fromEntries(new FormData(form));const u=jobDetailState();u.nameDraft=String(f.name??u.nameDraft);if(u.isNew){u.editingName=false;if(u.job)u.job.name=u.nameDraft;paint(u);return;}const name=u.nameDraft.trim();if(!name){u.error=phrase('Enter a job name.');paint(u);return;}if(name===u.job.name){u.editingName=false;paint(u);return;}u.editingName=false;return submit(async u=>{await updateJob(u,{name},{done:phrase('Job renamed')});});},
 jobDetailSaveDescription(form){const f=Object.fromEntries(new FormData(form));return submit(async u=>{u.descriptionDraft=String(f.description??'');if(u.descriptionDraft.length>4000)throw new Error(phrase('The description has up to 4,000 characters.'));await updateJob(u,{description:u.descriptionDraft},{close:'description',done:phrase('Description saved')});},'panelError');},
 jobDetailSaveTags(form){const f=Object.fromEntries(new FormData(form));return submit(async u=>{u.tagsDraft=String(f.tags??'');const tags=parseJobTags(u.tagsDraft);await updateJob(u,{tags},{close:'tags',done:phrase('Tags saved')});},'panelError');},
 jobDetailSaveTask(form){const f=Object.fromEntries(new FormData(form));return submit(async u=>{if(u.taskDraft?.paramsMode==='json')u.taskDraft.parameters=parametersFromJson(String(f.paramsJson??u.taskDraft.paramsJson??''));const draft={...u.taskDraft,name:String(f.taskName??u.taskDraft?.name??''),queryId:String(f.queryId??u.taskDraft?.queryId??''),notebookPath:String(f.notebookPath??u.taskDraft?.notebookPath??''),notebookSource:String(f.notebookSource??u.taskDraft?.notebookSource??'WORKSPACE'),scriptPath:String(f.scriptPath??u.taskDraft?.scriptPath??''),scriptArgs:String(f.scriptArgs??u.taskDraft?.scriptArgs??''),pipelineId:String(f.pipelineId??u.taskDraft?.pipelineId??''),loopInputs:String(f.loopInputs??u.taskDraft?.loopInputs??''),loopConcurrency:String(f.loopConcurrency??u.taskDraft?.loopConcurrency??'1')},name=u.nameDraft.trim();if(!name)throw new Error(phrase('Name the job first.'));if(!draft.name.trim())throw new Error(phrase('Task name is required'));const built=buildTask(u,draft,u.taskDraft?.existingId||taskId(draft.name));if(!u.isNew){const existing=u.job.raw.tasks,fixed=u.taskDraft?.existingId;if(!fixed&&existing.some(t=>t.id===built.id))throw new Error(phrase('A task with this name already exists.'));const next=fixed?{...stripTask(existing.find(t=>t.id===fixed)),...built}:built;await updateJob(u,{tasks:fixed?existing.map(t=>t.id===fixed?next:t):[...existing,next]},{close:'task',done:fixed?phrase('Task saved'):phrase('Task added')});return;}const record=await jobsApi.create({name,task:built,schedule:u.newSchedule?{...u.newSchedule}:null});u.taskDraft=undefined;u.editTask=false;applySaved(u,record);toast(phrase('Job created'));},'taskError');},
 jobDetailSaveSchedule(form){const f=Object.fromEntries(new FormData(form));const u=jobDetailState();if(f.triggerType==='None (manual)'){if(u.isNew){u.newSchedule=null;u.scheduleLabel='';if(u.job)u.job.schedule='';closeScope(u,'schedule');return;}if(!u.job?.raw?.schedule&&!u.job?.raw?.trigger){closeScope(u,'schedule');return;}return submit(async u=>{await updateJob(u,{schedule:null},{close:'schedule',done:phrase('Trigger removed')});},'scheduleError');}if(!u.isNew){try{const draft={...u.scheduleDraft,...f};triggerBodies(draft);return submit(async u=>{await updateJob(u,{schedule:draft},{close:'schedule',done:phrase('Trigger saved')});},'scheduleError');}catch(error){u.scheduleError=error.message;paint(u);return;}}try{const draft={...u.scheduleDraft,...f};u.scheduleLabel=planText(draft);u.newSchedule=draft;u.job.schedule=u.scheduleLabel;closeScope(u,'schedule');}catch(error){u.scheduleError=error.message;paint(u);}}
};

export const JDS={...JDS_BASE,...JCS,...OPS,...RRS};
// One task of the request: a SQL query, a notebook, a Python script or a pipeline, with the retries, notifications, metric thresholds and disabled flag it carries.
function buildTask(u,draft,id){
 if(draft.loop&&draft.taskType==='Pipeline')throw new Error(t('jobs.loopPipeline'));
 if(draft.loop&&draft.taskType==='Visual data prep')throw new Error(t('jobs.loopVisualPrep'));
 const extras={retries:draft.retries,notifications:draft.notifications,metricThresholds:draft.metricThresholds,disabled:draft.disabled,forEach:draft.loop?forEachBody(draft.loopInputs,draft.loopConcurrency):undefined};
 // Source Git provider (JOB-07): the code comes from the job's Git settings, fetched at the start of each run.
 if(draft.taskType==='Notebook'){if(draft.notebookSource==='GIT'&&!u.job?.raw?.config?.gitSource)throw new Error(t('jobs.gitSourceMissing'));return notebookTask({id,path:draft.notebookPath,source:draft.notebookSource,parameters:draft.parameters,...extras});}
 if(draft.taskType==='Python script')return pythonScriptTask({id,path:draft.scriptPath,args:draft.scriptArgs,...extras});
 if(draft.taskType==='Visual data prep')return visualPrepTask({id,visualPreparationId:draft.visualPreparationId,...extras});
 if(draft.taskType==='Pipeline')return pipelineTask({id,pipelineId:draft.pipelineId,fullRefresh:draft.fullRefresh,...extras});
 const query=(u.queries||[]).find(q=>q.id===draft.queryId);if(!query)throw new Error(phrase('Select a saved query'));
 return {...queryTask({id,query:query.ref,parameters:draft.parameters}),...taskExtras(extras)};
}
const stripTask=task=>{const {query,notebook,pythonScript,pipeline,visualPreparation,parameters,budget,retries,notifications,metricThresholds,disabled,forEach,kind,...rest}=task;return rest;};
// Job title: when leaving the field without change it is returned to text; Escape discards draft.
document.addEventListener('focusout',event=>{const el=event.target;if(!el?.matches?.('.job-detail-title-form input'))return;const u=S.ui.jobDetail;if(!u?.editingName||u.saving)return;setTimeout(()=>{if(!u.editingName||u.saving)return;u.editingName=false;if(!u.isNew)u.nameDraft=u.job?.name??u.nameDraft;paint(u);},0);});
document.addEventListener('keydown',event=>{const el=event.target;if(event.key!=='Escape'||!el?.matches?.('.job-detail-title-form input'))return;const u=S.ui.jobDetail;if(!u)return;event.preventDefault();u.editingName=false;if(!u.isNew)u.nameDraft=u.job?.name??u.nameDraft;paint(u);});
