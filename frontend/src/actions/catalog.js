import {phrase} from '../core/i18n.js';
import {tagsCache} from '../components/tags-editor.js';
import {TA} from './tags-editor.js';
import {forgetLineage} from '../components/lineage-section.js';
import {forgetQuality,forgetHealth} from '../components/data-quality-views.js';
import {friendlyError} from '../real/friendly.js';
import {loadPermsTab} from './permissions.js';
import {openMetricViewCreate} from './metric-view.js';
import {S,store} from '../core/store.js';
import {catalogApi,tableAbout,tableProperties} from '../services/catalog-api.js';
import {panelCollapsed,savePanelCollapsed} from '../services/settings.js';
import {activityApi,favoriteKey,describeItem} from '../services/activity-api.js';
// Visits and bookmarks of the objects of Catalog, read from the activity of the person on the server.
const LANDING_TYPES={metric_view:'Metric view',table:'Table',schema:'Schema',catalog:'Catalog',function:'Function',volume:'Volume'};
const landingItem=item=>{const type=LANDING_TYPES[item.kind];if(!type)return null;const {name,path}=describeItem(item),parts=String(path||'').split('.').filter(Boolean),full=item.kind==='catalog'?(name||item.resource.id):item.kind==='table'?(path?`${path}.${name}`:item.title):(path?`${path}.${name}`:item.resource.id);return {id:item.kind==='metric_view'?item.resource.id:full,name,type,catalog:item.kind==='catalog'?'':parts[0]||'',schema:['table','metric_view','function','volume'].includes(item.kind)?parts[1]||'':'',at:item.at};};
async function loadLandingActivity(signal){try{const [recents,favorites]=await Promise.all([activityApi.recents(signal),activityApi.favorites(signal)]);return {recents:recents.map(landingItem).filter(Boolean),favorites:favorites.map(landingItem).filter(Boolean)};}catch(error){if(error?.name==='AbortError')throw error;return {favorites:[],recents:[]};}}
import {ingestionApi} from '../services/ingestion-api.js';
import {ingestionState} from './ingestion.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus,esc} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {createDashboard,dashboardFromTable} from './dashboards.js';
import {createAuthoring} from './editor.js';
import {newGenieAgent} from './genie-agents.js';
import {volumesApi} from '../services/volumes-api.js';
import {loadVolumeEntries,volumeHash,openVolumeCreate} from './volumes.js';
import {navigateExternalData, externalDataRoute, loadExternalDataRoute, cancelExternalData} from './catalog-connections.js';
import {loadMetastoreRoute,cancelMetastore} from './catalog-metastore.js';
import {CMA,CMI,CMS} from './catalog-menus.js';
import {CPA,CPI,CPS,loadWorkspaces} from './catalog-parity.js';
import {CAA,CAI,CAS,loadAiIndex,cancelAiIndex} from './catalog-ai-index.js';
import {CRA,CRI,CRS,loadCleanRooms,loadCleanRoom,cancelCleanRooms} from './catalog-clean-rooms.js';
import {SYA,SYI,SYS,loadSyncedForTable,cancelSynced} from './catalog-synced-table.js';
import {CLA} from './catalog-links.js';
import {SHA,SHI,loadSharing,cancelSharing} from './open-sharing.js';
let serial=0,controller;
const pendingTable=id=>{const p=S.ui.catalogPending;if(p&&p.id===id)return p;const q=S.ui.params||{};return q.upload&&q.table===id?{id,receiptId:q.upload}:null;};
// The send goes to the address for the reason for refusal to continue on the page after reloading; published the table, leaves it.
const forgetUpload=()=>{S.ui.catalogPending=null;if(!S.ui.params?.upload)return;delete S.ui.params.upload;history.replaceState(history.state,'',location.hash.replace(/&upload=[^&]*/,''));};
const placeholder=(id,p)=>{const [catalog,schema,name]=id.split('.');return {id,name,type:'Table',catalog,schema,schemaName:schema,catalogName:catalog,fullName:id,columns:[],columnsObserved:false,owner:null,state:'publishing',tableType:'Table',dataSource:'',readOnly:true,pending:true};};
const branches=new Map();
const hash=params=>`#/catalog?${new URLSearchParams(params)}`;
const current=token=>token===serial&&S.ui.route==='catalog';
const modified=event=>event&&(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button>0);
export const C={
 catalogState(){return {focus:true,status:'idle',detailStatus:'idle',error:null,catalogs:[],children:Object.create(null),treeLoads:Object.create(null),expanded:new Set(['organization','shares']),selected:null,object:null,objectChildren:[],objectChildStatus:'idle',objectQuery:'',objectKind:'Tables',table:null,preview:null,details:null,tablePanelStatus:'idle',tableUi:{descriptionExpanded:false,columnQuery:''},tab:'Overview',landing:'suggested',query:'',treeQuery:'',suggested:[],activity:{favorites:[],recents:[]},panelOpen:false,destination:null};},
 cancelCatalog(){cancelAiIndex();cancelCleanRooms();cancelSynced();serial++;controller?.abort();for(const entry of branches.values())entry.abort();branches.clear();cancelSharing();cancelExternalData();cancelMetastore();},
 async loadCatalog({refresh=false}={}){
  cancelExternalData();
  cancelMetastore();cancelSynced();
  if(S.ui.params?.sharing)return loadSharing();
  if(S.ui.params?.aiIndex){void ensureCatalogTree();return loadAiIndex();}
  if(S.ui.params?.cleanRoom){void ensureCatalogTree();return loadCleanRoom();}
  if(S.ui.params?.cleanRooms){void ensureCatalogTree();return loadCleanRooms();}
  const state=S.ui.catalog;if(!state)return;const token=++serial;controller?.abort();controller=new AbortController();const signal=controller.signal;
  state.status=state.catalogs.length&&!refresh?'success':'loading';state.error=null;state.detailError=null;state.destination=null;
  const routeParams=S.ui.params,p=routeParams||{};state.tab=p.tab||'Overview';
  if(!p.volume)state.volumeUi=null;
  if(!p.table&&!p.catalog&&!p.schema&&!p.volume)Object.assign(state,{table:null,object:null,selected:null,detailStatus:'idle'});
  render();
  try{
   const catalogs=await catalogApi.listCatalogs({signal}),suggested=[],activity=await loadLandingActivity(signal);
   if(!current(token)||S.ui.params!==routeParams)return;Object.assign(state,{catalogs,suggested,activity,status:'success'});
   if(p.metastore==='1'&&!['table','catalog','schema','volume','function','metric','govern'].some(key=>p[key])){void loadMetastoreRoute();return;}
   // A refused or missing item fails only its own pane; the tree stays up (DAT-183 D4). A refusal for a missing USE CATALOG/USE SCHEMA names it, as the engine wrote it.
   // Restore External Data lists and details, including existing metadata links from the lineage graph.
   const externalRoute=externalDataRoute(p);if(externalRoute){void loadExternalDataRoute(externalRoute);return;}
   try{if(p.volume)await C.openVolume(p.volume,token,signal);else if(p.table)await C.openTable(p.table,state.tab,token,signal);else if(p.catalog||p.schema)await C.openObject(p.catalog||p.schema,token,signal);}
   catch(error){if(error?.name==='AbortError'||!current(token))return;Object.assign(state,{detailStatus:'error',detailError:error.status===403&&/^\[INSUFFICIENT_PERMISSIONS\]/.test(error.message)?error.message:error.status===404||error.status===403?phrase('This item does not exist or is not available to you.'):error.message||phrase('Unable to open this item.'),table:null,object:null,preview:null,tablePanelStatus:'idle'});}
   if(current(token)&&state.tab==='Workspaces'&&state.object?.type==='Catalog')void loadWorkspaces(state.object.id);
   if(current(token)&&state.tab==='Permissions'){const t=state.table,o=state.object;if(t?.datasetId)void loadPermsTab('dataset',t.datasetId,t.fullName||t.name);else if(o&&['Schema','Catalog'].includes(o.type))void loadPermsTab(o.type==='Schema'?'schema':'catalog',o.id,o.fullName||o.id);else if(state.volumeUi?.volume)void loadPermsTab('volume',state.volumeUi.volume.volumeId,state.volumeUi.volume.fullName);}
  }catch(error){if(error?.name==='AbortError'||!current(token))return;state.status='error';state.error=error.message;}
  if(current(token)){render();document.querySelector('.catalog-tabs [aria-selected="true"]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});}
 },
 async expand(id,{force=false}={}){
  const state=S.ui.catalog;
  if(id.startsWith('group:')||['organization','shares'].includes(id)){state.expanded.has(id)?state.expanded.delete(id):state.expanded.add(id);render();return;}
  if(state.expanded.has(id)&&!force){state.expanded.delete(id);branches.get(id)?.abort();branches.delete(id);if(state.treeLoads[id]?.status==='loading')state.treeLoads[id]={status:'idle'};render();return;}
  state.expanded.add(id);branches.get(id)?.abort();const request=new AbortController();branches.set(id,request);state.treeLoads[id]={status:'loading'};render();
  try{const items=await catalogApi.listChildren(id,{signal:request.signal});if(request.signal.aborted||branches.get(id)!==request)return;state.children[id]=items;state.treeLoads[id]={status:'success'};for(const type of ['Table','Volume','Function','Metric view'])if(items.some(item=>item.type===type))state.expanded.add(`group:${id}:${type}`);}
  catch(error){if(request.signal.aborted||branches.get(id)!==request)return;state.treeLoads[id]={status:'error',error:error.message};}
  finally{if(branches.get(id)===request)branches.delete(id);}
  if(['catalog','editor'].includes(S.ui.route))render();
 },
 async ancestry(object,token,signal){
  const ids=['Table','Volume'].includes(object.type)?[object.catalog,`${object.catalog}.${object.schema}`]:object.type==='Schema'?[object.catalog]:[];
  for(const id of ids.filter(Boolean)){const items=await catalogApi.listChildren(id,{signal});if(!current(token))return;S.ui.catalog.children[id]=items;S.ui.catalog.treeLoads[id]={status:'success'};S.ui.catalog.expanded.add(id);for(const type of ['Table','Volume','Function','Metric view'])if(items.some(item=>item.type===type))S.ui.catalog.expanded.add(`group:${id}:${type}`);}
 },
 async openObject(id,token=serial,signal=controller?.signal){
  const state=S.ui.catalog;Object.assign(state,{detailStatus:'loading',objectChildStatus:'loading',objectQuery:'',table:null,preview:null});render();
  const [object,items]=await Promise.all([catalogApi.getObject(id,{signal}),catalogApi.listChildren(id,{signal})]);if(!current(token))return;if(!object)throw new Error(phrase('Catalog object not found'));
  void activityApi.record(object.type==='Schema'?'schema':'catalog',id);
  Object.assign(state,{selected:id,object,objectChildren:items,objectChildStatus:'success',detailStatus:'success'});state.children[id]=items;state.treeLoads[id]={status:'success'};if(items.length){state.expanded.add(id);for(const type of ['Table','Volume','Function','Metric view'])if(items.some(item=>item.type===type))state.expanded.add(`group:${id}:${type}`);}await C.ancestry(object,token,signal);
  if(object.type==='Schema'&&current(token))C.loadPopularity(items,token,signal);
 },
 // Popularity of each table of a schema comes from its insights, never from reading the table.
 async loadPopularity(items,token,signal){const tables=items.filter(item=>item.type==='Table'&&item.datasetId).slice(0,50);await Promise.all(tables.map(async item=>{try{item.popularity=(await catalogApi.insights(item.datasetId,{signal})).popularity;}catch{item.popularity=null;}}));if(current(token))render();},
 async openVolume(id,token=serial,signal=controller?.signal){
  const state=S.ui.catalog,p=S.ui.params||{},same=state.volumeUi?.volume?.id===id;
  if(!same)state.volumeUi={volume:null,path:'',entries:[],status:'loading',error:null,query:'',nextCursor:null,tab:'Overview'};
  Object.assign(state,{detailStatus:'loading',table:null,object:null,preview:null});render();
  const volume=await volumesApi.find(id,signal);if(!current(token))return;if(!volume)throw new Error(phrase('Volume not found'));if(volume.volumeId)void activityApi.record('volume',volume.volumeId);
  const ui=state.volumeUi;Object.assign(ui,{volume,path:p.path||'',tab:p.tab||'Overview'});
  Object.assign(state,{selected:id,detailStatus:'success'});
  await C.ancestry(volume,token,signal);if(!current(token))return;
  if(ui.tab==='Overview')void loadVolumeEntries({reset:true});
 },
 async openTable(id,tab='Overview',token=serial,signal=controller?.signal){
  const state=S.ui.catalog,same=state.table?.id===id;state.detailStatus='loading';state.tablePanelStatus='loading';state.tab=tab;if(!same){state.table=null;state.details=null;state.preview=null;state.publication=null;}render();
  const pending=pendingTable(id);let table;
  try{table=await catalogApi.getTable(id,{signal});}
  catch(error){if(error?.status===404&&pending){table=placeholder(id,pending);}else throw error;}
  if(!current(token))return;if(!same)state.tableUi={descriptionExpanded:false,columnQuery:''};
  if(tab==='Sample Data'&&!table.pending&&(table.columns||[]).length){Object.assign(state,{selected:id,table,object:null,tab,preview:null,detailStatus:'success'});render();}
  const datasetId=table.raw?.dataset?.id;table.datasetId=datasetId;
  if(datasetId){tagsCache.drop('dataset',datasetId);for(const col of table.columns||[])tagsCache.drop('column',`${table.id}.${col.name}`);forgetLineage('dataset',datasetId,table.catalog);forgetQuality(table.fullName||id);forgetHealth(table.fullName||id);}
  // DAT-143: The sample starts in parallel with favorites and insights, and appears as soon as it arrives (before expecting all this and the first opening was on the skeleton).
  let preview=null,sampleDone=Promise.resolve();
  if(tab==='Sample Data'&&!table.pending){state.tableUi.previewError=null;sampleDone=catalogApi.sample(table,{limit:50,signal}).then(rows=>{preview=rows;if(!current(token))return;Object.assign(state,{selected:id,table,object:null,tab,preview:rows,detailStatus:'success'});render();}).catch(error=>{if(error?.name==='AbortError'||!current(token))return;state.tableUi.previewError=friendlyError(error);Object.assign(state,{selected:id,table,object:null,tab,detailStatus:'success'});render();});}
  if(datasetId&&!table.pending){void activityApi.record('dataset',datasetId);try{table.favorite=(await activityApi.favoriteKeys(signal)).has(favoriteKey('dataset',datasetId));}catch{table.favorite=false;}if(!current(token))return;}
  const details=tab==='Details'&&!table.pending?{about:tableAbout(table),properties:tableProperties(table)}:null;
  if(datasetId&&!table.pending){
   const ui=state.tableUi;ui.insights=null;ui.insightsError=null;ui.history=null;ui.historyError=null;
   try{ui.insights=await catalogApi.insights(datasetId,{signal});}catch(error){if(error?.name==='AbortError'||!current(token))return;ui.insightsError=error.message;}
   if(tab==='History')try{ui.history=await catalogApi.history(datasetId,{signal});}catch(error){if(error?.name==='AbortError'||!current(token))return;ui.historyError=error.message;}
   table.popularity=ui.insights?.popularity??null;
  }
  await sampleDone;if(!current(token))return;
  if(tab==='Sample Data'&&!table.pending&&!preview&&!state.tableUi.previewError)state.tableUi.previewError=phrase('The sample data could not be loaded. Try again in a moment.');
  Object.assign(state,{selected:id,table,object:null,tab,preview,details,detailStatus:'success',tablePanelStatus:tab==='Details'&&!details?'unavailable':'success'});void loadSyncedForTable(table);try{await C.ancestry(table,token,signal);}catch(error){if(error?.name==='AbortError'||!current(token))return;}
  if(pending&&current(token))C.watchPublication(id,pending,token,signal).catch(error=>{if(error?.name==='AbortError'||!current(token))return;state.publication={id:pending.receiptId,error:String(error?.message||error)};render();});
 },
 // A table just created from an upload may not be in the catalog yet: show the upload state until it is.
 async watchPublication(id,pending,token,signal){
  const state=S.ui.catalog;
  for(let n=0;n<90;n++){
   let receipt;try{receipt=(await ingestionApi.receipt(pending.receiptId)).value;}catch(error){if(!current(token)||signal?.aborted)return;state.publication={error:error.message,id:pending.receiptId};render();return;}
   if(!current(token)||signal?.aborted)return;state.publication=receipt;
   const done=receipt.state==='published'||!!receipt.snapshot,stopped=receipt.state==='drift_pending'||!!receipt.drift||['failed','rejected','discarded','duplicate'].includes(receipt.state);
   if(done){
    let found=false;
    try{await catalogApi.getTable(id,{signal});found=true;}catch(error){if(!current(token)||signal?.aborted)return;if(error?.status!==404){state.publication={...receipt,error:error.message};render();return;}}
    // DAT-141: reopen the already published table with the example lines. By loadCatalog (new request, with the error treatment itself): the page
    // never stops in "Loading view" and the tree rereads the scheme and shows the new table without reloading the page.
    if(found){if(!current(token))return;forgetUpload();state.publication=null;await C.loadCatalog();return;}
   }
   else if(stopped){render();return;}
   render();
   await new Promise((resolve,reject)=>{const t=setTimeout(resolve,2000);signal?.addEventListener('abort',()=>{clearTimeout(t);reject(new DOMException('Cancelled','AbortError'));},{once:true});}).catch(()=>{});
   if(!current(token)||signal?.aborted)return;
  }
 }
};
// Loads the catalog tree for the SQL Editor panel (the Catalog route loads it through loadCatalog).
export async function ensureCatalogTree({refresh=false}={}){
 const state=S.ui.catalog;if(!state)return;
 if(state.status==='loading'&&!refresh)return;
 if(state.catalogs.length&&!refresh&&state.status==='success'){render();return;}
 state.status='loading';state.error=null;render();
 try{
  const catalogs=await catalogApi.listCatalogs();Object.assign(state,{catalogs,status:'success'});
  // open the workspace catalog and its first schema, as the explorer does around a chosen table
  const first=catalogs.find(item=>item.id==='workspace')||catalogs[0];
  if(first&&!state.expanded.has(first.id)){await C.expand(first.id);const schemas=state.children[first.id]||[];if(schemas[0]&&!state.expanded.has(schemas[0].id))await C.expand(schemas[0].id);}
 }catch(error){state.status='error';state.error=error.message;}
 render();
}
// R4C: Create › Query of a table opens a new query in SQL Editor (save on server), with the catalog and schema of the table;
// before it was born only in the browser (local authoring.create).
const newQueryHref=table=>{const parts=String(table?.fullName||table?.id||'').split('.');return parts.length===3&&parts.every(Boolean)?'#/sql-editor?new=1&catalog='+encodeURIComponent(parts[0])+'&schema='+encodeURIComponent(parts[1]):'#/sql-editor?new=1';};
export const CA={
 ...CMA,...CPA,...CAA,...CRA,...SYA,...CLA,...SHA,
 panelCollapse(el){const key=el.dataset.key;if(!['catalog','editor-left','workspace'].includes(key))return;savePanelCollapsed(key,!panelCollapsed(key));render();},
 catalogFocus(){const state=S.ui.catalog;state.focus=!state.focus;state.focusRoot=null;render();if(S.ui.overlay?.type==='catalogFocusInfo')renderOverlay();},
 catalogExpand(el){return C.expand(el.dataset.id);},catalogRetryBranch(el){return C.expand(el.dataset.id,{force:true});},
 catalogOpen(el,event){if(modified(event))return;event?.preventDefault();const id=el.dataset.id,params=new URLSearchParams(new URL(el.href,location.origin).hash.split('?')[1]||''),parameter=['metric','volume','table','schema','function','catalog'].find(key=>params.has(key));if(!parameter)return;location.hash=parameter==='volume'?volumeHash(id):hash({[parameter]:id,...(parameter==='table'?{tab:'Overview'}:{})});},
 catalogTab(el,event){if(modified(event))return;event?.preventDefault();location.hash=hash({table:S.ui.catalog.table?.id,tab:el.dataset.value});},
 catalogLanding(el){S.ui.catalog.landing=el.dataset.value;render();},
 catalogSearch(el){S.ui.catalog.query=el.value;render();},
 catalogColumnFilter(el){S.ui.catalog.tableUi.columnQuery=el.value;render();},
 catalogMenu(el){if(S.ui.overlay?.type===el.dataset.menu){const opener=closeOverlay();renderOverlay();focus(opener);return;}openOverlay(el.dataset.menu,el);renderOverlay();},
 catalogRefresh(){return C.loadCatalog({refresh:true});},retryCatalog(){return C.loadCatalog({refresh:true});},
 catalogCloseCreate(){if(S.ui.overlay?.saving)return;const opener=closeOverlay();renderOverlay();focus(opener);},
 catalogPanel(){S.ui.catalog.panelOpen=!S.ui.catalog.panelOpen;render();},
 catalogCreateItem(el){if(el.dataset.value==='Metric view')return CA.catalogTableCreateItem(el);openOverlay('catalogCreateForm',el);Object.assign(S.ui.overlay,{draft:{catalogType:'Standard'}});renderOverlay();focus('[data-focus="catalog-draft-name"]');},
 catalogObjectKind(el){S.ui.catalog.objectKind=el.dataset.value;render();},
 catalogCollapseAll(){for(const entry of branches.values())entry.abort();branches.clear();S.ui.catalog.expanded=new Set(['organization','shares']);render();},
 catalogMenuDestination(el){const name=el.dataset.value;closeOverlay();if(name==='Create a volume'){closeOverlay();return openVolumeCreate(el);}const ingestionRoutes={'Add data':'#/data-ingestion','Ingest via partner':'#/marketplace?view=integrations','Upload to volume':'#/data-ingestion?source=files-upload-files-to-a-volume'};if(Object.hasOwn(ingestionRoutes,name)){location.hash=ingestionRoutes[name];return;}if(name==='Dashboard')return createDashboard();if(name==='Connections')return navigateExternalData('connections');S.ui.catalog.destination=name;render();},
 async catalogCopy(el){try{await navigator.clipboard.writeText(el.dataset.value);toast(phrase('Copied to clipboard'));}catch{toast(phrase('Copy is unavailable in this browser'),true);}},
 catalogDescMore(){const u=S.ui.catalog;u.descExpanded=!u.descExpanded;render();},
 catalogReturn(){S.ui.catalog.destination=null;render();},
 catalogTableCreateItem(el){const type=el.dataset.value;if(type==='Tess Agent'){const source=S.ui.catalog.table?.id;if(!source)throw Error(phrase('Open an authorized table first.'));const opener=document.querySelector('[data-menu="catalogTableCreate"]')||el;closeOverlay();return newGenieAgent(opener,{sources:[source]});}if(type==='Metric view'){const source=S.ui.catalog.table?.fullName||S.ui.catalog.table?.id;closeOverlay();openMetricViewCreate(el,{source});return;}if(type==='Synced table')return CA.syncedOpen(el);if(type==='Online table')return CA.onlineTableNotice(el);if(type==='Query'){closeOverlay();location.hash=newQueryHref(S.ui.catalog.table);return;}if(type==='Notebook'){closeOverlay();return createAuthoring(type);}return CA.catalogMenuDestination(el);},
 catalogDetailsGroup(el){const ui=S.ui.catalog.tableUi,groups=S.ui.catalog.details?.properties||{};ui.expandedGroups??=new Set(Object.keys(groups));ui.expandedGroups.has(el.dataset.value)?ui.expandedGroups.delete(el.dataset.value):ui.expandedGroups.add(el.dataset.value);render();},
 async catalogFavorite(el){const table=S.ui.catalog.table;if(!table?.datasetId)return;const on=!table.favorite;try{await activityApi.setFavorite('dataset',table.datasetId,on);table.favorite=on;}catch(error){toast(error.message,true);}render();},
 async catalogOpenDashboard(){if(S.ui.overlay){closeOverlay();renderOverlay();}const state=S.ui.catalog,table=state.table;if(!table||table.pending||state.action?.status==='working')return;state.action={status:'working',text:phrase('Creating the dashboard…')};render();try{await dashboardFromTable(table);state.action=null;}catch(error){state.action={status:'error',text:[error.status,error.code,error.message].filter(Boolean).join(' · ')||phrase('The dashboard was not created.')};}render();},
 catalogDismissAction(){S.ui.catalog.action=null;render();},
 catalogOpenUpload(el){ingestionState().pendingReceipt=el.dataset.id;location.hash='#/data-ingestion?source=files-create-or-modify-table';},
 async catalogHistoryMore(){const state=S.ui.catalog,ui=state.tableUi,id=state.table?.datasetId;if(!id||!ui.history?.nextCursor||ui.historyLoading)return;ui.historyLoading=true;render();try{const page=await catalogApi.history(id,{cursor:ui.history.nextCursor});ui.history={items:[...ui.history.items,...page.items],nextCursor:page.nextCursor};}catch(error){toast(error.message,true);}ui.historyLoading=false;render();},
 catalogTablePanelRetry(){return C.loadCatalog({refresh:true});},
 catalogColumnSort(el){const ui=S.ui.catalog.tableUi,key=el.dataset.value;if(ui.columnSort!==key){ui.columnSort=key;ui.columnDirection='ascending';}else if(ui.columnDirection==='ascending')ui.columnDirection='descending';else{ui.columnSort=null;ui.columnDirection=null;}render();},
 catalogDescription(){S.ui.catalog.tableUi.descriptionExpanded=!S.ui.catalog.tableUi.descriptionExpanded;render();},
 catalogDismissStorageAlert(){S.ui.overlay.storageAlertDismissed=true;renderOverlay();},
 catalogSelectOpen(el){const o=S.ui.overlay;if(o?.type!=='catalogCreateForm'||o.saving||el.dataset.value!=='catalogType')return;const name=el.dataset.value;o.select=o.select?.name===name?null:{name,query:''};renderOverlay();placeCatalogSelect();if(o.select)document.querySelector('.catalog-select-popup input,.catalog-select-popup [aria-selected="true"],.catalog-select-popup [role="option"]')?.focus();},
 catalogSelectClose(){const o=S.ui.overlay;if(!o?.select)return;const name=o.select.name;o.select=null;renderOverlay();focus('[data-focus="catalog-select-'+name+'"]');},
 catalogSelectOption(el){const o=S.ui.overlay;if(o?.type!=='catalogCreateForm'||o.saving||el.dataset.name!=='catalogType'||el.dataset.value!=='Standard')return;o.draft.catalogType='Standard';o.select=null;o.error=null;renderOverlay();focus('[data-focus="catalog-select-catalogType"]');},
 catalogEditDescription(el){openMetadata(el,'description');},
 catalogEditColumnComment(el){openMetadata(el,'column');},
 catalogEditTags(el){const table=metaTarget(el.dataset.id);if(table?.datasetId)return TA.tagsOpen({dataset:{kind:'dataset',id:table.datasetId,name:table.name}});},
 async catalogMetadataReload(){const o=S.ui.overlay;if(o?.type!=='catalogMetadataForm'||o.saving)return;try{const fresh=await reloadTarget(o.id);if(S.ui.overlay!==o)return;Object.assign(o,{draft:draftFor(fresh,o.mode,o.column),conflict:false,error:null});}catch(error){if(S.ui.overlay===o)o.error=error.message;}renderOverlay();},
 catalogEditColumnTags(el){const table=metaTarget(el.dataset.id);if(table?.datasetId&&el.dataset.column)return TA.tagsOpen({dataset:{kind:'column',id:`${table.id}.${el.dataset.column}`,name:el.dataset.column}});},
 catalogTagAdd(){const o=S.ui.overlay;if(o?.type!=='catalogMetadataForm'||o.saving)return;o.draft.tags.push({key:'',value:''});renderOverlay();focus('[data-focus="catalog-tag-key-'+(o.draft.tags.length-1)+'"]');},
 catalogTagRemove(el){const o=S.ui.overlay;if(o?.type!=='catalogMetadataForm'||o.saving)return;const index=Number(el.dataset.index);if(Number.isInteger(index)&&index>=0&&index<o.draft.tags.length)o.draft.tags.splice(index,1);renderOverlay();}

};
export const CI={
 ...CMI,...CPI,...CAI,...CRI,...SYI,...SHI,
 catalogSearch:CA.catalogSearch,catalogColumnFilter:CA.catalogColumnFilter,
 catalogTreeSearch(el){S.ui.catalog.treeQuery=el.value;render();},catalogObjectFilter(el){S.ui.catalog.objectQuery=el.value;render();},catalogObjectSort(el){S.ui.catalog.objectSort=['name','owner','created','popularity'].includes(el.value)?el.value:'';render();},
 catalogDraft(el){const o=S.ui.overlay;if(o?.type!=='catalogCreateForm'||o.saving||el.name!=='name')return;o.draft.name=el.value;},
 catalogSelectQuery(el){const o=S.ui.overlay;if(!o?.select)return;o.select.query=el.value;renderOverlay();placeCatalogSelect();},
 catalogMetadataDraft(el){const o=S.ui.overlay;if(o?.type!=='catalogMetadataForm'||o.saving)return;if(o.mode==='tags'||o.mode==='columnTags'){const row=o.draft.tags[Number(el.dataset.index)];if(row&&['key','value'].includes(el.name))row[el.name]=el.value;}else o.draft[el.name]=el.value;}

};
const metaTarget=id=>{const st=S.ui.catalog;return st?.table?.id===id?st.table:st?.object?.id===id?st.object:null;};
const draftFor=(target,mode,column)=>{const col=column?target?.columns?.find(c=>c.name===column):null;return mode==='description'?{description:target?.description||''}:mode==='column'?{comment:col?.comment||''}:{tags:(mode==='columnTags'?col?.tags:target?.tags||[]).map(key=>({key,value:''}))};};
async function reloadTarget(id){const st=S.ui.catalog,isTable=st.table?.id===id,fresh=isTable?await catalogApi.getTable(id):await catalogApi.getObject(id);if(!fresh)throw new Error(phrase('This item is no longer available.'));if(isTable)st.table=fresh;else st.object={...st.object,...fresh};return fresh;}
function openMetadata(el,mode){const id=el.dataset.id,target=metaTarget(id);if(!target)return;const column=el.dataset.column||null;openOverlay('catalogMetadataForm',el);Object.assign(S.ui.overlay,{mode,id,column,draft:draftFor(target,mode,column),conflict:false,readOnly:false,reloadConfirm:false,error:null});renderOverlay();focus(mode==='tags'||mode==='columnTags'?'[data-focus="catalog-tag-key-0"]':'[data-focus="catalog-metadata-text"]');}
function redactMetadata(o){Object.assign(o,{draft:null,column:null,reloadConfirm:false,error:null,blockedReason:null});if(S.ui.overlay===o)closeOverlay();}
function placeCatalogSelect(){const popup=document.querySelector('.catalog-select-popup');if(!popup)return;const field=popup.closest('.catalog-select-field'),rect=field.getBoundingClientRect(),below=innerHeight-rect.bottom-16,above=rect.top-16;const useAbove=below<180&&above>below;popup.style.maxHeight=Math.max(96,Math.min(320,useAbove?above:below))+'px';popup.style.width=rect.width+'px';popup.style.left=rect.left+'px';popup.style.top=(useAbove?Math.max(8,rect.top-popup.getBoundingClientRect().height-4):rect.bottom+4)+'px';}
window.addEventListener('resize',placeCatalogSelect);
document.addEventListener('scroll',()=>{if(S.ui.overlay?.select)placeCatalogSelect();},true);
export function catalogKeydown(event){const o=S.ui.overlay;if(o?.type!=='catalogCreateForm')return false;if(event.key==='Escape'&&o.select){event.preventDefault();CA.catalogSelectClose();return true;}const field=event.target.closest('.catalog-select-field');if(!field)return false;const combo=field.querySelector('[role="combobox"]');if(!o.select&&['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();CA.catalogSelectOpen(combo);return true;}const popup=field.querySelector('.catalog-select-popup');if(!popup)return false;const options=[...popup.querySelectorAll('[role="option"]:not([disabled])')],index=options.indexOf(event.target);if(['ArrowDown','ArrowUp'].includes(event.key)||index>=0&&['Home','End'].includes(event.key)){event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?options.length-1:index<0?(event.key==='ArrowDown'?0:options.length-1):(index+(event.key==='ArrowDown'?1:-1)+options.length)%options.length;options[next]?.focus();return true;}if(event.key==='Enter'&&event.target.tagName==='INPUT'){event.preventDefault();options[0]?.click();return true;}return false;}
export const CS={...CMS,...CPS,...CAS,...CRS,...SYS,async catalogMetadataSave(){const o=S.ui.overlay;if(o?.type!=='catalogMetadataForm'||o.saving)return;const target=metaTarget(o.id);if(!target){redactMetadata(o);return;}const tagMode=o.mode==='tags'||o.mode==='columnTags',keys=tagMode?o.draft.tags.map(t=>String(t.key).trim()):[];if(tagMode&&(keys.some(k=>!k||k.length>64)||new Set(keys).size!==keys.length||keys.length>20)){o.error=phrase('Tags need unique names of 1 to 64 characters, up to 20 per item.');renderOverlay();return;}o.saving=true;o.error=null;renderOverlay();try{const isTable=S.ui.catalog.table?.id===o.id;if(o.mode==='description'&&!isTable)await catalogApi.setNamespaceDescription(o.id,o.draft.description,target.etag);else if(o.mode==='description'||o.mode==='tags')await catalogApi.setTableMetadata(o.id,{description:o.mode==='description'?o.draft.description:target.description||'',tags:o.mode==='tags'?keys:target.tags||[]},target.etag);else{const col=target.columns.find(c=>c.name===o.column);if(!col)throw new Error(phrase('This column is no longer available.'));await catalogApi.setColumnMetadata(o.id,o.column,{comment:o.mode==='column'?o.draft.comment:col.comment||'',tags:o.mode==='columnTags'?keys:col.tags||[]},col.revision);}redactMetadata(o);toast(phrase('Saved'),false,{placement:'side',title:phrase('Changes saved')});if(S.ui.route==='catalog')await C.loadCatalog({refresh:true});else renderOverlay();}catch(error){if(S.ui.overlay!==o)return;o.saving=false;if(error.status===409||error.status===412){o.conflict=true;o.error=null;}else o.error=error.message;renderOverlay();}},async catalogCreate(form){
 const overlay=S.ui.overlay;
 if(overlay?.type!=='catalogCreateForm'||overlay.saving)return;
 const name=String(new FormData(form).get('name')??'').trim();
 overlay.draft.name=name;overlay.error=null;overlay.saving=true;renderOverlay();
 try{
  await catalogApi.createCatalog(name);
  if(S.ui.overlay!==overlay)return;
  closeOverlay();toast(phrase`Catalog ${name} created. Changes saved.`,false,{placement:'side',title:phrase('Catalog created')});
  await C.loadCatalog({refresh:true});
 }catch(error){
  if(S.ui.overlay!==overlay)return;
  overlay.saving=false;overlay.error=error.message;renderOverlay();
 }
}};
