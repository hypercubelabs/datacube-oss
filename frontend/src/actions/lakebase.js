// Datacube Database Postgres actions (DAT-279, CMP-05, SHL-07) on the actual API: list, project page, create, connect (one hour token or password
// of the role owner), Suspend/Start of the computer, SQL Editor and Delete. #/lakebase?new=1 (New › Datacube Database) opens the Create project.
import {S} from '../core/store.js';
import {focus} from '../core/utils.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {toast} from '../ui/toast.js';
import {t} from '../core/i18n.js';
import {lbState,lbPath,lbHref,highlight,rowKeyOf,branchOf,branchList,sqlKey} from '../pages/lakebase.js';
import {lakebaseApi,validName,validBranchName,DEFAULT_BRANCH,restoreRange,restoreCheck,restoreAtUtc,restoreName} from '../services/lakebase.js';
import {loadCdf,cancelCdf,CDFA,CDFI,CDFS} from './lakebase-cdf.js';
import {loadPermsTab} from './permissions.js';
import {loadSyncedForProject,cancelSynced} from './catalog-synced-table.js';
import {parseTableRef,DATA_API_TRY_LIMIT,rowsToResult} from '../services/lakebase-data-api.js';
import {previewSql,exportResult,exportFileName,download} from '../services/lakebase-export.js';

const here=()=>S.ui.route==='lakebase';
let restoreTimer=null,restoreRead=null,branchesRead=null,listRead=null,projectRead=null,tablesRead=null,metricsRead=null,activityRead=null,previewRead=null,dataApiRead=null;
// The phrase of the server (Postgres or Datacube refusal) comes first, as the reference shows.
const message=error=>error?.serverMessage||error?.message||t('lakebase.error.load');

// ---- Reading ----
async function loadList(){
 const u=lbState();listRead?.abort();const ctrl=listRead=new AbortController();
 if(!u.data)u.status='loading';
 try{u.data=await lakebaseApi.list(ctrl.signal);u.status='ready';u.error=null;}
 catch(error){if(ctrl.signal.aborted)return;u.status='error';u.error=message(error);}
 if(listRead===ctrl)listRead=null;
 if(here())render();
}
async function loadProject(id){
 const u=lbState();projectRead?.abort();const ctrl=projectRead=new AbortController();
 if(u.project?.id!==id){u.project=null;u.projectStatus='loading';}
 try{u.project=await lakebaseApi.get(id,ctrl.signal);u.projectStatus='ready';u.projectError=null;}
 catch(error){if(ctrl.signal.aborted)return;u.project=null;if(error?.status===404){u.projectStatus='missing';}else{u.projectStatus='error';u.projectError=message(error);}}
 if(projectRead===ctrl)projectRead=null;
 if(!ctrl.signal.aborted&&here()&&u.path.projectId===id&&(u.path.section==='tables'||u.path.section==='data-api'))loadTables(id);
 if(!ctrl.signal.aborted&&here()&&u.path.projectId===id&&u.path.section==='monitoring')loadMetrics(id);
 if(!ctrl.signal.aborted&&here()&&u.path.projectId===id&&u.path.area==='settings'&&u.project)void loadPermsTab('lakebase_project',id,u.project.name);
 if(here())render();
}
/** The project branches (the production comes first); recharges after creating, reset, delete or change the computer. */
async function loadBranches(id){
 // A long action (create/reset/compute) can end with the user already in another project: do not abort reading it or record other branches.
 const u=lbState(),current=()=>lbState().path?.projectId===id;if(!current())return;
 branchesRead?.abort();const ctrl=branchesRead=new AbortController();
 if(u.branches?.projectId!==id)u.branches={projectId:id,status:'loading',items:[],error:null};
 try{const page=await lakebaseApi.branches(id,ctrl.signal);if(ctrl.signal.aborted||!current())return;u.branches={projectId:id,status:'ready',items:page.items,error:null};}
 catch(error){if(ctrl.signal.aborted||!current())return;u.branches={projectId:id,status:'error',items:[],error:message(error)};}
 finally{if(branchesRead===ctrl)branchesRead=null;}
 if(here()&&u.path.projectId===id&&u.path.section==='tables'&&u.path.branchId!==DEFAULT_BRANCH&&!u.tables)loadTables(id);
 if(here())render();
 watchRestoring(id);
}
// ---- Restore from history: branch is born CREATING; the screen rereads branch every few seconds until ACTIVE or FAILED ----
const RESTORE_POLL_MS=3000;
function watchRestoring(id){
 const u=lbState();clearTimeout(restoreTimer);restoreTimer=null;
 const b=u.branches;
 if(!here()||u.path?.projectId!==id||b?.projectId!==id||b.status!=='ready'||!b.items.some(x=>x.state==='CREATING'))return;
 restoreTimer=setTimeout(()=>pollRestoring(id),u.restorePollMs??RESTORE_POLL_MS);
}
async function pollRestoring(id){
 restoreTimer=null;
 const u=lbState(),project=u.project;
 if(!here()||u.path?.projectId!==id||u.branches?.projectId!==id||project?.id!==id)return;
 let ended=false;
 for(const b of u.branches.items.filter(x=>x.state==='CREATING')){
  try{
   const next=await lakebaseApi.branch(project,b);
   if(!here()||lbState().path?.projectId!==id||lbState().branches?.projectId!==id)return;
   const i=u.branches.items.findIndex(x=>x.id===b.id);if(i>=0)u.branches.items[i]=next;
   if(next.state!=='CREATING'){ended=true;if(next.state==='ACTIVE')toast(t('lakebase.restore.done',{name:next.name}),false,{placement:'side'});}
  }catch{/* Passing fault: try again in the next cycle */}
 }
 if(ended){await refreshBranches(id);return;}
 if(here())render();
 watchRestoring(id);
}
/** The project restore window (Backup & Restore). 503 (without archiving sidecar) save the motive. */
/** The window walks every WAL archive: with the Restore from open history dialog, the field max follows the new answer without deleting what the person typed. */
function refreshRestoreDialog(u,id){
 const o=S.ui.overlay;if(o?.type!=='lbRestore'||o.step!=='form'||o.busy||u.path.projectId!==id)return;
 const old=o.values.restoreMax,range=restoreRange(u.restore?.window);if(!range)return;
 if(o.values.at===old||!o.values.at){o.values.at=range.max;if(!o.values.named)o.values.name=restoreName(o.values.source,range.max);}
 o.values.restoreMax=range.max;
 const el=document.activeElement,key=el?.dataset?.focus;renderOverlay();if(key)focus(`[data-focus="${key}"]`);
}
async function loadRestoreWindow(id){
 const u=lbState();restoreRead?.abort();const ctrl=restoreRead=new AbortController();
 if(u.restore?.projectId!==id)u.restore={projectId:id,status:'loading',window:null,error:null,errorStatus:0};
 try{const window=await lakebaseApi.restoreWindow(id,ctrl.signal);if(ctrl.signal.aborted)return;u.restore={projectId:id,status:'ready',window,error:null,errorStatus:0};}
 catch(error){if(ctrl.signal.aborted)return;u.restore={projectId:id,status:'error',window:null,error:message(error),errorStatus:error?.status||0};}
 finally{if(restoreRead===ctrl)restoreRead=null;}
 if(here()&&u.path.projectId===id&&u.path.section==='restore')render();
 refreshRestoreDialog(u,id);
}
/** After a change in branches the project also changes (revision): rereads the two. */
async function refreshBranches(id){
 const u=lbState();
 try{const project=await lakebaseApi.get(id);if(u.project?.id===id){u.project=project;u.projectStatus='ready';}if(u.data)u.data={...u.data,items:u.data.items.map(x=>x.id===id?project:x)};}catch{}
 // Only tabelas/preview zero if the user is still in this project (or would not abort reading the current project).
 if(u.path?.projectId===id){tablesRead?.abort();u.tables=null;previewRead?.abort();u.preview=null;}
 await loadBranches(id);
}
// Outside the production never falls into the production: branch out of the list goes by route name and the server responds 404.
const branchParam=u=>{const want=u.path.branchId||DEFAULT_BRANCH;if(want===DEFAULT_BRANCH)return undefined;const br=u.project&&branchOf(u,u.project,want);return br?(br.isDefault?undefined:br.name):want;};
async function loadTables(id){
 const u=lbState(),br=u.project&&branchOf(u,u.project,u.path.branchId||DEFAULT_BRANCH);
 if(!id||u.project?.id!==id||!br||!u.project.access.canManage||u.project.state!=='ready'||br.compute.state!=='ACTIVE')return;
 tablesRead?.abort();const ctrl=tablesRead=new AbortController();
 const same=()=>!ctrl.signal.aborted&&u.path.projectId===id&&(u.path.branchId||DEFAULT_BRANCH)===br.name;
 u.tables={projectId:id,branch:br.name,status:'loading',data:null,error:null};if(here())render();
 try{
  const data=await lakebaseApi.tables(id,ctrl.signal,br.name);
  if(!same())return;
  u.tables={projectId:id,branch:br.name,status:'ready',data,error:null};
  void loadSyncedForProject(u.project,br.name,{onDeleted:()=>loadTables(id)});
 }catch(error){
  if(!same())return;
  u.tables={projectId:id,branch:br.name,status:'error',data:null,error:message(error)};
  if(error?.status===409)loadProject(id);
 }finally{if(tablesRead===ctrl)tablesRead=null;}
 if(here()&&u.path.projectId===id&&u.path.section==='tables')render();
}
async function loadMetrics(id){
 const u=lbState();
 if(!id||u.project?.id!==id||!u.project.access.canManage||u.project.state!=='ready'||u.project.compute.state!=='ACTIVE')return;
 metricsRead?.abort();const ctrl=metricsRead=new AbortController();
 u.metrics={projectId:id,status:'loading',data:null,error:null};if(here())render();
 try{
  const data=await lakebaseApi.metrics(id,ctrl.signal);
  if(ctrl.signal.aborted||u.path.projectId!==id)return;
  u.metrics={projectId:id,status:'ready',data,error:null};
  loadActivity(id);
 }catch(error){
  if(ctrl.signal.aborted||u.path.projectId!==id)return;
  u.metrics={projectId:id,status:'error',data:null,error:message(error)};
  if(error?.status===409)loadProject(id);
 }finally{if(metricsRead===ctrl)metricsRead=null;}
 if(here()&&u.path.projectId===id&&u.path.section==='monitoring')render();
}
async function loadActivity(id,window){
 const u=lbState();
 if(!id||u.project?.id!==id||!u.project.access.canManage||u.project.state!=='ready'||u.project.compute.state!=='ACTIVE')return;
 window=window||(u.activity?.projectId===id?u.activity.window:'hour');
 activityRead?.abort();const ctrl=activityRead=new AbortController();
 u.activity={projectId:id,window,status:'loading',data:null,error:null};if(here())render();
 try{
  const data=await lakebaseApi.activity(id,window,ctrl.signal);
  if(ctrl.signal.aborted||u.path.projectId!==id)return;
  u.activity={projectId:id,window,status:'ready',data,error:null};
 }catch(error){
  if(ctrl.signal.aborted||u.path.projectId!==id)return;
  u.activity={projectId:id,window,status:'error',data:null,error:message(error)};
 }finally{if(activityRead===ctrl)activityRead=null;}
 if(here()&&u.path.projectId===id&&u.path.section==='monitoring')render();
}
/** Preview of a relation: SELECT * ... LIMIT 100 by /statements, only for those who manage. */
async function loadPreview(table){
 const u=lbState(),project=u.project,item=u.tables?.data?.items.find(x=>[x.schema,x.name].map(encodeURIComponent).join('/')===table);
 const br=project&&branchOf(u,project,u.path.branchId||DEFAULT_BRANCH);
 if(!project||!br||!item||!project.access.canManage||br.compute.state!=='ACTIVE')return;
 const key=`${project.id}/${br.name}/${table}`;previewRead?.abort();const ctrl=previewRead=new AbortController();
 u.preview={key,status:'loading',result:null,error:null,schema:item.schema,name:item.name};render();
 try{
  const out=await lakebaseApi.run(project,previewSql(item.schema,item.name),br.name);
  if(ctrl.signal.aborted)return;
  u.preview={key,status:'ready',result:out.results[0],error:null,schema:item.schema,name:item.name};
 }catch(error){
  if(ctrl.signal.aborted)return;
  u.preview={key,status:'error',result:null,error:message(error),schema:item.schema,name:item.name};
  if(error?.status===409)loadProject(project.id);
 }finally{if(previewRead===ctrl)previewRead=null;}
 if(here())render();
}
/** The project changed on the server (new revision): Exchange on the page and list. */
function keep(project){
 const u=lbState();dataApiRead?.abort();u.dataApi=null;if(u.project?.id===project.id)u.project=project;
 tablesRead?.abort();u.tables=null;
 metricsRead?.abort();u.metrics=null;activityRead?.abort();u.activity=null;previewRead?.abort();u.preview=null;
 if(u.data)u.data={...u.data,items:u.data.items.map(x=>x.id===project.id?project:x)};
}
export function loadLakebase(){
 const u=lbState(),path=lbPath(S.ui.params),enter=!u.active;u.active=true;
 const changedProject=u.path.projectId!==path.projectId;
 const changedBranch=changedProject||(u.path.branchId||DEFAULT_BRANCH)!==(path.branchId||DEFAULT_BRANCH);
 if(changedProject){branchesRead?.abort();u.branches=null;u.lastBranch=null;}
 if(changedBranch){tablesRead?.abort();metricsRead?.abort();activityRead?.abort();previewRead?.abort();u.tables=null;u.metrics=null;u.activity=null;u.preview=null;u.tableQuery='';u.tableSelected='';cancelCdf();}
 u.path=path;u.menu=null;u.nav=false;
 if(path.area==='branch')u.lastBranch={projectId:path.projectId,name:path.branchId};
 if(enter||!u.data||path.area==='list')loadList();
 if(path.projectId&&(path.area==='branches'||u.branches?.projectId!==path.projectId||u.branches.status!=='ready'))loadBranches(path.projectId);
 if(path.projectId&&(enter||changedProject||u.projectStatus!=='ready'))loadProject(path.projectId);
 else if(path.section==='tables'||path.section==='data-api')loadTables(path.projectId);
 else if(path.section==='monitoring')loadMetrics(path.projectId);
 if(path.section==='restore'&&path.projectId)loadRestoreWindow(path.projectId);
 if(path.area==='settings'&&path.projectId&&u.project?.id===path.projectId)void loadPermsTab('lakebase_project',path.projectId,u.project.name);
 if(changedProject)u.branchTab='computes';
 // Datacube Database CDF: its own `if` after the chain above (never inside it); out of the tab, the timer and the reads stop.
 if(path.area==='branch'&&path.section==='overview'&&u.branchTab==='cdf')loadCdf();else cancelCdf();
 if(path.area==='settings'&&path.projectId){const hash=location.hash.split('#')[2];if(hash)setTimeout(()=>document.getElementById(hash)?.scrollIntoView(),50);}
 render();
 if(S.ui.params.new&&!S.ui.overlay){S.ui.params={...S.ui.params,new:''};history.replaceState(null,'',location.hash.replace(/[?&]new=1/,''));waitAndCreate();}
}
// New › Datacube Database: Open Create project when the list (with server status) arrives.
function waitAndCreate(tries=40){
 const u=lbState();
 if(!here())return;
 if(u.status==='ready'&&u.data){open('lbCreateProject',null,{},{name:'',version:u.data.host.pgVersion||''});return;}
 if(u.status==='error'||tries<=0)return;
 setTimeout(()=>waitAndCreate(tries-1),150);
}
export function cancelLakebase(){if(S.ui.lakebase)S.ui.lakebase.active=false;clearTimeout(restoreTimer);restoreTimer=null;restoreRead?.abort();branchesRead?.abort();dataApiRead?.abort();listRead?.abort();projectRead?.abort();tablesRead?.abort();metricsRead?.abort();activityRead?.abort();previewRead?.abort();cancelSynced();cancelCdf();}

// ---- Preview Line Editing (DAT-248): each script goes to the API and Preview is reloaded ----
const previewItem=()=>{const u=lbState(),pv=u.preview;return pv?u.tables?.data?.items.find(x=>x.schema===pv.schema&&x.name===pv.name):null;};
async function writeRow(change,doneKey){
 const u=lbState(),project=u.project,pv=u.preview,item=previewItem();
 if(!project||!pv||!item||pv.busy||(u.path.branchId||DEFAULT_BRANCH)!==DEFAULT_BRANCH)return false;
 pv.busy=true;pv.writeError=null;render();
 try{
  await lakebaseApi.writeRow(project,item.schema,item.name,change);
  toast(t(doneKey),false,{placement:'side'});
  pv.busy=false;pv.edit=null;pv.add=false;
  await loadPreview([item.schema,item.name].map(encodeURIComponent).join('/'));
  return true;
 }catch(error){
  if(u.preview===pv){pv.busy=false;pv.writeError=message(error);if(error?.status===409)loadProject(project.id);}
  if(here())render();
  return false;
 }
}
// Double click on a Preview cell opens the cell editor; Enter saves and Escape cancels.
// Return to the tab or window with the Restore section open (even address, without hashchange) looks for the window again.
const restoreAgain=()=>{const u=S.ui.lakebase;if(u?.active&&here()&&u.path.section==='restore'&&u.path.projectId&&!document.hidden)loadRestoreWindow(u.path.projectId);};
window.addEventListener('focus',restoreAgain);document.addEventListener('visibilitychange',restoreAgain);
document.addEventListener('dblclick',event=>{
 const cell=event.target.closest?.('[data-dbl="lbCellEdit"]');if(!cell||!here())return;
 const u=S.ui.lakebase,pv=u?.preview;if(!pv||pv.busy||pv.status!=='ready')return;
 const r=Number(cell.dataset.r),c=Number(cell.dataset.c),value=pv.result.rows[r]?.[c];
 pv.edit={r,c,value:value??'',isNull:value===null};pv.writeError=null;render();focus('[data-focus="lb-cell"]');
});
document.addEventListener('keydown',event=>{
 if(!here()||!event.target.matches?.('.lb-cell-input'))return;
 if(event.key==='Enter'){event.preventDefault();LBA.lbCellSave();}
 else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();LBA.lbCellCancel();}
},true);
// ---- Dialogues ----
function open(type,el,extra={},values={}){
 openOverlay(type,el);Object.assign(S.ui.overlay,{values,error:null,nameError:null,busy:false,...extra});renderOverlay();
 queueMicrotask(()=>focus(document.querySelector('[data-focus="lb-first"]')?'[data-focus="lb-first"]':'.lb-modal'));
}
function close(){const opener=closeOverlay();renderOverlay();if(opener)focus(opener);}
const createBlock=u=>!u.project?.access.canManage||u.project.state!=='ready'||branchList(u,u.project).length>=11;
const fail=(o,error,{name=false}={})=>{if(name&&error instanceof Error&&!error.status)o.nameError=error.message;else o.error=message(error);o.busy=false;renderOverlay();focus(o.nameError?'[data-focus="lb-first"]':'.lb-error-text');};

/** Restore from history: the default name accompanies the branch of origin and the instant while the person does not write his own. */
function restoreField(o,el){
 const values=o.values;
 if(el.name==='name'){values.named='1';return;}
 if(values.named)return;
 values.name=restoreName(values.source,values.at);
 const input=document.querySelector?.('.lb-modal input[name="name"]');if(input&&!el.matches('select'))input.value=values.name;
}
export const LBA={
 ...CDFA,
 lbNav(){const u=lbState();u.nav=!u.nav;render();if(u.nav)queueMicrotask(()=>focus('.lb-nav-close'));},
 lbCollapse(){const u=lbState();u.collapsed=!u.collapsed;render();focus('[data-a="lbCollapse"]');},
 lbRetry(){const u=lbState();u.status='loading';u.error=null;render();loadList();},
 lbRetryRestore(){const u=lbState();if(u.path.projectId){u.restore=null;render();loadRestoreWindow(u.path.projectId);}},
 lbRestoreBack(){const o=S.ui.overlay;if(!o)return;o.step='form';o.error=null;renderOverlay();focus('[data-focus="lb-first"]');},
 lbRetryProject(){const u=lbState();if(u.path.projectId)loadProject(u.path.projectId);},
 async lbRefreshTables(){const id=lbState().path.projectId;await loadTables(id);if(here()&&lbState().path.projectId===id&&lbState().path.section==='tables')focus('[data-focus="lb-tables-refresh"]');},
 async lbRefreshMetrics(){const id=lbState().path.projectId;await loadMetrics(id);if(here()&&lbState().path.projectId===id&&lbState().path.section==='monitoring')focus('[data-focus="lb-metrics-refresh"]');},
 async lbRefreshActivity(){const id=lbState().path.projectId;await loadActivity(id);},
 async lbPreviewTable(el){await loadPreview(el.dataset.value);if(here())focus('[data-focus="lb-preview-run"]');},
 lbExport(el){
  const u=lbState(),project=u.project;if(!project)return;
  const sql=el.dataset.src==='sql',api=el.dataset.src==='dataapi',st=u.sql[sqlKey(project,u.path.branchId)]||{},pv=u.preview,da=u.dataApi;
  const result=sql?(st.results||[])[Math.min(st.active||0,Math.max(0,(st.results||[]).length-1))]:api?(da?.status==='ready'?da.result:null):pv?.status==='ready'?pv.result:null;
  const out=exportResult(el.dataset.value,result);if(!out)return;
  const name=exportFileName(sql?[project.name,'query']:api?[project.name,'data-api',da.ref.schema,da.ref.table]:[project.name,pv.schema,pv.name],el.dataset.value);
  download(out.content,out.mime,name);
  toast(t(out.truncated?'lakebase.export.partial':'lakebase.export.done',{name,count:out.rowCount}),false,{placement:'side'});
 },
 lbCellNull(){const pv=lbState().preview;if(!pv?.edit)return;pv.edit.isNull=!pv.edit.isNull;render();focus('[data-focus="lb-cell"]');},
 async lbCellSave(){
  const u=lbState(),pv=u.preview,item=previewItem();if(!pv?.edit||!item)return;
  const {r,c,value,isNull}=pv.edit,column=pv.result.columns[c].name,row=pv.result.rows[r];
  const next=isNull?null:value,current=row[c];
  if(next===current){pv.edit=null;render();return;}
  await writeRow({op:'update',key:rowKeyOf(item,pv.result,row),values:{[column]:next}},'lakebase.rows.done.update');
 },
 lbCellCancel(){const pv=lbState().preview;if(!pv||pv.busy)return;pv.edit=null;pv.writeError=null;render();},
 lbAddRow(){const pv=lbState().preview;if(!pv||pv.status!=='ready')return;pv.add=true;pv.edit=null;pv.writeError=null;render();focus('[data-focus="lb-first"]');},
 lbAddCancel(){const pv=lbState().preview;if(!pv||pv.busy)return;pv.add=false;pv.writeError=null;render();focus('[data-focus="lb-add-row"]');},
 lbRowDelete(el){
  const u=lbState(),pv=u.preview,item=previewItem();if(!pv||!item||pv.busy)return;
  const row=pv.result.rows[Number(el.dataset.r)];if(!row)return;
  const key=rowKeyOf(item,pv.result,row);
  open('lbDeleteRow',el,{key,tableText:`${item.schema}.${item.name}`,keyText:Object.entries(key).map(([k,v])=>`${k} = ${v}`).join(', ')},{});
 },
 lbDataApiAsk(el){
  const u=lbState(),project=u.project;if(!project||!project.access.canManage||u.busy)return;
  open('lbDataApi',el,{enable:!project.dataApiEnabled,name:project.name,id:project.id},{});
 },
 lbSelectTable(el){lbState().tableSelected=el.dataset.value;render();focus(`[data-focus="lb-table-${el.dataset.value}"]`);},
 lbNone(){},
 lbDialog(el){
  const u=lbState(),type=el.dataset.type;u.menu=null;
  if(type==='lbCreateProject')return open(type,el,{},{name:'',version:u.data?.host?.pgVersion||''});
  if(type==='lbConnect')return open(type,el,{secret:null,reveal:false},{role:'oauth',branch:(u.project&&branchOf(u,u.project,u.path.branchId||DEFAULT_BRANCH)?.name)||DEFAULT_BRANCH});
  if(type==='lbCreateBranch')return u.project&&!createBlock(u)&&open(type,el,{},{name:'',parent:(branchOf(u,u.project,u.path.area==='branch'?u.path.branchId:DEFAULT_BRANCH)||branchOf(u,u.project,DEFAULT_BRANCH)).name});
  if(type==='lbRestore'){
   const win=u.restore?.window,range=restoreRange(win);if(!u.project||!u.project.access.canManage||!range)return;
   const current=branchOf(u,u.project,u.path.area==='branch'?u.path.branchId:DEFAULT_BRANCH),ok=!current?.state||current.state==='ACTIVE';
   const source=ok&&current?current.name:DEFAULT_BRANCH,at=range.max;
   loadRestoreWindow(u.path.projectId);
   return open(type,el,{step:'form',atError:null},{source,at,name:restoreName(source,at),restoreMax:at});
  }
  if(type==='lbDeleteProject')return open(type,el,{id:el.dataset.id||u.path.projectId},{confirm:''});
 },
 async lbCopy(el){try{await navigator.clipboard.writeText(el.dataset.value||'');toast(t('lakebase.copied'),false,{placement:'side'});}catch{toast(t('lakebase.copyFailed'),true);}},
 async lbCopySecret(){const o=S.ui.overlay;if(!o?.secret)return;try{await navigator.clipboard.writeText(o.secret.password);toast(t('lakebase.copied'),false,{placement:'side'});}catch{toast(t('lakebase.copyFailed'),true);}},
 lbReveal(){const o=S.ui.overlay;if(!o?.secret)return;o.reveal=!o.reveal;renderOverlay();focus('[data-a="lbReveal"]');},
 lbSwitcher(){const u=lbState();u.menu=u.menu?.type==='switch'?null:{type:'switch',query:''};render();if(u.menu)focus('[data-focus="lb-sw-search"]');},
 lbBranchSwitcher(){const u=lbState();u.menu=u.menu?.type==='branch'?null:{type:'branch'};render();if(u.menu)focus('.lb-switch-pop .lb-pop-item.on');else focus('[data-focus="lb-sw-branch"]');},
 // Choosing a branch leads to the same section on it; Monitoring and Data API only exist in the production, so go to the Overview.
 lbBranchPick(el){
  const u=lbState(),path=u.path,id=el.dataset.id;u.menu=null;
  const keepSection=path.area==='branch'&&['overview','sql-editor','tables'].includes(path.section)?path.section:'overview';
  location.hash=lbHref(path.projectId,'branch',id,keepSection);
 },
 lbRetryBranches(){const u=lbState();if(u.path.projectId){u.branches=null;render();loadBranches(u.path.projectId);}},
 lbBranchMenu(el){const u=lbState(),box=el.getBoundingClientRect();const same=u.menu?.type==='branchMenu'&&u.menu.id===el.dataset.id;u.menu=same?null:{type:'branchMenu',id:el.dataset.id,x:Math.round(Math.max(8,box.right-190)),y:Math.round(box.bottom+4)};render();if(u.menu)focus('.lb-floating .lb-pop-item');},
 // Reset and Delete: Focus returns to the menu button of the line (the menu item goes missing on close).
 lbBranchAsk(el){
  const u=lbState(),project=u.project,branch=(project?branchList(u,project):[]).find(b=>b.id===el.dataset.id);u.menu=null;
  if(!project||!project.access.canManage||!branch||branch.isDefault)return;
  const opener=document.querySelector(`[data-a="lbBranchMenu"][data-id="${CSS.escape(branch.id)}"]`)||el;
  render();
  open(el.dataset.type,opener,{branchId:branch.id,branchName:branch.name,parentName:branch.parent||DEFAULT_BRANCH},{confirm:''});
 },
 lbPick(el){const u=lbState();u.menu=null;location.hash=lbHref(el.dataset.id);},
 lbRowMenu(el){const u=lbState(),box=el.getBoundingClientRect();const same=u.menu?.type==='rowMenu'&&u.menu.id===el.dataset.id;u.menu=same?null:{type:'rowMenu',id:el.dataset.id,x:Math.round(Math.max(8,box.right-170)),y:Math.round(box.bottom+4)};render();},
 lbAnchor(el){const u=lbState();u.settingsOpen=el.dataset.id;document.getElementById(el.dataset.id)?.scrollIntoView({behavior:'smooth',block:'start'});render();},
 lbBranchTab(el){const u=lbState();u.branchTab=el.dataset.value;u.menu=null;if(u.branchTab==='cdf')loadCdf();else cancelCdf();render();focus(`[data-a="lbBranchTab"][data-value="${el.dataset.value}"]`);},
 lbComputeMenu(){const u=lbState();u.menu=u.menu?.type==='compute'?null:{type:'compute'};render();},
 async lbComputeState(el){
  const u=lbState(),project=u.project,state=el.dataset.value;u.menu=null;if(!project||u.busy)return;
  const br=branchOf(u,project,u.path.branchId||DEFAULT_BRANCH);if(!br)return;
  u.busy=br.isDefault?project.id:br.id;render();
  try{
   if(br.isDefault)keep(await lakebaseApi.setCompute(project,state));
   else{await lakebaseApi.setBranchCompute(project,br,state);keep(project);}
   await loadBranches(project.id);
   toast(t(state==='ACTIVE'?'lakebase.compute.started':'lakebase.compute.suspended'),false,{placement:'side'});}
  catch(error){toast(message(error),true);if(error?.status===409)loadProject(project.id);}
  finally{u.busy=null;if(here())render();}
 },
 lbSqlTab(el){const u=lbState(),st=u.sql[u.project&&sqlKey(u.project,u.path.branchId)]||={};st.active=Number(el.dataset.value)||0;render();},
 async lbSqlRun(){
  const u=lbState(),project=u.project;if(!project)return;const st=u.sql[sqlKey(project,u.path.branchId)]||={};if(st.running)return;
  const value=document.querySelector('.lb-ta')?.value??st.value??'';st.value=value;
  st.running=true;st.error=null;render();
  try{const out=await lakebaseApi.run(project,value,branchParam(u));st.results=out.results;st.ms=out.durationMs;st.active=Math.max(0,out.results.length-1);}
  catch(error){st.results=[];st.error=message(error);if(error?.status===409)loadProject(project.id);}
  finally{st.running=false;if(here())render();}
 }
};

export const LBI={
 ...CDFI,
 // Preview cell editor: guard the text without redrawing (the cursor stays where it is); Save/Enter saves.
 lbCellInput(el){const pv=lbState().preview;if(pv?.edit)pv.edit.value=el.value;},
 lbOverlayField(el){const o=S.ui.overlay;if(!o)return;const values=o.values||={};o.error=null;o.nameError=null;o.atError=null;values[el.name]=el.value;if(o.type==='lbRestore')restoreField(o,el);if(el.name==='role'||el.name==='branch'){o.secret=null;o.reveal=false;}if(el.matches('select'))renderOverlay();else if(o.type==='lbDeleteProject'||o.type==='lbDeleteBranch'){const button=document.querySelector('.lb-modal .lb-btn.danger');const p=o.type==='lbDeleteBranch'?{name:o.branchName}:lbState().project||(lbState().data?.items||[]).find(x=>x.id===o.id);if(button&&p)button.disabled=el.value!==p.name;}},
 lbListSearch(el){const u=lbState();u.listQuery=el.value;render();focus('[data-focus="lb-list-search"]');},
 lbActivityWindow(el){const id=lbState().path.projectId;loadActivity(id,el.value).then(()=>{if(here())focus('[data-focus="lb-activity-window"]');});},
 // Data API › Try it: guard the text of the table without redesigning (the cursor stays where it is).
 lbDataApiTable(el){const u=lbState(),st=u.dataApi||={};st.table=el.value;},
 lbTableSearch(el){const u=lbState();u.tableQuery=el.value;render();focus('[data-focus="lb-table-filter"]');},
 lbSwitchQuery(el){const u=lbState();if(u.menu)u.menu.query=el.value;render();focus('[data-focus="lb-sw-search"]');},
 lbSqlInput(el){
  const u=lbState(),st=u.sql[u.project&&sqlKey(u.project,u.path.branchId)]||={};st.value=el.value;
  const wrap=el.closest('.lb-editor');if(wrap){wrap.querySelector('.lb-hl').innerHTML=highlight(el.value)+'\n';const lines=el.value.split('\n').length;const g=wrap.querySelector('.lb-gutter');if(g)g.innerHTML=Array.from({length:Math.max(lines,11)},(_,i)=>`<span>${i+1}</span>`).join('');el.rows=Math.max(lines,11);}
 }
};

export const LBS={
 ...CDFS,
 /** Restore from history: two steps (data and confirmation); creates a new branch in UTC and leads to it while restoring. */
 async lbRestoreBranch(){
  const o=S.ui.overlay,u=lbState(),project=u.project,win=u.restore?.window;if(o.busy||!project||!win)return;
  let name;try{name=validBranchName(o.values.name);}catch(error){o.step='form';return fail(o,error,{name:true});}
  const bad=restoreCheck(o.values.at,win);
  if(bad){o.step='form';o.atError=t(bad);o.busy=false;renderOverlay();focus('[data-focus="lb-at"]');return;}
  if(o.step!=='confirm'){o.step='confirm';o.error=null;renderOverlay();focus('.lb-modal .lb-btn.primary');return;}
  o.busy=true;renderOverlay();
  try{
   const branch=await lakebaseApi.restoreBranch(project,name,o.values.source||DEFAULT_BRANCH,restoreAtUtc(o.values.at));
   await refreshBranches(project.id);
   close();toast(t('lakebase.restore.started',{name:branch.name}),false,{placement:'side'});
   if(lbState().path?.projectId===project.id)location.hash=lbHref(project.id,'branch',branch.name);
  }catch(error){fail(o,error);if(error?.status===409)refreshBranches(project.id);}
 },
 /** Modal confirmation: Turn on or off the Project's Data API (If-Match in the review that the screen shows). */
 async lbDataApiSet(){
  const o=S.ui.overlay,u=lbState();if(o.busy)return;
  const project=u.project?.id===o.id?u.project:null;if(!project)return;
  o.busy=true;renderOverlay();
  try{
   const updated=await lakebaseApi.setDataApi(project,o.enable);
   keep(updated);close();toast(t(o.enable?'lakebase.dataApi.enabled':'lakebase.dataApi.disabled'),false,{placement:'side'});
   if(here())render();loadTables(updated.id);
  }catch(error){fail(o,error);if(error?.status===409)loadProject(project.id);}
 },
 /** Try it: the first ${DATA_API_TRY_LIMIT} rows of the table by Data API itself (the same call from the example). */
 async lbDataApiTry(){
  const u=lbState(),project=u.project,st=u.dataApi||={};if(!project||st.status==='loading')return;
  const ref=parseTableRef(document.querySelector('.lb-dataapi-try input[name="table"]')?.value??st.table);
  if(!ref){st.status='error';st.error=t('lakebase.dataApi.tableRequired');render();return;}
  st.table=`${ref.schema}.${ref.table}`;st.status='loading';st.error=null;st.result=null;st.ref=ref;render();
  dataApiRead?.abort();const ctrl=dataApiRead=new AbortController();
  try{
   const rows=await lakebaseApi.dataApiRows(project,ref.schema,ref.table,{limit:DATA_API_TRY_LIMIT},ctrl.signal);
   if(ctrl.signal.aborted)return;
   st.result=rowsToResult(rows);st.status='ready';
  }catch(error){
   if(ctrl.signal.aborted)return;
   st.status='error';st.error=message(error);
   if(error?.status===409)loadProject(project.id);
  }finally{if(dataApiRead===ctrl)dataApiRead=null;}
  if(here()){render();focus('[data-focus="lb-dataapi-run"]');}
 },
 /** Create branch: copy the production; then reload project and branches and open the New Branch Overview. */
 async lbCreateBranch(){
  const o=S.ui.overlay,u=lbState(),project=u.project;if(o.busy||!project)return;
  let name;try{name=validBranchName(o.values.name);}catch(error){return fail(o,error,{name:true});}
  o.busy=true;renderOverlay();
  try{
   const branch=await lakebaseApi.createBranch(project,name,o.values.parent||DEFAULT_BRANCH);
   await refreshBranches(project.id);
   close();toast(t('lakebase.branches.created',{name:branch.name}),false,{placement:'side'});
   if(lbState().path?.projectId===project.id)location.hash=lbHref(project.id,'branch',branch.name);
  }catch(error){fail(o,error);if(error?.status===409)refreshBranches(project.id);}
 },
 async lbResetBranch(){
  const o=S.ui.overlay,u=lbState(),project=u.project,branch=project&&branchList(u,project).find(b=>b.id===o.branchId);if(o.busy||!branch)return;
  o.busy=true;renderOverlay();
  try{
   await lakebaseApi.resetBranch(project,branch);
   delete u.sql[sqlKey(project,branch.name)];
   await refreshBranches(project.id);
   close();toast(t('lakebase.branches.reset.done',{name:branch.name,parent:branch.parent||DEFAULT_BRANCH}),false,{placement:'side'});
  }catch(error){fail(o,error);if(error?.status===409)refreshBranches(project.id);}
 },
 async lbDeleteBranch(){
  const o=S.ui.overlay,u=lbState(),project=u.project,branch=project&&branchList(u,project).find(b=>b.id===o.branchId);if(o.busy||!branch)return;
  if(o.values.confirm!==branch.name)return;
  o.busy=true;renderOverlay();
  try{
   await lakebaseApi.removeBranch(project,branch);
   delete u.sql[sqlKey(project,branch.name)];
   await refreshBranches(project.id);
   close();toast(t('lakebase.branches.delete.done',{name:branch.name}),false,{placement:'side'});
   if(u.path.branchId===branch.name)location.hash=lbHref(project.id,'branches');
  }catch(error){fail(o,error);if(error?.status===409)refreshBranches(project.id);}
 },
 async lbCreateProject(){
  const o=S.ui.overlay;if(o.busy)return;
  let name;try{name=validName(o.values.name);}catch(error){return fail(o,error,{name:true});}
  o.busy=true;renderOverlay();
  try{
   const project=await lakebaseApi.create({name,pgVersion:o.values.version||undefined});
   const u=lbState();if(u.data)u.data={...u.data,items:[project,...u.data.items.filter(x=>x.id!==project.id)]};u.project=project;u.projectStatus='ready';
   close();toast(t('lakebase.create.done',{name:project.name}),false,{placement:'side'});location.hash=lbHref(project.id);
  }catch(error){fail(o,error);}
 },
 async lbCredential(){
  const o=S.ui.overlay,project=lbState().project;if(o.busy||!project)return;
  o.busy=true;o.error=null;renderOverlay();
  try{o.secret=await lakebaseApi.credential(project,o.values.branch);o.reveal=false;o.busy=false;renderOverlay();focus('[data-a="lbCopySecret"]');}
  catch(error){fail(o,error);}
 },
 async lbRowInsert(){
  const pv=lbState().preview,form=document.querySelector('.lb-addrow');if(!pv||!form||pv.busy)return;
  const values={};
  pv.result.columns.forEach((c,ci)=>{
   if(form.elements[`n${ci}`]?.checked)values[c.name]=null;
   else if(form.elements[`v${ci}`]?.value)values[c.name]=form.elements[`v${ci}`].value;
  });
  await writeRow({op:'insert',values},'lakebase.rows.done.insert');
 },
 async lbDeleteRow(){
  const o=S.ui.overlay,u=lbState();if(o.busy||!u.preview)return;
  o.busy=true;renderOverlay();
  const pv=u.preview;
  pv.busy=false;
  const done=await writeRow({op:'delete',key:o.key},'lakebase.rows.done.delete');
  if(done)close();
  else{o.busy=false;o.error=pv.writeError||null;pv.writeError=null;renderOverlay();if(here())render();}
 },
 async lbDeleteProject(){
  const o=S.ui.overlay,u=lbState();if(o.busy)return;
  const project=(u.project?.id===o.id?u.project:null)||(u.data?.items||[]).find(x=>x.id===o.id);if(!project)return;
  if(o.values.confirm!==project.name)return;
  o.busy=true;renderOverlay();
  try{
   await lakebaseApi.remove(project);
   if(u.data)u.data={...u.data,items:u.data.items.filter(x=>x.id!==project.id)};if(u.project?.id===project.id){u.project=null;u.projectStatus='idle';}
   close();toast(t('lakebase.delete.done',{name:project.name}),false,{placement:'side'});location.hash='#/lakebase';
  }catch(error){fail(o,error);if(error?.status===409)loadProject(project.id);}
 }
};

// ---- Keyboard and menus ----
document.addEventListener('keydown',event=>{
 if(!here()||event.key!=='Escape')return;const u=S.ui.lakebase;if(u?.menu&&!S.ui.overlay){const {type,id}=u.menu;u.menu=null;render();event.stopPropagation();if(type==='branchMenu')focus(`[data-a="lbBranchMenu"][data-id="${id}"]`);else if(type==='branch')focus('[data-focus="lb-sw-branch"]');}
 else if(u?.nav&&!S.ui.overlay){u.nav=false;render();}
},true);
setTimeout(()=>document.addEventListener('click',event=>{
 const u=S.ui.lakebase;if(!u?.menu||!here())return;
 if(event.target.closest('.lb-pop,[data-a="lbSwitcher"],[data-a="lbBranchSwitcher"],[data-a="lbBranchMenu"],[data-a="lbRowMenu"],[data-a="lbComputeMenu"]'))return;
 u.menu=null;render();
}),0);
