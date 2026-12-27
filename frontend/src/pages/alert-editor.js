import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {skeleton} from '../shell/skeletons.js';
import {queriesIcon} from '../components/queries-icons.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';
import {authoringFrame} from '../components/authoring-frame.js';
import {outputBody,queryResultTable} from '../components/editor-output.js';
import {resultChart} from '../components/result-chart.js';
import {catalogTree} from '../components/catalog-tree.js';
import {workspaceEditorPanel} from '../components/workspace-tree.js';
import {versionsPanel,infoPanel,commentsPanel} from '../components/alert-panels.js';
import {panelWidth,panelCollapsed} from '../services/settings.js';
import {OPERATORS,AGGREGATIONS,NO_VALUE,RETRIGGER_UNITS,operatorLabel,aggregationLabel,formOf} from '../services/alert-bodies.js';
import {computeInfo} from '../services/compute-api.js';
import {every,tone,stateLabel,scheduleLabel,favoriteButton} from './alerts.js';
import {phrase, intlLocale,t, agoText} from '../core/i18n.js';
import {visibleAlertEditors} from '../services/alert-editor-sessions.js';
import {personLabel} from '../services/people.js';
import {QUERY_VISUALIZATION as viz} from '../core/query-visualization-strings.js';
// DAT-277: the alert editor and the alert page as in the reference product, every control on the real API (see actions/alerts.js).
const HINT=t('alerts.unavailable');
const OFF=`disabled aria-disabled="true" title="${esc(HINT)}"`;
const when=iso=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}):'—';
const HIST={pending:[phrase('Pending'),'lemon'],ok:['OK','lime'],triggered:[phrase('Triggered'),'pink'],error:[phrase('Error'),'coral']};
// Why an evaluation ended in Error. Codes the server records (AlertHistory.errorCode); a failed run also links to its details.
const ERRORS={access_denied:()=>t('alerts.error.accessDenied'),query_failed:()=>phrase('The query failed.'),invalid_result:()=>phrase('The query result does not fit the condition.'),dependency_unavailable:()=>t('alerts.error.dependencyUnavailable'),evaluation_expired:()=>phrase('The evaluation expired before it ran.'),query_in_trash:()=>phrase('The query is in Trash. Restore it from Trash in Workspace and the alert evaluates again.'),table_not_found:()=>t('alerts.error.tableNotFound')};
// SQL of the alert itself: it has on the page of its own. Legacy alerts point at a saved query, which opens.
const ownSql=a=>!a.legacy&&String(a.query?.id||'').startsWith('sample-');
const value=v=>v==null?'':v.value===undefined?String(v):String(v.value);
const skip=(label,body)=>`<button type="button" class="icon-btn" aria-label="${esc(label)}" ${OFF}>${body}</button>`;
const rail=(icon,label,action,value,pressed)=>`<button type="button" class="icon-btn" data-a="${action}" ${value?`data-value="${value}"`:''} aria-label="${esc(label)}" aria-pressed="${!!pressed}">${ic(icon)}</button>`;
const BELL='<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M8 0a1 1 0 0 0-1 1v.6A4.5 4.5 0 0 0 3.5 6v3.6L2 11.9V13h4.1a2 2 0 0 0 3.8 0H14v-1.1l-1.5-2.3V6A4.5 4.5 0 0 0 9 1.6V1a1 1 0 0 0-1-1m-4 12 .9-1.4A1.5 1.5 0 0 0 5 9.8V6a3 3 0 1 1 6 0v3.8c0 .3.1.6.3.8l.8 1.4z" clip-rule="evenodd"/></svg>';
const ARROW='<svg viewBox="0 0 16 24" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-width="1.2" d="M8 23V2m0 0L2 8m6-6 6 6"/></svg>';
const selectOf=(label,action,items,selected,extra='')=>`<select aria-label="${esc(label)}" ${action?`data-in="${action}"`:''} ${extra}>${items.map(([v,text])=>`<option value="${esc(v)}"${String(v)===String(selected)?' selected':''}>${esc(text)}</option>`).join('')}</select>`;
const ago=at=>{if(!at)return '';const s=Math.round((Date.now()-at)/1000);return s<60?phrase('Just now'):s<3600?agoText(Math.round(s/60),'minute'):agoText(Math.round(s/3600),'hour');};
// The form the panel edits: the New Alert form, or the form of the alert that exists (formOf), kept while the editor is open.
export const formFor=u=>{if(u.mode==='new')return u.form;if(!u.form||u.form.alertId!==u.selected.id)u.form=formOf(u.selected);return u.form;};
export const legacyOf=u=>u.mode==='new'?!!u.legacyNew:!!u.selected?.legacy;
const columnsOf=(u,f)=>u.run.columns.length?u.run.columns:f.column?[{name:f.column,type:f.columnType}]:[];

function testResult(u){
 const x=u.test;if(!x||x.status==='idle')return '';
 if(x.status==='running')return `<p class="alert-test" role="status">${esc(t('alerts.test.running'))}</p>`;
 if(x.status==='error')return `<p class="alert-test alert-test-error" role="alert">${esc(x.error)}</p>`;
 const r=x.result,[label,tn]=HIST[r.status]||[r.status,'default'];
 return `<div class="alert-test" role="status"><span class="alerts-state alerts-state-${tn}">${esc(label)}</span><span>${esc(t(r.errorCode?'alerts.test.invalid':'alerts.test.detail',{value:value(r.value)||'NULL',threshold:value(r.threshold)||'NULL',count:r.rows}))}</span></div>`;
}
function conditionBody(u,f){
 const names=columnsOf(u,f).map(x=>[x.name,x.name]),aggs=AGGREGATIONS.map(([v,l])=>[v,l]),noValue=NO_VALUE.includes(f.operator);
 const threshold=f.thresholdMode==='value'?`<input aria-label="${phrase`Threshold value`}" data-in="alertThreshold" placeholder="${phrase`Enter value`}" value="${esc(f.threshold)}">`:selectOf(t('alerts.condition.thresholdColumn'),'alertThresholdColumn',[['',t('alerts.condition.chooseColumn')],...names],f.thresholdColumn);
 const canTest=u.run.status==='ready'&&!!u.run.runId&&u.test?.status!=='running';
 return `<h4>${phrase`Condition`}</h4><span class="alert-config-label">${phrase`Trigger alert when`}</span><div class="alert-config-row">${selectOf(phrase('Source column aggregation'),'alertAggregation',aggs,f.aggregation||'first')}${selectOf(phrase('Source column'),'alertColumn',names,f.column)}${selectOf(phrase('Comparison operator'),'alertOperator',OPERATORS.map(([v,l])=>[v,l]),f.operator)}</div>${noValue?'':`<div class="alert-config-row">${selectOf(phrase('Threshold column aggregation'),'alertThresholdMode',[['value',t('alerts.condition.static')],...aggs],f.thresholdMode||'value','class="alert-code-select"')}${threshold}</div>`}<button type="button" class="btn editor-small" data-a="alertTest" ${canTest?'':`disabled title="${esc(t('alerts.test.runFirst'))}"`}>${phrase`Test condition`}</button>${testResult(u)}`;
}
// Notify: the people (emailed at the address of their account) and the workspace destinations chosen for the alert (chips);
// destinations come from GET /v1/notification-destinations, people from the principal search (R2A, ALR-10).
function notifyBody(u,f){
 const d=u.destinations||{status:'idle',items:[]},name=id=>d.items.find(x=>x.id===id)?.name||id;
 const chip=(label,action,id)=>`<span class="notify-chip"><span>${esc(label)}</span><button type="button" class="notify-chip-x" data-a="${action}" data-id="${esc(id)}" aria-label="${esc(t('alerts.notify.remove',{name:label}))}">×</button></span>`;
 const users=f.users||[],chips=users.length||f.destinations.length?`<div class="notify-chips">${users.map(id=>chip(personLabel(id),'alertUserRemove',id)).join('')}${f.destinations.map(id=>chip(name(id),'alertDestinationRemove',id)).join('')}</div>`:'';
 const note=d.status==='loading'?`<p class="notify-note" role="status">${esc(t('alerts.notify.loading'))}</p>`:d.status==='error'?`<p class="notify-note" role="alert">${esc(d.error)}</p>`:d.status==='ready'&&!d.items.length?`<p class="notify-note">${esc(t('alerts.notify.none'))}</p>`:'';
 const mail=users.length?`<p class="notify-note">${esc(t('alerts.notify.usersByEmail'))}</p>`:'';
 return `${chips}<button type="button" class="alert-notify" data-a="alertDestinations" data-focus="alert-notify" aria-haspopup="listbox" aria-label="${esc(t('alerts.notify.placeholder'))}" ${d.status==='loading'?'disabled':''}>${esc(t('alerts.notify.placeholder'))}</button>${note}${mail}`;
}
function panelBody(u,configured){
 if(!configured)return `<h4 class="muted">${phrase`Condition`}</h4><h4 class="muted">${phrase`Notifications`}</h4><h4 class="muted">${phrase`Advanced`}</h4>`;
 const f=formFor(u),adv=u.advanced,freq=[['once',t('alerts.notify.once')],['always',t('alerts.notify.always')],['at_most',t('alerts.notify.atMost')]];
 const retrigger=f.frequency==='at_most'?`<input type="number" min="1" class="alert-retrigger" aria-label="${esc(t('alerts.notify.every'))}" data-in="alertRetriggerEvery" value="${esc(f.retriggerEvery)}">${selectOf(t('alerts.notify.unit'),'alertRetriggerUnit',RETRIGGER_UNITS.map(([v,l])=>[v,l]),f.retriggerUnit)}`:'';
 const template=f.template?`<p class="alert-template-summary">${esc(t('alerts.template.custom',{subject:f.template.subject}))}</p>`:'';
 return `<section class="alert-config-section">${conditionBody(u,f)}</section><section class="alert-config-section"><h4>${phrase`Notifications`}</h4><span class="alert-config-label strong">${phrase`Notify`}</span>${notifyBody(u,f)}<span class="alert-config-label strong">${phrase`When alerting, notify`}</span><div class="alert-config-row inline">${selectOf(phrase('Notification frequency'),'alertFrequency',freq,f.frequency)}${retrigger}<span>${phrase`until the status is`}</span><span class="alerts-state alerts-state-lime">OK</span></div></section><section class="alert-config-section"><button type="button" class="alert-advanced-toggle" data-a="alertAdvanced" aria-expanded="${adv}"><h4>${phrase`Advanced`}</h4>${queriesIcon('chevron')}</button>${adv?`<span class="alert-config-label">${phrase`If query result is empty, set status to`}</span>${selectOf(phrase('Empty result status'),'alertEmpty',[['error','ERROR'],['ok','OK'],['triggered','TRIGGERED']],f.emptyResultState||'error')}<span class="alert-config-label">${phrase`When status returns to ok`}</span><label class="alert-config-check"><input type="checkbox" data-in="alertNotifyOnOk" ${f.notifyOnOk?'checked':''}> ${phrase`Send Notification`}</label><span class="alert-config-label">${phrase`Notification template`}</span>${template}<button type="button" class="btn editor-small" data-a="alertTemplate">${phrase`Customize template`}</button>`:''}</section>`;
}
function panel(u,isNew,configured){
 const blank=configured?'':`<div class="alert-config-tutorial">${BELL}<h2>${phrase`2. Configure the alert`}</h2><p>${phrase`After you run the query, define the condition based on the results and set up notifications.`}</p></div>`;
 const later=`disabled aria-disabled="true" title="${esc(t('alerts.createFirst'))}"`;
 const foot=`<div class="alert-config-footer">${isNew?`<button type="button" class="btn editor-small" ${later}>${phrase`View alert`}</button>`:`<button type="button" class="btn editor-small" data-a="alertView">${phrase`View alert`}</button>`}<button type="button" class="btn primary editor-small" ${isNew?later:`data-a="alertRunNow" ${u.busy?'disabled':''}`}>${phrase`Run alert`}</button></div>`;
 const saving=!isNew&&u.saving?`<p class="alert-saving" role="status">${esc(t('alerts.saving'))}</p>`:'';
 return `<aside class="alert-panel" aria-label="${phrase`Alert`}"><header><strong>${phrase`Alert`}</strong><button type="button" class="icon-btn" data-a="alertPanel" aria-label="${phrase`Close`}">${ic('close')}</button></header><form class="alert-config-form" aria-label="${phrase`Alert configuration form`}" data-submit="alertNoop">${saving}${panelBody(u,configured)}${configured?'':foot+blank}${configured?foot:''}</form></aside>`;
}
// Rows of the result as objects, for the result tabs added with "+" (Add result tab).
const objects=r=>r.rows.map(row=>Object.fromEntries(r.columns.map((c,i)=>[c.name,row[i]])));
function resultTab(u,tab){
 const r=u.run;
 // A saved tab whose columns this result does not have says so instead of drawing an empty table.
 if(tab.kind==='table'&&!tab.mapping.columns.every(n=>r.columns.some(c=>c.name===n)))return `<p role="status">${esc(viz.incompatible)}</p>`;
 if(tab.kind==='table')return queryResultTable(tab.mapping.columns,r.rows.map(row=>tab.mapping.columns.map(name=>row[r.columns.findIndex(c=>c.name===name)]??null)),{types:tab.mapping.columns.map(n=>r.columns.find(c=>c.name===n)?.type),id:'alert-'+tab.id});
 return resultChart(tab,{columns:r.columns,rows:objects(r)});
}
function output(u){
 const r=u.run,ready=r.status==='ready',tabs=ready?u.tabs||[]:[],active=tabs.find(x=>x.id===u.activeTab);
 const status=ready?phrase`${r.rows.length} rows`+' · '+r.ms+' ms'+(r.truncated?' · '+t(u.limit1000?'alerts.result.limited':'alerts.result.truncated',{count:r.rows.length}):''):'';
 const body=r.status==='running'?outputBody({status:'running'}):r.status==='error'?outputBody({status:'error',message:r.error}):ready?(active?resultTab(u,active):queryResultTable(r.columns.map(c=>c.name),r.rows,{types:r.columns.map(c=>c.type),id:'alert',status})):outputBody(null);
 const tabButtons=tabs.map(x=>`<button role="tab" type="button" aria-selected="${active===x}" data-a="alertResultTab" data-value="${esc(x.id)}">${esc(x.title)}</button><button type="button" class="icon-btn alert-result-x" data-a="alertResultTabRemove" data-value="${esc(x.id)}" aria-label="${esc(t('alerts.result.remove',{name:x.title}))}">×</button>`).join('');
 return `<section class="authoring-output alert-output${u.outputExpanded?' expanded':''}"><header><button role="tab" aria-selected="${!active}" type="button" data-a="alertResultTab" data-value="">${ready?phrase('Table'):phrase('Output')}</button>${tabButtons}${ready?`<button type="button" class="icon-btn" aria-label="${phrase`Add result tab`}" data-a="alertResultTabAdd">${ic('New')}</button>`:''}<span class="spacer"></span><button class="icon-btn" type="button" data-a="alertOutputExpand" aria-label="${phrase`Expand bottom panel`}">${ic('chevron')}</button><button class="icon-btn" type="button" data-a="alertOutput" aria-label="${phrase`Close bottom panel`}">${ic('close')}</button></header><div class="query-output" aria-live="polite">${body}</div></section>`;
}
// Parameters of the alert's SQL (:name or {{name}}), with type and value, sent with Run all and saved in the alert.
function parameters(u,legacy){
 const items=(u.params||[]).map(p=>`<label class="editor-parameter alert-parameter"><span>${esc(p.name)}</span>${selectOf(t('alerts.parameter.type',{name:p.name}),'alertParamType',[['String','String'],['Integer','Integer'],['Decimal','Decimal'],['Date','Date'],['Timestamp','Timestamp']],p.type,`data-id="${esc(p.id)}"`)}<input data-in="alertParamValue" data-id="${esc(p.id)}" value="${esc(p.value??'')}" aria-label="${esc(t('alerts.parameter.value',{name:p.name}))}"></label>`).join('');
 return `<div class="authoring-parameters">${items}<button type="button" class="btn editor-small" ${legacy?`disabled title="${esc(t('alerts.legacy.noParameters'))}"`:'data-a="alertAddParameter"'}>${phrase`Add parameter`}</button></div>`;
}
function legacyPicker(u,f){
 const q=u.queries||{status:'idle',items:[]},current=f.query?.id||'';
 const options=q.status==='ready'?[['',t('alerts.legacy.choose')],...q.items.map(x=>[x.id,x.name])]:[['',t(q.status==='error'?'alerts.legacy.error':'alerts.legacy.loading')]];
 if(current&&!options.some(([id])=>id===current))options.push([current,current]);
 return `<div class="alert-legacy-query"><span>${esc(t('alerts.legacy.query'))}</span>${selectOf(t('alerts.legacy.query'),'alertLegacyQuery',options,current,q.status==='ready'?'':'disabled')}${q.status==='error'?`<span role="alert">${esc(q.error)}</span>`:''}</div>`;
}
function leftPanel(u){
 if(!u.left)return '';
 const collapsed=panelCollapsed('editor-left'),close=`<button type="button" class="icon-btn" data-a="alertLeft" data-value="${u.left}" aria-label="${esc(t('alerts.panel.closeSide'))}">${ic('close')}</button>`,resize={key:'editor-left',varName:'--left-panel-width',offset:40,min:200,max:500,cls:'editor-resizer'},handle={key:'editor-left',cls:'editor-handle',label:'side panel'};
 if(u.left==='catalog')return catalogTree({mode:'editor',cls:'editor-inner-panel',close,refreshAction:'alertCatalogRefresh',resize,handle,collapsed,menuAction:'alertTreeMenu'});
 return workspaceEditorPanel({cls:'editor-inner-panel',attrs:'',close,resize,handle,collapsed,activeId:u.selected?.id});
}
function sidePanel(u,isNew,configured){
 if(u.side==='versions')return versionsPanel(u);
 if(u.side==='info')return infoPanel(u,{scheduleLabel});
 if(u.side==='comments')return commentsPanel(u);
 return u.side==='alert'?panel(u,isNew,configured):'';
}
// The alert in the SQL Editor frame (tab, rails, toolbar, code, Output) with the Alert panel on the right, as in the reference product.
function authoringPane(u){
 const isNew=u.mode==='new',a=u.selected,f=formFor(u),r=u.run,legacy=legacyOf(u),name=f.name;
 const key='alert:'+(isNew?'new':a.id)+':sql',w=u.editorWorkspace,sql=f.sql||'';
 const share=isNew?`<button type="button" class="btn primary editor-small alert-ic alert-ic-share" aria-label="${phrase`Share`}" disabled aria-disabled="true" title="${esc(t('alerts.createFirst'))}">${phrase`Share`}</button>`:`<button type="button" class="btn primary editor-small alert-ic alert-ic-share" aria-label="${phrase`Share`}" data-a="ishareOpenItem" data-kind="alert" data-id="${esc(a.id)}" data-name="${esc(a.name)}" data-link="#/alerts?id=${encodeURIComponent(a.id)}">${phrase`Share`}</button>`;
 const pool=computeInfo.pools().find(p=>p.id===f.warehouseId),connectLabel=pool?pool.name:computeInfo.label();
 const top=`<div class="authoring-toolbar alert-toolbar-top"><span class="spacer"></span><button type="button" class="icon-btn" data-a="alertMenu" data-menu="open" aria-haspopup="menu" aria-label="${phrase`Open menu`}">${ic('more')}</button><button type="button" class="btn editor-small alert-ic alert-ic-connect" data-a="alertMenu" data-menu="connect" aria-haspopup="menu" aria-label="${esc(t('alerts.connect.label',{name:connectLabel}))}" title="${esc(connectLabel)}">${phrase`Connect`}</button><button type="button" class="btn editor-small alert-ic alert-ic-schedule" aria-label="${phrase`Schedule`}" data-a="alertSchedule">${phrase`Schedule`}</button><button type="button" class="btn editor-small alert-ic alert-ic-comments" aria-label="${phrase`Comments`}" data-a="alertSide" data-value="comments" aria-pressed="${u.side==='comments'}">${phrase`Comments`}</button>${share}</div>`;
 const running=r.status==='running',runText=u.limit1000?phrase('Run all (1000)'):t('alerts.run.all');
 const runRow=`<div class="authoring-toolbar query-toolbar alert-run-row"><div class="run-group"><button type="button" class="btn primary editor-small" data-a="alertRun" ${running?'disabled':''}>${ic('play')}${running?phrase('Running...'):esc(runText)}</button><button type="button" class="btn primary editor-small" data-a="alertMenu" data-menu="run" aria-haspopup="menu" aria-label="${phrase`Run query menu`}">${ic('chevron')}</button></div>${r.status==='ready'?`<span class="alert-run-status"><span class="alert-run-ok" aria-hidden="true">✓</span> ${esc(ago(r.at))} (${Math.max(1,Math.round(r.ms/1000))}s)</span>`:''}<span class="spacer"></span><button type="button" class="text-link editor-generate" ${OFF}>${ic('Tess Code')}${phrase`Generate`}</button></div>`;
 const tutorial=`<div class="alert-tutorial" ${sql?'hidden':''}><div class="alert-tutorial-step left">${ARROW}<h3>${phrase`1. Write and run a query`}</h3><p>${phrase`Query data to view results.`}</p></div><div class="alert-tutorial-step right">${ARROW}<h3>${phrase`3. Schedule the alert`}</h3><p>${phrase`Add a schedule so that the alert is evaluated periodically.`}</p></div></div>`;
 const code=`${legacy?legacyPicker(u,f):''}<div class="query-code"><div class="code-host" data-editor-key="${esc(key)}" data-editor-label="${phrase`Alert query editor content`}"></div><div class="editor-placeholder" ${sql||legacy?'hidden':''}>${phrase`Start typing or`} <button type="button" class="text-link" ${OFF}>${phrase`generate`}</button> ${phrase`with AI (Ctrl + I)...`}</div>${legacy?'':tutorial}</div>`;

 const heading=w?.splitId?`<header class="editor-pane-heading"><button type="button" data-a="alertFocus" data-id="${esc(u.editorId)}">${resourceTypeIcon('Alert')}<span>${esc(name)}</span></button><button type="button" class="icon-btn" data-a="alertCloseSplit" aria-label="${esc(t('alerts.split.close'))}">${ic('close')}</button></header>`:'';
 return `<section class="authoring-center authoring-pane ${w?.activeId===u.editorId?'focused-pane':''}" data-alert-session="${esc(u.editorId)}" aria-label="${phrase`${esc(name)} editor`}">${heading}${top}${runRow}${code}${parameters(u,legacy)}${u.output?output(u):''}</section>`;
}
function authoring(u){
 const w=u.editorWorkspace,isNew=u.mode==='new',f=formFor(u),name=f.name;
 const sessions=w?w.order.map(id=>w.sessions.get(id)).filter(Boolean):[u];
 const tabs=`<div class="authoring-tabs"><span class="authoring-context">${ic('SQL Editor')}${phrase`SQL Editor`}</span><div class="authoring-tab-list" role="tablist" aria-label="${phrase`Open files`}">${sessions.map(session=>{
  const active=session===u,label=String(formFor(session).name||session.selected?.name||''),id=session.editorId;
  return `<div class="authoring-tab alert-tab ${active?'active':''}" data-alert-session="${esc(id)}">${active?`<div role="tab" aria-selected="true" class="alert-tab-main">${resourceTypeIcon('Alert')}<input class="alert-tab-title" aria-label="${phrase`Alert name`}" data-in="alertName" data-focus="alert-name" maxlength="200" value="${esc(label)}">${skip(phrase('Suggest a title'),ic('Tess Code'))}</div>`:`<button type="button" role="tab" aria-selected="false" class="alert-tab-main" data-a="alertTabSelect" data-id="${esc(id)}">${resourceTypeIcon('Alert')}<span>${esc(label)}</span></button>`}<button type="button" class="icon-btn" data-a="alertCloseTab" data-id="${esc(id)}" aria-label="${phrase`Close ${esc(label)}`}">${ic('close')}</button></div>`;
 }).join('')}</div><button type="button" class="icon-btn" data-a="alertMenu" data-menu="create" aria-haspopup="menu" aria-label="${phrase`Create new`}">${ic('New')}</button><button type="button" class="icon-btn" data-a="alertSplit" aria-label="${phrase`Add split view`}">${ic('split')}</button><button type="button" class="icon-btn" data-a="alertMenu" data-menu="tab" aria-haspopup="menu" aria-label="${phrase`Tab actions`}">${ic('more')}</button></div>`;
 const visible=w?visibleAlertEditors(w).filter(session=>session.status==='ready'):[u];
 const center=`<div class="authoring-panes ${w?.splitId?'is-split':''} ${w?.vertical?'is-vertical':''}">${visible.map(authoringPane).join('')}</div>`;
 const left=`<aside class="editor-left-rail">${rail('folder',phrase('Workspace'),'alertLeft','workspace',u.left==='workspace')}${rail(phrase('Catalog'),phrase('Catalog'),'alertLeft','catalog',u.left==='catalog')}</aside>`;
 const right=`<aside class="editor-right-rail"><button type="button" class="icon-btn" data-a="editorHideNav" aria-label="${phrase`Hide top navigation bar`}">${ic('navHide')}</button>${rail(phrase('Version history'),phrase('Version history'),'alertSide','versions',u.side==='versions')}<button type="button" class="icon-btn alert-rail-active" data-a="alertPanel" aria-label="${phrase`Alert`}" aria-pressed="${u.side==='alert'}">${ic('Alerts')}</button>${rail(phrase('Info'),phrase('Info'),'alertSide','info',u.side==='info')}${skip('Tess Code',ic('Tess Code'))}<span class="spacer"></span>${u.output?'':`<button type="button" class="icon-btn" data-a="alertOutput" aria-label="${phrase`Open bottom panel`}">${ic('output')}</button>`}</aside>`;

 const note=u.note?`<div class="${u.note.ok?'alert-note':'alert-error'}" role="${u.note.ok?'status':'alert'}">${esc(u.note.text)}</div>`:'';
 const width=panelWidth('editor-left',200,500),side=sidePanel(u,isNew,!isNew||u.run.status==='ready'&&u.run.columns.length>0).replace('<aside ',`<aside data-alert-session="${esc(u.editorId)}" `);
 return authoringFrame({style:width?`--left-panel-width:${width}px`:'',classes:`alert-authoring query-authoring${u.side?' alert-panel-open':''}${u.left&&!panelCollapsed('editor-left')?' left-panel-open':''}`,tabs:tabs+note,body:left+leftPanel(u)+center+side+right});
}
const longDate=iso=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleDateString(intlLocale(),{year:'numeric',month:'long',day:'numeric'}):'—';
const destinationName=(u,id)=>(u.destinations?.items||[]).find(x=>x.id===id)?.name||id;
function viewHistory(u){
 const h=u.history,a=u.selected,hf=u.historyFilters||{},params=Object.keys(a.parameters||{}).length,head=`<thead><tr><th>${phrase`Evaluated at`}</th><th>Status</th><th>${phrase`Param count`}</th><th>${phrase`Notified destinations`}</th><th>${phrase`Failed destinations`}</th><th>${phrase('Run##noun')}</th></tr></thead>`;
 const statuses=[['',t('alerts.history.allStatuses')],['ok','OK'],['triggered',phrase('Triggered')],['error',phrase('Error')],['pending',phrase('Pending')]];
 const filters=`<div class="alert-view-filters">${selectOf(phrase('Status'),'alertHistoryStatus',statuses,hf.status||'')}<label>${esc(t('alerts.history.start'))} <input type="datetime-local" aria-label="${phrase('Start##date')}" data-in="alertHistoryFrom" value="${esc(hf.from||'')}"></label><label>${esc(t('alerts.history.end'))} <input type="datetime-local" aria-label="${phrase`End`}" data-in="alertHistoryTo" value="${esc(hf.to||'')}"></label>${hf.status||hf.from||hf.to?`<button type="button" class="text-link" data-a="alertHistoryClear">${esc(t('alerts.history.clear'))}</button>`:''}</div>`;
 if(h.status==='loading')return filters+skeleton(phrase('Loading evaluation history'));
 if(h.status==='error')return filters+`<p role="alert" class="alert-error">${esc(h.error)}</p>`;
 if(!h.items.length&&(hf.status||hf.from||hf.to))return filters+`<table class="alert-view-table">${head}</table><div class="alert-view-empty" role="status"><strong>${esc(t('alerts.history.noMatch'))}</strong></div>`;
 if(!h.items.length)return filters+`<table class="alert-view-table">${head}</table><div class="alert-view-empty" role="status"><strong>${phrase`No runs yet`}</strong><p>${phrase`Once the alert runs, evaluation details will show here. Wait for the alert to run, or run the alert below.`}</p><button class="btn" data-a="alertRunNow" ${u.busy?'disabled':''}>${phrase`Run now`}</button></div>`;
 // People of Notify count as notified or failed like the destinations (one email to all of them).
 const sent=x=>[...(x.users||[]).map(p=>({...p,label:personLabel(p.subjectId)})),...(x.destinations||[]).map(d=>({...d,label:destinationName(u,d.destinationId)}))];
 const delivered=x=>{const ok=sent(x).filter(d=>!d.errorCode);return ok.length?ok.map(d=>d.label).join(', '):x.notified?phrase('In product'):'—';};
 const failed=x=>{const bad=sent(x).filter(d=>d.errorCode);return bad.length?bad.map(d=>`${d.label} (${d.errorCode})`).join(', '):'—';};
 return filters+`<div class="alert-history-scroll" tabindex="0" aria-label="${phrase`Evaluation history`}"><table class="alert-view-table">${head}<tbody>${h.items.map(x=>{const [label,tn]=HIST[x.status]||[x.status,'default'];return `<tr><td>${esc(when(x.finishedAt||x.scheduledAt))}</td><td><span class="alerts-state alerts-state-${tn}">${esc(label)}</span>${x.errorCode?`<div class="alert-history-message">${esc(ERRORS[x.errorCode]?.()||x.errorCode)}</div>`:''}</td><td>${params}</td><td>${esc(delivered(x))}</td><td>${esc(failed(x))}</td><td>${x.runId?`<a href="#/runs?id=${encodeURIComponent(x.runId)}">${esc(x.runId)}</a>`:'—'}</td></tr>`;}).join('')}</tbody></table></div>${h.nextCursor?`<button class="btn" data-a="alertHistoryMore">${phrase`Load more evaluations`}</button>`:''}`;
}
const aggregated=(aggregation,column)=>!aggregation||aggregation==='first'?phrase`First value of ${column}`:t('alerts.view.of',{aggregation:aggregationLabel(aggregation),column});
function frequencyText(n){if(!n||n.frequency==='once'||!n.frequency)return phrase('Once');if(n.frequency==='always')return t('alerts.notify.always');return t('alerts.view.atMost',{every:every(n.retriggerSeconds||3600).replace(/^Every /,'')});}
function viewPage(u){
 const a=u.selected,label=stateLabel(a),paused=a.state==='paused',busy=u.busy,last=(u.history.items||[])[0],c=a.condition,n=a.notification;
 const note=u.note?`<div class="${u.note.ok?'alert-note':'alert-error'}" role="${u.note.ok?'status':'alert'}">${esc(u.note.text)}</div>`:'';
 const row=(k,v)=>`<div class="alert-view-row"><dt>${k}</dt><dd>${v}</dd></div>`;
 const threshold=NO_VALUE.includes(c.operator)?'':c.threshold?`<span class="alert-view-pill">${esc(aggregated(c.threshold.aggregation,c.threshold.column))}</span>`:`<span class="alert-view-pill">${esc(value(c.value))}</span>`;
 const destinations=[...(n?.users||[]).map(personLabel),...(n?.destinations||[]).map(id=>destinationName(u,id))].join(', ')||'—';
 const runAs=esc(a.runAsLabel||a.owner||'—')+` <button class="icon-btn" aria-label="${phrase`Edit run as`}" data-a="alertRunAs">✎</button>`;
 const query=ownSql(a)?'':`<a href="#/editor?id=${encodeURIComponent(a.query.id)}">${phrase`Open ${esc(a.query.id)}`}</a> · ${phrase`version ${esc(a.query.version)}`}`;
 return `<section class="alert-view"><nav class="alert-view-crumbs" aria-label="${phrase`Breadcrumb`}"><a href="#/alerts" data-a="alertList">${phrase`Alerts`}</a><span class="alert-new-sep">${queriesIcon('right')}</span></nav><header class="alert-view-header"><h1>${esc(a.name)}</h1><span class="alerts-state alerts-state-${tone[label]||'default'}">${esc(label)}</span>${favoriteButton(u,a,'icon-btn alert-view-favorite')}<span class="spacer"></span><button class="icon-btn" aria-label="${phrase`Alert actions`}" data-a="alertMenu" data-menu="actions" aria-haspopup="menu">•••</button><button class="btn" data-a="alertSchedule">${phrase`Schedule`}</button><button class="btn" data-a="alertRunNow" ${busy?'disabled':''}>${phrase`Run now`}</button><button class="btn" data-a="alertEdit">${phrase`Edit`}</button><button class="btn primary" data-a="ishareOpenItem" data-kind="alert" data-id="${esc(a.id)}" data-name="${esc(a.name)}" data-link="#/alerts?id=${encodeURIComponent(a.id)}">${phrase`Share`}</button></header>${note}<section class="alert-view-card"><h2>${phrase`Condition`}</h2><div class="alert-view-condition"><span class="alert-view-pill">${esc(aggregated(c.aggregation,c.column))}</span><span class="alert-view-pill">${esc(operatorLabel(c.operator))}</span>${threshold}</div><details class="alert-view-query"><summary>${phrase`Query`}</summary><div class="alert-code"><span aria-hidden="true">1</span><textarea spellcheck="false" readonly aria-label="${phrase`Alert query`}">${esc(u.sql||'')}</textarea></div>${query}</details></section><section class="alert-view-card"><h2>${phrase`History`}</h2>${viewHistory(u)}</section><section class="alert-view-about"><h3>${phrase`About this alert`}</h3><dl>${row(phrase('Owner'),esc(a.owner||'—'))}${row(phrase('Run As'),runAs)}${row(phrase('Created on'),esc(longDate(a.createdAt)))}${row(phrase('Schedule'),esc(scheduleLabel(a.schedule))+(a.schedule.startAt&&!a.schedule.quartzCron?phrase`, starting ${esc(when(a.schedule.startAt))}`:'')+' <button class="btn" data-a="'+(paused?'alertResume':'alertPause')+'" '+(busy?'disabled':'')+'>'+(busy&&busy!=='run'?phrase('Working…'):paused?phrase('Resume schedule'):phrase('Pause schedule'))+'</button>')}${row(phrase('Next evaluation'),paused?phrase('Paused'):esc(when(a.nextEvaluationAt)))}</dl><h3>${phrase`Latest status`}</h3><p><span class="alerts-state alerts-state-${tone[label]||'default'}">${esc(label)}</span>${last?phrase` on ${esc(when(last.finishedAt||last.scheduledAt))}`:''}</p><h3>${phrase`Notifications`}</h3><dl>${row(phrase('Notification frequency'),esc(frequencyText(n)))}${row(esc(t('alerts.view.destinations')),esc(destinations))}</dl><h3>${phrase`Advanced`}</h3><dl>${row(phrase('Notify on OK'),n?.notifyOnOk?esc(t('alerts.view.enabled')):phrase('Disabled'))}${row(phrase('Empty result state'),esc(String(a.emptyResultState||'error').toUpperCase()))}${row(phrase('Template'),n?.template?esc(t('alerts.template.custom',{subject:n.template.subject})):phrase('Set to default notification template'))}</dl></section></section>`;
}
export function pageAlertEditor(u={}){
 if(!u.real||u.status==='loading')return '<div class="alert-editor-loading" role="status">'+skeleton(phrase('Loading alert'))+'</div>';
 if(u.mode==='new')return authoring(u);
 if(u.status==='error'||!u.selected)return `<div class="alert-editor-loading" role="alert">${esc(u.error||phrase('This alert is unavailable.'))}<button class="btn" data-a="alertRetry">${phrase`Try again`}</button><button class="btn" data-a="alertList">${phrase`Alerts`}</button></div>`;
 return u.view==='edit'?authoring(u):viewPage(u);
}
