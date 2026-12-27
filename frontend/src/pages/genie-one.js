import {spinner} from '../shell/skeletons.js';
import {S} from '../core/store.js';
import {phrase, t} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {sessionInfo} from '../core/session-info.js';
import {ic} from '../core/icons.js';
import {answerSources} from '../components/tess-answer.js';
import {oi,lamp,skeleton,when,paragraphs} from '../components/genie-one-ui.js';
import art from '../core/one-promo-art.json';
import {oneEngine} from '../services/genie-one-engine.js';
import {timelineHtml} from '../components/tess-timeline.js';
import {timelineHeader} from '../services/tess-steps.js';
import {oneTimelineHelpers,needsDecision} from '../components/genie-one-timeline.js';
import {ONE_CONNECTOR_ICONS,oneTasks,oneConnectors,oneSettings,ONE_TASK_SUGGESTIONS} from '../services/genie-one.js';
import {genieOneTopo,COMPOSER_HINT} from '../services/genie-one-topo.js';
import {tcState,chatContext} from '../core/tess-chat-state.js';
import {customizationSection} from '../components/tess-chat.js';
import {TESS_SETTINGS} from '../components/tess-unavailable.js';
import {mcpPage} from './genie-one-mcp.js';
import {connectorsPage,isConnected} from './genie-one-connectors.js';

export const oneState=()=>S.ui.one||={sub:'home',chatId:null,status:'ready',error:null,composer:'',files:[],menu:null,promo:0,searchOpen:false,search:'',navCollapsed:false,chatError:null,suggestion:0,pages:{},rename:'',editing:null};

const navItems=[['agents',phrase('Agents'),'agents','#/tess/agents'],['schedules',phrase('Schedules'),'sched','#/tess/schedules'],['customizations',phrase('Customizations'),'bars','#/tess/customizations']];
// "Today" when all conversations are today, as in reference; senao "Chats".
const groupLabel=chats=>chats.length&&chats.every(chat=>chat.updatedAt&&new Date(chat.updatedAt).toDateString()===new Date().toDateString())?phrase('Today'):phrase('Chats');
function sidebar(u){
 const chats=oneEngine.chats(),needle=u.search.trim().toLowerCase(),shown=needle?chats.filter(chat=>(chat.title||phrase('New chat')).toLowerCase().includes(needle)):chats;
 const active=u.sub;
 return `<aside class="one-nav" aria-label="${phrase`Tess navigation`}" data-keep="one-nav"><nav><a class="sitem one-nav-item${active==='home'?' active':''}" href="#/tess">${oi('plus')}<span>${phrase`New chat`}</span></a><button class="sitem one-nav-item one-nav-search" data-a="oneSearchToggle" aria-expanded="${u.searchOpen}">${oi('search')}<span>${phrase`Search chats`}</span></button>${u.searchOpen?`<input class="one-nav-input" data-in="oneChatSearch" data-focus="oneChatSearch" placeholder="${phrase`Search chats`}" value="${esc(u.search)}" aria-label="${phrase`Search chats`}">`:''}${navItems.map(([key,label,icon,href])=>`<a class="sitem one-nav-item${active===key?' active':''}" href="${href}" ${active===key?'aria-current="page"':''}>${key==='agents'?ic('Tess Agents'):oi(icon)}<span>${label}</span></a>`).join('')}</nav><div class="one-nav-heading">${groupLabel(chats)}</div><div class="one-chats">${shown.map(chat=>`<div class="one-chat-item${u.chatId===chat.id&&u.sub==='chat'?' active':''}${chat.unread?' unread':''}"><a href="#/tess?conversation=${chat.id}" title="${esc(chat.title||phrase('New chat'))}"><span class="one-chat-title">${esc(chat.title||phrase('New chat'))}</span>${chat.status==='thinking'?spinner('inline',phrase('Generating')):chat.unread?`<span class="one-dot" aria-label="${phrase`Unread`}"></span>`:''}</a><button class="one-chat-more" data-a="oneChatMenu" data-id="${chat.id}" aria-haspopup="menu" aria-expanded="${u.menu?.chat===chat.id}" aria-label="${phrase`Open actions for this conversation, such as renaming and pinning`}">${oi('more')}</button></div>`).join('')}${!chats.length?`<p class="one-nav-empty">${phrase`No chats found`}</p>`:''}${needle&&!shown.length?`<p class="one-nav-empty">${phrase`No chats found`}</p>`:''}</div></aside>`;
}
function chatMenu(chat,at={x:140,y:60}){
 return `<div class="one-menu one-chat-menu" role="menu" style="left:${at.x}px;top:${at.y}px">${[['oneRename','rename',phrase('Rename')],['onePin','pin',chat.pinned?phrase('Unpin'):phrase('Pin')],['oneShare','share',phrase('Share')],['oneDelete','trash',phrase('Delete')]].map(([action,icon,label])=>`<button role="menuitem" class="one-menu-item${label==='Delete'?' danger':''}" data-a="${action}" data-id="${chat.id}">${oi(icon)}${label}</button>`).join('')}</div>`;
}

// ---- Composer ----
// Tray glued to the Home field (reference reference One): how many tools to connect, app icons and X to dispense.
const TRAY_APPS=['Slack','Microsoft 365','Google Calendar','Google Drive','GitHub'];
function tray(){
 if(oneSettings.get().dismissed.includes('connections'))return '';
 const left=oneConnectors.list().filter(item=>!isConnected(item.name)).length;
 if(!left)return '';
 return `<div class="one-tray"><a class="one-tray-text" href="#/tess/customizations?tab=connectors">${phrase`You have ${left} authorized tool${left===1?'':'s'} left to connect`}</a><span class="one-tray-icons" aria-hidden="true">${TRAY_APPS.map(name=>`<img alt="" src="${ONE_CONNECTOR_ICONS[name]}">`).join('')}</span><button type="button" class="one-tray-close" data-a="oneDismissPromo" data-value="connections" aria-label="${phrase`Dismiss connections tray`}">${oi('close',12)}</button></div>`;
}
function composer(u,{home=false,thinking=false}={}){
 const placeholder=home?genieOneTopo.hint(u.suggestion):COMPOSER_HINT;
 const filled=u.composer.trim().length>0;
 const menuOpen=['plus','connectors'].includes(u.menu),hasFiles=u.files.length>0;
 const plusButton=`<button type="button" class="one-plus" data-a="onePlus" data-focus="onePlus" aria-label="${phrase`Add capabilities`}" aria-haspopup="menu" aria-expanded="${menuOpen}">${oi('plus',18)}</button>`;
 const row=`<div class="one-composer-row">${home?plusButton:''}<textarea data-in="oneComposer" data-focus="oneComposer" data-one-composer rows="1" maxlength="8000" placeholder="${esc(placeholder)}" aria-label="${phrase`Message Tess`}">${esc(u.composer)}</textarea>${home?`<span class="one-mode">${oi('chat')}${phrase`Ask`}</span>`:''}</div>`;
 const chips=`${u.files.map((name,i)=>`<span class="one-file">${esc(name)}<button type="button" data-a="oneFileRemove" data-index="${i}" aria-label="${phrase`Remove ${esc(name)}`}">${oi('close',10)}</button></span>`).join('')}`;
 const foot=home?(hasFiles?`<div class="one-composer-foot">${chips}<span class="one-spacer"></span>${filled?`<button class="one-send" aria-label="${phrase`Send`}">${oi('send',16)}</button>`:'<span class="one-keys"><kbd>Ctrl</kbd><kbd>⏎</kbd></span>'}</div>`:'<button class="sr-only" type="submit" '+(filled?'':'disabled')+`>${phrase`Send`}</button>`):`<div class="one-composer-foot chat-foot">${plusButton}${chips}<span class="one-spacer"></span>${thinking?`<button type="button" class="one-send stop" data-a="oneStop" aria-label="${phrase`Stop generating`}">${oi('stop',12)}</button>`:`<button class="one-send${filled?' ready':''}" aria-label="${phrase`Send`}" ${filled?'':'disabled'}>${oi('send',16)}</button>`}</div>`;
 const conn=home?tray():'';
 const form=`<form class="one-composer${home?' on-home':' on-chat'}" data-submit="oneSend" aria-label="${phrase`Message Tess`}">${row}${foot}${plusMenu(u)}</form>`;
 return home?`<div class="one-field-block">${form}${conn}</div>`:form;
}
function plusMenu(u){
 if(!['plus','connectors'].includes(u.menu))return '';
 const connectors=oneConnectors.list();
 const sub=u.menu==='connectors'?`<div class="one-menu one-submenu" role="menu">${connectors.map(item=>`<a role="menuitem" class="one-menu-item" href="#/tess/customizations?tab=connectors">${esc(item.name)}${isConnected(item.name)?`<small>${phrase`Connected`}</small>`:''}</a>`).join('')}</div>`:'';
 return `<div class="one-menu one-plus-menu" role="menu"><button role="menuitem" type="button" class="one-menu-item" disabled aria-disabled="true" title="${esc(SKILLS_HINT)}">${oi('skill')}Skills${oi('right',12)}</button><button role="menuitem" type="button" class="one-menu-item" data-a="oneSubmenu" data-value="connectors">${oi('plug')}${phrase`Connectors`}${oi('right',12)}</button><div class="one-menu-sep"></div><button role="menuitem" type="button" class="one-menu-item" data-a="oneAddFiles">${oi('attach')}${phrase`Add files`}</button></div>${sub}<input type="file" class="one-file-input" data-in="oneFiles" multiple hidden>`;
}

// ---- Home ----
function promos(u){
 const settings=oneSettings.get(),list=[['connect',phrase('Connect the tools you use everyday'),phrase('Securely connect to give Tess more context into your world'),phrase('Connect'),'oneConnectors','tools'],['install',phrase('Tess whenever, wherever'),phrase('Get the full Tess experience on mobile'),phrase('Install now'),'oneInstall','phone']].filter(item=>!settings.dismissed.includes(item[0]));
 if(!list.length)return '';
 const current=list[u.promo%list.length];
 return `<section class="one-promo" aria-label="${phrase`Promotions`}"><div class="one-promo-card"><span class="one-promo-art ${current[5]}" aria-hidden="true">${current[5]==='tools'?`<span class="one-tile t1">${art.microsoft}</span><span class="one-tile t2">${art.slack}</span><span class="one-tile t3"><img alt="" src="${art.drive}"></span>`:''}</span><div class="one-promo-text"><strong>${current[1]}</strong><span>${current[2]}</span></div><button class="one-pill dark" data-a="${current[4]}">${current[3]}</button><button class="one-promo-close" data-a="oneDismissPromo" data-value="${current[0]}" aria-label="${phrase`Dismiss`}">${oi('close',14)}</button></div>${list.length>1?`<div class="one-promo-dots" role="group" aria-label="${phrase`Show promotion`}">${list.map((item,i)=>`<button data-a="onePromo" data-index="${i}" aria-label="${phrase`Show promotion ${i+1}`}" aria-pressed="${item===current}"></button>`).join('')}</div>`:''}</section>`;
}
function home(u){
 return `<div class="one-home"><button class="one-more" data-a="oneMore" aria-haspopup="menu" aria-expanded="${u.menu==='more'}" aria-label="${phrase`More options`}">${oi('more')}</button>${u.menu==='more'?`<div class="one-menu one-more-menu" role="menu"><button role="menuitem" class="one-menu-item" data-a="oneCompute">${oi('cloud')}${phrase`Manage compute`}</button></div>`:''}<div class="one-hero"><span class="one-hero-mark">${lamp(40)}</span><h1>${phrase`What can I help you with?`}</h1>${composer(u,{home:true})}<ul class="one-suggest-list" aria-label="${phrase`Suggestions`}">${[[phrase('Analyze my data')],[phrase('Create a skill'),phrase('Help me create a skill')],[phrase('Draft a document'),phrase('Help me draft a document')],[phrase('Schedule a task'),phrase('Help me schedule a task')]].map(([label,prompt=label])=>`<li><button type="button" data-a="oneChip" data-prompt="${esc(prompt)}">${oi('sparkle',18)}<span>${label}</span></button></li>`).join('')}</ul></div>${promos(u)}</div>`;
}

// ---- Talk ----
function assistantHtml(u,item,message){
 if(message.unavailable)return `<div class="one-assistant">${paragraphs(t('tessChat.answerUnavailable'))}</div>`;
 const steps=message.steps||[],running=Boolean(message.live)&&!message.stopped,openSteps=u.openSteps||=new Set();
 const open=running||openSteps.has(message.id)||steps.some(needsDecision);
 const timeline=timelineHtml({id:message.id,steps,running,open,header:timelineHeader({running,count:steps.length}),openTools:u.openTools||=new Set(),expandAll:false,toggleAction:'oneSteps',toolAction:'oneTool',tc:null,decide:needsDecision},oneTimelineHelpers);
 if(running||message.stopped)return `<div class="one-assistant">${timeline}${message.text?paragraphs(message.text):''}</div>`;
 return `<div class="one-assistant">${timeline}${paragraphs(message.text)}<div class="one-actions" role="group" aria-label="${phrase`Answer actions`}"><button data-a="oneRate" data-id="${item.id}" data-message="${message.id}" data-value="up" aria-pressed="${message.feedback==='up'}" aria-label="${phrase`Good answer`}">${oi('up')}</button><button data-a="oneRate" data-id="${item.id}" data-message="${message.id}" data-value="down" aria-pressed="${message.feedback==='down'}" aria-label="${phrase`Bad answer`}">${oi('down')}</button><button data-a="oneCopy" data-message="${message.id}" aria-label="${phrase`Copy answer`}">${oi('copy')}</button><button data-a="oneDownload" data-message="${message.id}" aria-label="${phrase`Download answer`}">${oi('download')}</button><button data-a="oneAnswerMore" aria-label="${phrase`More actions`}">${oi('more')}</button>${answerSources(message.sources,'one')}</div></div>`;
}
// The thread's children, one element per message (plus the error). Also used to patch the thread while an answer arrives.
export function threadItems(u,item){
 const error=u.chatError||item.error;
 return item.messages.map(message=>message.role==='user'?`<div class="one-user"><span>${esc(message.text)}</span></div>`:assistantHtml(u,item,message)).join('')+(error?`<div class="one-error" role="alert">${oi('alert')}<span>${esc(error)}</span><button class="one-pill" data-a="oneRetry">${phrase`Try again`}</button></div>`:item.stopped?`<div class="one-stopped" role="status"><span>${esc(t('one.stopped'))}</span><button class="one-pill" data-a="oneRetry">${esc(t('one.tryAgain'))}</button></div>`:'');
}
// Head and foot of conversation in own functions: the live patch (actions/genie-one.js) changes only what changed (title, Skip button, Send/Stop) without recreating the screen.
export function chatHead(u,item){
 return `<header class="one-chat-head"><span class="one-chat-name">${esc(item.title||item.messages[0]?.text||phrase('New chat'))}</span><span class="one-spacer"></span>${tcState().returnHash?`<button class="one-pill small" data-a="tcExit">${phrase`Exit full page`}</button>`:''}<button class="one-pill dark small" data-a="oneShare" data-id="${item.id}">${phrase`Share`}</button><button class="one-more inline" data-a="oneChatHeaderMenu" aria-haspopup="menu" aria-expanded="${u.menu==='header'}" aria-label="${phrase`More options`}">${oi('more')}</button>${u.menu==='header'?`<div class="one-menu one-more-menu" role="menu"><button role="menuitem" class="one-menu-item" data-a="oneCompute">${oi('cloud')}${phrase`Manage compute`}</button><button role="menuitem" class="one-menu-item" data-a="oneRename" data-id="${item.id}">${oi('rename')}${phrase`Rename`}</button><button role="menuitem" class="one-menu-item" data-a="onePin" data-id="${item.id}">${oi('pin')}${item.pinned?phrase('Unpin'):phrase('Pin')}</button><button role="menuitem" class="one-menu-item danger" data-a="oneDelete" data-id="${item.id}">${oi('trash')}${phrase`Delete chat`}</button></div>`:''}</header>`;
}
export function chatFoot(u,item){
 const thinking=item.status==='thinking';
 return `<div class="one-chat-foot">${thinking?`<button class="one-pill skip" data-a="oneSkip">${oi('sparkle')}${phrase`Skip to a faster answer`}</button>`:''}${composer(u,{thinking})}<p class="one-disclaimer">${phrase`Always review the accuracy of responses.`}</p></div>`;
}
export {sidebar as oneSidebar};
function chat(u){
 const item=oneEngine.chat(u.chatId);
 if(!item)return `<div class="one-chat"><div class="one-thread" aria-label="${phrase`Conversation`}">${skeleton('rows',3)}</div></div>`;
 if(item.missing)return `<div class="one-empty-page"><h2>${phrase`This conversation no longer exists`}</h2><p>${phrase`It may have been deleted in another tab, or it is not yours.`}</p><a class="one-pill dark" href="#/tess">${phrase`New chat`}</a></div>`;
 const thinking=item.status==='thinking';
 return `<div class="one-chat">${chatHead(u,item)}<div class="one-thread" tabindex="0" aria-label="${phrase`Conversation`}" data-thinking="${thinking}">${threadItems(u,item)}</div>${chatFoot(u,item)}</div>`;
}

// ---- List pages ----
const pill=(label,{action='',value='',icon='',on=false,caret=false}={})=>`<button class="one-filter${on?' on':''}" ${action?`data-a="${action}" data-value="${esc(value)}" aria-pressed="${on}"`:''}>${icon}${esc(label)}${caret?oi('chevron',12):''}</button>`;
const failure=(message,retry)=>`<div class="one-empty-page" role="alert"><h2>${phrase`Something went wrong`}</h2><p>${esc(message)}</p><button class="one-pill" data-a="${retry}">${phrase`Try again`}</button></div>`;
function agents(u){
 const p=u.pages.agents||{};if(u.status==='loading')return agentsShell(u,`<h2 class="one-h3">${phrase`Suggested`}</h2>${skeleton('cards',4)}<div class="one-list-head"><h2 class="one-h3">${phrase`All agents`}</h2></div>${skeleton('rows',8)}`);
 if(u.status==='error')return agentsShell(u,failure(u.error||phrase('Unable to load agents'),'oneReload'));
 const items=p.items||[];
 const body=items.length?`<h2 class="one-h3">${phrase`Suggested`}</h2><div class="one-cards">${items.slice(0,4).map(item=>`<button class="one-card" data-a="oneOpenAgent" data-id="${esc(item.id)}"><strong>${esc(item.name)}</strong><span>${esc(item.description||phrase('Tess agent'))}</span></button>`).join('')}</div><div class="one-list-head"><h2 class="one-h3">${phrase`All agents`}</h2><span class="one-spacer"></span><button class="one-link" data-a="oneFeedback">${oi('chat')}${phrase`Send feedback`}</button><label class="one-select"><span class="sr-only">${phrase`Sort`}</span><select data-in="oneAgentSort" aria-label="${phrase`Sort agents`}"><option value="relevance" ${p.sort==='relevance'?'selected':''}>${phrase`Relevance`}</option><option value="name" ${p.sort==='name'?'selected':''}>${phrase`Name`}</option><option value="modified" ${p.sort==='modified'?'selected':''}>${phrase`Modified`}</option></select></label></div><table class="one-table"><thead><tr><th>${phrase`Name`}</th><th>${phrase`Description`}</th><th>${phrase`Modified`}</th><th>${phrase`Owner`}</th><th>${phrase`Tags`}</th></tr></thead><tbody>${items.map(item=>`<tr><td><button class="one-link" data-a="oneOpenAgent" data-id="${esc(item.id)}">${esc(item.name)}</button></td><td>${esc(item.description||'')}</td><td>${esc(when(item.modifiedAt))}</td><td>${esc(item.owner||'—')}</td><td>${(item.tags||[]).map(tag=>`<span class="one-tag">${esc(tag)}</span>`).join('')}</td></tr>`).join('')}</tbody></table>`:`<div class="one-empty-page"><h2>${p.query||p.quick?.length?phrase('No agents match your filters'):phrase('No agents yet')}</h2><p>${p.query||p.quick?.length?phrase('Try a different search or clear the filters.'):phrase('Create a Tess Agent in the workspace and it will show up here.')}</p><a class="one-pill" href="#/genie-agents">${phrase`Open Tess Agents`}</a></div>`;
 return agentsShell(u,body);
}
function agentsShell(u,body){
 const p=u.pages.agents||{},quick=p.quick||[];
 return `<div class="one-page"><h1 class="one-title">${phrase`Agents`}</h1><label class="one-search">${oi('search',18)}<input data-in="oneAgentSearch" data-focus="oneAgentSearch" value="${esc(p.query||'')}" placeholder="${phrase`Search agents...`}" aria-label="${phrase`Search agents`}"></label><div class="one-filters">${pill('',{icon:oi('filters'),action:'',on:false}).replace('class="one-filter',`class="one-filter icon-only" aria-label="${phrase`Filters`}"`)}${[[phrase('Owned by me'),'mine'],[phrase('Modified this week'),'week'],[phrase('Favorited'),'favorite'],[phrase('Certified'),'certified'],['Popular','popular']].map(([label,key])=>pill(label,{action:'oneAgentQuick',value:key,on:quick.includes(key),icon:key==='favorite'?oi('star'):key==='popular'?oi('flame'):''})).join('')}</div><hr>${body}</div>`;
}
function schedules(u){
 const tasks=oneTasks.list();
 const head=`<header class="one-page-head"><h1 class="one-title">${phrase`Schedules`}</h1><span class="one-spacer"></span><button class="one-link muted" data-a="oneFeedback">${oi('chat')}${phrase`Send feedback`}</button><div class="one-split"><button class="one-pill dark" data-a="oneChip" data-prompt="${phrase`Help me get started with scheduled tasks`}">${oi('plus')}${phrase`Create in chat`}</button><button class="one-pill dark caret" data-a="oneChip" data-prompt="${phrase`Help me get started with scheduled tasks`}" aria-label="${phrase`Create in chat`}">${oi('chevron',12)}</button></div></header>`;
 if(!tasks.length)return `<div class="one-page narrow">${head}<div class="one-empty-page"><span class="one-empty-icon">${oi('sched',40)}</span><h2>${phrase`Create your first scheduled task`}</h2><p>${phrase`Schedule Tess to run tasks automatically in the background.`}</p></div><ul class="one-suggest">${ONE_TASK_SUGGESTIONS.map(text=>`<li><button data-a="oneChip" data-prompt="${esc(text)}">${esc(text)}</button></li>`).join('')}</ul></div>`;
 return `<div class="one-page narrow">${head}<ul class="one-tasks">${tasks.map(task=>`<li class="${task.enabled?'':'paused'}"><div><strong>${esc(task.name)}</strong><span>${esc(task.cadence)}${task.enabled?'':' · '+phrase('Paused')}</span></div><button class="one-pill" data-a="oneTaskToggle" data-id="${task.id}">${task.enabled?phrase('Pause'):phrase('Resume')}</button><button class="one-icon-btn" data-a="oneTaskDelete" data-id="${task.id}" aria-label="${phrase`Delete ${esc(task.name)}`}">${oi('trash')}</button></li>`).join('')}</ul></div>`;
}
export const CUSTOM_TABS=[['instructions',phrase('Instructions'),'doc'],['memories',phrase('Memories'),'bars'],['skills','Skills','skill'],['connectors',phrase('Connectors'),'plug'],['mcp',phrase('MCP servers'),'plug']];
export const SKILLS_HINT=phrase('Skills need the Tess server, which is not available in this installation yet.');
function customizations(u){
 const tab=CUSTOM_TABS.some(item=>item[0]===u.tab)?u.tab:'instructions';
 const subnav=`<nav class="one-subnav" aria-label="${phrase`Customizations`}">${CUSTOM_TABS.map(([key,label,icon])=>key==='skills'?`<span class="one-subnav-off" aria-disabled="true" title="${esc(SKILLS_HINT)}">${oi(icon)}${label}</span>`:`<a class="${tab===key?'active':''}" href="#/tess/customizations?tab=${key}" ${tab===key?'aria-current="page"':''}>${oi(icon)}${label}</a>`).join('')}${sessionInfo.isAdmin()?`<a class="one-subnav-admin" href="${TESS_SETTINGS}">${phrase`Workspace settings for Tess`}</a>`:''}</nav>`;
 if(tab==='mcp')return mcpPage(subnav);
 if(tab==='connectors')return connectorsPage(subnav,u);
 if(tab==='skills')return `<div class="one-split-page">${subnav}<div class="one-page"><h1 class="one-title">Skills</h1><p class="one-mcp-note">${esc(SKILLS_HINT)}</p></div></div>`;
 return `<div class="one-split-page">${subnav}<div class="one-page">${customizationSection(tcState(),chatContext(),tab)}</div></div>`;
}

export function pageOne(topbar='',mainNav=''){
 const u=oneState();
 const body=u.sub==='chat'?chat(u):u.sub==='agents'?agents(u):u.sub==='schedules'?schedules(u):u.sub==='customizations'?customizations(u):home(u);
 const menuChat=u.menu?.chat?oneEngine.chats().find(item=>item.id===u.menu.chat):null;
 return `<button class="skip" data-a="skip">${phrase`Skip to Content`}</button>${menuChat?chatMenu(menuChat,u.menu):''}<div class="one-shell tess-page${S.ui.mobileNav?' mobile-open':''}${mainNav?' with-main-nav':''}">${topbar}${mainNav}${sidebar(u)}${S.ui.mobileNav?`<button class="nav-scrim" data-a="closeNav" aria-label="${phrase`Close navigation`}"></button>`:''}<main id="main-content" class="one-main one-${u.sub}" tabindex="-1" data-keep="page:tess:${u.sub}">${body}</main></div>`;
}
