// Workspace screen on the real API: folders and query files of the signed-in person. Rows live in memory only;
// the server owns names, parents and revisions. Everything without a backend is drawn disabled by the components.
import {phrase} from '../core/i18n.js';
import {friendlyError} from '../real/friendly.js';
import {createRemoteNotebook,createRemoteFile} from './editor.js';
import {fileRemote} from '../services/files-api.js';
import {openItemShare} from './permissions.js';
import {S,store} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {workspaceApi,displayName} from '../services/workspace-api.js';
import {resources} from '../services/resources.js';
import {searchWorkspace} from '../services/workspace-search-api.js';
import {catalogScope} from '../core/catalog-cache.js';
import {notebooksApi} from '../services/notebooks-api.js';
import {row as activityRow} from '../services/activity-api.js';
import {activityApi,favoriteKey,describeItem} from '../services/activity-api.js';
import {createAlert} from './alerts.js';
import {newGenieAgent} from './genie-agents.js';
import {createVisualPrep} from './visual-data-prep.js';
import {openGitCreate} from './git-folders.js';
import {openBundleCreate} from './bundles.js';
import {visibleItems} from '../components/workspace-table.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {ownerList,moveList} from '../overlays/workspace.js';

let serial=0,controller,searchController,searchTimer,searchSerial=0;
const describe=error=>friendlyError(error);
const modified=event=>event&&(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button>0);
export const workspaceState=()=>{const u=S.ui.workspace;if(!u.real)Object.assign(u,{real:true,folder:'',roots:null,rows:new Map(),children:{},favorites:new Set(),expanded:new Set(),homeExpanded:new Set(),editorExpanded:new Set(),treeBranch:'workspace',selected:new Set(),treeQuery:'',query:'',types:[],owners:[],ownerQuery:'',modified:'',details:null,viewSort:'name',viewDirection:1,viewColumns:{shared:['type','owner','location','sharedAt'],favorites:['type','owner','location'],trash:['type','owner','createdAt']},sort:'name',direction:1,panel:true,view:'',viewItems:[],items:[],status:'idle',error:null,columns:['type','owner','createdAt','updatedAt']});return u;};
const remember=(u,row)=>{u.rows.set(row.id,row);return row;};
// The SQL Editor tab of a query shows the name of its Workspace file: a rename here reaches a tab that is already open.
const renameOpenQuery=row=>{const open=row.kind==='query'?resources.get(row.id):null;if(!open?.remote||open.name===row.name)return;try{resources.update(row.id,{name:row.name});}catch{/* the tab takes the name when the query is opened again */}};
const current=token=>token===serial&&S.ui.route==='workspace';
// The server keeps favorites (PUT /v1/favorites/{kind}/{id}) and shares (/v1/permissions/{kind}/{id}) of every kind the Workspace lists:
// folders, queries, notebooks, files, alerts, ETL pipelines, Tess Agents (favorite kind genie_agent) and apps (dashboards, Workshop modules, Quiver analyses).
const LISTED=['query','folder','notebook','app','alert','file','pipeline','tess_agent'];
export const favoriteKind=row=>row.kind==='tess_agent'?'genie_agent':row.kind;
export const favoritable=row=>!!row&&LISTED.includes(row.kind)&&!row.virtual;
export const shareable=row=>!!row&&LISTED.includes(row.kind)&&!row.virtual;
export const isFavorite=(u,row)=>favoritable(row)&&u.favorites.has(favoriteKey(favoriteKind(row),row.ref?.id||row.id));
// Hash route that opens a row (null: it has no screen here).
export const hashOf=row=>row.kind==='migration-project'?'#/migration-project?project='+encodeURIComponent(row.ref.id):row.kind==='ml-experiment'?'#/experiments?id='+encodeURIComponent(row.ref.id):row.kind==='folder'?'#/workspace?folder='+encodeURIComponent(row.id):row.kind==='app'?(row.appKind==='operational'?'#/workshop?mode=app&id='+encodeURIComponent(row.ref.id):row.appKind==='analysis'?'#/quiver?open='+encodeURIComponent(row.ref.id):'#/dashboards?id='+encodeURIComponent(row.ref.id)):row.kind==='notebook'?'#/editor?id=nb-'+encodeURIComponent(row.ref.id):row.kind==='alert'?'#/alerts?id='+encodeURIComponent(row.ref.id):row.kind==='tess_agent'?'#/genie-agents?id='+encodeURIComponent(row.ref.id):row.kind==='pipeline'?(row.pipelineKind==='visual_preparation'?'#/visual-data-prep?id=':'#/jobs-and-pipelines?pipeline=')+encodeURIComponent(row.ref.id):row.kind==='file'?'#/editor?id=file-'+encodeURIComponent(row.ref.id):row.kind==='action'?'#/actions?a='+encodeURIComponent(row.ref.id):'#/editor?id='+encodeURIComponent(row.ref.id);
const urlOf=hash=>location.href.split('#')[0]+hash;
const VIEW_HASH={shared:'#/workspace?view=shared',favorites:'#/workspace?view=favorites',trash:'#/workspace?view=trash'};
export function ancestorsOf(u,id){const result=[];let row=u.rows.get(id);while(row?.parent){row=u.rows.get(row.parent);if(!row)break;result.unshift(row);}return result;}
const isInside=(u,id,ancestorId)=>ancestorsOf(u,id).some(row=>row.id===ancestorId);
// Loads the folder tree for the SQL Editor panel: roots, then the contents of the folder shown (Home by default).
export async function ensureWorkspaceTree({refresh=false}={}){
 const u=workspaceState();if(u.panelStatus==='loading'&&!refresh)return;u.panelStatus='loading';u.panelError=null;if(refresh)u.children={};render();
 try{
  if(!u.roots||refresh){u.roots=await workspaceApi.roots();for(const row of Object.values(u.roots))if(row)remember(u,row);}
  const start=u.panelFolder&&u.rows.has(u.panelFolder)?u.panelFolder:(u.roots.home||u.roots.root).id;u.panelFolder=start;
  if(!u.children[start]||u.children[start].status!=='success')await loadChildren(u,start);
  u.panelStatus='ready';
 }catch(error){u.panelStatus='error';u.panelError=describe(error);}
 render();
}
export function cancelWorkspace(){serial++;controller?.abort();searchSerial++;clearTimeout(searchTimer);searchController?.abort();}

export async function loadWorkspaceSearch({more=false}={}){
 const u=workspaceState(),query=u.query.trim(),scope=catalogScope();
 searchController?.abort();const token=++searchSerial,ctl=searchController=new AbortController();
 if(!query||u.view)return;
 const previous=more&&u.search?.scope===scope?u.search.items:[],cursor=more&&u.search?.scope===scope?u.search.nextCursor:undefined;
 u.selected.clear();u.search={status:'loading',items:previous,nextCursor:cursor,scope};render();
 try{const page=await searchWorkspace(query,{cursor,signal:ctl.signal});
  if(ctl.signal.aborted||token!==searchSerial||scope!==catalogScope()||S.ui.route!=='workspace'||u.query.trim()!==query)return;
  const unique=new Map([...previous,...page.items].map(item=>[item.id,item]));
  u.search={status:'ready',items:[...unique.values()],nextCursor:page.nextCursor,scope};
 }catch(error){if(ctl.signal.aborted||token!==searchSerial||scope!==catalogScope())return;u.search={status:'error',items:previous,error:error.message,nextCursor:cursor,scope};}
 render();
}

async function loadChildren(u,id,signal){
 const previous=u.children[id];
 const pending={status:'loading',items:previous?.items||[]};
 u.children[id]=pending;
 try{
  const items=await workspaceApi.list(id,signal);
  if(u.children[id]===pending){items.forEach(row=>remember(u,row));u.children[id]={status:'success',items};}
  return items;
 }catch(error){
  if(u.children[id]===pending){
   if(!signal?.aborted)u.children[id]={status:'error',items:[],error:describe(error)};
   else if(previous?.status==='success')u.children[id]=previous;
   else delete u.children[id];
  }
  throw error;
 }
}
// A folder opened by link may be deeper than what was loaded: walk down from the reserved folders until it appears.
async function locate(u,id,signal){
 const queue=[u.roots.root,u.roots.home,u.roots.shared].filter(Boolean);let lists=0;
 while(queue.length&&!u.rows.has(id)&&lists++<40){const folder=queue.shift();let items=u.children[folder.id]?.items;if(!items)items=await loadChildren(u,folder.id,signal);queue.push(...items.filter(row=>row.kind==='folder'));}
}
// Home is a shortcut to the same folder. Each tree branch keeps its own expansion state.
function revealFolderPath(u,id,requested,signal,token){
 const path=ancestorsOf(u,id),home=u.roots.home?.id,homeIndex=path.findIndex(row=>row.id===home);
 const viaHome=Boolean(home&&(id===home||homeIndex>=0)&&(
  requested==='Home'||S.ui.params?.branch==='home'||(!requested&&(!u.folder||u.treeBranch==='home'))
 ));
 u.treeBranch=viaHome?'home':'workspace';
 const parents=viaHome?(homeIndex<0?[]:path.slice(homeIndex)):path;
 for(const parent of parents){
  (viaHome?u.homeExpanded:u.expanded).add(parent.id);
  if(u.children[parent.id]?.status!=='success')void loadChildren(u,parent.id,signal).then(()=>{if(current(token))render();},()=>{if(current(token))render();});
 }
}
// The three lists next to the folder tree. Each failure is shown as it is: a route the server does not have yet answers 404.
async function loadView(view,signal){
 try{
  if(view==='shared')return await workspaceApi.sharedWithMe(signal);
  if(view==='trash')return await workspaceApi.trash(signal);
  return (await activityApi.favorites(signal)).map(activityRow);
 }catch(error){if(error?.status===404&&view!=='favorites')throw Error(view==='trash'?phrase('Trash is not available from this server yet.'):phrase('Shared with me is not available from this server yet.'));throw error;}
}
export async function loadWorkspace({refresh=false}={}){
 searchController?.abort();searchSerial++;clearTimeout(searchTimer);
 const u=workspaceState(),token=++serial;controller?.abort();controller=new AbortController();const signal=controller.signal;
 void workspaceApi.trashRetention(signal).catch(()=>{});
 u.status='loading';u.error=null;render();
 try{
  if(!u.roots||refresh){const roots=await workspaceApi.roots(signal);if(!current(token))return;u.roots=roots;for(const row of Object.values(roots))if(row)remember(u,row);}
  const view=['shared','favorites','trash'].includes(S.ui.params?.view)?S.ui.params.view:'';
  if(view){u.view=view;u.viewItems=[];u.selected.clear();u.query='';u.types=[];u.owners=[];u.details=null;u.viewSort=view==='shared'?'sharedAt':'name';u.viewDirection=view==='shared'?-1:1;render();u.viewItems=await loadView(view,signal);if(!current(token))return;u.status='success';render();return;}
  u.view='';
  // Old links of the tree in Portuguese used the label instead of the route.
  const folderParam=S.ui.params?.folder,requested=folderParam==='Início'?'Home':folderParam;
  const home=(u.roots.home||u.roots.root).id,id=requested==='Home'?home:requested||u.folder||home;
  if(!u.rows.has(id))await locate(u,id,signal);
  if(!u.rows.has(id)){try{remember(u,await workspaceApi.get(id,signal));}catch(error){if(error?.name==='AbortError')throw error;}}
  const folder=u.rows.get(id);if(!folder||folder.kind!=='folder')throw Error(phrase('This folder does not exist or is not available to you.'));
  const [items,favorites]=await Promise.all([workspaceApi.list(id,signal),activityApi.favoriteKeys(signal).catch(()=>u.favorites)]);
  if(!current(token))return;
  items.forEach(row=>remember(u,row));u.children[id]={status:'success',items};u.items=items;u.favorites=favorites;
  revealFolderPath(u,id,requested,signal,token);
  u.folder=id;u.selected.clear();
  u.status='success';
  if(id!==(u.roots.home||u.roots.root).id)void activityApi.record('folder',id);
 }catch(error){if(error?.name==='AbortError'||!current(token))return;u.status='error';u.error=describe(error);}
 if(current(token)){render();if(u.query.trim()&&!u.view)void loadWorkspaceSearch();}
}
async function reload(ids){
 const u=workspaceState(),signal=controller?.signal;
 for(const id of [...new Set(ids.filter(Boolean))]){try{const items=await workspaceApi.list(id,signal);items.forEach(row=>remember(u,row));u.children[id]={status:'success',items};if(id===u.folder)u.items=items;}catch(error){u.children[id]={status:'error',items:[],error:describe(error)};}}
}
// Move one row into a folder (menu and drag and drop share this path).
export async function moveRow(id,destinationId){
 const u=workspaceState(),row=u.rows.get(id),destination=u.rows.get(destinationId);
 if(!row||!destination)throw Error(phrase('This item is no longer available. Refresh the folder.'));
 if(row.protected)throw Error(phrase('Reserved folders cannot be moved.'));
 if(!destination.canCreate)throw Error(phrase('Items cannot be moved into this folder.'));
 if(row.parent===destination.id)return null;
 if(row.id===destination.id||isInside(u,destination.id,row.id))throw Error(phrase('A folder cannot be moved into itself.'));
 const oldParent=row.parent,moved=await workspaceApi.move(row,destination);remember(u,moved);u.expanded.add(destination.id);
 await reload([oldParent,destination.id]);return moved;
}
export function dropTarget(id){const u=workspaceState(),row=u.rows.get(id);return row?.kind==='folder'&&row.canCreate?row:null;}
export function movable(id){const row=workspaceState().rows.get(id);return !!row&&row.canEdit;}
const close=()=>{const opener=closeOverlay();renderOverlay();focus(opener);};
const OK={placement:'side',icon:'success'};
// After create / move / restore the screen goes to the folder concerned (noting to do outside the Workspace screen).
function goTo(id){if(S.ui.route!=='workspace'){render();return;}const hash='#/workspace?folder='+encodeURIComponent(id);if(location.hash===hash)void loadWorkspace();else location.hash=hash;}
const skipKey=()=>sessionInfo.get().email||sessionInfo.get().subjectId||'';
const skipsTrash=()=>!!store.get().preferences?.workspaceTrashSkip?.[skipKey()];
async function trashRow(u,row,quiet=false){const parent=row.parent;if(row.kind==='folder')await workspaceApi.deleteFolder(row);else await workspaceApi.trashItem(row);u.rows.delete(row.id);u.selected.delete(row.id);u.expanded.delete(row.id);u.homeExpanded.delete(row.id);u.editorExpanded.delete(row.id);delete u.children[row.id];await reload([parent]);if(!quiet)toast(phrase('Successfully deleted'),false,OK);}
// Several rows to Trash one by one: an item the server refuses fails alone and its error is listed; the rest go on.
async function trashMany(u,rows){const failed=[];let done=0;for(const row of rows){try{await trashRow(u,row,true);done++;}catch(error){failed.push(`${displayName(row)}: ${describe(error)}`);}}if(done){toast(phrase('Successfully deleted'),false,OK);if(failed.length)toast(failed.join(' | '),true);}return {done,failed};}
// Selected rows of the folder shown (the same list the table draws).
const selectedRows=u=>visibleItems().filter(item=>u.selected.has(item.id)&&!item.disabled&&u.rows.has(item.id)).map(item=>u.rows.get(item.id));
async function loadMoveFolder(o,id){const u=workspaceState();o.scope='all';o.folder=id;o.query='';o.error=null;if(u.children[id]?.status!=='success')u.children[id]={status:'loading',items:[]};renderOverlay();if(u.children[id].status==='success')return;try{const items=await workspaceApi.list(id);items.forEach(row=>remember(u,row));u.children[id]={status:'success',items};}catch(error){u.children[id]={status:'error',items:[],error:describe(error)};}if(S.ui.overlay===o)renderOverlay();}
// Move dialog (also used by Restore): starts in the folder that holds the item, or Home for Restore.
export function openMove(el,operation,id,startId,ids=null){const u=workspaceState();openOverlay('resourceForm',el);const start=startId&&u.rows.has(startId)?startId:(u.roots.home||u.roots.root).id;Object.assign(S.ui.overlay,{operation,id,ids,draft:{},error:null,saving:false,confirm:false,sub:null,folder:start,query:'',scope:'all',forYou:null});void loadMoveFolder(S.ui.overlay,start);}
// For you: folders opened recently and favorite folders, from the same activity routes as Recents and Favorites.
async function loadForYou(o){
 o.forYou={status:'loading',items:[],error:null};renderOverlay();
 const [recents,favorites]=await Promise.allSettled([activityApi.recents(),activityApi.favorites()]);
 if(S.ui.overlay!==o)return;
 if(recents.status==='rejected'&&favorites.status==='rejected'){o.forYou={status:'error',items:[],error:describe(recents.reason)};renderOverlay();return;}
 const seen=new Set(),items=[];
 for(const entry of [...(recents.value||[]),...(favorites.value||[])]){if(entry.kind!=='folder'||seen.has(entry.resource.id))continue;seen.add(entry.resource.id);const {name,path}=describeItem(entry);items.push({id:entry.resource.id,name,path});}
 o.forYou={status:'ready',items,error:null};renderOverlay();
}
function openForm(el,fields,selector='#resource-name'){
 openOverlay('resourceForm',el);
 Object.assign(S.ui.overlay,{draft:{},error:null,saving:false,...fields});
 renderOverlay();
 focus(selector);
 document.querySelector(selector)?.select?.();
}
// First explicit Save of a new query (still in Drafts): the reference asks where to keep it with the Move dialog, offered once per query.
// The query is already stored when the dialog opens, so Cancel leaves it in Drafts.
const offered=new Set();
export async function offerMove(queryId,el=null){
 if(offered.has(queryId))return false;
 try{
  const u=workspaceState(),roots=await workspaceApi.roots();if(!roots.drafts||!roots.home)return false;
  const row=(await workspaceApi.list(roots.drafts.id)).find(item=>item.id===queryId);if(!row)return false;
  offered.add(queryId);if(!u.roots)u.roots=roots;
  for(const r of Object.values(roots))if(r)remember(u,r);
  remember(u,row);
  openMove(el,'move',row.id,roots.home.id);
  const o=S.ui.overlay;if(o)o.movedNotice=true;
  renderOverlay();
  return true;
 }catch{return false;}
}
// Move... from SQL Editor (saved query, notebook or open file): the same Workspace Move dialog from the folder where the item is.
export async function openAssetMove(assetId,el=null){
 const u=workspaceState(),roots=await workspaceApi.roots();if(!u.roots)u.roots=roots;
 for(const r of Object.values(roots))if(r)remember(u,r);
 const row=await workspaceApi.entry(assetId);remember(u,row);
 if(row.parent&&!u.rows.has(row.parent)){try{remember(u,await workspaceApi.get(row.parent));}catch{/* without access to source folder: dialogue starts at Home */}}
 openMove(el,'move',row.id,row.parent);renderOverlay();
}
// Folder choice only to read (Location filter of lists): any folder the person reads serves; Cancel only closes.
export async function openFolderPick(el,{title,confirmLabel,toLabel,start=null,onPick}){const u=workspaceState(),roots=await workspaceApi.roots();if(!u.roots)u.roots=roots;for(const r of Object.values(roots))if(r)remember(u,r);if(start&&!u.rows.has(start)){try{remember(u,await workspaceApi.get(start));}catch{start=null;}}openMove(el,'pick',null,start);Object.assign(S.ui.overlay,{title,confirmLabel,toLabel,anyFolder:true,cancelAction:'closeOverlay',onPick});renderOverlay();}
export const W={
 editorWsUp(){const u=workspaceState(),folder=u.rows.get(u.panelFolder),parent=folder?.parent&&u.rows.get(folder.parent);if(!parent)return;u.panelFolder=parent.id;if(u.children[parent.id]?.status==='success'){render();return;}return ensureWorkspaceTree();},
 editorWsCollapse(){workspaceState().editorExpanded.clear();render();},
 editorWsSort(el){const u=workspaceState();u.panelSort=['name','createdAt','updatedAt'].includes(el.dataset.value)?el.dataset.value:'name';close();render();},
 editorWsTreeView(el){const u=workspaceState();u.panelTree=el.dataset.value!=='off';u.editorExpanded.clear();close();render();},
 // Tree view OFF: a folder opens in the panel (the arrow at the top goes back up).
 editorWsOpen(el){const u=workspaceState(),row=u.rows.get(el.dataset.id);if(row?.kind!=='folder')return;u.panelFolder=row.id;if(u.children[row.id]?.status==='success'){render();return;}return ensureWorkspaceTree();},
 editorWsRefresh(){return ensureWorkspaceTree({refresh:true});},
 workspacePanel(){const u=workspaceState();u.panel=!u.panel;render();},
 workspaceSelect(el){const u=workspaceState(),id=el.dataset.id;if(el.checked)u.selected.add(id);else u.selected.delete(id);render();},
 workspaceSelectAll(el){const u=workspaceState(),ids=visibleItems().filter(item=>!item.disabled).map(item=>item.id);for(const id of ids)el.checked?u.selected.add(id):u.selected.delete(id);render();},
 workspaceSelectClear(){workspaceState().selected.clear();render();},
 workspaceBulkMove(el){const u=workspaceState(),rows=selectedRows(u);if(!rows.length)return;return openMove(el,'move',rows.length===1?rows[0].id:null,rows[0].parent,rows.map(r=>r.id));},
 workspaceBulkTrash(el){const u=workspaceState(),rows=selectedRows(u);if(!rows.length)return;if(skipsTrash()){return trashMany(u,rows).then(({done,failed})=>{if(!done&&failed.length)toast(failed.join(' | '),true);render();});}openForm(el,{operation:'delete',id:rows.length===1?rows[0].id:null,ids:rows.map(r=>r.id),destination:null,draft:{}});},
 trashAction(el){const u=workspaceState(),id=S.ui.overlay?.id,row=u.viewItems.find(item=>item.id===id);if(!row)return;closeOverlay();if(el.dataset.value==='restore')return openMove(el,'restore',id,null);openForm(el,{operation:'purge',id,destination:null,draft:{}});},
 trashEmpty(el){if(!workspaceState().viewItems.length)return;openForm(el,{operation:'empty',id:null,destination:null,draft:{}});},
 async favoriteRemove(el){const u=workspaceState(),item=u.viewItems.find(row=>row.resource.id===el.dataset.id&&row.resource.kind===el.dataset.kind);if(!item)return;try{await activityApi.setFavorite(item.resource.kind,item.resource.id,false);u.viewItems=u.viewItems.filter(row=>row!==item);toast(phrase`${item.resource.name} removed from favorites`);}catch(error){toast(describe(error),true);}render();},
 workspaceOpen(el,event){if(modified(event))return;event?.preventDefault();const u=workspaceState(),row=u.rows.get(el.dataset.id)||u.viewItems.find(item=>item.id===el.dataset.id);if(!row)return;const hash=hashOf(row);if(!hash){toast(phrase('Not available in this installation yet'),true);return;}location.hash=hash;},
 async workspaceDownload(el){const u=workspaceState(),row=u.rows.get(S.ui.overlay?.id);close();if(!row||!['notebook','folder'].includes(row.kind))return;try{const {blob,filename}=row.kind==='folder'?await workspaceApi.exportFolder(row,el.dataset.value):await notebooksApi.exportFile(row.ref?.id||row.id,el.dataset.value),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename||displayName(row);document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){toast(describe(error),true);}},
 workspaceDetails(el){const u=workspaceState(),id=el.dataset.id;u.details=u.details?.id===id?null:{id};closeOverlay();renderOverlay();render();},
 workspaceCloseDetails(){workspaceState().details=null;render();},
 shareFolder(el){const u=workspaceState(),row=u.rows.get(u.folder);if(!shareable(row))return;const id=row.ref?.id||row.id;return openItemShare({kind:'folder',id,name:displayName(row),link:'#/workspace?folder='+encodeURIComponent(id)},el);},
 async treeExpand(el){
  const u=workspaceState(),{id,treeBranch}=el.dataset;
  const expanded=treeBranch==='home'?u.homeExpanded:treeBranch==='editor'?u.editorExpanded:u.expanded;
  if(el.dataset.treeRetry===undefined&&expanded.delete(id)){render();return;}
  expanded.add(id);
  if(!u.children[id]||u.children[id].status==='error'){
   const loading=loadChildren(u,id,S.ui.route==='workspace'?controller?.signal:undefined);
   render();try{await loading;}catch{/* the tree row shows the failure */}
  }
  render();
 },
 sortWorkspace(el){const u=workspaceState(),key=el.dataset.value;if(u.view){if(u.viewSort===key)u.viewDirection*=-1;else{u.viewSort=key;u.viewDirection=key==='sharedAt'?-1:1;}}else if(u.sort===key)u.direction*=-1;else{u.sort=key;u.direction=1;}render();},
 retryWorkspaceSearch(){return loadWorkspaceSearch();},workspaceSearchMore(){return loadWorkspaceSearch({more:true});},
retryWorkspace(){return loadWorkspace({refresh:true});},
 workspaceMenu(el){const u=workspaceState();if(el.dataset.menu==='ownerFilter')u.ownerQuery='';if(S.ui.overlay?.type===el.dataset.menu&&S.ui.overlay.id===el.dataset.id){close();return;}openOverlay(el.dataset.menu,el);S.ui.overlay.id=el.dataset.id||u.folder;renderOverlay();focus('[data-pop-root] .menu-item:not([disabled])');},
 workspaceCreate(el){const u=workspaceState(),folder=u.rows.get(S.ui.overlay?.id||u.folder);if(!folder?.canCreate)return;if(el.dataset.value==='Dashboard'){closeOverlay();location.hash='#/dashboards?create=1&parent='+encodeURIComponent(folder.id);return;}if(el.dataset.value==='Notebook'){closeOverlay();return createRemoteNotebook(folder.id);}if(el.dataset.value==='Query'){closeOverlay();location.hash='#/sql-editor?new=1';return;}if(el.dataset.value==='File'){closeOverlay();return openForm(el,{operation:'createFile',destination:folder.id},'#file-language');}if(el.dataset.value==='Markdown'){closeOverlay();return createRemoteFile('Markdown',folder.id);}if(el.dataset.value==='Alert'){closeOverlay();return createAlert({parent:folder.id});}if(el.dataset.value==='Tess Agent'){closeOverlay();return newGenieAgent(el,{parent:folder.id});}if(el.dataset.value==='ETL Pipeline'){closeOverlay();location.hash='#/jobs-and-pipelines?create=etl&parent='+encodeURIComponent(folder.id);return;}if(el.dataset.value==='Visual data prep'){closeOverlay();return createVisualPrep({folder:folder.id});}if(el.dataset.value==='Git folder')return openGitCreate(el,folder);if(el.dataset.value==='Bundle')return openBundleCreate(el,folder);if(el.dataset.value==='MLflow experiment'){closeOverlay();location.hash='#/experiments?create='+encodeURIComponent('MLflow experiment')+'&folder='+encodeURIComponent(folder.id);return;}if(el.dataset.value!=='Folder')return;closeOverlay();openForm(el,{operation:'create',destination:folder.id,id:null});},
 resourceAction(el){
  const u=workspaceState(),o=S.ui.overlay,value=el.dataset.value,id=String(o?.id||'');
  if(id.startsWith('view:')){const hash=VIEW_HASH[id.slice(5)];if(!hash)return;close();if(value==='openTab')window.open(urlOf(hash),'_blank','noopener');else if(value==='copyUrl')navigator.clipboard?.writeText(urlOf(hash)).then(()=>toast(phrase('URL copied')),()=>toast(phrase('Copy is unavailable in this browser'),true));return;}
  const row=u.rows.get(o?.id);if(!row)return;
  if(value==='copyPath'){close();navigator.clipboard?.writeText(row.path||displayName(row)).then(()=>toast(phrase('Path copied')),()=>toast(phrase('Copy is unavailable in this browser'),true));return;}
  if(value==='copyUrl'){close();const hash=hashOf(row);if(!hash){toast(phrase('Not available in this installation yet'),true);return;}navigator.clipboard?.writeText(urlOf(hash)).then(()=>toast(phrase('URL copied')),()=>toast(phrase('Copy is unavailable in this browser'),true));return;}
  if(value==='openTab'){close();const hash=hashOf(row);if(!hash){toast(phrase('Not available in this installation yet'),true);return;}window.open(urlOf(hash),'_blank','noopener');return;}
  if(value==='details')return W.workspaceDetails({dataset:{id:row.id}});
  if(value==='share'){if(!shareable(row))return;const rid=row.ref?.id||row.id;return openItemShare({kind:row.kind,id:rid,name:displayName(row),link:hashOf(row)},el);}
  if(value==='create'){closeOverlay();return openForm(el,{operation:'create',destination:row.id,id:null});}
  if(value==='favorite'){close();return W.favorite({dataset:{id:row.id}});}
  if(value==='move'){closeOverlay();return openMove(el,'move',row.id,row.parent);}
  if(value==='delete'&&skipsTrash()){close();return trashRow(u,row).then(()=>render(),error=>{toast(describe(error),true);render();});}
  if(['rename','delete'].includes(value)){closeOverlay();openForm(el,{operation:value,id:row.id,destination:null,draft:{name:row.name}});}
 },
 async favorite(el){const u=workspaceState(),row=u.rows.get(el.dataset.id);if(!favoritable(row))return;const on=!isFavorite(u,row),id=row.ref?.id||row.id;try{await activityApi.setFavorite(favoriteKind(row),id,on);const key=favoriteKey(favoriteKind(row),id);on?u.favorites.add(key):u.favorites.delete(key);}catch(error){toast(describe(error),true);}render();},
 workspaceType(el){const top=el.closest('[data-pop-root]')?.scrollTop||0,u=workspaceState(),id=el.dataset.value;u.types=u.types.includes(id)?u.types.filter(x=>x!==id):[...u.types,id];render();const menu=document.querySelector('[data-pop-root]');if(menu)menu.scrollTop=top;},
 workspaceOwner(el){const top=el.closest('[data-owner-list]')?.scrollTop||0,u=workspaceState(),v=el.dataset.value;u.owners=u.owners.includes(v)?u.owners.filter(x=>x!==v):[...u.owners,v];render();const list=document.querySelector('[data-owner-list]');if(list)list.scrollTop=top;},
 workspaceModified(el){workspaceState().modified=el.dataset.value;close();render();},
 workspaceColumn(el){const u=workspaceState(),id=el.dataset.value,toggle=list=>list.includes(id)?list.filter(x=>x!==id):[...list,id];if(u.view)u.viewColumns[u.view]=toggle(u.viewColumns[u.view]||[]);else u.columns=toggle(u.columns);render();},
};
W.moveEnter=async el=>{const o=S.ui.overlay;if(o?.type!=='resourceForm')return;const u=workspaceState(),id=el.dataset.id;if(!u.rows.has(id)){try{remember(u,await workspaceApi.get(id));}catch(error){if(S.ui.overlay===o){o.error=describe(error);renderOverlay();}return;}}return loadMoveFolder(o,id);};
W.moveScope=el=>{const o=S.ui.overlay;if(o?.type!=='resourceForm')return;o.scope=el.dataset.value==='foryou'?'foryou':'all';o.query='';o.error=null;renderOverlay();if(o.scope==='foryou'&&!o.forYou)return loadForYou(o);};
W.moveNewFolder=()=>{const o=S.ui.overlay;if(o?.type!=='resourceForm')return;Object.assign(o,{sub:'newFolder',draft:{},error:null});renderOverlay();focus('#resource-name');};
W.moveNewCancel=()=>{const o=S.ui.overlay;if(o?.type!=='resourceForm')return;Object.assign(o,{sub:null,draft:{},error:null});renderOverlay();};
W.moveSubmit=async()=>{
 const o=S.ui.overlay,u=workspaceState();if(o?.type!=='resourceForm'||o.saving)return;const dest=u.rows.get(o.folder);if(!dest||!dest.canCreate&&!o.anyFolder)return;
 if(o.operation==='pick'){o.onPick?.(o.folder);return;}
 if(o.operation==='restore'&&!o.confirm){o.confirm=true;renderOverlay();return;}
 o.saving=true;o.error=null;renderOverlay();
 try{
  if(o.operation==='move'&&o.ids){
   const failed=[];let done=0;
   for(const id of o.ids){const row=u.rows.get(id);try{if(await moveRow(id,o.folder))done++;}catch(error){failed.push(`${row?displayName(row):id}: ${describe(error)}`);}}
   if(failed.length&&!done)throw Error(failed.join(' | '));
   u.selected.clear();closeOverlay();renderOverlay();if(failed.length)toast(failed.join(' | '),true);goTo(o.folder);return;
  }
  if(o.operation==='move')await moveRow(o.id,o.folder);
  else{
   const item=u.viewItems.find(r=>r.id===o.id);if(!item)throw Error(phrase('This item is no longer in Trash.'));
   const restored=remember(u,await workspaceApi.restore(item));u.viewItems=u.viewItems.filter(r=>r.id!==item.id);u.children={};
   if(restored.parent!==dest.id){try{remember(u,await workspaceApi.move(restored,dest));}catch(error){closeOverlay();renderOverlay();toast(describe(error),true);goTo(restored.parent);return;}}
  }
  closeOverlay();renderOverlay();goTo(o.folder);
  if(o.operation==='move'&&o.movedNotice){const moved=u.rows.get(o.id),email=sessionInfo.get().email,at=dest.id===u.roots?.home?.id&&email?'/Users/'+email:displayName(dest);toast(phrase`${moved?displayName(moved):'Query'} moved to ${at}`,false,{...OK,title:phrase('Query moved')});}
 }catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.confirm=false;o.error=describe(error);renderOverlay();}
};
export const WI={
 workspaceSearch(el){const u=workspaceState();u.query=el.value;u.selected.clear();searchController?.abort();searchSerial++;clearTimeout(searchTimer);u.search=null;render();if(!u.view&&u.query.trim())searchTimer=setTimeout(()=>loadWorkspaceSearch(),200);},
 workspaceOwnerSearch(el){const u=workspaceState();u.ownerQuery=el.value;const list=document.querySelector('[data-owner-list]');if(list)list.innerHTML=ownerList(u);},
 workspaceTreeSearch(el){workspaceState().treeQuery=el.value;render();},
 moveSearch(el){const o=S.ui.overlay;if(o?.type!=='resourceForm')return;o.query=el.value;const list=document.querySelector('[data-move-list]');if(list)list.innerHTML=moveList(o,workspaceState());},
 workspaceDraft(el){
  const o=S.ui.overlay;if(!o||!el.form)return;
  o.draft=Object.fromEntries(new FormData(el.form));
  if(o.error){o.error=null;el.form.querySelector('.form-error')?.remove();}
 },
};
export const WS={
 async workspaceForm(form){
  const o=S.ui.overlay,u=workspaceState();if(!o||o.saving||o.type!=='resourceForm')return;
  const fields=Object.fromEntries(new FormData(form));
  if(['create','rename'].includes(o.operation)||o.sub==='newFolder'){if(!String(fields.name||'').trim())return;}
  o.draft=fields;o.error=null;o.saving=true;renderOverlay();
  try{
   if(o.operation==='purge'){const row=u.viewItems.find(item=>item.id===o.id);if(!row)throw Error(phrase('This item is no longer in Trash.'));await workspaceApi.purge(row);u.viewItems=u.viewItems.filter(item=>item.id!==row.id);toast(phrase`${displayName(row)} permanently deleted`);}
   else if(o.operation==='empty'){await workspaceApi.emptyTrash();u.viewItems=[];toast(phrase('Trash emptied'));}
   else if(o.sub==='newFolder'){const parent=u.rows.get(o.folder),created=await workspaceApi.createFolder(parent,fields.name||'');remember(u,created);await reload([parent.id]);Object.assign(o,{sub:null,draft:{},saving:false});await loadMoveFolder(o,created.id);return;}
   else if(o.operation==='create'){
    const parent=u.rows.get(o.destination),created=await workspaceApi.createFolder(parent,fields.name||'');
    remember(u,created);await reload([parent.id]);
    if(S.ui.overlay!==o)return;
    Object.assign(u,{query:'',types:[],owners:[],modified:'',details:null});
    closeOverlay();renderOverlay();goTo(created.id);return;
   }
   else if(o.operation==='createFile'){
    const id=await fileRemote.create('File',o.destination,fields.language);
    if(S.ui.overlay!==o)return;
    closeOverlay();renderOverlay();
    location.hash='#/editor?id='+encodeURIComponent(id);
    return;
   }
   else if(o.operation==='delete'&&o.ids){
    if(fields.skip==='on')store.preference('workspaceTrashSkip',{...(store.get().preferences?.workspaceTrashSkip||{}),[skipKey()]:true});
    const {done,failed}=await trashMany(u,o.ids.map(id=>u.rows.get(id)).filter(Boolean));
    if(!done&&failed.length)throw Error(failed.join(' | '));
   }
   else{
    const row=u.rows.get(o.id);if(!row)throw Error(phrase('This item is no longer available. Refresh the folder.'));
    if(o.operation==='rename'){const updated=await workspaceApi.rename(row,fields.name||'');remember(u,updated);renameOpenQuery(updated);await reload([row.parent]);toast(phrase('Successfully renamed'),false,OK);}
    else if(o.operation==='delete'){if(fields.skip==='on')store.preference('workspaceTrashSkip',{...(store.get().preferences?.workspaceTrashSkip||{}),[skipKey()]:true});await trashRow(u,row);}
   }
   closeOverlay();renderOverlay();render();
  }catch(error){
   if(S.ui.overlay!==o)return;
   o.saving=false;
   const nameTaken=(o.operation==='create'||o.sub==='newFolder')&&error?.status===409&&error.details?.some(d=>d.field==='name'&&d.reason==='conflict');
   o.error=nameTaken?phrase('An item with this name already exists here. Choose another name.'):describe(error);
   renderOverlay();
   if(nameTaken)focus('#resource-name');
  }
 },
};

// Certification seal (shared dialogue of DAT-101): updates the line when the dialogue saves.
window.addEventListener('datacube:certification',event=>{const {id,certification}=event.detail||{};const u=workspaceState();let hit=false;for(const row of [...u.rows.values(),...(u.viewItems||[])])if((row.ref?.id||row.id)===id){row.certification=certification||null;hit=true;}if(hit)render();});

export {reload as reloadFolders,remember,describe};
