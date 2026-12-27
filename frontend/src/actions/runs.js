import {phrase} from '../core/i18n.js';
import {friendlyError} from '../real/friendly.js';
import {activityApi} from '../services/activity-api.js';
import {S} from '../core/store.js';
import {runsApi,FINAL_STATES,RUN_STATES,runView,isWorkflowRun} from '../services/runs-api.js';
import {DEFAULT_RUN_COLUMNS,toggleColumn} from '../components/runs-table.js';
import {jobsListService} from '../services/jobs-list-service.js';
import {jobsApi} from '../services/jobs-api.js';
import {loadPeople,personLabel} from '../services/people.js';
import {permissionsApi} from '../services/permissions-api.js';
import {RR,RRI} from './run-repair.js';
import {focus} from '../core/utils.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';

let request,detailRequest;
const describe=error=>friendlyError(error);
const pad=n=>String(n).padStart(2,'0'),local=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
// As in the reference, the standard interval is the last 48 hours, ending in the next full hour.
function defaultRange(){const end=new Date();end.setMinutes(0,0,0);end.setHours(end.getHours()+1);const start=new Date(end);start.setDate(start.getDate()-2);return {start:local(start),end:local(end)};}
export const runsState=()=>S.ui.runs||={status:'idle',items:[],error:null,page:1,cursors:[undefined],nextCursor:null,runStatus:'',runId:'',name:'',runAs:'',type:'job',errorCode:'',columns:[...DEFAULT_RUN_COLUMNS],menu:null,menuQuery:'',columnsOpen:false,options:{names:[],runAs:[],errorCodes:[]},detail:null,...defaultRange()};
let optionsRequest;
// Names, people and error codes offered by the filter menus. Names come from the jobs and pipelines list, people from the principals of the workspace.
async function loadOptions(){
 const u=runsState();if(u.optionsLoaded)return;u.optionsLoaded=true;optionsRequest?.abort();const c=optionsRequest=new AbortController();
 try{
  const [items,people]=await Promise.all([jobsListService.list({signal:c.signal}).catch(()=>[]),permissionsApi.principals('',c.signal).then(r=>r.items.filter(p=>p.kind==='human')).catch(()=>[])]);
  if(c.signal.aborted)return;
  u.options.names=[...new Set(items.map(item=>item.name).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  u.options.runAs=people.map(p=>({id:p.id,label:p.displayName||p.id}));
 }catch{u.optionsLoaded=false;}
 if(active())render();
}
const collectCodes=u=>{const set=new Set(u.options.errorCodes);for(const run of u.items){const code=runView(run).errorCode;if(code)set.add(code);}u.options.errorCodes=[...set].sort();};
const filtersOf=u=>({name:u.name,runAs:u.runAs,type:u.type||'all',errorCode:u.errorCode,runId:u.runId.trim(),start:u.start,end:u.end});
// The Runs list drawer and job execution details page (#/jobs-and-pipelines?id=<job>&run=<execution>) read the same state.
const active=()=>S.ui.route==='runs'||S.ui.route==='jobs-and-pipelines'&&!!S.ui.params?.id&&!!S.ui.params?.run;
export function cancelRuns(){request?.abort();detailRequest?.abort();request=detailRequest=null;}
// Type filter as in reference: the list opens in "Jobs" (asset_type=jobs in URL); "All" and "Pipelines" stay in the URL when switching.
const ASSET_TYPES={all:'all',jobs:'job',pipelines:'pipeline'};
const assetParam=type=>Object.keys(ASSET_TYPES).find(key=>ASSET_TYPES[key]===type)||'jobs';
function syncAssetType(){const u=runsState(),p=new URLSearchParams(S.ui.params||{});p.set('asset_type',assetParam(u.type));S.ui.params=Object.fromEntries(p);history.replaceState(null,'',location.pathname+location.search+'#/runs?'+p);}
export async function loadRuns({enter=false}={}){
 const u=runsState();
 if(enter){cancelRuns();Object.assign(u,{page:1,cursors:[undefined],detail:null,runId:'',menu:null,columnsOpen:false,type:ASSET_TYPES[S.ui.params?.asset_type]||'job',...defaultRange()});syncAssetType();void loadOptions();}
 request?.abort();const controller=request=new AbortController(),current=()=>active()&&request===controller;
 u.status='loading';u.error=null;render();
 const wanted=enter&&S.ui.params.id?S.ui.params.id:null;
 if(wanted)void openRun(wanted,{result:S.ui.params.result==='1'});
 try{const page=await runsApi.list({cursor:u.cursors[u.page-1],status:u.runStatus||undefined,filters:filtersOf(u),signal:controller.signal});if(!current())return;Object.assign(u,{items:page.items,nextCursor:page.nextCursor,serverFiltered:page.serverFiltered,status:'ready'});collectCodes(u);}
 catch(error){if(controller.signal.aborted||!current())return;Object.assign(u,{items:[],nextCursor:null,status:'error',error:describe(error)});}
 if(current())render();
}
export async function openRun(id,{result=false}={}){
 const u=runsState();detailRequest?.abort();const controller=detailRequest=new AbortController(),current=()=>active()&&detailRequest===controller;
 u.detail={id,status:'loading'};render();
 // Run as: the e-mail of the workspace directory (such as the Runs list and the job Runs tab), never internal id.
 try{const [found]=await Promise.all([runsApi.get(id,controller.signal),loadPeople(controller.signal).catch(()=>{})]);if(!current())return;const run=found.run.runAs&&!found.run.runAsName?{...found.run,runAsName:personLabel(found.run.runAs)}:found.run;u.detail={id,status:'ready',run,etag:found.etag};void activityApi.record('run',id);}
 catch(error){if(controller.signal.aborted||!current())return;u.detail={id,status:'error',error:describe(error)};}
 if(current()){render();if(result&&u.detail.run)await loadResult();}
}
// The run whose result is read: the query run itself, or for a job run the run of one of its query tasks (the first
// succeeded one unless a task was picked up). A job run has no result of its own: GET /v1/results/{job run} is 404.
const resultRunOf=(run,picked)=>{if(!isWorkflowRun(run))return run.ref.id;const runs=(run.tasks||[]).filter(task=>task.state==='succeeded'&&task.execution?.kind==='run').map(task=>task.execution.id);return runs.includes(picked)?picked:runs[0]||null;};
async function loadResult(cursor,picked){
 const d=runsState().detail;if(!d?.run)return;
 const run=resultRunOf(d.run,picked??d.resultRun);if(!run){d.result=null;d.actionError=null;if(active())render();return;}
 if(run!==d.resultRun)cursor=undefined;
 try{d.actionError=null;d.resultRun=run;d.result=await runsApi.result(run,cursor);}catch(error){d.result=null;d.actionError=describe(error);}
 if(active())render();
}
const guard=fn=>async(...args)=>{const d=runsState().detail;try{await fn(...args);}catch(error){if(d)d.actionError=describe(error);}if(active())render();};
export const RUA={
 runsRetry(){return loadRuns();},
 runsClearDate(el){if(['start','end'].includes(el.dataset.value)){runsState()[el.dataset.value]='';render();}},
 runsMenu(el){const u=runsState(),key=el.dataset.value;if(!['name','runAs','runStatus','errorCode'].includes(key))return;u.menu=u.menu===key?null:key;u.menuQuery='';u.columnsOpen=false;render();if(u.menu&&key!=='runStatus')focus('[data-focus="runs-menu-search"]');},
 runsPick(el){const u=runsState(),field=el.dataset.field,value=el.dataset.value;if(!['name','runAs','runStatus','errorCode'].includes(field))return;if(field==='runStatus'&&value&&!RUN_STATES.includes(value))return;u[field]=value;u.menu=null;u.menuQuery='';u.page=1;u.cursors=[undefined];return loadRuns();},
 runsColumnsMenu(){const u=runsState();u.columnsOpen=!u.columnsOpen;u.menu=null;render();},
 runsColumn(el){const u=runsState();u.columns=toggleColumn(u.columns,el.dataset.value);render();},
 // Run again: starts the job of this run once more (Run now with the settings saved in the job).
 async runsAgain(){const d=runsState().detail;const jobId=d?.run&&runView(d.run).jobId;if(!jobId)return;try{const fresh=await jobsApi.get(jobId);await jobsApi.run(fresh);toast(phrase('Run started'));await loadRuns();}catch(error){d.actionError=describe(error);}render();},
 ...RR,
 runsOpen(el){return openRun(el.dataset.id);},
 runsClose(){detailRequest?.abort();runsState().detail=null;render();},
 runsPage(el){const u=runsState(),page=Number(el.dataset.value);if(page<1||page===u.page)return;if(page>u.page){if(!u.nextCursor)return;u.cursors[page-1]=u.nextCursor;}u.page=page;return loadRuns();},
 runsRefresh(){return openRun(runsState().detail.id);},
 runsCopyId(){const id=runsState().detail?.run?.ref.id;if(id)navigator.clipboard?.writeText(id).then(()=>toast(phrase('Run ID copied')),()=>toast(phrase('Copy is unavailable in this browser'),true));},
 runsCancel:guard(async()=>{const d=runsState().detail;if(!d?.run||FINAL_STATES.includes(d.run.state))throw Error(phrase('This run can no longer be canceled.'));const result=await runsApi.cancel(d.run,d.etag);Object.assign(d,{run:result.run,etag:result.etag});}),
 runsAttempt:guard(async el=>{const d=runsState().detail;d.attempt=await runsApi.attempt(d.run,d.run.attemptIds[Number(el.dataset.index)]);}),
 runsResult(el){return loadResult(undefined,el?.dataset?.run);},
 jobsRunChartStatus(el){const status=({Failed:'failed',Succeeded:'succeeded',Canceled:'canceled',Running:'running'})[el.dataset.value];if(!status)return;const u=runsState();u.runStatus=u.runStatus===status?'':status;u.page=1;u.cursors=[undefined];return loadRuns();},
 runsResultMore(){return loadResult(runsState().detail?.result?.page?.nextCursor);},
};
export const RUI={
 ...RRI,
 runsStart(el,event){if(event?.type!=='change')return;runsState().start=el.value;render();},runsEnd(el,event){if(event?.type!=='change')return;runsState().end=el.value;render();},
 // Run ID is a filter of the list (sent to the server) and, when it matches a run exactly, also opens its details.
 runsId(el,event){const u=runsState();u.runId=el.value;if(event?.type!=='change')return;u.page=1;u.cursors=[undefined];return loadRuns();},
 runsType(el){const u=runsState();u.type=['job','pipeline'].includes(el.value)?el.value:'all';u.page=1;u.cursors=[undefined];syncAssetType();return loadRuns();},
 runsMenuQuery(el){const u=runsState();u.menuQuery=el.value;render();focus('[data-focus="runs-menu-search"]');const input=document.querySelector('[data-focus="runs-menu-search"]');if(input){input.setSelectionRange?.(el.value.length,el.value.length);}},
};
document.addEventListener('click',event=>{const u=S.ui.runs;if(S.ui.route!=='runs'||!u||(!u.menu&&!u.columnsOpen)||event.target.closest('.runs-status-wrap,.runs-columns-cell'))return;u.menu=null;u.columnsOpen=false;render();});
document.addEventListener('keydown',event=>{const u=S.ui.runs;if(event.key==='Escape'&&S.ui.route==='runs'&&(u?.menu||u?.columnsOpen)){u.menu=null;u.columnsOpen=false;render();}});
window.addEventListener('job-run-repaired',()=>{if(active())void loadRuns();});
