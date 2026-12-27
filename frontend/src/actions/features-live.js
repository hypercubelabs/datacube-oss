import {loadPeople} from '../services/people.js';
import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {featureRequest,segment} from '../services/features-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {renderFeaturesLive} from '../components/features-live.js';
import {featureText as t} from '../components/feature-strings.js';
const fresh=()=>({status:'loading',id:'',kind:'table',query:'',sort:'relevance',catalog:'',tag:'',mine:false,viewCatalog:'',viewSchema:'',catalogOptions:[],schemaOptions:[],tagOptions:[],pop:'',popQuery:'',popPos:{top:0,left:0,right:0,width:220},banner:true,items:[],page:1,cursors:[null],nextCursor:null,detail:null,consumers:[],consumerCursor:null,error:null});
export const newFeaturesState=fresh;
let state=fresh(),identity='',generation=0,read,more,timer;
const who=()=>{const v=sessionInfo.get();return JSON.stringify([v.tenantId,v.workspaceId,v.subjectId]);};
const active=()=>S.ui.route==='features'&&who()===identity;
const current=(g,ctl)=>active()&&g===generation&&!ctl.signal.aborted;
const paint=()=>{if(active())render();};
export function cancelFeatures(){generation++;read?.abort();more?.abort();clearTimeout(timer);identity='';state=fresh();}
export const pageFeaturesLive=()=>{if(identity&&identity!==who())cancelFeatures();return renderFeaturesLive(state);};
const reset=()=>{state.page=1;state.cursors=[null];};
export async function loadFeatures(){
 const p=S.ui.params||{},id=p.id||p.service||'',key=JSON.stringify([id,p.mode||'']);if(identity!==who()||state.viewKey!==key){cancelFeatures();identity=who();state.viewKey=key;state.id=id;state.kind=p.mode==='views'?'view':'table';}
 read?.abort();more?.abort();const ctl=read=new AbortController(),g=++generation;state.status='loading';state.error=null;paint();void loadPeople(ctl.signal).then(()=>{if(current(g,ctl))paint();});
 try{
  if(state.id){const detail=(await featureRequest('/v1/features/'+segment(state.id),{signal:ctl.signal})).body,consumers=detail.kind==='service'?{items:[],nextCursor:null}:(await featureRequest('/v1/features/'+segment(state.id)+'/consumers?limit=25',{signal:ctl.signal})).body;if(!current(g,ctl))return;Object.assign(state,{detail,consumers:consumers.items,consumerCursor:consumers.nextCursor});}
  else{
   const catalogs=await catalogApi.listCatalogs({signal:ctl.signal});if(!current(g,ctl))return;const catalogOptions=catalogs.map(c=>c.name);const schemas=state.viewCatalog?await catalogApi.listSchemas(state.viewCatalog,ctl.signal):[];if(!current(g,ctl))return;
   const q=new URLSearchParams({kind:state.kind,limit:'25',q:state.query,mine:String(state.mine),catalog:state.kind==='view'?state.viewCatalog:state.catalog,schema:state.kind==='view'?state.viewSchema:'',tag:state.tag,sort:state.sort}),cursor=state.cursors[state.page-1];if(cursor)q.set('cursor',cursor);
   const page=state.kind==='view'&&(!state.viewCatalog||!state.viewSchema)?{items:[],nextCursor:null}:(await featureRequest('/v1/features?'+q,{signal:ctl.signal})).body;if(!current(g,ctl))return;Object.assign(state,page,{catalogOptions,schemaOptions:schemas.map(s=>s.name),tagOptions:[...new Set(page.items.flatMap(d=>d.tags.map(t=>t.key)))],detail:null});
  }
  state.status='ready';
 }catch(error){if(current(g,ctl)){state.status='error';state.error=error.message||t.unavailable;state.items=[];state.detail=null;state.consumers=[];state.catalogOptions=[];state.schemaOptions=[];state.tagOptions=[];}}
 finally{if(read===ctl)read=null;paint();}
}
async function consumersMore(){if(more||!state.detail||!state.consumerCursor)return;const ctl=more=new AbortController(),g=generation,id=state.id;try{const data=(await featureRequest('/v1/features/'+segment(id)+'/consumers?'+new URLSearchParams({limit:'25',cursor:state.consumerCursor}),{signal:ctl.signal})).body;if(current(g,ctl)&&state.id===id){state.consumers.push(...data.items);state.consumerCursor=data.nextCursor;}}catch(error){if(current(g,ctl)){state.error=error.message||t.unavailable;if([403,404].includes(error.status)){state.status='error';state.detail=null;state.consumers=[];}}}finally{if(more===ctl)more=null;paint();}}
document.addEventListener('click',event=>{if(!active()||!event.target.closest('[data-features-live]'))return;const el=event.target.closest('[data-feature-a]');if(!el||el.disabled||el.getAttribute('aria-disabled')==='true')return;event.preventDefault();event.stopImmediatePropagation();const a=el.dataset.featureA;
 if(['refresh','ftRetry'].includes(a)){void loadFeatures();return;}if(a==='consumersMore'){void consumersMore();return;}if(a==='ftMode'){location.hash='#/features'+(el.dataset.value==='view'?'?mode=views':'');return;}
 if(a==='ftDismiss')state.banner=false;else if(a==='ftPop'){if(!['catalog','tag','sort','perm'].includes(el.dataset.pop))return;state.pop=state.pop===el.dataset.pop?'':el.dataset.pop;const r=el.getBoundingClientRect();state.popPos={top:r.bottom+4,left:r.left,right:16,width:r.width};}
 else if(a==='ftPopClose')state.pop='';else if(a==='ftMineToggle'){state.mine=!state.mine;reset();void loadFeatures();return;}
 else if(a==='ftPick'&&['catalog','tag'].includes(el.dataset.key)){state[el.dataset.key]=state[el.dataset.key]===el.dataset.value?'':el.dataset.value;state.pop='';reset();void loadFeatures();return;}
 else if(a==='ftPick'&&el.dataset.key==='sort'&&['relevance','popularity'].includes(el.dataset.value)){state.sort=el.dataset.value;state.pop='';reset();void loadFeatures();return;}
 else if(a==='ftFeedback'){void import('./catalog-menus.js').then(({CMA})=>CMA.catalogFeedbackOpen(el));return;}
 else if(a==='ftSearchGo'){reset();void loadFeatures();return;}
 else if(a==='ftPage'){const n=Number(el.dataset.value);if(n===state.page+1&&state.nextCursor){state.cursors[state.page]=state.nextCursor;state.page=n;}else if(n===state.page-1&&n>0)state.page=n;else return;void loadFeatures();return;}paint();},true);
function input(event){if(!active()||!event.target.closest('[data-features-live]'))return;const el=event.target,k=el.dataset.featureIn;if(!k||el.disabled)return;event.stopImmediatePropagation();if(k==='ftQuery'){state.query=el.value.slice(0,1024);clearTimeout(timer);timer=setTimeout(()=>{if(active()){reset();void loadFeatures();}},250);return;}if(k==='ftPopQuery'){state.popQuery=el.value.slice(0,256);paint();focus('[data-feature-in="ftPopQuery"]');return;}if(k==='catalog'){state.viewCatalog=el.value;state.viewSchema='';}else if(k==='schema')state.viewSchema=el.value;else return;reset();void loadFeatures();}
document.addEventListener('input',input,true);document.addEventListener('change',event=>{if(event.target.tagName==='SELECT')input(event);},true);
