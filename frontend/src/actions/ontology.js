// Loaders and wizard actions for the approved Ontology Manager, Object Explorer and object screens. They fill the real
// document (services/dx-real.js) from the API; the screens themselves are the approved ones. Reading object data needs
// explicit columns, so a 403 is shown with that explanation, never as an empty list.
import {serverRefusal} from '../services/server-refusal.js';
import {readValueFormat} from '../pages/property-value-format.js';
import {S} from '../core/store.js';
import {DX} from '../data/dx-lumina.js';
import {ontologyApi} from '../services/ontology-api.js';
import {appsApi} from '../services/apps-api.js';
import {findObjectRecord} from '../services/object-lookup.js';
import {objectIdFromParam} from '../services/object-links.js';
import {automateApi,allPages} from '../services/automate-api.js';
import {lineageGraph} from '../services/lineage-graph-api.js';
import {autoState,freshWizard} from './automate.js';
import {AUTO} from '../core/automate-strings.js';
import {catalogApi} from '../services/catalog-api.js';
import {typeRequest,versionRequest,groupRequest,addPropertyRequest,removePropertyRequest,editPropertyRequest,mapColumnsRequest,addLinkRequest,renameLinkRequest,removeLinkRequest,linkName,metaOf,OPERATIONAL_TYPES,SOURCE_TYPES,PROPERTY_NAME} from '../services/ontology-bodies.js';
import {actionsApi,allActionPages} from '../services/actions-api.js';
import {starterActions} from '../services/action-rules.js';
import {activityApi} from '../services/activity-api.js';
import {loadPeople,personLabel} from '../services/people.js';
import {openForm,openConfirm,openInfo} from './dx-dialog.js';
import {objectHistory} from '../pages/object-view-content.js';
import {loadObjectHistory} from '../services/object-view-state.js';
import * as real from '../services/dx-real.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {loadFunctions,cancelFunctions} from './ontology-functions.js';
import {openRichProperty} from './ontology-rich.js';
import {loadRichDefinitions} from '../services/ontology-rich-api.js';
import {RICH} from '../core/ontology-rich-strings.js';
import {openOntologyLink} from './ontology-links.js';
import {loadInterfacesPage,loadExplorerInterface} from './ontology-interfaces.js';
import {loadExplorations} from './explorer-saved.js';
import {MAX_SET} from '../services/explorations-api.js';
import {loadInterfaceList} from '../services/ontology-interfaces-api.js';
import {loadWritebackStatus,writebackState} from '../services/ontology-sources-api.js';
import {loadTypeUsage} from '../services/type-usage.js';
import {openSecurity} from './ontology-security.js';
import {SOURCES} from '../core/ontology-source-strings.js';
import {MODELING} from '../core/ontology-modeling-strings.js';
import {TYPE_API_NAME,suggestTypeApiName} from '../services/ontology-names.js';
import {wizardTypeRequest} from '../services/ontology-bodies.js';
import {beginSeriesView,clearSeriesView,querySeriesView} from '../services/time-series-api.js';
import {SERIES} from '../core/time-series-strings.js';
import {beginObjectView,clearObjectView,loadObjectLayout,loadObjectComments,loadObjectLinks,objectView,startViewDraft} from '../services/object-view-state.js';
import {loadObjectFavorites} from '../services/object-favorites.js';
import {T} from '../core/foundry-strings.js';
import {phrase, t as tr} from '../core/i18n.js';
import {setUrlParams} from '../services/url-state.js';
import {xs} from '../services/dx-explore.js';

let controller;
const summaryWatches=new Map();
const objectLoadEpochs=new Map();
// The phrase on the server (for example, how many objects do not convert to the new type) is worth more than the generic status.
const describe=error=>error.status===403?phrase('You do not have permission to read or change this property.'):error.serverMessage?serverRefusal(error.serverMessage):error.message||phrase('The operation was not confirmed. Refresh and try again.');
const O=()=>DX.ontology;
const newWizard=()=>({table:'',name:'',apiName:'',apiNameTouched:false,plural:'',pk:'',title:'',cols:[],gen:false,group:'',newGroup:''});
const fresher=()=>{controller?.abort();controller=new AbortController();return controller.signal;};
const active=route=>S.ui.route===route;
const wizardActive=()=>{const [route,query='']=location.hash.split('?');return route==='#/ontology'&&new URLSearchParams(query).get('view')==='wizard';};
export function cancelOntology(){controller?.abort();cancelFunctions();clearSeriesView();clearObjectView();if(DX.ov)DX.ov.edit=false;}

async function loadGroups(signal){
 try{const items=[];let cursor;for(let n=0;n<5;n++){const page=await ontologyApi.groups({cursor,signal});items.push(...page.items);cursor=page.nextCursor;if(!cursor)break;}if(!signal.aborted)real.setRealGroups(items);}
 catch(error){if(!signal.aborted)toast(describe(error),true);}
}
export async function ensureTypes(signal){
 real.setRealTypesStatus('loading');render();
 try{const groups=loadGroups(signal),items=[];let cursor;for(let n=0;n<5;n++){const page=await ontologyApi.types({cursor,signal});items.push(...page.items);cursor=page.nextCursor;if(!cursor)break;}await groups;if(signal.aborted)return false;real.setRealTypes(items);loadTables(signal).then(()=>{if(!signal.aborted)render();});return true;}
 catch(error){if(signal.aborted)return false;real.setRealTypesStatus('error',describe(error));render();return false;}
}
export async function refreshTypeSummary(id,signal,{reloadObjects=true}={}){
 const previous=real.realState.types.find(t=>t.id===id);if(!previous||signal?.aborted)return;
 try{
  const latest=await ontologyApi.type(id,{signal});if(signal?.aborted)return;
  if(real.realState.types.find(t=>t.id===id)!==previous)return;
  real.replaceAuthorizedType(id,latest);
  if(reloadObjects&&active('explorer')&&S.ui.params?.t===id)await loadObjects(id,signal,{refreshSummary:false});
  if(active('ontology')||active('explorer'))render();
 }catch(error){
  if(signal?.aborted)return;
  if([403,404].includes(error?.status)){objectLoadEpochs.set(id,{});real.replaceAuthorizedType(id,null);}
  else real.setRealTypes(real.realState.types.map(t=>t.id===id?{...t,objectCount:null}:t));
  if(active('ontology')||active('explorer'))render();
 }
}
// Keep the type up until the object count exists: without watermark the projection has not yet rotated (the server says 0,
// but the number is not yet known). Growing wait (1 s, 2 s, 4 s... up to 30 s) while the person is on the type screen, in the
// Object Explorer of it or in a list of types; for when the countdown arrives or the projection fails.
const indexing=t=>!!t?.projection&&!t.projection.watermark&&!t.projection.failure;
const settled=id=>{const t=real.realState.types.find(x=>x.id===id);return !t||!indexing(t)&&t.objectCount!=null;};
const watching=id=>{const p=S.ui.params||{};return ['ontology','explorer'].includes(S.ui.route)&&(p.t===id||!p.t&&(!p.view||p.view==='res'&&p.k==='types'));};
export function watchTypeSummary(id,signal=controller?.signal,{polls=10}={}){
 const token={};summaryWatches.set(id,token);let left=polls,wait=1000;
 const poll=async()=>{
  if(summaryWatches.get(id)!==token)return;
  if(signal?.aborted||!watching(id)){summaryWatches.delete(id);return;}
  // Explorer objects are only reread when the countdown arrives, so the list does not blink at each query.
  await refreshTypeSummary(id,signal,{reloadObjects:false});
  if(!signal?.aborted&&settled(id)&&active('explorer')&&S.ui.params?.t===id)await loadObjects(id,signal,{refreshSummary:false});
  if(!signal?.aborted&&--left>0&&!settled(id)){wait=Math.min(wait*2,30000);setTimeout(poll,wait);}else if(summaryWatches.get(id)===token)summaryWatches.delete(id);
 };
 setTimeout(poll,wait);
}
/** Types still without the first projection: the count comes alone when it is finished. */
function watchIndexing(signal){for(const t of real.realState.types)if(indexing(t))watchTypeSummary(t.id,signal,{polls:Infinity});}
// Published Action Types: the Action types N menu, the general view of the type and the Apply action of the selection (Object Explorer, object page)
// show them without opening the Actions screen before.
async function loadDefinitions(signal){
 try{const items=await allActionPages(args=>actionsApi.definitions({...args,signal}),signal);if(!signal.aborted){real.setRealDefinitions(items);if(['ontology','explorer','object'].some(active))render();}}
 catch{/* Actions screen shows the list error; here the menu gets what you already had */}
}
// ----- use of types: automations (Automate IPA, with status and revision) and dependents (server lineage graph) -----
export const typeUse=()=>S.ui.typeUse||={autos:{status:'idle',items:[],error:''},graph:{status:'idle',nodes:[],edges:[],error:''},busy:null};
const plainError=error=>error?.serverMessage||error?.message||phrase('The operation was not confirmed. Refresh and try again.');
async function loadTypeUse(signal){
 const u=typeUse();
 u.autos={...u.autos,status:'loading'};u.graph={...u.graph,status:'loading'};
 await Promise.all([
  allPages(args=>automateApi.list({...args,signal}),signal).then(items=>{if(!signal.aborted)u.autos={status:'ready',items,error:''};},error=>{if(!signal.aborted)u.autos={status:'error',items:[],error:plainError(error)};}),
  lineageGraph(signal).then(g=>{if(!signal.aborted)u.graph={status:'ready',nodes:g.nodes,edges:g.edges,error:''};},error=>{if(!signal.aborted)u.graph={status:'error',nodes:[],edges:[],error:plainError(error)};}),
 ]);
 if(!signal.aborted&&active('ontology'))render();
}
// Catalog tables for the wizard and for the types. `force` (open the wizard) always rereads: a table created later (pipeline ETL, file
// upload) appears without reloading the page (pilot test, found 16). One reading at a time for the same navigation.
let tablesLoad=null;
async function loadTables(signal,force=false){
 const unknown=real.realState.types.some(t=>t.projection?.dataset&&!real.realState.datasets[t.projection.dataset]);if(!force&&real.realState.tables.length&&!unknown)return;
 if(tablesLoad&&tablesLoad.signal===signal)return tablesLoad.promise; // already started in this navigation: is new reading
 const promise=(async()=>{
  try{const names=[],datasets={};for(const catalog of await catalogApi.listCatalogs({signal}))for(const schema of await catalogApi.listSchemas(catalog.id,signal))for(const table of await catalogApi.listTables(catalog.id,schema.name,signal)){names.push(table.id);if(table.datasetId)datasets[table.datasetId]=table.id;}if(!signal.aborted)real.setRealTables(names,'ready',datasets);}
  catch(error){if(signal.aborted)return;real.setRealTables([],'error');toast(describe(error),true);}
 })();
 tablesLoad={signal,promise};
 try{return await promise;}finally{if(tablesLoad?.promise===promise)tablesLoad=null;}
}
// The security tab of the real type reads the server roles (actions/ontology-security.js).
const realType=id=>real.realState.types.some(t=>t.id===id);
const hasWriteback=id=>!!real.realState.types.find(t=>t.id===id)?.projection?.writeback;
// The overview and the Usage tab show actual-type Action executions in the last 6 months.
const usageTab=id=>['overview','use'].includes(O().tab||'overview')&&real.realState.types.some(t=>t.id===id);
// ---- DAT-248 (ONT-01, ONT-02, ONT-03): Health issues, Cleanup and bookmarks, from server -----
export const ontologyChecks=()=>S.ui.ontChecks||={health:{status:'idle',items:[],error:''},cleanup:{status:'idle',items:[],error:''}};
async function loadChecks(signal){
 const c=ontologyChecks();
 const one=async(key,read)=>{c[key]={...c[key],status:'loading'};try{const body=await read(signal);if(!signal.aborted)c[key]={status:'ready',items:body.items,error:''};}catch(error){if(!signal.aborted)c[key]={status:'error',items:[],error:describe(error)};}};
 await Promise.all([one('health',ontologyApi.health),one('cleanup',ontologyApi.cleanup)]);
 if(!signal.aborted&&active('ontology'))render();
}
async function loadFavoriteTypes(signal){
 try{const items=await activityApi.favorites(signal);if(!signal.aborted)real.setRealFavorites(items.filter(i=>i.resource.kind==='object-type').map(i=>i.resource.id));}
 catch{/* without the list, the star is deleted; rescort on the server */}
}
export async function loadOntology(){
 const signal=fresher(),p=S.ui.params||{};
 void import('./ontology-branches.js').then(m=>{m.ensureBranches();if(p.view==='proposal')m.loadProposal();});
 if(p.view==='suggestion'&&p.id)void import('./ontology-suggest.js').then(m=>m.loadSuggestion(p.id));
 writebackState.clear();
 // Tab of type at address (?tab=): reload or open link returns in the same tab; without ?tab= the address goes to say the open tab.
 if(p.view==='type'){if(p.tab)O().tab=p.tab;else if(O().tab&&O().tab!=='overview')setUrlParams('ontology',{tab:O().tab});}
 if(p.view==='wizard'&&!O().wizard)O().wizard={...newWizard(),from:p.from||''},O().wizardStep=1;
 const ok=await ensureTypes(signal);if(ok&&p.view==='wizard')await loadTables(signal,true);
 if(ok&&p.view==='wizard'&&p.table&&O().wizard&&!O().wizard.table&&!signal.aborted)void chooseTable(p.table);
 if(ok&&p.view==='type'&&p.t)void refreshTypeSummary(p.t,signal);
 if(ok)watchIndexing(signal);
 if(ok&&(!p.view||p.view==='type'||p.view==='res'&&p.k==='types'))void loadTypeUse(signal);
 if(ok)void loadDefinitions(signal);
 if(ok)void loadChecks(signal);
 if(ok)void loadFavoriteTypes(signal);
 if(!signal.aborted)await loadFunctions(signal);
 if(!signal.aborted)await loadRichDefinitions(signal);
 if(ok&&['interfaces','interface'].includes(p.view)||ok&&p.view==='type'&&O().tab==='interfaces')await loadInterfacesPage(p,signal);
 if(ok&&p.view==='history')await loadHistory(signal);
 if(ok&&p.view==='type'&&O().tab==='properties')loadSourceColumns(p.t);
 // The status of the publication only exists for type with writeback table; without it the panel says "not configured" and nothing is requested from the server.
 if(ok&&p.view==='type'&&O().tab==='ds'&&hasWriteback(p.t))await loadWritebackStatus(p.t,signal);
 if(ok&&p.view==='type'&&O().tab==='sec'&&realType(p.t))void openSecurity(p.t);
 if(ok&&p.view==='type'&&usageTab(p.t))void loadTypeUsage(p.t,signal).then(()=>{if(!signal.aborted&&active('ontology'))render();});
 if(active('ontology'))render();
}

// ----- DAT-111: history of every type, from the versions the server keeps -----
const sameJson=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
const label=p=>p.displayName||p.name;
// What changed from one version to the next, in short sentences; the first version is "Created".
export function changesOf(prev,next){
 if(!prev)return [phrase('Created')];
 const out=[],before=new Map(prev.properties.map(p=>[p.name,p])),after=new Map(next.properties.map(p=>[p.name,p]));
 const sourceIds=x=>(x.projection?.sources??[{resource:{id:x.projection?.dataset}}]).map(s=>s.resource.id);
 if(!sameJson(sourceIds(prev),sourceIds(next)))out.push(SOURCES.sourcesChanged);
 if(!sameJson(prev.timeSeries,next.timeSeries))out.push(SERIES.definitionChanged);
 if(prev.projection?.writeback?.id!==next.projection?.writeback?.id)out.push(SOURCES.writebackChanged);
 for(const [name,p] of after){const old=before.get(name);if(!old)out.push(phrase`Property ${label(p)} added`);else if(old.displayName!==p.displayName||old.description!==p.description||!sameJson(old.column,p.column)||!sameJson(old.valueType,p.valueType)||!sameJson(old.sharedProperty,p.sharedProperty)||old.sourceEncoding!==p.sourceEncoding)out.push(RICH.propertyEdited(label(p)));}
 for(const [name,p] of before)if(!after.has(name))out.push(phrase`Property ${label(p)} removed`);
 const links=new Map(prev.relations.map(r=>[r.name,r]));
 for(const r of next.relations){const old=links.get(r.name);if(!old)out.push(phrase`Link ${r.displayName||r.name} added`);else if(old.displayName!==r.displayName||old.inverseDisplayName!==r.inverseDisplayName)out.push(phrase`Link ${r.displayName||r.name} renamed`);links.delete(r.name);}
 for(const r of links.values())out.push(phrase`Link ${r.displayName||r.name} removed`);
 if(next.titleProperty&&prev.titleProperty!==next.titleProperty)out.push(phrase`Title: ${label(next.properties.find(p=>p.name===next.titleProperty)||{name:next.titleProperty})}`);
 if(prev.displayName!==next.displayName)out.push(phrase`Name: ${next.displayName}`);
 if(prev.pluralName!==next.pluralName)out.push(phrase`Plural name: ${next.pluralName}`);
 if(prev.description!==next.description)out.push(phrase('Description edited'));
 if(!sameJson(prev.aliases,next.aliases))out.push(phrase('Aliases edited'));
 if(prev.contact!==next.contact)out.push(phrase('Point of contact edited'));
 if(!sameJson(prev.groups,next.groups))out.push(phrase('Groups edited'));
 // A link to a type the reader cannot read (or one that was deleted) is hidden by the server, so the change is there but not shown.
 return out.length?out:[phrase('Change to a link you cannot see')];
}
async function loadHistory(signal){
 real.realState.history={status:'loading',rows:[]};render();
 try{
  await loadPeople(signal);
  const rows=[];
  for(const type of real.realState.types){
   const versions=[];let cursor;for(let n=0;n<4;n++){const page=(await ontologyApi.type(type.id,{cursor,limit:50,signal})).versions;versions.push(...page.items);cursor=page.nextCursor;if(!cursor)break;}
   const ordered=versions.sort((a,b)=>Number(a.version.slice(1))-Number(b.version.slice(1)));
   ordered.forEach((v,i)=>rows.push({typeId:type.id,typeName:type.displayName||type.id,version:Number(v.version.slice(1)),who:v.createdBy?personLabel(v.createdBy):'—',at:v.createdAt,changes:changesOf(i?ordered[i-1]:null,v)}));
  }
  if(signal.aborted)return;
  rows.sort((a,b)=>String(b.at||'').localeCompare(String(a.at||''))||b.version-a.version);
  real.realState.history={status:'ready',rows};
 }catch(error){if(!signal.aborted)real.realState.history={status:'error',rows:[],error:describe(error)};}
}
// Columns of the source table, to show the ones that are not properties yet ("Not mapped").
async function loadSourceColumns(typeId,signal=controller?.signal){
 // Direct opening can arrive before the dataset→table map; wait for the same reading already started by ensureTypes.
 await loadTables(signal);if(signal?.aborted)return;
 const x=real.realState.types.find(t=>t.id===typeId),table=x&&real.realState.datasets[x.projection?.dataset];
 if(!x||!table)return;
 const cache=real.realState.sourceColumns||(real.realState.sourceColumns={});
 try{const detail=await catalogApi.getTable(table,{signal});if(signal?.aborted)return;cache[typeId]=detail.raw?.columns||[];if(active('ontology'))render();}catch{if(!signal?.aborted)cache[typeId]=null;}
}

// ------ Object Explorer ----
// The first page appears soon; the rest of the type arrives in the background, until MAX_SET objects (the limit of the server
// analysis), for the graphics, comparison, export, list and search around are worth to the whole set that the person reads, not to a part.
async function loadRestOfObjects(typeId,rows,cursor,signal,current){
 let pages=0;
 const show=()=>{real.setRealObjects(typeId,{rows:rows.slice(0,MAX_SET),nextCursor:cursor});if(active('explorer')&&S.ui.params?.t===typeId)render();};
 try{
  while(cursor&&rows.length<MAX_SET){
   const page=await ontologyApi.objects({type:typeId,cursor,limit:100,signal});if(!current())return;
   rows.push(...page.items);cursor=page.nextCursor;
   if(++pages%20===0&&cursor&&rows.length<MAX_SET)show();
  }
  show();
 }catch(error){if(!current())return;show();toast(tr('explorer.partialObjects',{count:rows.length,error:describe(error)}),true);}
}
async function loadObjects(typeId,signal,{refreshSummary=true}={}){
 const epoch={};objectLoadEpochs.set(typeId,epoch);
 // Metadata is refreshed first; no later metadata responds can re-establish rows from an older authorization.
 if(refreshSummary)await refreshTypeSummary(typeId,signal,{reloadObjects:false});
 const current=()=>!signal?.aborted&&objectLoadEpochs.get(typeId)===epoch&&real.realState.types.some(t=>t.id===typeId);
 if(!current())return;
 real.setRealObjects(typeId,{rows:[],status:'loading'});render();
 try{const rows=[];let cursor=null,more=null;for(let n=0;n<3;n++){const page=await ontologyApi.objects({type:typeId,cursor:cursor||undefined,limit:50,signal});if(!current())return;rows.push(...page.items);more=page.nextCursor;cursor=more;if(!cursor)break;}if(!current())return;real.setRealObjects(typeId,{rows,nextCursor:more});
  if(more)real.trackObjectSet(typeId,loadRestOfObjects(typeId,rows,more,signal,current));}
  catch(error){if(!current())return;real.setRealObjects(typeId,{rows:[],status:'error',error:describe(error)});}
}
export async function loadExplorer(){
 const signal=fresher(),p=S.ui.params||{};
 // An object that has not opened leaves his error in the type: the list will be read again and it is not the one that failed.
 if(p.t&&real.realObjects(p.t).status==='error')real.setRealObject(p.t,{status:'loading'});
 const ok=await ensureTypes(signal);
 if(ok)watchIndexing(signal);
 if(ok)void loadDefinitions(signal);
 if(ok)void loadExplorations(signal);
 if(ok&&p.t&&real.realState.types.some(t=>t.id===p.t))await loadObjects(p.t,signal);
 // Search of the type in the address (?q=): reloading or returning from the object keeps the filter.
 if(ok&&p.t&&typeof p.q==='string')xs(p.t).q=p.q;
 // Home and open interface in Explorer: the readable interfaces and, in the interface, the objects of all types that implement it.
 if(ok&&!p.t&&p.view!=='graph'){await loadInterfaceList(signal);if(p.i&&!signal.aborted)await loadExplorerInterface(p,signal);}
 if(active('explorer'))render();
}
export async function loadObjectPage(){
 clearSeriesView();clearObjectView();if(DX.ov)DX.ov.edit=false;
 const signal=fresher(),p=S.ui.params||{},typeId=p.t,key=decodeURIComponent(p.id||'');
 // The object and its links are asked for while the types load: a reload waited for one after the other (DAT-364).
 const direct=typeId&&key?objectIdFromParam(typeId,key):null,early=direct?{record:ontologyApi.object(direct,signal),links:ontologyApi.relations(direct,{signal})}:null;
 early?.record.catch(()=>{});early?.links.catch(()=>{});
 const ok=await ensureTypes(signal);if(!ok||!typeId)return;
 void loadDefinitions(signal);void loadExplorations(signal);
 real.setRealObject(typeId,{status:'loading'});render();
 try{
  // Default address #/object/<type>/<key>; the full id (old form) also opens. Hash key is searched by the identifier property.
  const type=real.realState.types.find(t=>t.id===typeId);
  const known=real.knownObjects(typeId).find(r=>key!==''&&String(r[type?.identifier])===key)?.__oid;
  const record=await findObjectRecord({type,typeId,key,known},{
   read:oid=>oid===direct?early.record:ontologyApi.object(oid,signal),
   query:async body=>(await appsApi.run('query',body,{signal})).items?.[0]?.object?.objectId||null});if(signal.aborted)return;real.upsertRealObject(typeId,record);
  const objectType=real.realState.types.find(t=>t.id===typeId);if(!objectType)throw Error(phrase('This object type is not available in this view.'));
  beginSeriesView(objectType,record,signal);beginObjectView(objectType,record,signal,p.view==='panel'?'panel':'full');
  const series=querySeriesView();render();
  real.setRealRelations(record.id,{status:'loading',items:[]});
  const show=()=>{if(!signal.aborted&&active('object'))render();};
  await Promise.allSettled([loadObjectLayout().then(show),loadObjectComments().then(show),loadObjectLinks({early:record.id===direct?early.links:null}).then(show),loadPeople(signal).then(show),loadObjectFavorites(signal).then(show)]);
  if(signal.aborted)return;const links=objectView(typeId)?.links;
  real.setRealRelations(record.id,{status:links?.status||'error',items:links?.items||[],objects:links?.objects,error:links?.error});
  if(p.edit==='1'&&startViewDraft())(DX.ov||={}).edit=true;
  // View history drawer at the address (?history=1): reload or return from another screen to reopen.
  if(p.history==='1'&&active('object')){openInfo({title:T.ov.historyTitle,wide:true,body:objectHistory,param:'history'});void loadObjectHistory().then(show);}
  await series;
 }catch(error){if(signal.aborted)return;real.setRealObject(typeId,{status:'error',error:describe(error)});}
 if(active('object'))render();
}

// ----- wizard: the table comes from the Catalog and its columns from the table detail -----
async function chooseTable(table){
 const w=O().wizard;if(!w)return;const generation=w.tableGeneration=(w.tableGeneration||0)+1;Object.assign(w,{table,cols:[],pk:'',title:'',error:null});render();if(!table)return;
 try{
  const detail=await catalogApi.getTable(table);
  if(O().wizard!==w||w.tableGeneration!==generation||w.table!==table||!wizardActive())return;
  const info=detail.raw?.columns||[],cols=info.map(c=>c.name);
  // DAT-111: each column can be left out and gets a display name; the key is a text or integer column (a row without key fails the sync).
  const keys=info.filter(c=>c.type==='string'||c.type==='integer').map(c=>c.name);
  const pk=keys[0]||cols[0]||'';
  const display=w.name||real.titleOf(String(table).split('.').pop());
  Object.assign(w,{cols,colInfo:info,include:Object.fromEntries(cols.map(c=>[c,true])),names:Object.fromEntries(cols.map(c=>[c,real.titleOf(c)])),pk,title:cols.find(c=>c!==pk&&info.find(i=>i.name===c)?.type==='string')||pk,name:display,apiName:w.apiName||suggestTypeApiName(display)});
 }catch(error){if(O().wizard!==w||w.tableGeneration!==generation||!wizardActive())return;w.error=describe(error);toast(describe(error),true);}
 if(O().wizard===w&&wizardActive())render();
}
// POST /v1/object-types/{id}/versions with If-Match = the version read; then the types are read again.
async function newVersion(x,body,done){
 try{await ontologyApi.createVersion(x.id,body,x.version);await ensureTypes(new AbortController().signal);O().propSel=null;toast(done);render();}
 catch(error){
  // DAT-248 (ONT-05): the refused key exchange tells what depends on the current ids (server message).
  if(error.status===409&&error.details?.some(d=>d.field==='identifierProperty')&&error.serverMessage)return serverRefusal(error.serverMessage);
  if(error.code==='revision_conflict'||error.status===412||error.status===409){await ensureTypes(new AbortController().signal).catch(()=>{});render();return phrase('The type changed since you opened it (or the change conflicts with it). It was reloaded; review it and try again.');}
  return describe(error);
 }
 return undefined;
}
export const OTA={
 otRetry(){return S.ui.route==='explorer'?loadExplorer():S.ui.route==='object'?loadObjectPage():loadOntology();},
 dxWizardOpen(){O().wizard=newWizard();O().wizardStep=1;location.hash='#/ontology?view=wizard';},
 // Coming from the table of the Catalog, the address saves the table (reload keeps the columns) and where it came from (Close returns to the table).
 dxFromTable(el){const table=el.dataset.table||'';O().wizard={...newWizard(),from:table};O().wizardStep=1;location.hash='#/ontology?view=wizard&table='+encodeURIComponent(table)+'&from='+encodeURIComponent(table);return chooseTable(table);},
 dxGroupNew(){
  openForm({title:phrase('Create group'),vals:{name:'',desc:''},fields:[{key:'name',label:phrase('Name'),req:true},{key:'desc',label:phrase('Description'),type:'textarea'}],
   run(v){if(!v.name.trim())return phrase('Enter a name.');ontologyApi.createGroup(groupRequest({name:v.name,description:v.desc})).then(g=>{real.addRealGroup(g);toast(phrase`Group ${g.name} created`);render();},e=>toast(describe(e),true));}});
 },
 dxTypeEdit(){
  const id=(S.ui.params||{}).t,x=real.realState.types.find(t=>t.id===id);if(!x)return;
  if(x.raw.properties.some(p=>p.owner==='derived')){toast(phrase('This type has derived properties; its metadata cannot be edited here.'),true);return;}
  const names=x.groups.map(g=>real.realState.groups.find(y=>y.id===g)?.name||g).join(', ');
  openForm({title:phrase('Edit object type'),wide:true,vals:{name:x.displayName,plural:x.pluralName,desc:x.description,aliases:(x.aliases||[]).join(', '),contact:x.contact||'',groups:names,status:x.status||'Active',visibility:'Normal'},
   fields:[{key:'name',label:phrase('Name'),req:true},{key:'plural',label:phrase('Plural name')},{key:'desc',label:phrase('Description'),type:'textarea'},{key:'aliases',label:phrase('Aliases'),hint:phrase('Other names people use for this type, comma separated. Search finds the type by them.')},{key:'contact',label:phrase('Point of contact')},{key:'groups',label:phrase('Groups'),hint:phrase('Comma separated; a name that does not exist yet creates the group.')},{key:'status',label:phrase('Status'),type:'select',options:['Active','Experimental','Deprecated'].map(x=>[x,phrase(x)]),disabled:true},{key:'visibility',label:phrase('Visibility'),type:'select',options:['Normal','Prominent','Hidden'].map(x=>[x,phrase(x)]),disabled:true}],
   run(v){
    if(!v.name.trim())return phrase('Enter a name.');
    (async()=>{
     try{
      const ids=[];for(const name of v.groups.split(',').map(a=>a.trim()).filter(Boolean)){let g=real.realState.groups.find(y=>y.name.toLowerCase()===name.toLowerCase());if(!g){g=await ontologyApi.createGroup(groupRequest({name}));real.addRealGroup(g);}ids.push(g.id);}
      // Aliases and contact always travel, so clearing them clears them (an absent field keeps the current value on the server).
      const body={...versionRequest(x.raw,{displayName:v.name,pluralName:v.plural||v.name,description:v.desc,icon:x.icon,color:x.color,groups:ids,titleProperty:x.titleProperty}),aliases:[...new Set(v.aliases.split(',').map(a=>a.trim()).filter(Boolean))],contact:v.contact.trim()};
      const created=await ontologyApi.createVersion(x.id,body,x.version);
      real.setRealTypes(real.realState.types.map(t=>t.id===x.id?{...created,objectCount:t.objectCount}:t));render();toast(phrase('Object type saved as a new version'));
     }catch(error){toast(describe(error),true);}
    })();
   }});
 },
 // A property added or removed here is a new version of the type (If-Match: the version read). Only operational properties are edited on screen.
 async dxPropNew(){
  const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t);if(!x)return;
  await loadSourceColumns(x.id);
  return openRichProperty(x,real.realState.sourceColumns?.[x.id]||[],(body,done)=>newVersion(x,body,done));
 },
 dxPropDel(el){
  const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t),name=String(el.dataset.id||'').slice((x?.id.length||0)+1),p=x?.properties.find(q=>q.name===name);
  if(!x||!p)return;
  if(p.owner!=='operational'){toast(phrase('Only operational properties can be deleted here.'),true);return;}
  openConfirm({title:phrase('Delete property'),text:phrase('Delete the property ')+name+' of '+x.displayName+phrase('? It is removed in a new version of the type; the values people entered stay in earlier versions.'),label:phrase('Delete'),run(){
   const body=removePropertyRequest(x.raw,name);
   if(!body)return phrase('This type has derived properties; its properties cannot be edited here.');
   return newVersion(x,body,phrase`Property ${name} deleted`);
  }});
 },
 // New automation of the type: Automate wizard starts with the chosen type.
 dxAutoNew(el){const type=el?.dataset?.type||(S.ui.params||{}).t||'';autoState().wiz=freshWizard(type);location.hash='#/automate?new=1&t='+encodeURIComponent(type);},
 // Pause or resume an automation of the type, with the review that the person saw (If-Match).
 async dxAutoToggle(el){
  const u=typeUse(),item=u.autos.items.find(a=>a.id===el.dataset.id);if(!item||u.busy)return;
  const next=item.state==='paused'?'enabled':'paused';
  u.busy=item.id;render();
  try{const updated=await automateApi.setState(item,next);u.autos.items=u.autos.items.map(a=>a.id===updated.id?updated:a);toast(next==='paused'?AUTO.paused:AUTO.resumed);}
  catch(error){toast(error.status===409||error.status===412?AUTO.stateFail:plainError(error),true);void loadTypeUse(new AbortController().signal);}
  u.busy=null;render();
 },
 dxOntTab(el){O().tab=el.dataset.value;O().propErr='';setUrlParams('ontology',{tab:O().tab==='overview'?'':O().tab});if(O().tab==='properties')loadSourceColumns((S.ui.params||{}).t);if(O().tab==='interfaces')loadInterfacesPage(S.ui.params||{},new AbortController().signal);if(O().tab==='ds'&&hasWriteback(S.ui.params?.t))loadWritebackStatus(S.ui.params?.t,new AbortController().signal).then(render);if(usageTab(S.ui.params?.t))loadTypeUsage(S.ui.params?.t,new AbortController().signal).then(render);if(O().tab==='sec'&&realType(S.ui.params?.t))void openSecurity(S.ui.params.t);render();},
 // DAT-111: display name and description of a property, and which property is the title. A new version of the type.
 dxPropSave(form){
  const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t),sel=O().propSel,name=sel?String(sel).slice((x?.id.length||0)+1):x?.properties[0]?.name,p=x?.properties.find(q=>q.name===name);
  if(!x||!p)return;
  const f=new FormData(form),displayName=String(f.get('name')??(p.sharedProperty?p.displayName||p.name:'')).trim(),description=String(f.get('desc')??(p.sharedProperty?p.description||'':'')).trim(),title=f.get('title')==='on';
  if(!displayName){O().propErr=phrase('Enter a name.');render();return;}
  if(displayName.length>256||description.length>2000){O().propErr=phrase('The name has up to 256 characters and the description up to 2000.');render();return;}
  let valueType,sharedProperty;
  try{valueType=f.get('valueType')?JSON.parse(f.get('valueType')):null;sharedProperty=f.get('sharedProperty')?JSON.parse(f.get('sharedProperty')):null;}catch{O().propErr=phrase('Choose a valid reusable definition.');render();return;}
  if(valueType&&sharedProperty){O().propErr=RICH.exclusiveDefinitions;render();return;}
  // Formatting the value (currency) of the numerical property: it goes in the same new version of the type.
  const format=readValueFormat(form,p);if(format.error){O().propErr=format.error;render();return;}
  // DAT-248 (ONT-06 to ONT-10): Visibility and Interaction/Advanced keys go in the same version; the disabled key (the server does not accept) keeps the value.
  const box=key=>{const el=form.elements.namedItem(key);return el&&!el.disabled?el.checked:undefined;};
  const vis=String(f.get('vis')||'').toLowerCase();
  const settings={visibility:['normal','prominent','hidden'].includes(vis)?vis:undefined,editable:box('editable'),searchable:box('searchable'),required:box('required'),sensitive:box('sensitive')};
  // DAT-248 (ONT-04): new base type (empty operation, or source between those the column converts); old formatting does not apply to the new type and exits.
  // Only the choice of another type in the account list (the current option may have other accuracy or spindle than the default type of label).
  const typeBox=form.elements.namedItem('type'),label=typeBox&&!typeBox.disabled&&String(f.get('type')||'')!==typeBox.dataset?.current?String(f.get('type')||''):'';
  const base=(p.owner==='operational'?OPERATIONAL_TYPES:p.owner==='source'?SOURCE_TYPES:{})[label],retyped=!!base&&(base.type!==p.column.type||base.precision!==p.column.precision||base.scale!==p.column.scale||base.timezone!==p.column.timezone);
  const column=retyped?{name:p.column.name,...base,nullable:p.owner==='operational'?true:p.column.nullable}:undefined;
  // Only text enters the search: the property that ceases to be text comes out of it.
  if(retyped&&base.type!=='string'&&settings.searchable)settings.searchable=false;
  // DAT-248 (ONT-05): mark the primary key in another property of the source.
  const pkBox=form.elements.namedItem('pk'),primaryKey=!!pkBox&&!pkBox.disabled&&pkBox.checked&&x.raw.identifierProperty!==name;
  const body=editPropertyRequest(x.raw,name,{displayName,description,title,valueType,sharedProperty,valueFormatting:retyped?null:format.value,settings,column,primaryKey});
  if(!body){toast(phrase('This type has derived properties; its properties cannot be edited here.'),true);return;}
  O().propErr='';
  const save=()=>newVersion(x,body,primaryKey?tr('ontology.pkSaved',{property:displayName}):phrase`Property ${displayName} saved`).then(error=>{O().propSel=`${x.id}.${name}`;render();return error;});
  // The key exchange asks for confirmation; the server refusal appears in the dialog itself.
  if(primaryKey){openConfirm({title:tr('ontology.pkConfirmTitle'),text:tr('ontology.pkConfirmText',{type:x.displayName||x.id,property:displayName}),label:tr('ontology.pkConfirmLabel'),run:save});return;}
  return save().then(error=>{if(error)toast(error,true);});
 },
 // Columns the source table gained after the type was created become source properties in a new version.
 async dxPropMapAll(){
  const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t);if(!x)return;
  await loadSourceColumns(x.id);
  const cols=(real.realState.sourceColumns?.[x.id]||[]).filter(c=>!x.properties.some(p=>p.name===c.name));
  if(!cols.length){toast(phrase('Every column of the source table is already a property.'));return;}
  openConfirm({title:phrase('Map columns'),text:phrase`Map ${cols.length} column${cols.length===1?'':'s'} of the source table as properties of ${x.displayName}? They are added in a new version of the type.`,list:cols.map(c=>c.name),label:phrase('Map'),run(){
   const body=mapColumnsRequest(x.raw,cols);
   if(!body)return phrase('This type has derived properties; its properties cannot be edited here.');
   return newVersion(x,body,phrase`${cols.length} column${cols.length===1?'':'s'} mapped`);
  }});
 },
 // Delete the type: confirmation typing the name, with what depends on it. The server refuses while an action or a link type uses the type.
 otChecksRetry(){return loadChecks(new AbortController().signal);},
 // Type favoritis: PUT/DELETE /v1/favorites/object-type/{id}; the star changes only after the response.
 async dxTypeFav(){
  const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t);if(!x)return;
  const on=!real.realState.favorites.has(x.id);
  try{await activityApi.setFavorite('object-type',x.id,on);real.setRealFavorite(x.id,on);toast(tr(on?'ontology.favoriteOn':'ontology.favoriteOff',{type:x.displayName||x.id}));}
  catch(error){toast(describe(error),true);}
  render();
 },
 // Cleanup: Unused type exits by DELETE of type; valueless property exits in a new version of type (If-Match = the version that the server listed).
 dxCleanDel(el){
  const x=real.realState.types.find(t=>t.id===el.dataset.id);if(!x)return;
  const prop=el.dataset.k==='property'?x.properties.find(p=>p.name===el.dataset.prop):null;
  if(el.dataset.k==='property'&&!prop)return;
  if(String(el.dataset.version)!==String(x.version)){toast(tr('ontology.capConflict'),true);void loadChecks(new AbortController().signal);return;}
  const name=prop?`${x.displayName} › ${prop.displayName||prop.name}`:x.displayName;
  openConfirm({title:T.ont.cln.confirmT,text:T.ont.cln.confirmText(name),label:T.ont.cln.remove,danger:true,run:async()=>{
   try{
    if(prop){const body=removePropertyRequest(x.raw,prop.name);if(!body)return tr('ontology.capDerived');await ontologyApi.createVersion(x.id,body,x.version);}
    else await ontologyApi.deleteType(x.id,x.version);
    await ensureTypes(new AbortController().signal);toast(T.ont.cln.done);void loadChecks(new AbortController().signal);
   }catch(error){return describe(error);}
  }});
 },
 async dxTypeDelete(){
  const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t);if(!x)return;
  const links=[];for(const t of real.realState.types)for(const r of t.relations||[])if(t.id===x.id||r.target===x.id)links.push(r.displayName||real.titleOf(r.name));
  let actions=[];try{actions=(await actionsApi.definitions({})).items.filter(d=>d.affectedTypes.includes(x.id)).map(d=>d.id);}catch{}
  const uses=[actions.length?phrase`${actions.length} action type${actions.length===1?'':'s'} (${actions.join(', ')})`:'',links.length?phrase`${links.length} link type${links.length===1?'':'s'} (${links.join(', ')})`:''].filter(Boolean);
  const n=x.objectCount;
  openForm({title:phrase('Delete object type'),label:phrase('Delete'),vals:{confirm:''},
   note:phrase`Delete ${x.displayName}? ${n==null?phrase('Its objects'):phrase`Its ${n} object${n===1?'':'s'}`} leave the Object Explorer and searches. The source table stays in the Catalog.${uses.length?phrase` Used by ${uses.join(phrase(' and '))}. Remove them first.`:''}`,
   fields:[{key:'confirm',label:phrase('Type the name to confirm'),ph:x.displayName}],
   run(v){
    if(uses.length)return phrase`${x.displayName} is still used by ${uses.join(phrase(' and '))}. Remove them first.`;
    if(v.confirm.trim()!==x.displayName)return phrase`Type ${x.displayName} to confirm.`;
    return ontologyApi.deleteType(x.id,x.version).then(async()=>{await ensureTypes(new AbortController().signal);toast(phrase`Object type ${x.displayName} deleted`);O().tab='overview';location.hash='#/ontology';},
     async error=>{if(error.status===409&&error.details?.some(d=>d.field==='actions'||d.field==='relations'))return phrase`${x.displayName} is used by ${error.details.map(d=>d.field==='actions'?phrase('an action type'):phrase('a link type')).join(phrase(' and '))}. Remove them first.`;if(error.status===409){await ensureTypes(new AbortController().signal).catch(()=>{});return phrase('The type changed since you opened it. It was reloaded; try again.');}return describe(error);});
   }});
 },
 // Link types: by key (a property of the "from" type holds the key of the other type, one) or by hand (one or many), with the name of both sides.
 dxLinkNew(el){return openOntologyLink({types:real.realState.types,fromId:el?.dataset?.type||(S.ui.params||{}).t,onSave:newVersion});},
 dxLinkEdit(el){
  const [from,...rest]=String(el.dataset.id||'').split('.'),name=rest.join('.'),a=real.realState.types.find(t=>t.id===from),r=a?.relations.find(q=>q.name===name);if(!r)return;
  return openOntologyLink({types:real.realState.types,fromId:from,relation:r,onSave:newVersion});
 },
 async dxLinkDel(el){
  const [from,...rest]=String(el.dataset.id||'').split('.'),name=rest.join('.'),a=real.realState.types.find(t=>t.id===from),r=a?.relations.find(q=>q.name===name);if(!r)return;
  // An action that names the link (createLink or deleteLink rules) would stop working: the dialog lists it.
  let actions=[];try{actions=(await actionsApi.definitions({})).items.filter(d=>JSON.stringify(d.raw??d).includes(`"${name}"`)&&d.affectedTypes.includes(from)).map(d=>d.id);}catch{}
  const label=r.displayName||real.titleOf(r.name);
  openConfirm({title:phrase('Delete link type'),text:phrase`Delete the link type ${label} between ${a.displayName} and ${real.realState.types.find(t=>t.id===r.target)?.displayName||r.target}? It is removed in a new version of ${a.displayName}.`,list:actions.length?[phrase`Used by ${actions.length} action type${actions.length===1?'':'s'}: ${actions.join(', ')}. They stop working with this link.`]:[],label:phrase('Delete'),run(){
   const body=removeLinkRequest(a.raw,name);if(!body)return phrase('This type has derived properties; its links cannot be edited here.');
   return newVersion(a,body,phrase`Link type ${label} deleted`);
  }});
 },
 async dxWizFinish(){
  const w=O().wizard;if(!w||w.saving)return;w.saving=true;w.error=null;render();
  try{
   if(!w.name.trim()||!w.apiName?.trim())throw Error(MODELING.nameRequired);
   if(!TYPE_API_NAME.test(w.apiName.trim()))throw Error(MODELING.typeApiInvalid);
   if(w.name.trim().length>256||(w.plural||'').trim().length>256)throw Error(MODELING.namesTooLong);
   const detail=await catalogApi.getTable(w.table),raw=detail.raw;
   if(!raw.dataset?.id||!wizardTypeRequest(w,raw).properties.length)throw Error(phrase('This table has no published version to project.'));
   let groupId=w.group;if(groupId==='__new'){const g=await ontologyApi.createGroup(groupRequest({name:w.newGroup}));real.addRealGroup(g);groupId=g.id;}
   const created=await ontologyApi.createType(wizardTypeRequest(w,raw,groupId));
   await ensureTypes(new AbortController().signal);
   // Basic actions (step 4): the type already exists; the server refuses is named after and can be created later in Actions.
   const failed=[];
   if(w.gen){for(const body of starterActions(real.realState.types.find(x=>x.id===created.id)||created)){try{await actionsApi.create(body);}catch(error){failed.push(`${body.displayName}: ${describe(error)}`);}}await loadDefinitions(new AbortController().signal);}
   if(O().wizard===w&&wizardActive()){location.hash='#/ontology?view=type&t='+encodeURIComponent(created.id);toast(failed.length?tr('ontology.wizardActionsFailed',{type:created.id,failed:failed.join('; ')}):phrase`Object type ${created.id} created`,failed.length>0);}
  }catch(error){if(O().wizard===w)w.error=error.details?.some(d=>d.field==='groups')?tr('ontology.groupRefused'):describe(error);}
  if(O().wizard===w)w.saving=false;if(active('ontology'))render();
 },
};
const searchTypes=(()=>{let timer;return q=>{clearTimeout(timer);q=q.trim();if(!q){real.realState.search=null;return;}timer=setTimeout(async()=>{try{const ids=new Set(),signal=new AbortController().signal;let cursor;for(let n=0;n<5;n++){const page=await ontologyApi.types({q,cursor,signal});page.items.forEach(i=>ids.add(i.id));cursor=page.nextCursor;if(!cursor)break;}real.realState.search={q,ids};render();}catch(error){toast(describe(error),true);}},250);};})();
// Form submits: the property editor is a <form data-submit> and goes through the submit handlers, after the prototype ones.
export const OTS={dxPropSave:form=>OTA.dxPropSave(form)};
// Aba Capabilities: "User edits" and "Actions" are a new version of the type (If-Match: the read version), like the other metadata.
let capSaving=false;
async function saveCapability(el){
 const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t),key=el.dataset.key,flag={edits:'editsEnabled',actions:'actionsEnabled',search:'searchEnabled',views:'objectViewsEnabled',series:'timeSeriesEnabled',geo:'geoEnabled'}[key];
 if(!x||!flag||capSaving){render();return;}
 const label=T.ont.capx.list.find(([k])=>k===key)?.[1]||key,on=el.checked;
 const body=versionRequest(x.raw,{...metaOf(x.raw),[flag]:on});
 if(!body){toast(tr('ontology.capDerived'),true);render();return;}
 capSaving=true;el.disabled=true;
 try{const saved=await ontologyApi.createVersion(x.id,body,x.version);real.setRealTypes(real.realState.types.map(t=>t.id===x.id?{...saved,objectCount:t.objectCount}:t));toast(tr(on?'ontology.capOn':'ontology.capOff',{capability:label,type:x.displayName||x.id}));}
 catch(error){
  if(error.code==='revision_conflict'||error.status===412||error.status===409){await ensureTypes(new AbortController().signal).catch(()=>{});toast(tr('ontology.capConflict'),true);}
  else toast(describe(error),true);
 }
 finally{capSaving=false;render();}
}
// DAT-248 (ONT-15): map latitude or longitude. Only publish the version when the two are chosen and are different (no choice, the map guesses by name).
const geoDraft={};
async function saveGeoProperty(el){
 const x=real.realState.types.find(t=>t.id===(S.ui.params||{}).t);if(!x||capSaving)return;
 const draft=geoDraft[x.id]={...(x.raw.geoProperties||{}),...geoDraft[x.id],[el.dataset.axis]:el.value};
 if(!draft.latitude||!draft.longitude)return;
 if(draft.latitude===draft.longitude){toast(tr('ontology.geoSame'),true);return;}
 const body=versionRequest(x.raw,{...metaOf(x.raw),geoProperties:{latitude:draft.latitude,longitude:draft.longitude}});if(!body){toast(tr('ontology.capDerived'),true);return;}
 capSaving=true;
 try{const saved=await ontologyApi.createVersion(x.id,body,x.version);delete geoDraft[x.id];real.setRealTypes(real.realState.types.map(t=>t.id===x.id?{...saved,objectCount:t.objectCount}:t));toast(tr('ontology.geoSaved'));}
 catch(error){if(error.code==='revision_conflict'||error.status===412||error.status===409){await ensureTypes(new AbortController().signal).catch(()=>{});toast(tr('ontology.capConflict'),true);}else toast(describe(error),true);}
 finally{capSaving=false;render();}
}
export const OTI={
 otCapToggle(el){return saveCapability(el);},
 otGeoProp(el){return saveGeoProperty(el);},
 dxWizName(el){const w=O().wizard;w.name=el.value;if(!w.apiNameTouched)w.apiName=suggestTypeApiName(el.value);render();},
 dxWizApiName(el){const w=O().wizard;w.apiName=el.value;w.apiNameTouched=true;render();},
 dxOntQuery(el){O().q=el.value;searchTypes(el.value);render();},
 dxWizGroup(el){O().wizard.group=el.value;render();},
 dxWizNewGroup(el){O().wizard.newGroup=el.value;render();},
 dxWizTable(el){setUrlParams('ontology',{table:el.value});return chooseTable(el.value);},
 // Step Properties: include or leave out a column (the key and the title always stay) and its display name.
 dxWizInclude(el){const w=O().wizard;w.include={...w.include,[el.dataset.col]:el.checked};render();},
 dxWizPropName(el){const w=O().wizard;w.names={...w.names,[el.dataset.col]:el.value};},
};
