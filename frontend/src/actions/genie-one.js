import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {openHomeSearchFull,closeHomeInline} from './global-search.js';
import {oneEngine} from '../services/genie-one-engine.js';
import {tessStatus} from '../services/tess-status.js';
import {offTip} from '../components/tess-unavailable.js';
import {focus} from '../core/utils.js';
import {render,renderOverlay,scrollChatToEnd} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {toast} from '../ui/toast.js';
import {oneState,threadItems,chatHead,chatFoot,oneSidebar} from '../pages/genie-one.js';
import {feedbackApi,captureScreenshot} from '../services/feedback-api.js';
import {oneTasks,oneSettings,ONE_SHARE_MODES} from '../services/genie-one.js';
import {genieOneTopo} from '../services/genie-one-topo.js';
import {loadInstructions,loadMemories} from './tess-chat.js';
import {genieAgents} from '../services/genie-agents.js';
import {store,OWNER} from '../core/store.js';
import {mcpLoad,MCP_ACTIONS} from '../pages/genie-one-mcp.js';
import {connectorsLoad,CONNECTOR_ACTIONS,connState} from '../pages/genie-one-connectors.js';

let loadTimer;const timers=new Map();
const THINK_MS=1400,LOAD_MS=650;
const here=()=>S.ui.route==='tess';
const guard=fn=>(...args)=>{try{return fn(...args);}catch(error){toast(error.message,true);}};
const CUSTOM_TABS=['instructions','memories','skills','connectors','mcp'];
const subOf=(sub,params={})=>{const path=String(sub||'').split('/').filter(Boolean);if(path[0]==='agents')return {sub:'agents'};if(path[0]==='schedules')return {sub:'schedules'};if(path[0]==='customizations')return {sub:'customizations',tab:CUSTOM_TABS.includes(params.tab)?params.tab:'instructions'};if(!path.length&&typeof params.conversation==='string'&&params.conversation)return {sub:'chat',chatId:params.conversation};return {sub:'home'};};

// ---- Route loading ----
function readPage(u){
 if(u.sub==='agents'){const p=u.pages.agents||={query:'',sort:'relevance',quick:[]};const snap=genieAgents.snapshot({query:p.query,sort:p.sort,view:'list',page:1,quick:Object.fromEntries(['mine','week','favorite','certified','popular'].map(key=>[key,p.quick.includes(key)])),filters:{owner:'',location:'',days:0,status:[],tags:[],domains:[]}});p.items=snap.items||[];}
}
function settle(delay=LOAD_MS){
 const u=oneState();
 if(u.sub==='customizations'){u.status='ready';if(u.tab==='mcp')void mcpLoad();else if(u.tab==='connectors')void connectorsLoad();else if(u.tab==='instructions')void loadInstructions().then(render);else if(u.tab==='memories')void loadMemories().then(render);return;}
 if(u.sub!=='agents'){u.status='ready';return;}
 u.status='loading';u.error=null;clearTimeout(loadTimer);
 loadTimer=setTimeout(()=>{if(!here())return;try{readPage(u);u.status='ready';}catch(error){u.status='error';u.error=error.message;}render();},delay);
}
export function loadOne({enter=false}={}){
 const u=oneState(),target=subOf(S.ui.params.sub,S.ui.params);
 Object.assign(u,{sub:target.sub,tab:target.tab||null,chatId:target.chatId||null,menu:null,chatError:null,error:null});
 const asked=enter&&typeof S.ui.params?.q==='string'?S.ui.params.q.trim():'';
 if(enter){u.composer='';u.files=[];u.search='';u.searchOpen=false;{const fixed=store.get().homePreferences?.oneSuggestion;u.suggestion=Number.isInteger(fixed)?fixed:Math.floor(Date.now()/60000);}void genieOneTopo.loadPrompts().then(()=>{if(here()&&oneState().sub==='home'&&!S.ui.overlay)render();});}
 if(u.sub==='chat'&&u.chatId)void oneEngine.open(u.chatId);
 if(enter||!oneEngine.chats().length)void oneEngine.loadList();
 if(asked&&u.sub==='home'){delete S.ui.params.q;history.replaceState(null,'','#/tess');u.composer=asked;send();return;}
 settle(enter||u.sub!=='chat'?LOAD_MS:0);render();
 if(u.sub==='home')queueMicrotask(()=>focus('[data-one-composer]'));
}
export function cancelOne(){clearTimeout(loadTimer);S.ui.tessMainNav=false;}
// While an answer draws only the message that changes is replaced: the shell, the thread and the other messages stay in the DOM (no flicker).
function patchThread(){
 const u=oneState();
 if(u.sub!=='chat'||u.menu||S.ui.overlay||S.ui.mobileNav)return false;
 const thread=document.querySelector('.one-thread'),item=oneEngine.chat(u.chatId);
 if(!thread||!item||item.missing)return false;
 const box=document.createElement('template');box.innerHTML=threadItems(u,item);
 const next=[...box.content.children],old=[...thread.children];
 if(next.length<old.length)return false;
 const scroller=thread.scrollHeight>thread.clientHeight+1?thread:thread.parentElement,nearEnd=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<48;
 next.forEach((node,i)=>{
  const sig=node.outerHTML;
  if(old[i]){if((old[i].__sig??old[i].outerHTML)===sig){old[i].__sig=sig;return;}old[i].replaceWith(node);}else thread.append(node);
  node.__sig=sig;
 });
 syncChrome(u,item,thread);
 if(nearEnd)for(let n=thread;n&&n!==document.body;n=n.parentElement)if(n.scrollHeight>n.clientHeight+1&&/auto|scroll/.test(getComputedStyle(n).overflowY))n.scrollTop=n.scrollHeight;
 return true;
}
// Title, Skip button, Send/Stop and chat list change in the middle of the answer (thinking -> ready, new title): exchanged in place without rendering whole.
function syncChrome(u,item,thread){
 thread.dataset.thinking=String(item.status==='thinking');
 const swap=(oldEl,html,sel)=>{const tpl=document.createElement('template');tpl.innerHTML=html;const next=sel?tpl.content.querySelector(sel):tpl.content.firstElementChild;if(oldEl&&next&&oldEl.outerHTML!==next.outerHTML)oldEl.replaceWith(next);};
 swap(document.querySelector('.one-chat-head'),chatHead(u,item));
 swap(document.querySelector('.one-chats'),oneSidebar(u),'.one-chats');
 const foot=document.querySelector('.one-chat-foot');
 if(foot){
  const tpl=document.createElement('template');tpl.innerHTML=chatFoot(u,item);
  const skip=foot.querySelector('.skip'),nextSkip=tpl.content.querySelector('.skip');
  if(nextSkip&&!skip)foot.prepend(nextSkip);else if(skip&&!nextSkip)skip.remove();
  const send=foot.querySelector('.chat-foot .one-send'),nextSend=tpl.content.querySelector('.chat-foot .one-send');
  if(send&&nextSend&&send.outerHTML!==nextSend.outerHTML)send.replaceWith(nextSend);
 }
}
export const _patchThread=patchThread;
oneEngine.onChange(()=>{if(!here())return;if(!patchThread())render();});

// ---- Conversation (Tess engine) ----
// The conversation and response comes from the real Tess (src/services/genie-one-engine.js): talk through the API, question by invocation, live events and steps.
const submitText=u=>{const files=u.files.length?`\n\n${u.files.map(name=>`[attached: ${name}]`).join('\n')}`:'';return u.composer.trim()+files;};
function send(){
 const u=oneState();if(!u.composer.trim()){return;}
 if(tessStatus.isOff()){void tessStatus.refresh({force:true}).then(state=>{if(state==='off')toast(phrase('Tess is turned off. ')+offTip(),true);else send();});return;}
 const text=submitText(u);
 try{
  if(u.sub==='chat'){oneEngine.send(u.chatId,text);u.composer='';u.files=[];u.chatError=null;render();queueMicrotask(()=>{scrollChatToEnd();focus('[data-one-composer]');});return;}
  u.composer='';u.files=[];u.starting=true;render();
  oneEngine.start(text).then(id=>{u.starting=false;location.hash='#/tess?conversation='+encodeURIComponent(id);},error=>{u.starting=false;u.composer=text;toast(error.message,true);render();});
 }catch(error){toast(error.message,true);}
}
const startPrompt=prompt=>{const u=oneState();u.composer=prompt;if(here()&&(S.ui.params.sub||S.ui.params.conversation)){location.hash='#/tess';}send();};

// ---- Dialogues ----
const open=(type,el,extra={})=>{openOverlay(type,el);Object.assign(S.ui.overlay,{values:{},error:null,focusFirst:false,...extra});renderOverlay();queueMicrotask(()=>focus('.one-modal'));};
export function closeOneOverlay(){const opener=closeOverlay();renderOverlay();if(opener)focus(opener);}
const field=(el)=>{const o=S.ui.overlay;if(!o)return;(o.values||={})[el.name]=el.type==='checkbox'?el.checked:el.value;o.error=null;};

export const ONA={
 openOne(){const q=S.ui.route==='home'?String(S.ui.homeQuery||'').trim():'';S.ui.overlay=null;if(q){S.ui.homeQuery='';Object.assign(oneState(),{sub:'home',chatId:null});startPrompt(q);return;}location.hash='#/tess';},
 oneFeedback(el){open('oneFeedback',el,{values:{text:''},sending:false});queueMicrotask(()=>focus('.one-feedback textarea'));},
 oneHelp(){window.open(sessionInfo.docsUrl(),'_blank','noopener');},
 oneSearchToggle(){const u=oneState();u.searchOpen=!u.searchOpen;if(!u.searchOpen)u.search='';render();if(u.searchOpen)focus('[data-in="oneChatSearch"]');},
 oneChatMenu(el){const u=oneState(),box=(el.closest('.one-chat-item')||el).getBoundingClientRect();u.menu=u.menu?.chat===el.dataset.id?null:{chat:el.dataset.id,x:Math.round(box.right-44),y:Math.round(box.bottom+2)};render();},
 oneChatHeaderMenu(){const u=oneState();u.menu=u.menu==='header'?null:'header';render();},
 oneMore(){const u=oneState();u.menu=u.menu==='more'?null:'more';render();},
 oneRename(el){const u=oneState(),chat=oneEngine.chats().find(item=>item.id===el.dataset.id)||{id:el.dataset.id,title:''};u.menu=null;open('oneRename',el,{id:chat.id,values:{title:chat.title||''}});queueMicrotask(()=>{focus('.one-modal input');document.querySelector('.one-modal input')?.select();});},
 onePin(el){const u=oneState(),chat=oneEngine.chats().find(item=>item.id===el.dataset.id);u.menu=null;if(chat)oneEngine.pin(chat.id,!chat.pinned).catch(error=>toast(error.message,true));render();},
 oneShare(el){const u=oneState();u.menu=null;open('oneShare',el,{id:el.dataset.id,mode:'Only me'});},
 oneShareMode(el){toast(phrase('Conversations are private to you. Sharing a conversation is not available yet.'),false,{placement:'side'});},
 oneDelete(el){const u=oneState();u.menu=null;open('oneDelete',el,{id:el.dataset.id});},
 oneCompute(el){const u=oneState();u.menu=null;open('oneCompute',el);void genieOneTopo.loadPools().then(()=>{if(S.ui.overlay?.type==='oneCompute')renderOverlay();});},
 onePlus(){const u=oneState();u.menu=['plus','connectors'].includes(u.menu)?null:'plus';render();},
 oneSubmenu(el){const u=oneState();u.menu=u.menu===el.dataset.value?'plus':el.dataset.value;if(u.menu==='connectors'&&connState.status==='idle')void connectorsLoad();render();},
 oneAddFiles(){document.querySelector('.one-file-input')?.click();},
 oneFileRemove(el){const u=oneState();u.files.splice(Number(el.dataset.index),1);render();focus('[data-one-composer]');},
 oneInstall(el){open('oneInstall',el);},
 oneDismissPromo(el){guard(()=>{oneSettings.dismiss(el.dataset.value);oneState().promo=0;render();})();},
 onePromo(el){oneState().promo=Number(el.dataset.index)||0;render();},
 oneChip(el){startPrompt(el.dataset.prompt);},
 oneRate(el){oneEngine.rate(el.dataset.id,el.dataset.message,el.dataset.value).catch(error=>toast(error.message,true));},
 oneTool(el){const set=oneState().openTools||=new Set();set.has(el.dataset.id)?set.delete(el.dataset.id):set.add(el.dataset.id);render();},
 oneSteps(el){const set=oneState().openSteps||=new Set();set.has(el.dataset.id)?set.delete(el.dataset.id):set.add(el.dataset.id);render();},
 oneStepApprove(el){const u=oneState();oneEngine.decide(u.chatId,el.dataset.id,'approve');},
 oneStepReject(el){const u=oneState();oneEngine.decide(u.chatId,el.dataset.id,'reject');},
 async oneCopy(el){const chat=oneEngine.chat(oneState().chatId),message=chat?.messages?.find(item=>item.id===el.dataset.message);try{await navigator.clipboard.writeText(message?.text||'');toast(phrase('Copied to clipboard'));}catch{toast(phrase('Could not copy the answer'),true);}},
 oneDownload(el){guard(()=>{const chat=oneEngine.chat(oneState().chatId),message=chat?.messages?.find(item=>item.id===el.dataset.message);const url=URL.createObjectURL(new Blob([message?.text||''],{type:'text/plain'}));const link=document.createElement('a');link.href=url;link.download=`${(chat.title||'answer').replace(/[^\w-]+/g,'-')}.txt`;link.click();URL.revokeObjectURL(url);})();},
 oneAnswerMore(){toast(phrase('More answer actions are not available in Datacube'),false,{placement:'side'});},
 oneRetry(){const u=oneState();u.chatError=null;oneEngine.clearError(u.chatId);guard(()=>oneEngine.retry(u.chatId))();render();},
 oneSkip(){},
 oneStop(){const u=oneState();void oneEngine.stop(u.chatId);render();focus('[data-one-composer]');},
 oneReload(){settle(250);render();},
 oneOpenAgent(el){try{genieAgents.getMetadata(el.dataset.id);location.hash='#/genie-agents?id='+encodeURIComponent(el.dataset.id);}catch(error){toast(error.message,true);}},
 oneAgentQuick(el){const u=oneState(),p=u.pages.agents||={query:'',sort:'relevance',quick:[]},key=el.dataset.value;p.quick=p.quick.includes(key)?p.quick.filter(item=>item!==key):[...p.quick,key];settle(250);render();},
 oneTaskToggle(el){guard(()=>{const task=oneTasks.list().find(item=>item.id===el.dataset.id);oneTasks.setEnabled(el.dataset.id,!task?.enabled);render();})();},
 oneTaskDelete(el){guard(()=>{oneTasks.remove(el.dataset.id);render();})();},
 oneConnectors(){location.hash='#/tess/customizations?tab=connectors';},
 ...MCP_ACTIONS,
 ...CONNECTOR_ACTIONS
};
export const ONI={
 oneComposer(el){oneState().composer=el.value;const form=el.closest('form'),send=form?.querySelector('.one-send:not(.stop)');if(send&&!send.classList.contains('stop')){send.disabled=!el.value.trim();send.classList.toggle('ready',Boolean(el.value.trim()));}if(!el.closest('.on-home')){return;}const hasText=Boolean(el.value.trim());const tab=form.querySelector('.one-tab');if(tab)tab.hidden=hasText;},
 oneFiles(el){const u=oneState();const names=[...el.files].map(file=>file.name).slice(0,5-u.files.length);u.files=[...u.files,...names].slice(0,5);u.menu=null;render();},
 oneChatSearch(el){oneState().search=el.value;render();},
 oneAgentSearch(el){const u=oneState(),p=u.pages.agents||={query:'',sort:'relevance',quick:[]};p.query=el.value;clearTimeout(loadTimer);loadTimer=setTimeout(()=>{settle(150);render();},250);},
 oneAgentSort(el){const u=oneState(),p=u.pages.agents||={query:'',sort:'relevance',quick:[]};p.sort=el.value;settle(150);render();},
 oneConnectorSearch(el){(oneState().pages.connectors||={query:''}).query=el.value;render();},
 oneOverlayField:field,
 oneFeedbackContact(el){const o=S.ui.overlay;if(!o)return;(o.values||={}).contact=el.checked;},
 oneFeedbackText(el){const o=S.ui.overlay;if(!o)return;(o.values||={}).text=el.value;o.error=null;const send=el.form?.querySelector('[data-feedback-send]');if(send)send.disabled=o.sending||!el.value.trim();const message=el.form?.querySelector('[data-feedback-error]');if(message)message.remove();}
};
export const ONS={
 oneSend(){send();},
 async oneFeedbackCapture(){const o=S.ui.overlay;if(!o||o.type!=='oneFeedback'||o.capturing||o.sending)return;o.capturing=true;o.error=null;renderOverlay();try{const shot=await captureScreenshot();if(S.ui.overlay!==o)return;(o.values||={}).screenshot=shot;}catch(error){if(S.ui.overlay!==o)return;o.error=error.message;}o.capturing=false;renderOverlay();},
 oneFeedbackRemoveShot(){const o=S.ui.overlay;if(!o||o.type!=='oneFeedback')return;delete (o.values||={}).screenshot;o.error=null;renderOverlay();},
 async oneFeedbackSubmit(){const o=S.ui.overlay;if(!o||o.sending||!String(o.values?.text||'').trim())return;o.sending=true;o.error=null;renderOverlay();try{await feedbackApi.send(o.values.text,{screenshot:o.values.screenshot||null,mayContact:!!o.values.contact});if(S.ui.overlay!==o)return;closeOneOverlay();toast(phrase('Thank you for your feedback'),false,{placement:'side',icon:'success'});}catch(error){if(S.ui.overlay!==o)return;o.sending=false;o.error=error.message;renderOverlay();focus('.one-feedback textarea');}},
 oneRenameSubmit(){const o=S.ui.overlay;oneEngine.rename(o.id,o.values.title).then(()=>{closeOneOverlay();render();},error=>{o.error=error.message;renderOverlay();focus('.one-modal input');});},
 oneDeleteSubmit(){const o=S.ui.overlay,id=o.id;oneEngine.remove(id).then(()=>{closeOneOverlay();if(oneState().chatId===id&&oneState().sub==='chat')location.hash='#/tess';else render();},error=>{o.error=error.message;renderOverlay();});},
};

// ---- Keyboard, menus and tabs ----
document.addEventListener('keydown',event=>{
 const el=event.target;
 if(el?.id==='home-query'&&event.key==='Escape'&&S.ui.homeMode==='Search'){const box=document.querySelector('#home-inline');if(box&&!box.hidden){event.preventDefault();closeHomeInline();return;}}
 if(el?.id==='home-query'&&event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&['Ask','Code','Search'].includes(S.ui.homeMode)&&el.value.trim()){event.preventDefault();if(S.ui.homeMode==='Search'&&(event.ctrlKey||event.metaKey))openHomeSearchFull(true);else el.form?.requestSubmit();return;}if(!el?.matches?.('[data-one-composer]'))return;
 const home=Boolean(el.closest('.on-home')),u=oneState();
 if(event.key==='Tab'&&home&&!event.shiftKey&&!el.value&&genieOneTopo.prompts().length){event.preventDefault();el.value=genieOneTopo.hint(u.suggestion);u.composer=el.value;render();focus('[data-one-composer]');return;}
 if(event.key==='Enter'&&!event.isComposing&&!event.shiftKey&&true){event.preventDefault();send();}
 if(event.key==='Escape'&&u.menu){u.menu=null;render();}
});
setTimeout(()=>document.addEventListener('click',event=>{
 const u=S.ui.one;if(!u?.menu||!here())return;
 if(event.target.closest('.one-menu,[data-a="onePlus"],[data-a="oneChatMenu"],[data-a="oneMore"],[data-a="oneChatHeaderMenu"],[data-a="oneSubmenu"]'))return;
 u.menu=null;render();
}),0);
let pending=false;
window.addEventListener('local:state',()=>{if(!here()||pending)return;pending=true;queueMicrotask(()=>{pending=false;if(!here()||S.ui.overlay?.type?.startsWith('one'))return;render();});});
