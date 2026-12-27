import {phrase} from '../core/i18n.js';
import {catalogApi} from '../services/catalog-api.js';
import {loadPeople} from '../services/people.js';
import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {trackingRequest as request,segment} from '../services/experiments-api.js';
import {modelRequest} from '../services/models-api.js';
import {request as api} from '../real/api.js';
import {activityApi} from '../services/activity-api.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {renderExperimentsLive,experimentHref,trackingNumericFields} from '../components/experiments-live.js';
import {trackingText as t} from '../components/tracking-strings.js';
const fresh=()=>({status:'loading',agentView:'list',traces:[],error:null,notice:null,id:'',run:'',view:'runs',panel:'overview',tab:'all',create:false,createName:'',createFolder:'',query:'',scope:'all',sort:'modified',desc:false,trash:false,columns:['name','type','description','owner','modified'],menu:'',menuPos:null,banner:true,intro:true,info:false,items:[],experiment:null,runs:[],runDetail:null,artifact:null,comparison:[],compareIds:[],histories:new Map(),chartLimit:6,metricQuery:'',parameterQuery:'',chartQuery:'',runQuery:'',plot:'parallel',axes:[],x:'',y:'',closedSections:[],diff:[],page:1,cursors:[null],nextCursor:null,nextRunCursor:null,modelItems:[],nextModelCursor:null,canCreate:false,dialog:null,registerForm:null,modelChoices:[],modelCursors:{catalog:null},modelChoicesMore:false,busy:false,pending:null});
export const newExperimentsState=fresh;
let state=fresh(),scope='',epoch=0,reading,writing,moreReading,choiceReading,timer;
const metricReading=new Map();
const identity=()=>{const value=sessionInfo.get();return JSON.stringify([value.tenantId,value.workspaceId,value.subjectId]);};
const active=()=>S.ui.route==='experiments'&&scope===identity();
const current=(generation,ctl)=>active()&&epoch===generation&&!ctl?.signal.aborted;
const paint=()=>{if(active())render();};
const friendly=e=>e.details?.some(d=>d.field==='params'&&d.reason==='conflict')?t.fixedParam:e.details?.some(d=>d.field==='q')?t.badFilter:[409,412].includes(e.status)?t.conflict:e.message||t.unavailable;
const navigate=p=>{location.hash='#/experiments'+(Object.keys(p).length?'?'+new URLSearchParams(p):'');};
const resource=id=>'/v1/tracking/experiments/'+segment(id);
const runPath=id=>'/v1/tracking/runs/'+segment(id);
function clearReads(){reading?.abort();moreReading?.abort();choiceReading?.abort();for(const ctl of metricReading.values())ctl.abort();metricReading.clear();}
export function cancelExperiments(){epoch++;clearReads();writing?.abort();clearTimeout(timer);state=fresh();scope='';}
export function pageExperimentsLive(){if(scope&&scope!==identity())cancelExperiments();return renderExperimentsLive(state);}
function resetPage(){state.page=1;state.cursors=[null];}
function runQuery(cursor){const q=new URLSearchParams({q:state.runQuery,limit:'25'});if(cursor)q.set('cursor',cursor);return q;}
// Up to 300 of each font; the list joins, orders and page on the screen.
async function agentRows(signal){
 const all=async(path,params)=>{const out=[];let cursor=null;for(let n=0;n<3;n++){const q=new URLSearchParams({limit:'100',...params});if(cursor)q.set('cursor',cursor);const body=(await api(path+'?'+q,{signal})).body;out.push(...(body.items||[]));cursor=body.nextCursor||null;if(!cursor)break;}return out;};
 const [suites,agents]=await Promise.all([all('/v1/evaluation-suites',{}),all('/v1/document-agents',state.query.trim()?{q:state.query.trim().slice(0,1024)}:{})]);
 const me=sessionInfo.get().subjectId;
 return [
  ...suites.map(x=>({id:'suite:'+x.ref.id,name:x.definition.name,type:t.agentEvaluation,description:x.definition.target.kind==='logic'?t.agentLogic:t.agentStudio,ownerSubjectId:me,updatedAt:x.updatedAt,readOnly:true,href:x.definition.target.kind==='logic'?'#/aip-logic?'+new URLSearchParams({fn:x.definition.target.id,view:'evals'}):'#/agent-studio?'+new URLSearchParams({id:x.definition.target.id,view:'evals'})})),
  ...agents.map(x=>({id:'agent:'+x.ref.id,name:x.name,type:x.kind==='ie'?t.agentExtraction:t.agentClassification,description:x.description,ownerSubjectId:x.ownerSubjectId,updatedAt:x.updatedAt,readOnly:true,href:'#/agents?'+new URLSearchParams({id:x.ref.id}),traceStorage:phrase('Datacube database, 30 days')})),
 ];
}
export async function loadExperiments(){
 const p=S.ui.params||{},ids=(p.compare||'').split(',').filter(Boolean),key=JSON.stringify([p.id||'',p.run||'',p.view||'runs',p.panel||'overview',p.create||p.new||'',p.tab||'all',p.compare||'',p.forecast||'',p.folder||'']);
 if(scope!==identity()||state.viewKey!==key){cancelExperiments();scope=identity();Object.assign(state,{viewKey:key,id:p.id||'',run:p.run||'',view:p.view==='models'?'models':'runs',panel:['overview','metrics','artifacts'].includes(p.panel)?p.panel:'overview',tab:['ml','agents','forecasting'].includes(p.tab)?p.tab:'all',forecastId:p.forecast||'',create:p.create==='ml'||p.create==='MLflow experiment'||p.new==='1',createFolder:p.folder||'',compareIds:[...new Set(ids)].slice(0,4)});}
 clearReads();const ctl=reading=new AbortController(),generation=++epoch;state.status='loading';state.error=null;state.menu='';state.artifact=null;state.histories=new Map();paint();void loadPeople(ctl.signal).then(()=>{if(current(generation,ctl))paint();});
 try{
  if(state.tab==='forecasting'){
   if(state.forecastId){
    const result=(await request('/v1/tracking/forecasts/'+segment(state.forecastId),{signal:ctl.signal})).body;
    if(!current(generation,ctl))return;
    state.forecast=result;
   }else{
    const list=(await request('/v1/tracking/forecasts',{signal:ctl.signal})).body;
    if(!current(generation,ctl))return;
    state.forecasts=list.items;
   }
   state.status='ready';paint();return;
  }
  if(state.id){
   const experiment=(await request(resource(state.id),{signal:ctl.signal})).body;if(!current(generation,ctl))return;
   let runDetail=null,runs=[],comparison=[],modelItems=[],nextRunCursor=null,nextModelCursor=null;
   if(ids.length){if(ids.length<2||ids.length>4||ids.length!==new Set(ids).size)throw Error(t.unavailable);comparison=await Promise.all(ids.map(id=>request(runPath(id),{signal:ctl.signal}).then(r=>r.body)));if(comparison.some(d=>d.run.experiment.id!==experiment.ref.id))throw Error(t.unavailable);}
   else if(state.run){runDetail=(await request(runPath(state.run),{signal:ctl.signal})).body;if(runDetail.run.experiment.id!==experiment.ref.id)throw Error(t.unavailable);}
   else if(state.view==='models'){const data=(await request(resource(state.id)+'/models?limit=25',{signal:ctl.signal})).body;modelItems=data.items;nextModelCursor=data.nextCursor;}
   else {const data=(await request(resource(state.id)+'/runs?'+runQuery(),{signal:ctl.signal})).body;runs=data.items;nextRunCursor=data.nextCursor;}
   if(!current(generation,ctl))return;Object.assign(state,{experiment,runDetail,runs,comparison,modelItems,nextRunCursor,nextModelCursor});void activityApi.record('experiment',experiment.ref.id);
   if(comparison.length){const keys=trackingNumericFields(comparison).keys;state.axes=keys.slice(0,3);state.x=keys[0]||'';state.y=keys[1]||keys[0]||'';}
  }else if(state.tab==='agents'){
   state.trash=false;
   // DAT-248 (MLX-02, E6-12): The Agents tab reads the evaluation suites (/v1/evaluation-suites) and document agents (/v1/document-agents),
   // without second storage; each line opens on the owner screen. There is no record of opening these items: Recent shows the same of All.
   if(state.agentView==='traces'){
    // DAT-248 (MLX-02): actual traces of executions of document agents (GET /v1/document-agents/traces), with exact search for ID.
    const id=state.query.trim();state.traces=[];state.items=[];state.nextCursor=null;
    if(!id||/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)){
     const [found,agents]=await Promise.all([api('/v1/document-agents/traces'+(id?'?'+new URLSearchParams({traceId:id}):''),{signal:ctl.signal}),api('/v1/document-agents?limit=100',{signal:ctl.signal})]);
     if(!current(generation,ctl))return;const names=new Map((agents.body.items||[]).map(a=>[a.ref.id,a.name]));
     state.traces=(found.body.items||[]).map(x=>({...x,agentName:names.get(x.agent.id)||''}));
    }
   }else{
   const rows=await agentRows(ctl.signal);if(!current(generation,ctl))return;
   const text=state.query.trim().toLowerCase(),me=sessionInfo.get().subjectId,list=rows.filter(r=>(!text||r.name.toLowerCase().includes(text))&&(state.scope!=='mine'||r.ownerSubjectId===me));
   list.sort(state.sort==='name'?(a,b)=>(state.desc?-1:1)*a.name.localeCompare(b.name):(a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
   const start=(state.page-1)*25;state.items=list.slice(start,start+25);state.nextCursor=list.length>start+25?'agents':null;
   }
  }else if(state.scope==='recent'&&!state.trash){
   // DAT-248 (MLX-03): Recent are the experiments that the person last opened (GET /v1/recents?kind=experiment), read again in owner.
   const opened=(await api('/v1/recents?'+new URLSearchParams({kind:'experiment',limit:'50'}),{signal:ctl.signal})).body,ids=[...new Set((opened.items||[]).map(item=>item.resource.id))].slice(0,25),text=state.query.trim().toLowerCase();
   const found=await Promise.all(ids.map(id=>request(resource(id),{signal:ctl.signal}).then(r=>r.body,error=>{if(error?.name==='AbortError')throw error;return null;})));if(!current(generation,ctl))return;
   state.items=found.filter(e=>e&&!e.deletedAt&&(!text||e.name.toLowerCase().includes(text)));state.nextCursor=null;
  }else {
   const q=new URLSearchParams({q:state.query,limit:'25',mine:String(state.scope==='mine'),sort:state.sort,trash:String(state.trash)}),cursor=state.sort==='name'&&state.desc?null:state.cursors[state.page-1];if(cursor)q.set('cursor',cursor);
   const data=(await request('/v1/tracking/experiments?'+q,{signal:ctl.signal})).body;if(!current(generation,ctl))return;Object.assign(state,data);
   // The API sorts only from A to Z. To Z to A, read the following pages (up to 1.000 items), reverse and page here.
   if(state.notice==='Sorting Z-A covers the first 1,000 experiments.'&&!(state.sort==='name'&&state.desc))state.notice=null;
   if(state.sort==='name'&&state.desc){
    const all=[...(data.items||[])];let next=data.nextCursor;
    for(let i=1;next&&i<40;i++){const more=(await request('/v1/tracking/experiments?'+new URLSearchParams({q:state.query,limit:'25',mine:String(state.scope==='mine'),sort:'name',trash:String(state.trash),cursor:next}),{signal:ctl.signal})).body;if(!current(generation,ctl))return;all.push(...(more.items||[]));next=more.nextCursor;}
    const CAP='Sorting Z-A covers the first 1,000 experiments.';
    state.notice=next?CAP:state.notice===CAP?null:state.notice;
    all.reverse();const from=(state.page-1)*25;state.items=all.slice(from,from+25);state.nextCursor=all.length>from+25?'desc':null;
   }
  }
  if(!current(generation,ctl))return;state.status='ready';paint();if(state.runDetail&&state.panel==='metrics')void loadHistories();
 }catch(error){if(current(generation,ctl)){state.status='error';state.error=friendly(error);state.items=[];state.runs=[];state.runDetail=null;state.experiment=null;state.comparison=[];state.artifact=null;state.dialog=null;state.registerForm=null;state.modelChoices=[];}}
 finally{if(reading===ctl)reading=null;paint();}
}
async function loadHistories(){
 if(!active()||!state.runDetail||state.panel!=='metrics')return;
 const keys=state.runDetail.metrics.filter(m=>m.key.toLowerCase().includes(state.chartQuery.toLowerCase())).slice(0,state.chartLimit).map(m=>m.key);
 await Promise.all(keys.filter(key=>!state.histories.has(key)&&!metricReading.has(key)).map(key=>metricPage(key)));
}
async function metricPage(key,cursor){
 if(metricReading.has(key)||!state.runDetail)return;const ctl=new AbortController(),generation=epoch,id=state.runDetail.run.ref.id;metricReading.set(key,ctl);
 try{const q=new URLSearchParams({key,limit:'1000'});if(cursor)q.set('cursor',cursor);const data=(await request(runPath(id)+'/metrics?'+q,{signal:ctl.signal})).body;if(!current(generation,ctl)||state.runDetail?.run.ref.id!==id)return;state.histories.set(key,{...data,paged:!!cursor});}
 catch(error){if(current(generation,ctl)){state.error=friendly(error);state.histories.delete(key);}}
 finally{if(metricReading.get(key)===ctl)metricReading.delete(key);paint();}
}
async function more(kind){
 if(moreReading)return;const cursor=kind==='runs'?state.nextRunCursor:state.nextModelCursor;if(!cursor)return;const ctl=moreReading=new AbortController(),generation=epoch,id=state.id;
 try{const path=kind==='runs'?resource(id)+'/runs?'+runQuery(cursor):resource(id)+'/models?'+new URLSearchParams({cursor,limit:'25'}),data=(await request(path,{signal:ctl.signal})).body;if(!current(generation,ctl)||state.id!==id)return;if(kind==='runs'){state.runs.push(...data.items);state.nextRunCursor=data.nextCursor;}else{state.modelItems.push(...data.items);state.nextModelCursor=data.nextCursor;}}
 catch(error){if(current(generation,ctl)){state.error=friendly(error);if([403,404].includes(error.status)){state.runs=[];state.modelItems=[];}}}finally{if(moreReading===ctl)moreReading=null;paint();}
}
async function openTraceStorage(){
 if(state.busy||state.pending)return;state.menu='';moreReading?.abort();const ctl=moreReading=new AbortController(),generation=epoch;state.dialog={kind:'trace-storage',info:null,error:null};paint();
 try{const info=(await api('/v1/document-agents/trace-storage',{signal:ctl.signal})).body;if(current(generation,ctl)&&state.dialog?.kind==='trace-storage')state.dialog.info=info;}
 catch(error){if(current(generation,ctl)&&state.dialog?.kind==='trace-storage')state.dialog.error=friendly(error);}
 if(current(generation,ctl))paint();
}
function openDialog(kind,id){
 if(state.busy||state.pending)return;const value=kind==='runEdit'?state.runDetail?.run:state.items.find(e=>e.ref.id===id)||state.experiment;if(!value?.canEdit)return;
 state.menu='';state.error=null;state.dialog={kind:kind==='editExperiment'?'describe':kind==='runEdit'?'runEdit':kind,id:value.ref.id,name:value.name,description:value.description,revision:value.revision};paint();
}
async function openArtifact(id){
 if(!state.runDetail)return;moreReading?.abort();const ctl=moreReading=new AbortController(),generation=epoch,run=state.runDetail.run.ref.id;state.artifact=null;state.registerForm=null;state.modelChoices=[];paint();
 try{const data=(await request(runPath(run)+'/artifacts/'+segment(id),{signal:ctl.signal})).body;if(current(generation,ctl)&&state.runDetail?.run.ref.id===run)state.artifact=data;}
 catch(error){if(current(generation,ctl)){state.error=friendly(error);state.artifact=null;}}finally{if(moreReading===ctl)moreReading=null;paint();}
}
async function modelChoices(append=false){
 if(!state.runDetail||!state.artifact)return;choiceReading?.abort();const ctl=choiceReading=new AbortController(),generation=epoch,run=state.runDetail.run.ref.id,artifact=state.artifact.id;
 try{
  const source=(await request(runPath(run)+'/artifacts/'+segment(artifact),{signal:ctl.signal})).body;if(!current(generation,ctl))return;if(!source.canRegister){state.artifact=source;state.registerForm=null;state.modelChoices=[];paint();return;}
  // DAT-248 (E6-23): only the Catalog record.
  const chunks=await Promise.all(['catalog'].map(async registry=>{if(append&&!state.modelCursors[registry])return {registry,items:[],nextCursor:null};const q=new URLSearchParams({registry,limit:'100'});if(append)q.set('cursor',state.modelCursors[registry]);const data=(await modelRequest('/v1/registered-models?'+q,{signal:ctl.signal})).body;return {registry,...data};}));
  if(!current(generation,ctl)||state.artifact?.id!==artifact||!state.registerForm)return;state.artifact=source;state.modelChoices=append?state.modelChoices:[];for(const chunk of chunks){state.modelChoices.push(...chunk.items.filter(m=>m.canEdit));state.modelCursors[chunk.registry]=chunk.nextCursor;}state.modelChoicesMore=Object.values(state.modelCursors).some(Boolean);if(state.registerForm.model!=='new'&&!state.modelChoices.some(m=>m.ref.id===state.registerForm.model))state.registerForm.model='';
 }catch(error){if(current(generation,ctl)){state.error=friendly(error);state.modelChoices=[];if([403,404].includes(error.status)){state.artifact=null;state.registerForm=null;}}}finally{if(choiceReading===ctl)choiceReading=null;paint();}
}
function command(){
 if(state.registerForm){const a=state.artifact,d=state.registerForm;if(!a?.canRegister||!state.runDetail?.run.canEdit)throw Error(t.unavailable);const selected=state.modelChoices.find(m=>m.ref.id===d.model);const body=d.model==='new'?{create:{registry:d.registry,name:d.name.trim()}}:selected?{modelId:selected.ref.id,modelRevision:selected.revision}:null;if(!body)throw Error(t.unavailable);return {path:runPath(state.runDetail.run.ref.id)+'/artifacts/'+segment(a.id)+'/register',body,revision:state.runDetail.run.revision,kind:'register'};}
 if(state.create){if(!state.createName.trim())throw Error(t.unavailable);return {path:'/v1/tracking/experiments',body:{name:state.createName.trim(),...(state.createFolder&&state.createFolder!=='Home'?{parentId:state.createFolder}:{})},kind:'create'};}
 const d=state.dialog;if(!d)throw Error(t.unavailable);const body=d.kind==='rename'?{op:'update',name:d.name.trim()}:d.kind==='describe'||d.kind==='runEdit'?{op:'update',description:d.description}:{op:'trash'};return {path:(d.kind==='runEdit'?runPath(d.id):resource(d.id))+'/commands',body,revision:d.revision,kind:d.kind};
}
async function submit(explicit){
 if(state.busy)return;try{state.pending??={...(explicit||command()),key:crypto.randomUUID()};}catch(error){state.error=friendly(error);paint();return;}
 const cmd=state.pending,ctl=writing=new AbortController(),generation=epoch;state.busy=true;state.error=null;paint();
 try{const result=(await request(cmd.path,{method:'POST',body:cmd.body,key:cmd.key,...(cmd.revision?{etag:'"'+cmd.revision+'"'}:{}),signal:ctl.signal})).body;if(!current(generation,ctl))return;state.pending=null;state.dialog=null;state.registerForm=null;
  if(cmd.kind==='forecast')navigate({tab:'forecasting',forecast:result.id});else if(cmd.kind==='create')navigate({id:result.ref.id});else if(cmd.kind==='register'){state.notice=t.versionSaved;await loadExperiments();}else if(cmd.body.op==='trash'&&state.id)navigate({});else await loadExperiments();
 }catch(error){if(current(generation,ctl)){state.error=friendly(error);if(error.status&&error.status<500)state.pending=null;else state.error=t.uncertain;if(state.dialog)state.dialog.error=state.error;if([403,404].includes(error.status)){state.dialog=null;state.registerForm=null;state.modelChoices=[];state.artifact=null;state.runDetail=null;state.comparison=[];state.items=[];state.status='error';}}}
 finally{if(writing===ctl){writing=null;state.busy=false;paint();}}
}
document.addEventListener('submit',async event=>{
 const form=event.target;
 if(!active()||state.tab!=='forecasting'||!form.matches('form[data-forecast-form]'))return;
 event.preventDefault();
 if(state.busy)return;
 if(state.pending){await submit();return;}
 const values=new FormData(form),generation=epoch,ctl=writing=new AbortController();
 state.forecastFields=Object.fromEntries(values);
 try{
  state.busy=true;
  const table=await catalogApi.getTable(String(values.get('table')).trim(),{signal:ctl.signal});
  if(!current(generation,ctl))return;
  const body={name:String(values.get('name')).trim(),dataset:table.datasetId,timeColumn:String(values.get('timeColumn')).trim(),
   targetColumn:String(values.get('targetColumn')).trim(),seriesColumns:String(values.get('seriesColumns')).split(',').map(v=>v.trim()).filter(Boolean),
   frequency:String(values.get('frequency')),horizon:Number(values.get('horizon'))};
  state.busy=false;
  await submit({path:'/v1/tracking/forecasts',body,kind:'forecast'});
 }catch(error){if(current(generation,ctl)){state.error=friendly(error);paint();}}
 finally{if(writing===ctl){writing=null;state.busy=false;paint();}}
});
function moveMenu(el,name){const r=el.getBoundingClientRect();state.menu=state.menu===name?'':name;state.menuPos={top:r.bottom+4,right:Math.max(8,innerWidth-r.right)};paint();}
const toggle=(array,key)=>array.includes(key)?array.filter(v=>v!==key):[...array,key];
document.addEventListener('click',event=>{
 if(!active()||!event.target.closest('[data-experiments-live]'))return;const el=event.target.closest('[data-tracking-a]');if(!el||el.tagName==='A')return;event.preventDefault();event.stopImmediatePropagation();if(el.disabled||el.getAttribute('aria-disabled')==='true')return;const a=el.dataset.trackingA;
 if(a==='submit'||a==='exCreateSave'||a==='exDialogSave'){void submit();return;}if(state.busy||state.pending)return;
 if(['refresh','exRetry'].includes(a)){void loadExperiments();return;}
 if(a==='exMenu'){moveMenu(el,'create');return;}if(a==='exColumns'){moveMenu(el,'columns');return;}if(a==='exRowMenu'){moveMenu(el,el.dataset.id);return;}
 if(a==='exMenuClose')state.menu='';else if(a==='exDismiss')state.banner=false;else if(a==='dismiss')state.intro=false;else if(a==='info')state.info=!state.info;
 else if(a==='exNewKind'){if(el.dataset.kind==='forecasting')navigate({tab:'forecasting'});else if(el.dataset.kind==='ml')navigate({create:'ml'});else if(el.dataset.kind==='agents')location.hash='#/agents';return;}
 else if(a==='exAgentView'){const next=el.dataset.value==='traces'?'traces':'list';if(next===state.agentView)return;state.agentView=next;state.query='';resetPage();void loadExperiments();return;}
 else if(a==='exTraceStorage'){void openTraceStorage();return;}
 else if(a==='exTraceView'){state.dialog=null;state.error=null;state.agentView='traces';state.query='';resetPage();void loadExperiments();return;}
 else if(a==='exExplore'){location.hash='#/experiments?tab=agents';return;}
 else if(a==='exCreateCancel'){navigate({});return;}
 else if(a==='exScope'){if(!['recent','all','mine'].includes(el.dataset.value))return;state.scope=el.dataset.value;resetPage();void loadExperiments();return;}
 else if(a==='exClear'){state.query='';resetPage();void loadExperiments();return;}
 else if(a==='exSortBy'){const next=el.dataset.value==='name'?'name':'modified';state.desc=next==='name'&&state.sort==='name'?!state.desc:false;state.sort=next;resetPage();void loadExperiments();return;}
 else if(a==='exColToggle'&&el.dataset.key!=='name')state.columns=toggle(state.columns,el.dataset.key);
 else if(a==='exPage'){const page=Number(el.dataset.value);if(page===state.page+1&&state.nextCursor){state.cursors[state.page]=state.nextCursor;state.page++;}else if(page===state.page-1&&page>=1)state.page--;else return;void loadExperiments();return;}
 else if(['exRename','exDescribe','exTrash'].includes(a)){openDialog({exRename:'rename',exDescribe:'describe',exTrash:'trash'}[a],el.dataset.id);return;}
 else if(['editExperiment','runEdit'].includes(a)){openDialog(a);return;}
 else if(a==='exDialogClose'){state.dialog=null;state.error=null;}
 else if(a==='exRestore'){const item=state.items.find(e=>e.ref.id===el.dataset.id);if(item?.canEdit)void submit({path:resource(item.ref.id)+'/commands',body:{op:'restore'},revision:item.revision,kind:'restore'});return;}
 else if(a==='showTrash'){state.trash=!state.trash;resetPage();void loadExperiments();return;}
 else if(a==='clearSelection')state.compareIds=[];
 else if(a==='compare'){if(state.compareIds.length>=2&&state.compareIds.length<=4)navigate({id:state.id,compare:state.compareIds.join(',')});return;}
 else if(a==='plot')state.plot=el.dataset.value==='scatter'?'scatter':'parallel';
 else if(a==='section')state.closedSections=toggle(state.closedSections,el.dataset.key);
 else if(a==='metricMore'){const key=el.dataset.key,cursor=state.histories.get(key)?.nextCursor;if(cursor)void metricPage(key,cursor);return;}
 else if(a==='chartsMore'){state.chartLimit=Math.min(100,state.chartLimit+6);paint();void loadHistories();return;}
 else if(a==='runsMore'||a==='modelsMore'){void more(a==='runsMore'?'runs':'models');return;}
 else if(a==='artifact'){void openArtifact(el.dataset.id);return;}
 else if(a==='register'){if(!state.artifact?.canRegister)return;state.error=null;state.registerForm={model:'',registry:'catalog',name:''};state.modelChoices=[];paint();void modelChoices();return;}
 else if(a==='closeRegister'){state.registerForm=null;state.modelChoices=[];state.error=null;}
 else if(a==='choicesRefresh'||a==='choicesMore'){void modelChoices(a==='choicesMore');return;}
 paint();
},true);
function input(event){
 if(!active()||!event.target.closest('[data-experiments-live]'))return;const el=event.target,key=el.dataset.trackingIn;if(!key)return;event.stopImmediatePropagation();if(state.busy||state.pending||el.disabled)return;
 if(key==='exCreateName'){state.createName=el.value.slice(0,128);return;}if(key==='exDialogField'){if(state.dialog&&['name','description'].includes(el.dataset.key))state.dialog[el.dataset.key]=el.value;return;}
 if(key==='exQuery'||key==='runQuery'){state[key==='exQuery'?'query':'runQuery']=el.value.slice(0,key==='exQuery'?1024:1024);resetPage();clearTimeout(timer);timer=setTimeout(()=>{if(active())void loadExperiments();},250);return;}
 if(key==='selectRun'){const id=el.dataset.id;if(!state.runs.some(r=>r.ref.id===id))return;if(el.checked&&state.compareIds.length>=4){el.checked=false;return;}state.compareIds=el.checked?[...new Set([...state.compareIds,id])]:state.compareIds.filter(value=>value!==id);}
 else if(key==='selectAll')state.compareIds=el.checked?state.runs.slice(0,4).map(r=>r.ref.id):[];
 else if(['metricQuery','parameterQuery','chartQuery'].includes(key)){state[key]=el.value.slice(0,256);paint();focus('[data-tracking-in="'+key+'"]');if(key==='chartQuery')void loadHistories();return;}
 else if(key==='diff')state.diff=el.checked?[...new Set([...state.diff,el.dataset.key])]:state.diff.filter(k=>k!==el.dataset.key);
 else if(key==='plotAxis'&&['x','y'].includes(el.dataset.key))state[el.dataset.key]=el.value;
 else if(key==='axes')state.axes=[...el.selectedOptions].map(o=>o.value).slice(0,3);
 else if(key==='registerModel'&&state.registerForm)state.registerForm.model=el.value;
 else if(key==='registerName'&&state.registerForm){state.registerForm.name=el.value.slice(0,256);return;}
 else return;paint();
}
document.addEventListener('input',input,true);
document.addEventListener('change',event=>{if(event.target.tagName==='SELECT'||event.target.type==='checkbox')input(event);},true);
document.addEventListener('keydown',event=>{if(!active()||event.key!=='Escape'||state.busy||state.pending)return;if(state.dialog||state.registerForm||state.menu){event.preventDefault();state.dialog=null;state.registerForm=null;state.menu='';paint();}});
