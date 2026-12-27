import {friendlyError} from '../real/friendly.js';
import {standardModal} from '../components/modal-standard.js';
// SQL alerts on the real API. The editor is the SQL Editor with an alert tab, like the reference product: the SQL is written in the
// editor and run, and it belongs to the alert (it never becomes a query in Queries or Drafts). A new alert is created
// when its schedule is saved; an alert that exists is edited in place (PATCH /v1/alerts/{id} with If-Match, each edit is
// a version). The server evaluates it and records the history; Run now evaluates it right away (DAT-277).
import {S,uid} from '../core/store.js';
import {alertsApi,resultRows} from '../services/alerts-api.js';
import {OPERATORS,NO_VALUE,DEFAULT_TEMPLATE,TEMPLATE_VARIABLES,conditionOf,notificationOf,nextOf,updateBody,formOf,scheduleSpec,scheduleFields,quartzOf,browserZone,serverFilters} from '../services/alert-bodies.js';
import {saveFields,runValues,scanParameters,syncParameters,entriesFromSaved} from '../services/query-parameters.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {esc,focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {mountEditor,synchronizeResourceModels,disposeCellEditor,insertEditorText,editorFor,focusEditor} from '../ui/code-editor.js';
import {scheduleDialog} from '../components/alert-schedule-dialog.js';
import {statusMenu} from '../pages/alerts.js';
import {formFor,legacyOf} from '../pages/alert-editor.js';
import {activityApi,favoriteKey} from '../services/activity-api.js';
import {notificationsApi} from '../services/notifications-api.js';
import {typeLabel} from '../services/notifications-bodies.js';
import {collabApi} from '../services/collab-api.js';
import {queriesApi} from '../services/queries-api.js';
import {permissionsApi} from '../services/permissions-api.js';
import {workspaceApi} from '../services/workspace-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {computeInfo} from '../services/compute-api.js';
import {computePools} from '../services/compute-pools-api.js';
import {queryExport} from '../services/query-export.js';
import {visualizationError} from '../components/result-chart.js';
import {QUERY_VISUALIZATION as viz} from '../core/query-visualization-strings.js';
import {isNumericType} from '../core/numeric-type.js';
import {sessionInfo} from '../core/session-info.js';
import {profileLocal} from '../services/profile-local.js';
import {personLabel} from '../services/people.js';
import {ensureCatalogTree} from './catalog.js';
import {ensureWorkspaceTree} from './workspace.js';
import {createAuthoring} from './editor.js';
import {createVisualPrep} from './visual-data-prep.js';
import {phrase, t} from '../core/i18n.js';
import {newAlertEditors,attachAlertEditor,focusAlertEditor,splitAlertEditor,removeAlertEditor,visibleAlertEditors,liveAlertEditor,saveAlertEditor,scheduleAlertEditorSave} from '../services/alert-editor-sessions.js';

const route=()=>S.ui.route==='alerts';
const describe=error=>friendlyError(error);
const conflict=error=>error.status===409?t('alerts.conflict',{detail:describe(error)}):describe(error);
// Run all says what the SQL Editor says: the engine's words for a failed run, the server's sentence for a refused SQL.
const runError=error=>error.status?(error.serverMessage||error.message):error.message;
const pad=n=>String(n).padStart(2,'0');
// "New Alert 2026-10-23 14:29:21", the name the reference product gives a new alert.
const defaultName=()=>{const d=new Date();return phrase`New Alert ${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;};
const blankRun=()=>({status:'idle',columns:[],rows:[],ms:null,at:null,error:null,runId:null,truncated:false});
const blankForm=()=>({name:defaultName(),sql:'',column:'',columnType:'string',operator:'>',threshold:'',aggregation:'first',thresholdMode:'value',thresholdColumn:'',frequency:'once',retriggerEvery:1,retriggerUnit:'hour',notifyOnOk:false,destinations:[],users:[],template:null,emptyResultState:'error',warehouseId:null,runAs:null,query:null,parameters:{},legacy:false,runSql:null,error:null});
const blankView=()=>({run:blankRun(),side:'alert',advanced:false,output:true,outputExpanded:false,left:null,tabs:[],activeTab:'',test:{status:'idle'},params:[],saving:false,
 versions:{status:'idle',items:[],nextCursor:null,open:null,error:null},comments:{status:'idle',items:[],tab:'open',draft:'',error:null,busy:false}});
const blankHistory=()=>({status:'idle',items:[],nextCursor:null,error:null});
const newState=()=>({real:true,mode:'list',status:'idle',items:[],error:null,query:'',sort:'created',selected:null,history:blankHistory(),historyFilters:{status:'',from:'',to:''},form:blankForm(),busy:null,note:null,
 filters:{},favorites:new Set(),filtersOpen:false,sections:{},ownerQuery:'',statusOpen:false,limit1000:true,legacyNew:false,destinations:{status:'idle',items:[],error:null},queries:{status:'idle',items:[],error:null},...blankView()});
const identityScope=()=>{const who=sessionInfo.get();return JSON.stringify([who.tenantId,who.workspaceId,who.subjectId]);};
function editors(){
 const scope=identityScope(),previous=S.ui.alertEditors;
 if(previous?.scope!==scope){if(previous)for(const id of [...previous.order]){removeAlertEditor(previous,id);disposeCellEditor('alert:'+id,'sql');}S.ui.alertEditors=newAlertEditors(scope);S.ui.alerts=null;}
 return S.ui.alertEditors;
}
export const alertsState=()=>{editors();if(!S.ui.alerts?.real)S.ui.alerts=newState();return S.ui.alerts;};
const live=u=>u.editorId?liveAlertEditor(u.editorWorkspace,u,identityScope()):route()&&S.ui.alerts===u;
export function cancelAlerts(){const w=S.ui.alertEditors;for(const u of new Set([S.ui.alerts,...(w?.sessions.values()||[])])){if(!u)continue;u.controller?.abort();if(u.run?.status==='running')u.run=blankRun();}}
const fresher=u=>{u.controller?.abort();u.controller=new AbortController();return u.controller.signal;};
const signalNow=(u=alertsState())=>{if(!u.controller||u.controller.signal.aborted)u.controller=new AbortController();return u.controller.signal;};
function activate(id,{url=true}={}){const u=focusAlertEditor(editors(),id);if(!u)return null;S.ui.alerts=u;if(url)editorUrl();return u;}
function editorUrl(){
 const w=editors(),u=w.sessions.get(w.activeId);if(!u)return;if(u.mode==='new'){S.ui.params=u.newParams||{new:'1'};history.replaceState(null,'','#/alerts?'+new URLSearchParams(S.ui.params));return;}if(u.mode!=='editor'||u.view!=='edit')return;
 const params={id:w.primaryId,edit:'1',...(w.splitId?{split:w.splitId,focus:w.activeId,...(w.vertical?{vertical:'1'}:{})}:{})};
 S.ui.params=params;history.replaceState(null,'','#/alerts?'+new URLSearchParams(params));
}
// The redesign preserves the editor that focuses. First, give the focus to the destination;
// If not, the restoration of the previous editor would reactivate the tab we just left.
function renderFocusedEditor(u){
 if(!u||u.mode!=='new'&&!u.selected){render();return;}
 const key=editorKey(u),allows=()=>route()&&!S.ui.overlay&&live(u)&&u.editorWorkspace.activeId===u.editorId&&(u.mode==='new'||u.view==='edit');
 focusEditor(key,{predicate:allows});
 const previous=document.activeElement,host=previous?.closest?.('.alert-authoring [data-editor-key]');
 if(host&&host.dataset.editorKey!==key)previous.blur?.();
 render();requestAnimationFrame(()=>focusEditor(key,{predicate:allows}));
}
const editorKey=u=>'alert:'+(u.mode==='new'?'new':u.selected.id)+':sql';

// ----- list -----
async function loadFavorites(signal,u=alertsState()){try{u.favorites=await activityApi.favoriteKeys(signal);}catch{/* the stars stay as they were */}}
async function loadList(signal){
 const w=editors(),u=w.listState??(w.listState=newState());S.ui.alerts=u;signal=fresher(u);Object.assign(u,{mode:'list',status:'loading',error:null,selected:null});render();
 try{const [items]=await Promise.all([alertsApi.list({signal,filters:serverFilters(u.filters)}),loadFavorites(signal)]);if(signal.aborted||!route())return;u.items=items;u.status='ready';}
 catch(error){if(signal.aborted||!route())return;u.items=[];u.status='error';u.error=describe(error);}
 render();
}
const reloadList=()=>loadList();

// ----- one alert -----
async function loadAlert(id,{edit=false,background=false}={}){
 const w=editors();let u=w.sessions.get(id);
 if(u?.status==='ready'){
  if(!background)activate(id,{url:false});
  if(edit)enterEdit(u);
  return u;
 }
 if(!u)u=attachAlertEditor(w,id,newState());
 if(!background)activate(id,{url:false});
 const signal=fresher(u);
 Object.assign(u,{mode:'editor',status:'loading',error:null,note:null});if(!background)render();
 try{
  const [alert]=await Promise.all([alertsApi.get(id,signal),loadFavorites(signal,u)]);
  if(signal.aborted||!route()||!live(u))return null;
  u.selected=alert;u.sql=alert.sql;u.form=formOf(alert);u.status='ready';
  if(edit)enterEdit(u);void activityApi.record('alert',id);render();
 }catch(error){if(signal.aborted||!route()||!live(u))return null;u.status='error';u.error=describe(error);render();return u;}
 void loadDestinations({quiet:true},u);void loadHistory(id,signal,u);return u;
}
function enterEdit(u){
 if(u.view==='edit')return;
 const a=u.selected;if(!a)return;
 Object.assign(u,{view:'edit',form:formOf(a),params:entriesFromSaved({parameters:a.parameterSchema,parameterDefaults:a.parameters},uid),run:blankRun(),test:{status:'idle'},tabs:[...(a.resultTabs||[])],activeTab:''});
}
const historyFilters=u=>{const f=u.historyFilters||{},iso=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():undefined;return {status:f.status||undefined,from:iso(f.from),to:iso(f.to)};};
async function loadHistory(id,signal,u=alertsState()){
 const epoch=u.historyEpoch=(u.historyEpoch||0)+1,filters=historyFilters(u);
 try{const page=await alertsApi.history(id,{signal,filters});if(signal.aborted||!route()||!live(u)||u.selected?.id!==id||u.historyEpoch!==epoch)return;u.history={status:'ready',items:page.items,nextCursor:page.nextCursor,error:null};}
 catch(error){if(signal.aborted||!route()||!live(u)||u.selected?.id!==id||u.historyEpoch!==epoch)return;u.history={status:'error',items:[],nextCursor:null,error:describe(error)};}
 render();
}
// While the evaluation started by Run now is pending, the history and the status are read again every few seconds.
async function followEvaluation(id,evaluationId,signal,u=alertsState()){
 for(let n=0;n<36;n++){
  await new Promise(resolve=>setTimeout(resolve,5000));
  if(signal.aborted||!route()||!live(u)||u.selected?.id!==id)return;
  await loadHistory(id,signal,u);
  let found=u.history.items.find(item=>item.id===evaluationId);if(!found){try{found=(await alertsApi.history(id,{signal})).items.find(item=>item.id===evaluationId);}catch{if(signal.aborted)return;continue;}}
  if(found&&found.status!=='pending'){try{const alert=await alertsApi.get(id,signal);if(!signal.aborted&&route()&&live(u)&&u.selected?.id===id){u.selected=alert;render();}}catch{/* the history already shows the result */}return;}
 }
}
// Workspace destinations of the Notify picker and of the history columns: the ones the person can use, for any member (R3B), as in the reference product.
async function loadDestinations({quiet=false}={},u=alertsState()){
 if(u.destinations.status==='loading'||u.destinations.status==='ready')return;
 u.destinations={status:'loading',items:[],error:null};if(!quiet)render();
 try{u.destinations={status:'ready',items:await notificationsApi.usable(signalNow(u)),error:null};}
 catch(error){if(error?.name==='AbortError')return;u.destinations={status:'error',items:[],error:error?.status===403||error?.status===404?t('alerts.notify.denied'):describe(error)};}
 if(route())render();
}
async function loadQueries(u=alertsState()){
 u.queries={status:'loading',items:[],error:null};render();
 try{const items=[];let cursor;for(let n=0;n<4;n++){const page=await queriesApi.list(cursor,100,signalNow(u));items.push(...page.items);cursor=page.nextCursor;if(!cursor)break;}u.queries={status:'ready',items,error:null};}
 catch(error){if(error?.name==='AbortError')return;u.queries={status:'error',items:[],error:describe(error)};}
 if(route())render();
}
// queryId: Create alert of the SQL Editor (File › Create alert): the new alert starts with the saved SQL of the query, read from the server.
// There is no new legacy alert (DAT-248 E6-22): every new alert cars its own SQL.
async function openNew(queryId){
 const w=editors();removeAlertEditor(w,'new');const u=attachAlertEditor(w,'new',newState());activate('new',{url:false});w.splitId=null;u.newParams={...S.ui.params};disposeCellEditor('alert:new','sql');Object.assign(u,{mode:'new',status:queryId?'loading':'ready',error:null,selected:null,sql:null,note:null,form:blankForm(),legacyNew:false,...blankView()});render();
 void loadDestinations({quiet:true});
 if(!queryId)return;
 try{const sql=String((await alertsApi.querySql(queryId)).sql).trim();if(!live(u)||u.mode!=='new'||u.newParams?.query!==queryId)return;u.form.sql=sql;u.status='ready';}
 catch(error){if(!live(u)||u.mode!=='new'||u.newParams?.query!==queryId)return;u.status='ready';toast(error.message,true);}
 render();
}
export async function loadAlerts(){
 const p=S.ui.params||{};
 if(p.id){
  const main=await loadAlert(p.id,{edit:p.edit==='1'});if(!main||!route())return;
  if(p.edit==='1'&&p.split&&p.split!==p.id){const other=await loadAlert(p.split,{edit:true,background:true});if(other?.status==='ready'){const w=editors();w.primaryId=p.id;splitAlertEditor(w,p.split,p.vertical==='1');activate(p.focus===p.id?p.id:p.split,{url:false});}}
  render();return;
 }
 if(p.new==='1'||p.new==='legacy')return openNew(p.query);
 return loadList();
}
export function openAlert(id){location.hash='#/alerts?id='+encodeURIComponent(id);}
// parent: Workspace folder the alert is created in. query: Create alert of the SQL Editor; the new alert starts with the saved SQL of that query.
export function createAlert({parent,query}={}){location.hash='#/alerts?new=1'+(parent?'&parent='+encodeURIComponent(parent):'')+(query?'&query='+encodeURIComponent(query):'');}

// The SQL editor of the alert tab: a Monaco model per alert (the new alert has its own). A legacy alert shows its saved query read only.
export function hydrateAlertEditor(){
 if(!route())return;
 const w=editors();for(const u of visibleAlertEditors(w)){
  const isNew=u.mode==='new',edit=u.mode==='editor'&&u.view==='edit'&&u.selected;if(!isNew&&!edit)continue;
  const id='alert:'+(isNew?'new':u.selected.id),host=document.querySelector(`[data-editor-key="${CSS.escape(id+':sql')}"]`);if(!host)continue;
  const f=formFor(u),value=f.sql||'',readOnly=legacyOf(u);synchronizeResourceModels(id,[{id:'sql',content:value,language:'SQL'}]);
  mountEditor(host,{key:id+':sql',value,language:'SQL',editorOptions:{readOnly,fontSize:13,lineHeight:20},
   onFocus:()=>{if(w.activeId!==u.editorId&&live(u)){activate(u.editorId);render();}},
   onChange:text=>{
    if(readOnly||!live(u)||formFor(u)!==f)return;f.sql=text;
    const pane=host.closest('[data-alert-session]'),hint=pane?.querySelector('.editor-placeholder');if(hint)hint.hidden=!!text;pane?.querySelector('.alert-tutorial')?.toggleAttribute('hidden',!!text);
    const synced=syncParameters(text,u.params,uid);if(synced.changed){u.params=synced.entries;render();}
    if(u.mode==='editor')queueSave(2500,u);
   },
   onRun:()=>{if(live(u)){activate(u.editorId);return runQuery();}},
   onSave:()=>saveAlert(u),
  }).catch(error=>{if(live(u))toast(error.message,true);});
 }
}

// ----- saving an alert that exists -----
const columnType=(u,f)=>u.run.columns.find(c=>c.name===f.column)?.type||f.columnType||'string';
// The parameters of the SQL as the alert stores them: the InputContract and one typed value per parameter.
async function paramFields(u,sql){const {parameters}=await saveFields(sql,u.params);return parameters?{parameterSchema:parameters,parameters:runValues(parameters.schema.columns,u.params)}:{parameterSchema:null,parameters:{}};}
const conditionReady=f=>!!f.column&&(NO_VALUE.includes(f.operator)||(f.thresholdMode&&f.thresholdMode!=='value'?!!f.thresholdColumn:!!String(f.threshold).trim()));
function queueSave(delay=600,u=alertsState()){scheduleAlertEditorSave(u,writeAlert,delay);}
function saveAlert(u=alertsState()){return saveAlertEditor(u,writeAlert);}
async function writeAlert(u){
 const a=u.selected;if(!live(u)||u.mode!=='editor'||!a)return;
 const sourceForm=formFor(u),f=structuredClone(sourceForm),snapshot={...u,params:structuredClone(u.params)};let body;
 try{
  const next=nextOf(f,columnType(u,f));if(!conditionReady(f))delete next.condition;
  if(a.legacy){if(f.query)next.query=f.query;}else Object.assign(next,{sql:f.sql},await paramFields(snapshot,f.sql));
  next.resultTabs=structuredClone(u.tabs);
  body=updateBody(a,next);
 }catch(error){u.note={ok:false,text:error.message};render();return;}
 if(!live(u)||formFor(u)!==sourceForm||!Object.keys(body).length)return;
 u.saving=true;render();
 try{const saved=await alertsApi.update(a,body);if(live(u)&&u.selected?.id===a.id){u.selected=saved;u.sql=saved.sql;u.note=null;if(u.versions.status!=='idle')void loadVersions(false,u);}}
 catch(error){if(u.selected?.id===a.id)u.note={ok:false,text:conflict(error)};}
 u.saving=false;if(route())render();
}
// A change of the panel: the new alert keeps it in the form; an alert that exists saves it.
function changed(delay,u=alertsState()){if(!live(u))return;if(u.mode==='editor')queueSave(delay,u);render();}

// ----- overlays -----
export function closeAlertsOverlay(options={}){const opener=closeOverlay();renderOverlay();if(options.restoreFocus!==false)focus(opener);}
const HINT=()=>t('alerts.unavailable');
const mi=(label,attrs,{disabled=false,title,checked,shortcut,sub=false}={})=>`<button class="menu-item" role="${typeof checked==='boolean'?'menuitemcheckbox':'menuitem'}" ${typeof checked==='boolean'?`aria-checked="${checked}"`:''} ${disabled?`disabled aria-disabled="true" title="${esc(title||HINT())}"`:attrs} ${sub?'aria-haspopup="menu"':''}>${typeof checked==='boolean'?`<span class="editor-menu-check" aria-hidden="true">${checked?'✓':''}</span>`:''}<span>${esc(label)}</span>${shortcut?`<kbd>${esc(shortcut)}</kbd>`:sub?'<span class="editor-submenu-arrow" aria-hidden="true">›</span>':''}</button>`;
const pop=(body,label,cls='')=>`<div class="popover editor-query-popover ${cls}" role="menu" aria-label="${esc(label)}" data-pop-root tabindex="-1">${body}</div>`;
const modal=(title,body,foot,cls='')=>standardModal({id:'alert-dialog-title',title,body,footer:foot,className:'alert-dialog '+cls,closeAction:'alertDialogClose',closeLabel:t('alerts.panel.close')});
function menuBody(o,u){
 const a=u.selected,isNew=u.mode==='new',f=u.mode==='list'?null:formFor(u),fav=a&&u.favorites.has(favoriteKey('alert',a.id));
 if(o.menu==='create')return pop(mi(t('alerts.menu.query'),'data-a="alertCreateQuery"')+mi(t('alerts.menu.notebook'),'data-a="alertCreateItem" data-value="Notebook"')+mi(t('alerts.menu.file'),'data-a="alertCreateItem" data-value="File"')+mi(t('alerts.menu.visualPrep'),'data-a="alertCreateItem" data-value="Visual data prep"')+mi(t('alerts.menu.alert'),'data-a="alertCreate"')+'<hr>'+mi(t('alerts.menu.openExisting'),'data-a="alertOpenExisting"'),t('alerts.menu.createNew'));
 if(o.menu==='tab'){const w=editors(),single={disabled:w.order.length<2,title:w.order.length<2?t('alerts.menu.oneTab'):''};return pop(mi(t('alerts.menu.recentTab'),'data-a="alertTabStep" data-value="recent"',{...single,shortcut:'Ctrl+E'})+mi(t('alerts.menu.leftTab'),'data-a="alertTabStep" data-value="left"',{...single,shortcut:'Ctrl+Alt+Left'})+mi(t('alerts.menu.rightTab'),'data-a="alertTabStep" data-value="right"',{...single,shortcut:'Ctrl+Alt+Right'})+'<hr>'+mi(t('alerts.menu.closeAll'),'data-a="alertCloseAllTabs"',{shortcut:'Ctrl+Alt+Shift+A'})+mi(t('alerts.menu.closeCurrent'),'data-a="alertCloseTab"',{shortcut:'Ctrl+Alt+W'})+'<hr>'+mi(t('alerts.menu.split'),'data-a="alertSplit"',{shortcut:'Ctrl+Alt+\\'})+mi(t('alerts.menu.verticalSplit'),'data-a="alertSplit" data-vertical="true"',{shortcut:'Ctrl+Alt+Shift+\\'}),t('alerts.menu.tabActions'));}
 if(o.menu==='run'){const sub=o.submenu==='download'?`<div class="editor-query-submenu" role="menu" aria-label="${esc(t('alerts.menu.download'))}">${[['csv','CSV'],['tsv','TSV'],['xlsx',phrase('Excel')]].map(([v,l])=>mi(l,`data-a="alertDownload" data-value="${v}"`)).join('')}</div>`:'';return `<div class="popover editor-query-popover" data-pop-root tabindex="-1"><div class="editor-query-menu-shell"><div class="editor-query-menu-root" role="menu" aria-label="${esc(t('alerts.menu.runMenu'))}">${mi('LIMIT 1000','data-a="alertLimit"',{checked:!!u.limit1000})}<hr>${mi(t('alerts.menu.download'),'data-a="alertSubmenu" data-value="download"',{sub:true,disabled:u.run.status==='running'})}</div>${sub}</div></div>`;}
 if(o.menu==='connect'){const pools=computeInfo.pools(),chosen=f?.warehouseId||'';return pop(`<div class="menu-header">${esc(t('alerts.connect.title'))}</div>${mi(t('alerts.connect.default',{name:computeInfo.label()}),'data-a="alertConnect" data-value=""',{checked:!chosen})}${pools.map(p=>mi(`${p.name} · ${p.status}`,`data-a="alertConnect" data-value="${esc(p.id)}"`,{checked:chosen===p.id})).join('')}${pools.length?'':`<p class="catalog-branch-message" role="status">${esc(t('alerts.connect.none'))}</p>`}`,t('alerts.connect.title'));}
 if(o.menu==='actions'){const paused=a?.state==='paused';return pop(mi(t(paused?'alerts.menu.resume':'alerts.menu.pause'),`data-a="${paused?'alertResume':'alertPause'}"`,{disabled:!!u.busy,title:t('alerts.working')})+mi(t('alerts.menu.runAs'),'data-a="alertRunAs"')+'<hr>'+mi(t('alerts.menu.trash'),'data-a="alertTrash"'),t('alerts.menu.actions'));}
 if(o.menu==='open'){
  const later={disabled:true,title:t('alerts.createFirst')},sideOn=v=>u.side===v,leftOn=v=>u.left===v;
  const subs={
   file:mi(t(fav?'alerts.menu.unfavorite':'alerts.menu.favorite'),a?`data-a="alertFavorite" data-id="${esc(a.id)}"`:'',isNew?later:{})+mi(t('alerts.menu.share'),a?`data-a="ishareOpenItem" data-kind="alert" data-id="${esc(a.id)}" data-name="${esc(a.name)}" data-link="#/alerts?id=${encodeURIComponent(a.id)}"`:'',isNew?later:{})+mi(t('alerts.menu.schedule'),'data-a="alertSchedule"')+'<hr>'+mi(t('alerts.menu.rename'),'data-a="alertRenameFocus"')+mi(t('alerts.menu.trash'),'data-a="alertTrash"',isNew?later:{}),
   edit:mi(t('alerts.menu.undo'),'data-a="alertEditorCommand" data-value="undo"',{shortcut:'Ctrl+Z'})+mi(t('alerts.menu.redo'),'data-a="alertEditorCommand" data-value="redo"',{shortcut:'Ctrl+Shift+Z'})+'<hr>'+mi(t('alerts.menu.parameter'),'data-a="alertAddParameter"',legacyOf(u)?{disabled:true,title:t('alerts.legacy.noParameters')}:{})+mi(t('alerts.menu.find'),'data-a="alertEditorCommand" data-value="find"',{shortcut:'Ctrl+F'})+mi(t('alerts.menu.replace'),'data-a="alertEditorCommand" data-value="replace"',{shortcut:'Ctrl+Alt+F'}),
   view:mi(t('alerts.menu.workspace'),'data-a="alertLeft" data-value="workspace"',{checked:leftOn('workspace')})+mi(t('alerts.menu.catalog'),'data-a="alertLeft" data-value="catalog"',{checked:leftOn('catalog')})+mi(t('alerts.menu.versions'),'data-a="alertSide" data-value="versions"',{checked:sideOn('versions')})+mi(t('alerts.menu.info'),'data-a="alertSide" data-value="info"',{checked:sideOn('info')})+mi(t('alerts.menu.comments'),'data-a="alertSide" data-value="comments"',{checked:sideOn('comments')})+'<hr>'+mi(t('alerts.menu.clearOutputs'),'data-a="alertClearOutput"'),
  };
  const root=[['file',t('alerts.menu.fileMenu')],['edit',t('alerts.menu.editMenu')],['view',t('alerts.menu.viewMenu')]].map(([k,l])=>mi(l,`data-a="alertSubmenu" data-value="${k}"`,{sub:true})).join('');
  return `<div class="popover editor-query-popover" data-pop-root tabindex="-1"><div class="editor-query-menu-shell"><div class="editor-query-menu-root" role="menu" aria-label="${esc(t('alerts.menu.alertMenu'))}">${root}</div>${o.submenu?`<div class="editor-query-submenu" role="menu" aria-label="${esc(o.submenu)}">${subs[o.submenu]||''}</div>`:''}</div></div>`;
 }
 return '';
}
// Notify picker: people of the workspace (found by the principal search, emailed at the address of their account) and the workspace destinations.
function destinationsBody(o,u){
 const f=formFor(u),users=f.users||[],q=String(o.query||'').toLowerCase(),items=u.destinations.items.filter(x=>x.name.toLowerCase().includes(q));
 const p=o.people||{status:'idle',items:[]},found=[...new Map([...users.map(id=>[id,personLabel(id)]),...p.items.map(x=>[x.id,x.displayName||x.id])]).entries()];
 const people=p.status==='loading'&&!found.length?`<p class="catalog-branch-message" role="status">${esc(t('alerts.notify.searchingPeople'))}</p>`:found.map(([id,label])=>`<label class="menu-item"><input type="checkbox" data-in="alertUserToggle" data-id="${esc(id)}"${users.includes(id)?' checked':''}${!users.includes(id)&&users.length>=20?' disabled':''}><span>${esc(label)}</span><small>${esc(t('alerts.notify.person'))}</small></label>`).join('')||`<p class="catalog-branch-message">${esc(t('alerts.notify.noPeople'))}</p>`;
 const destinations=items.map(x=>`<label class="menu-item"><input type="checkbox" data-in="alertDestinationToggle" data-id="${esc(x.id)}"${f.destinations.includes(x.id)?' checked':''}${!f.destinations.includes(x.id)&&f.destinations.length>=20?' disabled':''}><span>${esc(x.name)}</span><small>${esc(typeLabel(x.type))}</small></label>`).join('')||`<p class="catalog-branch-message">${esc(u.destinations.status==='error'?u.destinations.error:t('alerts.notify.noMatch'))}</p>`;
 return `<div class="popover alert-destinations" role="dialog" aria-label="${esc(t('alerts.notify.title'))}" data-pop-root tabindex="-1"><input type="search" data-in="alertDestinationSearch" data-focus="alert-destination-search" aria-label="${esc(t('alerts.notify.search'))}" placeholder="${esc(t('alerts.notify.search'))}" value="${esc(o.query||'')}"><div role="group" aria-label="${esc(t('alerts.notify.peopleGroup'))}"><strong class="menu-heading">${esc(t('alerts.notify.peopleGroup'))}</strong>${people}</div><div role="group" aria-label="${esc(t('alerts.notify.destinationsGroup'))}"><strong class="menu-heading">${esc(t('alerts.notify.destinationsGroup'))}</strong>${destinations}</div></div>`;
}
// People search of the Notify picker: human principals of the workspace, as the Run as dialog finds them.
let notifyTimer,notifyRequest;
function searchNotifyPeople(o){
 clearTimeout(notifyTimer);notifyRequest?.abort();const mine=notifyRequest=new AbortController();
 o.people={status:'loading',items:o.people?.items||[]};
 notifyTimer=setTimeout(async()=>{
  let items=[];try{items=(await permissionsApi.principals(o.query||'',mine.signal)).items.filter(p=>p.kind==='human');}catch{if(mine.signal.aborted)return;}
  if(mine.signal.aborted||S.ui.overlay!==o)return;o.people={status:'ready',items};renderOverlay();focus('[data-focus="alert-destination-search"]');
 },250);
}
function templateBody(o){
 const d=o.draft,busy=o.saving?'disabled':'';
 const vars=`<p class="alert-template-vars">${esc(t('alerts.template.variables'))} ${TEMPLATE_VARIABLES.map(v=>`<code>{{${v}}}</code>`).join(' ')}</p>`;
 return modal(t('alerts.template.title'),`<form id="alert-template-form" data-submit="alertTemplateSave" class="alert-dialog-form"><label class="form-field">${esc(t('alerts.template.subject'))}<input name="subject" maxlength="200" data-in="alertTemplateField" data-value="subject" value="${esc(d.subject)}" ${busy}></label><label class="form-field">${esc(t('alerts.template.body'))}<textarea name="body" rows="8" maxlength="4000" data-in="alertTemplateField" data-value="body" ${busy}>${esc(d.body)}</textarea></label>${vars}${o.error?`<p class="form-error" role="alert">${esc(o.error)}</p>`:''}</form>`,`<button class="btn" type="button" data-a="alertTemplateDefault" ${busy}>${esc(t('alerts.template.useDefault'))}</button><span class="spacer"></span><button class="btn" type="button" data-a="alertDialogClose">${esc(t('alerts.cancel'))}</button><button class="btn primary" type="submit" form="alert-template-form" ${busy}>${esc(t('alerts.save'))}</button>`,'alert-template-dialog');
}
function runAsBody(o){
 const d=o.draft,busy=o.saving?'disabled':'';
 const options=d.searching?`<p role="status">${esc(t('alerts.runAs.searching'))}</p>`:(d.suggestions||[]).length?d.suggestions.map(p=>`<button type="button" role="option" aria-selected="${d.selected?.id===p.id}" data-a="alertRunAsPick" data-id="${esc(p.id)}" data-label="${esc(p.displayName||p.id)}">${esc(p.displayName||p.id)}</button>`).join(''):`<p role="status">${esc(t('alerts.runAs.noMatch'))}</p>`;
 return modal(t('alerts.runAs.title'),`<form id="alert-runas-form" data-submit="alertRunAsSave" class="alert-dialog-form"><p class="job-detail-note">${esc(t('alerts.runAs.intro'))}</p><div class="compute-permission-picker"><input id="alert-run-as" type="search" role="combobox" aria-expanded="${!!d.open}" aria-autocomplete="list" autocomplete="off" aria-label="${esc(t('alerts.runAs.label'))}" placeholder="${esc(t('alerts.runAs.placeholder'))}" value="${esc(d.query||'')}" data-in="alertRunAsQuery" data-focus="alert-run-as" ${busy}>${d.open?`<div class="compute-permission-suggest" role="listbox" aria-label="${esc(t('alerts.runAs.options'))}">${options}</div>`:''}</div>${o.error?`<p class="form-error" role="alert">${esc(o.error)}</p>`:''}</form>`,`<button class="btn" type="button" data-a="alertDialogClose">${esc(t('alerts.cancel'))}</button><button class="btn primary" type="submit" form="alert-runas-form" ${d.selected&&!o.saving?'':'disabled'}>${esc(t('alerts.save'))}</button>`);
}
function chartBody(o,u){
 const cols=u.run.columns.map(c=>[c.name,c.name]),numbers=u.run.columns.filter(c=>isNumericType(c.type)).map(c=>[c.name,c.name]),d=o.draft;
 const select=(key,label,items)=>`<label class="form-field">${esc(label)}<select data-in="alertChartField" data-value="${key}">${items.map(([v,l])=>`<option value="${esc(v)}"${String(d[key])===String(v)?' selected':''}>${esc(l)}</option>`).join('')}</select></label>`;
 const fields=d.kind==='table'?'':d.kind==='counter'?select('value',viz.value,numbers):select('x',viz.x,cols)+select('y',viz.y,numbers);
 return modal(viz.create,`<form id="alert-chart-form" data-submit="alertChartSave" class="alert-dialog-form"><label class="form-field">${esc(viz.title)}<input data-in="alertChartField" data-value="title" maxlength="120" value="${esc(d.title)}"></label>${select('kind',viz.type,viz.kinds)}${fields}${o.error?`<p class="form-error" role="alert">${esc(o.error)}</p>`:''}</form>`,`<button class="btn" type="button" data-a="alertDialogClose">${esc(viz.cancel)}</button><button class="btn primary" type="submit" form="alert-chart-form">${esc(viz.save)}</button>`);
}
export function alertsOverlay(o){
 const u=o.alertSessionId?editors().sessions.get(o.alertSessionId):alertsState();if(!u)return '';
 if(o.type==='alertsSort')return `<div class="popover queries-popover" role="menu" data-pop-root tabindex="-1">${[['created',phrase('Created at')],['name',phrase('Name')],['state',phrase('State')],['schedule',phrase('Schedule')]].map(([k,l])=>`<button class="menu-item" role="menuitemradio" aria-checked="${u.sort===k}" data-a="alertSort" data-value="${k}"><span class="queries-menu-check">${u.sort===k?'✓':''}</span>${l}</button>`).join('')}</div>`;
 if(o.type==='alertsStatus')return statusMenu(u);
 if(o.type==='alertsSchedule')return scheduleDialog(o);
 if(o.type==='alertsMenu')return menuBody(o,u);
 if(o.type==='alertsDestinations')return destinationsBody(o,u);
 if(o.type==='alertsSplit')return modal(t('alerts.split.title'),o.loading?`<p role="status">${esc(t('alerts.working'))}</p>`:o.error?`<p role="alert">${esc(o.error)}</p>`:o.items.length?`<div class="alert-split-pick">${o.items.map(item=>`<button type="button" class="btn" data-a="alertSplitPick" data-id="${esc(item.id)}" ${o.saving?'disabled':''}>${esc(item.name)}</button>`).join('')}</div>`:`<p>${esc(t('alerts.empty'))}</p>`,`<button type="button" class="btn" data-a="alertDialogClose">${esc(t('alerts.cancel'))}</button>`);
 if(o.type==='alertsTemplate')return templateBody(o);
 if(o.type==='alertsRunAs')return runAsBody(o);
 if(o.type==='alertsChart')return chartBody(o,u);
 if(o.type==='alertsConfirm')return modal(o.title,`<p>${esc(o.text)}</p>${o.error?`<p class="form-error" role="alert">${esc(o.error)}</p>`:''}`,`<button class="btn" type="button" data-a="alertDialogClose">${esc(t('alerts.cancel'))}</button><button class="btn primary${o.danger?' danger':''}" type="button" data-a="alertConfirm" ${o.saving?'disabled':''}>${esc(o.label)}</button>`);
 if(o.type==='alertsInfo')return modal(o.title,`<p>${esc(o.text)}</p>`,`<button class="btn primary" type="button" data-a="alertDialogClose">${esc(t('alerts.ok'))}</button>`);
 return '';
}

// ----- actions -----
// Run all: the server runs the SQL of the alert as written, without saving a query of the user (POST /v1/alerts:preview), on
// the compute chosen in Connect; LIMIT 1000 (Run query menu) keeps the first 1000 rows on the screen.
async function runQuery(){
 const u=alertsState(),isNew=u.mode==='new';if(u.run.status==='running')return;
 const f=formFor(u),sql=f.sql||'';
 if(!sql.trim()){u.run=blankRun();render();return;}
 if(!isNew)void saveAlert(u);
 let options;
 try{options={...(legacyOf(u)?{}:await paramFields(u,sql)),warehouseId:f.warehouseId||undefined,rows:u.limit1000?1000:10000};if(!options.parameterSchema){delete options.parameterSchema;delete options.parameters;}}
 catch(error){u.run={...blankRun(),status:'error',error:error.message};render();return;}
 if(!live(u))return;u.run={...blankRun(),status:'running'};u.test={status:'idle'};render();const started=Date.now();
 try{
  const preview=await alertsApi.preview(sql,options,signalNow(u));
  if(formFor(u)!==f||!route()||!live(u))return;
  u.run={status:'ready',columns:preview.columns,rows:preview.rows,ms:Date.now()-started,at:Date.now(),error:null,runId:preview.runId,truncated:preview.truncated};
  f.runSql=sql;if(!preview.columns.some(c=>c.name===f.column))f.column=preview.columns[0]?.name||'';f.columnType=columnType(u,f);
  // Result tabs are saved with the alert (ALR-15): a tab this result cannot draw says so and stays until removed.
  if(!u.tabs.some(x=>x.id===u.activeTab))u.activeTab='';
 }catch(error){if(formFor(u)!==f)return;u.run={...blankRun(),status:'error',error:runError(error)};}
 render();
}
// Test condition: the condition of the panel applied by the server to the result of the last Run all.
async function testCondition(){
 const u=alertsState(),f=formFor(u),run=u.run;if(run.status!=='ready'||!run.runId)return;
 if(!conditionReady(f)){u.test={status:'error',error:t('alerts.test.incomplete')};render();return;}
 const test=u.test={status:'running'};render();
 try{const result=await alertsApi.test(run.runId,conditionOf({...f,columnType:columnType(u,f)}),f.emptyResultState);if(live(u)&&u.run===run&&u.test===test)u.test={status:'ready',result};}
 catch(error){if(live(u)&&u.run===run&&u.test===test)u.test={status:'error',error:describe(error)};}
 render();
}
// Run now (view page and Run alert of the editor): one evaluation right away, as the run as identity, recorded in the history.
async function runNow(){
 const u=alertsState(),alert=u.selected;if(!alert||u.busy)return;
 if(u.view==='edit')await saveAlert(u);
 if(!live(u)||u.note?.ok===false)return;u.busy='run';u.note=null;u.view='';S.ui.params={id:alert.id};history.replaceState(null,'','#/alerts?id='+encodeURIComponent(alert.id));render();
 try{
  const evaluation=await alertsApi.runNow(u.selected);
  if(u.selected?.id!==alert.id||!route()||!live(u))return;
  const items=u.history.items.filter(item=>item.id!==evaluation.id);
  u.history={...u.history,status:'ready',items:[evaluation,...items],error:null};
  if(evaluation.status==='pending')void followEvaluation(alert.id,evaluation.id,signalNow(u),u);
 }catch(error){if(u.selected?.id!==alert.id)return;u.note={ok:false,text:conflict(error)};}
 u.busy=null;render();
}
async function change(action){
 const u=alertsState(),alert=u.selected;if(!alert||u.busy)return;u.busy=action;u.note=null;if(S.ui.overlay?.type==='alertsMenu')closeAlertsOverlay({restoreFocus:false});render();
 try{u.selected=await alertsApi.setState(alert,action);u.note={ok:true,text:action==='pause'?phrase('Alert paused.'):phrase('Alert resumed.')};}
 catch(error){u.note={ok:false,text:conflict(error)};}
 u.busy=null;render();
}
async function loadVersions(more=false,u=alertsState()){
 const a=u.selected;if(!a)return;const v=u.versions,epoch=u.versionsEpoch=(u.versionsEpoch||0)+1;
 u.versions={...v,status:'loading',error:null,...(more?{}:{items:[],nextCursor:null})};render();
 try{const page=await alertsApi.versions(a.id,{cursor:more?v.nextCursor:undefined,signal:signalNow(u)});if(!live(u)||u.selected?.id!==a.id||u.versionsEpoch!==epoch)return;u.versions={...u.versions,status:'ready',items:more?[...v.items,...page.items]:page.items,nextCursor:page.nextCursor};}
 catch(error){if(error?.name==='AbortError'||!live(u)||u.versionsEpoch!==epoch)return;u.versions={...u.versions,status:'error',error:describe(error)};}
 if(route())render();
}
async function loadComments(u=alertsState()){
 const a=u.selected;if(!a)return;const epoch=u.commentsEpoch=(u.commentsEpoch||0)+1;
 u.comments={...u.comments,status:'loading',error:null};render();
 try{const items=await collabApi.threads('alert',a.id,signalNow(u));if(!live(u)||u.selected?.id!==a.id||u.commentsEpoch!==epoch)return;u.comments={...u.comments,status:'ready',items};}
 catch(error){if(error?.name==='AbortError'||!live(u)||u.commentsEpoch!==epoch)return;u.comments={...u.comments,status:'error',error:describe(error)};}
 if(route())render();
}
async function commentWrite(work,u=alertsState()){
 if(u.comments.busy)return;u.comments.busy=true;u.comments.error=null;render();
 try{await work();if(!live(u))return false;u.comments.busy=false;await loadComments(u);return true;}catch(error){u.comments.error=describe(error);}
 u.comments.busy=false;render();return false;
}
// Restore of a version and Move to trash ask first (alertsConfirm); the server keeps the old versions and the trash.
const confirmAsk=(el,spec)=>{openOverlay('alertsConfirm',el);Object.assign(S.ui.overlay,spec);renderOverlay();};
const confirmed={
 async restore(o){const u=alertsState(),restored=await alertsApi.restore(u.selected,o.version);if(!live(u))return;u.selected=restored;u.sql=restored.sql;u.form=formOf(restored);u.tabs=[...(restored.resultTabs||[])];if(!u.tabs.some(x=>x.id===u.activeTab))u.activeTab='';u.params=entriesFromSaved({parameters:restored.parameterSchema,parameterDefaults:restored.parameters},uid);synchronizeResourceModels('alert:'+restored.id,[{id:'sql',content:restored.sql||'',language:'SQL'}]);toast(t('alerts.versions.restored',{version:o.version}));void loadVersions(false,u);},
 async trash(){const u=alertsState(),a=u.selected,w=u.editorWorkspace;await workspaceApi.trashItem(a.id);if(w?.sessions.get(a.id)===u){removeAlertEditor(w,a.id);disposeCellEditor('alert:'+a.id,'sql');}toast(t('alerts.trashed',{name:a.name}));if(route()&&S.ui.alerts===u)location.hash='#/alerts';},
};
// Download of all rows of the alert's SQL (Run query menu › Run and download all rows): run, read every page, save the file.
async function download(format){
 const u=alertsState(),f=formFor(u),sql=f.sql||'';if(!sql.trim())return toast(t('alerts.run.empty'),true);
 try{
  const options={...(legacyOf(u)?{}:await paramFields(u,sql)),warehouseId:f.warehouseId||undefined,rows:1};if(!options.parameterSchema){delete options.parameterSchema;delete options.parameters;}
  if(!live(u))return;const signal=signalNow(u),preview=await alertsApi.preview(sql,options,signal),all=await resultRows(preview.runId,1000000,signal);if(!live(u))return;
  const file=queryExport(all.rows.map(row=>Object.fromEntries(all.columns.map((c,i)=>[c.name,row[i]]))),format);
  const url=URL.createObjectURL(new Blob([file.bytes],{type:file.mime})),link=document.createElement('a');link.href=url;link.download=(f.name||'alert')+'.'+file.extension;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }catch(error){toast(runError(error),true);}
}
let peopleTimer,peopleRequest;
function searchPeople(o){
 const d=o.draft;clearTimeout(peopleTimer);peopleRequest?.abort();const mine=peopleRequest=new AbortController();
 d.searching=true;d.open=true;renderOverlay();
 peopleTimer=setTimeout(async()=>{
  try{d.suggestions=(await permissionsApi.principals(d.query,mine.signal)).items.filter(p=>p.kind==='human');}catch{if(mine.signal.aborted)return;d.suggestions=[];}
  if(mine.signal.aborted||S.ui.overlay!==o)return;d.searching=false;renderOverlay();focus('#alert-run-as');
 },250);
}
async function closeEditorTabs(ids){
 const w=editors();for(const id of ids){const u=w.sessions.get(id);if(!u)continue;await saveAlert(u);if(u.note?.ok===false){activate(id);render();return;}removeAlertEditor(w,id);disposeCellEditor('alert:'+id,'sql');}
 if(!w.order.length){location.hash='#/alerts';return;}activate(w.activeId||w.order[0]);enterEdit(alertsState());editorUrl();renderFocusedEditor(alertsState());
}
const leaveEditor=async()=>{const u=alertsState();if(u.mode==='editor'){await saveAlert(u);if(u.note?.ok===false)return;u.view='';u.left=null;S.ui.params={id:u.selected.id};history.replaceState(null,'','#/alerts?id='+encodeURIComponent(u.selected.id));render();}else location.hash='#/alerts';};
const alertActions={
 alertRetry(){return loadAlerts();},
 alertList(event){event?.preventDefault?.();location.hash='#/alerts';},
 alertCreate(){closeOverlay();createAlert();},
 alertOpen(el,event){if(event&&(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button>0))return;event?.preventDefault();openAlert(el.dataset.id);},
 alertClear(){alertsState().query='';render();},
 alertSortMenu(el){openOverlay('alertsSort',el);renderOverlay();},
 alertSort(el){alertsState().sort=el.dataset.value;closeAlertsOverlay();render();},
 // List: tabs, quick chips, Status chip and the filters panel.
 alertQuick(el){const u=alertsState(),k=el.dataset.value;u.filters={...u.filters,[k]:!u.filters[k]};if(k==='favorite'){render();return;}return reloadList();},
 alertStatusMenu(el){const u=alertsState();u.statusOpen=true;openOverlay('alertsStatus',el);renderOverlay();},
 alertFilters(){const u=alertsState();u.filtersOpen=!u.filtersOpen;render();},
 alertFilterSection(el){const u=alertsState(),k=el.dataset.value;u.sections={...u.sections,[k]:!u.sections[k]};render();},
 alertFiltersClear(){const u=alertsState();u.filters={};u.ownerQuery='';return reloadList();},
 // Location: the Workspace folder picker of Move to; the server lists the alerts of the folder and its subfolders.
 async alertLocationPick(el){const u=alertsState();try{const {openFolderPick,workspaceState}=await import('./workspace.js');await openFolderPick(el,{title:t('alerts.filter.selectLocation'),confirmLabel:t('alerts.filter.select'),toLabel:t('alerts.filter.locationLabel'),start:u.filters.parentId||null,onPick:id=>{const row=workspaceState().rows.get(id);u.filters={...u.filters,parentId:id,parentName:row?.path||row?.name||id};closeAlertsOverlay({restoreFocus:false});void reloadList();}});}catch(error){toast(describe(error),true);}},
 alertLocationClear(){const u=alertsState();const {parentId:_id,parentName:_name,...rest}=u.filters;u.filters=rest;return reloadList();},
 async alertFavorite(el){
  const u=alertsState(),id=el.dataset.id,key=favoriteKey('alert',id),on=!u.favorites.has(key);
  if(S.ui.overlay?.type==='alertsMenu')closeAlertsOverlay({restoreFocus:false});
  try{await activityApi.setFavorite('alert',id,on);on?u.favorites.add(key):u.favorites.delete(key);toast(t(on?'alerts.favoriteOn':'alerts.favoriteOff'));}catch(error){toast(describe(error),true);}
  render();
 },
 // Editor
 alertRun(){return runQuery();},
 alertRunNow(){return runNow();},
 alertTest(){return testCondition();},
 alertPanel(){const u=alertsState();u.side=u.side==='alert'?null:'alert';render();},
 alertSide(el){const u=alertsState(),v=el.dataset.value;if(S.ui.overlay?.type==='alertsMenu')closeAlertsOverlay({restoreFocus:false});u.side=u.side===v?null:v;if(u.side==='versions')void loadVersions();if(u.side==='comments')void loadComments();render();},
 alertLeft(el){const u=alertsState(),v=el.dataset.value;if(S.ui.overlay?.type==='alertsMenu')closeAlertsOverlay({restoreFocus:false});u.left=u.left===v?null:v;if(u.left==='catalog')void ensureCatalogTree();if(u.left==='workspace')void ensureWorkspaceTree();render();},
 alertCatalogRefresh(){return ensureCatalogTree({refresh:true});},
 alertTreeMenu(el){openOverlay('editorTreeMenu',el);Object.assign(S.ui.overlay,{id:el.dataset.id,kind:el.dataset.kind||'Table',name:el.dataset.name||'',insertAction:'alertInsertName'});renderOverlay();focus('[data-pop-root] .menu-item:not([disabled])');},
 async alertInsertName(el){
  const u=alertsState(),key=editorKey(u),f=formFor(u);closeOverlay();renderOverlay();
  try{const text=el.dataset.kind&&el.dataset.kind!=='Table'?el.dataset.value||el.dataset.id:await catalogApi.getTable(el.dataset.id).then(table=>f.sql?.trim()?table.fullName:`SELECT * FROM ${table.fullName} LIMIT 100`);if(!await insertEditorText(key,text))throw new Error(t(legacyOf(u)?'alerts.legacy.readOnly':'alerts.editorUnavailable'));}
  catch(error){toast(error.message,true);}
 },
 alertAdvanced(){const u=alertsState();u.advanced=!u.advanced;render();},
 alertOutput(){const u=alertsState();u.output=!u.output;render();},
 alertOutputExpand(){const u=alertsState();u.outputExpanded=!u.outputExpanded;render();},
 alertClearOutput(){const u=alertsState();closeAlertsOverlay({restoreFocus:false});u.run=blankRun();u.test={status:'idle'};render();},
 alertView(){return leaveEditor();},
 async alertCloseTab(el){closeAlertsOverlay({restoreFocus:false});await closeEditorTabs([el?.dataset.id||editors().activeId]);},
 async alertCloseAllTabs(){closeAlertsOverlay({restoreFocus:false});await closeEditorTabs([...editors().order]);},
 alertTabSelect(el){const u=activate(el.dataset.id);if(!u)return;enterEdit(u);editorUrl();renderFocusedEditor(u);},
 alertTabStep(el){const w=editors(),at=w.order.indexOf(w.activeId),id=el.dataset.value==='recent'?(w.recentId||w.order[(at+w.order.length-1)%w.order.length]):w.order[(at+(el.dataset.value==='left'?-1:1)+w.order.length)%w.order.length];if(!id)return;closeAlertsOverlay({restoreFocus:false});activate(id);enterEdit(alertsState());editorUrl();renderFocusedEditor(alertsState());},
 alertFocus(el){const u=activate(el.dataset.id);renderFocusedEditor(u);},
 alertCloseSplit(){const w=editors();w.splitId=null;w.vertical=false;activate(w.primaryId);renderFocusedEditor(alertsState());},
 alertEdit(){const u=alertsState();if(!u.selected)return;enterEdit(u);activate(u.editorId);for(const visible of visibleAlertEditors(editors()))enterEdit(visible);void loadDestinations({},u);if(u.selected.legacy)void loadQueries(u);editorUrl();render();},
 alertMenu(el){const menu=el.dataset.menu;if(S.ui.overlay?.type==='alertsMenu'&&S.ui.overlay.menu===menu){closeAlertsOverlay();return;}openOverlay('alertsMenu',el);Object.assign(S.ui.overlay,{menu,submenu:null});if(menu==='connect')void computeInfo.refresh(true).then(changed=>{if(changed&&S.ui.overlay?.menu==='connect')renderOverlay();});renderOverlay();},
 alertSubmenu(el){const o=S.ui.overlay;if(o?.type!=='alertsMenu')return;o.submenu=o.submenu===el.dataset.value?null:el.dataset.value;renderOverlay();},
 alertCreateQuery(){closeOverlay();location.hash='#/sql-editor?new=1';},
 // Create new › Notebook, File and Visual data prep: the same creation as the New menu of the app.
 alertCreateItem(el){const type=el.dataset.value;closeOverlay();if(type==='Visual data prep')return createVisualPrep();if(type==='Notebook'||type==='File')return createAuthoring(type);},
 alertOpenExisting(){closeOverlay();location.hash='#/queries';},
 async alertSplit(el){
  const w=editors(),vertical=el?.dataset.vertical==='true';if(S.ui.overlay)closeOverlay();
  if(w.splitId){if(w.vertical!==vertical){w.vertical=vertical;editorUrl();render();}else ALA.alertCloseSplit();return;}
  const other=w.order.find(id=>id!==w.primaryId&&w.sessions.get(id)?.status==='ready');
  if(other){enterEdit(w.sessions.get(other));splitAlertEditor(w,other,vertical);activate(other);renderFocusedEditor(alertsState());return;}
  openOverlay('alertsSplit',el);const o=S.ui.overlay;Object.assign(o,{alertSessionId:w.activeId,vertical,loading:true,items:[],error:null});renderOverlay();
  try{const items=await alertsApi.list({signal:signalNow()});if(S.ui.overlay!==o)return;o.items=items.filter(item=>item.id!==w.primaryId);}
  catch(error){if(S.ui.overlay!==o)return;o.error=describe(error);}
  o.loading=false;if(S.ui.overlay===o)renderOverlay();
 },
 async alertSplitPick(el){
  const o=S.ui.overlay;if(o?.type!=='alertsSplit'||o.saving)return;o.saving=true;renderOverlay();const w=editors();
  const other=await loadAlert(el.dataset.id,{edit:true,background:true});if(S.ui.overlay!==o||!other||!live(other))return;
  if(other.status!=='ready'){o.error=other.error;o.saving=false;renderOverlay();return;}
  splitAlertEditor(w,other.editorId,o.vertical);closeAlertsOverlay({restoreFocus:false});activate(other.editorId);renderFocusedEditor(other);
 },
 alertLimit(){const u=alertsState();u.limit1000=!u.limit1000;renderOverlay();render();},
 alertDownload(el){closeAlertsOverlay({restoreFocus:false});return download(el.dataset.value);},
 alertConnect(el){const u=alertsState(),f=formFor(u);f.warehouseId=el.dataset.value||null;closeAlertsOverlay();changed(0);},
 alertRenameFocus(){closeAlertsOverlay({restoreFocus:false});const input=document.querySelector('.alert-tab-title');input?.focus();input?.select();},
 alertEditorCommand(el){const u=alertsState(),editor=editorFor(editorKey(u)),command=el.dataset.value;closeAlertsOverlay({restoreFocus:false});if(!editor)return toast(t('alerts.editorUnavailable'),true);editor.trigger('menu',command==='find'?'actions.find':command==='replace'?'editor.action.startFindReplaceAction':command,null);editor.focus();},
 async alertAddParameter(){
  const u=alertsState(),f=formFor(u);if(S.ui.overlay)closeAlertsOverlay({restoreFocus:false});if(legacyOf(u))return;
  const names=new Set(scanParameters(f.sql));let n=1;while(names.has('param_'+n))n++;
  if(!await insertEditorText(editorKey(u),':param_'+n))toast(t('alerts.editorUnavailable'),true);
 },
 alertTrash(el){const u=alertsState();if(!u.selected)return;if(S.ui.overlay)closeOverlay();confirmAsk(el,{action:'trash',title:t('alerts.trash.title'),text:t('alerts.trash.text',{name:u.selected.name}),label:t('alerts.menu.trash'),danger:true});},
 async alertConfirm(){
  const o=S.ui.overlay;if(o?.type!=='alertsConfirm'||o.saving)return;o.saving=true;o.error=null;renderOverlay();
  try{await confirmed[o.action](o);if(S.ui.overlay===o)closeAlertsOverlay({restoreFocus:false});render();}
  catch(error){o.saving=false;o.error=conflict(error);if(S.ui.overlay===o)renderOverlay();}
 },
 alertDialogClose(){closeAlertsOverlay();},
 // Notify
 alertDestinations(el){openOverlay('alertsDestinations',el);S.ui.overlay.query='';searchNotifyPeople(S.ui.overlay);renderOverlay();focus('[data-focus="alert-destination-search"]');},
 alertDestinationRemove(el){const f=formFor(alertsState());f.destinations=f.destinations.filter(id=>id!==el.dataset.id);changed(0);},
 alertUserRemove(el){const f=formFor(alertsState());f.users=(f.users||[]).filter(id=>id!==el.dataset.id);changed(0);},
 alertTemplate(el){const f=formFor(alertsState());openOverlay('alertsTemplate',el);Object.assign(S.ui.overlay,{draft:{...(f.template||DEFAULT_TEMPLATE)},error:null});renderOverlay();},
 alertTemplateDefault(){const f=formFor(alertsState());f.template=null;closeAlertsOverlay();changed(0);},
 // Run as (alert page): the identity the scheduled evaluations run as; the server decides who may be chosen.
 alertRunAs(el){if(S.ui.overlay)closeOverlay();openOverlay('alertsRunAs',el);Object.assign(S.ui.overlay,{draft:{query:'',selected:null,suggestions:[],open:false,searching:false},error:null});renderOverlay();focus('#alert-run-as');},
 alertRunAsPick(el){const o=S.ui.overlay;if(o?.type!=='alertsRunAs')return;o.draft.selected={id:el.dataset.id,label:el.dataset.label};o.draft.query=el.dataset.label;o.draft.open=false;renderOverlay();},
 alertSchedule(el){
  const u=alertsState(),a=u.selected,now=new Date();if(S.ui.overlay)closeOverlay();
  openOverlay('alertsSchedule',el);
  Object.assign(S.ui.overlay,{sched:a&&u.mode!=='new'?scheduleFields(a.schedule):{unit:'day',every:1,hour:now.getHours(),minute:now.getMinutes(),weekday:now.getDay(),monthDay:now.getDate(),cron:false,cronText:'',timezone:browserZone()},error:null,saving:false});
  renderOverlay();
 },
 alertSchedCancel(){closeAlertsOverlay();},
 async alertPause(){return change('pause');},
 async alertResume(){return change('resume');},
 async alertHistoryMore(){
  const u=alertsState(),h=u.history;if(!h.nextCursor||h.moreLoading||!u.selected)return;
  const epoch=u.historyEpoch=(u.historyEpoch||0)+1,cursor=h.nextCursor,filters=historyFilters(u);h.moreLoading=true;
  try{const page=await alertsApi.history(u.selected.id,{cursor,filters,signal:signalNow(u)});if(!live(u)||u.historyEpoch!==epoch||u.history!==h)return;u.history={status:'ready',items:[...h.items,...page.items],nextCursor:page.nextCursor,error:null};}
  catch(error){if(live(u)&&u.historyEpoch===epoch)toast(describe(error),true);}finally{h.moreLoading=false;}if(live(u))render();
 },
 alertHistoryClear(){const u=alertsState();u.historyFilters={status:'',from:'',to:''};u.history={...blankHistory(),status:'loading'};render();return loadHistory(u.selected.id,signalNow(u),u);},
 // Version history and comments
 alertVersionsLoad(){return loadVersions();},
 alertVersionsMore(){return loadVersions(true);},
 alertVersionOpen(el){const u=alertsState(),v=Number(el.dataset.value);u.versions={...u.versions,open:u.versions.open===v?null:v};render();},
 alertVersionRestore(el){confirmAsk(el,{action:'restore',version:Number(el.dataset.value),title:t('alerts.versions.restoreTitle'),text:t('alerts.versions.restoreText'),label:t('alerts.versions.confirm')});},
 alertCommentsLoad(){return loadComments();},
 alertCommentTab(el){const u=alertsState();u.comments={...u.comments,tab:el.dataset.value};render();},
 async alertCommentResolve(el){const u=alertsState();await commentWrite(()=>collabApi.setResolved('alert',u.selected.id,el.dataset.id,el.dataset.value==='resolve'),u);},
 // Output: result tabs added with "+" (visualizations of the current result, kept while the editor is open).
 alertResultTab(el){const u=alertsState();u.activeTab=el.dataset.value||'';render();},
 alertResultTabRemove(el){const u=alertsState();u.tabs=u.tabs.filter(x=>x.id!==el.dataset.value);if(u.activeTab===el.dataset.value)u.activeTab='';changed(0);},
 alertResultTabAdd(el){const u=alertsState();if(u.run.status!=='ready')return;const numbers=u.run.columns.filter(c=>isNumericType(c.type));openOverlay('alertsChart',el);Object.assign(S.ui.overlay,{draft:{title:viz.add,kind:numbers.length?'bar':'table',x:u.run.columns[0]?.name||'',y:numbers[0]?.name||'',value:numbers[0]?.name||''},error:null});renderOverlay();},
};
const sched=()=>S.ui.overlay?.sched;
const form=()=>formFor(alertsState());
const setForm=(key,value,delay)=>{form()[key]=value;changed(delay);};
// Changed condition: Test condition result was from the previous condition and exits the screen.
const setCondition=(key,value)=>{alertsState().test={status:'idle'};setForm(key,value,0);};
// Number field: the change arrives between pressing and dropping the mouse on the next button. Redrawing here changes the button and clicking
// is lost, so just schedule the recording.
const typed=event=>{if(event?.type==='change'&&alertsState().mode==='editor')queueSave(600);};
const alertInputs={
 alertSearch(el){alertsState().query=el.value;render();},
 // List filters
 alertStatusFilter(el){const u=alertsState(),v=el.dataset.value,now=new Set(u.filters.status||[]);el.checked?now.add(v):now.delete(v);u.filters={...u.filters,status:[...now]};void reloadList();if(S.ui.overlay?.type==='alertsStatus')renderOverlay();},
 alertOwnerSearch(el){alertsState().ownerQuery=el.value;render();},
 alertOwnerFilter(el){const u=alertsState(),now=new Set(u.filters.owners||[]);el.checked?now.add(el.dataset.value):now.delete(el.dataset.value);u.filters={...u.filters,owners:[...now]};render();},
 alertFlagFilter(el){const u=alertsState();u.filters={...u.filters,[el.dataset.value]:el.checked};render();},
 alertDaysFilter(el){const u=alertsState();u.filters={...u.filters,modified:Number(el.dataset.value)};void reloadList();},
 // Editor fields: a new alert keeps them until Save in Schedule; an alert that exists saves them (PATCH).
 alertName(el,event){
  const u=alertsState(),f=form();f.name=el.value;
  if(u.mode!=='editor'||event?.type!=='change')return;const a=u.selected,name=el.value.trim();if(!name||name===a.name)return;
  return workspaceApi.renameAsset(a.id,name).then(async()=>{const fresh=await alertsApi.get(a.id);if(u.selected?.id===a.id){u.selected=fresh;toast(t('alerts.renamed',{name}));render();}},error=>{f.name=a.name;toast(conflict(error),true);render();});
 },
 alertColumn(el){const u=alertsState(),f=form();f.column=el.value;f.columnType=columnType(u,f);u.test={status:'idle'};changed(0);},
 alertAggregation(el){setCondition('aggregation',el.value);},
 alertOperator(el){setCondition('operator',el.value);},
 alertThreshold(el,event){const u=alertsState(),f=form();if(f.threshold!==el.value){f.threshold=el.value;if(u.test?.status!=='idle'){u.test={status:'idle'};render();}}typed(event);},
 alertThresholdMode(el){const u=alertsState(),f=form();f.thresholdMode=el.value;if(el.value!=='value'&&!f.thresholdColumn)f.thresholdColumn=u.run.columns[0]?.name||f.column;u.test={status:'idle'};changed(0);},
 alertThresholdColumn(el){setCondition('thresholdColumn',el.value);},
 alertFrequency(el){setForm('frequency',el.value,0);},
 alertRetriggerEvery(el,event){form().retriggerEvery=el.value;typed(event);},
 alertRetriggerUnit(el){setForm('retriggerUnit',el.value,0);},
 alertEmpty(el){setCondition('emptyResultState',el.value);},
 alertNotifyOnOk(el){setForm('notifyOnOk',el.checked,0);},
 alertDestinationSearch(el){const o=S.ui.overlay;if(o?.type!=='alertsDestinations')return;o.query=el.value;searchNotifyPeople(o);renderOverlay();},
 alertDestinationToggle(el){const f=form(),id=el.dataset.id;f.destinations=el.checked?[...new Set([...f.destinations,id])]:f.destinations.filter(x=>x!==id);changed(0);renderOverlay();},
 alertUserToggle(el){const f=form(),id=el.dataset.id,users=f.users||[];f.users=el.checked?[...new Set([...users,id])]:users.filter(x=>x!==id);changed(0);renderOverlay();},
 alertTemplateField(el){const o=S.ui.overlay;if(o?.type==='alertsTemplate')o.draft[el.dataset.value]=el.value;},
 alertParamType(el){const u=alertsState(),p=u.params.find(x=>x.id===el.dataset.id);if(!p)return;p.type=el.value;delete p.column;if(u.mode==='editor')queueSave(600);},
 alertParamValue(el,event){const u=alertsState(),p=u.params.find(x=>x.id===el.dataset.id);if(!p)return;p.value=el.value;if(u.mode==='editor'&&event?.type==='change')queueSave(0);},
 alertLegacyQuery(el){
  const u=alertsState(),f=form(),id=el.value,item=u.queries.items.find(x=>x.id===id);if(!id||!item)return;
  return alertsApi.querySql(id,signalNow(u)).then(found=>{if(!live(u)||formFor(u)!==f)return;const who=sessionInfo.get();f.query={tenantId:who.tenantId,workspaceId:who.workspaceId,kind:'query',id,version:String(found.version||item.version)};f.sql=found.sql;f.parameters=found.parameters;u.run=blankRun();synchronizeResourceModels(editorKey(u).replace(/:sql$/,''),[{id:'sql',content:found.sql,language:'SQL'}]);changed(0,u);},error=>toast(describe(error),true));
 },
 alertHistoryStatus(el){const u=alertsState();u.historyFilters={...u.historyFilters,status:el.value};u.history={...blankHistory(),status:'loading'};render();return loadHistory(u.selected.id,signalNow(u),u);},
 alertHistoryFrom(el,event){const u=alertsState();u.historyFilters={...u.historyFilters,from:el.value};if(event?.type!=='change')return;u.history={...blankHistory(),status:'loading'};render();return loadHistory(u.selected.id,signalNow(u),u);},
 alertHistoryTo(el,event){const u=alertsState();u.historyFilters={...u.historyFilters,to:el.value};if(event?.type!=='change')return;u.history={...blankHistory(),status:'loading'};render();return loadHistory(u.selected.id,signalNow(u),u);},
 alertCommentDraft(el){alertsState().comments.draft=el.value;},
 alertRunAsQuery(el){const o=S.ui.overlay;if(o?.type!=='alertsRunAs')return;o.draft.query=el.value;o.draft.selected=null;searchPeople(o);},
 alertChartField(el){const o=S.ui.overlay;if(o?.type!=='alertsChart')return;o.draft[el.dataset.value]=el.value;if(el.dataset.value==='kind')renderOverlay();},
 alertSchedUnit(el){sched().unit=el.value;renderOverlay();},
 alertSchedEvery(el){sched().every=el.value;},
 alertSchedHour(el){sched().hour=Number(el.value);},
 alertSchedMinute(el){sched().minute=Number(el.value);},
 alertSchedWeekday(el){sched().weekday=Number(el.value);},
 alertSchedMonthDay(el){sched().monthDay=Number(el.value);},
 alertSchedCron(el){const s=sched();s.cron=el.checked;if(s.cron&&!s.cronText){try{s.cronText=quartzOf(s);}catch{s.cronText='';}}renderOverlay();},
 alertSchedCronText(el){sched().cronText=el.value;},
 alertSchedZone(el){sched().timezone=el.value;},
};
// The New Alert form as AlertRequest fields.
async function newAlertFields(u,f,schedule){
 const column=u.run.columns.find(c=>c.name===f.column);if(!column)throw Error(phrase('Choose the column to watch in Condition.'));
 if(!OPERATORS.some(([v])=>v===f.operator))throw Error(t('alerts.test.incomplete'));
 if(!conditionReady(f))throw Error(phrase('Enter the value to compare with in Condition.'));
 const base={name:f.name,column:column.name,columnType:column.type,operator:f.operator,threshold:f.threshold,aggregation:f.aggregation,thresholdMode:f.thresholdMode,thresholdColumn:f.thresholdColumn,schedule,parentId:u.newParams?.parent||undefined,emptyResultState:f.emptyResultState,notification:notificationOf(f),warehouseId:f.warehouseId||undefined,resultTabs:u.tabs};
 const params=await paramFields(u,f.sql);return {...base,sql:f.sql,...(params.parameterSchema?{parameterSchema:params.parameterSchema,parameters:params.parameters}:{parameters:{}})};
}
const alertSubmits={
 alertNoop(){},
 // Save in the schedule dialog: creates the new alert (the API needs the SQL, the condition and the schedule together) or
 // changes the schedule of the alert that exists.
 async alertSchedSave(){
  const o=S.ui.overlay,u=alertsState();if(o?.type!=='alertsSchedule'||o.saving)return;
  o.error=null;o.saving=true;renderOverlay();
  try{
   const schedule=scheduleSpec(o.sched);
   if(u.mode==='editor'&&u.selected){await saveAlert(u);if(!live(u)||u.note?.ok===false)return;u.selected=await alertsApi.update(u.selected,{schedule});closeAlertsOverlay({restoreFocus:false});toast(t('alerts.scheduleSaved'));render();return;}
   if(u.mode!=='new')return;
   const f=form();
   if(!f.name.trim())throw Error(phrase('Enter a name for the alert.'));
   if(u.run.status!=='ready'||f.runSql!==f.sql)throw Error(t('alerts.runFirst'));
   const fields=await newAlertFields(u,f,schedule);
   if(!live(u)||!route())return;const created=await alertsApi.create(fields);
   closeAlertsOverlay({restoreFocus:false});removeAlertEditor(editors(),'new');disposeCellEditor('alert:new','sql');toast(phrase('Alert created'));openAlert(created.id);return;
  }catch(error){o.error=error.status?conflict(error):error.message;}
  o.saving=false;if(S.ui.overlay===o)renderOverlay();
 },
 alertTemplateSave(){
  const o=S.ui.overlay;if(o?.type!=='alertsTemplate')return;
  const subject=String(o.draft.subject||''),body=String(o.draft.body||'');
  if(!subject.trim()||!body.trim()){o.error=t('alerts.template.required');renderOverlay();return;}
  const unknown=[...`${subject}\n${body}`.matchAll(/\{\{\s*([A-Za-z_]+)\s*\}\}/g)].map(m=>m[1]).find(name=>!TEMPLATE_VARIABLES.includes(name));
  if(unknown){o.error=t('alerts.template.unknown',{name:unknown});renderOverlay();return;}
  form().template={subject,body};closeAlertsOverlay();changed(0);
 },
 async alertRunAsSave(){
  const o=S.ui.overlay,u=alertsState();if(o?.type!=='alertsRunAs'||o.saving||!o.draft.selected||!u.selected)return;
  o.saving=true;o.error=null;renderOverlay();
  try{u.selected=await alertsApi.update(u.selected,{runAs:o.draft.selected.id});if(u.form?.alertId===u.selected.id)u.form.runAs=u.selected.runAs;closeAlertsOverlay({restoreFocus:false});toast(t('alerts.runAs.saved',{name:o.draft.selected.label}));render();}
  catch(error){o.saving=false;o.error=error.status===404?t('alerts.runAs.denied'):conflict(error);if(S.ui.overlay===o)renderOverlay();}
 },
 alertChartSave(){
  const o=S.ui.overlay,u=alertsState();if(o?.type!=='alertsChart'||u.run.status!=='ready')return;
  const d=o.draft,title=String(d.title||'').trim();if(!title){o.error=viz.changed;renderOverlay();return;}
  const made={id:uid(),title,kind:d.kind,mapping:d.kind==='table'?{columns:u.run.columns.map(c=>c.name).slice(0,100)}:d.kind==='counter'?{value:d.value}:{x:d.x,y:d.y?[d.y]:[]}};
  const error=visualizationError(made,{columns:u.run.columns,rows:u.run.rows.map(row=>Object.fromEntries(u.run.columns.map((c,i)=>[c.name,row[i]])))});
  if(error){o.error=error;renderOverlay();return;}
  if(u.tabs.length>=20){o.error=viz.limit;renderOverlay();return;}
  u.tabs=[...u.tabs,made];u.activeTab=made.id;closeAlertsOverlay({restoreFocus:false});changed(0);
 },
 async alertComment(formEl){const u=alertsState(),text=String(new FormData(formEl).get('text')||'').trim();if(!text||!u.selected)return;if(await commentWrite(()=>collabApi.create('alert',u.selected.id,null,text),u))u.comments.draft='';render();},
 async alertCommentReply(formEl){const u=alertsState(),text=String(new FormData(formEl).get('text')||'').trim();if(!text||!u.selected)return;await commentWrite(()=>collabApi.reply('alert',u.selected.id,formEl.dataset.id,text),u);},
};

function bindAlertSession(handlers){
 return Object.fromEntries(Object.entries(handlers).map(([name,handler])=>[name,function(el,...args){
  const id=el?.closest?.('[data-alert-session]')?.dataset.alertSession||S.ui.overlay?.alertSessionId;
  if(id&&!(name==='alertCloseTab'&&el?.dataset.id)&&!activate(id))return;
  const u=alertsState(),before=S.ui.overlay,result=handler(el,...args);
  if(S.ui.overlay&&S.ui.overlay!==before&&S.ui.overlay.type?.startsWith('alerts')&&u.editorId)S.ui.overlay.alertSessionId=u.editorId;
  return result;
 }]));
}
export const ALA=bindAlertSession(alertActions),ALI=bindAlertSession(alertInputs),ALS=bindAlertSession(alertSubmits);

if(typeof document!=='undefined')document.addEventListener('keydown',event=>{
 if(!route()||profileLocal.session().status!=='active'||S.ui.overlay||alertsState().view!=='edit'||!(event.ctrlKey||event.metaKey))return;
 const key=event.key.toLowerCase();let action,value,vertical=false;
 if(event.altKey){
  if(key==='arrowleft'){action='alertTabStep';value='left';}
  else if(key==='arrowright'){action='alertTabStep';value='right';}
  else if(key==='w')action='alertCloseTab';
  else if(event.shiftKey&&key==='a')action='alertCloseAllTabs';
  else if(event.code==='Backslash'){action='alertSplit';vertical=event.shiftKey;}
 }else if(key==='e'){action='alertTabStep';value='recent';}
 if(!action)return;event.preventDefault();event.stopPropagation();Promise.resolve(ALA[action]({dataset:{value,vertical:String(vertical)}})).catch(error=>toast(error.message,true));
},true);
