import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {request} from '../real/api.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {newPlaygroundDemoState,renderPlaygroundDemo,playgroundDemoAction,playgroundDemoInput} from '../components/aiml-playground.js';
import {scopeControls} from '../components/scope-controls.js';
import {playgroundText as t} from '../components/playground-strings.js';

const fresh=()=>{const s=newPlaygroundDemoState();s.endpoints[0].modelId='';return {...s,live:true,models:[],status:'loading',error:null,notice:null};};
let state=fresh(),epoch=0,scope='',reading;
const pending=new Map();
const identity=()=>{const s=sessionInfo.get();return JSON.stringify([s.tenantId,s.workspaceId,s.subjectId]);};
const active=()=>S.ui.route==='playground'&&scope===identity();
const paint=()=>{if(active())render();};
const endpoint=id=>state.endpoints.find(ep=>ep.id===id);
export function cancelPlayground(){epoch++;reading?.abort();reading=null;for(const ctl of pending.values())ctl.abort();pending.clear();state=fresh();scope='';}
export async function loadPlayground({enter=false}={}){
 if(enter||scope!==identity())cancelPlayground();
 scope=identity();const generation=epoch,ctl=reading=new AbortController();state.status='loading';state.error=null;paint();
 try{
  const requested=S.ui.params?.model,policy=S.ui.params?.policy,query=new URLSearchParams();if(requested){query.set('model',requested);if(policy)query.set('policy',policy);}
  const {body}=await request('/v1/playground/models'+(requested?'?'+query:''),{signal:ctl.signal});
  if(!active()||generation!==epoch||ctl.signal.aborted)return;
  if(requested&&!body.items.some(m=>m.id===requested&&(!policy||m.policy===policy)))throw Error(t.requestedUnavailable);
  state.models=body.items.map(m=>({...m,supportsTools:false}));state.status='ready';
  if(enter&&state.models.some(m=>m.id===S.ui.params?.model))state.endpoints[0].modelId=S.ui.params.model;
  for(const ep of state.endpoints){if(!state.models.some(m=>m.id===ep.modelId)){ep.modelId=state.models[0]?.id||'';ep.turns=[];}const model=state.models.find(m=>m.id===ep.modelId);ep.parameters.maxTokens=Math.min(ep.parameters.maxTokens,model?.maxOutputTokens||5000);}
  state.notice=[state.models.length?'':t.empty,t.memory,t.noTools].filter(Boolean).join(' ');
 }catch(error){if(active()&&generation===epoch&&!ctl.signal.aborted){state.status='error';state.error=error.message||t.unavailable;state.models=[];for(const ep of state.endpoints)ep.turns=[];}}
 finally{if(reading===ctl)reading=null;paint();}
}
export function pagePlaygroundLive(){
 if(scope&&scope!==identity())cancelPlayground();
 const html=renderPlaygroundDemo(state,(html,controls)=>scopeControls(html,{...controls,scope:'pg'}));
 // Focus identity needs to include the panel, as the replica repeats the controls.
 return '<div data-pg-live>'+html.replace(/(<(?:input|textarea|select)\b[^>]*data-endpoint="([^"]+)"[^>]*data-focus=")([^"]+)/g,'$1$3-$2')+'</div>';
}
function bodyFor(ep){
 const model=state.models.find(m=>m.id===ep.modelId);if(!model)throw Error(t.empty);
 const turns=(ep.turns||[]).filter(turn=>turn.responses[0]?.receipt?.state==='succeeded');
 if(turns.length>19)throw Error(t.historyLimit);
 const messages=[...(ep.system.trim()?[{role:'system',content:ep.system}]:[]),...turns.flatMap(turn=>[{role:'user',content:turn.prompt},{role:'assistant',content:turn.responses[0].content}]),{role:'user',content:ep.prompt}];
 if(messages.some(m=>m.content.length>20000))throw Error(t.longResponse);
 const parameters={};for(const key of model.parameters)if(ep.parameters[key]?.enabled)parameters[key]=ep.parameters[key].value;
 const inputTokens=messages.reduce((sum,m)=>sum+new TextEncoder().encode(m.content).length+8,16);
 const maxOutputTokens=Math.min(ep.parameters.maxTokens,model.contextTokens-inputTokens);
 if(maxOutputTokens<1)throw Error(t.contextLimit);
 return {model:model.model,policy:model.policy,messages,maxOutputTokens,parameters};
}
const guardrailText=g=>g?.code==='guardrail_blocked'?(g.reason==='pii'?t.blockedPii:g.reason==='safety'?t.blockedSafety:t.blocked):g?.code==='guardrail_unavailable'?t.guardrailUnavailable:'';
function adopt(ep,result){
 const invocation=result.invocation;
 if(['accepted','running','unknown'].includes(result.state)){ep.notice=t.pending;return;}
 const job=ep.pending;
 if(result.state==='succeeded'){
  ep.turns??=[];ep.turns.push({at:new Date().toISOString(),prompt:job.prompt,systemPrompt:job.system,attachments:[],responses:[{modelId:job.modelId,content:invocation.answer||'',receipt:invocation}]});
  ep.prompt='';ep.notice=job.stopped?t.completedBeforeStop:null;
 }else{ep.turns??=[];ep.turns.push({at:new Date().toISOString(),prompt:job.prompt,systemPrompt:job.system,attachments:[],responses:[{modelId:job.modelId,content:guardrailText(result.guardrail)||t.failed,receipt:invocation}]});ep.notice=null;}
 ep.pending=null;
}
async function send(ep,{retry=false}={}){
 if(ep.busy||(!retry&&ep.pending))return;
 try{if(!retry)ep.pending={key:crypto.randomUUID(),body:bodyFor(ep),prompt:ep.prompt,system:ep.system,modelId:ep.modelId};}
 catch(error){ep.error=error.message;paint();return;}
 if(!ep.pending)return;
 const generation=epoch,job=ep.pending,ctl=new AbortController();pending.set(ep.id,ctl);ep.busy=true;ep.error=null;ep.notice=null;paint();
 try{
  const {body}=await request('/v1/playground/requests',{method:'POST',key:job.key,body:job.body,signal:ctl.signal});
  if(active()&&generation===epoch&&ep.pending===job&&pending.get(ep.id)===ctl)adopt(ep,body);
 }catch(error){
  if(active()&&generation===epoch&&pending.get(ep.id)===ctl){
   ep.error=error.message;
   if([400,403,404,409,422].includes(error.status)){ep.pending=null;if([403,404].includes(error.status)){ep.turns=[];state.models=[];state.notice=t.empty;}}
   else ep.notice=t.pending;
  }
 }finally{if(pending.get(ep.id)===ctl){pending.delete(ep.id);ep.busy=false;paint();}}
}
async function stop(ep){
 const job=ep.pending;if(!job)return;job.stopped=true;pending.get(ep.id)?.abort();pending.delete(ep.id);ep.busy=false;ep.notice=t.stopped;ep.error=null;paint();
 await reconcile(ep);
}
async function reconcile(ep){
 const job=ep.pending;if(!job)return;const generation=epoch;
 try{const {body}=await request('/v1/playground/requests/'+encodeURIComponent(job.key));if(active()&&generation===epoch&&ep.pending===job)adopt(ep,body);}
 catch(error){if(active()&&generation===epoch&&ep.pending===job){ep.notice=t.pending;if(error.status===404){ep.pending=null;ep.turns=[];ep.notice=t.noReceipt;}else if([401,403].includes(error.status)){ep.turns=[];ep.error=error.message;}}}
 finally{if(active()&&generation===epoch)paint();}
}
function allowedEvent(event){return active()&&event.target.closest('[data-pg-live]');}
function action(event){
 if(!allowedEvent(event))return;
 const el=event.target.closest('[data-pg-a]');if(!el)return;event.preventDefault();event.stopImmediatePropagation();if(el.disabled||el.getAttribute('aria-disabled')==='true')return;
 const ep=endpoint(el.dataset.endpoint)||endpoint(state.activeEndpoint),key=el.dataset.pgA;
 if(key==='fbOpen'){void import('./catalog-menus.js').then(({CMA})=>CMA.catalogFeedbackOpen(el));return;}
 if(key==='pgStop'){void stop(ep);return;}
 if(key==='pgRetry'){if(ep.pending?.stopped)void reconcile(ep);else if(ep.pending)void send(ep,{retry:true});else void loadPlayground();return;}
 if(key==='pgSend'){const targets=ep.sync?state.endpoints.filter(e=>e.sync):[ep];for(const target of targets)if(target.prompt.trim())void send(target);return;}
 if(key==='pgClearHistory'){if(!ep.busy&&!ep.pending)ep.turns=[];paint();return;}
 if(ep.busy||ep.pending)return;
 if(playgroundDemoAction(state,{dataset:{...el.dataset,demoA:key}})){paint();if(state.dialog)focus('[data-pg-in="pgModelQuery"][data-endpoint="'+CSS.escape(ep.id)+'"]');}
}
function input(event){
 if(!allowedEvent(event))return;const el=event.target,key=el.dataset.pgIn;if(!key)return;event.stopImmediatePropagation();if(el.disabled)return;
 const ep=endpoint(el.dataset.endpoint)||endpoint(state.activeEndpoint);if(ep?.busy||ep?.pending)return;
 if(playgroundDemoInput(state,{dataset:{...el.dataset,demoIn:key},value:el.value,checked:el.checked})){
  const sel='[data-pg-in="'+CSS.escape(key)+'"]'+(el.dataset.endpoint?'[data-endpoint="'+CSS.escape(el.dataset.endpoint)+'"]':'')+(el.dataset.key?'[data-key="'+CSS.escape(el.dataset.key)+'"]':'')+(el.type?'[type="'+CSS.escape(el.type)+'"]':'');
  const selection=[el.selectionStart,el.selectionEnd];paint();focus(sel);const node=document.querySelector(sel);if(node?.setSelectionRange&&selection[0]!=null)node.setSelectionRange(...selection);
 }
}
document.addEventListener('click',action,true);
document.addEventListener('input',input,true);
document.addEventListener('change',event=>{if(event.target.type==='checkbox'||event.target.tagName==='SELECT')input(event);},true);
document.addEventListener('keydown',event=>{
 if(!allowedEvent(event))return;
 if(['Enter',' '].includes(event.key)&&event.target.matches('[data-pg-a="pgModelPick"]')){event.preventDefault();event.target.click();}
 if(event.key==='Escape'){state.dialog=null;state.panel=null;paint();}
});
window.addEventListener('datacube-session-expired',cancelPlayground);
