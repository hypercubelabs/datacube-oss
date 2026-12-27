import {phrase, t as tr} from '../core/i18n.js';
// Experiments: List, menus and windows in the reference drawing (/ml/experiments). The detail screen is in experiments.js.
import {esc,mi,mraw,stamp,segmented,pager,emptyList,dialogShell,floatMenu,gi} from '../components/ml-kit.js';
import {skeleton} from '../shell/skeletons.js';
import {searchBox} from '../components/gw-kit.js';

const TABS=[['all',phrase('All')],['agents',phrase('Agents')],['ml',phrase('Machine learning')],['forecasting',phrase('Forecasting')]];
export const COLUMN_LABELS={name:phrase('Name'),type:phrase('Type'),description:phrase('Description'),owner:phrase('Created by'),modified:phrase('Last modified'),tags:phrase('Tags'),location:phrase('Location'),trace:phrase('Trace storage')};
const WIDTH={name:'220px',type:'minmax(120px,1fr)',description:'280px',owner:'minmax(120px,1fr)',modified:'minmax(120px,1fr)',tags:'minmax(120px,1fr)',location:'minmax(120px,1fr)',trace:'minmax(120px,1fr)'};
const dis=v=>v?'disabled':'';
export const gridOf=(cols,trash=false)=>`24px ${cols.map(k=>WIDTH[k]).join(' ')} ${trash?'88px':'32px'}`;

const nav=u=>`<nav class="gwk-tabs" aria-label="${phrase`Experiment types`}"><ul role="tablist">${TABS.map(([key,label])=>`<li class="${u.tab===key?'on':''}"><a role="tab" data-focus="ex-tab-${key}" href="${esc(u.tabLinks?.[key]||'#/experiments')}" aria-selected="${u.tab===key}" ${u.tab===key?'aria-current="page"':''}>${label}${key==='forecasting'?`<span class="mlk-preview">${phrase`Preview`}</span>`:''}</a></li>`).join('')}</ul></nav>`;

const banner=()=>`<section class="exl-banner" aria-label="${tr('experiments.agentIntroTitle')}"><img class="lt" src="/assets/ml/traces.svg" alt="${tr('experiments.agentTracing')}" width="200" height="112"><img class="dk" src="/assets/ml/traces-dark.svg" alt="${tr('experiments.agentTracing')}" width="200" height="112"><div class="exl-banner-text"><h3>${tr('experiments.agentIntroTitle')}</h3><div>${tr('experiments.agentIntroBody')}</div></div><button type="button" class="btn" data-a="exExplore">${tr('experiments.agentIntroExplore')}${mi('ext','end')}</button><button type="button" class="exl-banner-x" data-a="exDismiss" aria-label="${tr('experiments.agentIntroDismiss')}">${mi('xBlue')}</button></section>`;

const th=(label,{key,sortKey,rs=true,desc=false}={})=>`<div class="gwk-th ${rs?'rs':''}" role="columnheader" ${key?`aria-sort="${key==='name'&&!desc?'ascending':'descending'}"`:''}>${sortKey?`<button type="button" class="gwk-th-btn" data-a="exSortBy" data-value="${sortKey}">${esc(label)}${key?mi('sort',key==='name'&&!desc?'asc':''):''}</button>`:`<span>${esc(label)}</span>`}</div>`;

function cell(r,k,u){
 // r.href: line from another screen owner (aba Agents: evaluation suite or document agent), opened there.
 if(k==='name')return `<div class="gwk-td" role="cell"><span>${u.trash&&!r.href?esc(r.name):`<a href="${esc(r.href||`${u.listHref}${u.listHref.includes('?')?'&':'?'}id=${encodeURIComponent(r.id)}`)}">${esc(r.name)}</a>`}</span></div>`;
 if(k==='type')return `<div class="gwk-td exl-tcell" role="cell"><span class="exl-type">${mi('mlType')}<span>${esc(phrase(r.type))}</span></span></div>`;
 if(k==='owner')return `<div class="gwk-td" role="cell"><span class="exl-owner">${mi('person')}<span>${esc(r.owner)}</span></span></div>`;
 if(k==='modified')return `<div class="gwk-td" role="cell"><span>${stamp(r.updatedAt)}</span></div>`;
 if(k==='tags')return `<div class="gwk-td" role="cell"><span>${esc((r.tags||[]).map(t=>t.key+(t.value?': '+t.value:'')).join(', '))}</span></div>`;
 if(k==='location')return `<div class="gwk-td" role="cell"><span>${esc(r.location||'')}</span></div>`;
 if(k==='trace')return `<div class="gwk-td" role="cell"><span>${esc(r.traceStorage||'')}</span></div>`;
 return `<div class="gwk-td" role="cell"><span>${esc(r.description||'')}</span></div>`;
}
const rowTail=(r,u)=>r.readOnly?'<div class="gwk-td gwk-act" role="cell"></div>':`<div class="gwk-td gwk-act" role="cell">${u.trash?`<button type="button" class="gwk-linkbtn" data-a="exRestore" data-id="${esc(r.id)}" ${dis(!r.canEdit)}>${phrase`Restore`}</button>`:`<button type="button" class="gwk-kebab" data-a="exRowMenu" data-id="${esc(r.id)}" aria-label="${phrase`Actions for ${esc(r.name)}`}" aria-expanded="${u.menu===r.id}" ${dis(!r.canEdit)}>${mi('kebab')}</button>`}</div>`;

function table(u){
 const cols=u.columns,rows=u.visibleItems||[];
 const head=`<div class="gwk-tr" role="row"><div class="gwk-th exl-chk" role="columnheader"><span class="sr-only">${phrase`Select`}</span></div>${cols.map(k=>th(COLUMN_LABELS[k],{key:(k==='name'&&u.sort==='name')||(k==='modified'&&u.sort==='modified')?k:'',sortKey:k==='name'||k==='modified'?k:'',desc:!!u.desc})).join('')}<div class="gwk-th" role="columnheader"><span class="sr-only">${phrase`Actions`}</span></div></div>`;
 if(!rows.length)return `<div class="gwk-table" style="--cols:${gridOf(cols,u.trash)}" role="table" aria-label="${phrase`Experiments results`}">${head}${u.emptyHtml??emptyList(phrase('No matches. Change the search terms or clear a filter.'))}</div>`;
 return `<div class="gwk-table" style="--cols:${gridOf(cols,u.trash)}" role="table" aria-label="${phrase`Experiments results`}" data-keep="ex-table" tabindex="0">${head}${rows.map(r=>`<div class="gwk-tr" role="row"><div class="gwk-td exl-chk" role="cell"></div>${cols.map(k=>cell(r,k,u)).join('')}${rowTail(r,u)}</div>`).join('')}</div>`;
}

// DAT-248 (MLX-02): Agents tab: list of actual agents or traces of executions of document agents.
const agentBar=u=>u.tab==='agents'?`<div class="exl-controls exl-agentbar">${segmented({items:[['list',phrase('Agents')],['traces',phrase('Traces')]],value:u.agentView==='traces'?'traces':'list',action:'exAgentView',aria:phrase('Agents view')})}<span class="gwk-sp"></span><button type="button" class="btn" data-a="exTraceStorage">${phrase`Trace storage`}</button></div>`:'';
const duration=us=>us<1000?`${us} µs`:us<1e6?`${(us/1000).toFixed(us<1e4?1:0)} ms`:`${(us/1e6).toFixed(2)} s`;
const SPAN_LABEL={authorize:'authorize',model_call:'model call',parse_output:'parse output'};
function traceTable(u){
 const rows=u.traces||[],cols='minmax(220px,1.3fr) minmax(140px,1fr) 70px 120px 90px minmax(160px,1fr) minmax(120px,1fr) minmax(280px,2fr)';
 const labels=[phrase('Trace ID'),phrase('Agent'),phrase('Version'),phrase('Status'),phrase('Duration'),phrase('Started'),phrase('Requested by'),phrase('Spans')];
 const head=`<div class="gwk-tr" role="row">${labels.map(l=>`<div class="gwk-th" role="columnheader">${l}</div>`).join('')}</div>`;
 if(!rows.length)return `<div class="gwk-table" style="--cols:${cols}" role="table" aria-label="${phrase`Agent traces`}">${head}${emptyList(u.query?phrase('No trace has this ID.'):phrase('No agent traces yet. A trace is recorded each time a document agent version handles a request.'))}</div>`;
 const td=v=>`<div class="gwk-td" role="cell"><span>${v}</span></div>`;
 return `<div class="gwk-table" style="--cols:${cols}" role="table" aria-label="${phrase`Agent traces`}" data-keep="ex-traces" tabindex="0">${head}${rows.map(r=>`<div class="gwk-tr" role="row">${td(esc(r.id))}${td(`<a href="#/agents?${new URLSearchParams({id:r.agent.id})}">${esc(r.agentName||r.agent.id)}</a>`)}${td('v'+r.version)}${td(esc(r.status.replace('_',' ')))}${td(duration(r.durationMicros))}${td(stamp(r.startedAt))}${td(esc(r.requestedByName||r.requestedBy))}${td(esc(r.spans.map(x=>`${SPAN_LABEL[x.name]||x.name} ${duration(x.durationMicros)}`).join(' · ')+' · '+phrase`input ${r.inputChars} chars (~${r.inputTokensEstimate} tokens)`))}</div>`).join('')}</div>`;
}

function menus(u){
 if(u.menu==='create')return floatMenu({label:phrase('Create experiment'),close:'exMenuClose',cls:'exl-create-menu',pos:u.menuPos,items:[['agents',phrase('Agents'),tr('experiments.agentCreateHint')],['ml',phrase('Machine learning'),phrase('Train a custom classical or deep learning model')],['forecasting',phrase('Forecasting'),phrase('Build a forecasting model using AutoML'),phrase('Preview')]].map(([k,t,d,b])=>`<button type="button" role="menuitem" data-a="exNewKind" data-kind="${k}"><span class="t">${t}${b?`<span class="mlk-preview">${b}</span>`:''}</span><span class="d">${d}</span></button>`).join('')});
 if(u.menu==='columns')return floatMenu({label:phrase('Select columns'),close:'exMenuClose',cls:'exl-cols-menu',pos:u.menuPos,items:Object.entries(COLUMN_LABELS).map(([k,l])=>{const on=u.columns.includes(k);return `<button type="button" role="menuitemcheckbox" aria-checked="${on}" data-a="exColToggle" data-key="${k}" ${k==='name'?'disabled':''}><span class="chk">${on?mi('checkMark'):''}</span>${l}</button>`;}).join('')});
 if(u.menu&&u.menu!=='create'&&u.menu!=='columns'){const r=(u.visibleItems||[]).find(x=>x.id===u.menu);if(!r)return '';return floatMenu({label:phrase('Actions for ')+r.name,close:'exMenuClose',cls:'exl-row-menu',pos:u.menuPos,items:[['exDescribe',phrase('Edit description')],['exRename',phrase('Rename')],['exPermissions',phrase('Permissions')],['exTrash',phrase('Delete')]].map(([a,l])=>`<button type="button" role="menuitem" data-a="${a}" data-id="${esc(r.id)}">${l}</button>`).join('')});}
 return '';
}

export function listPage(u){
 const search=searchBox({value:u.query,placeholder:phrase('Filter experiments'),aria:phrase('Filter experiments'),data:'data-in="exQuery" data-focus="ex-query"',clear:'exClear'}).replace('class="gwk-search"','class="gwk-search exl-search"').replace(/<\/span>$/,(u.query?'':'<span class="exl-xph" aria-hidden="true"></span>')+'</span>');
 const controls=`<div class="exl-controls">${search}${segmented({items:[['recent',phrase('Recent')],['mine',phrase('Owned by me')],['all',phrase('All')]],value:u.scope,action:'exScope',aria:phrase('Experiment scope')})}<button type="button" class="exl-colbtn" data-a="exColumns" aria-label="${phrase`Select columns`}" aria-expanded="${u.menu==='columns'}">${mi('columns')}</button><span class="gwk-sp"></span><button type="button" class="btn primary" data-a="exMenu" aria-haspopup="menu" aria-expanded="${u.menu==='create'}" ${dis(!u.canCreate)}>${phrase`Create experiment`}${mi('chevDown','end')}</button></div>`;
 const traces=u.tab==='agents'&&u.agentView==='traces';
 const tracesControls=`<div class="exl-controls">${searchBox({value:u.query,placeholder:phrase('Search by trace ID'),aria:phrase('Search by trace ID'),data:'data-in="exQuery" data-focus="ex-query"',clear:'exClear'}).replace('class="gwk-search"','class="gwk-search exl-search"')}</div>`;
 let body;
 if(u.status==='loading')body=skeleton(phrase('Loading experiments'));
 else if(u.status==='error')body=`<div class="mlk-empty"><p role="alert">${esc(u.error)}</p><button type="button" class="btn" data-a="exRetry">${phrase`Try again`}</button></div>`;
 else body=traces?traceTable(u):table(u);
 const pg=u.status==='ready'&&(u.visibleItems||[]).length?pager({page:u.page,pages:u.pages,size:u.size||25,action:'exPage',sizeData:'data-in="exSize" data-focus="ex-size"',aria:phrase('Experiment pages')}):'';
 return `<section class="gwk exl ex-list" aria-label="${phrase`Experiments`}"><header class="gwk-head"><div class="gwk-title"><h1>${phrase`Experiments`}</h1></div></header>${nav(u)}${u.notice?`<p class="exl-notice" role="status">${esc(u.notice)}</p>`:''}${u.banner?banner():''}${agentBar(u)}${traces?tracesControls:controls}${body}${traces?'':pg}${menus(u)}</section>`;
}

const field=(label,control,opt='',gap='')=>`<div class="mlk-field ${gap}"><label class="mlk-label">${label}${opt?` <span class="opt">${opt}</span>`:''}</label>${control}</div>`;
export function listDialog(u){
 const d=u.dialog;if(!d)return '';
 const cancel=(t=phrase('Cancel'))=>`<button type="button" class="btn" data-a="exDialogClose">${t}</button>`;
 if(d.kind==='trace-storage'){
  const i=d.info,row=(k,v)=>`<div class="mlk-field g12"><div class="mlk-label">${k}</div><div>${v}</div></div>`;
  const body=i?`${row(phrase('Where traces are stored'),'The database of this Datacube installation (table <code>${esc(i.table)}</code>). Datacube Catalog destinations are not available: traces never leave the installation.')}${row(phrase('Retention'),phrase`${i.retentionDays} days, then deleted automatically.`)}${row(phrase('What is recorded'),i.contentStored?phrase('Input text and timings.'):phrase('Status, model, timings of each step and the size of the input. The input text itself is never stored.'))}${row(phrase('Who can read them'),phrase('Anyone who can read the agent. Each trace lists who made the request.'))}${row(phrase('Your traces'),phrase`${i.ownTraceCount} stored${i.ownOldestAt?phrase`, the oldest from ${stamp(i.ownOldestAt)}`:''}.`)}`:(d.error?'':skeleton(phrase('Loading trace storage')));
  return dialogShell({title:phrase('Trace storage'),body:`${body}${d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:''}`,cls:'exl-dlg',close:'exDialogClose',foot:`${cancel(phrase('Close'))}<button type="button" class="btn primary" data-a="exTraceView">${phrase`View traces`}</button>`});
 }
 if(d.kind==='new'){const typeOpts=(u.reference?.types||[]).map(t=>`<option value="${esc(t)}" ${d.type===t?'selected':''}>${esc(t)}</option>`).join('');const folderOpts=`${d.folder?'':`<option value="" selected>${phrase`Choose a folder`}</option>`}${(d.folders||[]).map(fo=>`<option value="${esc(fo.id)}" ${d.folder===fo.id?'selected':''}>${esc(fo.path||fo.name)}</option>`).join('')}`;return dialogShell({title:phrase('Create experiment'),cls:'exl-small',close:'exDialogClose',body:`${field(phrase('Experiment name'),`<input class="gwk-input" maxlength="128" value="${esc(d.name)}" data-in="exDialogField" data-key="name" data-focus="ex-dialog-name">`,'','g16')}${field(phrase('Type'),`<select class="gwk-input" data-in="exDialogField" data-key="type">${typeOpts}</select>`)}${field(phrase('Workspace folder'),`<select class="gwk-input" data-in="exDialogField" data-key="folder" data-focus="ex-dialog-folder">${folderOpts}</select>`)}${d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:''}`,foot:`${cancel()}<button type="button" class="btn primary" data-a="exDialogSave" ${dis(!d.name.trim())}>${phrase`Create experiment`}</button>`});}
 if(d.kind==='rename')return dialogShell({title:phrase('Rename Experiment'),cls:'exl-small',close:'exDialogClose',body:`<input class="gwk-input" maxlength="128" aria-label="${phrase`Experiment name`}" value="${esc(d.name)}" data-in="exDialogField" data-key="name" data-focus="ex-dialog-name">${d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:''}`,foot:`${cancel(phrase('Close'))}<button type="button" class="btn primary" data-a="exDialogSave" ${dis(!d.name.trim())}>${phrase`Save`}</button>`});
 if(d.kind==='describe')return dialogShell({title:phrase('Edit description'),cls:'exl-small',close:'exDialogClose',body:`<textarea class="gwk-input exl-area" rows="4" maxlength="4000" aria-label="${phrase`Description`}" data-in="exDialogField" data-key="description" data-focus="ex-dialog-description">${esc(d.description||'')}</textarea>${d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:''}`,foot:`${cancel()}<button type="button" class="btn primary" data-a="exDialogSave">${phrase`Save`}</button>`});
 if(d.kind==='trash')return dialogShell({title:phrase('Delete Experiment'),cls:'exl-small',close:'exDialogClose',icon:`<span class="exl-warn">${mi('warn')}</span>`,body:`<div class="exl-del">${phrase`Are you sure you want to delete`} <strong>${esc(d.name)}</strong>?</div>${d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:''}`,foot:`${cancel()}<button type="button" class="btn danger" data-a="exDialogSave">${phrase`Delete`}</button>`});
 if(d.kind==='info')return dialogShell({title:d.title,cls:'exl-small',close:'exDialogClose',body:`<div>${esc(d.text||'')}</div>`,foot:cancel(phrase('Close'))});
 return '';
}

// ${tr('experiments.createMl')} (/ml/createExperiment): form page with the old MLflow look
export function createPage(u){
 const d=u.createForm||{name:'',error:''};
 return `<section class="gwk exl exl-create" aria-label="${tr('experiments.createMl')}"><h2 class="exl-create-title">${tr('experiments.createMl')}</h2><div class="exl-create-lead">${phrase`Keep track of your machine learning experiments.`} <a href="https://datacube.hypercubelabs.xyz/docs/" target="_blank" rel="noreferrer noopener">${phrase`Learn more`}</a></div><div class="exl-create-form"><label class="exl-create-label" for="ex-create-name">${phrase`Name`}</label><input id="ex-create-name" class="exl-create-input" maxlength="128" placeholder="${phrase`Experiment Name`}" value="${esc(d.name)}" data-in="exCreateName" data-focus="ex-create-name" autocomplete="off"><div class="exl-create-label loc">${phrase`Artifact Location`} <span class="exl-create-info" title="${phrase`Where run artifacts are stored. Local experiments keep no artifact files.`}">${mi('infoCircle')}</span></div><div class="exl-create-loc"><label class="exl-create-select"><span class="txt">${phrase`None`}</span>${mi('comboChev')}<select aria-label="${phrase`Artifact Location`}" data-in="exCreateLoc"><option value="none" selected>${phrase`None`}</option></select></label><input class="exl-create-input off" disabled aria-label="${phrase`Artifact location path`}"></div>${d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:''}<div class="exl-create-actions"><button type="button" class="btn exl-create-btn primary" data-a="exCreateSave">${phrase`Create`}</button><button type="button" class="exl-create-btn" data-a="exCreateCancel">${phrase`Cancel`}</button></div></div></section>`;
}
