import {loadError} from './gw-kit.js';
import {personLabel} from '../services/people.js';
import {esc,mi,mraw,dialogShell,pager} from './ml-kit.js';
import {listPage,createPage,listDialog} from '../pages/experiments-list.js';
import {skeleton} from '../shell/skeletons.js';
import {experimentDemoText as t} from './aiml-experiments-strings.js';
import {trackingText as tx} from './tracking-strings.js';
import '../styles/pages/aiml-experiments.css';
import '../styles/pages/aiml-demo.css';
import '../styles/pages/aiml-assets.css';
import {phrase, intlLocale,t as tr} from '../core/i18n.js';
const colors=['var(--primary)','var(--text-3)','var(--red)','var(--green)'];
const btn=(label,action='',extra='')=>`<button type="button" class="btn" ${action?`data-tracking-a="${action}"`:'disabled'} ${extra}>${esc(label)}</button>`;
export const experimentHref=(s,p={})=>'#/experiments?'+new URLSearchParams({...(s.id?{id:s.id}:{}),...p});
const link=(s,label,p={})=>`<a href="${esc(experimentHref(s,p))}">${esc(label)}</a>`;
const stamp=value=>value?new Date(value).toLocaleString(intlLocale()):'—';
const duration=r=>r.endedAt?((Date.parse(r.endedAt)-Date.parse(r.startedAt))/1000).toLocaleString(intlLocale())+'s':'—';
const section=(label,body)=>`<section class="aex-section"><h3>${esc(label)}</h3>${body}</section>`;
const field=(label,value)=>`<dt>${esc(label)}</dt><dd>${value}</dd>`;
const table=(headers,rows,label)=>`<div class="aex-scroll" tabindex="0" aria-label="${esc(label)}"><table><thead><tr>${headers.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map((v,i)=>`<${i?'td':'th scope="row"'}>${v}</${i?'td':'th'}>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const empty=label=>`<div class="aex-empty"><span aria-hidden="true">${mi('mlType')}</span><h3>${esc(label)}</h3></div>`;
const tabs=(s,items,current,params={})=>`<nav class="aex-tabs" role="tablist">${items.map(([key,label,disabled])=>disabled?btn(label,'','role="tab"'): `<a role="tab" aria-selected="${current===key}" href="${esc(experimentHref(s,{...params,panel:key}))}">${esc(label)}</a>`).join('')}</nav>`;
const modelHref=ref=>'#/models?'+new URLSearchParams({id:ref.id,version:ref.version.replace(/^v/,'')});
function runList(s){
 const chosen=s.compareIds.length,rows=s.runs,tools=chosen?`${btn(t.rename)}${btn(t.delete)}${btn(t.compare,'compare',chosen<2?'disabled':'')}${btn(t.clearSelection,'clearSelection')}`:`<div class="aex-toggle" role="radiogroup" aria-label="${t.tableView}">${[t.tableView,t.chartView,t.comparisonView].map((label,i)=>btn(label,'',`role="radio" aria-checked="${i===0}"`)).join('')}</div><input class="aex-run-search" aria-label="${t.searchLabel}" placeholder="${esc(t.search)}" data-tracking-in="runQuery" data-focus="tracking-run-query" value="${esc(s.runQuery)}">${btn(t.allTime)}${btn(t.active)}${btn(t.datasets)}<span class="spacer"></span>${btn(tx.refresh,'refresh')}${btn(t.newRun,'',`title="${tx.producer}"`)}`;
 const body=rows.map((r,index)=>`<tr><td><input type="checkbox" data-tracking-in="selectRun" data-id="${esc(r.ref.id)}" aria-label="${esc(t.selectRun+' '+r.name)}" ${s.compareIds.includes(r.ref.id)?'checked':''}></td><td><i class="aex-dot" style="--run-color:${colors[index%4]}"></i>${link(s,r.name,{run:r.ref.id})}</td><td><span title="${esc(tx.reported+': '+r.state)}">${r.state==='FINISHED'?'✓':'•'}</span> ${esc(stamp(r.startedAt))}</td><td>—</td><td>${esc(duration(r))}</td><td>${r.execution?`<a href="#/runs?id=${encodeURIComponent(r.execution.ref.id)}">${esc(phrase(r.execution.state))}</a>`:'—'}</td><td>—</td></tr>`).join('');
 return `<div class="aex-tools">${tools}</div><div class="aex-tools aex-tools-secondary">${btn(t.sort)}${btn(t.columns)}${btn(t.group)}</div><div class="aex-scroll aex-runs" tabindex="0"><table aria-label="${t.runs}"><thead><tr><th><input type="checkbox" aria-label="${t.select}" data-tracking-in="selectAll" ${rows.length&&rows.every(r=>s.compareIds.includes(r.ref.id))?'checked':''} ${rows.length?'':'disabled'}></th>${[t.runName,t.created,t.dataset,t.duration,t.source,t.models].map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>${!rows.length?empty(s.runQuery?t.noMatches:t.noRuns):''}<footer class="aex-count">${rows.length} ${t.matching}${s.nextRunCursor?btn(tx.more,'runsMore'):''}</footer>`;
}
const numeric=value=>{if(typeof value==='number')return Number.isFinite(value)?value:null;return typeof value==='string'&&/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)&&Number.isFinite(Number(value))?Number(value):null;};
export function trackingNumericFields(details){
 const maps=details.map(d=>new Map([...d.params.map(p=>['params.'+p.key,numeric(p.value)]),...d.metrics.map(m=>['metrics.'+m.key,m.value])].filter(([,v])=>v!==null)));
 return {keys:[...new Set(maps.flatMap(m=>[...m.keys()]))].filter(k=>maps.every(m=>m.has(k))),maps};
}
const bounds=values=>{const lo=Math.min(...values),hi=Math.max(...values),scale=Math.max(Math.abs(lo),Math.abs(hi),1);return {lo,hi,at:v=>lo===hi?.5:(v/scale-lo/scale)/(hi/scale-lo/scale),tick:f=>lo*(1-f)+hi*f};};
const number=value=>Number.isFinite(value)?Number(value.toPrecision(4)).toString():'—';
function historyChart(s,key){
 const history=s.histories.get(key);if(!history)return `<p>${tx.chartLoading}</p>`;const points=history.items;if(!points.length)return empty(tx.metricEmpty);const xb=bounds(points.map(p=>p.step)),yb=bounds(points.map(p=>p.value)),x=v=>50+xb.at(v)*340,y=v=>190-yb.at(v)*155;
 return `<svg viewBox="0 0 420 235" role="img" aria-label="${esc(key+' · '+s.runDetail.run.name)}">${[0,1,2,3,4].map(i=>`<path class="aex-grid" d="M50 ${35+i*38.75}H390"/><text x="40" y="${39+i*38.75}" text-anchor="end">${esc(number(yb.tick(1-i/4)))}</text><text x="${50+i*85}" y="210" text-anchor="middle">${esc(number(xb.tick(i/4)))}</text>`).join('')}<polyline fill="none" stroke="var(--primary)" points="${points.map(p=>x(p.step)+','+y(p.value)).join(' ')}"/>${points.map(p=>`<circle cx="${x(p.step)}" cy="${y(p.value)}" r="3" fill="var(--primary)"><title>${esc(p.value+' · '+p.observedAt)}</title></circle>`).join('')}<text x="210" y="232" text-anchor="middle">${t.step}</text></svg>${history.nextCursor||history.paged?`<p>${tx.partial} ${history.nextCursor?btn(tx.more,'metricMore',`data-key="${esc(key)}"`):''}</p>`:''}`;
}
function overview(s){
 const d=s.runDetail,r=d.run,metrics=d.metrics.filter(m=>m.key.toLowerCase().includes(s.metricQuery.toLowerCase())),params=d.params.filter(p=>p.key.toLowerCase().includes(s.parameterQuery.toLowerCase()));
 const search=(label,key,value)=>`<input aria-label="${esc(label)}" placeholder="${esc(label)}" value="${esc(value)}" data-tracking-in="${key}" data-focus="tracking-${key}">`;
 return `<div class="aex-overview"><div>${section(t.description,`<p>${esc(r.description||t.noDescription)}</p>${btn(tx.metadata,r.canEdit?'runEdit':'')}`)}${section(t.metrics+' ('+d.metrics.length+')',search(t.searchMetrics,'metricQuery',s.metricQuery)+table([t.metric,t.value],metrics.map(m=>[link(s,m.key,{run:r.ref.id,panel:'metrics'}),esc(m.value)]),t.metrics))}${section(t.parameters+' ('+d.params.length+')',search(t.searchParameters,'parameterQuery',s.parameterQuery)+table([t.parameter,t.value],params.map(p=>[esc(p.key),esc(p.value)]),t.parameters))}</div><aside>${section(t.about,`<dl>${field(t.createdAt,esc(stamp(r.startedAt)))}${field(t.createdBy,esc(personLabel(r.createdBy)))}${field(t.experimentId,link(s,s.experiment.ref.id))}${field(tx.reported,esc(r.state))}${field(t.runId,esc(r.ref.id))}${field(t.duration,esc(duration(r)))}${field(tx.execution,r.execution?`<a href="#/runs?id=${encodeURIComponent(r.execution.ref.id)}">${esc(phrase(r.execution.state))}</a>`:'—')}</dl><p>${tx.reportedHint}</p>`)}${section(t.datasets,'—')}${section(t.tags,r.tags.length?r.tags.map(tag=>`<p>${esc(tag.key)}: ${esc(tag.value)}</p>`).join(''):esc(t.none))}${section(t.registeredModels,d.artifacts.flatMap(a=>a.models).map(m=>m.version?`<p><a href="${modelHref(m.version)}">${esc(m.name||tx.currentModel)} · ${esc(m.version.version)}</a></p>`:'').join('')||esc(t.none))}</aside></div>`;
}
function runArtifacts(s){
 const rows=s.runDetail.artifacts,selected=s.artifact;
 return `<div class="aex-overview"><div>${table([t.artifacts,tx.description],rows.map(a=>[a.state==='available'?btn(a.label,'artifact',`data-id="${esc(a.id)}"`):esc(tx.artifactUnavailable),esc(a.description)]),t.artifacts)}${!rows.length?empty(tx.noArtifacts):''}</div><aside>${selected?`${section(selected.label||tx.artifactUnavailable,selected.state==='available'?`<dl>${field(tx.source,esc(selected.source.id+' · '+selected.source.version))}${field(tx.artifact,esc(selected.artifact.id+' · '+selected.artifact.version))}${field(tx.digest,esc(selected.digest))}</dl>${btn(tx.register,selected.canRegister?'register':'')}`:esc(tx.artifactUnavailable))}${section(tx.signature,selected.signature?[['inputs',tx.inputs],['outputs',tx.outputs]].map(([key,label])=>'<h4>'+label+'</h4>'+table([t.parameter,tx.type],selected.signature[key].columns.map(c=>[esc(c.name),esc(c.type)]),label)).join(''):esc(tx.noSignature))}`:''}</aside></div>`;
}
function runDetail(s){
 const r=s.runDetail.run;let body=overview(s);
 if(s.panel==='metrics')body=`<div class="aex-tools"><input aria-label="${t.chartSearch}" placeholder="${t.chartSearch}" data-tracking-in="chartQuery" value="${esc(s.chartQuery)}" data-focus="tracking-chart-query"><span class="spacer"></span>${btn(tx.refresh,'refresh')}${btn(t.autoRefresh)}${btn(t.configure)}</div><h3>${t.modelMetrics} (${s.runDetail.metrics.length})</h3><div class="aex-metric-grid">${s.runDetail.metrics.filter(m=>m.key.toLowerCase().includes(s.chartQuery.toLowerCase())).slice(0,s.chartLimit).map(m=>`<section class="aex-chart"><h4>${esc(m.key)}</h4>${historyChart(s,m.key)}</section>`).join('')}</div>${s.runDetail.metrics.filter(m=>m.key.toLowerCase().includes(s.chartQuery.toLowerCase())).length>s.chartLimit?btn(tx.more,'chartsMore'):''}${btn(t.addSection)}`;
 if(s.panel==='artifacts')body=runArtifacts(s);
 return `<section class="aex aex-run-page"><div class="aex-breadcrumb">${link(s,s.experiment.name)} <span>›</span> ${link(s,t.runs)} <span>›</span></div><h2>${esc(r.name)}</h2>${tabs(s,[['overview',t.overview],['metrics',t.modelMetrics],['system',t.systemMetrics,true],['traces',t.traces,true],['artifacts',t.artifacts]],s.panel,{run:r.ref.id})}${body}</section>`;
}
function comparePlot(s,rows){
 const fields=trackingNumericFields(rows),parallel=s.plot!=='scatter',keys=parallel?s.axes.filter(k=>fields.keys.includes(k)).slice(0,3):[s.x,s.y];
 const options=value=>fields.keys.map(k=>`<option value="${esc(k)}" ${k===value?'selected':''}>${esc(k)}</option>`).join('');
 const controls=parallel?`<label>${t.selectParameters}<select multiple aria-label="${t.selectParameters}" data-tracking-in="axes">${fields.keys.map(k=>`<option value="${esc(k)}" ${keys.includes(k)?'selected':''}>${esc(k)}</option>`).join('')}</select></label>`:['x','y'].map(k=>`<label>${k==='x'?t.xAxis:t.yAxis}<select aria-label="${k==='x'?t.xAxis:t.yAxis}" data-tracking-in="plotAxis" data-key="${k}">${options(s[k])}</select></label>`).join('');
 if(keys.length<2||keys.some(k=>!fields.keys.includes(k)))return `<div class="aex-plot"><aside>${controls}</aside>${empty(tx.numericEmpty)}</div>`;
 const ranges=keys.map(k=>bounds(fields.maps.map(m=>m.get(k)))),y=(v,j)=>320-ranges[j].at(v)*270;let chart;
 if(parallel){const x=j=>80+j*620/(keys.length-1);chart=keys.map((k,j)=>`<path class="aex-grid" d="M${x(j)} 50V320"/><text x="${x(j)}" y="25" text-anchor="middle">${esc(k)}</text>${[0,1,2,3,4].map(n=>`<text x="${x(j)-8}" y="${54+n*67.5}" text-anchor="end">${esc(number(ranges[j].tick(1-n/4)))}</text>`).join('')}`).join('')+rows.map((r,n)=>`<polyline fill="none" stroke="${colors[n%4]}" points="${keys.map((k,j)=>x(j)+','+y(fields.maps[n].get(k),j)).join(' ')}"/>`).join('');}
 else {const x=v=>85+ranges[0].at(v)*600;chart=[0,1,2,3,4].map(n=>`<path class="aex-grid" d="M85 ${50+n*67.5}H685M${85+n*150} 50V320"/><text x="75" y="${54+n*67.5}" text-anchor="end">${esc(number(ranges[1].tick(1-n/4)))}</text><text x="${85+n*150}" y="345" text-anchor="middle">${esc(number(ranges[0].tick(n/4)))}</text>`).join('')+rows.map((r,n)=>`<circle cx="${x(fields.maps[n].get(s.x))}" cy="${y(fields.maps[n].get(s.y),1)}" r="5" fill="${colors[n%4]}"><title>${esc(r.run.name)}</title></circle>`).join('')+`<text x="380" y="375" text-anchor="middle">${esc(s.x)}</text><text transform="translate(18,190) rotate(-90)" text-anchor="middle">${esc(s.y)}</text>`;}
 return `<div class="aex-plot"><aside>${controls}</aside><div><svg viewBox="0 0 780 385" role="img" aria-label="${parallel?t.parallel:t.scatter}">${chart}</svg><div class="aex-legend">${rows.map((r,n)=>`<span><i class="aex-dot" style="--run-color:${colors[n%4]}"></i>${esc(r.run.name)}</span>`).join('')}</div></div></div>`;
}
function comparison(s){
 const rows=s.comparison,collapse=(key,label,body,diff=false)=>`<section class="aex-compare-section"><header>${btn((s.closedSections.includes(key)?'› ':'⌄ ')+label,'section',`data-key="${key}" aria-expanded="${!s.closedSections.includes(key)}"`)}</header>${s.closedSections.includes(key)?'':`${diff?`<label class="aex-diff"><input type="checkbox" role="switch" aria-label="${esc(label+' - '+t.diff)}" data-tracking-in="diff" data-key="${key}" ${s.diff.includes(key)?'checked':''}>${t.diff}</label>`:''}${body}`}</section>`;
 const matrix=(key,values)=>{const keys=[...new Set(rows.flatMap(d=>values(d).map(p=>p.key)))];return table(['',...rows.map(d=>d.run.name)],keys.map(name=>[name,...rows.map(d=>values(d).find(p=>p.key===name)?.value??'—')]).filter(row=>!s.diff.includes(key)||new Set(row.slice(1)).size>1).map(row=>row.map(esc)),key);};
 const plots=`<nav class="aex-tabs" role="tablist">${[['parallel',t.parallel],['scatter',t.scatter]].map(([key,label])=>btn(label,'plot',`role="tab" aria-selected="${s.plot===key}" data-value="${key}"`)).join('')}${btn(t.box)}${btn(t.contour)}</nav>${comparePlot(s,rows)}`;
 return `<section class="aex aex-run-page"><div class="aex-breadcrumb">${link(s,s.experiment.name)} ›</div><h2>${esc(t.compareTitle(rows.length))}</h2>${collapse('visuals',t.visuals,plots)}${collapse('details',t.details,table([t.runIdLabel,...rows.map(d=>d.run.ref.id)],[[esc(t.runNameLabel),...rows.map(d=>link(s,d.run.name,{run:d.run.ref.id}))],[esc(t.startTime),...rows.map(d=>esc(stamp(d.run.startedAt)))],[esc(t.endTime),...rows.map(d=>esc(stamp(d.run.endedAt)))],[esc(t.durationLabel),...rows.map(d=>esc(duration(d.run)))]],t.details))}${collapse('parameters',t.parameters,matrix('parameters',d=>d.params),true)}${collapse('metrics',t.metrics,matrix('metrics',d=>d.metrics),true)}${collapse('artifacts',t.artifacts,table([t.runName,t.artifacts],rows.map(d=>[esc(d.run.name),d.artifacts.filter(a=>a.state==='available').map(a=>esc(a.label)).join(', ')||'—']),t.artifacts))}${collapse('tags',t.tags,matrix('tags',d=>d.run.tags),true)}</section>`;
}
function experiment(s){
 if(s.comparison.length)return comparison(s);if(s.runDetail)return runDetail(s);
 const e=s.experiment;let body=runList(s);
 if(s.view==='models')body=table([t.modelName,tx.modelVersion,t.status,t.created,t.sourceRun],s.modelItems.map(item=>[`<a href="${modelHref(item.version.ref)}">${esc(item.model.name)}</a>`,esc(item.version.number),esc(item.version.state),esc(stamp(item.version.createdAt)),link(s,item.run.name,{run:item.run.ref.id})]),t.models)+(s.nextModelCursor?btn(tx.more,'modelsMore'):'')+(!s.modelItems.length?empty(tx.noModels):'');
 return `<section class="aex"><header class="aex-heading"><a href="#/experiments" aria-label="${t.back}">←</a><h2>${esc(e.name)}</h2><span class="aex-type">${phrase`Machine learning`}</span>${btn(t.info,'info',`aria-expanded="${s.info}"`)}<span class="spacer"></span>${btn(tx.metadata,e.canEdit?'editExperiment':'')}${btn(t.permissions,'',`title="${tx.access}"`)}</header>${s.info?`<aside class="aex-info"><dl>${field(t.path,esc(e.location+'/'+e.name))}${field(t.experimentId,esc(e.ref.id))}${field(t.artifactLocation,'—')}</dl>${btn(t.close,'info')}</aside>`:''}<div class="aex-layout"><nav class="aex-side" aria-label="${phrase`Experiment navigation`}">${[['runs',t.runs],['models',t.models]].map(([key,label])=>`<a href="${esc(experimentHref(s,{view:key}))}" ${s.view===key?'aria-current="page"':''}>${mi(key==='runs'?'list':'mlType')}${esc(label)}</a>`).join('')}${btn(t.traces)}</nav><div class="aex-body">${s.view==='runs'&&s.intro?`<aside class="aex-intro"><strong>${tx.intro}</strong><p>${tx.introText}</p>${btn('×','dismiss',`aria-label="${phrase`Close alert`}"`)}</aside>`:''}${body}</div></div></section>`;
}
function registerDialog(s){
 const f=s.registerForm;if(!f)return '';const frozen=s.busy||!!s.pending,models=s.modelChoices;
 const field=(label,content)=>`<label class="mlk-label">${label}${content}</label>`;
 const controls=field(tx.model,`<select class="gwk-input" aria-label="${tx.model}" data-tracking-in="registerModel" ${frozen?'disabled':''}><option value="">${tx.choose}</option><option value="new" ${f.model==='new'?'selected':''}>${tx.newModel}</option>${models.map(m=>`<option value="${esc(m.ref.id)}" ${f.model===m.ref.id?'selected':''}>${esc(m.location+' · '+m.name)}</option>`).join('')}</select>`)+(f.model==='new'?field(tx.modelName,`<input class="gwk-input" aria-label="${tx.modelName}" data-tracking-in="registerName" value="${esc(f.name)}" ${frozen?'disabled':''}>`)+`<p>${tx.nameHint}</p>`:'');
 return dialogShell({title:tx.registerTitle,cls:'exl-small',close:'closeRegister',body:`${controls}${s.modelChoicesMore?btn(tx.more,'choicesMore'):''}${btn(tx.refresh,frozen?'':'choicesRefresh')}${s.error?`<p class="mlk-error" role="alert">${esc(s.error)}</p>`:''}`,foot:`${btn(tx.cancel,frozen?'':'closeRegister')}${btn(s.busy?tx.saving:s.pending?tx.retry:tx.register,'submit',s.busy?'disabled':'')}`}).replaceAll('data-a="closeRegister"','data-tracking-a="closeRegister"');
}
function forecastPage(s){
 const l=key=>esc(tr('forecast.'+key)), f=s.forecastFields||{}, run=s.forecast;
 const field=(key,type='text',extra='')=>`<label class="form-field">${l(key)}<input class="gwk-input" name="${key}" type="${type}" value="${esc(f[key]??(key==='horizon'?7:''))}" ${extra}></label>`;
 const history=s.forecasts?.length?`<ul>${s.forecasts.map(item=>`<li><a href="${esc('#/experiments?'+new URLSearchParams({tab:'forecasting',forecast:item.id}))}">${esc(item.name)}</a> · ${esc(phrase(item.state))}</li>`).join('')}</ul>`:'';
 const result=run?`<p role="status">${esc(phrase(run.state))}</p>
  <p><a href="${esc(experimentHref({id:run.experimentId},{run:run.trackingRunId}))}">${l('experiment')}</a></p>
  ${btn(l('refresh'),'refresh')} ${run.result?.series.map(series=>`<section><h2>${esc(series.identifiers.join(' / ')||l('series'))}</h2>
   <p>${esc(series.model)} · MAE ${esc(series.mae)}</p>
   <table><thead><tr><th>${l('timeColumn')}</th><th>${l('prediction')}</th></tr></thead><tbody>
   ${series.forecasts.map(point=>`<tr><td>${esc(point.time)}</td><td>${esc(point.value)}</td></tr>`).join('')}</tbody></table></section>`).join('')||''}`
  :`${history}<form data-forecast-form>
   ${field('name','text','required maxlength="128"')}${field('table','text','required placeholder="catalog.schema.table"')}
   ${field('timeColumn','text','required')}${field('targetColumn','text','required')}${field('seriesColumns')}
   <label class="form-field">${l('frequency')}<select name="frequency" class="gwk-input">
   ${['hour','day','week'].map(key=>`<option value="${key}" ${(f.frequency||'day')===key?'selected':''}>${l(key)}</option>`).join('')}</select></label>
   ${field('horizon','number','required min="1" max="365"')}
   <button class="btn" type="submit" ${s.busy?'disabled':''}>${l(s.pending?'retry':'start')}</button>
   </form>`;
 return `<section class="aex"><h1>${l('title')}</h1><a href="#/experiments">${l('experiments')}</a>
 ${run?` <a href="#/experiments?tab=forecasting">${l('new')}</a>`:''}
 ${s.error?`<p role="alert">${esc(s.error)}</p>`:''}${s.status==='loading'?skeleton(tx.loading):result}</section>`;
}
export function renderExperimentsLive(s){
 if(s.tab==='forecasting')return '<div data-experiments-live>'+forecastPage(s)+'</div>';
 let html;if(s.status==='loading')html=skeleton(tx.loading);else if(s.status==='error'&&s.id)html=loadError(phrase('Experiments'),s.error,'data-a="exRetry"');else if(s.experiment)html=experiment(s);else if(s.create)html=createPage({createForm:{name:s.createName,error:s.error}}).replace(phrase('Local experiments keep no artifact files.'),tx.artifactHint);else {
  const items=s.tab==='agents'?s.items.map(r=>({...r,owner:personLabel(r.ownerSubjectId)})):s.items.map(e=>({...e,id:e.ref.id,type:'Machine learning',owner:personLabel(e.createdBy)}));
  // Empty reference state (sign "+", phrase and Create experiment) when there is no experiment, no search, filter or Trash.
  // Without the link "Learn more about experiments.": the documentation of Datacube does not yet have a page of experiments.
  const none=s.tab!=='agents'&&!items.length&&!s.query&&s.scope==='all'&&!s.trash&&s.page===1&&!s.nextCursor;
  const emptyHtml=none?`<div class="mlk-empty"><span class="mlk-empty-ico" aria-hidden="true">${mraw('srvPlus')}</span><div>${esc(tr('experiments.empty'))}</div><button type="button" class="btn" data-a="exMenu" aria-haspopup="menu" aria-expanded="${s.menu==='create'}" ${s.canCreate?'':'disabled'}>${esc(tr('experiments.create'))}</button></div>`:undefined;
  html=listPage({...s,traces:(s.traces||[]).map(r=>({...r,requestedByName:personLabel(r.requestedBy)})),emptyHtml,visibleItems:items,columns:s.columns,page:s.page,pages:s.nextCursor?s.page+1:s.page,size:25,tabLinks:{all:'#/experiments',ml:'#/experiments?tab=ml',agents:'#/experiments?tab=agents',forecasting:'#/experiments?tab=forecasting'},listHref:'#/experiments'});
  if(!items.length&&(s.nextCursor||s.page>1))html=html.replace(/<\/section>$/,pager({page:s.page,pages:s.nextCursor?s.page+1:s.page,size:25,action:'exPage',sizeData:'disabled',aria:phrase('Experiment pages')})+'</section>');
  // Trash is from the experiments (E6-14); the Agents tab shows items from other screens, which have Trash itself.
  if(s.tab!=='agents')html=html.replace(`<h1>${phrase`Experiments`}</h1>`,`<h1>${phrase`Experiments`}</h1>`+btn(tx.trash,'showTrash',`aria-pressed="${s.trash}"`));
  html=html.replace(/<img class="(lt|dk)"[^>]*>/g,(_,theme)=>`<span class="exl-art ${theme}" role="img" aria-label="${tr('experiments.agentTracing')}"></span>`);
 }
 const allowed=new Set(['exQuery','exCreateName','exMenu','exMenuClose','exNewKind','exCreateSave','exCreateCancel','exDismiss','exScope','exClear','exColumns','exColToggle','exRowMenu','exDescribe','exRename','exTrash','exDialogClose','exDialogSave','exRestore','exPage','exRetry','exSortBy','exExplore','exAgentView','exTraceStorage','exTraceView']);

 html=html.replace(/data-a="([^"]+)"/g,(_,a)=>allowed.has(a)?`data-tracking-a="${a}"`:'disabled').replace(/data-in="([^"]+)"/g,(_,a)=>['exQuery','exCreateName','exDialogField'].includes(a)?`data-tracking-in="${a}"`:'disabled');
 const legacyDialog=s.dialog?listDialog({...s,dialog:{...s.dialog,kind:s.dialog.kind==='runEdit'?'describe':s.dialog.kind}}).replaceAll('data-a=','data-tracking-a=').replaceAll('data-in=','data-tracking-in='):'';
 const error=s.error&&s.status!=='error'&&!s.dialog&&!s.registerForm&&!s.create?`<p class="mlk-error" role="alert">${esc(s.error)}</p>${s.pending?btn(tx.retry,'submit'):''}`:'';
 let result=`<div data-experiments-live>${s.notice&&s.experiment?`<p class="exl-notice" role="status">${esc(s.notice)}</p>`:''}${html}${error}${legacyDialog}${registerDialog(s)}</div>`;
 if(s.busy||s.pending)result=result.replace(/<(input|textarea|select|button)\b[^>]*>/g,tag=>/data-tracking-a="(?:submit|exCreateSave|exDialogSave)"/.test(tag)?(s.busy?tag.replace(/>$/,' disabled>'):tag):tag.replace(/>$/,' disabled>'));
 if(s.pending&&!s.busy)result=result.replace(/(data-tracking-a="(?:exCreateSave|exDialogSave)"[^>]*>)[^<]*/g,'$1'+tx.retry);
 return result;
}
