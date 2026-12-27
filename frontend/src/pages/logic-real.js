import {LOGIC as L} from '../core/logic-strings.js';
import {esc} from '../core/utils.js';
import {render} from '../shell/render.js';
import {spinner,skeleton} from '../shell/skeletons.js';
import {dxi,badge,head,empty} from './dx-kit.js';
import {logicState as st,logicId,ensureLogicContext,loadLogic,loadLogicPickers,loadLogicObjects,definitionOf,dirtyLogic,runDefinition} from '../services/logic-real.js';
import {option,label,inputControls,blockControls,outputControls} from './logic-real-controls.js';
import {evaluationView,evaluationTabs,evaluationsPage} from './evaluations-real.js';
window.addEventListener('datacube-session-expired',()=>queueMicrotask(render));

export function realLogicPage(id) {
  ensureLogicContext();
  if(st.status==='idle')void loadLogic(id).then(render);
  if(st.status==='loading')return `<div class="dx-page">${skeleton(L.loading)}</div>`;
  if(st.status==='error')return `<div class="dx-page">${head(L.title,{icon:'flow',sub:L.intro})}${errorBanner(st.error)}<div><button class="btn" data-a="dxLogicRealRefresh">${esc(L.retry)}</button></div></div>`;
  if(!id)return landing();
  if(!evaluationView()&&st.pickerStatus==='idle')void loadLogicPickers().then(render);
  return editor();
}
const errorBanner = message => message?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(message)}</span></div>`:'';
const note = text => `<p class="dx-mute">${esc(text)}</p>`;
const refreshButton = () => `<button class="btn" data-a="dxLogicRealRefresh">${esc(L.refresh)}</button>`;
function landing() {
  return `<div class="dx-page">${head(L.title,{icon:'flow',sub:L.intro})}<section class="dx-hero"><div><h2>${esc(L.functions)}</h2>${note(L.privacy)}<button class="btn primary" data-a="dxLogicRealNew">${dxi('plus')}${esc(L.createFunction)}</button>${refreshButton()}</div></section>${st.items.length?`<div class="dx-table" style="--cols:minmax(220px,2fr) 150px 150px"><div class="dx-tr h"><span>${esc(L.name)}</span><span>${esc(L.updated)}</span><span></span></div>${st.items.map(f=>`<div class="dx-tr"><a href="#/aip-logic?fn=${encodeURIComponent(logicId(f))}"><strong>${esc(f.definition.name)}</strong></a><span>${esc(f.updatedAt)}</span><a class="btn dx-sm" href="#/aip-logic?fn=${encodeURIComponent(logicId(f))}">${esc(L.open)}</a></div>`).join('')}</div>`:empty(L.noFunctions,L.blankHint)}</div>`;
}
const fieldset = content => `<fieldset style="border:0;padding:0;margin:0;min-width:0" ${st.busy?'disabled':''}>${content}</fieldset>`;
function editor() {
  if(!st.current)return `<div class="dx-page">${empty(L.unavailable,L.unavailableHint,refreshButton())}</div>`;
  const d=definitionOf(),dirty=dirtyLogic(),disabled=st.busy?'disabled':'';
  return `<div class="dx-lg"><header class="dx-edh"><a class="dx-tile" href="#/aip-logic" aria-label="${esc(L.functions)}">${dxi('flow')}</a><div class="dx-bc"><small>${esc(L.title)}</small><strong>${esc(d.name)}</strong></div>${badge(L.draftRevision(st.current.revision),'warn')}<span class="grow"></span><span class="dx-mute" data-logic-dirty>${esc(dirty?L.unsaved:L.saved)}</span><button class="btn" data-a="dxLogicRealSave" ${disabled}>${esc(L.saveDraft)}</button><button class="btn primary" data-a="dxLogicRealPublish" ${disabled} ${dirty?'disabled':''}>${esc(L.publish)}</button></header>
    ${errorBanner(st.error)}${st.error?`<button class="btn" data-a="dxLogicRealRefresh" title="${esc(L.reloadHint)}">${esc(L.reloadDraft)}</button>`:''}${st.busy?`<p role="status">${spinner()} ${esc(st.busy)}</p>`:''}
    ${evaluationTabs('logic',logicId(st.current),dirty)}${evaluationView()?evaluationsPage('logic',logicId(st.current),d.name):`<div class="dx-lgb"><section class="dx-lgc"><h3>${esc(L.inputsBlocks)}</h3>${fieldset(canvas(d))}</section>
    <section class="dx-lgd"><h3>${esc(L.debugger)}</h3>${debuggerPane()}</section><aside class="dx-lgr"><h3>${esc(L.run)}</h3>${fieldset(runPane())}</aside></div>`}</div>`;
}
function canvas(d) {
  const pickers=st.pickerStatus==='loading'?`<p role="status">${spinner()} ${esc(L.resourcesLoading)}</p>`:st.pickerStatus==='error'?`${errorBanner(st.pickerError)}<button class="btn" data-a="dxLogicRealPickers">${esc(L.refreshResources)}</button>`:'';
  return `${pickers}${label(L.name,`<input class="dx-input" maxlength="200" data-in="dxLogicRealName" data-key="name" value="${esc(d.name)}">`)}${label(L.description,`<textarea class="dx-input" rows="2" maxlength="4000" data-in="dxLogicRealName" data-key="description">${esc(d.description||'')}</textarea>`)}
    <div class="dx-block"><h4>${esc(L.inputs)} <span class="grow"></span><button class="btn dx-sm" data-a="dxLogicRealInput" ${d.inputs.length>=16?'disabled':''}>${dxi('plus')}${esc(L.addInput)}</button></h4>${d.inputs.length?d.inputs.map(inputControls).join(''):note(L.noInputs)}</div>
    <div class="dx-addrow"><span class="dx-mute">${esc(L.addBlock)}</span>${Object.entries(L.blockNames).map(([k,l])=>`<button class="btn dx-sm" data-a="dxLogicRealBlock" data-kind="${k}" ${d.blocks.length>=12||k==='llm'&&d.blocks.filter(b=>b.kind==='llm').length>=3?'disabled':''}>${esc(l)}</button>`).join('')}${L.unavailableBlocks.map(l=>`<button class="btn dx-sm" disabled title="${esc(L.notAvailable)}">${esc(l)}</button>`).join('')}</div>
    ${d.blocks.map((b,i)=>`<div class="dx-block"><h4>${esc(b.kind)} <small>${esc(b.id)}</small><span class="grow"></span><button class="icon-btn" data-a="dxLogicRealBlockRemove" data-index="${i}" aria-label="${esc(L.removeBlock)}">${dxi('trash')}</button></h4>${label(L.label,`<input class="dx-input" maxlength="200" data-in="dxLogicRealBlockField" data-index="${i}" data-key="name" value="${esc(b.name||'')}">`)}${blockControls(b,i)}</div>`).join('')}${outputControls()}`;
}
function objectInput(input) {
  const typeId=input.objectType?.id;if(!typeId)return note(L.inputTypeHint);
  if(st.pickerStatus==='loading')return `<p role="status">${spinner()} ${esc(L.resourcesLoading)}</p>`;
  let page=st.pickers.objects[typeId];
  if(!page&&st.pickerStatus==='error')return note(L.refreshInputHint);
  if(!page){void loadLogicObjects(typeId).then(render);page=st.pickers.objects[typeId];}
  if(page.status==='loading')return `<p role="status">${spinner()} ${esc(L.loadingInput(input.name))}</p>`;
  if(page.status==='error')return `${errorBanner(page.error)}<button class="btn" data-a="dxLogicRealObjects" data-type="${esc(typeId)}">${esc(L.refreshObjects)}</button>`;
  const type=st.pickers.types.find(x=>x.id===typeId);
  return label(L.inputLabel(input.name,input.required),`<select class="dx-input" data-in="dxLogicRealRunInput" data-id="${esc(input.id)}">${option('',L.selectObject,st.values[input.id]||'')}${page.items.map(o=>option(o.id,L.namedId(o.properties[type?.titleProperty]||o.properties[input.select[0]]||L.object,o.id),st.values[input.id])).join('')}</select>`)+(page.items.length?'':note(L.noObjects));
}
function runPane() {
  const d=runDefinition(),dirty=dirtyLogic();
  return `${label(L.runDefinition,`<select class="dx-input" data-in="dxLogicRealVersion">${option('',L.savedDraft,st.version)}${st.versions.map(v=>option('v'+v.version,L.publishedVersion(v.version),st.version)).join('')}</select>`)}
    ${st.version?note(L.fixedVersion(st.version)):''}${note(L.browserWaitHint)}
    ${(d?.inputs||[]).map(i=>i.kind==='object'?objectInput(i):label(L.inputLabel(i.name,i.required),`<textarea class="dx-input" rows="2" maxlength="32768" data-in="dxLogicRealRunInput" data-id="${esc(i.id)}">${esc(st.values[i.id]||'')}</textarea>`)).join('')}
    <p class="dx-mute" data-logic-save-hint ${dirty?'':'hidden'}>${esc(L.saveHint)}</p><button class="btn primary" data-a="dxLogicRealRun" ${dirty?'disabled':''}>${dxi('play')}${esc(L.runLabel(st.version))}</button>
    <h4>${esc(L.privateHistory)}</h4>${st.runs.length?`<ul class="dx-ul">${st.runs.map(r=>`<li><button class="dx-link" data-a="dxLogicRealHistory" data-run="${esc(logicId(r))}">${esc(L.history(r.createdAt,r.state,r.version))}</button></li>`).join('')}</ul>`:note(L.noRuns)}`;
}
const usage = value => value==null?L.unavailableUsage:String(value);
const pre = value => `<pre class="dx-code-block">${esc(value)}</pre>`;
function debuggerPane() {
  const run=st.run;if(!run)return `<div class="dx-empty">${note(L.debuggerHint)}</div>`;
  const debug=run.debug;
  return `<div class="dx-dbg"><p>${badge(run.state,run.state==='succeeded'?'ok':'warn')} · ${esc(L.duration(debug.durationMs))}</p>${note(L.runMeta(run.ref.id,run.function.version,run.createdAt))}${run.error?errorBanner(run.error):''}${note(L.usage(usage(debug.inputTokens),usage(debug.outputTokens)))}
    ${debug.blocks.map(b=>`<details open><summary>${esc(L.traceMeta(b.id,b.kind,b.state,b.durationMs))}</summary>
      ${b.input!==undefined?`<h5>${esc(L.traceInput)}</h5>${pre(b.input)}`:''}${b.output!==undefined?`<h5>${esc(b.kind==='action-proposal'?L.stagedPreview:L.traceOutput)}</h5>${pre(b.output)}`:''}
      ${b.modelInvocation?note(L.invocation(b.modelInvocation.id,b.modelInvocation.version))+note(L.usage(usage(b.inputTokens),usage(b.outputTokens))):''}
      ${b.kind==='action-proposal'&&b.state==='succeeded'&&run.state==='succeeded'&&run.proposalReady?proposalControl(b):''}</details>`).join('')}
    <details open><summary>${esc(L.functionOutput)}</summary>${run.output===null?note(L.noOutput):pre(run.output)}</details>
    ${run.proposal?proposalLink(run.proposal):''}</div>`;
}
const proposalLink = proposal => `<a class="btn" href="#/actions?p=${encodeURIComponent(proposal.id)}">${esc(L.reviewProposal)}</a>`;
function proposalControl(block) {
  const proposal=st.proposals[block.id];
  return proposal?proposalLink(proposal):`<button class="btn dx-sm" data-a="dxLogicRealProposal" data-block="${esc(block.id)}" ${st.busy?'disabled':''}>${esc(L.createProposal)}</button>`;
}
