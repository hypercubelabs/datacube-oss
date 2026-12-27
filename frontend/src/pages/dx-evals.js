// DAT-12: Evals tab of AIP Logic (kind "fn") and Agent Studio (kind "ag"): test cases, runs with passed or failed, metrics and comparison of models.
import {esc} from '../core/utils.js';
import {T} from '../core/foundry-strings-dev.js';
import {casesOf,runsOfTarget,modelList,shortModel,lastResult,latestByModel,usd,secs,E} from '../services/dx-evals.js';
import {dxi,badge,ibtn,empty,bar} from './dx-kit.js';

const t=T.ev;
export const evalsOn=kind=>!!E().open[kind];
export const curModel=(kind,target)=>E().model[kind+':'+target]||modelList(kind,target)[0];
/** Build / Evals switch placed under the header of the editor. */
export function modeTabs(kind,target){
 const on=evalsOn(kind),n=casesOf(kind,target).length;
 return `<nav class="dx-tabs dx-modetabs" role="tablist" aria-label="${esc(t.evals)}">${[['build',t.tab.build],['evals',t.tab.evals]].map(([k,l])=>`<button role="tab" class="${(k==='evals')===on?'on':''}" aria-selected="${(k==='evals')===on}" aria-label="${esc(l)}" data-a="dxEvMode" data-kind="${kind}" data-value="${k}">${esc(l)}${k==='evals'?`<span class="dx-count">${n}</span>`:''}</button>`).join('')}</nav>`;
}
const resultBadge=r=>r?badge(r.pass?t.passed:t.failed,r.pass?'ok':'bad'):badge(t.notRun,'gray');
function caseRow(kind,target,c){
 const r=lastResult(kind,target,c.id);
 return `<div class="dx-evrow"><span class="dx-evst">${resultBadge(r)}</span><div class="dx-evt"><strong>${esc(c.name)}</strong><small class="dx-mute dx-ev1">${esc(c.input)}</small><small>${esc(t.critText(c.criterion,c.expected))}</small></div><span class="dx-rowact">${ibtn('play',t.run,'dxEvRunOne',`data-kind="${kind}" data-id="${esc(c.id)}"`)}${ibtn('edit',t.editCase,'dxEvEdit',`data-kind="${kind}" data-id="${esc(c.id)}"`)}${ibtn('trash',t.deleteTitle,'dxEvDel',`data-kind="${kind}" data-id="${esc(c.id)}"`)}</span></div>`;
}
function kpis(run){
 const tile=(n,l)=>`<div class="dx-kpi"><strong>${esc(n)}</strong><small>${esc(l)}</small></div>`;
 return `<div class="dx-kpis">${tile(run.rate+'%',t.rate)}${tile(run.pass+' / '+run.n,t.casesN)}${tile(secs(run.avg),t.latency)}${tile(usd(run.cost),t.cost)}</div>`;
}
function resultsSec(kind,target){
 const run=runsOfTarget(kind,target)[0];
 if(!run)return `<p class="dx-mute">${t.resultsNone}</p>`;
 return `<p class="dx-mute">${esc(t.runInfo(shortModel(run.model),run.when))}</p>${kpis(run)}<div class="dx-evres">${run.results.map(r=>`<details class="dx-evd"><summary>${resultBadge(r)} <strong>${esc(r.name)}</strong> <small class="dx-mute">${secs(r.ms)} · ${usd(r.cost)}</small></summary>${r.why?`<p class="dx-evwhy">${dxi('warn')}<span><b>${t.why}:</b> ${esc(r.why)}</span></p>`:''}<p class="dx-evgot"><b>${t.got}:</b> ${esc(r.out||'—')}</p></details>`).join('')}</div>`;
}
function compareSec(kind,target){
 const rows=latestByModel(kind,target);
 if(rows.length<2)return `<p class="dx-mute">${t.cmpEmpty}</p>`;
 const best=rows[0].id,fast=rows.reduce((a,r)=>r.avg<a.avg?r:a).id,cheap=rows.reduce((a,r)=>r.cost<a.cost?r:a).id,base=modelList(kind,target)[0];
 return `<div class="dx-cmp" role="table" aria-label="${esc(t.cmpH)}">${rows.map(r=>`<div class="dx-cmprow" role="row"><div class="dx-cmpm"><strong>${esc(shortModel(r.model))}</strong>${r.model===base?badge(t.current,'info'):''}${r.id===best?badge(t.best,'ok'):''}${r.id===fast?badge(t.fastest,'info'):''}${r.id===cheap?badge(t.cheapest,'warn'):''}</div><div class="dx-cmpb">${bar(r.rate,r.rate<60?'bad':'')}<span>${r.rate}%</span></div><span class="dx-cmps"><small>${t.latency}</small>${secs(r.avg)}</span><span class="dx-cmps"><small>${t.cost}</small>${usd(r.cost)}</span><span class="dx-cmps"><small>${t.casesN}</small>${r.pass}/${r.n}</span></div>`).join('')}</div>`;
}
function historySec(kind,target){
 const runs=runsOfTarget(kind,target).slice(0,8);
 if(!runs.length)return `<p class="dx-mute">${t.histNone}</p>`;
 return `<ul class="dx-ul">${runs.map(r=>`<li>${dxi('clock')}<span class="grow">${esc(shortModel(r.model))}<small class="dx-mute"> · ${esc(r.when)}</small></span>${badge(t.casesPassed(r.pass,r.n),r.pass===r.n?'ok':r.rate>=50?'warn':'bad')}</li>`).join('')}</ul>`;
}
export function evalsPage(kind,target){
 const cases=casesOf(kind,target),models=modelList(kind,target),cur=curModel(kind,target),base=models[0];
 const sel=`<label class="dx-evmodel"><span>${t.runWith}</span><select class="dx-input sm" data-in="dxEvModel" data-kind="${kind}" data-target="${esc(target)}" aria-label="${esc(t.runWith)}">${models.map(m=>`<option value="${esc(m)}" ${m===cur?'selected':''}>${esc(shortModel(m))}${m===base?' ('+t.current.toLowerCase()+')':''}</option>`).join('')}</select></label>`;
 return `<div class="dx-evb" data-keep="evals-${kind}"><section class="dx-evs"><div class="dx-sec-h"><h2>${t.casesH}</h2><span class="dx-count">${cases.length}</span><span class="grow"></span>${sel}<button class="btn" data-a="dxEvRunAll" data-kind="${kind}">${dxi('play')}${t.runAll}</button><button class="btn primary" data-a="dxEvNew" data-kind="${kind}">${dxi('plus')}${t.newCase}</button></div><p class="dx-mute">${t.casesSub[kind]}</p>${cases.length?`<div class="dx-evlist">${cases.map(c=>caseRow(kind,target,c)).join('')}</div>`:empty(t.noCases,t.noCasesText,`<button class="btn primary" data-a="dxEvNew" data-kind="${kind}">${dxi('plus')}${t.newCase}</button>`)}</section>
 <section class="dx-evs"><div class="dx-sec-h"><h2>${t.resultsH}</h2></div>${resultsSec(kind,target)}</section>
 <section class="dx-evs"><div class="dx-sec-h"><h2>${t.cmpH}</h2><span class="grow"></span><button class="btn" data-a="dxEvCompare" data-kind="${kind}">${dxi('swap')}${t.cmpBtn}</button></div><p class="dx-mute">${t.cmpSub}</p>${compareSec(kind,target)}</section>
 <section class="dx-evs"><div class="dx-sec-h"><h2>${t.histH}</h2><span class="grow"></span>${runsOfTarget(kind,target).length?`<button class="btn dx-sm" data-a="dxEvClear" data-kind="${kind}">${t.clearHist}</button>`:''}</div>${historySec(kind,target)}</section>
 <p class="dx-mute dx-evnote">${t.simNote}</p></div>`;
}
