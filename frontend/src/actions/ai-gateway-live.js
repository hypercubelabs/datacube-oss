import {modelBody,servingApi,servingError,GATEWAY_VENDORS,gatewayOf,gatewayDraft,gatewayCheck} from '../services/serving-api.js';
import {cancelServing, loadServing, servingState} from './serving-real.js';
import {toast} from '../ui/toast.js';
import {t as tr} from '../core/i18n.js';
import {documentAgentRequest} from '../services/document-agents-api.js';
import {skillsApi} from '../services/catalog-skills-api.js';
import {mcpApi} from '../services/tess-mcp-api.js';
import {connectorsApi} from '../services/tess-connectors-api.js';
import {openSkillCreate} from './catalog-skills.js';
import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {request,segment} from '../real/api.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {friendlyError} from '../real/friendly.js';
import {renderGatewayLive,sourceId} from '../components/ai-gateway-live.js';
import {aiUsageApi} from '../services/ai-usage-api.js';
import {gatewayText as t} from '../components/gateway-strings.js';
import {MODEL_PANELS,PERIODS,governanceRequest} from '../components/ai-gateway-model.js';
import {loadPeople} from '../services/people.js';
import {agentText} from '../components/ai-gateway-coding-agents.js';
import {CODING_AGENTS} from '../services/coding-agents.js';

const empty=()=>({models:[],providers:[],policies:[],sources:[],canCreateProvider:false,canCreateModel:false});
const fresh=()=>({period:'7d',gov:null,activity:null,budgets:null,docAgents:null,traces:null,agentConfig:null,codingAgents:null,codingAgent:'claude-code',codingModels:{},live:true,tab:'models',id:'',panel:'overview',code:'curl',create:'',query:'',owner:'',location:'',tracking:'',inference:'',rate:'',filtersOpen:false,bannerClosed:false,status:'loading',error:null,notice:null,registry:empty(),agents:[],agentCursor:null,skills:[],mcps:[],connectors:[],sort:'modified',view:'list',detail:null,externalForm:{name:'',provider:'',model:'',contextTokens:'',inputPrice:'0',outputPrice:'0'},createForm:{name:'',query:'',model:''},providerForm:{name:'',vendor:'OpenAI',endpoint:'https://api.openai.com/v1',region:'',apiKey:'',retention:'provider_policy'},busy:false,pending:null});
let state=fresh(),scope='',epoch=0,reading,writing,timer;
const identity=()=>{const s=sessionInfo.get();return JSON.stringify([s.tenantId,s.workspaceId,s.subjectId]);};
const active=()=>S.ui.route==='ai-gateway'&&scope===identity();
const paint=()=>{if(active())render();};
const navigate=p=>{location.hash='#/ai-gateway?'+new URLSearchParams(p);};
const nameUsed=error=>error.status===409&&error.details?.some(d=>d.field==='id');
const friendly=error=>nameUsed(error)?tr('gateway.nameUsed'):error.status===403?t.denied:[409,412].includes(error.status)?t.conflict:error.message||t.unavailable;
export function cancelGateway(){
 if(state.tab==='endpoints')cancelServing();
 epoch++;reading?.abort();writing?.abort();reading=null;writing=null;clearTimeout(timer);state=fresh();scope='';
}
export async function loadGateway({moreAgents=false}={}){
 const params=S.ui.params||{},tab=['endpoints','providers','agents','skills','mcps','traces','agent-config','coding-agents'].includes(params.tab)?params.tab:'models';
 const next=JSON.stringify([tab,params.id||'',params.create||'',params.provider||'']);
 if(scope!==identity()||state.viewKey!==next){cancelGateway();scope=identity();Object.assign(state,{tab,id:params.id||'',create:['model','provider','external'].includes(params.create)?params.create:'',viewKey:next});}
 if(tab==='endpoints')return loadServing();
 if(params.provider&&state.create==='external'&&!state.externalForm.provider)state.externalForm.provider=params.provider;
 state.panel=MODEL_PANELS.includes(params.panel)?params.panel:'overview';
 reading?.abort();const ctl=reading=new AbortController(),generation=epoch;state.status='loading';state.error=null;paint();
 try{
  if(tab==='traces'){
   const keep=state.traces?.filter;
   const [gateway,docs]=await Promise.allSettled([request('/v1/ai-gateway/invocations?limit=100',{signal:ctl.signal}),documentAgentRequest('/v1/document-agents/traces',{signal:ctl.signal})]);
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.traces={status:'ready',filter:keep??{source:'',status:'',query:''},selected:'',gateway:gateway.status==='fulfilled'?gateway.value.body:null,docs:docs.status==='fulfilled'?docs.value.body:null,gatewayError:gateway.status==='rejected'?friendly(gateway.reason):'',docsError:docs.status==='rejected'?friendly(docs.reason):'',partial:gateway.status==='fulfilled'&&gateway.value.body.partial};
   state.status='ready';return;
  }
  if(tab==='agent-config'){
   const [{body}]=await Promise.all([documentAgentRequest('/v1/document-agents?limit=50&sort=name&mine=false&trash=false',{signal:ctl.signal}),loadPeople(ctl.signal)]);
   const [storage,specs]=await Promise.all([documentAgentRequest('/v1/document-agents/trace-storage',{signal:ctl.signal}).then(r=>r.body,()=>null),Promise.all(body.items.map(agent=>agent.latestVersion?documentAgentRequest('/v1/document-agents/'+segment(agent.ref.id)+'/versions/'+agent.latestVersion,{signal:ctl.signal}).then(r=>r.body.spec,()=>null):null))]);
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.agentConfig={status:'ready',items:body.items.map((agent,i)=>({agent,spec:specs[i]})),storage};
   state.status='ready';return;
  }
  if(tab==='coding-agents'){
   const {body}=await request('/v1/ai-gateway/coding-agents',{signal:ctl.signal});
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.codingAgents=body.items;state.status='ready';return;
  }
  if(tab==='agents'){
   const query=new URLSearchParams({limit:'25',q:state.query,sort:'modified',mine:'false',trash:'false'});
   if(moreAgents&&state.agentCursor)query.set('cursor',state.agentCursor);
   else {state.agents=[];state.agentCursor=null;}
   const {body}=await documentAgentRequest('/v1/document-agents?'+query,{signal:ctl.signal});
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.agents=[...state.agents,...body.items];state.agentCursor=body.nextCursor;
   state.status='ready';return;
  }
  if(tab==='skills'){
   const items=await skillsApi.list({q:state.query.trim()||undefined,owner:state.owner==='mine'?'me':undefined});
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.skills=items;state.status='ready';return;
  }
  if(tab==='mcps'){
   const [servers,connectors]=await Promise.all([mcpApi.servers().finally(()=>loadPeople(ctl.signal)),connectorsApi.list().then(r=>({...r,failed:false}),()=>({items:[],failed:true}))]);
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.mcps=servers.items;state.connectors=connectors.items;state.connectorsError=connectors.failed;state.status='ready';return;
  }
  const {body}=await request('/v1/ai-gateway/registry'+(!state.create&&!state.id&&state.query?'?q='+encodeURIComponent(state.query):''),{signal:ctl.signal});
  if(!active()||generation!==epoch||ctl.signal.aborted)return;
  state.canReadSystem=await aiUsageApi.tables(ctl.signal).then(items=>items.length>0,()=>false);
  if(!active()||generation!==epoch||ctl.signal.aborted)return;
  state.registry=body;state.createForm.model=body.sources.some(source=>sourceId(source)===state.createForm.model)?state.createForm.model:body.sources[0]?sourceId(body.sources[0]):'';
  if(state.id&&state.tab==='models'){const detail=(await request('/v1/ai-gateway/models/'+segment(state.id),{signal:ctl.signal})).body;if(!active()||generation!==epoch||ctl.signal.aborted)return;state.detail=detail;}
  if(state.id&&state.tab==='providers'&&!body.providers.some(p=>p.ref.id===state.id))throw Error(t.unavailable);
  if(!active()||generation!==epoch||ctl.signal.aborted)return;
  state.status='ready';
  if(state.id&&state.tab==='models')void loadPanelData(ctl,generation);
 }catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted){state.status='error';state.error=friendly(error);state.detail=null;state.registry=empty();state.agents=[];state.agentCursor=null;}}
 finally{if(reading===ctl)reading=null;paint();}
}
// Data of the model tabs (metrics, lineage, budgets), read after the page itself is ready; each tab shows its own loading and error.
async function loadActivity(ctl,generation){
 state.activity={status:'loading'};paint();
 try{
  const {body}=await request('/v1/ai-gateway/models/'+segment(state.id)+'/activity?period='+state.period,{signal:ctl.signal});
  if(!active()||generation!==epoch||ctl.signal.aborted)return;
  state.activity={status:'ready',...body};
 }catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted)state.activity={status:'error',error:friendly(error)};}
 paint();
}
async function loadPanelData(ctl,generation){
 const panel=state.panel,id=state.id;
 if(['metrics','lineage','budgets'].includes(panel))await loadActivity(ctl,generation);
 if(panel==='lineage'){
  state.docAgents={status:'loading'};paint();
  try{
   const {body}=await documentAgentRequest('/v1/document-agents/traces',{signal:ctl.signal});
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   const seen=new Map();for(const trace of body.items)if(trace.model.id===id&&!seen.has(trace.agent.id))seen.set(trace.agent.id,trace);
   state.docAgents={status:'ready',items:[...seen.values()]};
  }catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted)state.docAgents={status:'error',error:friendly(error)};}
  paint();
 }
 if(panel==='governance')await loadGovernance(ctl,generation,id);
 if(panel==='budgets'){
  state.budgets={status:'loading'};paint();
  try{
   const {body}=await request('/v1/budgets',{signal:ctl.signal});
   if(!active()||generation!==epoch||ctl.signal.aborted)return;
   state.budgets={status:'ready',items:body.items};
  }catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted)state.budgets=error.status===404||error.status===403?{status:'denied'}:{status:'error',error:friendly(error)};}
  paint();
 }
}
// Governance tab: the 'serving' routing policy (with its etag) holds rules.gateway[model id]; the form edits a draft of this model's entry.
async function loadGovernance(ctl,generation,id){
 state.gov={status:'loading'};paint();
 try{
  const policy=await servingApi.policy(ctl.signal);
  if(!active()||generation!==epoch||ctl.signal.aborted)return;
  state.gov=policy?.allowedModels.some(ref=>ref.id===id)?{status:'ready',policy,draft:gatewayDraft(gatewayOf(policy,id)),error:null,busy:false}:{status:'unserved'};
 }catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted)state.gov={status:'error',error:servingError(error)};}
 paint();
}
// Saving makes a new version of the serving policy (If-Match); the other models' entries and the served entities stay as they were.
async function saveGovernance(){
 const g=state.gov,generation=epoch;
 if(g?.status!=='ready'||g.busy||gatewayCheck(g.draft))return;
 g.busy=true;g.error=null;paint();
 try{
  const {body,etag}=governanceRequest(g,state.id);await servingApi.savePolicy(body,etag);
  if(!active()||generation!==epoch)return;
  toast(tr('gateway.model.govSaved'));state.gov=null;await loadGateway();
 }catch(error){if(active()&&generation===epoch){g.busy=false;g.error=servingError(error);paint();}}
}
export function pageGatewayLive(){
 if(scope&&scope!==identity())cancelGateway();
 const endpoints=state.tab==='endpoints' ? servingState() : undefined;
 return renderGatewayLive(state,endpoints);
}
function modelCommand(){
 const id=state.createForm.name.trim();if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,109}$/.test(id))throw Error(t.name);
 const selected=state.registry.sources.find(source=>sourceId(source)===state.createForm.model);if(!selected)throw Error(t.empty);
 const policy=state.registry.policies.find(p=>p.ref.id===selected.policy);if(!policy)throw Error(t.unavailable);
 return {path:'/v1/ai-gateway/models',body:{id,sourceModel:selected.model,sourcePolicy:policy.ref}};
}
function externalCommand(){
 const f=state.externalForm,id=f.name.trim();
 if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,109}$/.test(id))throw Error(t.name);
 const provider=state.registry.providers.find(p=>p.ref.id===f.provider&&p.allowed);
 if(!provider)throw Error(tr('gateway.externalNoProvider'));
 return {path:'/v1/ai-gateway/external-models',body:modelBody({name:id,provider:provider.ref,providerModelId:f.model,contextTokens:f.contextTokens,inputPerMillion:f.inputPrice,outputPerMillion:f.outputPrice})};
}
function providerCommand(){
 const f=state.providerForm,id=f.name.trim();if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(id))throw Error(t.name);
 const region=f.region.trim();if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(region))throw Error(t.region);
 const local=GATEWAY_VENDORS[f.vendor]?.kind==='local',badUrl=local?tr('gateway.localEndpoint'):t.endpoint;
 if(!local&&!/^[\x21-\x7e]{1,4096}$/.test(f.apiKey))throw Error(t.key);
 let url;try{url=new URL(f.endpoint);}catch{throw Error(badUrl);}
 if(!(local?['http:','https:']:['https:']).includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error(badUrl);
 if(local)return {path:'/v1/providers',body:{id,kind:'local',endpoint:url.href.replace(/\/$/,''),regions:[region],retention:'none',allowed:true}};
 return {path:'/v1/providers',body:{id,kind:'hosted',endpoint:url.href.replace(/\/$/,''),regions:[region],retention:f.retention,allowed:true,apiKey:f.apiKey}};
}
// A provider address outside the list of the installation: the person needs to know which address an administrator must allow, and where.
function providerRefusal(error,cmd){
 if(cmd.kind!=='provider'||error.status!==400||!error.details?.some(d=>d.field==='body.endpoint'&&d.reason==='denied'))return '';
 const url=new URL(cmd.body.endpoint),local=cmd.body.kind==='local';
 return tr(local?'gateway.localHostDenied':'gateway.hostDenied',{host:local?`${url.hostname}:${url.port||(url.protocol==='https:'?443:80)}`:url.hostname});
}
async function submit(kind){
 if(state.busy)return;
 try{state.pending??={...(kind==='provider'?providerCommand():kind==='external'?externalCommand():modelCommand()),kind,key:crypto.randomUUID()};}catch(error){state.error=error.message;paint();return;}
 const cmd=state.pending,generation=epoch,ctl=writing=new AbortController();state.busy=true;state.error=null;paint();
 try{
  const {body}=await request(cmd.path,{method:'POST',body:cmd.body,key:cmd.key,signal:ctl.signal});
  if(!active()||generation!==epoch||ctl.signal.aborted)return;
  state.pending=null;state.providerForm.apiKey='';
  navigate({tab:cmd.kind==='provider'?'providers':'models',id:cmd.kind==='provider'?body.ref.id:body.model.ref.id});
 }catch(error){
  if(active()&&generation===epoch&&!ctl.signal.aborted){state.error=providerRefusal(error,cmd)||friendly(error);if(error.status&&error.status<500){state.pending=null;}else state.error=t.uncertain;}
 }finally{if(writing===ctl){writing=null;state.busy=false;paint();}}
}
// Create Usage Dashboard: opens the gateway usage dashboard of this workspace; when it does not exist, saves its queries on system.ai.gateway_usage and creates it.
async function usageDashboard(){
 if(state.busy)return;state.busy=true;state.notice=null;paint();let openId=null;
 try{
  const {ensureGatewayUsageDashboard}=await import('../services/gateway-usage-dashboard.js');
  openId=await ensureGatewayUsageDashboard();
 }catch(error){state.notice=error?.serverMessage||error?.message||t.unavailable;}
 state.busy=false;paint();
 if(openId)location.hash='#/dashboards?id='+encodeURIComponent(openId)+'&mode=draft';
}
// Delete a model (list row or model page): If-Match is the version on screen, and the same command keeps its key if the connection drops.
const menuTrigger=id=>`[data-gateway-live] [data-focus="gw-model-menu-${CSS.escape(id)}"]`;
function openModelMenu(el){
 const id=el.dataset.id,previous=state.menu;state.menu=id&&previous!=='model:'+id?'model:'+id:'';
 if(state.menu){const box=el.getBoundingClientRect(),zoom=Number(document.documentElement.style.zoom)||1;state.menuPos={top:Math.round(box.bottom/zoom)+4,right:Math.max(8,Math.round((innerWidth-box.right)/zoom))};}
 paint();focus(state.menu?'[data-gateway-live] [data-focus="gw-model-delete"]':menuTrigger(id||previous.slice(6)));
}
function closeDelete(){const id=state.deleting?.id;if(!id||state.deleting.busy)return;state.deleting=null;paint();focus(menuTrigger(id));}
function deleteRefusal(error){
 if(error.status===403||error.status===404)return tr('gateway.delete.missing');
 if(error.status!==409)return friendlyError(error);
 const policies=error.details?.some(d=>d.field==='routing-policies'),agents=error.details?.some(d=>d.field==='agents');
 return policies&&agents?tr('gateway.delete.usedByBoth'):policies?tr('gateway.delete.usedByPolicies'):agents?tr('gateway.delete.usedByAgents'):t.conflict;
}
async function confirmDelete(){
 const d=state.deleting,generation=epoch;if(!d||d.busy)return;d.busy=true;d.error=null;paint();
 try{
  await request('/v1/ai-gateway/models/'+segment(d.id),{method:'DELETE',key:d.key,etag:'"'+d.version+'"'});
  if(!active()||generation!==epoch)return;
  toast(tr('gateway.delete.done',{name:d.id}));state.deleting=null;
  if(state.id)navigate({tab:'models'});else await loadGateway();
 }catch(error){if(active()&&generation===epoch&&state.deleting===d){d.busy=false;d.error=deleteRefusal(error);if(error.status&&error.status<500)d.key=crypto.randomUUID();paint();focus('[data-gateway-live] [data-focus="gw-delete-cancel"]');}}
}
// Agent Integrations: copies the text on screen; without clipboard access the text stays selected for a manual copy.
async function copyAgentText(el){
 const text=agentText(state,el.dataset.value);if(!text)return;
 try{await navigator.clipboard.writeText(text);toast(tr('gateway.codingAgents.copied'));}
 catch{const pre=el.previousElementSibling;if(pre)getSelection()?.selectAllChildren(pre);toast(tr('gateway.codingAgents.copyFailed'),true);}
}
function isActiveEvent(event){return active()&&event.target.closest('[data-gateway-live]');}
document.addEventListener('click',event=>{
 if(!isActiveEvent(event))return;
 const el=event.target.closest('[data-gateway-a]');if(!el||el.tagName==='A')return;event.preventDefault();event.stopImmediatePropagation();if(el.disabled||el.getAttribute('aria-disabled')==='true')return;
 const key=el.dataset.gatewayA;
 if(key==='agMoreAgents'){if(state.agentCursor&&state.status==='ready')void loadGateway({moreAgents:true});return;}
 if(key==='gwRetry'){void loadGateway();return;}
 if(key==='gwAgentInt'){navigate({tab:'coding-agents'});return;}
 if(key==='gwAgentCopy'){void copyAgentText(el);return;}
 if(key==='gwAgentPick'){if(CODING_AGENTS.some(a=>a.id===el.dataset.value)){state.codingAgent=el.dataset.value;paint();}return;}
 if(key==='gwGovSave'){void saveGovernance();return;}
 if(key==='gwGovReset'){if(state.gov?.status==='ready'&&!state.gov.busy){state.gov.draft=gatewayDraft(gatewayOf(state.gov.policy,state.id));state.gov.error=null;paint();}return;}
 if(key==='gwOwnedToggle'){state.owner=state.owner==='mine'?'':'mine';if(state.tab==='skills')void loadGateway();else paint();return;}
 if(key==='gwWhatsNew'){window.open(new URL('resources/release-notes/',sessionInfo.docsUrl()).href,'_blank','noopener,noreferrer');return;}
 if(key==='gwGovern'){state.menu=state.menu==='govern'?'':'govern';paint();return;}
 if(key==='gwGovernItem'){const item=el.dataset.value;state.menu='';if(item==='Budgets'){location.hash='#/home?account=budgets';return;}if(item==='Traces'){navigate({tab:'traces'});return;}if(item==='Agent Configuration'){navigate({tab:'agent-config'});return;}if(item==='Create Usage Dashboard'){if(state.canReadSystem)void usageDashboard();return;}paint();return;}
 if(key==='gwPeriod'){if(PERIODS.includes(el.dataset.value)&&el.dataset.value!==state.period){state.period=el.dataset.value;void loadActivity(new AbortController(),epoch);}return;}
 if(key==='gwTraceOpen'){if(state.traces)state.traces.selected=state.traces.selected===el.dataset.value?'':el.dataset.value;paint();return;}
 if(key==='agRetry'){void submit(state.pending?.kind||'model');return;}
 if(key==='agExternalSubmit'){void submit('external');return;}
 if(key==='agProviderSubmit'){void submit('provider');return;}
 if(key==='gwCreateSubmit'){void submit('model');return;}
 if(key==='gwCreateCancel'){if(!state.busy)navigate({tab:state.tab});return;}
 if(key==='gwDeleteCancel'){closeDelete();return;}
 if(key==='gwDeleteConfirm'){void confirmDelete();return;}
 if(state.busy||state.pending)return;
 if(key==='gwModelMenu'){openModelMenu(el);return;}
 if(key==='gwDeleteAsk'){
  const id=el.dataset.id,model=state.detail?.model.ref.id===id?state.detail.model:state.registry.models.find(m=>m.ref.id===id);state.menu='';
  if(model){state.deleting={id,version:Number(model.ref.version.slice(1)),key:crypto.randomUUID(),busy:false,error:null};paint();focus('[data-gateway-live] [data-focus="gw-delete-cancel"]');}else paint();
  return;
 }
 if(key==='gwNew'&&state.tab==='skills'){void openSkillCreate(el);return;}
 if(key==='gwNew'){navigate({tab:state.tab,create:state.tab==='providers'?'provider':'model'});return;}
 if(key==='gwCreateExternal'){navigate({tab:'models',create:'external'});return;}
 if(key==='gwCreatePick'){if(!state.registry.sources.some(source=>sourceId(source)===el.dataset.value))return;state.createForm.model=el.dataset.value;}
 else if(key==='agVendor'){const vendor=GATEWAY_VENDORS[el.dataset.value];if(!vendor)return;state.providerForm.apiKey='';state.providerForm.vendor=el.dataset.value;state.providerForm.endpoint=vendor.endpoint;state.error=null;}
 else if(key==='gdCode')state.code=el.dataset.value==='python'?'python':'curl';
 else if(key==='gwBannerClose')state.bannerClosed=true;
 else if(key==='gwToggleFilters')state.filtersOpen=!state.filtersOpen;
 else if(key==='gwClearQuery'){state.query='';void loadGateway();return;}
 else if(key==='gwRadio'){if(!['tracking','inference','rate'].includes(el.dataset.key)||!['','on','off'].includes(el.dataset.value))return;state[el.dataset.key]=el.dataset.value;}
 else if(key==='gwCard'){const m=state.registry.models[Number(el.dataset.index)];if(m)navigate({tab:'models',id:m.ref.id});return;}
 else return;
 paint();
},true);
function input(event){
 if(!isActiveEvent(event))return;const el=event.target,key=el.dataset.gatewayIn;if(!key)return;event.stopImmediatePropagation();if(el.disabled||state.busy||state.pending)return;
 if(key==='gwAgentModel'){state.codingModels={...state.codingModels,[state.codingAgent]:el.value};paint();return;}
 if(key==='agExternal'){if(Object.hasOwn(state.externalForm,el.dataset.key))state.externalForm[el.dataset.key]=el.value;return;}
 if(key==='agProvider'){if(!Object.hasOwn(state.providerForm,el.dataset.key))return;state.providerForm[el.dataset.key]=el.value.slice(0,el.dataset.key==='apiKey'?4096:2048);return;}
 if(key==='gwGov'){const g=state.gov;if(g?.status==='ready'&&Object.hasOwn(g.draft,el.dataset.key)){g.draft[el.dataset.key]=el.type==='checkbox'?el.checked:el.value;paint();if(el.type!=='checkbox'&&el.tagName!=='SELECT')focus('[data-gateway-in="gwGov"][data-key="'+CSS.escape(el.dataset.key)+'"]');}return;}
 if(key==='gwTraceFilter'){if(state.traces&&Object.hasOwn(state.traces.filter,el.dataset.key)){state.traces.filter[el.dataset.key]=el.value.slice(0,256);paint();if(el.dataset.key==='query')focus('[data-gateway-in="gwTraceFilter"][data-key="query"]');}return;}
 if(key==='gwFilter'){if(!['owner','sort','view'].includes(el.dataset.key)||!['','mine','modified','name','list','grid'].includes(el.value))return;state[el.dataset.key]=el.value;if(el.dataset.key==='owner')void loadGateway();else paint();return;}
 if(key==='gwQuery'){state.query=el.value.slice(0,256);state.agentCursor=null;clearTimeout(timer);timer=setTimeout(()=>{if(active())void loadGateway();},200);return;}
 if(key==='gwCreateName')state.createForm.name=el.value.slice(0,110);
 else if(key==='gwCreateQuery')state.createForm.query=el.value.slice(0,256);
 else return;
 paint();focus('[data-gateway-in="'+CSS.escape(key)+'"]');
}
document.addEventListener('input',input,true);
document.addEventListener('change',event=>{if(event.target.tagName==='SELECT')input(event);},true);
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape'||!active()||S.ui.overlay)return;
 if(state.deleting){event.preventDefault();event.stopImmediatePropagation();closeDelete();}
 else if(state.menu?.startsWith('model:')){const id=state.menu.slice(6);event.preventDefault();event.stopImmediatePropagation();state.menu='';paint();focus(menuTrigger(id));}
},true);
document.addEventListener('keydown',event=>{if(isActiveEvent(event)&&['Enter',' '].includes(event.key)&&event.target.matches('[data-gateway-a="gwCreatePick"]')){event.preventDefault();event.target.click();}},true);
window.addEventListener('datacube-session-expired',cancelGateway);
