import {EVALUATIONS as T} from '../core/evaluation-strings.js';
import {esc} from '../core/utils.js';
import {dxi,badge,empty} from './dx-kit.js';
import {spinner} from '../shell/skeletons.js';
import {render} from '../shell/render.js';
import {evaluationState as st,ensureEvaluations,loadEvaluations,evaluationDefinition,evaluationDirty} from '../services/evaluations-real.js';

const note=text=>`<p class="dx-mute">${esc(text)}</p>`;
const field=(text,control)=>`<label class="dx-field"><span>${esc(text)}</span>${control}</label>`;
const button=(action,text,extra='')=>`<button class="btn dx-sm" data-a="${action}" ${extra}>${esc(text)}</button>`;
const option=(value,text,current)=>`<option value="${esc(value)}" ${String(value)===String(current)?'selected':''}>${esc(text)}</option>`;
const state=result=>badge(T.state[result.state]||T.unavailable,result.state==='passed'?'ok':result.state==='failed'||result.state==='error'?'bad':'gray');
const pre=text=>`<pre class="dx-code-block">${esc(text)}</pre>`;
export const evaluationView=()=>new URLSearchParams(location.hash.split('?')[1]||'').get('view')==='evals';
export function evaluationTabs(kind,id,dirty=false){
  const base=kind==='logic'?`#/aip-logic?fn=${encodeURIComponent(id)}`:`#/agent-studio?id=${encodeURIComponent(id)}`;
  return `<nav class="dx-tabs" aria-label="${esc(T.evals)}">${[['build',T.build],['evals',T.evals]].map(([view,label])=>`<button class="${evaluationView()===(view==='evals')?'on':''}" data-a="ueView" data-href="${base}${view==='evals'?'&view=evals':''}" ${dirty&&!evaluationView()&&view==='evals'?`disabled title="${esc(T.unsaved)}"`:''}>${esc(label)}</button>`).join('')}</nav>`;
}
export function evaluationsPage(kind,id,label){
  ensureEvaluations(kind,id,label);
  if(st.status==='idle')void loadEvaluations().then(render);
  if(st.status==='loading')return `<div class="dx-page" role="status">${spinner()} ${esc(T.loading)}</div>`;
  if(st.status==='error')return `<div class="dx-page">${error()}${button('ueRefresh',T.refresh)}</div>`;
  return `<div class="dx-evb" data-keep="real-evaluations"><section class="dx-evs">
    <div class="dx-sec-h"><h2>${esc(T.evals)}</h2><span class="grow"></span>${button('ueRefresh',T.refresh,st.busy?'disabled':'')}${button('ueSetup',T.setup,st.busy?'disabled':'')}</div>
    ${note(T.intro)}${note(T.privacy)}${note(T.readOnly)}${error()}${st.note?note(st.note):''}
    ${st.busy?`<p role="status">${spinner()} ${esc(st.stopAfter?T.stopping:st.busy)}</p>`:''}
    ${st.suite?suiteControls():empty(T.noSuites,T.noCases)}
  </section>${st.suite?tests():''}<section class="dx-evs"><h2>${esc(T.results)}</h2>${results(st.run)}</section>
    ${st.run?comparison():''}<section class="dx-evs"><h2>${esc(T.history)}</h2>${history()}</section>${note(T.stopHint)}</div>`;
}
function error(){return st.error?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(st.error)}</span></div>`:'';}
function suiteControls(){
  return `<fieldset style="border:0;padding:0;min-width:0" ${st.busy?'disabled':''}>
    ${field(T.suite,`<select class="dx-input" data-in="ueSuite">${st.suites.map(s=>option(s.ref.id,s.definition.name,st.suite.ref.id)).join('')}</select>`)}
    ${st.suiteCursor?button('ueMoreSuites',T.moreSuites):''}
    ${field(T.suiteName,`<input class="dx-input" data-in="ueSuiteName" data-focus="ue-suite-name" maxlength="200" value="${esc(st.draft.name)}">`)}
    ${field(T.version,`<select class="dx-input" data-in="ueVersion">${st.versions.map(v=>option('v'+v.version,'v'+v.version,st.version)).join('')}</select>`)}
    ${!st.versions.length?note(T.noVersions):''}<p class="dx-mute" data-evaluation-dirty>${esc(evaluationDirty()?T.unsaved:'')}</p>
    ${button('ueSave',T.save)}${button('ueAdd',T.newCase,st.draft.cases.length>=5||!st.version?'disabled':'')}
    ${button('ueRun',T.runAll,!st.version||!st.draft.cases.length||evaluationDirty()?'disabled':'')}
    </fieldset>${st.executing?button('ueStop',T.stop,st.stopAfter?'disabled':''):''}`;
}
function tests(){
  return `<section class="dx-evs"><h2>${esc(T.inputs)}</h2>${st.draft.cases.length?st.draft.cases.map(c=>{
    const result=st.run?.cases.find(r=>r.caseId===c.id);
    return `<div class="dx-block"><div class="dx-sec-h">${result?state(result):''}<button class="dx-link" data-a="ueEdit" data-id="${esc(c.id)}">${esc(c.name||T.caseName)}</button><span class="grow"></span>
      ${button('ueRunOne',T.runOne,`data-id="${esc(c.id)}" ${st.busy||evaluationDirty()||!st.version?'disabled':''}`)}
      ${button('ueRemove',T.remove,`data-id="${esc(c.id)}" ${st.busy?'disabled':''}`)}</div>${st.editing===c.id?caseEditor(c):''}</div>`;
  }).join(''):note(T.noCases)}</section>`;
}
function caseEditor(c){
  const attrs=`data-id="${esc(c.id)}"`;
  return `<fieldset style="border:0;padding:0;min-width:0" ${st.busy?'disabled':''}>
    ${field(T.caseName,`<input class="dx-input" data-in="ueCaseName" ${attrs} data-focus="ue-name-${esc(c.id)}" maxlength="200" value="${esc(c.name)}">`)}
    ${c.input.kind==='logic'?logicInputs(c):studioInputs(c)}${button('ueResetInputs',T.resetInputs,attrs)}
    ${field(T.evaluator,`<select class="dx-input" data-in="ueCriterion" ${attrs}>${option('exact',T.exact,c.evaluator.kind)}${option('contains',T.contains,c.evaluator.kind)}</select>`)}
    ${field(T.expected,`<textarea class="dx-input" rows="3" data-in="ueExpected" ${attrs} data-focus="ue-expected-${esc(c.id)}" maxlength="32768">${esc(c.evaluator.expected)}</textarea>`)}${note(T.sensitive)}
  </fieldset>`;
}
function objectOptions(values,typeId){
  const rows=st.objects.filter(o=>!typeId||o.typeId===typeId),selected=new Set(values);
  return [...values.filter(id=>!rows.some(o=>o.id===id)).map(id=>`<option value="${esc(id)}" selected>${esc(T.selectedUnavailable)}</option>`),
    ...rows.map(o=>{const title=o.properties?.[st.typeTitles[o.typeId]];return `<option value="${esc(o.id)}" ${selected.has(o.id)?'selected':''}>${esc(typeof title==='string'||typeof title==='number'?title:o.id)} · ${esc(o.id)}</option>`;})].join('');
}
function logicInputs(c){
  const d=evaluationDefinition();if(!d)return note(T.noVersions);
  return d.inputs.map(p=>{
    const v=c.input.inputs[p.id],attrs=`data-id="${esc(c.id)}" data-slot="${esc(p.id)}"`;
    if(p.kind==='text')return field(p.name,`<textarea class="dx-input" rows="2" data-in="ueTextInput" ${attrs} maxlength="16000" data-focus="ue-text-${esc(c.id)}-${esc(p.id)}">${esc(v?.text||'')}</textarea>`);
    return `${field(p.name,`<select class="dx-input" data-in="ueObjectInput" ${attrs}>${option('',T.chooseObject,v?.objectId)}${objectOptions(v?.objectId?[v.objectId]:[],p.objectType.id)}</select>`)}${picker(p.objectType.id)}`;
  }).join('');
}
function studioInputs(c){
  const d=evaluationDefinition();if(!d)return note(T.noVersions);
  return `${field(T.prompt,`<textarea class="dx-input" rows="3" data-in="uePrompt" data-id="${esc(c.id)}" maxlength="16000" data-focus="ue-prompt-${esc(c.id)}">${esc(c.input.prompt)}</textarea>`)}
    ${(d.variables||[]).map(v=>field(v.name,`<select class="dx-input" multiple size="3" data-in="ueVariable" data-id="${esc(c.id)}" data-slot="${esc(v.name)}">${objectOptions(c.input.variables.find(x=>x.name===v.name)?.values||[])}</select>`)).join('')}
    ${d.variables?.length?picker():''}`;
}
function picker(typeId=''){
  return `<div class="dx-block">${!typeId?field(T.chooseType,`<select class="dx-input" data-in="ueObjectType">${option('',T.chooseType,st.picker.type)}${st.types.map(t=>option(t.id,t.displayName||t.id,st.picker.type)).join('')}</select>`):''}
    ${!typeId&&st.typeCursor?button('ueMoreTypes',T.moreTypes):''}${field(T.search,`<input class="dx-input" data-in="ueObjectSearch" data-focus="ue-object-search-${esc(typeId)}" maxlength="256" value="${esc(st.picker.q)}">`)}
    ${button('ueFind',T.find,`data-type="${esc(typeId)}" ${st.picker.loading?'disabled':''}`)}${st.picker.loading?spinner():''}
    ${st.picker.error?note(st.picker.error):!st.objects.length?note(T.noObjects):''}</div>`;
}
const usage=value=>value==null?T.unavailable:String(value);
function metrics(run){
  const m=run.metrics;
  return `<div class="dx-kpis">${[[m.passed,T.passed],[m.failed,T.failed],[m.errors,T.errors],[T.millis(m.durationMs),T.duration],[`${usage(m.inputTokens)} / ${usage(m.outputTokens)}`,T.tokens]].map(([v,label])=>`<div class="dx-kpi"><strong>${esc(v)}</strong><small>${esc(label)}</small></div>`).join('')}</div>`;
}
function results(run){
  if(!run)return note(T.noRuns);
  return `${note(T.runLabel(run))}${metrics(run)}${note(T.completed(run.metrics.completed,run.metrics.total))}
    ${run.cases.map(c=>`<details class="dx-evd"><summary>${state(c)} <strong>${esc(run.definition.cases.find(test=>test.id===c.caseId)?.name||c.caseId)}</strong> ${c.durationMs===null?'':esc(T.millis(c.durationMs))}</summary>
      ${c.error?note(T.reason[c.error]||T.unavailable):''}${c.output!==null?`<h4>${esc(T.output)}</h4>${pre(c.output)}`:''}
      <h4>${esc(T.expected)}</h4>${pre(run.definition.cases.find(test=>test.id===c.caseId)?.evaluator.expected||'')}
      ${note(`${T.tokens}: ${usage(c.inputTokens)} / ${usage(c.outputTokens)}`)}<details><summary>${esc(T.models)}</summary>${c.modelInvocations.length?c.modelInvocations.map(ref=>note(`${ref.id} · ${ref.version}`)).join(''):note(T.noModels)}</details></details>`).join('')}
    ${run.cases.some(c=>c.state==='pending')?button('ueResume',T.resume,st.busy||run.cases.some(c=>c.state==='running')?'disabled':'')+button('ueCancel',T.cancelPending,st.busy?'disabled':'')+note(T.onlyPending):''}`;
}
function history(){
  return st.history.length?`<ul class="dx-ul">${st.history.map(r=>`<li>${button('ueHistory',T.runLabel(r),`data-id="${esc(r.ref.id)}" ${st.busy?'disabled':''}`)} ${state(r)}</li>`).join('')}</ul>${st.runCursor?button('ueMoreRuns',T.moreRuns,st.busy?'disabled':''):''}`:note(T.noRuns);
}
function comparison(){
  return `<section class="dx-evs"><h2>${esc(T.compare)}</h2>${field(T.baseline,`<select class="dx-input" data-in="ueBaseline" ${st.busy?'disabled':''}>${option('',T.noBaseline,st.baselineId)}${st.history.filter(r=>r.ref.id!==st.run.ref.id).map(r=>option(r.ref.id,T.runLabel(r),st.baselineId)).join('')}</select>`)}${button('ueCompare',T.compareButton,st.busy||!st.baselineId?'disabled':'')}
    ${st.baseline?`<div class="dx-cmp">${note(T.runLabel(st.baseline))}${metrics(st.baseline)}${note(T.runLabel(st.run))}${metrics(st.run)}</div>`:''}</section>`;
}
