// DAT-8/DAT-9: Agent Studio. Persisted agents (list, create, edit, delete), a 3-column editor: context, tools with settings and application state; chat with
// sources and confirmation; and reasoning / automations / registered sessions. Logic lives in services/dx-agent.js.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {T as TD} from '../core/foundry-strings-dev.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {DX} from '../data/dx-lumina.js';
import {D} from '../services/dx-data.js';
import {toolsOf,toolSummary,appContext,contextText,searchSessions} from '../services/dx-agent.js';
import {modeTabs,evalsOn,evalsPage} from './dx-evals.js';
import {agentApiTab} from './developer-console.js';
import {dxi,badge,head,kv,objLink,ibtn,empty,searchBox,toggle} from './dx-kit.js';
import {pendingCount} from './dx-widgets.js';

const t=T.ag;
const G=()=>DX.agent;
export const agentById=id=>D().agents.find(a=>a.id===id);
/** State passed as context: the agent's own setting, or the one asked by the link (from the Workshop chat widget). */
export function stateOf(ag){
 const p=S.ui.params||{};
 if(p.ctx==='workshop'||p.ctx==='explorer')return {on:true,source:p.ctx};
 return ag.state||{on:false,source:'workshop'};
}
function landing(){
 const all=D().agents,f=(G().q||'').toLowerCase(),rows=all.filter(a=>!f||a.name.toLowerCase().includes(f));
 return `<div class="dx-page">${head(t.title,{icon:'bot',sub:t.sub,actions:`<button class="btn primary" data-a="dxAgNew">${dxi('plus')}${t.newAgent}</button>`})}${all.length?`<div class="dx-bar-row">${searchBox(G().q,t.search,'dxAgQuery','ag-q')}</div>`:''}${rows.length?`<div class="dx-table" style="--cols:minmax(220px,2fr) 110px 100px 120px 72px"><div class="dx-tr h">${t.cols.map(c=>`<span>${c}</span>`).join('')}<span></span></div>${rows.map(a=>`<div class="dx-tr"><span><a href="#/agent-studio?id=${esc(a.id)}"><strong>${esc(a.name)}</strong></a>${a.market?badge(t.inMarket,'info'):''}</span><span>${badge(T.c.status[a.st||'Draft'],a.st==='Published'?'ok':'warn')}</span><span>${esc(a.v||'v0.1')}</span><span>${esc(a.by||'')}</span><span class="dx-rowact">${ibtn('edit',t.editAgent,'dxAgEdit',`data-id="${esc(a.id)}"`)}${ibtn('trash',t.deleteAgent,'dxAgDelete',`data-id="${esc(a.id)}"`)}</span></div>`).join('')}</div>`:all.length?`<p class="dx-mute">${t.noMatch}</p>`:empty(t.noAgents,t.noAgentsText,`<button class="btn primary" data-a="dxAgNew">${t.newAgent}</button>`)}</div>`;
}
function toolDlg(){
 return `<div class="dx-scrim" data-modal-root><section class="dx-modal" role="dialog" aria-modal="true" aria-label="${esc(t.toolDlg)}"><header><h2>${t.toolDlg}</h2><button class="icon-btn" data-a="dxAgDlgClose" aria-label="${T.c.close}">${dxi('close')}</button></header><div class="dx-modal-b"><div class="dx-cards two">${t.toolOpts.map(([n,d],i)=>`<button class="dx-card dx-pick" data-a="dxAgAddTool" data-value="${i}"><strong>${n}</strong><small>${d}</small></button>`).join('')}</div></div><footer><span class="grow"></span><button class="btn" data-a="dxAgDlgClose">${T.c.cancel}</button></footer></section></div>`;
}
function toolCards(ag,list){
 return list.map((x,i)=>`<div class="dx-card dx-row"><span class="dx-tile">${dxi({objects:'search',semantic:'doc',function:'flow',action:'bolt',commands:'play'}[x.kind]||'bolt')}</span><span class="dx-card-t"><strong>${esc(x.name)}</strong><small>${esc(t.kindNames[x.kind])} · ${esc(toolSummary(x))}</small></span>${ibtn('gear',t.configureTool,'dxAgToolCfg',`data-value="${i}"`)}${ibtn('close',t.removeTool,'dxAgToolDel',`data-value="${i}"`)}</div>`).join('');
}
function chat(ag,ctx){
 const g=G();
 return `<section class="dx-chat"><div class="dx-chat-h">${ctx?`<span class="dx-chip" title="${esc(contextText(ctx))}">${dxi('filter')}${esc(t.ctxChip(ctx.n,ctx.typeName))}</span>`:''}<span class="grow"></span><button class="btn dx-sm" data-a="dxAgSaveCase">${TD.ev.saveCase}</button><button class="btn dx-sm" data-a="dxAgReset">${t.reset}</button></div><div class="dx-chat-b" data-keep="ag-chat">${g.msgs.length?g.msgs.map((m,i)=>m.role==='user'?`<div class="dx-msg u">${esc(m.text)}</div>`:`<div class="dx-msg a"><small>${esc(ag.name.toUpperCase())}</small><p>${esc(m.text)}</p>${m.sources?.length?`<details><summary>${t.sources(m.sources.length)}</summary><ol>${m.sources.map(s=>`<li>${esc(s)}</li>`).join('')}</ol></details>`:''}${m.confirm&&!m.done?`<div class="dx-btnrow"><button class="btn primary" data-a="dxAgConfirm" data-value="${i}">${dxi('check')}${t.confirmBtn}</button><button class="btn" data-a="dxAgDeny" data-value="${i}">${t.cancel}</button></div>`:''}${m.done&&m.exec?`<a class="dx-more" href="${objLink('order',m.exec.order)}">${t.openRecord} ${dxi('next')}</a>`:''}${m.nav?`<a class="dx-more" href="${esc(m.nav)}">${t.goThere} ${dxi('next')}</a>`:''}<div class="dx-btnrow"><button class="btn dx-sm" data-a="dxAgReason" data-value="${i}">${dxi('search')}${t.showReasoning}</button><button class="btn dx-sm" data-a="dxAgCopy" data-value="${i}">${t.copyMsg}</button></div></div>`).join(''):`<div class="dx-starters"><p class="dx-mute">${t.startWith}</p>${t.starters.map(s=>`<button class="dx-chip big" data-a="dxAgAsk" data-value="${esc(s)}">${esc(s)}</button>`).join('')}</div>`}</div><form class="dx-composer" data-submit="dxAgSend"><input class="dx-input" data-in="dxAgInput" data-focus="ag-input" value="${esc(g.input)}" placeholder="${esc(t.placeholder)}" aria-label="${t.msgLabel}"><button type="submit" class="btn primary" data-a="dxAgSend" aria-label="${t.send}">${dxi('send')}</button></form></section>`;
}
function sessionsTab(ag){
 const list=searchSessions(ag.id,G().sq);
 return `<label class="dx-search">${dxi('search')}<input type="text" placeholder="${esc(t.sessSearch)}" value="${esc(G().sq||'')}" data-in="dxAgSessQuery" data-focus="ag-sq" aria-label="${esc(t.sessSearch)}"></label>${list.length?`<ul class="dx-ul dx-sess">${list.map(s=>`<li class="${s.id===G().session?'on':''}"><span class="grow"><strong>${esc(s.title)}</strong><small class="dx-mute">${esc(s.when)} · ${esc(t.msgsN(s.msgs.length))}${s.ctx?` · ${esc(s.ctx)}`:''}</small></span><button class="btn dx-sm" data-a="dxAgSessOpen" data-id="${esc(s.id)}">${t.sessOpen}</button>${ibtn('trash',t.sessDelete,'dxAgSessDel',`data-id="${esc(s.id)}"`)}</li>`).join('')}</ul>`:`<p class="dx-mute">${esc(G().sq?t.sessNoMatch:t.sessNone)}</p>`}`;
}
function right(ag,ctx){
 const g=G(),m=g.msgs[g.reasoning],pend=pendingCount(),autos=D().automations.filter(a=>a.status==='Active'),tools=toolsOf(ag);
 let body='';
 if(g.tab==='overview')body=kv([[t.kDesc,esc(ag.desc||'—')],[t.kModel,esc(ag.model)],[t.kTemp,esc(ag.temp)],[t.kVersion,`${esc(ag.v)} · ${ag.st==='Published'?t.statusPub.toLowerCase():T.c.status.Draft.toLowerCase()}`],[t.kState,esc(ctx?contextText(ctx):t.ctxOff)],...(ag.market?[[t.kMarket,esc(ag.market.title)]]:[])])+`<div class="dx-btnrow"><button class="btn dx-sm" data-a="dxAgEdit" data-id="${esc(ag.id)}">${dxi('edit')}${t.editAgent}</button></div>`;
 else if(g.tab==='tools')body=tools.length?`<ul class="dx-ul">${tools.map((x,i)=>`<li>${dxi('bolt')}<span class="grow"><strong>${esc(x.name)}</strong><small class="dx-mute">${esc(toolSummary(x))}</small></span>${ibtn('gear',t.configureTool,'dxAgToolCfg',`data-value="${i}"`)}${ibtn('close',t.removeTool,'dxAgToolDel',`data-value="${i}"`)}</li>`).join('')}</ul>`:`<p class="dx-mute">${t.noTools}</p>`;
 else if(g.tab==='automations')body=`<h5 class="dx-mute">${t.activeAutos}</h5>${autos.length?`<ul class="dx-ul">${autos.map(a=>`<li>${dxi('bolt')}<a href="#/automate?id=${a.id}">${esc(a.name)}</a>${a.review?` ${badge(t.autoAwaiting(a.review),'warn')}`:''}</li>`).join('')}</ul>`:`<p class="dx-mute">${t.noAutos}</p>`}<a class="btn dx-sm" href="#/workshop?mode=app&page=ai">${dxi('user')}${t.reviewQ}${pend?` (${pend})`:''}</a>`;
 else if(g.tab==='sessions')body=sessionsTab(ag);
 else if(g.tab==='api')body=agentApiTab(ag);
 else body=m&&m.role==='agent'?`<div class="dx-reason"><section><h5>${t.rUser}</h5><p>${esc(g.msgs[g.reasoning-1]?.text||'')}</p></section><section><h5>${t.rCtx}</h5><p>${esc(m.ctx||t.rCtxV)}</p></section><section><h5>${t.rPrompt}</h5><p>${esc(ag.desc||t.rPromptV)}</p></section><section><h5>${t.rTool}</h5><p>${esc(m.tool||'—')}</p></section><section><h5>${t.rOut}</h5><p>${esc(m.text)}</p></section></div>`:`<p class="dx-mute">${t.rHint}</p>`;
 return `<aside class="dx-agr"><div class="dx-agcard"><span class="dx-tile">${dxi('bot')}</span><strong>${esc(ag.name)}</strong></div><nav class="dx-tabs mini">${t.tabs.map(([k,l])=>`<button class="${g.tab===k?'on':''}" data-a="dxAgTab" data-value="${k}">${l}</button>`).join('')}</nav>${body}</aside>`;
}
function editor(id){
 const ag=agentById(id);
 if(!ag)return `<div class="dx-page">${empty(t.notFound,t.notFoundText,`<a class="btn" href="#/agent-studio">${T.c.back}</a>`)}</div>`;
 const ctxOn=ag.ctx==='ontology',st=stateOf(ag),ctx=appContext(st),tools=toolsOf(ag);
 return `<div class="dx-ag"><header class="dx-edh"><span class="dx-tile">${dxi('bot')}</span><div class="dx-bc"><small>${t.crumb}</small><strong>${esc(ag.name)}</strong></div>${ibtn('edit',t.editAgent,'dxAgEdit',`data-id="${esc(ag.id)}"`)}${badge(ag.v,'gray')}${ag.market?badge(t.inMarket,'info'):''}<span class="grow"></span><span class="dx-mute">${T.c.saved}</span><button class="btn" data-a="dxAgMarket" data-id="${esc(ag.id)}">${dxi('share')}${t.marketBtn}</button><button class="btn dx-danger" data-a="dxAgDelete" data-id="${esc(ag.id)}">${dxi('trash')}${T.c.delete}</button><button class="btn primary" data-a="dxAgPublish" data-id="${esc(ag.id)}">${T.c.publish}</button></header>${modeTabs('ag',ag.id)}${evalsOn('ag')?evalsPage('ag',ag.id):`<div class="dx-agb"><aside class="dx-agl"><span class="dx-badge ok">${t.fastest}</span> <small class="dx-mute">${t.singleStrat}</small><h3>${t.retrieval}</h3><select class="dx-input" data-in="dxAgCtx" aria-label="${t.retrieval}">${t.ctxOpts.map(([v,l])=>`<option value="${v}" ${ag.ctx===v?'selected':''}>${l}</option>`).join('')}</select>${ctxOn?`<div class="dx-card dx-row"><span class="dx-tile">${dxi('cube')}</span><span class="dx-card-t"><strong>${phrase`Order`}</strong><small>${t.ctxOntology}</small></span></div>`:ag.ctx==='docs'?`<div class="dx-card dx-row"><span class="dx-tile">${dxi('doc')}</span><span class="dx-card-t"><strong>${t.ctxDocs}</strong><small>${t.ctxDocsSub}</small></span></div>`:`<p class="dx-mute">${t.noCtx}</p>`}
 <h3>${t.stateH}</h3><div class="dx-btnrow">${toggle(st.on,t.statePass,'dxAgState')}<span>${t.statePass}</span></div>${st.on?`<select class="dx-input sm" data-in="dxAgStateSrc" aria-label="${t.stateSrc}"><option value="workshop" ${st.source==='workshop'?'selected':''}>${t.srcWorkshop}</option><option value="explorer" ${st.source==='explorer'?'selected':''}>${t.srcExplorer}</option></select><div class="dx-banner info">${dxi('filter')}<span>${esc(ctx?contextText(ctx):t.ctxOff)}</span></div>`:`<p class="dx-mute">${t.stateOff}</p>`}
 <h3>${t.toolsH}</h3>${tools.length?toolCards(ag,tools):`<p class="dx-mute">${t.noTools}</p>`}<button class="btn dx-sm" data-a="dxAgToolDlg">${dxi('plus')}${t.addTool}</button></aside>${chat(ag,ctx)}${right(ag,ctx)}</div>`}${G().dlg==='tool'?toolDlg():''}</div>`;
}
export function pageAgentStudio(){
 const p=S.ui.params||{};
 return p.id?editor(p.id):landing();
}
