import {S} from '../core/store.js';
import {jobsListService} from '../services/jobs-list-service.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {JOBS_COLUMNS,JOBS_DEFAULT_COLUMNS} from '../components/jobs-list.js';
import {jobsApi} from '../services/jobs-api.js';
import {declarativePipelines} from '../services/declarative-pipelines.js';
import {ingestionApi} from '../services/ingestion-api.js';
import {setUrlParams} from '../services/url-state.js';
import {activityApi} from '../services/activity-api.js';
let currentRead;
const defaults=()=>({tab:'jobs-list',status:'idle',items:[],error:null,createExpanded:true,page:1,columns:[...JOBS_DEFAULT_COLUMNS],query:'',assetType:'all',access:'accessible_by_me',tags:[],runAs:[],menus:{}});
export function jobsState(){return S.ui.jobs||=defaults();}
const jobView=()=>S.ui.route==='jobs-and-pipelines'&&!S.ui.params.id&&!S.ui.params.create;
// The list of executions only lives in #/runs (E6-11): the old address of the Runs tab here redirects (core/route-redirects.js).
const activeView=jobView;
// All / Jobs / Pipelines Filter at address (?asset_type=pipelines): "Manage ingestion connectors" opens the list already in Pipelines (E6-09).
const ASSET_TYPES=['all','jobs','pipelines'];
export function cancelJobs(){currentRead?.abort();currentRead=null;}
export async function loadJobs({enter=false}={}){
 const u=jobsState();if(!activeView()){cancelJobs();return;}u.tab='jobs-list';if(enter)u.assetType=ASSET_TYPES.includes(S.ui.params?.asset_type)?S.ui.params.asset_type:'all';currentRead?.abort();const c=currentRead=new AbortController();Object.assign(u,{status:'loading',items:[],error:null});render();
 try{const items=await jobsListService.list({...u,signal:c.signal});if(c!==currentRead||!jobView())return;Object.assign(u,{items,status:'success'});}
 catch(e){if(c.signal.aborted||c!==currentRead)return;Object.assign(u,{items:[],status:'error',error:e.message});}
 if(c===currentRead&&activeView())render();
}
function closeMenus(){jobsState().menus={};}
function picker(el){const field=el.dataset.menu;if(S.ui.overlay?.type==='jobsPicker'&&S.ui.overlay.field===field)return JA.jobsCloseMenu();const u=jobsState();let options;try{options=jobsListService.options(field);}catch(e){toast(e.message,true);return;}openOverlay('jobsPicker',el);Object.assign(S.ui.overlay,{field,query:'',options,multiple:['tags','runAs','names'].includes(field)});u.menus={[field]:true};render();focus('#jobs-option-query');}
export const JA={
 jobsTab(el){location.hash=el.dataset.value==='jobs-recent-runs'?'#/runs?asset_type=jobs':'#/jobs-and-pipelines';},
 jobsNameSort(){const u=jobsState();u.sortDirection=u.sortDirection==='descending'?'ascending':'descending';return loadJobs();},
 jobsToggleCreate(){const u=jobsState();u.createExpanded=!u.createExpanded;render();},
 jobsMenu(el){if(el.dataset.menu==='columns'){if(S.ui.overlay?.type==='jobsListColumns')return JA.jobsCloseMenu();openOverlay('jobsListColumns',el);jobsState().menus={columns:true};render();return;}if(el.dataset.menu==='create'){if(S.ui.overlay?.type==='jobsCreate')return JA.jobsCloseMenu();openOverlay('jobsCreate',el);jobsState().menus={create:true};render();return;}return picker(el);},
 jobsPickerSelect(el){const o=S.ui.overlay;if(o?.type!=='jobsPicker'||!o.options.some(v=>v.id===el.dataset.value&&!v.disabled))return;const scope=jobsState(),value=el.dataset.value;if(o.multiple){const old=scope[o.field]||[];scope[o.field]=old.includes(value)?old.filter(v=>v!==value):[...old,value];}else scope[o.field]=scope[o.field]===value?'':value;scope.page=1;return loadJobs();},
 jobsPickerClear(){const o=S.ui.overlay;if(o?.type!=='jobsPicker')return;const scope=jobsState();scope[o.field]=o.multiple?[]:'';scope.page=1;return loadJobs();},
 jobsCloseMenu(options={}){const opener=closeOverlay();closeMenus();render();if(options?.restoreFocus!==false)focus(opener);},
 jobsCreateKind(el){closeOverlay();closeMenus();location.hash=el.dataset.value==='ingestion'?'#/data-ingestion':'#/jobs-and-pipelines?create='+encodeURIComponent(el.dataset.value);},
 // Ingestion pipeline: Opens the connector page in Data Ingestion, the only place where it is kept.
 jobsOpen(el){if(el.dataset.kind==='ingestion'){location.hash='#/data-ingestion?connectors=true&id='+encodeURIComponent(el.dataset.id);return;}location.hash=el.dataset.kind==='pipeline'?'#/jobs-and-pipelines?pipeline='+encodeURIComponent(el.dataset.id):'#/jobs-and-pipelines?id='+encodeURIComponent(el.dataset.id);},
 jobsRetry:loadJobs,
 jobsPage(el){const p=Number(el.dataset.value),u=jobsState();if(!Number.isInteger(p)||p<1)return;u.page=p;render();},
 jobsColumn(el){const k=el.dataset.value,u=jobsState();if(!JOBS_COLUMNS.some(([c])=>c===k)||k==='name')return;u.columns=u.columns.includes(k)?u.columns.filter(c=>c!==k):[...u.columns,k];render();renderOverlay();},
 // Favor: optimistic on line, undo if the server refuses.
 async jobsFavorite(el){
  const u=jobsState(),kind={job:'job',pipeline:'pipeline',ingestion:'connector'}[el.dataset.kind];
  const type={job:'Job',pipeline:'ETL pipeline',connector:'Ingestion pipeline'}[kind];
  const item=u.items.find(row=>row.id===el.dataset.id&&row.type===type);
  if(!item||item.favoriteBusy)return;
  const on=!item.favorite;item.favorite=on;item.favoriteBusy=true;render();
  try{await activityApi.setFavorite(kind,item.id,on);if(jobView()&&u.access==='only_favorites'&&!on)return loadJobs();}
  catch(error){item.favorite=!on;toast(error.message,true);}
  finally{item.favoriteBusy=false;if(jobView())render();}
 },
 // Start: either rotate the job (read-on-the-time revision) or start updating the pipeline.
 async jobsStart(el){const id=el.dataset.id,pipeline=el.dataset.kind==='pipeline';try{
  if(el.dataset.kind==='ingestion'){
   const row=jobsState().items.find(item=>item.id===id&&item.type==='Ingestion pipeline');
   if(!row?.canStart||row.startBusy)return;
   const from=location.hash,current=()=>jobView()&&location.hash===from;
   row.startBusy=true;render();
   try{
    const connector=await ingestionApi.connector(id);
    if(!current())return;
    if(connector.adapter==='file'){
     const batch=await ingestionApi.restartObjects(connector);
     if(current())location.hash='#/data-ingestion?connectors=true&id='+encodeURIComponent(id)+(batch?'&batch='+encodeURIComponent(batch.ref.id):'&start=true');
     return;
    }
    const started=await ingestionApi.start(connector);
    if(current())location.hash='#/runs?id='+encodeURIComponent(started.ref.id)+'&kind=run';
   }finally{row.startBusy=false;if(current())render();}
   return;
  }
  if(pipeline){const found=await declarativePipelines.get(id);await declarativePipelines.start(id,false,found.etag);}else{const fresh=await jobsApi.get(id);await jobsApi.run(fresh);}toast(pipeline?phrase('Pipeline update started'):t('jobs.runStarted'));}catch(error){toast(error.status===409||error.status===412?phrase('This item changed somewhere else. Reload and try again.'):error.message,true);}},
 jobsRowMenu(el){if(S.ui.overlay?.type==='jobsRowActions'&&S.ui.overlay.id===el.dataset.id)return JA.jobsCloseMenu();openOverlay('jobsRowActions',el);Object.assign(S.ui.overlay,{id:el.dataset.id,kind:el.dataset.kind});renderOverlay();},
 jobsRowSettings(el){const o=S.ui.overlay;closeOverlay();JA.jobsOpen({dataset:{id:el.dataset.id,kind:el.dataset.kind||o?.kind}});},
 jobsRowRuns(el){const kind=el.dataset.kind;closeOverlay();location.hash=kind==='pipeline'?'#/runs?asset_type=pipelines':'#/jobs-and-pipelines?id='+encodeURIComponent(el.dataset.id)+'&tab=Runs';},
 jobsRowDelete(el){const item=jobsState().items.find(row=>row.id===el.dataset.id);closeOverlay();openOverlay('jobsDelete',el);Object.assign(S.ui.overlay,{id:el.dataset.id,kind:el.dataset.kind,name:item?.name||'this item',saving:false,error:null});render();},
 async jobsDeleteConfirm(){const o=S.ui.overlay;if(o?.type!=='jobsDelete'||o.saving)return;o.saving=true;o.error=null;renderOverlay();try{if(o.kind==='ingestion'){const found=await ingestionApi.connector(o.id);await ingestionApi.lifecycle(found,true);}else if(o.kind==='pipeline'){const found=await declarativePipelines.get(o.id);await declarativePipelines.remove(o.id,found.etag);}else{const fresh=await jobsApi.get(o.id);await jobsApi.remove(fresh);}closeOverlay();toast(o.kind==='job'?phrase('Job deleted'):phrase('Pipeline deleted'));await loadJobs();}catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=error.status===409||error.status===412?phrase('This item changed somewhere else. Reload and try again.'):error.message;renderOverlay();}},
};
export const JI={
 jobsSearch(el){const u=jobsState();u.query=el.value;u.page=1;return loadJobs();},jobsAssetType(el){const u=jobsState();u.assetType=ASSET_TYPES.includes(el.value)?el.value:'all';u.page=1;setUrlParams('jobs-and-pipelines',{asset_type:u.assetType==='all'?'':u.assetType});return loadJobs();},jobsAccess(el){const u=jobsState();u.access=el.value;u.page=1;return loadJobs();},
 jobsOptionQuery(el){if(S.ui.overlay?.type==='jobsPicker'){S.ui.overlay.query=el.value;renderOverlay();}}
};
window.addEventListener('local:state',()=>{if(!activeView())return;if(S.ui.overlay?.type==='jobsPicker'){closeOverlay();closeMenus();}loadJobs();});

document.addEventListener('keydown',event=>{const group=event.target.closest('.jobs-list-tabs');if(!group||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey)return;event.preventDefault();const tabs=[...group.querySelectorAll('[role=tab]')],i=tabs.indexOf(event.target),next=tabs[event.key==='Home'?0:event.key==='End'?tabs.length-1:(i+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length];next?.focus();next?.click();});
