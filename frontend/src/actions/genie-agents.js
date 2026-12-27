// Tess Agents (SQL › Tess Agents, the Tess spaces of the reference product) on the real API: list, room, instructions, chat, results, feedback and sharing.
import {phrase} from '../core/i18n.js';
import {S,store} from '../core/store.js';
import {GHA,GHI,GHS} from './genie-health.js';
import {queriesIcon} from '../components/queries-icons.js';
import {tessError} from '../services/tess-api.js';
import {tessAgentsApi, unavailable, contextSize, contextWarning, CONTEXT_LIMIT} from '../services/tess-agents-api.js';
import {sessionInfo} from '../core/session-info.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {esc,focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';
import {glyph} from '../core/dc-icons.js';
import {activityApi} from '../services/activity-api.js';
import {openCloneAsset} from './workspace-more.js';
let request,sourceRequest,searchTimer,pending=null,sourcesCache=null;
const filters=()=>({owner:'',location:'',days:0,status:[],tags:[],domains:[]});
export const genieAgentsState=()=>S.ui.genieAgents||={mode:'list',status:'idle',all:[],items:[],total:0,page:1,pageSize:25,query:'',sort:'relevance',view:'list',quick:{mine:false,week:false,favorite:false,certified:false,popular:false},filters:filters(),filtersOpen:false,sections:{owner:true,location:true,status:true,modified:true,tags:true,domains:true},owners:[],locations:[],tagOptions:[],domains:[],ownerQuery:'',tagQuery:'',domainQuery:'',canCreate:true,bannerHidden:true,selected:null,activeConversation:null,prompt:'',roomTab:'chat',settingsDraft:null,roomError:null,showDeleted:false,available:true};
function readListParams(){const p=S.ui.params,u=genieAgentsState(),arrays={};for(const key of ['status','tags','domains']){try{arrays[key]=p[key]?JSON.parse(p[key]):[];}catch{throw Error(phrase('Choose valid Tess Agent filters.'));}}Object.assign(u,{query:p.q||'',sort:p.sort||'relevance',view:p.view||'list',page:Number(p.page||1),quick:Object.fromEntries(['mine','week','favorite','certified','popular'].map(k=>[k,p[k]==='1'])),filters:{owner:p.owner||'',location:p.location||'',days:Number(p.days||0),...arrays},filtersOpen:p.filters==='1'});}
function listUrl(){const u=genieAgentsState(),p=new URLSearchParams();if(u.query)p.set('q',u.query);if(u.sort!=='relevance')p.set('sort',u.sort);if(u.view!=='list')p.set('view',u.view);if(u.page>1)p.set('page',u.page);for(const [k,v]of Object.entries(u.quick))if(v)p.set(k,'1');for(const k of ['owner','location'])if(u.filters[k])p.set(k,u.filters[k]);if(u.filters.days)p.set('days',u.filters.days);for(const k of ['status','tags','domains'])if(u.filters[k].length)p.set(k,JSON.stringify(u.filters[k]));if(u.filtersOpen)p.set('filters','1');return '#/genie-agents'+(p.size?'?'+p:'');}
function navigateList(){clearTimeout(searchTimer);const target=listUrl();if(location.hash===target)return loadGenieAgents({enter:true});location.hash=target;}
// Search, quick filters, owner, last-modified, sort and pages are applied here to what the server listed.
export function listView(u,me=sessionInfo.get().subjectId,now=Date.now()){
 const needle=u.query.trim().toLocaleLowerCase(),week=new Date(now);week.setHours(0,0,0,0);week.setDate(week.getDate()-(week.getDay()+6)%7);
 let rows=u.all.filter(x=>(!needle||[x.name,x.description].join(' ').toLocaleLowerCase().includes(needle))&&(!u.quick.mine||x.ownerId===me)&&(!u.quick.week||Date.parse(x.modifiedAt)>=week.getTime())&&(!u.filters.owner||x.ownerId===u.filters.owner)&&(!u.filters.days||Date.parse(x.modifiedAt)>=now-u.filters.days*86400000));
 const by={name:(a,b)=>a.name.localeCompare(b.name),modified:(a,b)=>Date.parse(b.modifiedAt)-Date.parse(a.modifiedAt),relevance:(a,b)=>needle?((b.name.toLocaleLowerCase().startsWith(needle)?1:0)-(a.name.toLocaleLowerCase().startsWith(needle)?1:0))||Date.parse(b.modifiedAt)-Date.parse(a.modifiedAt):Date.parse(b.modifiedAt)-Date.parse(a.modifiedAt)};
 rows=[...rows].sort(by[u.sort]||by.relevance);
 const total=rows.length,pages=Math.max(1,Math.ceil(total/u.pageSize)),page=Math.min(Math.max(1,u.page),pages);
 return {items:rows.slice((page-1)*u.pageSize,page*u.pageSize),total,page};
}
function applyList(u){Object.assign(u,listView(u));const seen=new Map();for(const x of u.all)if(x.ownerId&&!seen.has(x.ownerId))seen.set(x.ownerId,{id:x.ownerId,name:x.owner});u.owners=[...seen.values()];}
function cancelPending(){pending?.abort();pending=null;}
export function cancelGenieAgents(){request?.abort();request=null;sourceRequest?.abort();sourceRequest=null;clearTimeout(searchTimer);cancelPending();}
// What the room shows for one agent: its definition, the tables it reads and the conversations of this person.
function roomOf(agent,sources,conversations,previous){
 const byId=new Map(sources.map(s=>[s.id,s])),connected=agent.definition.datasets.map(ref=>byId.get(ref.id)||{id:ref.id,name:ref.id,namespace:'',type:'Table',ref,missing:true});
 return {id:agent.id,name:agent.name,owner:agent.owner,description:agent.description,canEdit:true,canAsk:true,revision:agent.revision,agent,config:{description:agent.definition.description,instructions:agent.definition.instructions,sqlExamples:agent.definition.sqlExamples,sources:connected.map(s=>s.id)},sources:connected,sourceUnavailable:connected.some(s=>s.missing),conversations,deletedConversations:[],tags:[],domain:''};
}
async function conversationLines(agentId,conversation,signal){
 const full=await tessAgentsApi.conversation(agentId,conversation.id,signal),recent=full.messages.slice(-20),old=full.messages.slice(0,-20);
 const rows=await Promise.all(recent.map(message=>tessAgentsApi.settle(agentId,conversation.id,message,{signal}).catch(()=>[{id:message.id+':q',role:'user',status:'completed',text:message.prompt},{id:message.id,role:'assistant',status:'completed',text:message.answer,query:message.sql||'',feedback:null}])));
 const plain=old.flatMap(message=>[{id:message.id+':q',role:'user',status:'completed',text:message.prompt},{id:message.id,role:'assistant',status:'completed',text:message.answer,query:message.sql||'',feedback:message.feedback==='good'?'up':message.feedback==='bad'?'down':null}]);
 return {...conversation,etag:full.etag,revision:full.revision,messages:[...plain,...rows.flat()],loaded:true};
}
export async function loadGenieAgents({enter=false}={}){
 request?.abort();cancelPending();const ctl=request=new AbortController(),u=genieAgentsState(),id=S.ui.params.id,current=()=>request===ctl&&S.ui.route==='genie-agents';u.mode=id?'room':'list';u.status='loading';u.error=null;if(id)u.selected=null;render();
 try{
  if(id){
   const [agent,sources,conversations,available]=await Promise.all([tessAgentsApi.get(id,ctl.signal),tessAgentsApi.sources(ctl.signal).catch(()=>[]),tessAgentsApi.conversations(id,ctl.signal),tessAgentsApi.available(ctl.signal)]);if(!current())return;
   void activityApi.record('genie_agent',id);
   sourcesCache=sources;u.available=available;u.selected=roomOf(agent,sources,conversations.map(c=>({id:c.id,title:c.title,revision:c.revision,messages:[],loaded:false})));
   const wanted=S.ui.params.chat;u.activeConversation=u.selected.conversations.some(c=>c.id===wanted)?wanted:null;
   if(u.activeConversation){const c=u.selected.conversations.find(c=>c.id===u.activeConversation);Object.assign(c,await conversationLines(id,c,ctl.signal));if(!current())return;}
   u.roomPanel=null;u.ctxTab='about';u.aboutEdit=null;u.instrDraft=null;u.exForm=null;u.exMenu=false;u.sourceQuery='';u.exampleQuery='';u.roomError=null;u.prompt='';
  }else{if(enter)readListParams();u.all=await tessAgentsApi.list(ctl.signal);if(!current())return;applyList(u);u.selected=null;}
  u.status='ready';
 }catch(error){if(!current()||ctl.signal.aborted)return;u.error=error?.status===404&&id?phrase('This Tess Agent was not found or is not available to you.'):error.message;u.status='error';u.selected=null;if(!id)Object.assign(u,{items:[],total:0});}
 if(current())render();
}
export function openGenieAgent(id){clearTimeout(searchTimer);const target='#/genie-agents?id='+encodeURIComponent(id);if(location.hash===target)return loadGenieAgents();location.hash=target;}
export function closeGenieAgentsOverlay(options={}){sourceRequest?.abort();sourceRequest=null;const draft=genieAgentsState();if(draft.creating){draft.creating=false;render();}const opener=closeOverlay();renderOverlay();if(options.restoreFocus!==false)focus(opener);}
function requireRoom(){const u=genieAgentsState();if(!u.selected)throw Error(phrase('This Tess Agent is unavailable.'));return u;}
function applySources(o,sources){
 const allowed=new Set(sources.map(row=>row.id)),requested=o.pendingSources??o.selected,selected=requested.filter(id=>allowed.has(id));
 const revoked=selected.length!==requested.length;Object.assign(o,{sources,selected,status:'ready',pendingSources:null});if(revoked)o.error=phrase('One or more selected sources are unavailable. Review the remaining selection.');return o;
}
async function connect(el,{id,folder='Home',parent=null,sources=[]}={}){
 if(!Array.isArray(sources)||sources.length>64)throw Error(phrase('Choose up to 64 tables.'));
 const room=id?requireRoom().selected:null;
 if(!id){genieAgentsState().creating=true;render();}openOverlay('genieAgentsConnect',el);const o=S.ui.overlay;Object.assign(o,{id,folder,parent,revision:room?.revision,selected:[],pendingSources:[...(room?.config.sources||sources)],sources:[],status:'loading',query:'',tab:'for-you',typeFilter:''});renderOverlay();sourceRequest?.abort();const ctl=sourceRequest=new AbortController();
 try{const available=await tessAgentsApi.sources(ctl.signal);if(S.ui.overlay!==o||ctl.signal.aborted)return;sourcesCache=available;
  // The catalog page passes the full name of a table (catalog.schema.table); the agent wants its dataset.
  o.pendingSources=o.pendingSources.map(value=>available.find(s=>s.id===value||s.fullName===value)?.id??value);applySources(o,available);}
 catch(error){if(S.ui.overlay!==o||ctl.signal.aborted)return;Object.assign(o,{status:'error',sources:[],selected:[],pendingSources:null,error:error.message});}if(S.ui.overlay===o){renderOverlay();focus('[data-focus="genie-connect-search"]');}
}
// parent: Workspace folder id the creation started from; kept in the dialog until the server accepts a parentId.
export function newGenieAgent(el,{folder='Home',parent=null,sources=[]}={}){return connect(el,{folder,parent,sources});}
const menu=body=>`<div class="popover genie-agents-popover" role="menu" data-pop-root tabindex="-1">${body}</div>`;
const item=(label,action,{id,value,disabled=false,checked}={})=>`<button class="menu-item" role="${checked===undefined?'menuitem':'menuitemradio'}"${checked===undefined?'':' aria-checked="'+checked+'"'} data-a="${action}"${id?' data-id="'+esc(id)+'"':''}${value?' data-value="'+esc(value)+'"':''}${disabled?' disabled':''}>${checked===undefined?'':'<span class="queries-menu-check" aria-hidden="true">'+(checked?(action==='genieSort'?queriesIcon('sort'):'✓'):'')+'</span>'}${esc(label)}</button>`;
export function genieAgentsOverlay(o){
 const u=genieAgentsState();
 if(o.type==='genieAgentsDescribe')return `<div class="modal-wrap genie-connect-wrap" data-modal-root><section class="modal gr-describe" role="dialog" aria-modal="true" aria-label="${phrase`New Tess Agent`}"><button type="button" class="gr-ib gr-describe-x" data-a="genieClose" aria-label="${phrase`Close`}">${glyph('close')}</button><h2>${phrase`What should your Tess agent do?`}</h2><div class="gr-describe-box"><textarea aria-label="${phrase`Describe your Tess agent`}" placeholder="${phrase`Describe what your agent should help with, from a broad topic like sales to specific tables you have in mind.`}" disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"></textarea><button type="button" class="gr-send" disabled aria-label="${phrase`Create`}">${glyph('arrow-up')}</button></div><button type="button" class="gr-manual" data-a="genieSelectManual">${glyph('plus')}${phrase`Select tables manually`}</button></section></div>`;
 if(o.type==='genieAgentsSort')return menu([['relevance',phrase('Relevance')],['name',phrase('Name')],['modified',phrase('Modified')]].map(([value,label])=>item(label,'genieSort',{value,checked:value===u.sort})).join(''));
 if(o.type==='genieAgentsView')return menu([['list',phrase('List')],['detail',phrase('Detail')],['grid',phrase('Grid')]].map(([value,label])=>item(label,'genieView',{value,checked:value===u.view})).join(''));
 if(o.type==='genieAgentsDomain')return menu(`<input aria-label="${phrase`Search domains`}" placeholder="${phrase`Search`}" data-in="genieDomainSearch" data-focus="genie-domain-menu-search" value="${esc(u.domainQuery)}">`+(u.domains.filter(v=>v.toLocaleLowerCase().includes(u.domainQuery.toLocaleLowerCase())).map(v=>item(v,'genieDomainToggle',{value:v})).join('')||`<p>${phrase`No results found`}</p>`));
 if(o.type==='genieAgentsRoomMenu')return menu(item(phrase('Export to metric view'),'genieOff',{disabled:true})+item(phrase('Clone'),'genieClone',{id:genieAgentsState().selected?.id})+item(phrase('Assign certification'),'genieOff',{disabled:true})+item(phrase('Move to trash'),'genieTrashOpen',{id:genieAgentsState().selected?.id,disabled:true})+item(phrase('Send feedback'),'oneFeedback'));
 if(o.type==='genieAgentsRow'){const m=genieAgentsState().all.find(x=>x.id===o.id)||genieAgentsState().selected;if(!m)return '';return menu(item(phrase('Open'),'genieOpen',{id:m.id})+item(phrase('Preview'),'geniePreview',{id:m.id})+item(phrase('Rename'),'genieRenameOpen',{id:m.id})+item(phrase('Copy link'),'genieCopyLink',{id:m.id})+item(phrase('Move to trash'),'genieTrashOpen',{id:m.id,disabled:true}));}
 if(o.type==='genieAgentsChatMenu')return menu(item(phrase('Rename'),'genieChatRenameOpen',{id:o.chatId,disabled:true})+item(phrase('Move to trash'),'genieChatTrashOpen',{id:o.chatId,disabled:true}));
 const titles={genieAgentsConnect:phrase('Connect your data'),genieAgentsPreview:phrase('Preview Tess Agent'),genieAgentsRename:phrase('Rename Tess Agent'),genieAgentsTrash:phrase('Move to trash'),genieAgentsChatRename:phrase('Rename conversation'),genieAgentsChatTrash:phrase('Move conversation to trash'),genieAgentsChatDelete:phrase('Delete chat')},title=titles[o.type];if(!title)return '';
 let body,confirm=phrase('Save');
 if(o.type==='genieAgentsConnect'){const needle=o.query.trim().toLocaleLowerCase(),rows=o.sources.filter(s=>(!needle||[s.name,s.namespace].join(' ').toLocaleLowerCase().includes(needle))&&(!o.typeFilter||s.type===o.typeFilter)&&(o.tab!=='metric'||s.type==='Metric view')&&o.tab!=='connectors');const forYou=o.tab==='for-you';let shown=rows;if(forYou){const byId=new Map(rows.map(x=>[x.id,x])),picked=[];for(const entry of store.get().recents||[]){if(picked.length>=5)break;if(entry?.id==='samples'){picked.push({id:'samples',name:'samples',catalog:true});continue;}const found=byId.get(entry?.id);if(found&&!picked.includes(found))picked.push(found);}shown=picked.length?picked:rows.slice(0,5);}
const rowHtml=shown.map(x=>x.catalog?`<button type="button" class="genie-connect-row genie-connect-catalog" data-a="genieConnectCatalog" data-value="${esc(x.id)}"><span class="genie-connect-row-icon">${resourceTypeIcon('samples','catalog-tree')}</span><span class="genie-connect-row-name">${esc(x.name)}</span><span class="genie-connect-row-chevron" aria-hidden="true">${queriesIcon('right')}</span></button>`:`<label class="genie-connect-row"><input type="checkbox" data-in="genieConnectSource" data-value="${esc(x.id)}"${o.selected.includes(x.id)?' checked':''}><span class="genie-connect-row-icon">${resourceTypeIcon(x.type)}</span><span class="genie-connect-row-name">${esc(x.name)}</span><span class="genie-connect-row-namespace">${esc(x.namespace)}</span></label>`).join('');
body=`<div class="genie-connect-body"><p class="genie-connect-lead">${phrase`Tess Agents empower you to uncover meaningful insights from your data. Just upload your datasets, provide instructions, and simply ask your data questions.`}</p><div class="genie-connect-top"><div class="genie-connect-left"><div class="genie-connect-search"><label class="genie-connect-field"><span class="icon" aria-hidden="true">${queriesIcon('search')}</span><input aria-label="${phrase`Search`}" placeholder="${phrase`Search`}" data-in="genieConnectSearch" data-focus="genie-connect-search" value="${esc(o.query)}"></label><span class="genie-connect-filter"><select aria-label="${phrase`Data source type`}" data-in="genieConnectType"><option value="">${phrase`All types`}</option>${['Table','View','Metric view'].map(t=>'<option'+(o.typeFilter===t?' selected':'')+'>'+t+'</option>').join('')}</select><span class="icon" aria-hidden="true">${queriesIcon('filters')}</span></span></div><div class="genie-connect-tabs">${[['for-you',phrase('For you')],['all',phrase('All')],['metric',phrase('Metric views')],['connectors',phrase('Connectors')]].map(([value,label])=>`<button type="button" data-a="genieConnectTab" data-value="${value}" aria-pressed="${o.tab===value}">${label}</button>`).join('')}</div></div><button type="button" class="icon-btn genie-connect-refresh" data-a="genieConnectRefresh" aria-label="${phrase`Refresh`}">${queriesIcon('refresh')}</button></div><div class="genie-connect-results">${o.status==='loading'?`<div role="status" class="genie-connect-empty">${phrase`Loading data sources`}</div>`:o.status==='error'?'<p role="alert" class="genie-connect-empty">'+esc(o.error)+'</p>':shown.length?(forYou?'<span class="genie-connect-recent">Recent ('+shown.length+')</span>':'')+rowHtml:'<p class="genie-connect-empty">'+(o.tab==='connectors'?phrase('No local connectors are available.'):phrase('No data sources matched your search.'))+'</p>'}</div>${o.selected.length?'<small class="genie-connect-count">'+phrase`${o.selected.length} selected`+'</small>':''}</div>`;confirm=o.id?phrase('Save'):phrase('Create manually');}
 else if(o.type==='genieAgentsPreview'){const p=o.preview;body=`<div class="genie-preview-body"><h3>${esc(p.name)}</h3><p>${esc(p.description||phrase('No description'))}</p><dl><dt>${phrase`Owner`}</dt><dd>${esc(p.owner||'—')}</dd><dt>${phrase`Domain`}</dt><dd>${esc(p.domain||'—')}</dd><dt>${phrase`Tags`}</dt><dd>${esc(p.tags.join(', ')||'—')}</dd></dl><h3>${phrase`Data`}</h3>${p.sources.length?'<ul>'+p.sources.map(s=>'<li>'+esc(s.namespace+'.'+s.name)+'</li>').join('')+'</ul>':`<p>${phrase`No authorized sources are available.`}</p>`}<p>${phrase`Preview reads metadata only. It does not ask a question or run a query.`}</p></div>`;confirm=phrase('Open');}
 else if(['genieAgentsRename','genieAgentsChatRename'].includes(o.type))body=`<label class="form-field">${phrase`Name`}<input aria-label="${phrase`Name`}" data-in="genieRenameInput" data-focus="genie-name" value="${esc(o.name)}" required></label>`;
 else if(o.type==='genieAgentsChatDelete'){body=`<p>${phrase`Delete "${esc(o.name)}" for good? Tess forgets it and it cannot be restored.`}</p>`;confirm=phrase('Delete');}
 else{body=`<p>${phrase`Move ${esc(o.name)} to trash? You can restore it ${o.type==='genieAgentsChatTrash'?phrase('from deleted conversations'):phrase('in Workspace')}.`}</p>`;confirm=phrase('Move to trash');}
 return `<div class="modal-wrap genie-connect-wrap" data-modal-root><section class="modal genie-connect-modal" role="dialog" aria-modal="true" aria-labelledby="genie-dialog-title"><header><h2 id="genie-dialog-title">${title}</h2><button class="icon-btn" data-a="genieClose" aria-label="${phrase`Close`}">${o.type==='genieAgentsConnect'?queriesIcon('close'):'×'}</button></header><form data-submit="genieConfirm">${body}${o.error&&o.status!=='error'?'<p class="form-error" role="alert">'+esc(o.error)+'</p>':''}<footer><button class="btn" type="button" data-a="genieClose">${o.type==='genieAgentsPreview'?phrase('Close'):phrase('Cancel')}</button><button class="btn primary" type="submit"${o.type==='genieAgentsConnect'&&(!o.selected.length||o.status!=='ready')?' disabled':''}>${confirm}</button></footer></form></section></div>`;
}
const OFF_TITLE=phrase('Not available in this installation yet');
const quoted=revision=>`"${revision}"`;
function chatUrl(chat){const u=genieAgentsState(),p=new URLSearchParams({id:u.selected.id});if(chat)p.set('chat',chat);S.ui.params={id:u.selected.id,...(chat?{chat}:{})};history.replaceState(null,'','#/genie-agents?'+p);}
const activeConversation=u=>u.selected.conversations.find(c=>c.id===u.activeConversation);
const sourcesOf=agent=>agent.definition.datasets.map(ref=>(sourcesCache||[]).find(s=>s.id===ref.id)||{id:ref.id,name:ref.id,namespace:'',type:'Table'});
const rowOf=id=>{const u=genieAgentsState();return u.all.find(x=>x.id===id)||(u.selected?.id===id?u.selected.agent:null);};
// A change of the agent comes back with its new revision; the room keeps its conversations.
function replaceAgent(u,agent){const keep=u.selected.conversations;u.selected=roomOf(agent,sourcesCache||[],keep);u.all=u.all.map(x=>x.id===agent.id?agent:x);}
function unavailableNow(u,error){if(unavailable(error)&&error?.status!==422||error?.code==='capability_unsupported'){u.available=false;return true;}return false;}
async function saveField(u,fields,message){
 try{const agent=await tessAgentsApi.update(u.selected.agent,fields);replaceAgent(u,agent);u.roomError=null;toast(message);return true;}
 catch(error){u.roomError=error?.status===409||error?.status===412?phrase('This Tess Agent changed in the meantime. Reload it to see the latest settings.'):error?.status===403||error?.status===404?phrase('You can only change Tess Agents you can edit.'):error.message;return false;}
}
export const GNA={
 ...GHA,
 genieClose:closeGenieAgentsOverlay,genieRetry(){return loadGenieAgents({enter:true});},genieNew(el){openOverlay('genieAgentsDescribe',el);renderOverlay();},genieSelectManual(el){return connect(el,{});},genieList(){cancelPending();location.hash='#/genie-agents';},
 genieOpen(el){const id=el.dataset.id;closeGenieAgentsOverlay({restoreFocus:false});return openGenieAgent(id);},
 geniePreview(el){const agent=rowOf(el.dataset.id);if(!agent)throw Error(phrase('This Tess Agent is unavailable.'));const definition=agent.definition;openOverlay('genieAgentsPreview',el);Object.assign(S.ui.overlay,{id:agent.id,preview:{id:agent.id,name:agent.name,description:agent.description,owner:agent.owner,domain:'',tags:[],sources:sourcesOf({definition})}});renderOverlay();},
 genieClear(){const u=genieAgentsState();u.query='';u.page=1;return navigateList();},genieReset(){const u=genieAgentsState();u.query='';u.quick={mine:false,week:false,favorite:false,certified:false,popular:false};u.filters=filters();u.page=1;return navigateList();},genieFilters(){const u=genieAgentsState();u.filtersOpen=!u.filtersOpen;return navigateList();},genieQuick(el){const u=genieAgentsState(),k=el.dataset.value;if(!['mine','week'].includes(k))return;u.quick[k]=!u.quick[k];u.page=1;return navigateList();},genieSection(el){const u=genieAgentsState(),k=el.dataset.value;if(Object.hasOwn(u.sections,k)){u.sections[k]=!u.sections[k];render();}},
 genieSortMenu(el){openOverlay('genieAgentsSort',el);renderOverlay();},genieViewMenu(el){openOverlay('genieAgentsView',el);renderOverlay();},genieDomainMenu(el){openOverlay('genieAgentsDomain',el);renderOverlay();},genieSort(el){genieAgentsState().sort=el.dataset.value;closeOverlay();return navigateList();},genieView(el){genieAgentsState().view=el.dataset.value;closeOverlay();return navigateList();},genieDomainToggle(){closeOverlay();},geniePage(el){genieAgentsState().page=Number(el.dataset.value);return navigateList();},
 genieFavorite(){toast(OFF_TITLE);},genieBannerDismiss(){genieAgentsState().bannerHidden=true;render();},
 genieRowMenu(el){if(!rowOf(el.dataset.id))throw Error(phrase('This Tess Agent is unavailable.'));openOverlay('genieAgentsRow',el);S.ui.overlay.id=el.dataset.id;renderOverlay();},genieRoomMenu(el){openOverlay('genieAgentsRoomMenu',el);S.ui.overlay.id=requireRoom().selected.id;renderOverlay();},
 genieClone(el){const m=rowOf(el.dataset.id);if(!m)throw Error(phrase('This Tess Agent is unavailable.'));closeGenieAgentsOverlay({restoreFocus:false});return openCloneAsset(el,{id:m.id,kind:'tess_agent',name:m.name,parent:null});},
 genieRenameOpen(el){const m=rowOf(el.dataset.id);if(!m)throw Error(phrase('This Tess Agent is unavailable.'));openOverlay('genieAgentsRename',el);Object.assign(S.ui.overlay,{id:m.id,name:m.name,expectedName:m.name});renderOverlay();},genieTrashOpen(){toast(OFF_TITLE);},
 async genieCopyLink(el){const m=rowOf(el.dataset.id);if(!m)throw Error(phrase('This Tess Agent is unavailable.'));closeGenieAgentsOverlay();await navigator.clipboard.writeText(location.origin+'/#/genie-agents?id='+encodeURIComponent(m.id));toast(phrase('Tess Agent link copied'));},
 genieConnectEdit(el){return connect(el,{id:requireRoom().selected.id});},genieConnectCatalog(el){const o=S.ui.overlay;if(o?.type!=='genieAgentsConnect')return;o.tab='all';o.query=el.dataset.value+'.';renderOverlay();},genieConnectTab(el){const o=S.ui.overlay;if(o?.type!=='genieAgentsConnect')return;o.tab=el.dataset.value;renderOverlay();},
 async genieConnectRefresh(){const o=S.ui.overlay;if(o?.type!=='genieAgentsConnect')return;sourceRequest?.abort();const ctl=sourceRequest=new AbortController();o.status='loading';o.error=null;o.pendingSources=[...o.selected];renderOverlay();try{const sources=await tessAgentsApi.sources(ctl.signal);if(S.ui.overlay!==o||ctl.signal.aborted)return;sourcesCache=sources;applySources(o,sources);}catch(error){if(S.ui.overlay!==o||ctl.signal.aborted)return;o.status='error';o.error=error.message;}if(S.ui.overlay===o)renderOverlay();},
 genieConfigure(){const u=requireRoom();u.roomPanel=u.roomPanel==='context'?null:'context';u.aboutEdit=null;u.exForm=null;u.exMenu=false;render();},
 genieHistory(){const u=requireRoom();u.roomPanel=u.roomPanel==='history'?null:'history';render();},
 genieCtxTab(el){const u=requireRoom();u.ctxTab=el.dataset.value;u.aboutEdit=null;u.exForm=null;u.exMenu=false;u.instrDraft=null;render();},
 genieAboutEdit(el){const u=requireRoom(),f=el?.dataset?.value;u.aboutEdit=f?{field:f,value:f==='name'?u.selected.name:u.selected.config.description||''}:null;render();focus('[data-focus="gr-about"]');},
 genieExMenu(){const u=requireRoom();u.exMenu=!u.exMenu;render();},
 genieExOpen(el){const u=requireRoom(),i=Number(el.dataset.index),x=i>=0?u.selected.config.sqlExamples[i]:null;u.exMenu=false;u.exForm={index:i,question:x?.question||'',sql:x?.sql||'',error:null};render();focus('[data-focus="gr-ex-question"]');},
 genieExCancel(){const u=requireRoom();u.exForm=null;render();},
 async genieExRemove(el){const u=requireRoom();await saveField(u,{sqlExamples:u.selected.config.sqlExamples.filter((_,i)=>i!==Number(el.dataset.index))},phrase('Example deleted'));u.exForm=null;render();},
 genieNewChat(){cancelPending();const u=requireRoom();u.activeConversation=null;u.prompt='';u.roomError=null;chatUrl(null);render();},
 async genieChat(el){cancelPending();const u=requireRoom(),id=el.dataset.id,c=u.selected.conversations.find(c=>c.id===id);if(!c)throw Error(phrase('This conversation is unavailable.'));u.activeConversation=id;u.prompt='';u.roomError=null;chatUrl(id);if(!c.loaded){u.status='ready';render();try{Object.assign(c,await conversationLines(u.selected.id,c));}catch(error){u.roomError=error.message;}}render();},
 genieSuggestion(el){const u=requireRoom();u.prompt=el.dataset.value;render();focus('[data-focus="genie-prompt"]');},
 async genieSend(){
  const u=requireRoom(),sel=u.selected,text=u.prompt.trim();if(pending||!text)return;u.roomError=null;
  const controller=pending=new AbortController(),temp=[{id:'pending:q',role:'user',status:'completed',text},{id:'pending',role:'assistant',status:'pending',text:phrase('Writing the query…')}];
  let conversation=activeConversation(u),line;
  try{
   if(!conversation){const created=await tessAgentsApi.createConversation(sel.agent,text);conversation={id:created.id,title:created.title,revision:created.revision,etag:created.etag,messages:[],loaded:true};sel.conversations.unshift(conversation);u.activeConversation=conversation.id;chatUrl(conversation.id);}
   conversation.messages.push(...temp);u.prompt='';render();
   const message=await tessAgentsApi.send(sel.id,conversation,text);
   if(controller.signal.aborted)throw new DOMException('stopped','AbortError');
   conversation.revision=message.conversationRevision;conversation.etag=quoted(message.conversationRevision);
   const keep=conversation.messages.filter(m=>!m.id.startsWith('pending'));
   conversation.messages=[...keep,{id:message.id+':q',role:'user',status:'completed',text:message.prompt},{id:message.id,role:'assistant',status:'pending',text:message.answer,query:message.sql||'',feedback:null}];render();
   const rows=await tessAgentsApi.settle(sel.id,conversation.id,message,{signal:controller.signal});
   conversation.messages=[...keep,...rows];
  }catch(error){
   if(conversation)conversation.messages=conversation.messages.filter(m=>!m.id.startsWith('pending'));
   if(error?.name==='AbortError'||controller.signal.aborted)u.roomError=null;
   else if(unavailableNow(u,error))u.roomError=null;
   else{u.prompt=text;u.roomError=error?.status===409||error?.status===412?phrase('This conversation changed in the meantime. Reload and try again.'):error?.status===429?phrase('Tess is busy or the conversation is full. Try again shortly or start a new chat.'):tessError(error).message;}
  }
  if(pending===controller)pending=null;line=null;void line;render();
 },
 genieStop(){const u=requireRoom();pending?.abort();pending=null;const c=activeConversation(u);if(c)c.messages=c.messages.filter(m=>!m.id.startsWith('pending'));render();},
 async genieFeedback(el){
  const u=requireRoom(),c=activeConversation(u),m=c?.messages.find(m=>m.id===el.dataset.id);if(!c||!m)return;
  const value=m.feedback===el.dataset.value?null:el.dataset.value;if(value===null){toast(phrase('Feedback cannot be withdrawn yet.'));return;}
  try{const full=await tessAgentsApi.conversation(u.selected.id,c.id);c.etag=full.etag;c.revision=full.revision;const done=await tessAgentsApi.feedback(u.selected.id,c,m.id,value);m.feedback=done.feedback==='good'?'up':done.feedback==='bad'?'down':value;c.revision=done.conversationRevision??c.revision;c.etag=quoted(c.revision);toast(phrase('Feedback saved'));}
  catch(error){u.roomError=error.message;}render();
 },
 async genieCopyResponse(el){const u=requireRoom(),m=activeConversation(u)?.messages.find(m=>m.id===el.dataset.id);if(!m)throw Error(phrase('This response is unavailable.'));await navigator.clipboard.writeText([m.text,m.query].filter(Boolean).join('\n\n'));toast(phrase('Response copied'));},
 genieChatMenu(){toast(OFF_TITLE);},genieChatDeleteOpen(el){const u=requireRoom(),c=u.selected.conversations.find(x=>x.id===el.dataset.id);if(!c)throw Error(phrase('This conversation is unavailable.'));openOverlay('genieAgentsChatDelete',el);Object.assign(S.ui.overlay,{id:c.id,name:c.title});renderOverlay();},genieChatRenameOpen(){},genieChatTrashOpen(){},genieChatRestore(){},
};
const toggle=(list,value)=>list.includes(value)?list.filter(v=>v!==value):[...list,value];
function changeFilter(fn){const u=genieAgentsState();fn(u.filters);u.page=1;return navigateList();}
export const GNI={
 ...GHI,
 genieSearch(el){const u=genieAgentsState();u.query=el.value;u.page=1;clearTimeout(searchTimer);searchTimer=setTimeout(navigateList,200);},genieOwnerSearch(el){genieAgentsState().ownerQuery=el.value;render();},genieTagSearch(el){genieAgentsState().tagQuery=el.value;render();},genieDomainSearch(el){genieAgentsState().domainQuery=el.value;S.ui.overlay?.type==='genieAgentsDomain'?renderOverlay():render();},genieOwner(el){return changeFilter(f=>f.owner=el.checked?el.dataset.value:'');},genieLocation(el){return changeFilter(f=>f.location=el.value);},genieStatus(el){return changeFilter(f=>f.status=toggle(f.status,el.dataset.value));},genieDays(el){return changeFilter(f=>f.days=Number(el.dataset.value));},genieTag(el){return changeFilter(f=>f.tags=toggle(f.tags,el.dataset.value));},genieDomain(el){return changeFilter(f=>f.domains=toggle(f.domains,el.dataset.value));},
 genieConnectSearch(el){S.ui.overlay.query=el.value;renderOverlay();},genieConnectType(el){S.ui.overlay.typeFilter=el.value;renderOverlay();},
 genieConnectSource(el){const o=S.ui.overlay;if(o?.type!=='genieAgentsConnect'||o.status!=='ready')return;const id=el.dataset.value;if(!o.sources.some(row=>row.id===id)){o.error=phrase('This source is unavailable.');}else if(!o.selected.includes(id)&&o.selected.length>=64){o.error=phrase('Select up to 64 tables.');}else{o.selected=toggle(o.selected,id);o.error=null;}renderOverlay();},
 genieRenameInput(el){S.ui.overlay.name=el.value;},
 geniePrompt(el){const u=genieAgentsState();u.prompt=el.value;const button=document.querySelector('.genie-prompt [data-a="genieSend"]');if(button)button.disabled=!el.value.trim()||!u.selected?.canAsk||!u.available;},
 genieAboutInput(el){const u=genieAgentsState();if(u.aboutEdit){u.aboutEdit.value=el.value;const save=document.querySelector('.gr-edit button[type=submit]');if(save&&u.aboutEdit.field==='name')save.disabled=!el.value.trim();}},
 genieInstrInput(el){const u=genieAgentsState();u.instrDraft=el.value;const d={instructions:el.value,sqlExamples:u.selected.config.sqlExamples||[]},size=contextSize(d),warn=contextWarning(d),count=document.querySelector('[data-context-count]'),note=document.querySelector('[data-context-warning]'),save=document.querySelector('.gr-instr button[type=submit]');if(count)count.textContent=size+' / '+CONTEXT_LIMIT;if(note){note.textContent=warn;note.hidden=!warn;note.className=size>CONTEXT_LIMIT?'genie-context-warning over':'genie-context-warning';}if(save)save.disabled=el.value===(u.selected.config.instructions??'')||size>CONTEXT_LIMIT;},
 genieExForm(el){const u=genieAgentsState();if(u.exForm){u.exForm[el.dataset.field]=el.value;const save=document.querySelector('.gr-exform button[type=submit]');if(save)save.disabled=!u.exForm.question.trim()||!u.exForm.sql.trim();}},
 genieSourceFilter(el){genieAgentsState().sourceQuery=el.value;render();focus('[data-focus="gr-source-filter"]');},
 genieExampleSearch(el){genieAgentsState().exampleQuery=el.value;render();focus('[data-focus="gr-ex-search"]');},
 genieShowDeleted(){},
};
export const GNS={
 ...GHS,
 genieSend:GNA.genieSend,
 async genieSaveSettings(){const u=requireRoom();if(u.instrDraft===null)return;if(await saveField(u,{instructions:u.instrDraft},phrase('Instructions saved')))u.instrDraft=null;render();},
 async genieAboutSave(){const u=requireRoom(),e=u.aboutEdit;if(!e)return;const fields=e.field==='name'?{name:e.value.trim()}:{description:e.value};if(e.field==='name'&&!fields.name)return;if(await saveField(u,fields,e.field==='name'?phrase('Name saved'):phrase('Description saved')))u.aboutEdit=null;render();},
 async genieExSave(){const u=requireRoom(),f=u.exForm;if(!f||!f.question.trim()||!f.sql.trim())return;const list=[...u.selected.config.sqlExamples],row={question:f.question.trim(),sql:f.sql};if(f.index>=0)list[f.index]=row;else list.push(row);if(await saveField(u,{sqlExamples:list},phrase('Example saved')))u.exForm=null;else f.error=u.roomError;render();},
 async genieConfirm(){
  const o=S.ui.overlay;if(!o?.type.startsWith('genieAgents')||o.saving)return;
  try{
   if(o.type==='genieAgentsPreview'){closeGenieAgentsOverlay({restoreFocus:false});return openGenieAgent(o.id);}
   o.saving=true;o.error=null;renderOverlay();
   if(o.type==='genieAgentsConnect'){
    const refs=o.selected.map(id=>o.sources.find(s=>s.id===id)?.ref).filter(Boolean);
    if(o.id){const u=requireRoom(),agent=await tessAgentsApi.update(u.selected.agent,{datasets:refs});closeGenieAgentsOverlay({restoreFocus:false});replaceAgent(u,agent);if(u.settingsDraft&&u.settingsDraft.revision!==o.revision)u.roomError=phrase('This Tess Agent changed in another tab. Your unsaved settings were kept.');toast(phrase('Data connected'));render();return;}
    const agent=await tessAgentsApi.create({name:phrase('Untitled Tess Agent'),description:'',datasets:refs,instructions:'',parentId:o.parent||undefined});closeGenieAgentsOverlay({restoreFocus:false});return openGenieAgent(agent.id);
   }
   if(o.type==='genieAgentsChatDelete'){const u=requireRoom();await tessAgentsApi.forgetConversation(u.selected.id,o.id);closeGenieAgentsOverlay({restoreFocus:false});u.selected.conversations=u.selected.conversations.filter(x=>x.id!==o.id);if(u.activeConversation===o.id){u.activeConversation=null;chatUrl();}toast(phrase('Chat deleted'));render();return;}
   if(o.type==='genieAgentsRename'){const row=rowOf(o.id);if(!row)throw Error(phrase('This Tess Agent is unavailable.'));if(row.name!==o.expectedName)throw Error(phrase('This Tess Agent changed in the meantime. Reload and try again.'));const agent=await tessAgentsApi.update(row,{name:o.name});closeGenieAgentsOverlay({restoreFocus:false});const u=genieAgentsState();u.all=u.all.map(x=>x.id===agent.id?agent:x);if(u.selected?.id===agent.id)replaceAgent(u,agent);else applyList(u);toast(phrase('Tess Agent renamed'));render();return;}
  }catch(error){if(S.ui.overlay===o){o.saving=false;o.error=error?.status===409||error?.status===412?phrase('This Tess Agent changed in the meantime. Reload and try again.'):error?.status===403||error?.status===404?phrase('You can only change Tess Agents you can edit.'):error.message;renderOverlay();}}
 },
};
