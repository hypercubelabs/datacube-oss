// Agents: header, tabs, lists (Agents, MCPs, Skills) and the two creation dialogs in the reference drawing.
import {esc} from '../core/utils.js';
import {sessionInfo} from '../core/session-info.js';
import {ic} from '../core/icons.js';
import {gi,raw,head,tabs,selectBox,searchBox,emptyState,feature,governance,aiIcon} from '../components/gw-kit.js';
import {CREATE_CARDS,GENIE_CHIPS} from '../core/agent-create-options.js';
import {phrase, intlLocale} from '../core/i18n.js';

const TABS=[['agents',phrase('Agents')],['mcps','MCPs'],['skills','Skills']];
const dis=v=>v?'disabled':'';
const date=v=>Number.isFinite(Date.parse(v))?new Date(v).toLocaleString(intlLocale()):'—';
const COLS={agents:'minmax(63px,410fr) minmax(63px,230fr) minmax(63px,180fr) minmax(63px,150fr) minmax(63px,200fr) 32px',mcps:'minmax(150px,278fr) minmax(120px,234fr) minmax(138px,138fr) minmax(100px,156fr) minmax(120px,191fr) minmax(120px,191fr)',skills:'minmax(63px,190fr) minmax(63px,310fr) minmax(63px,190fr) minmax(63px,190fr) minmax(63px,180fr) 32px'};

export function header(u){
 return head(phrase('Agents'),`<button class="gwk-linkbtn" data-a="fbOpen">${phrase`Provide feedback ${gi('ext')}`}</button><span class="gwk-actions-group">${u.nativeAgents?'':`<button class="btn" data-a="aaMcpOpen">${gi('plus')}MCP</button>`}<button class="btn primary" data-a="aaCreateOpen" ${dis(!u.canCreate||!!u.busy)}>${phrase`Create Agent`}</button></span>`)
  +(u.nativeAgents?'':tabs(TABS.map(([key,label])=>({key,label,href:'#/agents?tab='+key})),u.tab,phrase('Agents asset tabs')));
}

const INFO_ICON='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="info-solid" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M8 1L14.06 4.5V11.5L8 15L1.94 11.5V4.5Z" fill="currentColor" stroke="none"/><path d="M8 7v4.5M8 4.5V6" stroke="var(--dc-knock,var(--surface))" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
const budgetNotice=(native=false)=>`<div class="gwk-notice" role="alert"><span class="gwk-notice-icon">${INFO_ICON}</span><div class="gwk-notice-body"><div class="gwk-notice-title">${native?phrase('AI Functions usage will count toward budgets starting November 1'):phrase('AI Functions usage will count toward Datacube AI Gateway budgets')}</div><div>${native?phrase('Starting November 1, 2026, usage from AI Functions — including ai_extract, ai_classify, and ai_parse_document — will count toward existing Datacube AI Gateway budgets. This might cause users to reach their thresholds faster. Contact your account administrator to review applicable budgets.'):phrase('Starting November 1, 2026, usage from AI Functions (including ai_extract, ai_classify, and ai_parse_document) will count toward existing Datacube AI Gateway budget thresholds. If a blocking limit is reached, workloads may be blocked. Contact your account administrator to review applicable budgets.')}</div></div></div>`;
export function banner(u,act='aaGenieInfo'){
 if(u.tab==='agents')return budgetNotice(u.nativeAgents)+`<section class="gwk-banner"><span class="gwk-banner-icon">${aiIcon()}</span><span class="gwk-banner-text"><strong>${phrase`Create a document agent`}</strong><span>${phrase`Choose the text to analyze and the fields or categories you need.`}</span></span><button class="btn primary pill" data-a="${act}">${phrase`Open in Tess Code`}</button></section>`;
 return '';
}
export function features(u,acts={connect:'aaConnectInfo',card:'aaFeatured'}){
 const first=feature({icon:gi('codeIcon'),title:u.tab==='mcps'?phrase('Connect your coding agents'):phrase('Enable skills for coding agents'),text:phrase`Use your ${u.tab==='mcps'?phrase('MCP servers'):'skills'} in your coding agents, governed by Datacube AI Gateway.`,data:`data-a="${acts.connect}"`}).replace('gwk-feature"','gwk-feature gwk-feature-first"');
 if(u.tab==='skills')return `<div class="gwk-features gwk-features-one">${first}</div>`;
 const cards=[['Tess',phrase('Ask natural-language questions against your data'),`<span class="gwk-logo-svg">${raw('genieMini')}</span>`],['Atlassian',phrase('Search Jira issues and Confluence pages'),'<img src="/assets/agents/mcp-atlassian.svg" alt="">'],['GitHub',phrase('Search code, manage issues and pull requests'),'<img src="/assets/agents/mcp-github.svg" alt="">'],['Slack',phrase('Send and search messages across channels'),'<img src="/assets/agents/mcp-slack.svg" alt="">']];
 return `<div class="gwk-section"><span class="gwk-section-title">${phrase`Featured MCPs`}</span><div class="gwk-features">${first}${cards.map(([t,d,i],n)=>feature({icon:i,title:t,text:d,data:`data-a="${acts.card}" data-index="${n}"`})).join('')}</div></div>`;
}
const th=(label,{sort='',icon='',action=''}={})=>`<div class="gwk-th" role="columnheader">${action?`<button class="gwk-th-btn" data-a="aaSortBy" data-value="${action}">${esc(label)}${icon?gi(icon):''}</button>`:`<span>${esc(label)}</span>${icon?gi(icon):''}`}</div>`;
const menuBtn=(r,u)=>u.menu===r.id?`<div class="gwk-menu gwk-menu-fixed" role="menu" style="top:${u.menuPos?.top||0}px;right:${u.menuPos?.right||0}px"><button role="menuitem" data-a="aaRename" data-id="${esc(r.id)}">${phrase`Rename`}</button><button role="menuitem" data-a="aaTrash" data-id="${esc(r.id)}">${phrase`Move to Trash`}</button></div><button class="gwk-menu-scrim" data-a="aaRowMenu" data-id="" aria-label="${phrase`Close menu`}"></button>`:'';
function rowTail(r,u){return `<div class="gwk-td gwk-act" role="cell">${u.trash?`<button class="gwk-linkbtn" data-a="aaRestore" data-id="${esc(r.id)}" ${dis(!r.canEdit)}>${phrase`Restore`}</button>`:`<button class="gwk-kebab" data-a="aaRowMenu" data-id="${esc(r.id)}" aria-label="${phrase`Actions for ${esc(r.name)}`}" aria-expanded="${u.menu===r.id}" ${dis(!r.canEdit)}>${ic('kebab')}</button>${menuBtn(r,u)}`}</div>`;}
const nameLink=(r,u)=>u.trash?esc(r.name):`<a href="#/agents?tab=${u.tab}&id=${encodeURIComponent(r.id)}">${esc(r.name)}</a>`;
export function builtinRow(m){
 const tile=m.img?`<img src="${m.img}" alt="">`:m.svg==='genie'?raw('genieRow'):m.svg==='space'?raw('genieSpace'):raw('mcp');
 return `<div class="gwk-tr" role="row"><div class="gwk-td" role="cell"><span class="gwk-name"><span class="gwk-name-tile">${tile}</span><a>${esc(m.name)}</a>${m.beta?'<span class="gwk-beta">Beta</span>':''}</span></div><div class="gwk-td" role="cell"><span>${esc(m.description)}</span></div><div class="gwk-td" role="cell">${governance()}</div><div class="gwk-td" role="cell"><span class="gwk-status">${gi('ok')}${phrase`Active`}</span></div><div class="gwk-td" role="cell">${m.location?`<span class="gwk-cell-ico">${gi('loc')}${esc(m.location)}</span>`:''}</div><div class="gwk-td" role="cell"><span class="gwk-cell-ico">${gi('by')}${esc(m.by)}</span></div></div>`;
}
function table(u,rows){
 const t=u.tab,columns=u.nativeAgents&&u.trash?COLS[t].replace(/32px$/,'88px'):COLS[t];
 const headers={agents:[[phrase('Name'),{action:'name'}],[phrase('Agent type')],[phrase('Location')],[phrase('Owner')],[phrase('Last modified'),{icon:'sort',action:'modified'}],[phrase('Actions'),{sr:true}]],
  mcps:[[phrase('Name')],[phrase('Description')],[phrase('Governance')],[phrase('Status')],[phrase('Location')],[phrase('Created By')]],
  skills:[[phrase('Name')],[phrase('Description')],[phrase('Location')],[phrase('Created by')],[phrase('Last modified')],[phrase('Actions'),{sr:true}]]}[t];
 const head=`<div class="gwk-tr" role="row">${headers.map(([l,o])=>o?.sr?`<div class="gwk-th sr" role="columnheader"><span>${l}</span></div>`:th(l,o)).join('')}</div>`;
 let body='';
 if(t==='mcps'){
  const q=(u.query||'').toLowerCase();
  const own=u.trash?[]:(u.builtinMcps??[]).filter(m=>!q||m.name.toLowerCase().includes(q)||m.description.toLowerCase().includes(q));
  const typeOk=!u.type||u.type==='All';
  body=(typeOk?own.map(builtinRow).join(''):'')+rows.map(r=>`<div class="gwk-tr" role="row"><div class="gwk-td" role="cell"><span class="gwk-name"><span class="gwk-name-tile">${raw('mcp')}</span>${nameLink(r,u)}</span></div><div class="gwk-td" role="cell"><span>${esc(r.description)}</span></div><div class="gwk-td" role="cell">${governance()}</div><div class="gwk-td" role="cell"><span>${r.activeVersion?phrase('Published locally'):phrase('Local draft')}</span></div><div class="gwk-td" role="cell"><span>${esc(r.location)}</span></div><div class="gwk-td" role="cell"><span class="gwk-cell-ico">${gi('by')}${esc(r.owner)}</span> ${rowTail(r,u).replace('class="gwk-td gwk-act"','class="gwk-act"')}</div></div>`).join('');
  if(!body)return `<div class="gwk-table" style="--cols:${columns}" role="table" aria-label="${phrase`MCPs results`}">${head}${emptyState(phrase('No MCP servers found'))}</div>`;
  return `<div class="gwk-table" style="--cols:${columns}" role="table" aria-label="${phrase`MCPs results`}" data-keep="aa-table" tabindex="0">${head}${body}</div>`;
 }
 if(!rows.length)return `<div class="gwk-table" style="--cols:${columns}" role="table" aria-label="${phrase`${t==='agents'?phrase('Agents'):'Skills'} results`}">${head}${emptyState(t==='agents'?phrase('No Agents available yet'):phrase('No skills found'),t==='skills'&&!u.trash?`<button class="gwk-linkbtn" data-a="aaNew" data-kind="skill" ${dis(!u.canCreate)}>${phrase`New local skill`}</button>`:'')}</div>`;
 body=rows.map(r=>t==='agents'?`<div class="gwk-tr" role="row"><div class="gwk-td" role="cell"><span class="gwk-name">${nameLink(r,u)}</span></div><div class="gwk-td" role="cell"><span>${esc(phrase(r.type))}</span></div><div class="gwk-td" role="cell"><span>${esc(r.location)}</span></div><div class="gwk-td" role="cell"><span>${esc(r.owner)}</span></div><div class="gwk-td" role="cell"><span>${date(r.updatedAt)}</span></div>${rowTail(r,u)}</div>`
  :`<div class="gwk-tr" role="row"><div class="gwk-td" role="cell"><span class="gwk-name">${nameLink(r,u)}</span></div><div class="gwk-td" role="cell"><span>${esc(r.description)}</span></div><div class="gwk-td" role="cell"><span>${esc(r.location)}</span></div><div class="gwk-td" role="cell"><span>${esc(r.owner)}</span></div><div class="gwk-td" role="cell"><span>${date(r.updatedAt)}</span></div>${rowTail(r,u)}</div>`).join('');
 return `<div class="gwk-table" style="--cols:${columns}" role="table" aria-label="${phrase`${t==='agents'?phrase('Agents'):'Skills'} results`}" data-keep="aa-table" tabindex="0">${head}${body}</div>${t==='skills'&&!u.trash?`<div class="gwk-below"><button class="gwk-linkbtn" data-a="aaNew" data-kind="skill" ${dis(!u.canCreate)}>${phrase`New local skill`}</button></div>`:''}`;
}
export function list(u){
 const rows=u.visibleItems||[];
 const owner=selectBox({label:phrase('Owner'),value:u.owner,placeholder:phrase('Owner'),aria:phrase('Owner'),data:'data-in="aaOwner" data-focus="aa-owner"',options:[{value:'',label:phrase('All')},{value:'mine',label:phrase('Owned by me')},...(u.presentationOnly?[]:[{value:'trash',label:phrase('Local Trash')}])],cls:'fixed'}).replace('class="gwk-select ','class="gwk-select owner ');
 const typeBox=selectBox({label:'',value:u.type,placeholder:u.tab==='agents'?phrase('Filter by Agent Type'):phrase('Type: All'),aria:u.tab==='agents'?phrase('Filter by Agent Type'):phrase('Filter by type'),data:'data-in="aaType" data-focus="aa-type"',options:[{value:'',label:phrase('All')},...(u.tab==='agents'?u.reference.agentTypes:u.reference.serverTypes).map(t=>({value:t,label:phrase(t)}))],cls:u.tab==='agents'?'wide':'type'});
 const search=searchBox({value:u.query,placeholder:u.tab==='skills'?phrase('Search skills'):u.tab==='mcps'?phrase('Search Servers'):phrase('Search'),aria:u.tab==='agents'?phrase('Filter agents by name'):u.tab==='mcps'?phrase('Search Servers'):phrase('Search skills'),data:'data-in="aaQuery" data-focus="aa-query"',clear:'aaClearSearch'});
 const controls=u.tab==='agents'?`${search}${typeBox}${owner}`
  :u.tab==='mcps'?`${search.replace('class="gwk-search"','class="gwk-search long"')}${typeBox}<button type="button" class="gwk-toggle ${u.owner==='mine'?'on':''}" data-a="aaOwnedToggle" aria-pressed="${u.owner==='mine'}"><span class="gwk-toggle-box"><svg viewBox="0 0 16 16" fill="none"><rect x="0.5" y="0.5" width="15" height="15" rx="3.5"></rect>${u.owner==='mine'?'<path d="M4 8.5 6.5 11 12 5.5" stroke-width="1.5"></path>':''}</svg></span>${phrase`Owned by me`}</button>`
  :`${search.replace('class="gwk-search"','class="gwk-search long"')}${owner}<span class="gwk-sp"></span>${selectBox({label:'',value:'',placeholder:'',aria:phrase('Local skill view'),data:'data-in="aaView" data-focus="aa-view"',options:[{value:'list',label:phrase('List')},{value:'grid',label:phrase('Grid')}],cls:'plain'}).replace(/<span class="gwk-select-text[^>]*>[^<]*<\/span>/,`${ic('list')}<span class="gwk-select-text">${u.view==='grid'?phrase('Grid'):phrase('List')}</span>`)}${selectBox({label:'',value:'',placeholder:phrase('Sort'),aria:phrase('Sort local assets'),data:'data-in="aaSort" data-focus="aa-sort"',options:[{value:'modified',label:phrase('Modified')},{value:'name',label:phrase('Name')}],cls:'sort'})}`;
 let content;
 if(u.status==='loading')content=`<div class="gwk-empty"><span>${phrase`Loading local ${esc(u.tab)}…`}</span></div>`;
 else if(u.status==='error')content=`<div class="gwk-empty"><p role="alert">${esc(u.error)}</p><button class="btn" data-a="aaRetry">${phrase`Try again`}</button></div>`;
 else if(u.tab==='skills'&&u.view==='grid'&&rows.length)content=`<div class="aa-skill-grid">${rows.map(r=>`<article><h3>${u.trash?esc(r.name):`<a href="#/agents?tab=skills&id=${encodeURIComponent(r.id)}">${esc(r.name)}</a>`}</h3><p>${esc(r.description)}</p><small>${esc(r.location)} · ${esc(r.owner)}</small></article>`).join('')}</div>`;
 else content=table(u,rows);
 const pager=u.tab==='mcps'&&u.pages<=1&&u.status==='ready'?`<nav class="gwk-pager" aria-label="${phrase`Pages`}"><span class="arrow"></span><span class="on" aria-current="page">1</span><span class="arrow"></span></nav>`:u.pages>1?`<nav class="gwk-pager" aria-label="${phrase`Local asset pages`}"><button class="btn" data-a="aaPage" data-value="${u.page-1}" ${dis(u.page<=1)}>${phrase`Previous`}</button><span>${phrase`Page ${u.page} of ${u.pages}`}</span><button class="btn" data-a="aaPage" data-value="${u.page+1}" ${dis(u.page>=u.pages)}>${phrase`Next`}</button></nav>`:'';
 return `<div class="gwk-body">${u.tab==='agents'?banner(u):features(u)}<div class="gwk-listpane"><div class="gwk-controls">${controls}</div>${content}${pager}</div></div>`;
}

const cardIcon={doc:'doc',agent:'agent',genie:'genie'};
function card(c,u){
 const links=c.links?`<div class="gwk-card-links">${c.links.map(l=>l.kind==='docs'?`<a class="btn" href="${esc(new URL(l.path,sessionInfo.docsUrl()).href)}" target="_blank" rel="noreferrer noopener">${esc(l.label)}${gi('ext','end')}</a>`:l.kind==='agent'?`<button class="btn" data-a="aaNew" data-kind="agent" ${dis(!u.canCreate)}>${esc(l.label)}${gi('ext','end')}</button>`:`<a class="btn" href="#/genie-agents" data-a="aaDialogClose">${esc(l.label)}${gi('ext','end')}</a>`).join('')}</div>`:`<code>${esc(c.code)}</code>`;
 const preview=u.presentationOnly&&['ie','dp','tc'].includes(c.id);
 return `<${preview?'a href="#/agents?create='+c.id+'"':'div'} class="gwk-card"><div class="gwk-card-title">${gi('dlg_'+cardIcon[c.icon])}<span>${esc(c.title)}</span></div><span class="gwk-note">${esc(c.text)}</span>${links}</${preview?'a':'div'}>`;
}
const modal=(title,body,label,cls='')=>`<div class="gwk-wrap" data-modal-root><section class="gwk-modal ${cls}" role="dialog" aria-modal="true" aria-labelledby="gwk-dlg-title" aria-label="${esc(label||title)}"><header class="gwk-modal-head"><h2 id="gwk-dlg-title">${esc(title)}</h2></header><button class="gwk-modal-x" data-a="aaDialogClose" aria-label="${phrase`Close`}">${gi('close')}</button>${body}</section></div>`;
export function createDialog(d,u){
 if(d.kind==='create-agent'){
  const f=d.filter||'All',shown=CREATE_CARDS.filter(c=>f==='All'||GENIE_CHIPS[f].includes(c.id));
  return modal(phrase('Create new Agent'),`<div class="gwk-modal-body gwk-create-body"><div class="gwk-chips">${['All','Chat','Functions','Structured','Unstructured','Custom'].map(n=>`<button class="gwk-chip" data-a="aaChip" data-value="${n}" aria-pressed="${f===n}">${phrase(n)}</button>`).join('')}</div><div class="gwk-create-scroll"><span class="gwk-note gwk-select-note">${phrase`Select a type to start building.`}</span><div class="gwk-cards">${shown.map(c=>card(c,u)).join('')}</div></div></div>`,'','gwk-create');
 }
 if(d.kind==='create-mcp'){
  const row=(icon,title,text,act)=>`<button class="gwk-choice" data-a="${act}"><span class="gwk-choice-tile">${gi(icon)}</span><span class="gwk-choice-text"><strong>${esc(title)}</strong><span>${esc(text)}</span></span>${gi('next')}</button>`;
  return modal(phrase('Create MCP server'),`<div class="gwk-modal-body"><span class="gwk-note gwk-mcp-note">${phrase`MCP servers give your agents tools they can call. Connect one you already have, or build a new one.`}</span><div class="gwk-choices">${row('mcp',phrase('Connect an existing MCP server'),phrase('Register a self-hosted or third-party MCP server through the Datacube AI Gateway. Datacube routes agent requests to it, applies governance policies, and records usage.'),'aaNewMcp')}${row('grid',phrase('Build a new MCP server'),phrase('Deploy your own MCP server from a template, hosted on Datacube Apps. Define custom tools in code and expose them to your agents without managing separate infrastructure.'),'aaMcpInfo')}${row('store',phrase('Install an MCP server from the reference Marketplace'),phrase('Discover and install MCP servers published by Datacube partners directly from the Marketplace.'),'aaMcpMarket')}</div></div>`);
 }
 return '';
}
