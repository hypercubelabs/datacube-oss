import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {t} from '../core/i18n.js';
import {hostedApps} from '../services/hosted-apps.js';
import {render} from '../shell/render.js';
import {openItemShare} from './permissions.js';
import {loadPeople} from '../services/people.js';
import {computePools} from '../services/compute-pools-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {secretScopes} from '../services/secret-scopes.js';
import {jobsApi} from '../services/jobs-api.js';
import {lakebaseApi} from '../services/lakebase.js';
import {semanticApi} from '../services/semantic-search.js';
import {workspaceApi} from '../services/workspace-api.js';
import {trackingRequest} from '../services/experiments.js';
import {resolveTableChoice} from '../services/table-selection.js';
import {createTableBrowser} from './table-browser.js';
import {activityApi} from '../services/activity-api.js';
import {appPeriods,appSorts,appStates,indexAction,indexCreators,indexFilters} from '../components/hosted-app-index.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';

let controller,timer,openTimer;
const session=()=>{const p=sessionInfo.get();return JSON.stringify([p.tenantId,p.workspaceId,p.subjectId,p.groups]);};
const active=u=>S.ui.route==='apps'&&S.ui.hostedApps===u&&u.scope===session()&&!u.signal.aborted;
const paint=u=>{if(active(u))render();};
const clearOpen=u=>{clearTimeout(openTimer);u.openUrl='';u.openExpiresAt=0;};
// The phrase the server wrote for refusal (requirements rejected, host out of list, nonexistent branch...) appears; without it, generic.
const message=error=>error?.status===409?t('hostedApps.conflict'):error?.status>=400&&error.status<500&&error.serverMessage||error?.status===503&&error.serverMessage||t('hostedApps.requestFailed');
const href=row=>'#/apps/'+encodeURIComponent(row.name);
// Only our commands can advance the base without rereading links; external observations keep the old CAS.
const ownRow=(u,row)=>{if(u.resourcesRevision===u.row.revision)u.resourcesRevision=row.revision;u.row=row;};
const resourceItems=u=>(u.resources||[]).map(({alias,kind,datasetId,scopeId,keyId,volumeId,indexId,jobId,lakebaseProjectId,experimentId,poolId,permission})=>{
 if(kind==='experiment')return {alias,kind,experimentId,permission};
 if(kind==='database')return {alias,kind,lakebaseProjectId,permission:'can_connect_and_create'};
 if(kind==='job')return {alias,kind,jobId,permission};
 if(kind==='vector_search_index')return {alias,kind,indexId,permission:'query'};
 if(kind==='uc_table')return {alias,kind,datasetId,permission};
 if(kind==='secret')return {alias,kind,scopeId,keyId,permission:'read'};
 if(kind==='uc_volume')return {alias,kind,volumeId,permission};
 return {alias,kind,poolId,permission};
});
const editsResources=u=>u.sub==='create'||Boolean(u.row?.access.canManage);
async function checkedResources(u){
 for(const item of u.resources.filter(item=>item.kind==='uc_table'&&!item.datasetId)){
  const resolved=await resolveTableChoice(item.tablePath,u.signal);
  if(!active(u))return null;
  if(!resolved){u.error=t('tableBrowser.invalidPath');return null;}
  Object.assign(item,resolved);
 }
 const items=resourceItems(u);
 const missingTarget=item=>item.kind==='secret'?!(item.scopeId&&item.keyId):item.kind==='uc_table'?!item.datasetId:item.kind==='uc_volume'?!item.volumeId:item.kind==='vector_search_index'?!item.indexId:item.kind==='job'?!item.jobId:item.kind==='database'?!item.lakebaseProjectId:item.kind==='experiment'?!item.experimentId:!item.poolId;
 const permissions={sql_warehouse:['use','manage'],uc_table:['select','modify'],secret:['read'],uc_volume:['read','read_write'],vector_search_index:['query'],job:['view','run'],database:['can_connect_and_create'],experiment:['can_read','can_edit']};
 if(items.some(item=>missingTarget(item)||!/^[a-z][a-z0-9-]{0,62}$/.test(item.alias)||!permissions[item.kind]?.includes(item.permission))||new Set(items.map(item=>item.alias)).size!==items.length){u.error=t('hostedApps.resourceRule');return null;}
 return items;
}
const resetResources=(u,page)=>{
 u.resources=page.items.map((item,key)=>{
  const table=page.tables?.find(row=>row.alias===item.alias),volume=page.volumes?.find(row=>row.alias===item.alias);
  return {...item,key:String(key),...(table?{...table,tablePath:[table.catalog,table.schema,table.table].join('.')}:{}),
   ...(volume?{...volume,volumePath:[volume.catalog,volume.schema,volume.volume].join('.')}:{})};
 });u.nextResource=page.items.length;
 u.resourcesRevision=page.revision;u.resourcesDirty=false;u.resourcesSaved=false;
};
async function loadSecretKeys(u,id){
 const choices=u.secretChoices;
 if(!id||!u.host.secretResources||choices.has(id))return;
 choices.set(id,{loading:true});
 try{
  const scope=await secretScopes.get(id,u.signal);
  const keys=await secretScopes.keys(id,u.signal);
  choices.set(id,{keys,canManage:scope.access.canManage});
 }catch(error){
  choices.set(id,{keys:[],error:error?.status===404||error?.status===403?'secretScopeAccess':'requestFailed'});
 }
 if(choices===u.secretChoices)paint(u);
}
async function loadResourceChoices(u){
 u.resourcePools=[];u.resourcePoolsError='';
 try{
  const engines=await computePools.engines({signal:u.signal});
  const pools=await computePools.list({signal:u.signal});
  if(!active(u))return;
  u.resourcePools=pools.filter(pool=>engines.some(engine=>engine.id===pool.engineId&&engine.dialect==='duckdb'));
 }catch(error){if(active(u))u.resourcePoolsError=message(error);}
 u.resourceCatalogs=[];u.resourceTablesError='';
 try{const catalogs=await catalogApi.listCatalogs({signal:u.signal});if(active(u))u.resourceCatalogs=catalogs.filter(row=>!row.storageWorkspaceId||row.storageWorkspaceId===sessionInfo.get().workspaceId);}catch(error){if(active(u))u.resourceTablesError=message(error);}
 u.secretScopes=[];u.secretChoices=new Map();u.secretScopesError='';
 if(u.host.secretResources)try{
  const page=await secretScopes.list(u.signal);
  if(active(u))u.secretScopes=page.items;
 }catch(error){if(active(u))u.secretScopesError=message(error);}
 u.vectorIndexes=[];u.vectorIndexesError='';
 try{
  // Up to 10 pages of 100: enough for the selector without sweeping an endless catalogue.
  const found=[];let cursor;
  for(let n=0;n<10;n++){
   const page=await semanticApi.indexes(u.signal,cursor);found.push(...page.items);cursor=page.nextCursor;
   if(!cursor)break;
  }
  if(active(u))u.vectorIndexes=found;
 }catch(error){if(active(u))u.vectorIndexesError=message(error);}
 u.jobs=[];u.jobsError='';
 try{
  const found=await jobsApi.list({signal:u.signal});
  if(active(u))u.jobs=found;
 }catch(error){if(active(u))u.jobsError=message(error);}
 u.experiments=[];u.experimentsError='';
 try{
  // Up to 10 pages of 100 experiments that a person sees in order of name.
  const found=[];let cursor;
  for(let n=0;n<10;n++){
   const page=(await trackingRequest('/v1/tracking/experiments?'+new URLSearchParams({limit:'100',sort:'name',...(cursor?{cursor}:{})}),{signal:u.signal})).body;
   found.push(...(page.items||[]).map(item=>({id:item.ref.id,name:item.name})));cursor=page.nextCursor;
   if(!cursor)break;
  }
  if(active(u))u.experiments=found;
 }catch(error){if(active(u))u.experimentsError=message(error);}
 u.lakebaseProjects=[];u.lakebaseProjectsError='';
 try{
  const found=await lakebaseApi.list(u.signal);
  if(active(u))u.lakebaseProjects=found.items;
 }catch(error){if(active(u))u.lakebaseProjectsError=message(error);}
 if(active(u)&&u.sub==='create')u.resourcesReady=true;
}
// Folders that you can choose as a deploy source: Home and the subfolders that it reads (up to 3 levels, 300 folders) by the Workspace API.
async function loadDeployFolders(u){
 u.deployFolders=[];u.deployFoldersError='';
 try{
  const roots=await workspaceApi.roots(u.signal);if(!active(u))return;
  const found=[],queue=[];
  for(const root of [roots.home,roots.shared].filter(Boolean))queue.push({row:root,depth:0});
  while(queue.length&&found.length<300){
   const {row,depth}=queue.shift();found.push({id:row.id,path:row.path||row.name});
   if(depth>=3)continue;
   const items=await workspaceApi.list(row.id,u.signal);if(!active(u))return;
   for(const item of items)if(item.kind==='folder')queue.push({row:item,depth:depth+1});
  }
  u.deployFolders=found;
 }catch(error){if(active(u))u.deployFoldersError=message(error);}
 paint(u);
}
async function loadResources(u){
 u.resourcesReady=false;u.resourcesError='';
 try{
  const page=await hostedApps.resources(u.row.name,u.signal);
  const row=await hostedApps.get(u.row.name,u.signal);
  if(row.revision!==page.revision)throw Object.assign(Error('conflict'),{status:409});
  if(!active(u))return;
  // Failure to find does not prevent removing a link whose warehouse is no longer available.
  await loadResourceChoices(u);if(!active(u))return;
  u.row=row;resetResources(u,page);
  await Promise.all([...new Set(u.resources.filter(item=>item.kind==='secret').map(item=>item.scopeId))].map(id=>loadSecretKeys(u,id)));
  if(active(u))u.resourcesReady=true;
 }catch(error){if(active(u))u.resourcesError=message(error);}
}
const poll=u=>{
 if(!active(u))return;
 clearTimeout(timer);
 const pending = row => ['STARTING','STOPPING'].includes(row.computeState);
 if(u.busy || !(u.index ? u.items.some(pending) : u.row && pending(u.row))) return;
 timer=setTimeout(async()=>{
  if(!active(u)||u.busy)return;
  const generation=u.generation;
  try{
   const result = u.index ? await hostedApps.list(u.signal) : await hostedApps.get(u.row.name,u.signal);
   if(!active(u)||u.busy||generation!==u.generation)return;
   if(u.index){u.items=result.items;u.host=result.host;}
   else u.row=result;
   paint(u);poll(u);
  }catch(error){u.error=message(error);paint(u);}
 },1200);
};
export function cancelHostedApps(){S.ui.hostedApps?.tableBrowser?.dispose();controller?.abort();clearTimeout(timer);clearTimeout(openTimer);S.ui.hostedApps=null;}
export function hostedAppsKeydown(event){
 const u=S.ui.hostedApps;
 if(u?.index && active(u) && event.key==='ArrowDown' && event.target.matches('[data-in="hostedIndexCreatorSearch"]')){
  event.preventDefault();
  event.stopImmediatePropagation();
  event.target.closest('[role="menu"]')?.querySelector('[role="menuitemradio"]')?.focus();
  return;
 }
 if(u?.tableBrowser&&active(u)){
  if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();if(u.tableBrowser.filters.open)u.tableBrowser.filters.close();else u.tableBrowser.close();return;}
  if(u.tableBrowser.filters.open&&event.key==='ArrowDown'&&event.target.matches('[data-in="hostedBrowseFilterSearch"]')){event.preventDefault();document.querySelector('.asset-facet [role^="menuitem"]')?.focus();return;}
  if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)&&event.target.closest('.table-browser-list')){
   const rows=[...document.querySelectorAll('.table-browser-row')],index=rows.indexOf(document.activeElement);
   event.preventDefault();rows[event.key==='Home'?0:event.key==='End'?rows.length-1:(index+(event.key==='ArrowDown'?1:-1)+rows.length)%rows.length]?.focus();
  }
  return;
 }
 if(event.key!=='Escape'||!u?.confirmDelete||!active(u))return;
 event.preventDefault();event.stopImmediatePropagation();
 if(!u.busy)void HOSTED_A.hostedCancelDelete();
}
export async function loadHostedApps(){
 cancelHostedApps();controller=new AbortController();
 const sub=String(S.ui.params?.sub??'').replace(/^\/+|\/+$/g,'');
 if(['build','spaces','spaces/create'].includes(sub))return;
 const u={sub,scope:session(),signal:controller.signal,status:'loading',generation:0,step:1,tab:'overview',items:[],draft:{name:'',description:'',template:''},files:[],resources:[],nextResource:0,resourcePools:[]};
 if(!sub) u.index={...indexFilters(),favoriteStatus:'loading',favoriteIds:new Set()};
 S.ui.hostedApps=u;paint(u);
 try{
  const list=await hostedApps.list(u.signal);
  if(!active(u))return;
  u.items=list.items;u.host=list.host;
  if(u.items.some(row=>row.creator?.subjectId!==sessionInfo.get().subjectId&&(!row.creator?.displayName||row.creator.displayName===row.creator.subjectId)))void loadPeople(u.signal).then(()=>paint(u));
  if(sub&&sub!=='create'){u.row=await hostedApps.get(sub,u.signal);if(!active(u))return;if(u.row.access.canManage){await loadResources(u);void loadDeployFolders(u);}}
  if(sub&&sub!=='create'){try{u.userAuth=await hostedApps.userAuthorization(sub,u.signal);u.oboDraft=null;u.oboDirty=false;}catch{u.userAuth=null;}if(!active(u))return;}
  u.status='ready';
  if(u.row) void activityApi.record('hosted_app',u.row.id);
  if(u.index) void loadIndexFavorites(u);
  poll(u);
 }catch(error){u.status='error';u.error=message(error);}
 paint(u);
}
async function loadIndexFavorites(u) {
 const sequence=(u.index.favoriteSequence ?? 0)+1;
 u.index.favoriteSequence=sequence;
 u.index.favoriteStatus='loading';
 try {
  const favorites=await activityApi.hostedAppFavorites(u.signal);
  if(!active(u) || u.index.favoriteSequence!==sequence) return;
  u.index.favoriteIds=new Set(favorites.map(item=>item.resource.id));
  u.index.favoriteStatus='ready';
 } catch {
  if(!active(u) || u.index.favoriteSequence!==sequence) return;
  u.index.favoriteStatus='error';
  u.index.onlyFavorites=false;
 }
 paint(u);
}
function editIndex(edit) {
 const u=S.ui.hostedApps;
 if(!u?.index || !active(u) || u.status!=='ready') return;
 edit(u.index,u);
 paint(u);
}
async function action(work){
 const u=S.ui.hostedApps;
 if(!u||!active(u)||u.busy||u.status!=='ready')return;
 const focusKey=u.index && document.activeElement?.getAttribute('data-focus');
 u.busy=true;u.error=null;u.generation++;paint(u);
 try{await work(u);}catch(error){u.error=message(error);}
 finally{
  u.busy=false;
  paint(u);
  if(focusKey && active(u) && document.activeElement===document.body){
   const target=document.querySelector(`[data-focus="${CSS.escape(focusKey)}"]:not([disabled])`);
   (target ?? document.querySelector('[data-focus="apps-keyword"]'))?.focus();
  }
  poll(u);
 }
}
async function filesFor(files){
 if(!files.length||files.length>200||files.reduce((n,f)=>n+f.size,0)>4_194_304)throw Error('limit');
 const relative=files.some(f=>f.webkitRelativePath);
 return Promise.all(files.map(async f=>{
  const bytes=new Uint8Array(await f.arrayBuffer());let raw='';
  for(let i=0;i<bytes.length;i+=0x8000)raw+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  const path=relative?f.webkitRelativePath.split('/').slice(1).join('/'):f.name;
  return {path,content:btoa(raw)};
 }));
}
export const HOSTED_A={
 hostedReload:loadHostedApps,
 hostedIndexReload:()=>action(async u=>{
  if(!u.index) return;
  const list=await hostedApps.list(u.signal);
  if(!active(u)) return;
  u.items=list.items;
  u.host=list.host;
  await loadIndexFavorites(u);
 }),
 hostedIndexMenu:el=>editIndex(()=>{
  const group=el.dataset.id;
  if(!['creator','state','period'].includes(group)) return;
  if(S.ui.overlay?.type==='appsIndexFilter' && S.ui.overlay.group===group) closeOverlay();
  else {
   openOverlay('appsIndexFilter',el);
   S.ui.overlay.group=group;
   if(group==='creator') queueMicrotask(()=>{
    if(S.ui.overlay?.type==='appsIndexFilter' && S.ui.overlay.group===group) document.querySelector('[data-focus="apps-creator-search"]')?.focus();
   });
  }
 }),
 hostedIndexPick:el=>editIndex((filter,u)=>{
  const group=S.ui.overlay?.group;
  const value=el.dataset.id;
  if(group==='state'){
   if(!value) filter.states=[];
   else if(appStates.includes(value) && value!=='DELETING'){
    filter.states=filter.states.includes(value)?filter.states.filter(state=>state!==value):[...filter.states,value];
   }
   return;
  }
  if(group==='creator' && (!value || indexCreators(u.items).some(([id])=>id===value))) filter.creator=value;
  if(group==='period' && (!value || appPeriods.includes(Number(value)))) filter.period=Number(value);
  closeOverlay();
  queueMicrotask(()=>document.querySelector(`[data-focus="apps-filter-${group}"]`)?.focus());
 }),
 hostedIndexSort:el=>editIndex(filter=>{
  const key=el.dataset.id;
  if(!appSorts.includes(key)) return;
  filter.descending=(filter.sort||'name')===key && !filter.descending;
  filter.sort=key;
 }),
 hostedIndexReset:()=>editIndex(filter=>Object.assign(filter,indexFilters(),{creator:''})),
 hostedIndexFavorites:()=>editIndex(filter=>{if(filter.favoriteStatus==='ready') filter.onlyFavorites=!filter.onlyFavorites;}),
 hostedIndexFavorite:el=>action(async u=>{
  if(u.index?.favoriteStatus!=='ready' || !u.items.some(row=>row.id===el.dataset.id)) return;
  const id=el.dataset.id;
  const on=!u.index.favoriteIds.has(id);
  await activityApi.setFavorite('hosted_app',id,on);
  u.index.favoriteSequence++;
  if(on) u.index.favoriteIds.add(id);
  else u.index.favoriteIds.delete(id);
 }),
 hostedIndexAct:el=>action(async u=>{
  if(!u.index) return;
  const row=u.items.find(item=>item.id===el.dataset.id);
  const command=row && indexAction(row);
  if(!command || command!==el.dataset.command) return;
  const updated=await hostedApps[command](row);
  u.items=u.items.map(item=>item.id===row.id?updated:item);
 }),
 hostedResourcesReload:()=>action(async u=>{if(u.sub==='create')await loadResourceChoices(u);else await loadResources(u);}),
 hostedResourceAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||u.resources.length>=20)return;
  let alias='sql-warehouse',n=2;while(u.resources.some(item=>item.alias===alias))alias='sql-warehouse-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'sql_warehouse',poolId:'',permission:'use'});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedTableAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||u.resources.length>=20)return;
  let alias='table',n=2;while(u.resources.some(item=>item.alias===alias))alias='table-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'uc_table',datasetId:'',permission:'select',tablePath:''});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedSecretAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||!u.host.secretResources||!u.secretScopes.length||u.resources.length>=20)return;
  let alias='secret',n=2;while(u.resources.some(item=>item.alias===alias))alias='secret-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'secret',scopeId:'',keyId:'',permission:'read'});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedVolumeAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||!u.host.volumeResources||!u.resourceCatalogs?.length||u.resources.length>=20)return;
  let alias='volume',n=2;while(u.resources.some(item=>item.alias===alias))alias='volume-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'uc_volume',volumeId:'',permission:'read',volumePath:''});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedExperimentAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||u.resources.length>=20||!u.experiments?.length)return;
  let alias='experiment',n=2;while(u.resources.some(item=>item.alias===alias))alias='experiment-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'experiment',experimentId:'',permission:'can_read'});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedDatabaseAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||!u.host.configured||!u.lakebaseProjects?.length||u.resources.length>=20)return;
  let alias='database',n=2;while(u.resources.some(item=>item.alias===alias))alias='database-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'database',lakebaseProjectId:'',permission:'can_connect_and_create'});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedJobAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||!u.host.configured||!u.jobs?.length||u.resources.length>=20)return;
  let alias='job',n=2;while(u.resources.some(item=>item.alias===alias))alias='job-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'job',jobId:'',permission:'run'});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedVectorAdd:()=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady||!u.host.configured||!u.vectorIndexes?.length||u.resources.length>=20)return;
  let alias='vector-index',n=2;while(u.resources.some(item=>item.alias===alias))alias='vector-index-'+n++;
  u.resources.push({key:String(u.nextResource++),alias,kind:'vector_search_index',indexId:'',permission:'query'});u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedTableBrowse(el){
  const u=S.ui.hostedApps;
  if(!u||!active(u)||u.busy||u.tableBrowser||!editsResources(u)||!u.resourcesReady)return;
  const item=u.resources.find(item=>item.key===el.dataset.id&&['uc_table','uc_volume'].includes(item.kind));if(!item)return;
  if(item.kind==='uc_volume'&&!u.host.volumeResources)return;
  const browser=createTableBrowser({asset:item.kind==='uc_volume'?'volume':'table',signal:u.signal,isActive:()=>active(u)&&u.tableBrowser===browser,paint:()=>{
   const hadFocus=Boolean(document.activeElement?.closest('.table-browser'));paint(u);
   if(hadFocus&&!document.activeElement?.closest('.table-browser'))document.querySelector('[data-focus="table-browser-search"]')?.focus();
  },onConfirm:selection=>{
   if(u.resources.includes(item)){Object.assign(item,selection);u.resourcesDirty=true;u.resourcesSaved=false;}
  },onClose:()=>{u.tableBrowser=null;paint(u);document.querySelector(`[data-focus="hosted-resource-${item.key}-browse"]`)?.focus();}});
  u.tableBrowser=browser;void browser.load();document.querySelector('[data-focus="table-browser-search"]')?.focus();
 },
 hostedBrowseClose:()=>S.ui.hostedApps?.tableBrowser?.close(),
 hostedBrowseReload:()=>S.ui.hostedApps?.tableBrowser?.load(),
 hostedBrowseMore:()=>S.ui.hostedApps?.tableBrowser?.load(true),
 hostedBrowseView:el=>{S.ui.hostedApps?.tableBrowser?.setView(el.dataset.id);document.querySelector(`[data-focus="table-browser-view-${el.dataset.id}"]`)?.focus();},
 hostedBrowsePath:el=>{const b=S.ui.hostedApps?.tableBrowser;if(b)b.navigate(b.path.slice(0,Number(el.dataset.id)));},
 hostedBrowsePick:el=>S.ui.hostedApps?.tableBrowser?.pick(el.dataset.id),
 hostedBrowseConfirm:()=>S.ui.hostedApps?.tableBrowser?.confirm(),
 hostedBrowseFilters:()=>{const f=S.ui.hostedApps?.tableBrowser?.filters;if(f){if(f.open)f.close();else f.show();}},
 hostedBrowseFilterGroup:el=>S.ui.hostedApps?.tableBrowser?.filters.show(el.dataset.id),
 hostedBrowseFilterBack:()=>S.ui.hostedApps?.tableBrowser?.filters.back(),
 hostedBrowseFilterPick:el=>S.ui.hostedApps?.tableBrowser?.filters.pick(el.dataset.id),
 hostedBrowseFilterChild:el=>S.ui.hostedApps?.tableBrowser?.filters.child(el.dataset.id),
 hostedBrowseFilterChip:el=>S.ui.hostedApps?.tableBrowser?.filters.show(el.dataset.id),
 hostedBrowseFilterRemove:el=>S.ui.hostedApps?.tableBrowser?.filters.clear(el.dataset.id),
 hostedBrowseFilterReset:()=>S.ui.hostedApps?.tableBrowser?.filters.clear(),
 hostedBrowseFilterReload:()=>S.ui.hostedApps?.tableBrowser?.filters.load(),
 hostedBrowseFilterMore:()=>S.ui.hostedApps?.tableBrowser?.filters.load(true),
 hostedResourceRemove:el=>action(async u=>{
  if(!editsResources(u)||!u.resourcesReady)return;
  u.resources=u.resources.filter(item=>item.key!==el.dataset.id);u.resourcesDirty=true;u.resourcesSaved=false;
 }),
 hostedResourcesCancel:()=>action(loadResources),
 hostedResourcesSave:()=>action(async u=>{
  if(!u.row?.access.canManage||!u.resourcesReady||!u.resourcesDirty)return;
  const items=await checkedResources(u);if(!items||!active(u))return;
  clearOpen(u);
  const page=await hostedApps.replaceResources(u.row.name,items,u.resourcesRevision);
  if(!active(u))return;
  resetResources(u,page);u.row={...u.row,revision:page.revision};u.resourcesSaved=true;
  if(!active(u))return;
  u.row=await hostedApps.get(u.row.name,u.signal);
 }),
 hostedNext:()=>action(async u=>{
  if(u.step===1&&!/^[a-z0-9][a-z0-9-]{0,28}[a-z0-9]$/.test(u.draft.name)){u.error=t('hostedApps.nameRule');return;}
  u.step=Math.min(3,u.step+1);
  if(u.step===3&&!u.resourcesReady)await loadResourceChoices(u);
 }),
 hostedBack:()=>action(async u=>{u.step=Math.max(1,u.step-1);}),
 hostedCreate:()=>action(async u=>{
  const {name,description,template}=u.draft;
  const resources=await checkedResources(u);if(!resources||!active(u))return;
  const row=await hostedApps.create({name,description,...(template?{template}:{}),...(resources.length?{resources}:{})});
  if(active(u))location.hash=href(row);
 }),
 hostedChooseTemplate:el=>action(async u=>{u.draft.template=el.dataset.id||'';}),
 hostedTab:el=>action(async u=>{
  const tab=el.dataset.id;
  if(tab==='deployments')u.deployments=(await hostedApps.deployments(u.row.name,u.signal)).items;
  if(tab==='logs')u.logs=(await hostedApps.logs(u.row.name,u.signal)).items;
  u.tab=tab;
 }),
 hostedDeploy:()=>action(async u=>{
  clearOpen(u);
  const input=u.gitUse?{git:{url:(u.gitUrl||'').trim(),provider:u.gitProvider||'gitHub',ref:{kind:u.gitRefKind||'branch',value:(u.gitRef||'').trim()},...((u.gitPath||'').trim()?{path:u.gitPath.trim()}:{})}}:u.deployFolder?{workspace:{folderId:u.deployFolder}}:u.deployTemplate?{template:u.deployTemplate}:{files:await filesFor(u.files)};
  if(!active(u))return;
  ownRow(u,await hostedApps.deploy(u.row,input));u.files=[];u.deployTemplate='';u.deployFolder='';u.gitUse=false;u.tab='overview';
 }),
 hostedStart:()=>action(async u=>{clearOpen(u);ownRow(u,await hostedApps.start(u.row));}),
 hostedStop:()=>action(async u=>{clearOpen(u);ownRow(u,await hostedApps.stop(u.row));}),
 hostedDelete:async()=>{
  const u=S.ui.hostedApps;
  await action(async u=>{if(u.row?.access.canManage)u.confirmDelete=true;});
  if(u&&active(u)&&u.confirmDelete&&!u.busy)document.querySelector('[data-focus="hosted-delete-cancel"]')?.focus();
 },
 hostedCancelDelete:async()=>{
  const u=S.ui.hostedApps;
  await action(async u=>{u.confirmDelete=false;});
  if(u&&active(u)&&!u.confirmDelete)document.querySelector('[data-a="hostedDelete"]')?.focus();
 },
 hostedConfirmDelete:()=>action(async u=>{await hostedApps.remove(u.row);if(active(u))location.hash='#/apps';}),
 hostedPermissions(el){
  const u=S.ui.hostedApps;
  if(u?.row?.access?.canManage&&active(u))return openItemShare({kind:'hosted_app',id:u.row.id,name:u.row.name,link:href(u.row)},el);
 },
 hostedOboSave:()=>action(async u=>{
  const draft=u.oboDraft||{enabled:u.userAuth.enabled,scopes:u.userAuth.scopes};
  const state=await hostedApps.setUserAuthorization(u.row,{enabled:draft.enabled,scopes:draft.enabled?draft.scopes:[]},u.row.revision);
  if(!active(u))return;
  u.userAuth=state;u.oboDraft=null;u.oboDirty=false;u.row=await hostedApps.get(u.row.name,u.signal);
 }),
 hostedOboAccept:()=>action(async u=>{u.userAuth=await hostedApps.acceptUserConsent(u.row,u.userAuth.scopes);}),
 hostedOboRevoke:()=>action(async u=>{u.userAuth=await hostedApps.revokeUserConsent(u.row);clearOpen(u);}),
 hostedOpen:()=>action(async u=>{
  clearOpen(u);
  const {url,expiresAt}=await hostedApps.ticket(u.row);
  if(!active(u))return;
  if(!/^\/apps-runtime\/enter\?ticket=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(url))throw Error('invalid app URL');
  // An explicit anchor maintains the gesture and allows the user to open the isolated session when ready.
  const expiry=Date.parse(expiresAt);if(!Number.isFinite(expiry)||expiry<=Date.now())throw Error('expired app URL');
  u.openUrl=url;u.openExpiresAt=expiry;
  openTimer=setTimeout(()=>{if(active(u)&&u.openUrl===url&&u.openExpiresAt===expiry){clearOpen(u);paint(u);}},Math.min(60_000,expiry-Date.now()));
 }),
 hostedOpenTab(_el,event){
  const u=S.ui.hostedApps;
  if(!u||!active(u)||u.busy||!u.openUrl||!Number.isFinite(u.openExpiresAt)||u.openExpiresAt<=Date.now()){
   event?.preventDefault();if(u){clearOpen(u);paint(u);}return;
  }
  // Native anchor navigation uses the current gesture. Painting in the next task preserves this destination before removing the link consumed.
  clearOpen(u);setTimeout(()=>paint(u),0);
 },
};
export const HOSTED_IN={
 hostedIndexQuery:el=>editIndex(filter=>{filter.query=el.value;}),
 hostedIndexCreatorSearch:el=>editIndex(()=>{if(S.ui.overlay?.type==='appsIndexFilter') S.ui.overlay.query=el.value;}),
 hostedBrowseFilterSearch:el=>S.ui.hostedApps?.tableBrowser?.filters.search(el.value),
 hostedBrowseSearch:el=>S.ui.hostedApps?.tableBrowser?.search(el.value),
 hostedTablePath(el){
  const u=S.ui.hostedApps;if(!u||!active(u)||u.busy||!editsResources(u)||!u.resourcesReady)return;
  const item=u.resources.find(item=>item.key===el.dataset.id&&item.kind==='uc_table');if(!item||item.tablePath===el.value)return;
  item.tablePath=el.value;item.datasetId='';item.catalog='';item.schema='';item.table='';u.resourcesDirty=true;u.resourcesSaved=false;paint(u);
 },
 hostedResourceField(el){
  const u=S.ui.hostedApps;
  if(!u||!active(u)||u.busy||!editsResources(u)||!u.resourcesReady)return;
  const item=u.resources.find(item=>item.key===el.dataset.id);if(!item)return;
  const {field}=el.dataset;
  if(item[field]===el.value)return;
  if(item.kind==='secret'&&field==='scopeId'){
   if(el.value&&!u.secretScopes.some(scope=>scope.id===el.value))return;
   item.scopeId=el.value;item.keyId='';void loadSecretKeys(u,item.scopeId);
  }else if(item.kind==='secret'&&field==='keyId'){
   const choices=u.secretChoices.get(item.scopeId);
   if(!choices?.canManage||el.value&&!choices.keys.some(key=>key.id===el.value))return;
   item.keyId=el.value;
  }else if(item.kind==='uc_volume'&&field==='permission'){
   if(!u.host.volumeWriteResources||!['read','read_write'].includes(el.value))return;
   item.permission=el.value;
  }else if(item.kind==='database'&&field==='lakebaseProjectId'){
   if(el.value&&!u.lakebaseProjects?.some(project=>project.id===el.value))return;
   item.lakebaseProjectId=el.value;
  }else if(item.kind==='job'&&field==='jobId'){
   if(el.value&&!u.jobs?.some(job=>job.id===el.value))return;
   item.jobId=el.value;
  }else if(item.kind==='job'&&field==='permission'){
   if(!['view','run'].includes(el.value))return;
   item.permission=el.value;
  }else if(item.kind==='vector_search_index'&&field==='indexId'){
   if(el.value&&!u.vectorIndexes?.some(index=>index.ref.id===el.value))return;
   item.indexId=el.value;
  }else if(field==='alias'||item.kind==='sql_warehouse'&&['poolId','permission'].includes(field))item[field]=el.value;
  else return;
  u.resourcesDirty=true;u.resourcesSaved=false;paint(u);
 },
 hostedOboEnabled(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy&&u.userAuth){u.oboDraft={...(u.oboDraft||{enabled:u.userAuth.enabled,scopes:u.userAuth.scopes}),enabled:el.checked};u.oboDirty=true;paint(u);}},
 hostedOboScope(el){
  const u=S.ui.hostedApps;if(!u||!active(u)||u.busy||!u.userAuth)return;
  const draft=u.oboDraft||{enabled:u.userAuth.enabled,scopes:u.userAuth.scopes},id=el.dataset.id;
  if(!['sql','catalog.read','files.read'].includes(id))return;
  const scopes=new Set(draft.scopes);if(el.checked)scopes.add(id);else scopes.delete(id);
  u.oboDraft={enabled:draft.enabled,scopes:['sql','catalog.read','files.read'].filter(x=>scopes.has(x))};u.oboDirty=true;paint(u);
 },
 hostedField(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy&&['name','description'].includes(el.dataset.id))u.draft[el.dataset.id]=el.value;},
 hostedFiles(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy){u.files=[...el.files];u.deployTemplate='';u.deployFolder='';u.gitUse=false;paint(u);}},
 hostedTemplate(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy){u.deployTemplate=el.value;u.files=[];u.deployFolder='';u.gitUse=false;paint(u);}},
 hostedDeployFolder(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy){u.deployFolder=el.value;u.files=[];u.deployTemplate='';u.gitUse=false;paint(u);}},
 hostedGitUse(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy){u.gitUse=el.checked;if(u.gitUse){u.files=[];u.deployTemplate='';u.deployFolder='';}paint(u);}},
 hostedGitProvider(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy)u.gitProvider=el.value;},
 hostedGitRefKind(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy)u.gitRefKind=el.value;},
 hostedGitUrl(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy)u.gitUrl=el.value;},
 hostedGitRef(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy)u.gitRef=el.value;},
 hostedGitPath(el){const u=S.ui.hostedApps;if(u&&active(u)&&!u.busy)u.gitPath=el.value;},
};
