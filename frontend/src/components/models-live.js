import {personLabel,peopleOptions} from '../services/people.js';
import {sessionInfo} from '../core/session-info.js';
import {esc,mi,dialogShell,floatMenu} from './ml-kit.js';
import {listPage} from '../pages/models-list.js';
import {skeleton} from '../shell/skeletons.js';
import {modelsText as t} from './models-strings.js';
import '../styles/pages/aiml-models.css';
import {phrase, intlLocale} from '../core/i18n.js';
const button=(label,action='',extra='')=>`<button type="button" class="btn" ${action?`data-models-a="${action}"`:'disabled'} ${extra}>${esc(label)}</button>`;
const table=(heads,body,cls='')=>`<div class="amd-table${cls?' '+cls:''}" tabindex="0"><table><thead><tr>${heads.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
const stamp=value=>new Date(value).toLocaleString(intlLocale());
const link=(s,p={})=>'#/models?'+new URLSearchParams({...(s.id?{id:s.id}:{}),...p});
// Lineage and Traces belong to a version: on the model page they open the newest registered version.
function tabTarget(s,v,panel){
 const target=v?.state==='registered'?v:[...s.detail.versions].filter(x=>x.state==='registered').sort((a,b)=>b.number-a.number)[0];
 if(!target)return button(t[panel],'',`title="${esc(t.noRegisteredVersion)}"`);
 return `<a role="tab" aria-selected="${!!v&&s.panel===panel}" href="${link(s,{version:String(target.number),panel})}">${esc(t[panel])}</a>`;
}
/** Activity log: actual server events (author and date recorded), no fixed text in place of given. */
function eventLabel(e){
 const key=e.kind==='deployment_job'?(e.detail.jobId?'ev_deployment_job':'ev_deployment_job_off'):e.kind==='serving_changed'?(e.detail.enabled?'ev_serving_changed':'ev_serving_off'):'ev_'+e.kind;
 return t[key]||e.kind;
}
function eventDetail(e){
 const bits=[];
 if(e.version!==null)bits.push(t.version+' '+e.version);
 if(e.detail.alias)bits.push(e.detail.alias);
 if(e.kind==='owner_changed')bits.push(personLabel(e.detail.fromOwner)+' → '+personLabel(e.detail.toOwner));
 return bits.map(esc).join(' · ');
}
function activityCard(s,m,v){
 const run=e=>e.detail.jobId&&e.detail.runId?` <a href="#/jobs-and-pipelines?id=${encodeURIComponent(e.detail.jobId)}&amp;run=${encodeURIComponent(e.detail.runId)}">${esc(t.openRunShort)}</a>`:'';
 const rows=(s.activity||[]).map(e=>`<tr><td>${esc(stamp(e.occurredAt))}</td><td>${esc(eventLabel(e))}${run(e)}</td><td>${eventDetail(e)}</td><td>${esc(t.by)} ${esc(personLabel(e.actor))}</td></tr>`).join('');
 const body=s.activityError?`<p role="alert">${esc(t.activityError)}</p>`:rows?table([t.when,t.event,t.detailColumn,t.who],rows):`<p>${esc(t.noEvents)}</p>`;
 return `<section class="amd-card"><h4>${t.activity}</h4>${body}</section>`;
}
function detail(s){
 const m=s.detail?.model,v=s.version;if(!m)return skeleton(t.loading);
 const tab=s.panel||'overview',isVersion=!!v,editable=m.canEdit&&!s.busy&&!s.pending;
 const tabs=isVersion?['overview','artifacts']:['overview','details','permissions'];
 const title=m.name+(v?' '+t.version+' '+v.number:'');
 const versions=table([t.status,t.version,t.tags,t.aliases,t.deploymentStatus,t.activeEndpoints,t.comment],s.detail.versions.map(v=>`<tr><td>${esc(v.state==='registered'?t.registered:t.sourceUnavailable)}</td><td><a href="${link(s,{version:String(v.number)})}">${esc(t.version)} ${v.number}</a></td><td>${v.tags.map(tag=>`<span class="amd-tag">${esc(tag.key)}${tag.value?': '+esc(tag.value):''}</span>`).join(' ')} ${button(t.addTags,editable&&v.state==='registered'?'versionTags':'',`data-version="${v.number}"`)}</td><td>${m.aliases.filter(a=>a.version===v.number).map(a=>`<span class="amd-tag">${esc(a.name)}</span>`).join('')}</td><td>—</td><td>${v.servingEnabled?esc(t.servingReady):'—'}</td><td>${esc(v.description)}</td></tr>`).join('')||`<tr><td colspan="7" class="amd-empty">${t.empty}</td></tr>`,'amd-wrap');
 const summary=`<section class="amd-description"><h4>${t.description} ${!isVersion?button(t.update,editable?'edit':''):button(t.versionDescription,editable&&v.state==='registered'?'versionDescription':'')}</h4><p>${esc((v||m).description||t.noDescription)}</p></section>`;
 const columns=v?.signature?.[s.signature||'inputs']?.columns||[];
 const signature=`<section class="amd-card"><h4>${t.signature}</h4><nav class="amd-tabs" role="tablist" aria-label="${t.signature}">${['inputs','outputs'].map(k=>button(t[k],'signature',`role="tab" aria-selected="${s.signature===k}" data-value="${k}"`)).join('')}</nav><p>${esc(v?.signature?t.declared:t.noSignature)}</p>${v?.signature?table([t.columnName,t.columnType],columns.map(c=>`<tr><td>${esc(c.name)}</td><td>${esc(phrase(c.type))}</td></tr>`).join('')):''}</section>`;
 let body=summary+(isVersion?signature:`<section class="amd-card"><h4>${t.versions} <span class="spacer"></span>${button(t.register,editable?'registerVersion':'',`id="model-register-open" title="${esc(t.fromExperiments)}"`)}</h4>${versions}${s.detail.nextVersionsCursor?button(t.next,'versionsNext'):''}</section>`)+activityCard(s,m,v);
 if(tab==='details')body=`<h4>${t.details}</h4><dl><dt>${t.name}</dt><dd>${esc(m.name)}</dd><dt>${t.fullName}</dt><dd>${esc(m.location+'.'+m.name)}</dd><dt>${t.owner}</dt><dd>${esc(personLabel(m.ownerSubjectId))}</dd></dl>`;
 if(tab==='permissions')body=`<h4>${t.permissions}</h4><p>${t.namespaceHint}</p><p>${esc(m.location)}</p><button type="button" class="btn" data-models-a="share">${t.share}</button> <a class="btn" href="#/catalog?schema=${encodeURIComponent(m.location)}">${t.catalog}</a>`;
 if(tab==='artifacts'&&v)body=`<h4>${t.artifacts}</h4><dl><dt>${t.source}</dt><dd>${esc(v.source?v.source.id+' · '+v.source.version:t.sourceUnavailable)}</dd><dt>${t.artifact}</dt><dd>${esc(v.artifact?v.artifact.id+' · '+v.artifact.version:t.sourceUnavailable)}</dd><dt>${t.digest}</dt><dd>${esc(v.digest||'—')}</dd></dl>`;
 if(tab==='lineage'&&v)body=`<section class="amd-card"><h4>${esc(t.lineage)}</h4><p>${esc(t.lineageHint)}</p>${v.lineage?`<p><a href="#/experiments?${new URLSearchParams({id:v.lineage.experimentId})}">${esc(t.openExperiment)}</a> · <a href="#/experiments?${new URLSearchParams({id:v.lineage.experimentId,run:v.lineage.runId})}">${esc(t.openRun)}</a></p>`:`<p>${esc(t.noLineage)}</p>`}<dl><dt>${t.source}</dt><dd>${esc(v.source?v.source.id+' · '+v.source.version:t.sourceUnavailable)}</dd><dt>${t.artifact}</dt><dd>${esc(v.artifact?v.artifact.id+' · '+v.artifact.version:t.sourceUnavailable)}</dd></dl></section>`;
 if(tab==='traces'&&v){
  const entries=(s.traces||[]).map(trace=>`<details class="amd-card"><summary>${esc(trace.id)} · ${esc(stamp(trace.startedAt))} · ${trace.durationMicros} µs</summary><p>${esc(t.traceRows)} ${trace.rowCount}</p>${table([t.traceSpan,t.traceOffset,t.traceDuration],trace.spans.map(span=>`<tr><td>${esc(t[span.name]||span.name)}</td><td>${span.offsetMicros} µs</td><td>${span.durationMicros} µs</td></tr>`).join(''))}</details>`).join('');
  body=v.state==='registered'?`<section class="amd-card"><h4>${esc(t.traces)}</h4><div class="amd-trace-form"><label for="model-trace-id">${esc(t.traceId)}</label><input id="model-trace-id" class="gwk-input" data-models-in="traceId" value="${esc(s.traceId||'')}" maxlength="128"> ${button(t.traceSearch,'traceSearch')}</div>${s.traceError?`<p role="alert">${esc(s.traceError)}</p>`:entries||`<p>${esc(t.noTraces)}</p>`}</section>`:`<p>${esc(t.sourceUnavailable)}</p>`;
 }
 const aliases=m.aliases.filter(a=>!v||a.version===v.number);
 const job=s.detail.deploymentJob,run=v?.deploymentRun;
 const deployment=run?`<p><a href="#/jobs-and-pipelines?id=${encodeURIComponent(run.jobId)}&amp;run=${encodeURIComponent(run.runId)}">${esc(t.deploymentRun)}</a> · ${esc(phrase(run.state))}</p>`:!isVersion&&job?`<p><a href="#/jobs-and-pipelines?id=${encodeURIComponent(job.id)}">${esc(job.name)}</a></p>`:`<p>${t.noExecution}</p>`;
 const serving=v?.serving;
 const activeVersions=isVersion?[]:s.detail.versions.filter(version=>version.servingEnabled);
 const activeEndpoint=activeVersions.length?`<ul>${activeVersions.map(version=>`<li><a href="${link(s,{version:String(version.number)})}">${esc(t.version)} ${version.number}</a></li>`).join('')}</ul>`:serving?.enabled?`<p>${esc(t.servingReady)}</p>${button(t.predict,'predict')}`:`<p>${esc(serving?.endpoint?t.servingStopped:t.noEndpoints)}</p>`;
 const canServe=editable&&(v?serving?.supported:s.detail.versions.some(version=>version.state==='registered'));
 const tagList=isVersion?(v.tags||[]):m.tags;
 const about=`<h4>${isVersion?t.aboutVersion:t.about}</h4><dl><dt>${t.owner}</dt><dd>${esc(personLabel(m.ownerSubjectId))} ${button(t.changeOwner,editable&&s.detail.canChangeOwner?'changeOwner':'',editable&&s.detail.canChangeOwner?'':`title="${esc(t.ownerOnly)}"`)}</dd><dt>${t.createdBy}</dt><dd>${esc(personLabel((v||m).createdBy))}</dd><dt>${t.createdAt}</dt><dd>${esc(stamp((v||m).createdAt))}</dd>${v?`<dt>${t.status}</dt><dd>${esc(v.state==='registered'?t.registered:t.sourceUnavailable)}</dd>`:''}</dl><h4>${t.activeEndpoints}</h4>${activeEndpoint}<h4>${t.aliases}</h4>${aliases.map(a=>`<p><span class="amd-tag">${esc(a.name)}</span> · ${t.version} ${a.version} ${button(t.remove,editable?'aliasRemove':'',`data-name="${esc(a.name)}"`)}</p>`).join('')||`<p>${t.noAlias}</p>`}${v?button(t.alias,editable&&v.state==='registered'?'alias':''):''}<h4>${t.tags}</h4>${tagList.map(tag=>`<p><span class="amd-tag">${esc(tag.key)}: ${esc(tag.value)}</span></p>`).join('')||`<p>${t.noTags}</p>`}${isVersion?button(tagList.length?t.update:t.addTags,editable&&v.state==='registered'?'versionTags':'',`data-version="${v.number}"`):button(tagList.length?t.update:t.addTags,editable?'edit':'')}<h4>${t.deployment}</h4>${deployment}${button(t.connect,!isVersion&&editable&&s.detail.canConfigureDeployment?'deploymentJob':'')}`;
 return `<section class="amd"><aside class="amd-catalog"><h3>${phrase`Catalog`}</h3><div class="amd-cat-controls">${button(t.refresh,'refresh')}</div><p>${esc(m.location)}</p><nav aria-label="${phrase`Catalog models`}"><a href="${link(s,{id:m.ref.id})}" aria-current="page">${mi('dModel')}${esc(m.name)}</a></nav></aside><div class="amd-main"><nav class="amd-crumb"><a href="${link({...s,id:''})}">${t.back}</a> › ${esc(m.location)} ${v?`› <a href="${link(s)}">${esc(m.name)}</a>`:''}</nav><header class="amd-head"><h2>${mi('dModel')}${esc(title)}</h2><span class="spacer"></span>${button(t.actions,editable?'actions':'')}${button(t.share,'share')}${button(serving?.enabled?t.stopServing:t.serve,canServe?'serveVersion':'')}</header><nav class="amd-tabs" role="tablist" aria-label="${phrase`Model details`}">${tabs.map(k=>`<a role="tab" aria-selected="${tab===k}" href="${link(s,{...(v?{version:String(v.number)}:{}),panel:k})}">${t[k]}</a>`).join('')}<a role="tab" aria-selected="false" href="#/catalog?${new URLSearchParams({schema:m.location,tab:'Policies'})}" title="${esc(t.policiesHint)}">${t.policies}</a>${tabTarget(s,v,'lineage')}${tabTarget(s,v,'traces')}</nav><div class="amd-layout"><div>${body}</div><aside class="amd-about">${about}</aside></div></div></section>`;
}
function dialog(s){
 const d=s.dialog;if(!d)return '';const frozen=s.busy||!!s.pending;
 const input=(key,label,value,area=false)=>`<label class="mlk-label" for="model-${key}">${label}</label>${area?`<textarea id="model-${key}" class="gwk-input" aria-label="${label}" data-models-in="${key}" ${frozen?'disabled':''}>${esc(value)}</textarea>`:`<input id="model-${key}" class="gwk-input" aria-label="${label}" data-models-in="${key}" value="${esc(value)}" ${frozen?'disabled':''}>`}`;
 let body=d.kind==='create'||d.kind==='rename'?input('name',t.name,d.name)+(d.kind==='create'?`<p>${t.modelNameHint}</p>`:''):d.kind==='versionTags'?input('tags',t.tags,d.tags,true)+`<p>${t.tagsHint}</p>`:d.kind==='versionDescription'?input('description',t.description,d.description,true):d.kind==='changeOwner'?`<label class="mlk-label" for="model-owner">${t.owner}</label><select id="model-owner" class="gwk-input" aria-label="${t.owner}" data-models-in="ownerSubjectId" ${frozen?'disabled':''}>${[...peopleOptions(),...(peopleOptions().some(p=>p.id===d.ownerSubjectId)?[]:[{id:d.ownerSubjectId,label:personLabel(d.ownerSubjectId)}])].map(p=>`<option value="${esc(p.id)}" ${p.id===d.ownerSubjectId?'selected':''}>${esc(p.label)}</option>`).join('')}</select><p>${t.ownerHint}</p>`:d.kind==='edit'?input('description',t.description,d.description,true)+input('tags',t.tags,d.tags,true)+`<p>${t.tagsHint}</p>`:d.kind==='alias'?input('name',t.name,d.name)+`<p>${t.aliasHint}</p>`:`<p>${t.trashHint}</p>`;
 if(d.kind==='registerVersion'){
  const pick=(key,label,items,value,none,placeholder)=>`<label class="mlk-label" for="model-${key}">${esc(label)}</label><select class="gwk-input" id="model-${key}" data-models-in="${key}" ${frozen||d.loading===key||!items.length?'disabled':''}><option value="" ${value?'':'selected'} disabled>${esc(d.loading===key?t.loading:items.length?placeholder:none)}</option>${items.map(x=>`<option value="${esc(x.id)}" ${x.id===value?'selected':''}>${esc(x.label)}</option>`).join('')}</select>`;
  const search=(key,label,value)=>`<label class="mlk-label" for="model-${key}">${esc(label)}</label><input id="model-${key}" class="gwk-input" type="search" data-models-in="${key}" value="${esc(value)}" maxlength="128" ${frozen?'disabled':''}>`;
  const more=(kind,next)=>next?button(t.loadMore,d.loading||frozen?'':'registerMore',`data-value="${kind}"`):'';
  body=`<p>${esc(t.registerHint)}</p>${search('experimentQuery',t.searchExperiments,d.experimentQuery)}${pick('experiment',t.experiment,d.experiments,d.experiment,t.noExperiments,t.chooseExperiment)}${more('experiment',d.experimentNext)}${d.experiment?search('runQuery',t.searchRuns,d.runQuery)+pick('run',t.run,d.runs,d.run,t.noRuns,t.chooseRun)+more('run',d.runNext):''}${d.run?pick('artifact',t.artifact,d.artifacts,d.artifact,t.noArtifacts,t.chooseArtifact):''}`;
 }
 if(d.kind==='deploymentJob'){
  const choices=d.jobs.map(job=>`<option value="${esc(job.id)}" ${d.jobId===job.id?'selected':''}>${esc(job.name)}</option>`).join('');
  body=`<p>${esc(t.deploymentHint)}</p><label class="mlk-label" for="model-deployment-job">${esc(t.deployment)}</label><select class="gwk-input" id="model-deployment-job" data-models-in="jobId" ${frozen||d.loading?'disabled':''}><option value="" disabled ${d.jobId===undefined?'selected':''}>${esc(d.loading?t.loading:t.chooseDeploymentJob)}</option><option value="" ${d.jobId===''?'selected':''}>${esc(t.noDeploymentJob)}</option>${choices}</select>`;
 }
 if(d.kind==='serveVersion'){
  const choices=d.versions.map(v=>`<option value="${v.number}" ${String(v.number)===d.version?'selected':''}>${esc(t.version)} ${v.number}</option>`).join('');
  body=`<p>${esc(d.enabled?t.serveHint:t.stopServingHint)}</p><label class="mlk-label" for="model-serving-version">${esc(t.version)}</label><select class="gwk-input" id="model-serving-version" data-models-in="version" ${frozen?'disabled':''}>${choices}</select>`;
 }
 if(d.kind==='importPortable')body=`<p>${esc(t.portableHint)}</p>${input('portable',t.portableInput,d.portable,true)}`;
 if(d.kind==='predict'){
  body=d.loading?`<p>${esc(t.loading)}</p>`:d.endpoint?`<p>${esc(t.predictionFeatures)} ${esc(d.endpoint.features.join(', '))}</p>${input('instances',t.predictionInput,d.instances,true)}${d.result?`<pre>${esc(JSON.stringify(d.result.predictions))}</pre>${d.result.traceId?`<a href="${link(s,{version:String(s.version.number),panel:'traces',trace:d.result.traceId})}">${esc(t.traces)}</a>`:''}`:''}`:'';
 }
 if(s.error)body+=`<p class="mlk-error" role="alert">${esc(s.error)}</p>`;
 return dialogShell({title:d.kind==='serveVersion'&&!d.enabled?t.stopServing:t[d.kind]||t.update,cls:'exl-small',close:'close',body,foot:`${button(t.cancel,frozen?'':'close')}${button(s.busy?t.saving:s.pending?t.retry:d.kind==='create'?t.createButton:d.kind==='predict'?t.predict:d.kind==='registerVersion'?t.registerButton:d.kind==='trash'?t.trash:t.save,'submit',s.busy||d.loading||(d.kind==='deploymentJob'&&d.jobId===undefined)||(d.kind==='registerVersion'&&!d.artifact)||(d.kind==='predict'&&d.endpoint?.state!=='ready')?'disabled':'')}`}).replaceAll('data-a="close"','data-models-a="close"');
}
export const LIST_ACTIONS=new Set(['mrNew','mrRetry','mrClear','mrPage','mrRestore','mrToggle','mrMenu','mrPickSort','mrMenuClose','mrFilters','mrPickDomain','mrPickView','mrColMenu','mrColToggle','mrPeek','mrPeekClose','mrFav','mrPillsNext','mrFeedback','mrManage']);
export const LIST_INPUTS=new Set(['mrFilter','mrMenuQuery','mrOwnerQuery','mrDomainQuery']);
export function renderModelsLive(s){
 let html;
 if(s.id)html=s.status==='loading'?skeleton(t.loading):s.status==='error'?`<section class="amd"><p role="alert">${esc(s.error)}</p>${button(t.retry,'refresh')}</section>`:detail(s);
 else {
  const items=s.items.map(m=>({...m,id:m.ref.id,owner:personLabel(m.ownerSubjectId),createdBy:personLabel(m.createdBy)}));
  const favs=Object.fromEntries([...s.favs].map(id=>[id,true]));
  html=listPage({...s,liveModels:true,status:s.status,items,visibleItems:items,favs,page:s.page,pages:s.nextCursor?s.page+1:s.page,listHref:'#/models'});
  // DAT-248 (MLX-08, MLX-09, MLX-10): every control of the list goes to the server; none stays as a drawing.
  html=html.replace(/data-a="([^"]+)"/g,(_,a)=>LIST_ACTIONS.has(a)?`data-models-a="${a}"`:'disabled').replace(/data-in="([^"]+)"/g,(_,a)=>a==='mrQuery'?'data-models-in="query"':LIST_INPUTS.has(a)?`data-models-in="${a}"`:'disabled');
 }
 const notice=!s.dialog&&s.error&&s.status!=='error'?`<p class="mlk-error" role="alert">${esc(s.error)}</p>${s.pending?button(t.retry,'submit'):''}`:'';
 return `<div data-models-live>${html}${notice}${s.actionMenu?floatMenu({label:t.actions,pos:s.actionMenu,close:'actionsClose',items:`${button(t.importPortable,'importPortable')}${button(t.rename,'rename')}${button(t.trash,'trash')}`}).replaceAll('data-a=','data-models-a='):''}${dialog(s)}</div>`;
}
