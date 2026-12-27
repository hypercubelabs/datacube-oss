// DAT-9 part 3: actions of the Agent Studio. Agents (create, edit, delete, publish, Marketplace), tools with settings, application state as context, chat with
// confirmation, reasoning, and registered sessions that can be searched, opened and deleted.
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {D,M,mutate,save,remove,now,uniqueId,allTypes,publishVersion,ME} from '../services/dx-data.js';
import {TOOL_KINDS,COMMANDS,toolsOf,newAgentTool,answer,runExec,appContext,saveSession,deleteSession} from '../services/dx-agent.js';
import {DOCS} from '../services/dx-logic.js';
import {agentById,stateOf} from '../pages/agent-studio.js';
import {openForm,openConfirm,toast} from './dx-dialog.js';
import {openCaseForm} from './dx-evals.js';

const tg=T.ag;
const G=()=>DX.agent;
const go=h=>{location.hash=h.replace(/^#/,'');};
const params=()=>S.ui.params||{};
const agId=()=>params().id;
const setTools=(fn)=>{const id=agId();mutate(d=>{const a=d.agents.find(x=>x.id===id);if(!a)return;const list=toolsOf(a);fn(list);a.tools=list;});};
/** Settings form of one tool (opens after adding it, or from the gear button). */
function toolForm(i){
 const ag=agentById(agId());if(!ag)return;
 const x=toolsOf(ag)[i];if(!x)return;
 const c=x.cfg||{},vals={name:x.name};
 let fields=[{key:'name',label:tg.f.name,req:true}],build;
 if(x.kind==='objects'){
  allTypes().forEach(ty=>{vals['t_'+ty.id]=(c.types||[]).includes(ty.id);fields.push({key:'t_'+ty.id,type:'check',label:'',text:ty.name});});
  vals.limit=c.limit??100;fields.push({key:'limit',label:tg.f.limit,type:'number',hint:tg.f.limitHint});
  build=v=>{const types=allTypes().filter(ty=>v['t_'+ty.id]).map(ty=>ty.id);if(!types.length)return tg.f.pickType;const n=Math.round(+v.limit);if(!(n>=1&&n<=1000))return tg.f.limitBad;return {types,limit:n};};
 }else if(x.kind==='semantic'){
  DOCS.forEach(d=>{vals['d_'+d.id]=(c.docs||[]).includes(d.id);fields.push({key:'d_'+d.id,type:'check',label:'',text:`${d.name} (${d.pages} ${tg.f.pages})`});});
  vals.topK=c.topK??3;fields.push({key:'topK',label:tg.f.topK,type:'number'});
  build=v=>{const docs=DOCS.filter(d=>v['d_'+d.id]).map(d=>d.id);if(!docs.length)return tg.f.pickDoc;const n=Math.round(+v.topK);if(!(n>=1&&n<=10))return tg.f.topKBad;return {docs,topK:n};};
 }else if(x.kind==='function'){
  vals.fn=c.fn||D().functions[0]?.id||'';fields.push({key:'fn',label:tg.f.function,type:'select',options:D().functions.map(f=>[f.id,f.name])});
  build=v=>v.fn?{fn:v.fn}:tg.f.pickFn;
 }else if(x.kind==='action'){
  const acts=M().actions;vals.action=c.action||acts[0]?.id||'';vals.confirm=c.confirm!==false;
  fields.push({key:'action',label:tg.f.action,type:'select',options:acts.map(a=>[a.id,`${a.name}${a.status==='Draft'?` (${T.c.status.Draft})`:''}`])},{key:'confirm',type:'check',label:'',text:tg.f.confirm});
  build=v=>v.action?{action:v.action,confirm:!!v.confirm}:tg.f.pickAction;
 }else{
  COMMANDS.forEach(([k,l])=>{vals['c_'+k]=(c.allowed||[]).includes(k);fields.push({key:'c_'+k,type:'check',label:'',text:l});});
  build=v=>{const allowed=COMMANDS.filter(([k])=>v['c_'+k]).map(([k])=>k);return allowed.length?{allowed}:tg.f.pickCmd;};
 }
 openForm({title:tg.f.cfgTitle(tg.kindNames[x.kind]),wide:true,note:tg.kindHelp[x.kind],vals,fields,label:T.c.save,run(v){
  const cfg=build(v);if(typeof cfg==='string')return cfg;
  setTools(list=>{if(list[i])Object.assign(list[i],{name:v.name.trim(),cfg});});
  toast(tg.toolSaved);
 }});
}
const ctxNow=ag=>appContext(stateOf(ag));
function persist(ag){
 const c=ctxNow(ag);
 G().session=saveSession(ag.id,G().session,G().msgs,c?`${c.n} ${c.typeName}`:'');
}
function agentDialog(ag){
 openForm({title:ag?tg.editTitle:tg.newTitle,wide:true,vals:{name:ag?.name||'',model:ag?.model||tg.models[0],temp:ag?.temp||'0.2',desc:ag?.desc||''},fields:[{key:'name',label:tg.nameL,req:true,ph:tg.namePh},{key:'model',label:tg.modelL,type:'select',options:tg.models},{key:'temp',label:tg.tempL,type:'number'},{key:'desc',label:tg.descL,type:'textarea'}],label:ag?T.c.save:tg.createBtn,run(v){
  const name=v.name.trim(),temp=String(v.temp).trim();
  if(D().agents.some(x=>x.id!==ag?.id&&x.name.toLowerCase()===name.toLowerCase()))return tg.nameTaken;
  if(!(+temp>=0&&+temp<=2))return tg.tempBad;
  if(ag){save('agents',{id:ag.id,name,model:v.model,temp,desc:v.desc.trim()});toast(tg.saved(name));return;}
  const id=uniqueId(name,D().agents.map(x=>x.id));
  save('agents',{id,name,st:'Draft',v:'v0.1',by:ME.name,model:v.model,temp,desc:v.desc.trim(),ctx:'ontology',tools:tg.defaultTools.slice(0,1).map(x=>[...x])});
  G().msgs=[];G().reasoning=null;G().session=null;go('#/agent-studio?id='+id);
 }});
}
export const AGA={
 dxAgNew(){agentDialog(null);},
 dxAgEdit(el){const a=D().agents.find(x=>x.id===el.dataset.id);if(a)agentDialog(a);},
 dxAgDelete(el){
  const a=D().agents.find(x=>x.id===el.dataset.id);if(!a)return;
  openConfirm({title:tg.deleteTitle,text:tg.deleteText(a.name),label:T.c.delete,run(){remove('agents',a.id);toast(tg.deleted(a.name));if(params().id)go('#/agent-studio');}});
 },
 dxAgToolDlg(){G().dlg='tool';render();},
 dxAgDlgClose(){G().dlg=null;render();},
 dxAgAddTool(el){
  const kind=TOOL_KINDS[+el.dataset.value]||'objects';let idx=0;
  setTools(list=>{list.push(newAgentTool(kind));idx=list.length-1;});
  G().dlg=null;toast(tg.toolAdded);toolForm(idx);
 },
 dxAgToolCfg(el){toolForm(+el.dataset.value);},
 dxAgToolDel(el){setTools(list=>{list.splice(+el.dataset.value,1);});render();},
 dxAgReset(){G().msgs=[];G().reasoning=null;G().session=null;render();},
 dxAgAsk(el){G().input=el.dataset.value;AGA.dxAgSend();},
 dxAgSend(){
  const g=G(),text=(g.input||'').trim(),ag=agentById(agId());
  if(!text||!ag)return;
  g.msgs.push({role:'user',text});
  g.msgs.push(answer(ag,text,ctxNow(ag)));
  g.input='';g.reasoning=g.msgs.length-1;g.tab='reasoning';persist(ag);render();
  const box=document.querySelector('[data-keep="ag-chat"]');if(box)box.scrollTop=box.scrollHeight;
 },
 dxAgConfirm(el){
  const g=G(),ag=agentById(agId()),m=g.msgs[+el.dataset.value];if(!m?.exec||!ag)return;
  const r=runExec(m.exec);
  if(r.error)g.msgs.push({role:'agent',text:r.error,sources:[],tool:tg.toolExecuted(tg.actionWord)});
  else{m.done=true;g.msgs.push({role:'agent',text:tg.doneMsg(m.exec.order),sources:[],tool:tg.actionExec,exec:m.exec,done:true,ctx:m.ctx});}
  g.reasoning=g.msgs.length-1;persist(ag);render();
 },
 dxAgDeny(el){const g=G(),ag=agentById(agId()),m=g.msgs[+el.dataset.value];if(!m)return;m.confirm=false;g.msgs.push({role:'agent',text:tg.denied,sources:[],tool:'—'});if(ag)persist(ag);render();},
 dxAgReason(el){G().reasoning=+el.dataset.value;G().tab='reasoning';render();},
 dxAgTab(el){G().tab=el.dataset.value;render();},
 // DAT-12: saves the last question of the chat as a test case of the agent (Evals tab)
 dxAgSaveCase(){
  const ms=G().msgs;let i=ms.length-1;
  while(i>=0&&ms[i].role!=='agent')i--;
  const a=ms[i],u=ms[i-1];
  if(!a||!u||u.role!=='user'){toast(T.ev.saveNone);return;}
  const tool=a.tool&&a.tool!=='—'&&a.tool!==tg.noTool?a.tool:'';
  openCaseForm('ag',{name:u.text.slice(0,48),input:u.text,criterion:tool?'tool':'contains',expected:tool||String(a.text).split(/s+/).slice(0,3).join(' ')});
 },
 dxAgCopy(el){const m=G().msgs[+el.dataset.value];navigator.clipboard?.writeText(m?.text||'').catch(()=>{});toast(tg.copied);},
 dxAgPublish(el){const id=el.dataset.id;mutate(d=>{const a=d.agents.find(x=>x.id===id);if(a){a.v=publishVersion(a.st==='Published',a.v);a.st='Published';}});toast(tg.published);render();},
 dxAgMarket(el){
  const a=agentById(el.dataset.id);if(!a)return;
  openForm({title:tg.marketT,note:tg.marketNote,wide:true,vals:{title:a.market?.title||a.name,desc:a.market?.desc||a.desc||'',cat:a.market?.cat||tg.marketCats[0],vis:a.market?.vis||tg.marketVis[0]},fields:[{key:'title',label:tg.f.title,req:true},{key:'desc',label:tg.descL,type:'textarea',req:true},{key:'cat',label:tg.f.category,type:'select',options:tg.marketCats},{key:'vis',label:tg.f.visibility,type:'select',options:tg.marketVis}],label:tg.marketGo,run(v){
   if(a.st!=='Published')return tg.marketNeedPub;
   save('agents',{id:a.id,market:{title:v.title.trim(),desc:v.desc.trim(),cat:v.cat,vis:v.vis,when:now()}});
   toast(tg.marketDone(v.title.trim()));
  }});
 },
 // sessions
 dxAgSessOpen(el){
  const s=(D().sessions||[]).find(x=>x.id===el.dataset.id);if(!s)return;
  G().msgs=JSON.parse(JSON.stringify(s.msgs));G().session=s.id;G().reasoning=null;toast(tg.sessOpened);render();
 },
 dxAgSessDel(el){
  const s=(D().sessions||[]).find(x=>x.id===el.dataset.id);if(!s)return;
  openConfirm({title:tg.sessDeleteT,text:tg.sessDeleteText(s.title),label:T.c.delete,run(){deleteSession(s.id);if(G().session===s.id){G().session=null;}toast(tg.sessDeleted);}});
 }
};
export const AGI={
 dxAgQuery(el){G().q=el.value;render();},
 dxAgInput(el){G().input=el.value;},
 dxAgCtx(el){const id=agId();mutate(d=>{const a=d.agents.find(x=>x.id===id);if(a)a.ctx=el.value;});render();},
 dxAgSessQuery(el){G().sq=el.value;render();},
 dxAgState(el){
  const id=agId();mutate(d=>{const a=d.agents.find(x=>x.id===id);if(a)a.state={source:a.state?.source||params().ctx||'workshop',on:el.checked};});
  if(params().ctx)go('#/agent-studio?id='+id);else render();
 },
 dxAgStateSrc(el){
  const id=agId();mutate(d=>{const a=d.agents.find(x=>x.id===id);if(a)a.state={on:true,source:el.value};});
  if(params().ctx)go('#/agent-studio?id='+id);else render();
 }
};
