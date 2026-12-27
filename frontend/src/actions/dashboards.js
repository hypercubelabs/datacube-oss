import {friendlyError} from '../real/friendly.js';
import {standardModal} from '../components/modal-standard.js';
import {DASHBOARD_CROSS as cx} from '../core/dashboard-cross-filter-strings.js';
import {validCrossSelections,crossFilterValues,selectionFromResult,toggledSelection} from '../services/dashboard-cross-filters.js';
import {personLabel,loadPeople} from '../services/people.js';
import {parseTags,putTags} from '../services/list-meta.js';
import {tagsDialog} from '../components/tags-dialog.js';
// SQL dashboards on the real API. The draft lives in memory while it is edited and is saved to the server (If-Match +
// Idempotency-Key); published versions are read as the server returns them. Widgets point at saved queries.
import {S} from '../core/store.js';
import {dashboardsApi,WIDGET_KINDS,TEXT_KIND} from '../services/dashboards-api.js';
import {workspaceApi} from '../services/workspace-api.js';
import {renameFirstFree} from '../core/default-names.js';
import {sessionInfo} from '../core/session-info.js';
import {tessApi} from '../services/tess-api.js';
import {tessStatus} from '../services/tess-status.js';
import {widgetBody,scheduleDraft} from '../services/dashboard-bodies.js';
import {mutate} from '../real/api.js';
import {FILTER_TYPES,toTyped,fromTyped,typeLabel} from '../services/typed-values.js';
import {SCHEDULE_UNITS} from '../services/job-bodies.js';
import {saveFields,entriesFromSaved} from '../services/query-parameters.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {esc,focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {activityApi} from '../services/activity-api.js';
import {phrase, intlLocale,t} from '../core/i18n.js';
import {runFailureText} from '../real/run-errors.js';
import {emptyFilters,listFilters,dashboardSamples,sampleDraft,dashboardDomains} from '../services/dashboard-list.js';
import {exportDashboard,parseDashboardFile,DASHBOARD_FILE_MAX} from '../services/dashboard-files.js';
import {feedbackApi,FEEDBACK_MAX} from '../services/feedback-api.js';
import {discoverDomains} from '../services/discover-domains.js';
import {filesApi} from '../services/files-api.js';
import {favoriteKey} from '../services/activity-api.js';
import {zones} from '../services/preferences-bodies.js';
import {request,segment} from '../real/api.js';
import {notificationsApi} from '../services/notifications-api.js';
import {typeLabel as destinationTypeLabel} from '../services/notifications-bodies.js';
import {permissionsApi} from '../services/permissions-api.js';

let listRequest,saveTimer;
const describe=error=>friendlyError(error);
const stamp=()=>new Date().toISOString().replace(/[-:T]/g,'').slice(0,14);
const fresh=()=>({real:true,mode:'list',status:'idle',items:[],error:null,query:'',sort:'relevance',nextCursor:null,selected:null,activePage:null,selectedWidget:null,dirty:false,incomplete:null,rev:0,saving:false,editorError:null,nameDraft:null,widgetData:{},pending:new Set(),queries:null,queryColumns:{},columnsStatus:{},filterText:{},filterError:null,crossSelections:[],crossSeq:0,dataEpoch:0,widgetRequests:{},schedule:null,filters:emptyFilters(),filtersOpen:false,sections:{},view:'list',ownerQuery:'',tagQuery:'',domainQuery:'',domainOptions:null,locations:null,sharedIds:null,history:{undo:[],redo:[],at:0},editorTab:'canvas',images:{},datasetSql:{},datasetPreview:{}});
export const dashboardsState=()=>{if(!S.ui.dashboards?.real)S.ui.dashboards=fresh();const u=S.ui.dashboards;u.crossSelections??=[];u.crossSeq??=0;u.dataEpoch??=0;u.widgetRequests??={};u.filters??=emptyFilters();u.sections??={};u.history??={undo:[],redo:[],at:0};u.editorTab??='canvas';u.images??={};u.datasetSql??={};u.datasetPreview??={};return u;};
export const queryColumnKey=ref=>ref?JSON.stringify([ref.tenantId,ref.workspaceId,ref.id,ref.version]):'';
export const ownerLabel=id=>personLabel(id);
const current=()=>S.ui.route==='dashboards';
const MAPPING_ERROR=phrase('Choose the query and the columns of every widget to save the draft.');

// ----- document helpers -----
export const widgetReady=w=>{
 if(w?.kind===TEXT_KIND)return true;
 if(!w?.query||!w.mapping)return false;const m=w.mapping;
 return w.kind==='table'?m.columns?.length>0:['counter','histogram'].includes(w.kind)?!!m.value:!!m.x&&m.y?.length>0;
};
function validDoc(doc){
 if(!doc?.pages?.length)return phrase('Add a page.');
 for(const page of doc.pages){if(!page.widgets.length)return phrase`Page ${page.title} needs at least one widget.`;if(page.widgets.some(w=>!widgetReady(w)||!w.title.trim()))return MAPPING_ERROR;}
 return null;
}
const newId=prefix=>prefix+'-'+Math.random().toString(36).slice(2,8);
const versionOk=ref=>ref&&/^[1-9][0-9]{0,8}$/.test(String(ref.version));
function defaultMapping(kind,columns){
 const names=columns.map(c=>c.name),numeric=columns.filter(c=>['integer','decimal','double'].includes(c.type)).map(c=>c.name);
 if(kind==='table')return {columns:names.slice(0,100)};
 if(kind==='histogram')return {value:numeric[0]||names[0],bins:10};
 if(kind==='counter')return {value:numeric[0]||names[0]};
 const x=kind==='scatter'?numeric[0]||names[0]:names[0],y=(numeric.length?numeric:names.slice(1)).filter(name=>name!==x);return {x,y:(y.length?y:names.slice(0,1)).slice(0,kind==='pie'?1:10)};
}

// ----- global filters -----
// What the viewer typed in the filter bar, as TypedValues, only for filters whose text differs from the default.
export const filterText=(u,f)=>Object.hasOwn(u.filterText,f.column)?u.filterText[f.column]:fromTyped(f.default);
function changedFilters(u){const out={};for(const f of u.selected?.doc.filters||[]){if(!Object.hasOwn(u.filterText,f.column)||u.filterText[f.column]===fromTyped(f.default))continue;Object.defineProperty(out,f.column,{value:toTyped(f.type,u.filterText[f.column]),enumerable:true,configurable:true,writable:true});}return out;}
const COLUMN=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
function readFilterRows(draft){
 if(draft.length>20)throw Error(phrase('A dashboard has up to 20 global filters.'));const seen=new Set(),out=[];
 for(const row of draft){const column=String(row.column||'').trim();if(!COLUMN.test(column))throw Error(phrase('Enter a column name: letters, numbers, _ . : or -, starting with a letter or number.'));if(seen.has(column))throw Error(phrase('Each column can have one filter: ')+column+'.');seen.add(column);
  let value;try{value=toTyped(row.type,row.text);}catch(error){throw Error(phrase('Default value of ')+column+': '+error.message);}out.push({column,type:row.type,default:value});}
 return out;
}
// ----- list -----
export function cancelDashboards(){listRequest?.abort();const u=dashboardsState();u.dataEpoch++;u.crossSeq++;}
export async function flushDashboardDraft(){clearTimeout(saveTimer);const u=S.ui.dashboards;if(u?.real&&u.dirty&&u.selected?.mode==='draft'&&!u.saving&&!validDoc(u.selected.doc))await saveDraft();return true;}
async function loadList(){
 listRequest?.abort();const controller=listRequest=new AbortController(),u=dashboardsState();u.status='loading';u.error=null;render();
 try{let items=[],cursor;for(let n=0;n<3;n++){const page=await dashboardsApi.list({cursor,signal:controller.signal,filters:listFilters(u)});items.push(...page.items);cursor=page.nextCursor;if(!cursor)break;}if(controller.signal.aborted||!current())return;u.items=items;u.nextCursor=cursor;u.status='ready';}
 catch(error){if(controller.signal.aborted||!current())return;u.items=[];u.status='error';u.error=describe(error);}
 if(current())render();
}
export async function loadDashboards({enter=false}={}){
 const u=dashboardsState(),p=S.ui.params||{};
 if(enter){clearTimeout(saveTimer);}
 if(p.id){return openEditor(p.id,p.mode==='published'?'published':'draft');}
 // View samples gallery (#/dashboards?view=samples): the two the reference product samples; nothing is read until Import.
 if(p.view==='samples'){Object.assign(u,{mode:'gallery',selected:null,editorError:null,sampleError:null,sampleBusy:null});render();return;}
 Object.assign(u,{mode:'list',selected:null,editorError:null});
 await loadList();
 if(p.create==='1'&&current())openCreate();
}
export function openDashboard(id,{mode}={}){flushDashboardDraft();location.hash='#/dashboards?id='+encodeURIComponent(id)+(mode?'&mode='+mode:'');}
// Has a published version: open as published, or a draft whose application points at a release. The schedule runs that version.
const released=d=>d.published||!!d.application?.release;
export function createDashboard(){location.hash='#/dashboards?create=1';}

// ----- editor -----
// TODO(recents): record the opening here once the activity API accepts the dashboard kind (today: dataset, query, run).
async function openEditor(id,mode){
 const u=dashboardsState(),opening=Symbol();u.opening=opening;const identity=JSON.stringify(sessionInfo.get());clearTimeout(saveTimer);Object.assign(u,{mode:'editor',status:'loading',error:null,editorError:null,incomplete:null,dirty:false,rev:0,saving:false,widgetData:{},pending:new Set(),selectedWidget:null,nameDraft:null,queryColumns:{},columnsStatus:{},columnRequests:{},filterText:{},filterError:null,crossSelections:[],crossSeq:(u.crossSeq??0)+1,dataEpoch:(u.dataEpoch??0)+1,widgetRequests:{},history:{undo:[],redo:[],at:0},editorTab:'canvas',datasetSql:{},datasetPreview:{},activeDataset:null});render();
 try{
  let opened;
  try{opened=await dashboardsApi.open(id,mode);}catch(error){if(mode==='draft'&&error.status===404){opened=await dashboardsApi.open(id,'published');mode='published';}else throw error;}
  if(!current()||u.opening!==opening||JSON.stringify(sessionInfo.get())!==identity)return;
  void activityApi.record('app',id);
  const app=opened.value.application;
  u.selected={id,mode,etag:opened.etag,application:app,documentDigest:opened.value.documentDigest,doc:{title:app.title,pages:structuredClone(opened.value.pages),filters:structuredClone(opened.value.filters||[]),datasets:structuredClone(opened.value.datasets||[])},canEdit:mode==='draft',published:app.state==='published'||!!app.release,favorite:false};
  u.activePage=u.selected.doc.pages[0]?.id;u.status='ready';
  void loadQueryNames(u,opening);
  void loadEditorFavorite(u,opening,id);
  void loadImages(u);
  void loadScheduleAccess(u,opening);
  if(mode==='published'){const selected=u.selected;void dashboardsApi.open(id,'draft').then(()=>{if(u.selected===selected&&u.opening===opening)selected.hasDraft=true;},()=>{});}
  void loadPageWidgets();
 }catch(error){if(!current()||u.opening!==opening)return;u.status='error';u.error=describe(error);}
 if(current())render();
}
// Header button of a published dashboard (R4A, DSH-18): Schedule for who can manage the schedule, Subscribe for who only reads it.
// With an answer (no scheduler, or the request failed), the button stays Schedule and the dialog says why.
async function loadScheduleAccess(u,opening){const d=u.selected;if(!released(d))return;try{const found=await dashboardsApi.schedules(d.id);if(u.opening!==opening||u.selected!==d)return;d.scheduleAccess=found.canManage?'manage':'subscribe';if(current())render();}catch{/* the button stays Schedule */}}
const page=u=>u.selected?.doc.pages.find(p=>p.id===u.activePage)||u.selected?.doc.pages[0];
// Saved queries with their Workspace names, one list read per opened dashboard: widget headers and the query selector show the name, not the identifier.
// If the list fails, the header keeps the stored title and the selector its current query.
async function loadQueryNames(u,opening){try{const queries=await dashboardsApi.queries();if(u.opening===opening){u.queries=queries;if(current())render();}}catch{/* stored titles stay */}}
// Why a widget shows on the date. 403 is a missing permission; the owner of the query and whoever deleted it learn that it is in Trash (409)
// or was permanently deleted (404 on widget.query). Any other refusal keeps its own sentence, never a permission message it did not say.
const queryRemoved=error=>error.code==='query_in_trash'||error.status===404&&error.details?.some(d=>d.field==='widget.query');
const widgetFailure=error=>error.status===403?{status:'denied',error:describe(error)}
 :error.code==='query_in_trash'?{status:'error',error:runFailureText({failure:{code:'query_in_trash'}},'widget query')}
 :queryRemoved(error)?{status:'error',error:t('dashboards.widget.queryDeleted')}:{status:'error',error:describe(error)};
function widgetFilters(u,w){return crossFilterValues(u.selected.doc,u.activePage,w,changedFilters(u),u.crossSelections);}
function reloadCrossTargets(u){u.dataEpoch++;for(const w of page(u)?.widgets??[]){const sig=JSON.stringify(widgetFilters(u,w));if(u.widgetData[w.id]?.filterSignature!==sig)delete u.widgetData[w.id];}render();void loadPageWidgets();}
async function loadPageWidgets(){const u=dashboardsState(),p=page(u);if(!p)return;for(const w of p.widgets){if(p!==page(u))break;if(w.kind!==TEXT_KIND&&widgetReady(w)&&!u.widgetData[w.id])await loadWidget(w);}}
async function loadWidget(w){
 const u=dashboardsState(),d=u.selected,p=page(u);if(!d||!p?.widgets.some(x=>x.id===w.id)||w.kind===TEXT_KIND||!widgetReady(w))return;
 const epoch=u.dataEpoch,identity=JSON.stringify(sessionInfo.get()),token=Symbol();u.widgetRequests??={};u.widgetRequests[w.id]=token;
 const active=()=>current()&&u.selected===d&&u.activePage===p.id&&u.dataEpoch===epoch&&u.widgetRequests[w.id]===token&&JSON.stringify(sessionInfo.get())===identity;let filterSignature='';
 u.widgetData[w.id]={status:'loading'};if(current())render();
 try{
  u.pending.delete(w.id);while(u.saving&&active())await new Promise(resolve=>setTimeout(resolve,100));if(!active())return;
  if(d.mode==='draft'&&u.dirty)await saveDraft();if(!active())return;if(u.dirty)throw Error(cx.changed);
  const values=widgetFilters(u,w);filterSignature=JSON.stringify(values);const data=await dashboardsApi.widgetData(d.id,w.id,d.mode,d.etag,undefined,values);if(!active())return;
  u.widgetData[w.id]={status:'ready',data,filterSignature};
 }catch(error){if(!active())return;u.widgetData[w.id]={...widgetFailure(error),filterSignature};if([401,403,404,410].includes(error.status)||queryRemoved(error)){delete u.queryColumns[queryColumnKey(w.query)];if(u.columnRequests)delete u.columnRequests[queryColumnKey(w.query)];}const next=u.crossSelections.filter(s=>s.source!==w.id);if(next.length!==u.crossSelections.length){u.crossSelections=next;u.crossSeq++;reloadCrossTargets(u);}}
 if(active())render();
}

async function saveDraft(){
 const u=dashboardsState(),d=u.selected;if(!d||d.mode!=='draft'||u.saving)return;
 const bad=validDoc(d.doc);if(bad){u.incomplete=bad;if(current())render();return;}
 u.incomplete=null;u.saving=true;const rev=u.rev,identity=JSON.stringify(sessionInfo.get()),active=()=>u.selected===d&&JSON.stringify(sessionInfo.get())===identity;if(current())render();
 try{
  const previousDigest=d.application.documentDigest,saved=await dashboardsApi.saveDraft(d.id,d.etag,structuredClone(d.doc));if(!active())return;const changedReceipt=previousDigest!==saved.value.application.documentDigest;d.etag=saved.etag;d.application=saved.value.application;d.documentDigest=saved.value.documentDigest;if(u.rev===rev)u.dirty=false;
  const pending=[...u.pending];u.pending.clear();u.saving=false;
  if(changedReceipt){u.dataEpoch++;u.crossSeq++;u.crossSelections=[];u.widgetData={};}queueMicrotask(()=>{if(active()&&current())void loadPageWidgets();});
 }catch(error){if(!active())return;u.editorError=error.status===409||error.status===412?phrase('This dashboard changed elsewhere. Reload the saved version to keep editing.'):describe(error);}
 if(active()){u.saving=false;if(current())render();}
}
function edit(mutateDoc,{reload=null}={}){
 const u=dashboardsState(),d=u.selected;if(!d||d.mode!=='draft')return;
 remember(u,d);const before=JSON.stringify(u.crossSelections);mutateDoc(d.doc);u.crossSelections=validCrossSelections(d.doc,u.activePage,u.crossSelections);if(JSON.stringify(u.crossSelections)!==before){u.crossSeq++;queueMicrotask(()=>{if(current()&&u.selected===d)reloadCrossTargets(u);});}u.dirty=true;u.rev++;if(reload){delete u.widgetData[reload];u.pending.add(reload);}
 clearTimeout(saveTimer);saveTimer=setTimeout(()=>void saveDraft(),900);if(current())render();
}
const findWidget=(u,id)=>u.selected?.doc.pages.flatMap(p=>p.widgets).find(w=>w.id===id);
// ----- undo / redo (DSH-12) -----
// Each change of the draft keeps the document as it was before; a burst of typing (changes under a second apart) is one step.
// Undo and Redo put a kept document back and save it as the draft, like any other edit.
const HISTORY_MAX=50;
function remember(u,d){const h=u.history,now=Date.now();if(h.owner!==d||now-h.at>1000){h.undo.push(structuredClone(d.doc));if(h.undo.length>HISTORY_MAX)h.undo.shift();}h.owner=d;h.at=now;h.redo=[];}
function restore(direction){
 const u=dashboardsState(),d=u.selected,h=u.history;if(!d||d.mode!=='draft'||!d.canEdit||h.owner!==d)return;
 const from=direction==='undo'?h.undo:h.redo,to=direction==='undo'?h.redo:h.undo;if(!from.length)return;
 to.push(structuredClone(d.doc));d.doc=from.pop();h.at=0;
 if(!d.doc.pages.some(p=>p.id===u.activePage))u.activePage=d.doc.pages[0]?.id;if(u.selectedWidget&&!findWidget(u,u.selectedWidget))u.selectedWidget=null;
 u.crossSelections=[];u.crossSeq++;u.dataEpoch++;u.widgetData={};u.dirty=true;u.rev++;
 clearTimeout(saveTimer);saveTimer=setTimeout(()=>void saveDraft(),900);render();void loadImages(u);
}
// ----- favorite of the opened dashboard (DSH-13) -----
async function loadEditorFavorite(u,opening,id){try{const keys=await activityApi.favoriteKeys();if(u.opening===opening&&u.selected?.id===id){u.selected.favorite=keys.has(favoriteKey('app',id));if(current())render();}}catch{/* the star stays off */}}
// ----- images (DSH-11) -----
// An image of the canvas is a Workspace file (/v1/files) whose text is the image as a data URL, shown by a text widget with the
// markdown ![alt](file:ID). Each viewer reads the file with their own permission; nothing else stores the image.
export const IMAGE_REF=/!\[([^\]]*)\]\(file:([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})\)/g;
export const IMAGE_DATA=/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
export const imageMarkdown=(alt,fileId)=>`![${String(alt??'').replace(/[\[\]\n\r]/g,' ').trim()}](file:${fileId})`;
async function loadImages(u){
 const d=u.selected;if(!d)return;const ids=new Set();
 for(const p of d.doc.pages)for(const w of p.widgets)if(w.kind===TEXT_KIND)for(const m of String(w.markdown||'').matchAll(IMAGE_REF))ids.add(m[2]);
 for(const id of ids){if(u.images[id])continue;u.images[id]={status:'loading'};
  try{const {doc}=await filesApi.get(id);if(!IMAGE_DATA.test(doc.content))throw Error(t('dashboards.image.invalid'));u.images[id]={status:'ready',src:doc.content};}
  catch(error){u.images[id]={status:'error',error:[403,404].includes(error.status)?t('dashboards.image.denied'):error.message};}
  if(u.selected===d&&current())render();}
}
async function readColumns(w){
 const u=dashboardsState();if(!w.query)return;const key=queryColumnKey(w.query),d=u.selected,epoch=u.dataEpoch,identity=JSON.stringify(sessionInfo.get()),token=Symbol();u.columnRequests??={};u.columnRequests[key]=token;const active=()=>current()&&u.selected===d&&u.dataEpoch===epoch&&u.columnRequests[key]===token&&JSON.stringify(sessionInfo.get())===identity;
 if(u.queryColumns[key])return u.queryColumns[key];
 u.columnsStatus[key]={status:'loading'};if(current())render();
 try{const columns=await dashboardsApi.queryColumns(w.query);if(!active())return;u.queryColumns[key]=columns;u.columnsStatus[key]={status:'ready'};}
 catch(error){if(!active())return;u.columnsStatus[key]={status:'error',error:describe(error)};}
 if(current())render();return u.queryColumns[key];
}
async function chooseQuery(widgetId,queryId){
 const u=dashboardsState();if(!u.queries)u.queries=await dashboardsApi.queries();
 const found=u.queries.find(q=>q.id===queryId);if(!found)return;
 if(!versionOk(found.ref)){toast(phrase('This query has no saved numbered version. Save it in the SQL Editor first.'),true);return;}
 edit(doc=>{const w=doc.pages.flatMap(p=>p.widgets).find(x=>x.id===widgetId);w.query=found.ref;w.mapping=null;delete w.crossFilter;});
 const w=findWidget(u,widgetId),columns=await readColumns(w);
 if(columns)edit(()=>{w.mapping=defaultMapping(w.kind,columns);if(!w.title.trim())w.title=found.name||found.id;},{reload:widgetId});
}

// ----- create -----
async function openCreate(el){
 const u=dashboardsState();openOverlay('dashboardsCreate',el);Object.assign(S.ui.overlay,{error:null,saving:false,queries:null,title:phrase('Untitled dashboard')});renderOverlay();
 try{u.queries=await dashboardsApi.queries();}catch(error){S.ui.overlay.error=describe(error);}
 if(S.ui.overlay?.type==='dashboardsCreate'){S.ui.overlay.queries=u.queries;renderOverlay();}
}
// A dashboard needs a widget, and a widget needs a saved query: start from a table widget of the chosen query.
async function createWith(title,query,columns,parentId){
 const widget={id:newId('widget'),title:query.name||query.id,kind:'table',query:query.ref,mapping:{columns:columns.map(c=>c.name)}};
 const result=await dashboardsApi.create(title,[{id:newId('page'),title:phrase('Page 1'),widgets:[widget]}],parentId);
 openDashboard(result.value.application.ref.id,{mode:'draft'});return result;
}
// SQL Editor › File › Add to dashboard: the saved query becomes a table widget, on a new dashboard or at the end of the first page
// of an existing draft (the draft requires editing the dashboard). Opens the dashboard in editing.
export async function addQueryToDashboard(dashboardId,query,columns){
 if(!dashboardId)return createWith(phrase`${query.name||query.id} dashboard`,query,columns);
 const opened=await dashboardsApi.open(dashboardId,'draft');
 const doc={title:opened.value.application.title,pages:structuredClone(opened.value.pages),filters:structuredClone(opened.value.filters||[])};
 doc.pages[0].widgets.push({id:newId('widget'),title:query.name||query.id,kind:'table',query:query.ref,mapping:{columns:columns.map(c=>c.name)}});
 const saved=await dashboardsApi.saveDraft(dashboardId,opened.etag,doc);
 openDashboard(dashboardId,{mode:'draft'});return saved;
}
export async function dashboardFromTable(table){
 const id=`${table.name}-dashboard-${stamp()}`,name=table.fullName||`${table.catalog}.${table.schema}.${table.name}`;
 const saved=(await mutate('/v1/queries:save',{queryId:id,sql:`SELECT * FROM ${name}`,dialect:'duckdb',parameters:null,context:{catalog:table.catalog,schema:table.schema}})).body;await renameFirstFree(async n=>(await workspaceApi.renameAsset(id,n)).name,[phrase`${table.name} dashboard data`,phrase`${table.name} dashboard data ${stamp()}`]);
 const columns=(table.columns||[]).map(c=>({name:c.name}));
 return createWith(phrase`${table.name} dashboard`,{id,ref:saved.ref},columns);
}

// ----- overlays -----
export function closeDashboardsOverlay(options={}){const opener=closeOverlay();renderOverlay();if(options.restoreFocus!==false)focus(opener);}
const menu=body=>`<div class="popover dashboards-popover" role="menu" data-pop-root tabindex="-1">${body}</div>`;
const OFF=`disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
const field=(label,name,value,extra='')=>`<label class="form-field">${label}<input name="${name}" value="${esc(value??'')}" ${extra}></label>`;
function filtersDialog(o){
 const rows=o.draft.map((r,i)=>`<div class="dash-filter-row"><label>${phrase`Column`}<input name="column" list="dash-filter-columns" maxlength="128" aria-label="${phrase`Filter ${i+1} column`}" data-in="dashboardsFilterField" data-index="${i}" data-field="column" value="${esc(r.column)}" ${i===o.draft.length-1&&o.focusLast?'data-focus="dash-filter-last"':''}></label><label>${phrase`Type`}<select aria-label="${phrase`Filter ${i+1} type`}" data-in="dashboardsFilterField" data-index="${i}" data-field="type">${FILTER_TYPES.map(t=>`<option value="${t}" ${r.type===t?'selected':''}>${t}</option>`).join('')}</select></label><label>${phrase`Default value`}<input aria-label="${phrase`Filter ${i+1} default value`}" data-in="dashboardsFilterField" data-index="${i}" data-field="text" placeholder="${esc(typeLabel(r.type))}" value="${esc(r.text)}"></label><button type="button" class="icon-btn" data-a="dashboardsFilterRemove" data-index="${i}" aria-label="${phrase`Remove filter ${i+1}`}">×</button></div>`).join('');
 return `<div class="modal-wrap" data-modal-root><section class="modal dashboards-modal dash-filters-modal" role="dialog" aria-modal="true" aria-labelledby="dash-dialog-title"><header><h2 id="dash-dialog-title">${phrase`Global filters`}</h2><button class="icon-btn" data-a="dashboardsClose" aria-label="${phrase`Close`}">×</button></header><form data-submit="dashboardsFiltersSave"><p class="ingestion-help">${phrase`A global filter sets, for every widget whose query declares a parameter with that name, the value it is run with. Widgets without that parameter ignore it.`}</p><datalist id="dash-filter-columns">${(o.known||[]).map(k=>`<option value="${esc(k.name)}">${esc(phrase(k.type))}</option>`).join('')}</datalist>${rows||`<p class="ingestion-help">${phrase`No global filters yet.`}</p>`}<button type="button" class="text-link" data-a="dashboardsFilterAdd" ${o.draft.length>=20?'disabled':''}>+ ${phrase`Add filter`}</button>${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="dashboardsClose">${phrase`Cancel`}</button><button class="btn primary" type="submit">${phrase`Save`}</button></footer></form></section></div>`;
}
const when=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'})+' UTC':'—';
// R4A (DSH-18), as in the reference product: who can edit the dashboard sees the schedule with Edit, Pause or Resume, Delete and their own
// Subscribe; who only reads it opens Schedules (the Subscribe button of the header) and subscribes or unsubscribes themselves.
const mySubscription=s=>!!s&&(s.subscribers||[]).some(x=>x.kind==='user'&&x.id===sessionInfo.get().subjectId);
const subscribeButton=(s,busy,cls='btn')=>{const mine=mySubscription(s);return `<button class="${cls}" type="button" data-a="dashboardsScheduleSubscribe" aria-pressed="${mine}" ${busy}>${tt(mine?'dashboards.schedule.subscribed':'dashboards.schedule.subscribe')}</button>`;};
function scheduleDialog(o){
 const s=o.schedule,f=o.form,advanced=f.scheduleType==='Advanced',busy=o.saving?'disabled':'',error=o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:'';
 const row=(key,value)=>`<dt>${tt(key)}</dt><dd>${value}</dd>`,next=s?.state==='active'?when(s.nextRunAt):'—';
 const plan=s?row('dashboards.schedule.cron',`<code>${esc(s.cron)}</code> (${esc(s.timezone||'UTC')})`)+row('dashboards.schedule.status',tt(s.state==='active'?'dashboards.schedule.active':'dashboards.schedule.paused')):'';
 const existing=s?`<div class="dash-schedule-current"><dl>${plan}${row('dashboards.schedule.version',esc(s.publishedVersion))}${row('dashboards.schedule.nextRun',next)}${row('dashboards.schedule.subject',s.subject?esc(s.subject):'—')}${row('dashboards.schedule.subscribers',(s.subscribers||[]).length?(s.subscribers||[]).map(x=>esc(subscriberName(o,x))).join(', '):'—')}</dl><footer>${subscribeButton(s,busy)}<button class="btn" type="button" data-a="dashboardsScheduleEdit" ${busy}>${tt('dashboards.schedule.edit')}</button><button class="btn" type="button" data-a="dashboardsScheduleState" data-value="${s.state==='active'?'pause':'resume'}" ${busy}>${tt(s.state==='active'?'dashboards.schedule.pause':'dashboards.schedule.resume')}</button><button class="btn" type="button" data-a="dashboardsScheduleDelete" ${busy}>${tt('dashboards.schedule.delete')}</button></footer></div>`:'';
 const reader=s?`<div class="dash-schedule-current"><dl>${plan}${row('dashboards.schedule.nextRun',next)}</dl><p class="ingestion-help">${tt('dashboards.schedule.subscribeHelp')}</p><footer>${subscribeButton(s,busy,'btn primary')}</footer></div>`:`<p class="ingestion-help">${tt('dashboards.schedule.noSchedules')}</p>`;
 const cancel=o.editing?`<button class="btn" type="button" data-a="dashboardsScheduleEditCancel">${tt('dashboards.dialog.cancel')}</button>`:`<button class="btn" type="button" data-a="dashboardsClose">${tt('dashboards.dialog.cancel')}</button>`;
 const create=`<form data-submit="dashboardsScheduleSave"><div class="job-detail-fields"><label class="form-field">${phrase`Schedule type`}<select name="scheduleType" data-in="dashboardsScheduleField" data-field="scheduleType"><option value="Simple" ${!advanced?'selected':''}>${phrase`Simple`}</option><option value="Advanced" ${advanced?'selected':''}>${phrase`Advanced`}</option></select></label>${advanced?`${field(phrase('Cron expression (minute hour day month weekday)'),'cron',f.cron,'required placeholder="0 6 * * *" data-in="dashboardsScheduleField" data-field="cron"')}`:`${field(phrase('Interval'),'interval',f.interval,'type="number" min="1" required data-in="dashboardsScheduleField" data-field="interval"')}<label class="form-field">${phrase`Unit of time`}<select name="unit" data-in="dashboardsScheduleField" data-field="unit">${Object.keys(SCHEDULE_UNITS).map(u=>`<option value="${u}" ${f.unit===u?'selected':''}>${u[0].toUpperCase()+u.slice(1)}</option>`).join('')}</select></label>`}${scheduleExtras(o)}</div><p class="ingestion-help">${tt('dashboards.schedule.help')}</p>${error}<footer>${cancel}<button class="btn primary" type="submit" ${busy}>${o.saving?phrase('Working…'):tt(o.editing?'dashboards.schedule.save':'dashboards.schedule.create')}</button></footer></form>`;
 const reads=o.canManage===false,title=!o.loading&&reads?'dashboards.schedule.schedulesTitle':o.editing?'dashboards.schedule.editTitle':s||o.loading?'dashboards.schedule.button':'dashboards.schedule.addTitle';
 const content=o.loading?`<p role="status">${tt('dashboards.schedule.loading')}</p>`:reads?reader+error:o.editing||!s?create:existing+error;
 return standardModal({id:'dash-dialog-title',titleHtml:tt(title),body:content,className:'dashboards-modal dash-schedule-modal',closeAction:'dashboardsClose',closeLabel:t('dashboards.dialog.close')});
}
const item=(text,action,id,disabled=false,reason='')=>`<button class="menu-item" role="menuitem" ${action?`data-a="${action}"`:''}${id?` data-id="${esc(id)}"`:''} ${disabled?(reason?`disabled aria-disabled="true" title="${esc(reason)}"`:OFF):''}>${text}</button>`;
const dialog=(title,body,o,submit)=>standardModal({id:'dash-dialog-title',titleHtml:title,body:`<form data-submit="dashboardsConfirm">${body}${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="dashboardsClose">${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving?'disabled':''}>${o.saving?phrase('Working…'):submit}</button></footer></form>`,className:'dashboards-modal',closeAction:'dashboardsClose',closeLabel:t('dashboards.dialog.close')});
export function dashboardsOverlay(o){
 const u=dashboardsState();
 const extra=moreOverlays(o,u);if(extra!==null)return extra;
 if(o.type==='dashboardsFilters')return filtersDialog(o);
 if(o.type==='dashboardsSchedule')return scheduleDialog(o);
 if(o.type==='dashboardsSort')return menu([['relevance',phrase('Relevance')],['name',phrase('Name')],['modified',phrase('Modified')]].map(([k,l])=>`<button class="menu-item" role="menuitemradio" aria-checked="${u.sort===k}" data-a="dashboardsSort" data-value="${k}"><span class="queries-menu-check">${u.sort===k?'✓':''}</span>${l}</button>`).join(''));
 if(o.type==='dashboardsTags'){const it=u.items.find(r=>r.id===o.id);return it?tagsDialog({title:phrase('Edit dashboard tags'),name:it.name,tags:it.tags,submit:'dashboardsTagsSave',close:'dashboardsClose',o}):'';}
 if(o.type==='dashboardsRow')return menu(item(phrase('Open'),'dashboardsOpen',o.id)+item(phrase('Copy link'),'dashboardsCopy',o.id)+item(phrase('Rename'),'dashboardsRenameOpen',o.id)+item(phrase('Edit tags'),'dashboardsTagsOpen',o.id)+`<button class="menu-item" role="menuitem" data-a="ishareOpenItem" data-kind="app" data-id="${esc(o.id)}" data-name="${esc(u.items.find(r=>r.id===o.id)?.name||o.id)}" data-link="#/dashboards?id=${encodeURIComponent(o.id)}">${phrase`Share`}</button>`+item(phrase('Move to trash'),'dashboardsDeleteOpen',o.id));
 if(o.type==='dashboardsEditorMenu'){const d=u.selected;return menu(item(phrase('Export'),'dashboardsExport',d?.id)+item(phrase('Discard changes'),'dashboardsDiscardOpen',d?.id,!d?.canEdit||!released(d),t(d?.canEdit?'dashboards.editor.notPublished':'dashboards.editor.draftOnly'))+item(phrase('Unpublish'),'dashboardsUnpublishOpen',d?.id,!released(d),t('dashboards.editor.notPublished'))+item(phrase('Move to trash'),'dashboardsDeleteOpen',d?.id));}
 if(o.type==='dashboardsCreate'){
  const options=o.queries===null?`<option value="">${phrase`Loading saved queries…`}</option>`:`<option value="">${phrase`Select a saved query`}</option>${o.queries.map(q=>`<option value="${esc(q.id)}" ${o.query===q.id?'selected':''}>${esc(q.name||q.id)}</option>`).join('')}`;
  return dialog(phrase('Create dashboard'),`<label class="form-field">${phrase`Name`}<input name="title" required maxlength="120" value="${esc(o.title||'')}" data-in="dashboardsCreateField" data-focus="dash-name"></label><label class="form-field">${phrase`First widget: table of a saved query`}<select name="query" required data-in="dashboardsCreateField">${options}</select></label><p class="ingestion-help">${phrase`A dashboard widget shows the result of a saved query. Save the query in the SQL Editor first.`}</p>`,o,phrase('Create'));
 }
 if(o.type==='dashboardsPublish')return dialog(phrase('Publish dashboard'),`<p>${phrase`Publish the current draft? People who can read it will see this version until the next publication.`}</p>`,o,phrase('Publish'));
 if(o.type==='dashboardsDelete')return dialog(phrase('Move to trash'),`<p>${phrase`Move this dashboard to Trash? You can restore it from Trash in Workspace.`}</p>`,o,phrase('Move to trash'));
 return '';
}

// ----- actions -----
const modified=event=>event&&(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button>0);
export const DBA={
 async dashboardsCrossSelect(el,event){event?.stopPropagation();const u=dashboardsState(),d=u.selected,w=findWidget(u,el.dataset.id),state=u.widgetData[w?.id],p=page(u);if(!d||!w?.crossFilter||state?.status!=='ready')return;if(u.dirty||u.saving)return toast(cx.saving,true);let clicked;try{clicked=selectionFromResult(d.doc,p.id,w.id,Number(el.dataset.row),state.data);}catch(e){toast(e.message,true);return;}
  const seq=++u.crossSeq,rev=u.rev,etag=d.etag,identity=JSON.stringify(sessionInfo.get()),config=JSON.stringify(w),pageId=p.id;
  try{const [data,doc]=await Promise.all([dashboardsApi.refreshWidgetData(d.id,w.id,state.data),dashboardsApi.open(d.id,state.data.readVersion)]);if(!current()||u.selected!==d||u.activePage!==pageId||u.crossSeq!==seq||u.rev!==rev||d.etag!==etag||JSON.stringify(sessionInfo.get())!==identity||JSON.stringify(w)!==config)return;
   if(doc.etag!==etag||doc.value.documentDigest!==d.documentDigest)throw Error(cx.changed);const next=selectionFromResult(d.doc,pageId,w.id,Number(el.dataset.row),data);u.widgetData[w.id]={status:'ready',data,filterSignature:state.filterSignature};if(JSON.stringify(next.value)!==JSON.stringify(clicked.value))throw Error(cx.changed);u.crossSelections=toggledSelection(validCrossSelections(d.doc,pageId,u.crossSelections),next);reloadCrossTargets(u);setTimeout(()=>{if(current()&&u.selected===d&&u.crossSelections.includes(next)){u.crossSelections=u.crossSelections.filter(s=>s!==next);u.crossSeq++;reloadCrossTargets(u);}},Math.min(2147483647,Math.max(0,Date.parse(next.expiresAt)-Date.now())));
  }catch(e){if(!current()||u.selected!==d||u.crossSeq!==seq)return;if([401,403,404,410].includes(e.status)||queryRemoved(e)){delete u.queryColumns[queryColumnKey(w.query)];if(u.columnRequests)delete u.columnRequests[queryColumnKey(w.query)];u.widgetData[w.id]={...widgetFailure(e),filterSignature:state.filterSignature};u.crossSelections=u.crossSelections.filter(s=>s.source!==w.id);reloadCrossTargets(u);}toast(e.message,true);}
 },
 dashboardsCrossClear(el){const u=dashboardsState();u.crossSelections=el.dataset.filter?u.crossSelections.filter(s=>s.filter!==el.dataset.filter):[];u.crossSeq++;reloadCrossTargets(u);},

 dashboardsOpen(el,event){if(modified(event))return;event?.preventDefault();closeOverlay();renderOverlay();openDashboard(el.dataset.id);},
 dashboardsList(){location.hash='#/dashboards';},
 dashboardsRetry(){return loadDashboards({enter:true});},
 dashboardsMine(){const u=dashboardsState();u.mine=!u.mine;return loadList();},
 dashboardsWeek(){const u=dashboardsState();u.week=!u.week;return loadList();},
 dashboardsTagFilter(el){const u=dashboardsState();u.tag=el.dataset.value&&el.dataset.value!==u.tag?el.dataset.value:'';return loadList();},
 dashboardsTagsOpen(el){const id=el.dataset.id;closeOverlay();openOverlay('dashboardsTags',el);Object.assign(S.ui.overlay,{id,error:null,saving:false,draft:null});renderOverlay();},
 dashboardsClear(){dashboardsState().query='';render();},
 dashboardsSortMenu(el){openOverlay('dashboardsSort',el);renderOverlay();},
 dashboardsSort(el){dashboardsState().sort=el.dataset.value;closeDashboardsOverlay();return loadList();},
 dashboardsRowMenu(el){openOverlay('dashboardsRow',el);S.ui.overlay.id=el.dataset.id;renderOverlay();},
 dashboardsCopy(el){closeDashboardsOverlay();navigator.clipboard?.writeText(location.origin+'/#/dashboards?id='+encodeURIComponent(el.dataset.id)).then(()=>toast(phrase('Link copied')),()=>toast(phrase('Copy is unavailable in this browser'),true));},
 dashboardsCreate(el){openCreate(el);},
 dashboardsClose(){closeDashboardsOverlay();},
 dashboardsEditorMenu(el){openOverlay('dashboardsEditorMenu',el);renderOverlay();},
 dashboardsDeleteOpen(el){const id=el.dataset.id;closeOverlay();openOverlay('dashboardsDelete',el);Object.assign(S.ui.overlay,{id,error:null,saving:false});renderOverlay();},
 dashboardsPublishOpen(el){openOverlay('dashboardsPublish',el);Object.assign(S.ui.overlay,{error:null,saving:false});renderOverlay();},
 dashboardsRefresh(){const u=dashboardsState();if(!u.selected)return;u.dataEpoch++;u.crossSeq++;u.widgetData={};render();void loadPageWidgets();},
 dashboardsReload(){return openEditor(dashboardsState().selected.id,dashboardsState().selected.mode);},
 dashboardsMode(el){const u=dashboardsState(),d=u.selected;if(!d||el.dataset.value===d.mode)return;return flushDashboardDraft().then(()=>openEditor(d.id,el.dataset.value));},
 dashboardsPage(el){const u=dashboardsState();u.editorTab='canvas';u.activePage=el.dataset.id;u.selectedWidget=null;u.crossSelections=[];u.crossSeq++;u.dataEpoch++;u.widgetData={};render();void loadPageWidgets();},
 dashboardsAddPage(){edit(doc=>{doc.pages.push({id:newId('page'),title:phrase('Page ')+(doc.pages.length+1),widgets:[]});});const u=dashboardsState();u.activePage=u.selected.doc.pages.at(-1).id;render();},
 dashboardsDeletePage(el){const u=dashboardsState();if(u.selected.doc.pages.length<2){toast(phrase('A dashboard needs at least one page'),true);return;}edit(doc=>{doc.pages=doc.pages.filter(p=>p.id!==el.dataset.id);});u.activePage=u.selected.doc.pages[0].id;render();},
 dashboardsAddWidget(el){const id=newId('widget'),kind=el.dataset.value;if(kind!==TEXT_KIND&&!WIDGET_KINDS.includes(kind))return;edit(doc=>{(doc.pages.find(p=>p.id===dashboardsState().activePage)||doc.pages[0]).widgets.push(kind===TEXT_KIND?{id,title:phrase('Text'),kind,markdown:'## Title'+String.fromCharCode(10,10)+phrase('Write **markdown** here.')}:{id,title:'',kind,query:null,mapping:null});});dashboardsState().selectedWidget=id;render();},
 dashboardsWidget(el){const u=dashboardsState();u.selectedWidget=el.dataset.id;render();const w=findWidget(u,el.dataset.id);if(w&&u.selected?.mode==='draft'&&w.query)void readColumns(w);},
 dashboardsDeleteWidget(el,event){event?.stopPropagation();const u=dashboardsState();edit(doc=>{for(const p of doc.pages)p.widgets=p.widgets.filter(w=>w.id!==el.dataset.id);});if(u.selectedWidget===el.dataset.id)u.selectedWidget=null;render();},
 dashboardsFiltersOpen(el){const u=dashboardsState(),d=u.selected;if(!d?.canEdit)return;openOverlay('dashboardsFilters',el);Object.assign(S.ui.overlay,{error:null,known:[],draft:(d.doc.filters||[]).map(f=>({column:f.column,type:f.type,text:fromTyped(f.default)}))});renderOverlay();void loadKnownParameters();},
 dashboardsFilterAdd(){const o=S.ui.overlay;if(o?.type!=='dashboardsFilters'||o.draft.length>=20)return;o.draft.push({column:'',type:'string',text:''});o.focusLast=true;renderOverlay();focus('[data-focus="dash-filter-last"]');o.focusLast=false;},
 dashboardsFilterRemove(el){const o=S.ui.overlay;if(o?.type!=='dashboardsFilters')return;o.draft.splice(Number(el.dataset.index),1);renderOverlay();},
 async dashboardsScheduleOpen(el){const u=dashboardsState(),d=u.selected;if(!d)return;openOverlay('dashboardsSchedule',el);const o=S.ui.overlay;Object.assign(o,{loading:true,schedule:null,canManage:true,editing:false,error:null,saving:false,destinations:null,people:null,peopleQuery:'',labels:{},form:{scheduleType:'Simple',interval:'1',unit:'days',cron:'',timezone:'UTC',subscribers:[],subject:''}});renderOverlay();void loadDestinations(o);void loadPeople().then(()=>{if(S.ui.overlay===o)renderOverlay();});
  // A dashboard never published has no schedule to read (the dialog says to publish first): no request.
  let header=false;try{const found=released(d)?await dashboardsApi.schedules(d.id):{schedule:null,canManage:true};if(S.ui.overlay!==o)return;o.schedule=found.schedule;o.canManage=found.canManage;const access=found.canManage?'manage':'subscribe';header=released(d)&&d.scheduleAccess!==access;if(released(d))d.scheduleAccess=access;}catch(error){if(S.ui.overlay!==o)return;o.error=describe(error);}o.loading=false;if(header)render();else renderOverlay();},
 // Edit of the existing schedule (PUT, If-Match of the schedule): the same form as Add schedule, filled with what is saved.
 dashboardsScheduleEdit(){const o=S.ui.overlay;if(o?.type!=='dashboardsSchedule'||!o.schedule||o.canManage===false||o.saving)return;o.form=scheduleDraft(o.schedule);for(const x of o.schedule.subscribers||[])if(x.kind==='user')o.labels[x.id]??=personLabel(x.id);o.editing=true;o.error=null;renderOverlay();},
 dashboardsScheduleEditCancel(){const o=S.ui.overlay;if(o?.type!=='dashboardsSchedule'||o.saving)return;o.editing=false;o.error=null;renderOverlay();},
 // Subscribe / Subscribed: the person adds or removes only themselves (POST subscribe or unsubscribe, If-Match of the schedule).
 async dashboardsScheduleSubscribe(){const o=S.ui.overlay,d=dashboardsState().selected;if(o?.type!=='dashboardsSchedule'||!o.schedule||o.saving)return;const on=!mySubscription(o.schedule);o.saving=true;o.error=null;renderOverlay();
  try{o.schedule=await dashboardsApi.setSubscription(d.id,o.schedule,on);toast(t(on?'dashboards.schedule.subscribedToast':'dashboards.schedule.unsubscribedToast'));}catch(error){o.error=error.status===409||error.status===412?t('dashboards.schedule.changed'):describe(error);}o.saving=false;if(S.ui.overlay===o)renderOverlay();},
 async dashboardsScheduleState(el){const o=S.ui.overlay,d=dashboardsState().selected;if(o?.type!=='dashboardsSchedule'||!o.schedule||o.saving)return;o.saving=true;o.error=null;renderOverlay();
  try{o.schedule=await dashboardsApi.setScheduleState(d.id,o.schedule,el.dataset.value==='pause'?'pause':'resume');toast(el.dataset.value==='pause'?phrase('Schedule paused'):phrase('Schedule resumed'));}catch(error){o.error=error.status===409||error.status===412?t('dashboards.schedule.changed'):describe(error);}o.saving=false;if(S.ui.overlay===o)renderOverlay();},
 async dashboardsScheduleDelete(){const o=S.ui.overlay,d=dashboardsState().selected;if(o?.type!=='dashboardsSchedule'||!o.schedule||o.saving)return;o.saving=true;o.error=null;renderOverlay();
  try{await dashboardsApi.removeSchedule(d.id,o.schedule);o.schedule=null;toast(phrase('Schedule deleted'));}catch(error){o.error=error.status===409||error.status===412?t('dashboards.schedule.changed'):describe(error);}o.saving=false;if(S.ui.overlay===o)renderOverlay();},
 dashboardsReadColumns(el){const w=findWidget(dashboardsState(),el.dataset.id);return readColumns(w);},
};
// Subscribers of a schedule (R3B, DSH-18), as in the reference product: people of the workspace and the notification destinations the person can use
// (email, Slack, Microsoft Teams, PagerDuty, webhook). Destinations: GET /v1/notification-destinations?usable=true.
async function loadDestinations(o){
 try{const items=await notificationsApi.usable();if(S.ui.overlay!==o)return;o.destinations={items:items.map(d=>({id:d.id,name:d.name,type:d.type}))};}
 catch(error){if(S.ui.overlay!==o)return;o.destinations={items:[],error:[401,403,404].includes(error.status)?t('dashboards.schedule.destinationsDenied'):describe(error)};}
 renderOverlay();
}
// People found by name or email (GET /v1/principals), humans only; the search follows what is typed.
let peopleSearch;
async function searchSubscribers(o){
 peopleSearch?.abort();const mine=peopleSearch=new AbortController();o.people={status:'loading',items:o.people?.items||[]};renderOverlay();focus('[data-focus="dash-subscriber-search"]');
 let items=[];try{items=(await permissionsApi.principals(o.peopleQuery||'',mine.signal)).items.filter(p=>p.kind==='human');}catch{if(mine.signal.aborted)return;}
 if(mine.signal.aborted||S.ui.overlay!==o)return;o.people={status:'ready',items};for(const p of items)o.labels[p.id]=p.displayName||p.id;renderOverlay();focus('[data-focus="dash-subscriber-search"]');
}
async function loadKnownParameters(){
 const u=dashboardsState(),o=S.ui.overlay,ids=[...new Set((u.selected?.doc.pages||[]).flatMap(p=>p.widgets).map(w=>w.query?.id).filter(Boolean))],known=new Map();
 try{for(const id of ids)for(const item of await dashboardsApi.queryParameters(id))known.set(item.name,item);}catch{}
 if(S.ui.overlay===o&&o.type==='dashboardsFilters'){o.known=[...known.values()];o.byName=known;renderOverlay();}
}
export const DBI={
 dashboardsCrossBinding(el){const u=dashboardsState(),w=findWidget(u,el.dataset.id);if(!w||!['table','bar'].includes(w.kind))return;edit(()=>{if(!el.value)delete w.crossFilter;else w.crossFilter={column:w.kind==='bar'?w.mapping.x:w.crossFilter?.column??u.crossColumns?.[w.id]??w.mapping.columns[0],filter:el.value};},{reload:w.id});},
 dashboardsCrossColumn(el){const u=dashboardsState(),w=findWidget(u,el.dataset.id);if(!w)return;u.crossColumns??={};u.crossColumns[w.id]=el.value;if(!w.crossFilter){render();return;}edit(()=>{w.crossFilter={...w.crossFilter,column:el.value};},{reload:w.id});},

 dashboardsFilterField(el){const o=S.ui.overlay;if(o?.type!=='dashboardsFilters')return;const row=o.draft[Number(el.dataset.index)];if(!row)return;row[el.dataset.field]=el.value;if(el.dataset.field==='column'){const k=o.byName?.get(el.value.trim());if(k&&FILTER_TYPES.includes(k.type)&&row.type!==k.type){row.type=k.type;renderOverlay();}}if(el.dataset.field==='type')renderOverlay();},
 dashboardsScheduleField(el){const o=S.ui.overlay;if(o?.type!=='dashboardsSchedule')return;o.form[el.dataset.field]=el.value;if(el.dataset.field==='scheduleType')renderOverlay();},
 dashboardsFilterValue(el){const u=dashboardsState();u.filterText[el.dataset.column]=el.value;},
 dashboardsCreateField(el){const o=S.ui.overlay;if(o?.type==='dashboardsCreate'&&['title','query'].includes(el.name))o[el.name]=el.value;},
 dashboardsSearch(el){dashboardsState().query=el.value;render();},
 dashboardsName(el){dashboardsState().nameDraft=el.value;},
 dashboardsPageName(el){edit(doc=>{const p=doc.pages.find(x=>x.id===el.dataset.id);if(p)p.title=el.value;});},
 dashboardsWidgetMarkdown(el){edit(doc=>{const w=doc.pages.flatMap(p=>p.widgets).find(x=>x.id===el.dataset.id);if(w&&w.kind===TEXT_KIND)w.markdown=el.value.slice(0,20000);});},
 dashboardsWidgetTitle(el){edit(doc=>{const w=doc.pages.flatMap(p=>p.widgets).find(x=>x.id===el.dataset.id);if(w)w.title=el.value;});},
 dashboardsWidgetType(el){const u=dashboardsState(),id=el.dataset.id;if(!WIDGET_KINDS.includes(el.value))return;const w=findWidget(u,id);if(w.kind===TEXT_KIND)return;edit(()=>{w.kind=el.value;delete w.crossFilter;const columns=u.queryColumns[queryColumnKey(w.query)];w.mapping=columns?defaultMapping(w.kind,columns):null;},{reload:id});},
 dashboardsWidgetQuery(el){return chooseQuery(el.dataset.id,el.value);},
 dashboardsHistogramBins(el){const u=dashboardsState(),w=findWidget(u,el.dataset.id),bins=Number(el.value);if(w?.kind!=='histogram'||!Number.isInteger(bins)||bins<1||bins>50)return;edit(()=>{w.mapping.bins=bins;},{reload:w.id});},
 dashboardsMapSelect(el){const u=dashboardsState(),id=el.dataset.id;edit(()=>{const w=findWidget(u,id);const field=el.dataset.field==='pieY'?'y':el.dataset.field;w.mapping={...w.mapping,[field]:field==='y'?[el.value]:el.value};if(w.kind==='scatter'&&field==='x')w.mapping.y=w.mapping.y.filter(y=>y!==el.value);if(w.crossFilter&&w.kind!=='table'&&w.crossFilter.column!==w.mapping.x)delete w.crossFilter;},{reload:id});},
 dashboardsMapColumn(el){const u=dashboardsState(),id=el.dataset.id,field=el.dataset.field;edit(()=>{const w=findWidget(u,id),list=new Set(w.mapping?.[field]||[]);el.checked?list.add(el.dataset.value):list.delete(el.dataset.value);w.mapping={...w.mapping,[field]:[...list]};if(w.crossFilter&&w.kind==='table'&&!w.mapping.columns.includes(w.crossFilter.column))delete w.crossFilter;},{reload:id});},
};
export const DBBLUR={
 async dashboardsFilterApply(){
  const u=dashboardsState();u.filterError=null;
  try{changedFilters(u);}catch(error){u.filterError=error.message;render();return;}
  u.crossSelections=[];u.crossSeq++;u.dataEpoch++;u.widgetData={};render();void loadPageWidgets();
 },async dashboardsRename(el){
 const u=dashboardsState(),d=u.selected,name=(u.nameDraft??d?.doc.title??'').trim();u.nameDraft=null;
 if(!d||!d.canEdit||!name||name===d.doc.title)return;
 try{await flushDashboardDraft();const renamed=await dashboardsApi.rename(d.id,d.etag,name);d.etag=renamed.etag;d.application=renamed.value.application;d.documentDigest=renamed.value.documentDigest;d.doc.title=name;if(u.selected===d){u.crossSelections=[];u.crossSeq++;u.dataEpoch++;u.widgetData={};void loadPageWidgets();}}catch(error){u.editorError=describe(error);}
 render();
}};
// "Ask Tess": a new chart, or a change to the selected one (POST /v1/tess/dashboard/widget). The widget Tess returns goes into the draft;
// it points at a saved query, like every widget, and the person reviews it before publishing.
async function tessAsk(form){
 const u=dashboardsState(),d=u.selected;if(!d||d.mode!=='draft'||!d.canEdit||u.tess?.status==='loading'||tessStatus.isOff())return;
 const prompt=String(new FormData(form).get('prompt')||'').trim();if(!prompt)return;
 const chosen=findWidget(u,u.selectedWidget),complete=chosen&&(chosen.kind==='text'||(chosen.query&&chosen.mapping));
 const base=complete?chosen:d.doc.pages.flatMap(p=>p.widgets).find(w=>w.kind!=='text'&&w.query&&w.mapping);
 u.tess={status:'loading'};render();
 try{
  const response=await tessApi.widget({prompt,datasets:[],...(base?{currentWidget:widgetBody(base)}:{})});
  if(S.ui.route!=='dashboards'||dashboardsState().selected!==d)return;
  const widget=response.payload.widget,replace=complete&&widget.id===chosen.id;
  const taken=new Set(d.doc.pages.flatMap(p=>p.widgets.map(w=>w.id)));if(!replace&&taken.has(widget.id))widget.id=newId('widget');
  edit(doc=>{const page=doc.pages.find(p=>p.id===u.activePage)||doc.pages[0];if(replace){for(const p of doc.pages){const i=p.widgets.findIndex(w=>w.id===widget.id);if(i>=0)p.widgets[i]=widget;}}else page.widgets.push(widget);},{reload:widget.kind==='text'?null:widget.id});
  u.selectedWidget=widget.id;u.tess={status:'done',message:replace?phrase('Tess changed the selected widget. Review it before publishing.'):phrase('Tess added a widget. Review it before publishing.')};
 }catch(error){u.tess={status:'error',message:error.message};}
 render();
}
export const DBS={
 dashboardsTessAsk(form){return tessAsk(form);},
 dashboardsFiltersSave(){
  const o=S.ui.overlay,u=dashboardsState();if(o?.type!=='dashboardsFilters')return;
  let filters;try{filters=readFilterRows(o.draft);}catch(error){o.error=error.message;renderOverlay();return;}
  edit(doc=>{doc.filters=filters;for(const p of doc.pages)for(const w of p.widgets)if(w.crossFilter&&!filters.some(f=>f.column===w.crossFilter.filter))delete w.crossFilter;});u.filterText={};u.filterError=null;u.crossSelections=[];u.crossSeq++;u.dataEpoch++;u.widgetData={};closeDashboardsOverlay({restoreFocus:false});render();void loadPageWidgets();
 },
 async dashboardsScheduleSave(){
  const o=S.ui.overlay,d=dashboardsState().selected;if(o?.type!=='dashboardsSchedule'||o.saving)return;o.saving=true;o.error=null;renderOverlay();
  try{
   if(!released(d))throw Error(phrase('Publish the dashboard before scheduling it.'));
   if(o.editing&&o.schedule){o.schedule=await dashboardsApi.updateSchedule(d.id,o.form,o.schedule);o.editing=false;toast(t('dashboards.schedule.updated'));}
   else{const published=await dashboardsApi.open(d.id,'published');
   o.schedule=await dashboardsApi.createSchedule(d.id,o.form,published.etag);toast(phrase('Schedule created'));}
  }catch(error){o.error=error.status===409||error.status===412?(o.editing?t('dashboards.schedule.changed'):phrase('This dashboard already has a schedule or changed elsewhere. Close this dialog and open it again.')):describe(error);}
  o.saving=false;if(S.ui.overlay===o)renderOverlay();
 },
 async dashboardsTagsSave(form){
  const o=S.ui.overlay,u=dashboardsState(),it=u.items.find(r=>r.id===o?.id);if(!o||!it||o.saving)return;
  const text=String(new FormData(form).get('tags')??'');o.draft=text.split(',').map(t=>t.trim()).filter(Boolean);o.error=null;
  let tags;try{tags=parseTags(text);}catch(error){o.error=error.message;renderOverlay();return;}
  o.saving=true;renderOverlay();
  try{const saved=await putTags('dashboards',it.id,tags,it.tagsRevision);Object.assign(it,{tags:saved.tags,tagsRevision:saved.revision,modifiedAt:saved.updatedAt});closeDashboardsOverlay({restoreFocus:false});toast(phrase('Tags saved'));render();}
  catch(error){if(S.ui.overlay!==o)return;if(error.code==='revision_conflict'||error.status===409||error.status===412){closeDashboardsOverlay({restoreFocus:false});toast(phrase('These tags changed elsewhere. The list was reloaded; try again.'),true);return loadList();}o.saving=false;o.error=describe(error);renderOverlay();}
 },
 async dashboardsConfirm(form){
  const o=S.ui.overlay,u=dashboardsState();if(!o||o.saving)return;o.saving=true;o.error=null;renderOverlay();
  try{
   if(o.type==='dashboardsCreate'){
    const fields=Object.fromEntries(new FormData(form)),query=(u.queries||[]).find(q=>q.id===fields.query);
    if(!query)throw Error(phrase('Choose a saved query.'));if(!versionOk(query.ref))throw Error(phrase('This query has no saved numbered version. Save it in the SQL Editor first.'));
    const columns=await dashboardsApi.queryColumns(query.ref);await createWith(String(fields.title).trim()||phrase('Untitled dashboard'),query,columns,S.ui.params?.parent||undefined);
   }else if(o.type==='dashboardsPublish'){
    const d=u.selected;await flushDashboardDraft();if(validDoc(d.doc))throw Error(validDoc(d.doc));
    const published=await dashboardsApi.publish(d.id,d.etag);d.etag=published.etag;d.application=published.value.application;d.documentDigest=published.value.documentDigest;d.published=true;toast(phrase('Dashboard published'));
   }else if(o.type==='dashboardsDelete'){
    await flushDashboardDraft();await workspaceApi.trashItem(o.id);toast(phrase('Dashboard moved to Trash'));if(u.mode==='editor')location.hash='#/dashboards';else{closeDashboardsOverlay({restoreFocus:false});await loadList();return;}
   }
   closeDashboardsOverlay({restoreFocus:false});render();
  }catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=describe(error);renderOverlay();}
 },
};
// The editor has no code editors to mount any more: datasets are saved wants, edited in the SQL Editor.
export function hydrateDashboards(){}

document.addEventListener('keydown',event=>{const el=event.target?.closest?.('[data-a="dashboardsCrossSelect"]');if(el&&['Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();void DBA.dashboardsCrossSelect(el,event);}});

// ===== DAT-276 (front DSH): List, gallery, menus and editor connected to the server =====
const tt=(key,vars)=>esc(t(key,vars));
const formDialog=(submit,title,body,o,label,{disabled=false,cls=''}={})=>`<div class="modal-wrap" data-modal-root><section class="modal dashboards-modal ${cls}" role="dialog" aria-modal="true" aria-labelledby="dash-dialog-title"><header><h2 id="dash-dialog-title">${esc(title)}</h2><button class="icon-btn" data-a="dashboardsClose" aria-label="${tt('dashboards.dialog.close')}">×</button></header><form data-submit="${submit}">${body}${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="dashboardsClose">${tt('dashboards.dialog.cancel')}</button><button class="btn primary" type="submit" ${o.saving||disabled?'disabled':''}>${o.saving?phrase('Working…'):esc(label)}</button></footer></form></section></div>`;
const radio=(action,value,label,on)=>`<button class="menu-item" role="menuitemradio" aria-checked="${on}" data-a="${action}" data-value="${esc(value)}"><span class="queries-menu-check">${on?'✓':''}</span>${esc(label)}</button>`;
// Thumbnail of the Preview: the pages and the widgets of the first page, as boxes with their titles and kinds (no data is run).
function previewCard(o){
 if(o.loading)return `<p role="status">${tt('dashboards.preview.loading')}</p>`;
 if(o.error)return `<p role="alert" class="form-error">${esc(o.error)}</p>`;
 const doc=o.doc,page=doc.pages[0],kind=w=>w.kind==='text'?t('dashboards.preview.text'):(WIDGET_KINDS.includes(w.kind)?t('dashboards.preview.kind.'+w.kind):w.kind);
 return `<div class="dash-preview"><p class="dash-preview-meta">${tt(o.published?'dashboards.preview.published':'dashboards.preview.draft')} · ${tt('dashboards.preview.pages',{count:doc.pages.length})}</p><div class="dash-preview-tabs">${doc.pages.map((p,i)=>`<span${i?'':' aria-current="true"'}>${esc(p.title)}</span>`).join('')}</div><div class="dash-preview-grid" role="img" aria-label="${tt('dashboards.preview.thumbnail',{name:doc.application.title})}">${(page?.widgets||[]).map(w=>`<div class="dash-preview-widget"><strong>${esc(w.title||kind(w))}</strong><small>${esc(kind(w))}</small></div>`).join('')}</div></div>`;
}
const subscribed=(f,kind,id)=>f.subscribers.some(x=>x.kind===kind&&x.id===id);
const subscriberBox=(f,kind,id,label,detail)=>`<label><input type="checkbox" data-in="dashboardsScheduleSubscriber" data-kind="${kind}" data-value="${esc(id)}"${subscribed(f,kind,id)?' checked':''}${!subscribed(f,kind,id)&&f.subscribers.length>=100?' disabled':''}>${esc(label)} <small>${esc(detail)}</small></label>`;
// Name of a subscriber in the dialog: the person found by the search (or known by name), or the destination.
const subscriberName=(o,x)=>x.kind==='user'?(o.labels?.[x.id]||personLabel(x.id)):(o.destinations?.items||[]).find(d=>d.id===x.id)?.name||x.id;
function scheduleExtras(o){
 const f={timezone:'UTC',subscribers:[],...o.form},zonesList=['UTC',...zones().filter(z=>z!=='UTC')],dest=o.destinations,p=o.people;
 const chosenPeople=f.subscribers.filter(x=>x.kind==='user'),found=(p?.items||[]).filter(x=>!subscribed(f,'user',x.id));
 const people=`<input type="search" data-in="dashboardsSubscriberSearch" data-focus="dash-subscriber-search" aria-label="${tt('dashboards.schedule.searchPeople')}" placeholder="${tt('dashboards.schedule.searchPeople')}" value="${esc(o.peopleQuery||'')}">${chosenPeople.map(x=>subscriberBox(f,'user',x.id,subscriberName(o,x),t('dashboards.schedule.person'))).join('')}${p?.status==='loading'&&!found.length?`<p role="status">${tt('dashboards.schedule.searchingPeople')}</p>`:found.map(x=>subscriberBox(f,'user',x.id,x.displayName||x.id,t('dashboards.schedule.person'))).join('')}`;
 const subs=dest==null?`<p role="status">${tt('dashboards.schedule.loadingDestinations')}</p>`:dest.error?`<p class="ingestion-help">${esc(dest.error)}</p>`:!dest.items.length?`<p class="ingestion-help">${tt('dashboards.schedule.noDestinations')}</p>`:dest.items.map(d=>subscriberBox(f,'destination',d.id,d.name,destinationTypeLabel(d.type))).join('');
 return `<label class="form-field">${phrase`Time zone`}<select name="timezone" data-in="dashboardsScheduleField" data-field="timezone">${zonesList.map(z=>`<option value="${esc(z)}"${f.timezone===z?' selected':''}>${esc(z)}</option>`).join('')}</select></label><fieldset class="form-field dash-subscribers"><legend>${tt('dashboards.schedule.subscribers')}</legend>${people}${subs}<small>${tt('dashboards.schedule.subscribersHelp')}</small></fieldset><label class="form-field">${tt('dashboards.schedule.subject')}<input name="subject" maxlength="200" value="${esc(f.subject||'')}" data-in="dashboardsScheduleField" data-field="subject" aria-describedby="dash-schedule-subject-help"><small id="dash-schedule-subject-help">${tt('dashboards.schedule.subjectHelp')}</small></label>`;
}
function datasetDialog(o){return formDialog('dashboardsDatasetSave',t('dashboards.data.newTitle'),`<label class="form-field">${tt('dashboards.data.name')}<input name="name" required maxlength="120" value="${esc(o.name||'')}" data-in="dashboardsDatasetField" data-field="name" data-focus="dash-dataset-name"></label><label class="form-field">${tt('dashboards.data.sql')}<textarea name="sql" rows="8" required maxlength="100000" data-in="dashboardsDatasetField" data-field="sql">${esc(o.sql||'')}</textarea></label><p class="ingestion-help">${tt('dashboards.data.newHelp')}</p>`,o,t('dashboards.data.create'));}
function moreOverlays(o,u){
 switch(o.type){
  case 'dashboardsCreateMenu':return menu(item(phrase('Create dashboard'),'dashboardsCreate')+item(phrase('Import dashboard from file'),'dashboardsImportOpen')+item(phrase('Import from Tableau'),'',null,true,t('dashboards.create.thirdParty'))+item(phrase('Import from Power BI'),'',null,true,t('dashboards.create.thirdParty')));
  case 'dashboardsView':return menu(radio('dashboardsView','list',phrase('List'),u.view!=='detail')+radio('dashboardsView','detail',phrase('Detail'),u.view==='detail'));
  case 'dashboardsDomainMenu':{const names=dashboardDomainNames(u).filter(x=>x.toLowerCase().includes(String(u.domainQuery||'').toLowerCase()));return menu(`<input data-in="dashboardsDomainSearch" data-focus="dash-domain-menu-search" aria-label="${tt('dashboards.filters.searchDomainsLabel')}" placeholder="${tt('dashboards.filters.search')}" value="${esc(u.domainQuery||'')}">`+(u.domainsError?`<p role="alert">${esc(u.domainsError)}</p>`:u.domainOptions===null?`<p role="status">${tt('dashboards.filters.loadingDomains')}</p>`:names.length?names.map(name=>`<button class="menu-item" role="menuitemcheckbox" aria-checked="${u.filters.domains.includes(name)}" data-a="dashboardsDomainToggle" data-value="${esc(name)}">${esc(name)}</button>`).join(''):`<p>${tt('dashboards.filters.noResults')}</p>`));}
  case 'dashboardsPreview':return `<div class="popover dashboards-popover dash-preview-popover" role="dialog" aria-label="${tt('dashboards.preview.title',{name:o.name})}" data-pop-root tabindex="-1"><header><strong>${esc(o.name)}</strong><button class="icon-btn" data-a="dashboardsClose" aria-label="${tt('dashboards.dialog.close')}">×</button></header>${previewCard(o)}<footer><button class="btn" data-a="dashboardsOpen" data-id="${esc(o.id)}">${tt('dashboards.preview.open')}</button></footer></div>`;
  case 'dashboardsFeedback':return formDialog('dashboardsFeedbackSend',phrase('Send feedback'),`<label class="form-field">${tt('dashboards.feedback.label')}<textarea name="text" rows="6" maxlength="${FEEDBACK_MAX}" required data-in="dashboardsFeedbackDraft" data-focus="dash-feedback-text" aria-label="${tt('dashboards.feedback.label')}">${esc(o.text||'')}</textarea></label><label><input type="checkbox" name="mayContact"${o.mayContact?' checked':''} data-in="dashboardsFeedbackContact"> ${tt('dashboards.feedback.mayContact')}</label>`,o,phrase('Send'));
  case 'dashboardsRename':return formDialog('dashboardsRenameSave',phrase('Rename dashboard'),`<label class="form-field">${tt('dashboards.rename.name')}<input name="title" required maxlength="120" value="${esc(o.name||'')}" data-in="dashboardsRenameField" data-focus="dash-rename"></label>`,o,phrase('Save'),{disabled:o.loading});
  case 'dashboardsDiscard':return formDialog('dashboardsDiscardConfirm',phrase('Discard changes'),`<p>${phrase`Restore the draft title and content from the published version.`}</p>`,o,phrase('Discard changes'));
  case 'dashboardsUnpublish':return formDialog('dashboardsUnpublishConfirm',phrase('Unpublish dashboard'),`<p>${phrase`Remove the published version and retain the draft.`}</p>`,o,phrase('Unpublish'));
  case 'dashboardsImport':return formDialog('dashboardsImportSave',phrase('Import dashboard from file'),`<div class="dash-import-body"><strong>${tt('dashboards.import.heading')}</strong><p>${esc(o.file?.fileName||t('dashboards.import.none'))}</p><input type="file" accept=".json,application/json" data-in="dashboardsFile" id="dash-import-file" hidden><button class="btn" type="button" data-a="dashboardsChooseFile">${tt('dashboards.import.choose')}</button><small>${tt('dashboards.import.help')}</small></div>`,o,phrase('Import dashboard'),{disabled:!o.file,cls:'dashboards-import'});
  case 'dashboardsImage':return formDialog('dashboardsImageSave',t('dashboards.image.title'),`<div class="dash-import-body"><p>${esc(o.file?.name||t('dashboards.image.none'))}</p><input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-in="dashboardsImageFile" id="dash-image-file" hidden><button class="btn" type="button" data-a="dashboardsChooseImage">${tt('dashboards.image.choose')}</button><small>${tt('dashboards.image.help')}</small></div><label class="form-field">${tt('dashboards.image.alt')}<input name="alt" maxlength="120" value="${esc(o.alt||'')}" data-in="dashboardsImageAlt"></label>`,o,t('dashboards.image.add'),{disabled:!o.file});
  case 'dashboardsDataset':return datasetDialog(o);
  default:return null;
 }
}
const dashboardDomainNames=u=>dashboardDomains(u).map(d=>d.name);

// ----- list: Show all filters, Domain, chips, Location, Shared with me (DSH-03, DSH-04, DSH-07) -----
// Domains come from Manage Discover (DAT-248, GOV-03), the same source as Discover and the Catalog filter.
async function loadDomains(u){if(u.domainOptions!==null&&!u.domainsError)return;u.domainsError=null;try{u.domainOptions=await discoverDomains.list();}catch(error){u.domainOptions=[];u.domainsError=describe(error);}render();if(S.ui.overlay?.type==='dashboardsDomainMenu')renderOverlay();}
// Location: Home, Shared and their folders (one level), read from the Workspace.
async function loadLocations(u){
 if(u.locations)return;u.locationsError=null;
 try{const roots=await workspaceApi.roots(),out=[];for(const root of [roots.home,roots.shared].filter(Boolean)){out.push({id:root.id,name:root.name});try{for(const f of (await workspaceApi.list(root.id)).filter(r=>r.kind==='folder'))out.push({id:f.id,name:root.name+' / '+f.name});}catch{/* the root is still listed */}}u.locations=out;}
 catch(error){u.locations=[];u.locationsError=describe(error);}
 render();
}
async function loadShared(u){if(u.sharedIds)return;u.sharedError=null;try{const page=await workspaceApi.sharedWithMe();u.sharedIds=new Set((page.items||page).filter(r=>r.kind==='app').map(r=>r.id));}catch(error){u.sharedIds=new Set();u.sharedError=describe(error);}render();}
const SERVER_STATUS=new Set(['popular']);
function setStatus(u,key,on){const f=u.filters,had=f.status.includes(key);if(on===had)return false;f.status=on?[...f.status,key]:f.status.filter(k=>k!==key);if(key==='shared'&&on)void loadShared(u);return SERVER_STATUS.has(key);}

// ----- create menu and import (DSH-06) -----
const scopeNow=()=>{const who=sessionInfo.get();return {tenantId:who.tenantId,workspaceId:who.workspaceId};};
function download(file){const url=URL.createObjectURL(new Blob([file.text],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=file.filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}

// ----- samples gallery (DSH-05) -----
// Import builds the saved queries and the dashboard of the sample over the sample tables of this installation. Without those
// tables nothing is created: the gallery says which table is missing (Datacube does not ship or invent sample data).
async function importSample(sample){
 const u=dashboardsState();if(u.sampleBusy)return;u.sampleBusy=sample.id;u.sampleError=null;render();
 try{
  for(const name of sample.tables){const [catalog,schema,table]=name.split('.');try{await request(`/v1/tables/${segment(catalog)}/${segment(schema)}/${segment(table)}`);}catch(error){if([403,404].includes(error.status))throw Error(t('dashboards.gallery.missingTable',{table:name}));throw error;}}
  const refs={},suffix=stamp();
  for(const q of sample.queries){const queryId=`${sample.id}-${q.key.replace(/_/g,'-')}-${suffix}`;const saved=(await mutate('/v1/queries:save',{queryId,sql:q.sql,dialect:'duckdb',parameters:null,context:{catalog:sample.tables[0].split('.')[0],schema:sample.tables[0].split('.')[1]}})).body;refs[q.key]=saved.ref;try{await workspaceApi.renameAsset(queryId,`${sample.name} - ${q.title}`);}catch{/* the identifier stays as the name */}}
  const doc=sampleDraft(sample,refs),created=await dashboardsApi.create(doc.title,doc.pages);
  u.sampleBusy=null;toast(t('dashboards.gallery.imported',{name:sample.name}));openDashboard(created.value.application.ref.id,{mode:'draft'});
 }catch(error){u.sampleBusy=null;u.sampleError={id:sample.id,message:error.message||describe(error)};if(current())render();}
}

// ----- Data tab (DSH-10) -----
// The datasets of a dashboard are saved queries at a fixed version: the ones added in the Data tab and the ones its widgets use.
export const datasetRefs=doc=>{const seen=new Map();for(const ref of [...(doc?.datasets||[]),...(doc?.pages||[]).flatMap(p=>p.widgets).map(w=>w.query).filter(Boolean)])if(!seen.has(ref.id))seen.set(ref.id,ref);return [...seen.values()];};
const DEFAULT_QUERY_CONTEXT=Object.freeze({catalog:'workspace',schema:'default'});
async function loadDatasetSql(u,ref){
 if(!ref||u.datasetSql[ref.id]?.version===String(ref.version)&&u.datasetSql[ref.id].status!=='error')return;
 u.datasetSql[ref.id]={status:'loading',version:String(ref.version)};render();
 try{const found=await request(`/v1/queries/${segment(ref.id)}?version=${encodeURIComponent(ref.version)}`);u.datasetSql[ref.id]={status:'ready',version:String(ref.version),saved:found.body,sql:found.body.sql??'',draft:found.body.sql??''};}
 catch(error){u.datasetSql[ref.id]={status:'error',version:String(ref.version),error:describe(error)};}
 if(current())render();
}
// A changed SQL becomes a new version of the saved query (If-Match of its current revision) and the dashboard moves to it.
async function saveDatasetSql(u,ref){
 const entry=u.datasetSql[ref.id];if(!entry||entry.status!=='ready'||entry.draft===entry.sql)return ref;
 const sql=entry.draft;if(!sql.trim()||sql.length>100000)throw Error(t('dashboards.data.sqlRequired'));
 const latest=await request(`/v1/queries/${segment(ref.id)}`),saved=latest.body;
 const fields=await saveFields(sql,entriesFromSaved(saved,()=>newId('p')));
 const body={queryId:ref.id,sql,dialect:'duckdb',parameters:fields.parameters,...(fields.parameterDefaults?{parameterDefaults:fields.parameterDefaults}:{}),...(fields.parameterLabels?{parameterLabels:fields.parameterLabels}:{}),visualizations:saved.visualizations??[],context:saved.context??DEFAULT_QUERY_CONTEXT};
 const next=(await mutate(`/v1/queries/${segment(ref.id)}/versions`,body,{etag:latest.etag})).body.ref;
 edit(doc=>{doc.datasets=(doc.datasets||[]).map(r=>r.id===ref.id?next:r);for(const p of doc.pages)for(const w of p.widgets)if(w.query?.id===ref.id){w.query=next;delete u.widgetData[w.id];u.pending.add(w.id);}});
 u.datasetSql[ref.id]={...entry,version:String(next.version),sql,draft:sql,saved:{...saved,sql}};return next;
}

Object.assign(DBA,{
 dashboardsQuick(el){const u=dashboardsState(),key=el.dataset.value;
  if(key==='mine'){u.mine=!u.mine;return loadList();}
  if(key==='week'){u.week=!u.week;return loadList();}
  if(!['favorite','certified','popular'].includes(key))return;
  if(setStatus(u,key,!u.filters.status.includes(key)))return loadList();render();},
 dashboardsFilters(){const u=dashboardsState();u.filtersOpen=!u.filtersOpen;render();if(u.filtersOpen){void loadLocations(u);void loadDomains(u);}},
 dashboardsSection(el){const u=dashboardsState(),id=el.dataset.value;u.sections[id]=u.sections[id]===false;render();},
 dashboardsReset(){const u=dashboardsState(),server=!!(u.filters.location||u.filters.days||u.filters.status.includes('popular')||u.mine||u.week||u.tag);u.filters=emptyFilters();u.mine=false;u.week=false;u.tag='';u.ownerQuery='';u.tagQuery='';u.domainQuery='';if(server)return loadList();render();},
 dashboardsDomainMenu(el){const u=dashboardsState();openOverlay('dashboardsDomainMenu',el);renderOverlay();focus('[data-focus="dash-domain-menu-search"]');void loadDomains(u);},
 dashboardsDomainToggle(el){const u=dashboardsState(),name=el.dataset.value,f=u.filters;f.domains=f.domains.includes(name)?f.domains.filter(d=>d!==name):[...f.domains,name];render();renderOverlay();},
 async dashboardsFavorite(el){const u=dashboardsState(),it=u.items.find(r=>r.id===el.dataset.id);if(!it||it.favoriteBusy)return;const on=!it.favorite;it.favoriteBusy=true;render();
  try{await activityApi.setFavorite('app',it.id,on);it.favorite=on;toast(t(on?'dashboards.list.favorited':'dashboards.list.unfavorited',{name:it.name}));}catch(error){toast(describe(error),true);}it.favoriteBusy=false;if(current())render();},
 async dashboardsPreview(el){const u=dashboardsState(),it=u.items.find(r=>r.id===el.dataset.id);if(!it)return;openOverlay('dashboardsPreview',el);const o=S.ui.overlay;Object.assign(o,{id:it.id,name:it.name,loading:true,error:null,doc:null});renderOverlay();
  try{let opened,published=it.published;try{opened=await dashboardsApi.open(it.id,published?'published':'draft');}catch(error){if(error.status!==404)throw error;opened=await dashboardsApi.open(it.id,published?'draft':'published');published=!published;}if(S.ui.overlay!==o)return;o.doc=opened.value;o.published=published;}
  catch(error){if(S.ui.overlay!==o)return;o.error=describe(error);}o.loading=false;renderOverlay();},
 dashboardsFeedback(el){openOverlay('dashboardsFeedback',el);Object.assign(S.ui.overlay,{text:'',mayContact:false,error:null,saving:false});renderOverlay();focus('[data-focus="dash-feedback-text"]');},
 dashboardsViewMenu(el){openOverlay('dashboardsView',el);renderOverlay();},
 dashboardsView(el){const u=dashboardsState();u.view=el.dataset.value==='detail'?'detail':'list';closeDashboardsOverlay();render();},
 dashboardsCreateMenu(el){openOverlay('dashboardsCreateMenu',el);renderOverlay();},
 dashboardsImportOpen(el){closeOverlay();openOverlay('dashboardsImport',el);Object.assign(S.ui.overlay,{file:null,error:null,saving:false});renderOverlay();},
 dashboardsChooseFile(){document.querySelector('#dash-import-file')?.click();},
 dashboardsGallery(){flushDashboardDraft();location.hash='#/dashboards?view=samples';},
 dashboardsSample(el){const sample=dashboardSamples.find(x=>x.id===el.dataset.id);if(sample)return importSample(sample);},
 async dashboardsRenameOpen(el){const id=el.dataset.id,u=dashboardsState(),it=u.items.find(r=>r.id===id);closeOverlay();openOverlay('dashboardsRename',el);const o=S.ui.overlay;Object.assign(o,{id,name:it?.name||'',error:null,saving:false,loading:true});renderOverlay();focus('[data-focus="dash-rename"]');
  try{const opened=await dashboardsApi.open(id,'draft');if(S.ui.overlay!==o)return;o.etag=opened.etag;o.name=o.name||opened.value.application.title;}catch(error){if(S.ui.overlay!==o)return;o.error=describe(error);}o.loading=false;renderOverlay();},
 async dashboardsExport(el){const u=dashboardsState(),id=el.dataset.id;closeDashboardsOverlay({restoreFocus:false});
  try{let doc;if(u.selected?.id===id){await flushDashboardDraft();doc=u.selected.doc;}else{const opened=await dashboardsApi.open(id,'draft');doc={title:opened.value.application.title,pages:opened.value.pages,filters:opened.value.filters||[],datasets:opened.value.datasets||[]};}
   download(exportDashboard(doc));toast(t('dashboards.export.done'));}catch(error){toast(describe(error),true);}},
 async dashboardsDiscardOpen(el){closeOverlay();openOverlay('dashboardsDiscard',el);Object.assign(S.ui.overlay,{error:null,saving:false});renderOverlay();},
 async dashboardsUnpublishOpen(el){closeOverlay();openOverlay('dashboardsUnpublish',el);Object.assign(S.ui.overlay,{error:null,saving:false});renderOverlay();},
 async dashboardsFavoriteEditor(){const d=dashboardsState().selected;if(!d||d.favoriteBusy)return;const on=!d.favorite;d.favoriteBusy=true;render();try{await activityApi.setFavorite('app',d.id,on);d.favorite=on;toast(t(on?'dashboards.list.favorited':'dashboards.list.unfavorited',{name:d.doc.title}));}catch(error){toast(describe(error),true);}d.favoriteBusy=false;if(current())render();},
 dashboardsUndo(){restore('undo');},
 dashboardsRedo(){restore('redo');},
 dashboardsImageOpen(el){const d=dashboardsState().selected;if(!d?.canEdit)return;openOverlay('dashboardsImage',el);Object.assign(S.ui.overlay,{file:null,alt:'',error:null,saving:false});renderOverlay();},
 dashboardsChooseImage(){document.querySelector('#dash-image-file')?.click();},
 dashboardsEditorTab(el){const u=dashboardsState(),d=u.selected;if(!d)return;u.editorTab=el.dataset.value==='data'&&d.mode==='draft'?'data':'canvas';if(u.editorTab==='data'){const refs=datasetRefs(d.doc);if(!refs.some(r=>r.id===u.activeDataset))u.activeDataset=refs[0]?.id??null;void loadDatasetSql(u,refs.find(r=>r.id===u.activeDataset));}render();},
 dashboardsDataset(el){const u=dashboardsState(),ref=datasetRefs(u.selected?.doc).find(r=>r.id===el.dataset.id);if(!ref)return;u.activeDataset=ref.id;render();void loadDatasetSql(u,ref);},
 dashboardsAddDataset(el){const d=dashboardsState().selected;if(!d?.canEdit)return;openOverlay('dashboardsDataset',el);Object.assign(S.ui.overlay,{name:'',sql:'',error:null,saving:false});renderOverlay();focus('[data-focus="dash-dataset-name"]');},
 async dashboardsRunDataset(el){const u=dashboardsState(),d=u.selected,ref=datasetRefs(d?.doc).find(r=>r.id===el.dataset.id);if(!ref||u.datasetPreview[ref.id]?.status==='loading')return;u.datasetPreview[ref.id]={status:'loading'};render();
  try{const used=d.canEdit?await saveDatasetSql(u,ref):ref;const preview=await dashboardsApi.queryPreview(used);u.datasetPreview[ref.id]={status:'ready',...preview};}catch(error){u.datasetPreview[ref.id]={status:'error',error:error.message||describe(error)};}
  if(current())render();},
 dashboardsRemoveDataset(el){const u=dashboardsState(),d=u.selected,id=el.dataset.id;if(!d?.canEdit||d.doc.pages.some(p=>p.widgets.some(w=>w.query?.id===id)))return;edit(doc=>{doc.datasets=(doc.datasets||[]).filter(r=>r.id!==id);});u.activeDataset=datasetRefs(d.doc)[0]?.id??null;render();},
});
Object.assign(DBI,{
 dashboardsOwnerSearch(el){const u=dashboardsState();u.ownerQuery=el.value;render();focus('[data-focus="dash-owner-search"]');},
 dashboardsOwner(el){const u=dashboardsState();u.filters.owner=el.checked?el.dataset.value:'';render();},
 dashboardsLocation(el){const u=dashboardsState();u.filters.location=el.value;return loadList();},
 dashboardsStatus(el){const u=dashboardsState();if(setStatus(u,el.dataset.value,el.checked))return loadList();render();},
 dashboardsDays(el){const u=dashboardsState();u.filters.days=Number(el.dataset.value)||0;return loadList();},
 dashboardsTagSearch(el){const u=dashboardsState();u.tagQuery=el.value;render();focus('[data-focus="dash-tag-search"]');},
 dashboardsTag(el){const u=dashboardsState(),f=u.filters,tag=el.dataset.value;f.tags=el.checked?[...new Set([...f.tags,tag])]:f.tags.filter(x=>x!==tag);render();},
 dashboardsDomainSearch(el){const u=dashboardsState();u.domainQuery=el.value;if(S.ui.overlay?.type==='dashboardsDomainMenu'){renderOverlay();focus('[data-focus="dash-domain-menu-search"]');}else{render();focus('[data-focus="dash-domain-search"]');}},
 dashboardsDomain(el){const u=dashboardsState(),f=u.filters,name=el.dataset.value;f.domains=el.checked?[...new Set([...f.domains,name])]:f.domains.filter(x=>x!==name);render();},
 dashboardsFeedbackDraft(el){const o=S.ui.overlay;if(o?.type==='dashboardsFeedback')o.text=el.value;},
 dashboardsFeedbackContact(el){const o=S.ui.overlay;if(o?.type==='dashboardsFeedback')o.mayContact=el.checked;},
 dashboardsRenameField(el){const o=S.ui.overlay;if(o?.type==='dashboardsRename')o.name=el.value;},
 async dashboardsFile(el){const o=S.ui.overlay,file=el.files?.[0];if(o?.type!=='dashboardsImport'||!file)return;
  try{if(file.size>DASHBOARD_FILE_MAX)throw Error(t('dashboards.import.tooLarge'));const parsed=parseDashboardFile(await file.text(),scopeNow());if(S.ui.overlay!==o)return;o.file={fileName:file.name,parsed};o.error=null;}
  catch(error){if(S.ui.overlay!==o)return;o.file=null;o.error=error.message;}renderOverlay();},
 dashboardsImageFile(el){const o=S.ui.overlay,file=el.files?.[0];if(o?.type!=='dashboardsImage'||!file)return;
  if(!/^image\/(png|jpeg|gif|webp)$/.test(file.type)){o.file=null;o.error=t('dashboards.image.type');renderOverlay();return;}
  if(file.size>760000){o.file=null;o.error=t('dashboards.image.tooLarge');renderOverlay();return;}
  o.file=file;o.error=null;if(!o.alt)o.alt=file.name.replace(/\.[a-z0-9]+$/i,'');renderOverlay();},
 dashboardsImageAlt(el){const o=S.ui.overlay;if(o?.type==='dashboardsImage')o.alt=el.value;},
 dashboardsDatasetField(el){const o=S.ui.overlay;if(o?.type==='dashboardsDataset'&&['name','sql'].includes(el.dataset.field))o[el.dataset.field]=el.value;},
 dashboardsDatasetSql(el){const u=dashboardsState(),entry=u.datasetSql[el.dataset.id];if(entry?.status==='ready')entry.draft=el.value;},
 dashboardsScheduleSubscriber(el){const o=S.ui.overlay;if(o?.type!=='dashboardsSchedule')return;const id=el.dataset.value,kind=el.dataset.kind==='user'?'user':'destination',rest=o.form.subscribers.filter(x=>!(x.kind===kind&&x.id===id));o.form.subscribers=el.checked?[...rest,{kind,id}]:rest;if(kind==='user'){renderOverlay();focus('[data-focus="dash-subscriber-search"]');}},
 dashboardsSubscriberSearch(el){const o=S.ui.overlay;if(o?.type!=='dashboardsSchedule')return;o.peopleQuery=el.value;void searchSubscribers(o);},
});
const busy=(o,fn)=>async(...args)=>{if(!o||o.saving)return;o.saving=true;o.error=null;renderOverlay();try{await fn(...args);}catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=error.status===409||error.status===412?t('dashboards.editor.changedElsewhere'):error.message&&!error.status?error.message:describe(error);renderOverlay();}};
// Applies a document the server returned (Discard changes, Unpublish) to the opened dashboard and reloads its widgets.
function adopt(u,d,result){d.etag=result.etag;d.application=result.value.application;d.documentDigest=result.value.documentDigest;d.doc={title:result.value.application.title,pages:structuredClone(result.value.pages),filters:structuredClone(result.value.filters||[]),datasets:structuredClone(result.value.datasets||[])};d.published=!!result.value.application.release;u.nameDraft=null;u.dirty=false;u.history={undo:[],redo:[],at:0};u.datasetSql={};u.datasetPreview={};if(!d.doc.pages.some(p=>p.id===u.activePage))u.activePage=d.doc.pages[0]?.id;u.selectedWidget=null;u.crossSelections=[];u.crossSeq++;u.dataEpoch++;u.widgetData={};}
Object.assign(DBS,{
 dashboardsFeedbackSend(form){const o=S.ui.overlay;return busy(o,async()=>{const fields=new FormData(form);await feedbackApi.send(String(fields.get('text')??''),{mayContact:fields.get('mayContact')==='on'});closeDashboardsOverlay({restoreFocus:false});toast(t('dashboards.feedback.sent'));})();},
 dashboardsRenameSave(form){const o=S.ui.overlay,u=dashboardsState();return busy(o,async()=>{const title=String(new FormData(form).get('title')??'').trim();if(!title)throw Error(t('dashboards.rename.required'));if(!o.etag)throw Error(t('dashboards.rename.reopen'));
  const renamed=await dashboardsApi.rename(o.id,o.etag,title),it=u.items.find(r=>r.id===o.id);if(it){it.name=renamed.value.application.title;it.modifiedAt=new Date().toISOString();}closeDashboardsOverlay({restoreFocus:false});toast(t('dashboards.rename.done'));render();})();},
 dashboardsDiscardConfirm(){const o=S.ui.overlay,u=dashboardsState(),d=u.selected;return busy(o,async()=>{if(!d)return;clearTimeout(saveTimer);
  // Pending edits are about to be thrown away: the server takes the revision of the saved draft.
  if(u.saving)await new Promise(resolve=>{const wait=()=>u.saving?setTimeout(wait,100):resolve();wait();});
  const result=await dashboardsApi.discard(d.id,d.etag);if(u.selected!==d)return;adopt(u,d,result);closeDashboardsOverlay({restoreFocus:false});toast(t('dashboards.editor.discarded'));render();void loadPageWidgets();void loadImages(u);})();},
 dashboardsUnpublishConfirm(){const o=S.ui.overlay,u=dashboardsState(),d=u.selected;return busy(o,async()=>{if(!d)return;await flushDashboardDraft();const draftEtag=d.mode==='draft'?d.etag:(await dashboardsApi.open(d.id,'draft')).etag;
  const result=await dashboardsApi.unpublish(d.id,draftEtag);closeDashboardsOverlay({restoreFocus:false});toast(t('dashboards.editor.unpublished'));
  if(u.selected!==d)return;if(d.mode==='draft'){d.etag=result.etag;d.application=result.value.application;d.documentDigest=result.value.documentDigest;d.published=false;render();}else location.hash='#/dashboards?id='+encodeURIComponent(d.id)+'&mode=draft';})();},
 dashboardsImportSave(){const o=S.ui.overlay;return busy(o,async()=>{const parsed=o.file?.parsed;if(!parsed)throw Error(t('dashboards.import.none'));const {title,pages,...rest}=parsed;const created=await dashboardsApi.create(title,pages,S.ui.params?.parent||undefined,rest);closeDashboardsOverlay({restoreFocus:false});toast(t('dashboards.import.done',{name:created.value.application.title}));openDashboard(created.value.application.ref.id,{mode:'draft'});})();},
 dashboardsImageSave(form){const o=S.ui.overlay,u=dashboardsState(),d=u.selected;return busy(o,async()=>{if(!d?.canEdit||!o.file)throw Error(t('dashboards.image.none'));
  const src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error(t('dashboards.image.read')));reader.readAsDataURL(o.file);});
  if(!IMAGE_DATA.test(src)||src.length>1048576)throw Error(t('dashboards.image.tooLarge'));
  const asset=(await request(`/v1/assets/${segment(d.id)}`)).body,parentId=asset?.parent?.id||(await workspaceApi.roots()).home?.id;if(!parentId)throw Error(t('dashboards.image.noFolder'));
  let created;try{created=await filesApi.create({name:o.file.name,parentId,content:src});}catch(error){if(error.status!==409)throw error;created=await filesApi.create({name:o.file.name.replace(/(\.[a-z0-9]+)?$/i,` ${stamp()}$1`),parentId,content:src});}
  const fileId=created.doc.ref.id,alt=String(new FormData(form).get('alt')??'').trim()||o.file.name;u.images[fileId]={status:'ready',src};
  const id=newId('widget');edit(doc=>{(doc.pages.find(p=>p.id===u.activePage)||doc.pages[0]).widgets.push({id,title:alt.slice(0,120),kind:TEXT_KIND,markdown:imageMarkdown(alt,fileId)});});u.selectedWidget=id;closeDashboardsOverlay({restoreFocus:false});toast(t('dashboards.image.added'));render();})();},
 dashboardsDatasetSave(form){const o=S.ui.overlay,u=dashboardsState(),d=u.selected;return busy(o,async()=>{if(!d?.canEdit)return;const fields=new FormData(form),name=String(fields.get('name')??'').trim(),sql=String(fields.get('sql')??'');
  if(!name)throw Error(t('dashboards.data.nameRequired'));if(!sql.trim()||sql.length>100000)throw Error(t('dashboards.data.sqlRequired'));
  if((d.doc.datasets||[]).length>=20)throw Error(t('dashboards.data.limit'));
  const queryId=(name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80)||'dataset')+'-'+stamp(),fieldsOf=await saveFields(sql,[]);
  const saved=(await mutate('/v1/queries:save',{queryId,sql,dialect:'duckdb',parameters:fieldsOf.parameters,...(fieldsOf.parameterDefaults?{parameterDefaults:fieldsOf.parameterDefaults}:{}),context:DEFAULT_QUERY_CONTEXT})).body;
  try{await workspaceApi.renameAsset(queryId,name);}catch{/* the identifier stays as the name */}
  edit(doc=>{doc.datasets=[...(doc.datasets||[]),saved.ref];});u.queries=[...(u.queries||[]),{id:queryId,name,ref:saved.ref}];u.activeDataset=queryId;u.datasetSql[queryId]={status:'ready',version:String(saved.ref.version),saved,sql,draft:sql};
  closeDashboardsOverlay({restoreFocus:false});toast(t('dashboards.data.created',{name}));render();})();},
});
