import {loadPeople,peopleOptions} from '../services/people.js';
import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {modelRequest as request,segment} from '../services/models-api.js';
import {trackingRequest} from '../services/experiments-api.js';
import {registeredEndpoint,predictRegisteredEndpoint} from '../services/serving-api.js';
import {jobsApi} from '../services/jobs-api.js';
import {activityApi} from '../services/activity-api.js';
import {discoverDomains} from '../services/discover-domains.js';
import {catalogApi} from '../services/catalog-api.js';
import {tagsApi} from '../services/tags-api.js';
import {permissionsApi} from '../services/permissions-api.js';
import {render} from '../shell/render.js';
import {renderModelsLive} from '../components/models-live.js';
import {modelsText as t} from '../components/models-strings.js';
// DAT-248 (E6-23): only the Datacube Catalog registry. Filters, sort, view and columns of the list are the reference ones (MLX-08, MLX-10).
const fresh=()=>({registry:'catalog',id:'',panel:'overview',traceId:'',traces:[],traceError:null,signature:'inputs',version:null,query:'',items:[],detail:null,status:'loading',error:null,notice:null,dialog:null,busy:false,pending:null,canCreate:false,page:1,cursors:[null],nextCursor:null,trash:false,mine:false,sort:'modified',menu:'',menuPos:null,hideCols:[],actionMenu:null,
 filterPanel:false,certified:false,deprecated:false,domain:'',location:'',tag:'',owner:'',ownerQuery:'',ownerOptions:[],domainQuery:'',menuQuery:'',view:'list',peek:'',peekPerms:'',peekGrants:[],domains:[],locations:[],tagKeys:[],favs:new Set(),meEmail:'',auxLoaded:false});
let state=fresh(),scope='',epoch=0,reading,writing,versionReading,timer,peeking;
const identity=()=>{const s=sessionInfo.get();return JSON.stringify([s.tenantId,s.workspaceId,s.subjectId]);};
const active=()=>S.ui.route==='models'&&scope===identity();
const paint=()=>{if(active())render();};
const friendly=e=>[409,412].includes(e.status)?t.conflict:e.message||t.unavailable;
const navigate=p=>{location.hash='#/models?'+new URLSearchParams(p);};
const restart=()=>{state.page=1;state.cursors=[null];state.peek='';void loadModels();};
export function cancelModels(){epoch++;reading?.abort();writing?.abort();versionReading?.abort();registering?.abort();peeking?.abort();versionReading=null;clearTimeout(timer);state=fresh();scope='';}
/** The query of the list: only what the server filters (GET /v1/registered-models). */
export function listQuery(s){
 const q=new URLSearchParams({registry:'catalog',limit:'25',q:s.query,trash:String(s.trash),mine:String(s.mine),sort:s.sort});
 const certification=s.certified?'certified':s.deprecated?'deprecated':'';
 for(const [k,v] of [['certification',certification],['domain',s.domain],['location',s.location],['tag',s.tag],['owner',s.owner]])if(v)q.set(k,v);
 const cursor=s.cursors[s.page-1];if(cursor)q.set('cursor',cursor);
 return q;
}
// Domains of Discover, catalogs, tag keys and favorites for the filters; a refusal leaves the list empty, never the page.
async function loadAux(signal,generation){
 const quiet=p=>p.catch(e=>{if(e?.name==='AbortError')throw e;return null;});
 const [domains,catalogs,keys,favs]=await Promise.all([quiet(discoverDomains.list({signal})),quiet(catalogApi.listCatalogs({signal})),quiet(tagsApi.keys('',signal)),quiet(activityApi.favoriteKeys(signal))]).catch(()=>[]);
 if(!active()||generation!==epoch||signal.aborted)return;
 state.domains=(domains||[]).map(d=>d.name).sort((a,b)=>a.localeCompare(b));
 state.locations=(catalogs||[]).map(c=>c.name).sort((a,b)=>a.localeCompare(b));
 state.tagKeys=[...new Set([...(keys||[]).map(k=>k.key),...state.items.flatMap(m=>m.tags.map(x=>x.key))])].sort((a,b)=>a.localeCompare(b));
 state.favs=new Set([...(favs||[])].filter(k=>k.startsWith('model:')).map(k=>k.slice(6)));
 state.auxLoaded=true;paint();
}
export async function loadModels(){
 const p=S.ui.params||{},key=JSON.stringify([p.id||'',p.version||'',p.panel||'',p.trace||'']);
 if(scope!==identity()||state.viewKey!==key){const keep=state.viewKey!==undefined&&scope===identity()?{view:state.view,hideCols:state.hideCols}:{};cancelModels();scope=identity();Object.assign(state,keep,{viewKey:key,id:p.id||'',panel:p.panel||'overview',traceId:p.trace||'',versionNumber:p.version||'',meEmail:sessionInfo.get().email});}
 reading?.abort();const ctl=reading=new AbortController(),generation=epoch;state.status='loading';state.error=null;paint();void loadPeople(ctl.signal).then(()=>{if(active()&&generation===epoch&&!ctl.signal.aborted){state.ownerOptions=owners(state.ownerQuery);paint();}});
 try{
  if(state.id){const detail=(await request('/v1/registered-models/'+segment(state.id),{signal:ctl.signal})).body;const version=state.versionNumber?(await request('/v1/registered-models/'+segment(state.id)+'/versions/'+segment(state.versionNumber),{signal:ctl.signal})).body:null;if(!active()||generation!==epoch||ctl.signal.aborted)return;state.detail=detail;state.version=version;void activityApi.record('model',detail.model.ref.id);
   // Activity log (MLX-11): actual events of the template or open version; log failure does not drop the page.
   const log=await Promise.resolve().then(()=>request('/v1/registered-models/'+segment(state.id)+'/activity?'+new URLSearchParams({limit:'100',...(version?.state==='registered'?{version:String(version.number)}:{})}),{signal:ctl.signal}))
    .then(({body})=>({items:body.items,error:null}),error=>({items:[],error:friendly(error)}));
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.activity=log.items;state.activityError=log.error;
   if(state.panel==='traces'&&version?.state==='registered'){
    const query=state.traceId?'?'+new URLSearchParams({traceId:state.traceId}):'';
    const result=await Promise.resolve().then(()=>request('/v1/registered-models/'+segment(state.id)+'/versions/'+segment(String(version.number))+'/traces'+query,{signal:ctl.signal}))
     .then(({body})=>({items:body.items,error:null}),error=>({items:[],error:friendly(error)}));
    if(!active()||generation!==epoch||ctl.signal.aborted)return;
    state.traces=result.items;state.traceError=result.error;
   }
  }
  else {const {body}=await request('/v1/registered-models?'+listQuery(state),{signal:ctl.signal});if(!active()||generation!==epoch||ctl.signal.aborted)return;Object.assign(state,body);if(!state.auxLoaded)void loadAux(ctl.signal,generation);}
  if(!active()||generation!==epoch||ctl.signal.aborted)return;state.status='ready';if(p.new==='1'&&!state.id&&state.canCreate)state.dialog={kind:'create',name:typeof p.name==='string'?p.name.slice(0,256):''};
 }catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted){state.status='error';state.error=friendly(error);state.items=[];state.detail=null;state.version=null;state.dialog=null;state.canCreate=false;}}
 finally{if(reading===ctl)reading=null;paint();}
}
// Owner filter: people whose name has the typed text (the Me line stays apart, as in the reference product).
function owners(text){const q=String(text||'').trim().toLowerCase(),me=sessionInfo.get().subjectId;if(!q)return state.owner&&state.owner!==me?peopleOptions().filter(p=>p.id===state.owner):[];return peopleOptions().filter(p=>p.id!==me&&p.label.toLowerCase().includes(q)).slice(0,8);}
export function pageModelsLive(){if(scope&&scope!==identity())cancelModels();return renderModelsLive(state);}
const tagLines=tags=>(tags||[]).map(t=>t.key+'='+t.value).join('\n');
const tagList=text=>text.split('\n').filter(line=>line.trim()).map(line=>{const n=line.indexOf('=');return {key:(n<0?line:line.slice(0,n)).trim(),value:n<0?'':line.slice(n+1)};});
function open(kind,version){if(state.busy||state.pending)return;const m=state.detail?.model;if(kind!=='create'&&!m?.canEdit)return;const v=kind==='versionTags'?state.detail.versions.find(x=>x.number===version):kind==='versionDescription'?state.version:null;if((kind==='versionTags'||kind==='versionDescription')&&!v)return;state.error=null;state.actionMenu=null;state.dialog={kind,version:v?.number,name:kind==='alias'?'Champion':m?.name||'',description:(kind==='versionDescription'?v.description:m?.description)||'',tags:tagLines(v?v.tags:m?.tags),ownerSubjectId:m?.ownerSubjectId||''};paint();}
async function openDeployment(){
 if(!state.detail?.canConfigureDeployment)return;
 const ctl=reading=new AbortController(),generation=epoch;
 const dialog={kind:'deploymentJob',jobId:state.detail.deploymentJob?.id,jobs:[],loading:true};
 state.dialog=dialog;state.error=null;paint();
 try{
  const jobs=await jobsApi.list({signal:ctl.signal});
  if(active()&&generation===epoch&&state.dialog===dialog){
   const current=state.detail.deploymentJob;
   dialog.jobs=current&&!jobs.some(job=>job.id===current.id)?[current,...jobs]:jobs;
  }
 }catch(error){
  if(active()&&generation===epoch&&state.dialog===dialog&&!ctl.signal.aborted)state.error=friendly(error);
 }finally{
  if(reading===ctl)reading=null;
  if(state.dialog===dialog){dialog.loading=false;paint();}
 }
}
// Register version: experiment -> run -> model artifact, then the existing run registration route (POST /v1/tracking/runs/{run}/artifacts/{artifact}/register).
// The dialog has its own AbortController, apart from the page load; only the newest step clears the loading mark.
let registering,registerTimer;
// Closing the Register version dialog (Cancel or Esc) returns the focus to the button that opened it.
const restoreRegisterFocus=()=>{if(state.dialog?.kind==='registerVersion')queueMicrotask(()=>refocus('model-register-open'));};
const refocus=(id,end)=>{const el=document.getElementById(id);if(!el)return;el.focus();if(end&&el.setSelectionRange&&el.value)try{el.setSelectionRange(el.value.length,el.value.length);}catch{}};
async function registerStep(dialog,key,load,focusId,end){
 registering?.abort();const ctl=registering=new AbortController(),generation=epoch;
 dialog.loading=key;state.error=null;paint();refocus(focusId,end);
 try{await load(ctl.signal);}
 catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted)state.error=friendly(error);}
 finally{if(registering===ctl){registering=null;if(state.dialog===dialog){dialog.loading='';paint();refocus(focusId,end);}}}
}
const registerPage=(path,query,cursor)=>path+'?'+new URLSearchParams({limit:'25',...(query?{q:query}:{}),...(cursor?{cursor}:{})});
const registerLoaders={
 experiment:(d,signal,more)=>trackingRequest(registerPage('/v1/tracking/experiments',d.experimentQuery,more&&d.experimentNext)+'&sort=name',{signal}).then(({body})=>{const items=body.items.map(e=>({id:e.ref.id,label:e.name}));d.experiments=more?[...d.experiments,...items]:items;d.experimentNext=body.nextCursor||null;}),
 run:(d,signal,more)=>trackingRequest(registerPage('/v1/tracking/experiments/'+segment(d.experiment)+'/runs',d.runQuery,more&&d.runNext),{signal}).then(({body})=>{const items=body.items.map(r=>({id:r.ref.id,label:r.name||r.ref.id}));d.runs=more?[...d.runs,...items]:items;d.runNext=body.nextCursor||null;}),
 artifact:(d,signal)=>trackingRequest('/v1/tracking/runs/'+segment(d.run),{signal}).then(({body})=>{d.runRevision=body.run.revision;d.artifacts=body.artifacts.filter(a=>a.state==='available'&&a.canRegister).map(a=>({id:a.id,label:a.label||a.id}));}),
};
function openRegister(){
 if(!state.detail?.model.canEdit)return;
 const dialog={kind:'registerVersion',experiments:[],experiment:'',experimentQuery:'',experimentNext:null,runs:[],run:'',runQuery:'',runNext:null,artifacts:[],artifact:'',runRevision:0,loading:''};
 state.dialog=dialog;state.actionMenu=null;state.error=null;paint();
 void registerStep(dialog,'experiment',signal=>registerLoaders.experiment(dialog,signal),'model-experimentQuery');
}
function pickRegister(key,value){
 const d=state.dialog;if(d?.kind!=='registerVersion')return;
 if(key==='experimentQuery'||key==='runQuery'){
  d[key]=value.slice(0,128);clearTimeout(registerTimer);
  const kind=key==='runQuery'?'run':'experiment';
  registerTimer=setTimeout(()=>{if(state.dialog===d){if(kind==='experiment')Object.assign(d,{experiment:'',runs:[],run:'',runQuery:'',artifacts:[],artifact:''});if(kind==='run')Object.assign(d,{run:'',artifacts:[],artifact:''});void registerStep(d,kind,signal=>registerLoaders[kind](d,signal),'model-'+key,true);}},250);
  return;
 }
 d[key]=value;
 if(key==='experiment')Object.assign(d,{runs:[],run:'',runNext:null,runQuery:'',artifacts:[],artifact:''});
 if(key==='run')Object.assign(d,{artifacts:[],artifact:''});
 if(key==='artifact'){paint();refocus('model-artifact');return;}
 const next=key==='experiment'?'run':'artifact';
 void registerStep(d,next,signal=>registerLoaders[next](d,signal),'model-'+next);
}
function registerMore(kind){
 const d=state.dialog;if(d?.kind!=='registerVersion'||d.loading||!(kind==='run'?d.runNext:d.experimentNext))return;
 void registerStep(d,kind,signal=>registerLoaders[kind](d,signal,true),'model-'+kind);
}
async function openPrediction(){
 const endpoint=state.version?.serving?.endpoint;
 if(!endpoint||!state.version.serving.enabled)return;
 const ctl=reading=new AbortController(),generation=epoch;
 const dialog={kind:'predict',loading:true,instances:'',result:null};
 state.dialog=dialog;state.error=null;paint();
 try{
  const {body}=await registeredEndpoint(endpoint.id,ctl.signal);
  if(active()&&generation===epoch&&state.dialog===dialog&&!ctl.signal.aborted){
   dialog.endpoint=body;
   dialog.instances=JSON.stringify([body.features.map(()=>0)]);
  }
 }catch(error){
  if(active()&&generation===epoch&&state.dialog===dialog&&!ctl.signal.aborted)state.error=friendly(error);
 }finally{
  if(reading===ctl)reading=null;
  if(state.dialog===dialog){dialog.loading=false;paint();}
 }
}
function command(){
 const d=state.dialog,m=state.detail?.model;
 if(d?.kind==='create'){if(!d.name.trim())throw Error(t.nameInvalid);return {path:'/v1/registered-models',body:{registry:'catalog',name:d.name.trim()},create:true};}
 if(d?.kind==='predict'){
  if(d.endpoint?.state!=='ready')throw Error(t.unavailable);
  let instances;
  try{instances=JSON.parse(d.instances);}catch{throw Error(t.predictionInputInvalid);}
  const endpoint=d.endpoint.ref;
  return {endpointId:endpoint.id,body:{instances},revision:Number(endpoint.version.slice(1))};
 }
 if(!m?.canEdit)throw Error(t.unavailable);
 if(d?.kind==='registerVersion'){
  if(!d.artifact||d.loading||!d.runRevision)throw Error(t.unavailable);
  return {path:'/v1/tracking/runs/'+segment(d.run)+'/artifacts/'+segment(d.artifact)+'/register',body:{modelId:m.ref.id,modelRevision:m.revision},revision:d.runRevision,tracking:true};
 }
 if(d?.kind==='deploymentJob'&&(d.loading||d.jobId===undefined))throw Error(t.chooseDeploymentJob);
 if(d?.kind==='importPortable'){
  let portable;
  try{portable=JSON.parse(d.portable);}catch{throw Error(t.portableInvalid);}
  return {path:'/v1/registered-models/'+segment(m.ref.id)+'/versions',body:{portable},revision:m.revision,importPortable:true};
 }
 const body=d?.kind==='serveVersion'?{op:'serveVersion',version:Number(d.version),enabled:d.enabled}:d?.kind==='deploymentJob'?{op:'deploymentJob',jobId:d.jobId||null}:d?.kind==='edit'?{op:'update',description:d.description,tags:tagList(d.tags)}:d?.kind==='versionTags'?{op:'versionTags',version:d.version,tags:tagList(d.tags)}:d?.kind==='versionDescription'?{op:'versionDescription',version:d.version,description:d.description}:d?.kind==='changeOwner'?{op:'owner',ownerSubjectId:d.ownerSubjectId}:d?.kind==='rename'?{op:'update',name:d.name.trim()}:d?.kind==='alias'?{op:'alias',name:d.name.trim(),version:state.version.number}:d?.kind==='trash'?{op:'trash'}:null;
 if(!body)throw Error(t.unavailable);return {path:'/v1/registered-models/'+segment(m.ref.id)+'/commands',body,revision:m.revision,id:m.ref.id};
}
async function submit(explicit){
 if(state.busy)return;try{state.pending??={...(explicit||command()),key:crypto.randomUUID()};}catch(error){state.error=friendly(error);paint();return;}
 const cmd=state.pending,ctl=writing=new AbortController(),generation=epoch;state.busy=true;state.error=null;paint();
 try{const options={method:'POST',body:cmd.body,key:cmd.key,...(cmd.revision?{etag:'"'+cmd.revision+'"'}:{}),signal:ctl.signal};
 const {body}=await (cmd.endpointId?predictRegisteredEndpoint(cmd.endpointId,options):(cmd.tracking?trackingRequest:request)(cmd.path,options));if(!active()||generation!==epoch||ctl.signal.aborted)return;state.pending=null;
 if(cmd.endpointId){state.dialog.result=body;return;}
 state.dialog=null;
 if(cmd.body.op==='trash'||cmd.body.op==='restore'){if(cmd.body.op==='restore'){state.trash=false;state.page=1;state.cursors=[null];}if(state.id)navigate({});else await loadModels();}else if(cmd.create)navigate({id:body.ref.id});else if(cmd.importPortable)navigate({id:body.model.id,version:String(body.number)});else await loadModels();}
 catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted){state.error=cmd.tracking&&[409,412].includes(error.status)?t.registerConflict:friendly(error);if(error.status&&error.status<500)state.pending=null;else state.error=t.uncertain;}}
 finally{if(writing===ctl){writing=null;state.busy=false;paint();}}
}
const at=(el,menu)=>{const b=el.getBoundingClientRect(),top=Math.min(b.bottom+4,innerHeight-270);return menu==='domain'?{top,left:Math.max(8,Math.min(b.left,innerWidth-310))}:{top,right:Math.max(8,innerWidth-b.right)};};
// Preview panel: the grants of the model's schema, the ones the model follows (GET /v1/permissions/schema/{catalog.schema}).
async function peek(id){
 peeking?.abort();const m=state.items.find(x=>x.ref.id===id);state.peek=m?id:'';state.peekGrants=[];state.peekPerms=m?'loading':'';paint();if(!m)return;
 const ctl=peeking=new AbortController(),generation=epoch;
 try{await loadPeople(ctl.signal);const body=await permissionsApi.get('schema',m.location,ctl.signal);if(!active()||generation!==epoch||ctl.signal.aborted||state.peek!==id)return;state.peekGrants=body.grants.filter(g=>g.level).slice(0,5).map(g=>({principal:g.principal.displayName||g.principal.id,level:g.level}));state.peekPerms='ready';}
 catch{if(active()&&generation===epoch&&!ctl.signal.aborted&&state.peek===id)state.peekPerms='error';}
 finally{if(peeking===ctl)peeking=null;paint();}
}
async function share(location,el){const {openItemShare}=await import('./permissions.js');openItemShare({kind:'schema',id:location,name:location,link:'#/catalog?schema='+encodeURIComponent(location)},el);}
async function favorite(id){const on=!state.favs.has(id);try{await activityApi.setFavorite('model',id,on);if(!active())return;if(on)state.favs.add(id);else state.favs.delete(id);}catch(e){if(active())state.error=friendly(e);}paint();}
function listAction(a,el){
 const k=el.dataset.key;
 if(a==='mrToggle'&&k==='mine'){state.mine=!state.mine;restart();return true;}
 if(a==='mrToggle'&&k==='certified'){state.certified=!state.certified;if(state.certified)state.deprecated=false;restart();return true;}
 if(a==='mrMenu'||a==='mrColMenu'){const menu=el.dataset.menu||'cols';state.menu=state.menu===menu?'':menu;state.menuQuery='';state.menuPos=at(el,menu);paint();return true;}
 if(a==='mrMenuClose'){state.menu='';paint();return true;}
 if(a==='mrPickSort'&&['relevance','name','modified'].includes(el.dataset.value)){state.sort=el.dataset.value;state.menu='';restart();return true;}
 if(a==='mrPickView'){state.view=el.dataset.value==='detail'?'detail':'list';state.menu='';state.peek='';paint();return true;}
 if(a==='mrColToggle'&&k&&k!=='name'){state.hideCols=state.hideCols.includes(k)?state.hideCols.filter(x=>x!==k):[...state.hideCols,k];paint();return true;}
 if(a==='mrPickDomain'){const d=el.dataset.value||'';state.domain=state.domain===d?'':d;state.menu='';restart();return true;}
 if(a==='mrFilters'){state.filterPanel=!state.filterPanel;paint();return true;}
 if(a==='mrPillsNext'){const row=el.closest('.mdl-pills');row?.scrollBy?.({left:row.clientWidth*0.8,behavior:'smooth'});return true;}
 if(a==='mrPeek'){if(state.peek===el.dataset.id){state.peek='';paint();}else void peek(el.dataset.id);return true;}
 if(a==='mrPeekClose'){peeking?.abort();state.peek='';paint();return true;}
 if(a==='mrFav'){if(el.dataset.id)void favorite(el.dataset.id);return true;}
 if(a==='mrManage'){const m=state.items.find(x=>x.ref.id===el.dataset.id);if(m)void share(m.location,el);return true;}
 if(a==='mrFeedback'){void import('./catalog-menus.js').then(({CMA})=>CMA.catalogFeedbackOpen(el));return true;}
 return false;
}
document.addEventListener('click',event=>{
 if(!active()||!event.target.closest('[data-models-live]'))return;const el=event.target.closest('[data-models-a]');if(!el||el.tagName==='A'&&!el.matches('[role="link"]'))return;event.preventDefault();event.stopImmediatePropagation();if(el.disabled)return;const a=el.dataset.modelsA;
 if(a==='submit'){void submit();return;}if(state.busy||state.pending)return;
 if(['refresh','mrRetry'].includes(a)){void loadModels();return;}
 if(a==='actions'){const b=el.getBoundingClientRect();state.actionMenu={top:b.bottom+4,right:innerWidth-b.right};paint();return;}if(a==='actionsClose'){state.actionMenu=null;paint();return;}
 if(a==='traceSearch'&&state.version){
  const trace=state.traceId.trim();
  navigate({id:state.id,version:String(state.version.number),panel:'traces',...(trace?{trace}: {})});
  return;
 }
 if(a==='importPortable'){
  if(!state.detail?.model.canEdit)return;
  state.actionMenu=null;state.dialog={kind:'importPortable',portable:''};state.error=null;paint();return;
 }
 if(a==='predict'){void openPrediction();return;}
 if(a==='registerVersion'){openRegister();return;}
 if(a==='registerMore'){registerMore(el.dataset.value==='run'?'run':'experiment');return;}
 if(a==='serveVersion'){
  const versions=state.version?[state.version]:state.detail.versions.filter(v=>v.state==='registered');
  if(!state.detail.model.canEdit||!versions.length)return;
  state.dialog={kind:'serveVersion',version:String(versions[0].number),versions,enabled:!state.version?.serving?.enabled};state.error=null;paint();return;
 }
 if(a==='deploymentJob'){void openDeployment();return;}
 if(a==='mrNew'){open('create');return;}if(a==='versionTags'){open('versionTags',Number(el.dataset.version));return;}if(['rename','edit','alias','trash','versionDescription'].includes(a)){open(a);return;}if(a==='changeOwner'){open('changeOwner');return;}
 if(a==='share'){const m=state.detail?.model;if(m)void share(m.location,el);return;}
 if(listAction(a,el))return;
 if(a==='close'){restoreRegisterFocus();registering?.abort();state.dialog=null;state.error=null;}
 else if(a==='signature')state.signature=el.dataset.value==='outputs'?'outputs':'inputs';
 else if(a==='mrClear'){state.query='';restart();return;}
 else if(a==='mrPage'){const page=Number(el.dataset.value);if(page===state.page+1&&state.nextCursor){state.cursors[state.page]=state.nextCursor;state.page++;}else if(page===state.page-1&&page>=1)state.page--;else return;state.peek='';void loadModels();return;}
 else if(a==='aliasRemove'){const m=state.detail.model;void submit({path:'/v1/registered-models/'+segment(m.ref.id)+'/commands',body:{op:'alias',name:el.dataset.name,version:null},revision:m.revision});return;}
 else if(a==='mrRestore'){const m=state.items.find(m=>m.ref.id===el.dataset.id);if(m?.canEdit)void submit({path:'/v1/registered-models/'+segment(m.ref.id)+'/commands',body:{op:'restore'},revision:m.revision});return;}
 else if(a==='showTrash'){state.trash=!state.trash;restart();return;}
 else if(a==='versionsNext'){if(versionReading||!state.detail?.nextVersionsCursor)return;const generation=epoch,id=state.id,cursor=state.detail.nextVersionsCursor,ctl=versionReading=new AbortController();void(async()=>{try{const result=(await request('/v1/registered-models/'+segment(id)+'/versions?'+new URLSearchParams({cursor}),{signal:ctl.signal})).body;if(!active()||generation!==epoch||ctl.signal.aborted||state.id!==id||state.detail?.nextVersionsCursor!==cursor)return;state.detail.versions.push(...result.items);state.detail.nextVersionsCursor=result.nextCursor;paint();}catch(e){if(active()&&generation===epoch&&!ctl.signal.aborted){state.error=friendly(e);paint();}}finally{if(versionReading===ctl)versionReading=null;}})();return;}
 paint();
},true);
// Filters of the panel (checkbox, select) and the search boxes of the panel and of the Domain menu.
function filterInput(el){
 const k=el.dataset.key,on=el.type==='checkbox'?el.checked:null;
 if(k==='mine'){state.mine=on;}
 else if(k==='certified'){state.certified=on;if(on)state.deprecated=false;}
 else if(k==='deprecated'){state.deprecated=on;if(on)state.certified=false;}
 else if(k==='owner'){state.owner=on?el.value:'';}
 else if(k==='domain'){state.domain=on?el.value:'';}
 else if(k==='location'&&(el.value===''||state.locations.includes(el.value)))state.location=el.value;
 else if(k==='tag'&&(el.value===''||state.tagKeys.includes(el.value)))state.tag=el.value;
 else return;
 restart();
}
document.addEventListener('input',event=>{if(!active()||!event.target.closest('[data-models-live]'))return;const el=event.target,key=el.dataset.modelsIn;if(!key)return;event.stopImmediatePropagation();if(state.busy||state.pending)return;
 if(key==='query'){state.query=el.value.slice(0,256);state.page=1;state.cursors=[null];clearTimeout(timer);timer=setTimeout(()=>{if(active())void loadModels();},250);}
 else if(key==='traceId')state.traceId=el.value.slice(0,128);
 else if(key==='mrFilter')filterInput(el);
 else if(key==='mrOwnerQuery'){state.ownerQuery=el.value.slice(0,128);state.ownerOptions=owners(state.ownerQuery);paint();}
 else if(key==='mrDomainQuery'){state.domainQuery=el.value.slice(0,128);paint();}
 else if(key==='mrMenuQuery'){state.menuQuery=el.value.slice(0,128);paint();}
 else if(state.dialog?.kind==='registerVersion'&&['experiment','run','artifact','experimentQuery','runQuery'].includes(key))pickRegister(key,el.value);
 else if(state.dialog&&['name','description','tags','jobId','version','instances','portable','ownerSubjectId'].includes(key)){state.dialog[key]=el.value;if(key==='jobId')paint();}},true);

document.addEventListener('keydown',event=>{if(!active()||event.key!=='Escape'||state.busy||state.pending)return;if(state.dialog||state.actionMenu||state.menu||state.peek){restoreRegisterFocus();registering?.abort();event.preventDefault();state.dialog=null;state.actionMenu=null;state.menu='';state.peek='';paint();}});
