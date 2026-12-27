// Metric view editor (Catalog › Create › Metric view): reads and records by server (/v1/metric-views, DAT-248 R6A).
// The draft is only in the screen memory until Save; Save records YAML and publishes, such as the reference Save.
// Nothing goes to the browser storage. The reason for each server refusal appears on the screen.
import {metricFilterParts,metricFilteredExpression,metricFilterPredicate} from '../services/metric-measure-filter.js';
import {metricBuilderExisting} from '../services/metric-builder-existing.js';
import {metricLodAggregates,metricLodFields} from '../services/metric-lod.js';
import {metricWindowDraft,metricWindowValue} from '../services/metric-window.js';
import {metricFormatKey,metricValueFamily,metricNumericFormats,metricDateFormats} from '../services/metric-display-format.js';
import {metricBuilderFields,metricBuilderColumns,metricBuilderExpression} from '../services/metric-measure-builder.js';
import {S} from '../core/store.js';
import {metricViews,inspectMetricYaml,editMetricYaml,newMetricViewId,METRIC_VIEW_NAME} from '../services/metric-views.js';
import {catalogApi} from '../services/catalog-api.js';
import {mountEditor,synchronizeResourceModels,disposeResourceEditors} from '../ui/code-editor.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus,focusKey} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {activityApi} from '../services/activity-api.js';
import {loadPermsTab} from './permissions.js';
import {sessionCompute} from '../services/session-compute.js';

let request=null,reuse=null,previewRequest=null;
const copy=v=>structuredClone(v),active=()=>S.ui.route==='catalog'&&isMetricViewRoute(S.ui.params);
const editorKey=u=>'metric:'+(u.id||u.metricId||'new');
export const isMetricViewRoute=(p={})=>p.create==='Metric view'||typeof p.metric==='string'&&!!p.metric;
export const metricViewState=()=>S.ui.metricView||={status:'idle',mode:'ui',panel:'overview'};

// Create metric view dialogue: name and location (catalogue and server schema). Create leads to editor; nothing is recorded before Save.
export function openMetricViewCreate(opener,extra={}){openOverlay('metricViewCreate',opener);Object.assign(S.ui.overlay,{draft:{name:'',catalog:'',schema:''},list:null,query:'',error:null,namespaces:{catalogs:[],schemas:{}},...extra});renderOverlay();loadCatalogs(S.ui.overlay);}
async function loadCatalogs(o){try{const rows=await catalogApi.listCatalogs();if(S.ui.overlay!==o)return;o.namespaces.catalogs=rows.map(row=>row.name).filter(Boolean).sort((a,b)=>a.localeCompare(b));}catch(error){if(S.ui.overlay===o)o.error=error.message;}if(S.ui.overlay===o){renderOverlay();placeMvcPopup();}}
async function loadSchemas(o,catalog){if(!catalog||o.namespaces.schemas[catalog])return;try{const rows=await catalogApi.listSchemas(catalog);if(S.ui.overlay!==o)return;o.namespaces.schemas[catalog]=rows.map(row=>row.name).filter(Boolean).sort((a,b)=>a.localeCompare(b));}catch(error){if(S.ui.overlay===o)o.error=error.message;}if(S.ui.overlay===o){renderOverlay();placeMvcPopup();}}
export function startMetricViewCreate(opener,extra={}){if(S.ui.route==='home'){openMetricViewCreate(opener,extra);return;}const nav=S.ui.mobileNav;window.addEventListener('hashchange',()=>{S.ui.mobileNav=nav;openMetricViewCreate(opener,extra);},{once:true});location.hash='#/home';}
function placeMvcPopup(){const popup=document.querySelector('.mvc-popup');if(!popup)return;const wrap=popup.closest('.mvc-combo-wrap'),r=wrap.getBoundingClientRect();popup.style.left=r.left+'px';popup.style.top=(r.bottom+4)+'px';popup.style.width=r.width+'px';}

function paint(){if(active())render();}
function inspect(u){try{u.definition=inspectMetricYaml(u.draft.yaml);u.yamlError=null;try{metricViews.validate(u.draft.yaml);}catch(error){u.yamlError=error.message;}}catch(error){u.definition=null;u.yamlError=error.message;}const rows=u.selected?.kind==='measures'?u.definition?.measures:u.definition?.fields||u.definition?.dimensions;if(!Array.isArray(rows)||!rows[u.selected?.index])u.selected={kind:'measures',index:0};const fieldNames=new Set(metricLodFields(u.definition).map(field=>field.value));u.groupBy=(u.groupBy||[]).filter(name=>fieldNames.has(name));}
function invalidatePreview(u){if(previewRequest?.u===u){previewRequest.controller.abort();previewRequest=null;}const had=!!u.preview;u.preview=null;return had;}
function adopt(u,r){invalidatePreview(u);Object.assign(u,{id:r.id,isNew:false,metricId:r.id,resource:r,draft:copy(r.config),baseline:r.revision,etag:r.etag,dirty:false,builder:null,filter:null,lod:null,format:null,window:null,windowRequest:null,groupBy:[],groupByOpen:false,groupByQuery:'',expressionModes:{},parameterValues:Object.create(null),conflict:false,error:null,status:'ready'});inspect(u);}
function mark(u){if(u.window&&u.window.expectedYaml!==u.draft.yaml)u.window=null;if(u.format&&u.format.expectedYaml!==u.draft.yaml)u.format=null;if(u.lod&&u.lod.expectedYaml!==u.draft.yaml)u.lod=null;if(u.filter&&u.filter.expectedYaml!==u.draft.yaml)u.filter=null;if(u.builder&&u.builder.expectedYaml!==u.draft.yaml)u.builder=null;u.parameterValues=Object.create(null);const had=invalidatePreview(u),hadSelection=Object.values(u.checked||{}).some(rows=>rows.length);u.checked={};u.dirty=u.isNew||JSON.stringify(u.draft)!==JSON.stringify(u.resource?.config);u.validation=null;inspect(u);if(had||hadSelection)paint();const button=document.querySelector('[data-a="mvPreview"]');if(button)button.disabled=!!u.yamlError||!u.resource?.canEdit||u.conflict||!!u.busy;const saveButton=document.querySelector('[data-a="mvSave"]');if(saveButton)saveButton.disabled=!u.dirty||!u.resource?.canEdit||u.conflict||!!u.busy;}
function assertEdit(u){if(!u.draft||u.busy||u.resource?.deletedAt)throw Error(t('metricView.openWritable'));if(u.conflict||!u.resource?.canEdit)throw Error(t('metricView.readOnly'));}
// Sidelist: the person's metric views and the ones she put in the trash (the path to Restore). List failure does not hide the editor.
async function loadSaved(u,signal){try{const [live,trash]=await Promise.all([metricViews.list({signal}),metricViews.list({trash:true,signal})]);if(S.ui.metricView!==u)return;u.savedViews=[...live,...trash].map(({id,name,fullName,deletedAt})=>({id,name,fullName,deletedAt}));paint();}catch{}}
function handle(fn){const u=metricViewState();try{const value=fn(u);value?.catch?.(error=>{u.error=error.message;if(u.dialog)u.dialog.error=error.message;u.busy=false;paint();});return value;}catch(error){u.error=error.message;if(u.dialog)u.dialog.error=error.message;paint();}}
function openDialog(u,dialog){u.dialogOpener=focusKey(document.activeElement);u.dialog=dialog;paint();focus('[data-modal-root] input:not([disabled]), [data-modal-root] button:not([disabled])');}
function closeDialog(u){const opener=u.dialogOpener;u.dialog=null;paint();focus(opener);}
async function detailsLocations(u,d,{catalogs=false}={}){d.loading=true;paint();try{if(catalogs)d.catalogs=(await catalogApi.listCatalogs()).map(row=>row.name);const selected=d.draft.catalog;const rows=selected?await catalogApi.listSchemas(selected):[];if(d.draft.catalog===selected)d.schemas=rows.map(row=>row.name);}catch(error){if(u.dialog===d)d.error=error.message;}finally{d.loading=false;if(S.ui.metricView===u&&u.dialog===d)paint();}}
async function joinLocations(u,d,{catalogs=false}={}){
 const generation=d.generation=(d.generation||0)+1;d.loading=true;d.error=null;paint();
 try{const catalog=d.draft.catalog,schema=d.draft.schema;
 const [cs,ss,ts]=await Promise.all([catalogs?catalogApi.listCatalogs():Promise.resolve(null),catalog?catalogApi.listSchemas(catalog):Promise.resolve([]),catalog&&schema?catalogApi.listTables(catalog,schema):Promise.resolve([])]);
 if(S.ui.metricView!==u||u.dialog!==d||d.generation!==generation)return;
 if(cs)d.catalogs=cs.map(row=>row.name);d.schemas=ss.map(row=>row.name);d.tables=ts.map(row=>row.name);
 }catch(error){if(S.ui.metricView===u&&u.dialog===d&&d.generation===generation)d.error=error.message;}
 finally{if(S.ui.metricView===u&&u.dialog===d&&d.generation===generation){d.loading=false;paint();}}
}
// Popup does not reuse columns of another definition or delayed responses from Catalog.
async function builderColumns(u,b,key='builder'){
 b.loading=true;paint();
 try{const sources=[{name:'source',source:u.definition.source},...(u.definition.joins||[])],rows=await Promise.all(sources.map(async row=>{const parts=typeof row.source==='string'?row.source.split('.'):[];if(parts.length!==3)return [];return metricBuilderColumns(row.name,await catalogApi.completionColumns(...parts));}));
 if(S.ui.metricView!==u||u[key]!==b||u.draft.yaml!==b.expectedYaml)return;b.choices.push(...rows.flat());
 }catch(error){if(S.ui.metricView===u&&u[key]===b)b.error=error.message;}
 finally{if(S.ui.metricView===u&&u[key]===b){if(key==='builder'&&!b.touched&&u.draft.yaml===b.expectedYaml){const existing=metricBuilderExisting(u.definition.measures[b.index]?.expr||'',b.choices);if(existing)Object.assign(b,existing);}b.loading=false;paint();}}
}
function applyBuilder(u,b){
 assertEdit(u);if(!b||u.draft.yaml!==b.expectedYaml)throw Error(t('metricView.definitionChanged'));const choice=b.choices.find(row=>row.id===b.field);if(!choice)return;if(b.calculation==='percentile'&&(b.percentile.trim()===''||!Number.isFinite(Number(b.percentile))||Number(b.percentile)<0||Number(b.percentile)>1)){b.error=b.percentile.trim()===''?null:t('metricView.invalidPercentile');paint();return;}b.error=null;const weight=b.choices.find(row=>row.id===b.weight&&row.scope==='source');if(b.calculation==='weightedMean'&&!weight){paint();return;}
 u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'measures',index:b.index,key:'expr',value:(()=>{const parts=metricFilterParts(u.definition.measures[b.index].expr),expression=metricBuilderExpression(choice,b.calculation,{percentile:b.percentile,weight,predicate:parts?.predicate});return parts?.predicate&&!['weightedMean','rank','percentRank'].includes(b.calculation)?metricFilteredExpression(metricFilterParts(expression),parts.predicate):expression;})()});b.expectedYaml=u.draft.yaml;if(['sumIf','countIf','rank','percentRank'].includes(b.calculation)){u.expressionModes||={};u.expressionModes[b.index]='custom';u.builder=null;}mark(u);paint();
}
function applyFilter(u,f){
 assertEdit(u);if(!f||f.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));
 if(f.mode==='builder'){const choice=f.choices.find(row=>row.id===f.field&&row.scope===f.scope);if(!choice||!f.operator||!f.valueSet&&!['isNull','isNotNull'].includes(f.operator)){paint();return;}f.predicate=metricFilterPredicate(choice,f.operator,f.value);}
 u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'measures',index:f.index,key:'expr',value:metricFilteredExpression(f.parts,f.predicate)});f.expectedYaml=u.draft.yaml;mark(u);paint();
}
export function cancelMetricView(){request?.abort();request=null;if(previewRequest){previewRequest.controller.abort();previewRequest=null;}}
// Maintained for boot: no draft saved out of screen memory.
export function flushMetricViewDrafts(){}

export async function loadMetricView({force=false}={}){
 cancelMetricView();
 const ctl=request=new AbortController(),p=S.ui.params,id=p.metric||'',current=S.ui.metricView;
 // After Save the screen already has the server version; the address change does not search again.
 if(!force&&reuse&&reuse===id&&current?.id===id&&current.status==='ready'){reuse=null;paint();return;}
 reuse=null;
 const source=typeof p.source==='string'?p.source:'';
 const u={id,isNew:!id,metricId:id||newMetricViewId(),mode:'ui',panel:'overview',status:'loading',dirty:false,baseline:null,selected:{kind:'measures',index:0},savedViews:[]};
 if(current&&current!==u)disposeResourceEditors(editorKey(current));
 S.ui.metricView=u;paint();
 try{
  if(id)adopt(u,await metricViews.get(id,{signal:ctl.signal}));
  else{
   // the reference product: the editor opens with columns of the Fields source table and a COUNT(*) measure.
   const parts=source.split('.');let columns=[];
   if(parts.length===3&&parts.every(Boolean))columns=await catalogApi.completionColumns(parts[0],parts[1],parts[2],ctl.signal).catch(error=>{if(error?.name==='AbortError')throw error;u.notice=t('metricView.sourceColumnsUnavailable');return [];});
   u.draft={name:typeof p.name==='string'?p.name:'',catalog:typeof p.catalog==='string'?p.catalog:'',schema:typeof p.schema==='string'?p.schema:'',yaml:metricViews.defaults(source,columns)};
   u.resource={canEdit:true,canRestore:false};u.dirty=true;inspect(u);
  }
  if(request!==ctl||!active())return;
  u.status='ready';
  if(id&&!u.resource?.deletedAt){u.favoriteLoading=true;activityApi.record('metric_view',id);activityApi.favoriteKeys(ctl.signal).then(keys=>{if(S.ui.metricView===u){u.favorite=keys.has('metric_view:'+id);u.favoriteLoading=false;paint();}},()=>{if(S.ui.metricView===u&&!ctl.signal.aborted){u.favoriteLoading=false;u.favoriteUnavailable=true;u.notice=t('metricView.favoritesUnavailable');paint();}});}
  loadSaved(u,ctl.signal);
  sessionCompute.refresh({signal:ctl.signal}).then(pools=>{if(S.ui.metricView!==u||ctl.signal.aborted)return;u.computePools=pools;u.computePoolId=sessionCompute.poolId()||'';paint();},error=>{if(S.ui.metricView===u&&!ctl.signal.aborted){u.computeError=error.message;paint();}});
  if(u.isNew&&!p.name)openMetricViewCreate(document.body,source?{source}:{});
 }catch(error){if(request!==ctl||ctl.signal.aborted)return;Object.assign(u,{status:'error',error:error.message,draft:null,resource:null,definition:null});}
 if(request===ctl)paint();
}
async function save(u){
 const address=location.hash;
 assertEdit(u);
 invalidatePreview(u);
 if(!METRIC_VIEW_NAME.test(String(u.draft.name||'').trim()))throw Error(t('metricView.nameRule'));
 u.busy=true;u.error=null;u.notice=null;paint();
 try{
  const oldKey=editorKey(u),r=u.isNew?await metricViews.create(u.draft,{metricId:u.metricId}):await metricViews.save(u.id,{value:u.draft,etag:u.etag});
  activityApi.record('metric_view',r.id);
  if(S.ui.metricView!==u||!active()||location.hash!==address)return;
  disposeResourceEditors(oldKey);adopt(u,r);u.dialog=null;
  u.notice=r.publishError?t('metricView.savedNotPublished',{reason:r.publishError}):t('metricView.saved');
  const href='#/catalog?metric='+encodeURIComponent(r.id);
  if(location.hash!==href){reuse=r.id;location.hash=href;}
 }catch(error){
  // Old revision (another tab or saved person): the screen asks Reload; the rest shows the reason for the server.
  if((error.status===409||error.status===412)&&error.code==='revision_conflict'&&!error.details?.some?.(d=>d.field==='name'))u.conflict=true;
  throw error;
 }finally{u.busy=false;if(S.ui.metricView===u)paint();}
}
async function lifecycle(u,kind){
 const address=location.hash;
 if(u.isNew||u.dirty||u.conflict)throw Error(t('metricView.saveOrReloadFirst'));
 invalidatePreview(u);
 u.busy=true;paint();
 try{
  const r=kind==='restore'?await metricViews.restore(u.id,{etag:u.etag}):await metricViews.remove(u.id,{etag:u.etag});
  if(S.ui.metricView!==u||!active()||location.hash!==address)return;
  adopt(u,r);u.dialog=null;u.notice=kind==='restore'?t('metricView.restored'):t('metricView.trashed');
  const href='#/catalog?metric='+encodeURIComponent(u.id)+(r.deletedAt?'&trash=1':'');
  if(location.hash!==href){reuse=u.id;location.hash=href;}
  loadSaved(u);
 }finally{u.busy=false;if(S.ui.metricView===u)paint();}
}
async function preview(u){
 assertEdit(u);metricViews.validate(u.draft.yaml);invalidatePreview(u);
 const controller=new AbortController(),job=previewRequest={u,controller},address=location.hash,p=u.preview={busy:true};
 const current=()=>S.ui.metricView===u&&u.preview===p&&active()&&location.hash===address;
 u.panel='overview';u.mode='ui';paint();
 try{
  p.receipt=await metricViews.startPreview({metricId:u.metricId,yaml:u.draft.yaml,etag:u.isNew?undefined:u.etag,computePoolId:u.computePoolId,parameters:u.parameterValues,groupBy:u.groupBy||[]});
  if(controller.signal.aborted||!current()){controller.abort();return;}
  const result=await metricViews.waitPreview(p.receipt,{signal:controller.signal,onRun:run=>{if(current()){p.state=run.state;paint();}}});
  if(controller.signal.aborted||!current()){controller.abort();return;}p.result=result;u.formatResultTypes={key:metricFormatKey(u.definition),columns:result.schema.columns};
 }catch(error){
  if(current()){
   if(controller.signal.aborted)p.stopped=true;
   else{p.error=error.message;if([409,412].includes(error.status)&&error.code==='revision_conflict')u.conflict=true;}
  }
 }finally{
  // Also cancels after timeout/erro reading; never leaves orphaned work on exit or edit.
  if(p.receipt&&!p.result)try{await metricViews.cancelPreview(p.receipt);}catch(error){if(current())p.error=error.message;}
  p.busy=false;if(controller.signal.aborted)p.stopped=true;
  if(previewRequest===job)previewRequest=null;if(current())paint();
 }
}
function applyLod(u){
 assertEdit(u);const l=u.lod;if(!l||l.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));
 const names=new Set(metricLodFields(u.definition).map(field=>field.value));
 if(!l.include.length||l.include.some(name=>!names.has(name))||!metricLodAggregates.some(([value])=>value===l.outer)){l.error=t('metricView.lodInvalid');paint();return;}
 u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'partition',index:l.index,value:{include:[...l.include],outer_aggregate:l.outer}});l.expectedYaml=u.draft.yaml;l.error=null;mark(u);paint();
}
function loadFormatColumns(u){
 const sources=[{name:'source',source:u.definition?.source},...(Array.isArray(u.definition?.joins)?u.definition.joins:[])],key=JSON.stringify(sources);
 if(u.formatColumnsKey===key)return Promise.resolve();if(u.formatColumnsLoading===key&&u.formatColumnsTask)return u.formatColumnsTask;u.formatColumnsLoading=key;u.formatTypesError=null;u.formatColumns=[];
 const task=(async()=>{
  try{const rows=await Promise.all(sources.map(async source=>{const parts=typeof source.source==='string'?source.source.split('.'):[];if(parts.length!==3)return [];return (await catalogApi.completionColumns(...parts)).map(column=>({...column,alias:source.name}));}));if(S.ui.metricView!==u||u.formatColumnsTask!==task||u.formatColumnsLoading!==key||key!==JSON.stringify([{name:'source',source:u.definition?.source},...(Array.isArray(u.definition?.joins)?u.definition.joins:[])]))return;u.formatColumns=rows.flat();u.formatColumnsKey=key;}
  catch(error){if(S.ui.metricView===u&&u.formatColumnsTask===task&&u.formatColumnsLoading===key)u.formatTypesError=error.message;}
  finally{if(S.ui.metricView===u&&u.formatColumnsTask===task&&u.formatColumnsLoading===key){u.formatColumnsLoading=null;u.formatColumnsTask=null;paint();}}
 })();u.formatColumnsTask=task;return task;
}
function applyWindow(u){
 assertEdit(u);const w=u.window;if(!w||w.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));
 try{
  const measure=u.definition?.measures?.[w.index],rows=measure?.window??[];if(!measure||!Array.isArray(rows))throw Error(t('metricWindow.invalid'));
  const value=metricWindowValue(u.definition,w.draft,u.formatColumns||[],rows[w.slot]),proposed=rows.map(row=>copy(row));proposed[w.slot]=value;
  u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'window',index:w.index,slot:w.slot,value});w.expectedYaml=u.draft.yaml;w.error=null;u.groupBy=[value.order];u.groupByOpen=false;mark(u);paint();
 }catch(error){w.error=error.message;paint();}
}
function applyFormat(u){
 assertEdit(u);const f=u.format;if(!f||f.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));const value=copy(f.draft);value.type||=f.family==='date'?'date':'number';
 if(f.family==='date'){if(!['date','date_time'].includes(value.type))value.type='date';value.date_format||='year_month_day';}
 else{if(!metricNumericFormats.includes(value.type))throw Error(t('metricFormat.invalid'));value.decimal_places||={type:'all'};if(value.decimal_places.type!=='all'){const places=Number(f.places);if(f.places.trim()===''||!Number.isInteger(places)||places<0||places>10){f.error=t('metricFormat.invalidPlaces');paint();return;}value.decimal_places.places=places;}value.hide_group_separator??=false;}
 const parameters=u.parameterValues;u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'format',key:f.kind,index:f.index,value});f.draft=value;f.expectedYaml=u.draft.yaml;f.error=null;mark(u);u.parameterValues=parameters;paint();
}
export const MV={
 mvWindow(el){return handle(async u=>{
  assertEdit(u);const index=Number(el.dataset.index),rows=u.definition?.measures?.[index]?.window??[],slot=el.dataset.slot===undefined?rows.length:Number(el.dataset.slot);
  if(!Array.isArray(rows)||!Number.isInteger(slot)||slot<0||slot>rows.length||!u.definition?.measures?.[index])throw Error(t('metricView.definitionChanged'));
  if(u.window?.index===index&&u.window.slot===slot){u.window=null;paint();return;}
  const selected=u.selected,token=u.windowRequest={index,slot,yaml:u.draft.yaml},address=location.hash;u.window=null;paint();await loadFormatColumns(u);
  if(S.ui.metricView!==u||u.windowRequest!==token||u.selected!==selected||u.draft.yaml!==token.yaml||location.hash!==address||!active()){if(u.windowRequest===token){u.windowRequest=null;if(S.ui.metricView===u)paint();}return;}u.windowRequest=null;
  const current=u.definition?.measures?.[index],fields=metricLodFields(u.definition),used=new Set(rows.map(row=>row?.order)),field=fields.find(field=>!used.has(field.value));
  if(current?.partition||String(u.definition?.version)!=='1.1'||slot===rows.length&&(!field||rows.length>=8||(u.definition?.measures||[]).filter(row=>row?.window).length>=8&&!rows.length))throw Error(t('metricWindow.unavailable'));
  const draft=slot<rows.length?metricWindowDraft(rows[slot]):{order:field.value,type:'trailing',amount:'7',unit:'day',inclusion:'exclusive',semiadditive:'last',offset:'',offsetUnit:'year'};
  if(!draft)throw Error(t('metricWindow.editYaml'));u.window=null;u.windowRequest=null;u.format=null;u.lod=null;u.filter=null;u.builder=null;u.window={index,slot,expectedYaml:u.draft.yaml,draft};if(slot===rows.length)applyWindow(u);else paint();
 });},
 mvCloseWindow(){const u=metricViewState();u.window=null;u.windowRequest=null;paint();},
 mvRemoveWindow(el){return handle(u=>{assertEdit(u);u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'window',index:Number(el.dataset.index),slot:Number(el.dataset.slot),op:'delete'});u.window=null;u.windowRequest=null;mark(u);paint();});},
 mvParameter(el){return handle(u=>{assertEdit(u);const index=el.dataset.index===undefined?undefined:Number(el.dataset.index),row=index===undefined?{}:u.definition?.parameters?.[index];if(!row)throw Error(t('metricView.definitionChanged'));u.error=null;openDialog(u,{kind:'parameter',index,expectedYaml:u.draft.yaml,draft:{name:row.name||'',data_type:row.data_type||'double',hasDefault:Object.hasOwn(row,'default'),nullDefault:row.default===null,defaultValue:row.default===null?'null':String(row.default??'')}});});},
 mvResetParameter(el){return handle(u=>{assertEdit(u);const row=u.definition?.parameters?.[Number(el.dataset.index)];if(!row)return;if(u.parameterValues)delete u.parameterValues[row.name];invalidatePreview(u);paint();});},
 mvDeleteParameter(el){return handle(u=>{assertEdit(u);const index=Number(el.dataset.index);if(!u.definition?.parameters?.[index])return;openDialog(u,{kind:'deleteParameter',index,expectedYaml:u.draft.yaml});});},
 mvJoin(el){return handle(u=>{assertEdit(u);const index=el.dataset.index===undefined?undefined:Number(el.dataset.index),row=index===undefined?null:u.definition?.joins?.[index];if(index!==undefined&&!row)throw Error(t('metricView.definitionChanged'));const parts=typeof row?.source==='string'?row.source.split('.'):[];const name=typeof row?.name==='string'?row.name:'';const d={kind:'join',index,expectedYaml:u.draft.yaml,draft:{catalog:parts[0]||u.draft.catalog,schema:parts[1]||u.draft.schema,table:parts[2]||'',name,on:typeof row?.on==='string'?row.on:Array.isArray(row?.using)?row.using.map(column=>'source."'+String(column).replaceAll('"','""')+'" = "'+name.replaceAll('"','""')+'"."'+String(column).replaceAll('"','""')+'"').join(' AND '):''},catalogs:[],schemas:[],tables:[]};if(Array.isArray(row?.using)){d.originalUsing=copy(row.using);d.generatedOn=d.draft.on;}openDialog(u,d);void joinLocations(u,d,{catalogs:true});});},
 mvDeleteJoin(el){return handle(u=>{assertEdit(u);const index=Number(el.dataset.index);if(!Number.isInteger(index)||!u.definition?.joins?.[index])return;openDialog(u,{kind:'deleteJoin',index,expectedYaml:u.draft.yaml});});},
 mvFormat(el){return handle(u=>{assertEdit(u);const kind=el.dataset.kind,index=Number(el.dataset.index),rows=kind==='fields'?u.definition?.fields||u.definition?.dimensions:u.definition?.measures,value=rows?.[index],family=metricValueFamily(u.definition,kind,index,u.formatColumns||[],u.formatResultTypes);if(!value||String(u.definition?.version)!=='1.1'||!['number','date'].includes(family))return;if(u.format?.kind===kind&&u.format.index===index){u.format=null;paint();return;}u.window=null;u.windowRequest=null;u.builder=null;u.filter=null;u.lod=null;u.format={kind,index,family,expectedYaml:u.draft.yaml,draft:value.format&&typeof value.format==='object'&&!Array.isArray(value.format)?copy(value.format):{},places:String(value.format?.decimal_places?.places??2)};paint();});},
 mvCloseFormat(){metricViewState().format=null;paint();},
 mvFormatType(el){return handle(u=>{const f=u.format;if(!f||f.family!=='number'||!metricNumericFormats.includes(el.dataset.value))return;f.draft.type=el.dataset.value;if(f.draft.type==='currency')f.draft.currency_code||='USD';else delete f.draft.currency_code;if(['number','currency'].includes(f.draft.type))f.draft.abbreviation??='none';else delete f.draft.abbreviation;applyFormat(u);});},
 mvFormatAbbreviation(el){return handle(u=>{if(!u.format||!['none','compact','scientific'].includes(el.dataset.value))return;u.format.draft.abbreviation=el.dataset.value;applyFormat(u);});},
 mvFormatPrecision(el){return handle(u=>{if(!u.format||!['all','max','exact'].includes(el.dataset.value))return;u.format.draft.decimal_places={type:el.dataset.value,...(el.dataset.value==='all'?{}:{places:Number(u.format.places)})};applyFormat(u);});},
 mvFormatDate(el){return handle(u=>{if(!u.format||!metricDateFormats.includes(el.dataset.value))return;u.format.draft.date_format=el.dataset.value;applyFormat(u);});},
 mvLod(el){return handle(u=>{assertEdit(u);const index=Number(el.dataset.index),measure=u.definition?.measures?.[index],fields=metricLodFields(u.definition);if(!measure)return;if(u.lod?.index===index){u.lod=null;paint();return;}u.window=null;u.windowRequest=null;u.format=null;u.filter=null;u.builder=null;u.lod={index,expectedYaml:u.draft.yaml,include:Array.isArray(measure.partition?.include)?[...measure.partition.include]:fields.slice(0,1).map(field=>field.value),outer:measure.partition?.outer_aggregate||'AVG',includeOpen:false,query:''};if(!measure.partition)applyLod(u);else paint();});},
 mvCloseLod(){metricViewState().lod=null;paint();},
 mvRemoveLod(el){return handle(u=>{assertEdit(u);u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'partition',index:Number(el.dataset.index),op:'delete'});u.lod=null;mark(u);paint();});},
 mvLodIncludeOpen(){return handle(u=>{if(!u.lod)return;u.lod.includeOpen=!u.lod.includeOpen;paint();});},
 mvLodIncludeClear(){return handle(u=>{if(!u.lod)return;u.lod.include=[];applyLod(u);});},
 mvLodInclude(el){return handle(u=>{if(!u.lod||!metricLodFields(u.definition).some(field=>field.value===el.dataset.value))return;const selected=new Set(u.lod.include);if(selected.has(el.dataset.value))selected.delete(el.dataset.value);else selected.add(el.dataset.value);u.lod.include=[...selected];applyLod(u);});},
 mvGroupByOpen(){return handle(u=>{u.groupByOpen=!u.groupByOpen;paint();});},
 mvGroupByClear(){return handle(u=>{assertEdit(u);u.groupBy=[];invalidatePreview(u);paint();});},
 mvGroupBy(el){return handle(u=>{assertEdit(u);if(!metricLodFields(u.definition).some(field=>field.value===el.dataset.value))return;const same=u.groupBy?.length===1&&u.groupBy[0]===el.dataset.value;u.groupBy=[el.dataset.value];u.groupByOpen=false;if(!same)invalidatePreview(u);paint();});},
 mvDetails(){return handle(u=>{if(!u.draft)return;const d={kind:'details',draft:{name:u.draft.name,catalog:u.draft.catalog,schema:u.draft.schema,comment:u.definition?.comment||''},catalogs:[],schemas:[]};openDialog(u,d);void detailsLocations(u,d,{catalogs:true});});},
 mvFilter(el){return handle(u=>{assertEdit(u);const index=Number(el.dataset.index),parts=metricFilterParts(u.definition?.measures?.[index]?.expr);if(!parts)throw Error(t('metricView.filterCustomOnly'));u.window=null;u.windowRequest=null;u.format=null;u.lod=null;u.builder=null;const f=u.filter={index,parts,expectedYaml:u.draft.yaml,mode:parts.predicate?'custom':'builder',predicate:parts.predicate||'',scope:'fields',field:'',operator:'',value:'',valueSet:false,choices:metricBuilderFields(u.definition)};paint();void builderColumns(u,f,'filter');});},
 mvCloseFilter(){metricViewState().filter=null;paint();},
 mvFilterMode(el){return handle(u=>{assertEdit(u);if(!u.filter)return;u.filter.mode=el.dataset.value==='builder'?'builder':'custom';paint();});},
 mvFilterScope(el){return handle(u=>{assertEdit(u);if(!u.filter)return;u.filter.scope=el.dataset.value==='sourceColumns'?'source':'fields';u.filter.field='';paint();});},
 mvRemoveFilter(el){return handle(u=>{assertEdit(u);const index=Number(el.dataset.index),parts=metricFilterParts(u.definition?.measures?.[index]?.expr);if(!parts)return;u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'measures',index,key:'expr',value:metricFilteredExpression(parts,'')});u.filter=null;mark(u);paint();});},
 mvExpressionMode(el){return handle(u=>{assertEdit(u);u.format=null;const index=Number(el.dataset.index);if(!u.definition?.measures?.[index])return;u.expressionModes||={};u.expressionModes[index]=el.dataset.value==='builder'?'builder':'custom';u.builder=null;u.filter=null;paint();});},
 mvBuilder(el){return handle(u=>{assertEdit(u);const index=Number(el.dataset.index);if(!u.definition?.measures?.[index])return;if(u.builder?.index===index){u.builder=null;paint();return;}u.window=null;u.windowRequest=null;u.format=null;u.lod=null;u.filter=null;const b=u.builder={index,expectedYaml:u.draft.yaml,scope:'fields',field:'',calculation:'sum',percentile:'',weight:'',touched:false,choices:metricBuilderFields(u.definition)};paint();void builderColumns(u,b);});},
 mvCloseBuilder(){metricViewState().builder=null;paint();},
 mvBuilderScope(el){return handle(u=>{assertEdit(u);if(!u.builder||!['fields','source'].includes(el.dataset.value)||u.builder.scope===el.dataset.value)return;u.builder.touched=true;u.builder.scope=el.dataset.value;u.builder.field='';paint();});},
 mvCloseItem(){const u=metricViewState();u.window=null;u.windowRequest=null;u.format=null;u.lod=null;u.filter=null;u.builder=null;u.itemOpen=false;paint();},
 mvDuplicate(el){return handle(u=>{assertEdit(u);const kind=el.dataset.kind;u.draft.yaml=editMetricYaml(u.draft.yaml,{kind,index:Number(el.dataset.index),op:'duplicate'});mark(u);const rows=kind==='fields'?u.definition.fields||u.definition.dimensions:u.definition.measures;u.selected={kind,index:rows.length-1};u.itemOpen=true;u.checked={};u.panel=kind;u.mode='ui';paint();void loadFormatColumns(u);});},
 mvDeleteSelected(el){return handle(u=>{assertEdit(u);const kind=el.dataset.kind,indices=u.checked?.[kind]||[];if(indices.length)openDialog(u,{kind:'deleteFields',fieldKind:kind,indices:[...indices],expectedYaml:u.draft.yaml});});},
 mvPreview(){return handle(preview);},
 mvCancelPreview(){if(previewRequest){previewRequest.controller.abort();paint();}},
 mvFavorite(){return handle(async u=>{if(u.isNew||u.resource?.deletedAt||u.busy||u.favoriteLoading||u.favoriteUnavailable)return;u.busy=true;paint();try{const on=!u.favorite;await activityApi.setFavorite('metric_view',u.id,on);if(S.ui.metricView===u)u.favorite=on;}finally{u.busy=false;paint();}});},
 mvRetry:()=>loadMetricView({force:true}),mvMode(el){const u=metricViewState();u.window=null;u.windowRequest=null;u.format=null;u.mode=el.dataset.value==='yaml'?'yaml':'ui';if(u.panel==='permissions')u.panel=u.previousPanel||'overview';paint();},mvPanel(el){const u=metricViewState();u.window=null;u.windowRequest=null;u.format=null;if(['overview','fields','measures','source','settings','permissions'].includes(el.dataset.value)){if(u.panel!=='permissions')u.previousPanel=u.panel;u.panel=el.dataset.value;u.mode='ui';if(['fields','measures'].includes(u.panel))u.itemOpen=false;}if(['fields','measures'].includes(u.panel)&&u.selected?.kind!==u.panel){const rows=u.panel==='fields'?u.definition?.fields||u.definition?.dimensions:u.definition?.measures;u.selected={kind:u.panel,index:rows?.length?0:undefined};}if(u.panel==='permissions')u.mode='ui';if(u.panel==='permissions'&&!u.isNew&&!u.resource?.deletedAt)void loadPermsTab('metric_view',u.id,u.resource.fullName||u.draft.name,true);paint();},
 mvSelect(el){const u=metricViewState(),kind=el.dataset.kind,index=Number(el.dataset.index),rows=kind==='measures'?u.definition?.measures:u.definition?.fields||u.definition?.dimensions;if(['fields','measures'].includes(kind)&&Number.isInteger(index)&&rows?.[index]){u.window=null;u.windowRequest=null;u.format=null;u.lod=null;u.filter=null;u.builder=null;u.selected={kind,index};u.itemOpen=true;u.panel=kind;u.mode='ui';paint();void loadFormatColumns(u);}},
 mvAdd(el){return handle(u=>{assertEdit(u);const kind=el.dataset.kind;u.draft.yaml=editMetricYaml(u.draft.yaml,{kind,op:'add'});mark(u);const rows=kind==='measures'?u.definition.measures:u.definition.fields||u.definition.dimensions;u.selected={kind,index:rows.length-1};u.itemOpen=true;u.checked={};u.mode='ui';u.panel=kind;paint();void loadFormatColumns(u);focus('[data-in="mvItem"]');});},
 mvDelete(el){return handle(u=>{assertEdit(u);openDialog(u,{kind:'deleteField',fieldKind:el.dataset.kind,index:Number(el.dataset.index),expectedYaml:u.draft.yaml});});},
 mvcClose(){closeOverlay();if(S.ui.route==='catalog'&&isMetricViewRoute(S.ui.params)&&!S.ui.params.name&&!S.ui.params.metric)location.hash='#/catalog';else renderOverlay();},
 mvcOpen(el){const o=S.ui.overlay;if(o?.type!=='metricViewCreate')return;const name=el.dataset.name;if(o.list===name||(name==='schema'&&!o.draft.catalog))return;o.list=name;o.query='';renderOverlay();placeMvcPopup();},
 mvcToggle(el){const o=S.ui.overlay;if(o?.type!=='metricViewCreate')return;const name=el.dataset.name;o.list=o.list===name?null:name;o.query='';renderOverlay();placeMvcPopup();focus('[data-focus="mvc-'+name+'"]');},
 mvcPick(el){const o=S.ui.overlay;if(o?.type!=='metricViewCreate')return;const name=el.dataset.name,value=el.dataset.value;if(name==='catalog'){if(!o.namespaces.catalogs.includes(value))return;if(o.draft.catalog!==value)o.draft.schema='';loadSchemas(o,value);}else if(!(o.namespaces.schemas[o.draft.catalog]||[]).includes(value))return;o.draft[name]=value;o.list=null;o.query='';o.error=null;renderOverlay();focus('[data-focus="mvc-'+name+'"]');},
 mvcClear(el){const o=S.ui.overlay;if(o?.type!=='metricViewCreate')return;const name=el.dataset.name;o.draft[name]='';if(name==='catalog')o.draft.schema='';o.list=null;o.query='';renderOverlay();focus('[data-focus="mvc-'+name+'"]');},
 mvCloseDialog(){closeDialog(metricViewState());},
 mvSave(){return handle(save);},
 mvValidate(){return handle(u=>{if(!u.draft)throw Error(t('metricView.openWritable'));metricViews.validate(u.draft.yaml);u.notice=t('metricView.validStructure');u.error=null;paint();});},
 mvReload(){return handle(u=>{if(u.isNew||!u.id)throw Error(t('metricView.nothingToReload'));if(u.dirty)openDialog(u,{kind:'reload'});else return loadMetricView({force:true});});},
 mvTrash(){return handle(u=>{if(u.isNew||!u.resource?.canEdit)throw Error(t('metricView.readOnly'));openDialog(u,{kind:'trash'});});},
 mvRestore(){return handle(u=>{if(!u.resource?.canRestore)throw Error(t('metricView.readOnly'));openDialog(u,{kind:'restore'});});}
};
export const MVI={
 mvWindowDraft(el){return handle(u=>{const w=u.window;if(!w||!['order','type','amount','unit','inclusion','semiadditive','offset','offsetUnit'].includes(el.dataset.field))return;w.draft[el.dataset.field]=el.value;applyWindow(u);});},
 mvFilterDraft(el){return handle(u=>{assertEdit(u);const f=u.filter,key=el.dataset.field;if(!f||!['field','operator','value','predicate'].includes(key))return;f[key]=el.value;if(key==='value')f.valueSet=true;f.error=null;applyFilter(u,f);});},
 mvBuilderField(el){return handle(u=>{const b=u.builder;if(!b||!b.choices.some(row=>row.id===el.value&&row.scope===b.scope))return;b.touched=true;b.field=el.value;applyBuilder(u,b);});},
 mvBuilderWeight(el){return handle(u=>{const b=u.builder;if(!b||el.value&&!b.choices.some(row=>row.id===el.value&&row.scope==='source'))return;b.touched=true;b.weight=el.value;applyBuilder(u,b);});},
 mvBuilderPercentile(el){return handle(u=>{if(!u.builder)return;u.builder.touched=true;u.builder.percentile=el.value;applyBuilder(u,u.builder);});},
 mvBuilderCalculation(el){return handle(u=>{if(!u.builder)return;u.builder.touched=true;u.builder.calculation=el.value;applyBuilder(u,u.builder);});},
 mvFormatDraft(el){return handle(u=>{const f=u.format;if(!f)return;const key=el.dataset.field;if(key==='places')f.places=el.value;else if(key==='group_separator')f.draft.hide_group_separator=!el.checked;else if(key==='leading_zeros')f.draft.leading_zeros=el.checked;else if(key==='currency_code')f.draft.currency_code=el.value;else return;applyFormat(u);});},
 mvLodOuter(el){return handle(u=>{if(!u.lod)return;u.lod.outer=el.value;applyLod(u);});},
 mvLodQuery(el){return handle(u=>{if(!u.lod)return;u.lod.query=el.value;paint();});},
 mvGroupByQuery(el){return handle(u=>{u.groupByQuery=el.value;paint();});},
 mvPreviewParameter(el){return handle(u=>{assertEdit(u);const row=u.definition?.parameters?.[Number(el.dataset.index)];if(!row)return;u.parameterValues||=Object.create(null);u.parameterValues[row.name]={type:'string',value:el.value};const had=invalidatePreview(u);if(had)paint();});},
 mvParameterDraft(el){return handle(u=>{assertEdit(u);const d=u.dialog,key=el.dataset.field;if(d?.kind!=='parameter'||!['name','data_type','hasDefault','nullDefault','defaultValue'].includes(key))return;d.draft[key]=['hasDefault','nullDefault'].includes(key)?el.checked:el.value;d.error=null;if(['hasDefault','nullDefault'].includes(key))paint();});},
 mvJoinDraft(el){return handle(u=>{assertEdit(u);const d=u.dialog,key=el.dataset.field;if(d?.kind!=='join'||!['catalog','schema','table','name','on'].includes(key))return;d.draft[key]=el.value;d.error=null;if(key==='catalog'){d.draft.schema='';d.draft.table='';d.schemas=[];d.tables=[];void joinLocations(u,d);}else if(key==='schema'){d.draft.table='';d.tables=[];void joinLocations(u,d);}});},
 mvDetails(el){return handle(u=>{assertEdit(u);const d=u.dialog,key=el.dataset.field;if(d?.kind!=='details'||!['name','catalog','schema','comment'].includes(key))return;d.draft[key]=el.value;d.error=null;if(key==='catalog'){d.draft.schema='';d.schemas=[];void detailsLocations(u,d);}});},
 mvCheckAll(el){return handle(u=>{assertEdit(u);const kind=el.dataset.kind;if(!['fields','measures'].includes(kind))return;const rows=kind==='fields'?u.definition?.fields||u.definition?.dimensions:u.definition?.measures;u.checked||={};u.checked[kind]=el.checked&&Array.isArray(rows)?rows.map((_,index)=>index):[];paint();});},
 mvCheck(el){return handle(u=>{assertEdit(u);const kind=el.dataset.kind,index=Number(el.dataset.index),rows=kind==='fields'?u.definition?.fields||u.definition?.dimensions:u.definition?.measures;if(!['fields','measures'].includes(kind)||!Number.isInteger(index)||!Array.isArray(rows)||!rows[index])return;u.checked||={};const checked=new Set(u.checked[kind]||[]);if(el.checked)checked.add(index);else checked.delete(index);u.checked[kind]=[...checked];paint();});},
 mvCompute(el){return handle(u=>{sessionCompute.select(el.value||null);invalidatePreview(u);u.computePoolId=el.value;paint();});},
 mvcName(el){const o=S.ui.overlay;if(o?.type!=='metricViewCreate')return;o.draft.name=el.value;o.error=null;},
 mvcComboQuery(el){const o=S.ui.overlay;if(o?.type!=='metricViewCreate')return;o.list=el.dataset.name;o.query=el.value;renderOverlay();placeMvcPopup();const input=document.querySelector('[data-focus="mvc-'+el.dataset.name+'"]');if(input){input.focus();input.setSelectionRange(input.value.length,input.value.length);}},
 mvField(el){return handle(u=>{assertEdit(u);if(!['name','catalog','schema'].includes(el.dataset.field))throw Error(t('metricView.unsupportedField'));u.draft[el.dataset.field]=el.value;mark(u);});},
 mvDefinition(el){return handle(u=>{assertEdit(u);u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'definition',key:el.dataset.field,value:el.value});mark(u);});},
 mvItem(el){return handle(u=>{assertEdit(u);u.filter=null;u.builder=null;u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:el.dataset.kind,index:Number(el.dataset.index),key:el.dataset.field,value:el.value});mark(u);paint();});},
 mvYaml(el){return handle(u=>{assertEdit(u);u.draft.yaml=el.value;mark(u);});}
};
export const MVS={
 mvcSubmit(){const o=S.ui.overlay;if(o?.type!=='metricViewCreate')return;const d=o.draft,name=String(d.name||'').trim();if(!name){o.error=t('metricView.nameRequired');renderOverlay();focus('#mvc-name');return;}if(!METRIC_VIEW_NAME.test(name)){o.error=t('metricView.nameRule');renderOverlay();focus('#mvc-name');return;}if(!d.catalog||!d.schema){o.error=t('metricView.locationRequired');renderOverlay();return;}const params=new URLSearchParams({create:'Metric view',name,catalog:d.catalog,schema:d.schema,...(o.source?{source:o.source}:{})});closeOverlay();location.hash='#/catalog?'+params;},
 mvCreate(){return handle(save);},
 mvConfirm(){return handle(async u=>{const d=u.dialog;if(!d)throw Error(t('metricView.openConfirmation'));
  if(d.kind==='parameter'){assertEdit(u);if(d.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));const value={name:d.draft.name.trim(),data_type:d.draft.data_type,...(d.draft.hasDefault?{default:d.draft.nullDefault?null:d.draft.defaultValue}: {})};u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'parameters',index:d.index,value});u.error=null;mark(u);closeDialog(u);return;}
  if(d.kind==='deleteParameter'){assertEdit(u);if(d.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'parameters',index:d.index,op:'delete'});u.error=null;mark(u);closeDialog(u);return;}
  if(d.kind==='join'){assertEdit(u);if(d.loading)return;if(d.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));if(!d.draft.catalog||!d.draft.schema||!d.draft.table)throw Error(t('metricView.locationRequired'));const condition=d.originalUsing&&d.draft.on===d.generatedOn?{using:d.originalUsing}:{on:d.draft.on.trim()};const value={name:d.draft.name.trim(),source:[d.draft.catalog,d.draft.schema,d.draft.table].join('.'),...condition};u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'joins',index:d.index,value});u.error=null;mark(u);u.panel='source';u.mode='ui';closeDialog(u);return;}
  if(d.kind==='deleteJoin'){assertEdit(u);if(d.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:'joins',index:d.index,op:'delete'});u.error=null;mark(u);u.panel='source';closeDialog(u);return;}
  if(d.kind==='details'){assertEdit(u);if(d.loading)return;if(!METRIC_VIEW_NAME.test(d.draft.name.trim()))throw Error(t('metricView.nameRule'));if(!d.draft.catalog||!d.draft.schema)throw Error(t('metricView.locationRequired'));u.draft={...u.draft,name:d.draft.name.trim(),catalog:d.draft.catalog,schema:d.draft.schema,yaml:editMetricYaml(u.draft.yaml,{kind:'definition',key:'comment',value:d.draft.comment})};mark(u);return save(u);}
  if(d.kind==='deleteFields'){assertEdit(u);if(d.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));for(const index of [...d.indices].sort((a,b)=>b-a))u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:d.fieldKind,index,op:'delete'});u.checked={};u.itemOpen=false;mark(u);closeDialog(u);return;}
  if(d.kind==='deleteField'){assertEdit(u);if(d.expectedYaml!==u.draft.yaml)throw Error(t('metricView.definitionChanged'));u.draft.yaml=editMetricYaml(u.draft.yaml,{kind:d.fieldKind,index:d.index,op:'delete'});mark(u);closeDialog(u);return;}
  if(d.kind==='reload'){u.dialog=null;return loadMetricView({force:true});}
  return lifecycle(u,d.kind==='restore'?'restore':'trash');
 });}
};

document.addEventListener('keydown',event=>{if(!active())return;if(event.key==='Escape'&&metricViewState().filter){event.preventDefault();MV.mvCloseFilter();return;}if(event.key==='Escape'&&metricViewState().builder){event.preventDefault();MV.mvCloseBuilder();return;}if(event.key==='Escape'&&metricViewState().dialog){event.preventDefault();MV.mvCloseDialog();return;}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();if(!metricViewState().dialog)MV.mvSave();return;}const tab=event.target.closest?.('[role="tab"][data-a], [role="radio"][data-a]'),radio=tab?.getAttribute('role')==='radio';if(!tab||!(radio?['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End']:['ArrowLeft','ArrowRight','Home','End']).includes(event.key))return;const items=[...tab.closest(radio?'[role="radiogroup"]':'[role="tablist"]').querySelectorAll(radio?'[role="radio"]:not([disabled])':'[role="tab"]:not([disabled])')],i=items.indexOf(tab),next=event.key==='Home'?items[0]:event.key==='End'?items.at(-1):items[(i+(['ArrowRight','ArrowDown'].includes(event.key)?1:-1)+items.length)%items.length];if(!next)return;event.preventDefault();MV[next.dataset.a](next);focus(focusKey(next));});
export function hydrateMetricView(){if(!active())return;const u=metricViewState();if(u.status!=='ready'||u.mode!=='yaml'||!u.draft)return;const id=editorKey(u),host=document.querySelector('[data-editor-key="'+CSS.escape(id+':yaml')+'"]');synchronizeResourceModels(id,[{id:'yaml',content:u.draft.yaml,language:'YAML'}]);if(host)mountEditor(host,{key:id+':yaml',value:u.draft.yaml,language:'YAML',editorOptions:{readOnly:!u.resource?.canEdit||u.conflict||!!u.resource?.deletedAt},onChange:value=>handle(current=>{assertEdit(current);current.draft.yaml=value;mark(current);}),onSave:()=>MV.mvSave()}).catch(error=>{u.editorUnavailable=true;u.notice=error.message;paint();});}
document.addEventListener('click',event=>{const o=S.ui.overlay;if(o?.type!=='metricViewCreate'||!o.list||event.target.closest?.('.mvc-combo-wrap'))return;o.list=null;o.query='';renderOverlay();});
document.addEventListener('keydown',event=>{const o=S.ui.overlay;if(event.key!=='Escape'||o?.type!=='metricViewCreate')return;event.preventDefault();event.stopImmediatePropagation();if(o.list){const name=o.list;o.list=null;o.query='';renderOverlay();focus('[data-focus="mvc-'+name+'"]');}else MV.mvcClose();},true);
