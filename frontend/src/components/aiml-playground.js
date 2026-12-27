import {phrase, t} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {pagePlayground} from '../pages/playground.js';
import '../styles/pages/aiml-playground.css';
const models=[['gpt-oss-120b','GPT OSS 120B'],['gpt-oss-20b','GPT OSS 20B'],['qwen3-next-80b-a3b-instruct','Qwen3 Next Instruct'],['qwen35-122b-a10b','Qwen3.5 122B A10B'],['gemma-3-12b','Gemma 3 12B'],['meta-llama-3-1-8b-instruct','Meta Llama 3.1 8B Instruct']].map(([id,name])=>({id,name,supportsTools:!id.startsWith('meta-')}));
const reference={models,tools:[]};
const choices=s=>s.models??models;
const endpoint=(id='example-endpoint-1')=>({id,modelId:'gpt-oss-120b',tools:[],prompt:'',system:'',systemOpen:false,sync:true,parameters:{temperature:{enabled:false,value:0},topP:{enabled:false,value:.95},topK:{enabled:false,value:1},maxTokens:5000}});
export const newPlaygroundDemoState=()=>({endpoints:[endpoint()],activeEndpoint:'example-endpoint-1',dialog:null,panel:null,menu:'',nextId:2});
const controls={buttons:new Set(['pgConfigure','pgClosePanel','pgModelOpen','pgDialogClose','pgModelUse','pgTools','pgMenu','pgAddEndpoint','pgRemoveEndpoint','pgSystemOpen','pgExample','pgAddReference','pgRemoveTool']),inputs:new Set(['pgPrompt','pgSystem','pgModelQuery','pgSync','ppEnabled','ppValue']),href:()=>false};
function config(s,ep){
 const params=[['temperature',phrase('Temperature'),0,2,.01],['topP','Top P',0,1,.01],['topK','Top K',1,1000,1]];
 return `<section class="apg-config" role="dialog" aria-label="${phrase`Parameter Menu`}"><button class="apg-close btn" data-a="pgClosePanel" aria-label="${phrase`Close configuration`}">×</button><p>${phrase`These parameters control the generation process of the model, affecting the diversity, randomness, and focus of the output.`}</p>${params.map(([key,label,min,max,step])=>{const p=ep.parameters[key],supported=!s.live||(choices(s).find(m=>m.id===ep.modelId)?.parameters||[]).includes(key);return `<div class="apg-parameter"><label>${label} <span>${p.enabled?phrase('On'):phrase('Off')}</span> <input type="checkbox" role="switch" aria-label="${phrase`Toggle for parameter ${label}`}" data-in="ppEnabled" data-key="${key}" ${p.enabled?'checked':''} ${supported?'':'disabled'}></label><div><input type="range" aria-label="${phrase`${label} slider`}" data-in="ppValue" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${p.value}" ${p.enabled&&supported?'':'disabled'}><input type="number" aria-label="${label}" data-in="ppValue" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${p.value}" ${p.enabled&&supported?'':'disabled'}></div></div>`;}).join('')}<label class="apg-max">${phrase`Max tokens`} <input type="number" aria-label="${phrase`Max tokens`}" data-in="ppValue" data-key="maxTokens" min="1" max="${s.live?(choices(s).find(m=>m.id===ep.modelId)?.maxOutputTokens||25000):25000}" value="${ep.parameters.maxTokens}"></label><h4>${phrase`Add other parameter`}</h4><p>${phrase`You can add any parameter by using the field below. Input the parameter name and press Enter.`}</p><input disabled placeholder="${phrase`Add parameter`}" aria-label="${phrase`Add parameter`}"></section><button class="gwk-menu-scrim" data-a="pgClosePanel" aria-label="${phrase`Close configuration`}"></button>`;
}
export function renderPlaygroundDemo(s,seal){
 s=s||newPlaygroundDemoState();
 const multiple=s.endpoints.length>1;
 const pages=s.endpoints.map(ep=>{
  let html=pagePlayground({live:s.live,reference:s.live?{models:choices(s),tools:[]}:reference,status:s.status||'ready',error:ep.error||s.error,notice:ep.notice||s.notice,editable:!s.live||(!ep.busy&&!ep.pending&&choices(s).length>0),busy:ep.busy,pending:!!ep.pending,resource:{turns:ep.turns||[],deletedTurns:[],canRun:s.live&&!ep.pending},endpoints:[ep],demoEndpointCount:s.endpoints.length,activeEndpoint:ep.id,promptDraft:ep.prompt,systemPrompt:ep.system,systemOpen:ep.systemOpen,panel:s.activeEndpoint===ep.id&&s.panel==='tools'?'tools':null,menu:s.activeEndpoint===ep.id?s.menu:'',dialog:s.activeEndpoint===ep.id?s.dialog:null,attachments:[]});
  html=html.replace(/data-a="([^"]+)"/g,'data-a="$1" data-endpoint="'+ep.id+'"').replace(/data-in="([^"]+)"/g,'data-in="$1" data-endpoint="'+ep.id+'"');
  if(multiple)html=html.replace('<input class="pg-file-input"',`<label class="apg-sync"><input type="checkbox" aria-label="${phrase`Sync Chats`}" data-in="pgSync" data-endpoint="${ep.id}" ${ep.sync?'checked':''}>${phrase`Sync`}</label><input class="pg-file-input"`);
  return html;
 }).join('');
 const active=s.endpoints.find(e=>e.id===s.activeEndpoint)||s.endpoints[0];
 const enabled=s.live?{...controls,href:h=>h==='#/ai-gateway',buttons:new Set([...controls.buttons].filter(k=>!['pgTools','pgAddReference','pgExample','pgMenu'].includes(k)).concat(['pgSend','pgStop','pgRetry','pgClearHistory','fbOpen']))}:controls;
 return seal(`<div class="apg ${multiple?'apg-multiple':''}">${multiple?'<header class="apg-head"><h1>Playground</h1></header>':''}${s.live?`<p class="apg-notice" role="status">${esc(t('playground.gatewayNotice'))} <a class="text-link" href="#/ai-gateway">${esc(t('playground.gatewayName'))}</a>.</p>`:''}<div class="apg-panels" style="--apg-count:${s.endpoints.length}">${pages}</div>${s.panel==='config'?config(s,active):''}</div>`,enabled);
}
export function playgroundDemoAction(s,el){
 const ep=s.endpoints.find(e=>e.id===el.dataset.endpoint)||s.endpoints.find(e=>e.id===s.activeEndpoint)||s.endpoints[0];s.activeEndpoint=ep.id;
 switch(el.dataset.demoA){
  case 'pgConfigure':s.panel=s.panel==='config'?null:'config';s.menu='';break;
  case 'pgTools':s.panel=s.panel==='tools'?null:'tools';s.menu='';break;
  case 'pgClosePanel':s.panel=null;break;
  case 'pgMenu':s.menu=s.menu==='code'?'':'code';s.panel=null;break;
  case 'pgModelOpen':s.dialog={kind:'models',query:'',pick:ep.modelId,current:ep.modelId};s.panel=null;break;
  case 'pgModelPick':if(!s.dialog||!choices(s).some(m=>m.id===el.dataset.value))return false;s.dialog.pick=el.dataset.value;break;
  case 'pgModelUse':if(!s.dialog||!choices(s).some(m=>m.id===s.dialog.pick))return false;ep.modelId=s.dialog.pick;if(s.live)ep.parameters.maxTokens=Math.min(ep.parameters.maxTokens,choices(s).find(m=>m.id===ep.modelId)?.maxOutputTokens||25000);if(!choices(s).find(m=>m.id===ep.modelId)?.supportsTools)ep.tools=[];s.dialog=null;break;
  case 'pgDialogClose':s.dialog=null;break;
  case 'pgAddEndpoint':if(s.endpoints.length>=4)return false;{const next=endpoint('example-endpoint-'+s.nextId++);if(s.live){next.modelId=choices(s)[0]?.id||'';next.parameters.maxTokens=Math.min(5000,choices(s)[0]?.maxOutputTokens||5000);}s.endpoints.push(next);}s.panel=null;s.dialog=null;break;
  case 'pgRemoveEndpoint':if(s.endpoints.length<=1)return false;s.endpoints=s.endpoints.filter(e=>e.id!==ep.id);s.activeEndpoint=s.endpoints[0].id;s.panel=null;s.dialog=null;break;
  case 'pgSystemOpen':ep.systemOpen=true;break;
  case 'pgExample':ep.prompt=({function:phrase('How many miles separate Boston and Chicago?'),summary:phrase('Summarize the following example document.'),document:phrase('Answer a question about the example document.')})[el.dataset.value]||'';break;
  case 'pgAddReference':if(!ep.tools.length)ep.tools.push({id:'system.ai.ai_analyze_sentiment',name:'ai_analyze_sentiment'});break;
  case 'pgRemoveTool':ep.tools=ep.tools.filter(t=>t.id!==el.dataset.id);break;
  default:return false;
 }return true;
}
export function playgroundDemoInput(s,el){const ep=s.endpoints.find(e=>e.id===el.dataset.endpoint)||s.endpoints.find(e=>e.id===s.activeEndpoint);if(!ep)return false;
 const key=el.dataset.demoIn,param=el.dataset.key;
 if(key==='pgPrompt'){ep.prompt=el.value.slice(0,20000);if(ep.sync)for(const other of s.endpoints)if(other.sync)other.prompt=ep.prompt;}
 else if(key==='pgSystem')ep.system=el.value.slice(0,20000);
 else if(key==='pgModelQuery'&&s.dialog)s.dialog.query=el.value.slice(0,256);
 else if(key==='pgSync')ep.sync=el.checked;
 else if(key==='ppEnabled'&&['temperature','topP','topK'].includes(param))ep.parameters[param].enabled=el.checked;
 else if(key==='ppValue'&&['temperature','topP','topK','maxTokens'].includes(param)){const value=Number(el.value),range=({temperature:[0,2],topP:[0,1],topK:[1,1000],maxTokens:[1,25000]})[param];if(!Number.isFinite(value))return false;const clamped=Math.max(range[0],Math.min(range[1],value));if(param==='maxTokens')ep.parameters.maxTokens=Math.round(clamped);else ep.parameters[param].value=clamped;}
 else return false;return true;
}
