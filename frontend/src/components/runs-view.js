// Runs tab of Jobs & Pipelines, drawn with the official markup and fed by the real Run resource.
// Only fields the Run contract has are shown; the rest of the original toolbar stays visible and disabled.
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {jobsIcon} from './jobs-icon.js';
import {skeleton} from '../shell/skeletons.js';
import {runsChart} from './jobs-runs-chart.js';
import {queriesIcon} from './queries-icons.js';
import {jobsListFrame,radios} from './jobs-list-frame.js';
import {S} from '../core/store.js';
import {runDetailsFrame} from './run-details.js';
import {RUN_STATES,stateLabel,FINAL_STATES,isWorkflowRun} from '../services/runs-api.js';
import {runsTable} from './runs-table.js';
import {runView} from '../services/runs-api.js';
import {phrase, intlLocale,t} from '../core/i18n.js';


const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}):'—';
const runTime=run=>Date.parse(run.createdAt);
// Date window (Start and End fields); empty does not limit.
// Local fallback for the filters the server may not apply yet: the view of a run (runView) against the chosen filters.
export function matchesFilters(view,u){
 const same=(a,b)=>String(a||'').toLowerCase()===String(b||'').toLowerCase();
 if(u.name&&view.name&&!view.name.toLowerCase().includes(u.name.toLowerCase()))return false;
 if(u.type&&u.type!=='all'&&view.type&&!same(view.type,u.type))return false;
 if(u.errorCode&&view.errorCode!==u.errorCode)return false;
 if(u.runId&&!view.id.includes(u.runId.trim()))return false;
 return true;
}
export function inRange(run,u){const t=runTime(run),from=u.start?Date.parse(u.start):NaN,to=u.end?Date.parse(u.end):NaN;return !(Number.isFinite(from)&&t<from)&&!(Number.isFinite(to)&&t>to);}
const clearIcon='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="dot" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M8 5L10.6 6.5V9.5L8 11L5.4 9.5V6.5Z" fill="currentColor" stroke="none"/></svg>';
function dateInput(key,label,u){return `<div class="jobs-runs-date jobs-runs-date-${key}" role="group" aria-label="${phrase`${label} date`}"><span>${label}:</span><input type="datetime-local" aria-label="${label}: ${phrase`Select Date and Time`}" value="${esc(u[key]||'')}" data-in="runs${key==='start'?'Start':'End'}" data-focus="runs-${key}"><button type="button" class="icon-btn" aria-label="${key==='start'?phrase('Clear start date'):phrase('Clear end date')}" data-a="runsClearDate" data-value="${key}">${clearIcon}</button></div>`;}
// Filters of the list (J-D). Name, Run as, Run status and Error code open a menu with a search field; Jobs/Pipelines, the dates and Run ID are fields.
const FILTER_LABEL={name:phrase('Name'),runAs:phrase('Run as'),runStatus:phrase('Run status'),errorCode:phrase('Error code')};
function filterOptions(key,u){
 const o=u.options||{};
 if(key==='name')return (o.names||[]).map(n=>[n,n]);
 if(key==='runAs')return (o.runAs||[]).map(p=>[p.id,p.label]);
 if(key==='errorCode')return (o.errorCodes||[]).map(c=>[c,c]);
 return RUN_STATES.map(s=>[s,stateLabel(s)]);
}
function filterMenu(key,u){
 const q=(u.menuQuery||'').toLowerCase(),selected=u[key]||'',all=filterOptions(key,u),list=all.filter(([,label])=>!q||label.toLowerCase().includes(q));
 const typed=u.menuQuery&&key!=='runStatus'&&!all.some(([id])=>id===u.menuQuery)&&key!=='runAs'?[[u.menuQuery,phrase`Use "${u.menuQuery}"`]]:[];
 const item=([id,label])=>`<button class="menu-item" role="option" aria-selected="${selected===id}" data-a="runsPick" data-field="${key}" data-value="${esc(id)}"><span class="queries-menu-check" aria-hidden="true">${selected===id?'✓':''}</span>${esc(label)}</button>`;
 return `<div class="runs-status-menu" role="listbox" aria-label="${FILTER_LABEL[key]}">${key==='runStatus'?'':`<input type="search" class="runs-menu-search" aria-label="${phrase`Search ${FILTER_LABEL[key]}`}" placeholder="${phrase`Search`}" value="${esc(u.menuQuery||'')}" data-in="runsMenuQuery" data-focus="runs-menu-search">`}${item(['',key==='runStatus'?phrase('All statuses'):phrase('All')])}${[...typed,...list].map(item).join('')}${!list.length&&!typed.length?`<p class="runs-menu-empty" role="status">${phrase`No options`}</p>`:''}</div>`;
}
function menuButton(key,u){
 const count=u[key]?1:0,open=u.menu===key;
 return `<span class="runs-status-wrap"><button class="btn jobs-runs-menu" role="combobox" aria-haspopup="listbox" aria-expanded="${open}" aria-label="${FILTER_LABEL[key]}, ${count?phrase('1 option selected'):phrase('no option selected')}" data-a="runsMenu" data-value="${key}" data-focus="runs-${key}">${FILTER_LABEL[key]}${count?' (1)':''}${ic('chevron')}</button>${open?filterMenu(key,u):''}</span>`;
}
function toolbar(u){
 const row='<div class="runs-row">',create=S.ui.overlay?.type==='jobsCreate';
 return `<div class="jobs-runs-toolbar"><div class="jobs-runs-filters">${row}${menuButton('name',u)}${radios([['all',phrase('All')],['job',phrase('Jobs')],['pipeline',phrase('Pipelines')]],u.type||'job',{className:'jobs-runs-type-filter',name:'jobs-runs-asset-type',legend:phrase('Filter by asset type'),action:'runsType'})}${menuButton('runAs',u)}</div>${row}<div class="jobs-runs-range">${dateInput('start',phrase('Start##date'),u)}${dateInput('end',phrase('End'),u)}</div></div>${row}${menuButton('runStatus',u)}<label class="jobs-runs-id"><span class="jobs-runs-id-icon" aria-hidden="true">${queriesIcon('search')}</span><input type="text" aria-label="${phrase`Run ID`}" placeholder="${phrase`Run ID`}" value="${esc(u.runId||'')}" data-in="runsId" data-focus="runs-id"></label>${menuButton('errorCode',u)}</div></div><button class="btn primary jobs-list-create" data-a="jobsMenu" data-menu="create" aria-haspopup="menu" aria-expanded="${create}">${phrase`Create`} ${ic('chevron')}</button></div>`;
}
function errorPanel(items){
 const by=new Map();for(const r of items){const code=r.errorCode||r.failure?.code;if(code)by.set(code,(by.get(code)||0)+1);}
 const rows=[...by.entries()].sort((a,b)=>b[1]-a[1]).slice(0,5);if(!rows.length)return '';
 const total=rows.reduce((n,[,v])=>n+v,0),max=rows[0][1];
 return `<aside class="runs-errors" aria-label="${phrase`Top 5 error codes`}"><strong>${phrase`Top 5 error codes`} <span class="runs-errors-total">(`+total+' '+(total===1?phrase('error'):phrase('errors'))+')</span></strong>'+rows.map(([c,v])=>'<div class="runs-error-row"><span>'+esc(c)+'</span><b>'+v+'</b><i style="width:'+(100*v/max)+'%"></i></div>').join('')+'</aside>';
}
const CHART={succeeded:phrase('Succeeded'),failed:phrase('Failed'),canceled:phrase('Canceled'),running:phrase('Running'),accepted:phrase('Running'),queued:phrase('Running'),preparing:phrase('Running'),committing:phrase('Running'),cancel_requested:phrase('Running')};
// Real accounts per hour of the runs on this page; expired runs have no chart series and are left out.
export function chartData(items){
 const bins=new Map();let min=Infinity,max=-Infinity;
 for(const run of items){const label=CHART[run.state],t=Date.parse(run.createdAt);if(!label||!Number.isFinite(t))continue;const hour=Math.floor(t/3600000)*3600000;min=Math.min(min,hour);max=Math.max(max,hour);const point=bins.get(hour)||{at:new Date(hour).toISOString(),counts:{}};point.counts[label]=(point.counts[label]||0)+1;bins.set(hour,point);}
 if(!bins.size)return {series:[],range:null};
 return {series:[...bins.values()],range:{from:new Date(min-3600000).toISOString(),to:new Date(max+2*3600000).toISOString()}};
}
const arrow=(d)=>`<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none"><path fill="currentColor" fill-rule="evenodd" d="${d}" clip-rule="evenodd"/></svg></span>`;
function pagination(u){if(u.page===1&&!u.nextCursor)return '';return `<footer class="runs-pagination" aria-label="${phrase`Run pages`}"><button class="runs-page-button" title="${phrase`Previous page`}" data-a="runsPage" data-value="${u.page-1}" ${u.page<=1?'disabled':''}>${arrow('M10 3.5 5.5 8l4.5 4.5.75-.75L7 8l3.75-3.75Z')}<span>${phrase`Previous`}</span></button><button class="runs-page-button" title="${phrase`Next page`}" data-a="runsPage" data-value="${u.page+1}" ${u.nextCursor?'':'disabled'}><span>${phrase`Next`}</span>${arrow('M6 3.5 10.5 8 6 12.5l-.75-.75L9 8 5.25 4.25Z')}</button><span class="sr-only" role="status">${phrase`Page ${u.page}`}</span></footer>`;}
function list(u){
 let body;
 if(u.status==='idle'||u.status==='loading')body=skeleton(phrase('Loading runs'));
 else if(u.status==='error')body=`<div class="jobs-runs-error" role="alert"><h2>${phrase`Unable to load runs`}</h2><p>${esc(u.error||phrase('Please try again.'))}</p><button class="btn" data-a="runsRetry">${phrase`Try again`}</button></div>`;
 else{const pairs=u.items.map(run=>[run,runView(run)]).filter(([run,view])=>u.serverFiltered!==false||(inRange(run,u)&&matchesFilters(view,u))),shown=pairs.map(([run])=>run),views=pairs.map(([,view])=>view),chart=chartData(shown);body=`<div class="runs-top"><div class="runs-top-chart">${runsChart({series:chart.series,range:chart.range,runStatus:''})}</div>${errorPanel(views)}</div>${runsTable(views,{columns:u.columns,menuOpen:!!u.columnsOpen})}${pagination(u)}`;}
 return `<section class="jobs-runs-view">${toolbar(u)}<div aria-busy="${u.status==='idle'||u.status==='loading'}">${body}</div></section>`;
}
const fact=(k,v)=>`<div><dt>${esc(k)}</dt><dd>${esc(v??'—')}</dd></div>`;
// Job or pipeline run (WorkflowRun): it has no attempts of its own; each task ran as a run of its own, with its attempt
// number. The SQL result of a query is read from that task's run (GET /v1/results/{task run}), never from the job run.
// Loop over this task (JOB-03): each input ran as a run of its own, listed under its task.
const resultButton=(run,state,d)=>run&&state==='succeeded'?`<button class="btn" data-a="runsResult" data-run="${esc(run)}" aria-pressed="${d.resultRun===run}">${esc(t('runs.loadResult'))}</button>`:'—';
function tasksBody(r,d){
 const tasks=Array.isArray(r.tasks)?r.tasks:[];
 if(!tasks.length)return `<h3>${esc(t('runs.tasks'))}</h3><p>${esc(t('runs.noTasks'))}</p>`;
 return `<h3>${esc(t('runs.tasks'))}</h3><div class="table-scroll"><table class="result-table"><thead><tr><th>${esc(t('runs.task'))}</th><th>${esc(t('runs.taskStatus'))}</th><th>${esc(t('runs.taskAttempt'))}</th><th>${esc(t('runs.taskResult'))}</th></tr></thead><tbody>${tasks.map(task=>{const run=task.execution?.kind==='run'?task.execution.id:null;return `<tr><td>${esc(task.taskId)}${task.gitCommit?`<br><small class="run-git-commit" title="${esc(task.gitCommit)}">${esc(t('runs.gitCommit',{commit:String(task.gitCommit).slice(0,7)}))}</small>`:''}</td><td>${esc(stateLabel(task.state))}</td><td>${esc(task.attempt??1)}</td><td>${resultButton(run,task.state,d)}</td></tr>${(Array.isArray(task.iterations)?task.iterations:[]).map(it=>`<tr class="run-iteration"><td>${esc(t('runs.iteration',{n:it.index+1,input:it.input}))}</td><td>${esc(stateLabel(it.state))}</td><td></td><td>${resultButton(it.execution?.kind==='run'?it.execution.id:null,it.state,d)}</td></tr>`).join('')}`;}).join('')}</tbody></table></div>`;
}
// Execution details: Runs list drawer or, opened from the job, job execution details page (page), as in the reference.
export function runDetail(u,{page=false}={}){
 const d=u.detail;if(!d)return '';
 const close=page?'':`<button class="icon-btn" data-a="runsClose" aria-label="${phrase`Close run details`}">×</button>`;
 const frame=html=>page?html.replace('<aside class="run-details" role="dialog"','<section class="run-details run-details-page"').replace(/<\/aside>$/,'</section>'):html;
 if(d.status==='loading')return frame(`<aside class="run-details" role="dialog" aria-label="${phrase`Run details`}">${close}<p role="status">${phrase`Loading run details…`}</p></aside>`);
 if(d.status==='error'||!d.run)return frame(`<aside class="run-details" role="dialog" aria-label="${phrase`Run details`}">${close}<p role="alert">${esc(d.error||phrase('This run is unavailable.'))}</p><button class="btn" data-a="runsOpen" data-id="${esc(d.id)}">${phrase`Try again`}</button></aside>`);
 const r=d.run,v=runView(r),cancellable=!FINAL_STATES.includes(r.state)&&r.state!=='cancel_requested',workflow=isWorkflowRun(r);
 const result=d.result;
 // Title: Job or pipeline name (executive id is in the details, Run ID); no name, id.
 return frame(runDetailsFrame({header:`<header><div><h2>${esc(v.name||r.ref.id)}</h2><small>${phrase('Run##noun')} · ${esc(stateLabel(r.state))}</small></div>${close}</header>`,body:`<div class="run-detail-actions"><button class="btn" data-a="runsRefresh">${phrase`Refresh`}</button><button class="btn" data-a="runsCopyId">${phrase`Copy run ID`}</button><button class="btn" data-a="runsCancel" ${cancellable?'':'disabled'}>${phrase`Cancel run`}</button>${v.jobId?`<button class="btn" data-a="runsAgain">${phrase`Run again`}</button>`:''}${v.jobId&&['failed','succeeded_with_failures'].includes(r.state)?`<button class="btn" data-a="runRepairOpen" data-job="${esc(v.jobId)}" data-run="${esc(r.ref.id)}">${phrase`Repair run`}</button>`:''}</div>${d.actionError?`<p role="alert">${esc(d.actionError)}</p>`:''}<dl>${fact(phrase('Run ID'),r.ref.id)}${fact(phrase('Name'),v.name)}${fact(phrase('Type'),v.type)}${fact(phrase('Run as'),v.runAs)}${fact(phrase('Launched'),v.launched)}${fact(phrase('Run parameters'),v.parameters)}${fact(phrase('Status'),stateLabel(r.state))}${fact(phrase('Start time'),date(r.createdAt))}${fact(phrase('Revision'),r.revision)}${fact(phrase('Active attempt'),r.activeAttemptId)}${r.failure?fact(phrase('Error code'),r.failure.code):''}</dl>${workflow?tasksBody(r,d):`<h3>${phrase`Attempts`}</h3>${r.attemptIds.length?`<div class="run-detail-actions">${r.attemptIds.map((id,i)=>`<button class="btn" data-a="runsAttempt" data-index="${i}">${esc(id)}</button>`).join('')}</div>`:`<p>${phrase`No attempts recorded.`}</p>`}${d.attempt?`<dl>${fact(phrase('Attempt'),d.attempt.id)}${fact(phrase('Status'),d.attempt.state)}${fact(phrase('Started at'),date(d.attempt.startedAt))}</dl>`:''}<h3>${phrase`SQL result`}</h3><p>${phrase`Results exist for completed query runs and depend on your current permissions.`}</p><button class="btn" data-a="runsResult">${phrase`Load result`}</button>`}${result?`<div class="run-result"><p>${phrase`${result.rows.length} rows on this page${result.page?.partial?phrase(' · partial result'):''}.`}</p><div class="table-scroll"><table class="result-table"><thead><tr>${result.schema.columns.map(c=>`<th>${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${result.rows.map(row=>`<tr>${row.map(v=>`<td>${esc(v.type==='null'?'NULL':v.value)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${result.page?.nextCursor?`<button class="btn" data-a="runsResultMore">${phrase`Next page`}</button>`:''}</div>`:''}`}));
}
export function pageRunsView(u){return jobsListFrame({feedback:true,body:list(u)})+runDetail(u);}
