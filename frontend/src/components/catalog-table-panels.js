import {esc} from '../core/utils.js';
import {skeleton} from '../shell/skeletons.js';
import {ic} from '../core/icons.js';
import {phrase, intlLocale, agoText} from '../core/i18n.js';

export const CATALOG_TABLE_PANEL_TABS=Object.freeze(['Details','Permissions','History','Lineage','Insights','Quality']);

const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function scalar(value,{json=false}={}){
 if(value===undefined)return '—';
 if(json)return esc(JSON.stringify(value)??'—');
 return value===null?'—':esc(typeof value==='object'?JSON.stringify(value):String(value));
}
function aboutValue(value){
 if(!record(value))return scalar(value);
 const entries=Object.entries(value);
 return entries.length?`<dl class="catalog-details-kv">${entries.map(([key,item])=>`<div><dt>${esc(key)}</dt><dd>${scalar(item)}</dd></div>`).join('')}</dl>`:`<span class="catalog-details-muted">${phrase`(empty)`}</span>`;
}
function propertyGroups(properties,expandedGroups){
 if(!record(properties))return `<span class="catalog-details-muted">${phrase`Not available`}</span>`;
 const entries=Object.entries(properties),expanded=expandedGroups instanceof Set?expandedGroups:Array.isArray(expandedGroups)?new Set(expandedGroups):new Set(entries.map(([key])=>key));
 if(!entries.length)return '<code class="catalog-details-json-empty">{}</code>';
 return `<ul class="catalog-details-json" aria-label="${phrase`Property groups`}">${entries.map(([group,values],index)=>{
  const groupId=`catalog-details-group-${index}`,open=expanded.has(group),leaves=record(values)?Object.entries(values):null;
  return `<li class="catalog-details-json-group"><button class="catalog-details-group-toggle" data-a="catalogDetailsGroup" data-value="${esc(group)}" aria-expanded="${open}" aria-controls="${groupId}">${ic('chevron')}<span class="catalog-details-json-key">${esc(group)}:</span></button><div id="${groupId}" ${open?'':'hidden'}>${leaves?`<ul class="catalog-details-json-leaves">${leaves.map(([key,value])=>`<li><span class="catalog-details-json-key">${esc(key)}:</span> <span class="catalog-details-json-value">${scalar(value,{json:true})}</span></li>`).join('')||'<li class="catalog-details-muted">{}</li>'}</ul>`:`<div class="catalog-details-json-value">${scalar(values,{json:true})}</div>`}</div></li>`;
 }).join('')}</ul>`;
}
// Supplied values only: no captured storage paths, identities, timestamps or users are embedded.
export function catalogTableDetails(details={},ui={}){
 const about=Array.isArray(details.about)?details.about.filter(row=>row&&typeof row==='object'):[];
 return `<div class="catalog-details">${details.note?`<p class="catalog-details-note">${esc(details.note)}</p>`:''}<section class="catalog-details-card" aria-labelledby="catalog-details-about-heading"><h2 id="catalog-details-about-heading" class="catalog-details-card-heading">${phrase`About this table`}</h2>${about.length?`<dl class="catalog-details-about">${about.map(row=>`<div class="catalog-details-row"><dt>${esc(row.label)}</dt><dd>${aboutValue(row.value)}</dd></div>`).join('')}</dl>`:`<p class="catalog-details-missing">${phrase`Table details are not available.`}</p>`}</section><section class="catalog-details-card catalog-details-properties" aria-labelledby="catalog-details-properties-heading"><h2 id="catalog-details-properties-heading" class="catalog-details-card-heading">${phrase`Properties`}</h2><div class="catalog-details-row"><span class="catalog-details-property-label">${phrase`Properties`}</span><div class="catalog-details-properties-value">${propertyGroups(details.properties,ui.expandedGroups)}</div></div></section></div>`;
}

const stamp=value=>{const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}):'—';};
const ago=value=>{const t=Date.parse(value);if(!Number.isFinite(t))return '—';const m=Math.max(0,Math.round((Date.now()-t)/60000));if(m<1)return phrase('just now');if(m<60)return agoText(m,'minute');const h=Math.round(m/60);if(h<24)return agoText(h,'hour');const d=Math.round(h/24);return agoText(d,'day');};
const HISTORY_COLUMNS=[phrase('Version'),'Timestamp',phrase('User Id'),phrase('Username'),phrase('Operation'),phrase('Operation Parameters'),'Job','Notebook',phrase('Cluster Id'),phrase('Read Version'),phrase('Operation Metrics'),phrase('Isolation Level'),phrase('Is Blind Append'),phrase('User Metadata'),phrase('Engine Info')];
const OPERATIONS={create:'CREATE TABLE',append:'WRITE',overwrite:'REPLACE TABLE',schema_change:'SET TBLPROPERTIES'};
function historyCells(row){
 const metrics=[row.rowCount!=null?'numOutputRows: '+row.rowCount:'',row.byteCount!=null?'numOutputBytes: '+row.byteCount:''].filter(Boolean).join(', ');
 return [row.version,stamp(row.committedAt),row.actor,row.actor,row.operation?OPERATIONS[row.operation]||row.operation:null,row.snapshot?'snapshot: '+row.snapshot:null,row.producerRun,null,null,null,metrics||null,null,row.operation==='append'?'true':row.operation?'false':null,null,null];
}
export function catalogTableHistory(history,ui={}){
 const rows=history?.items||[];
 return `<div class="catalog-table-history"><div class="catalog-table-scroll" role="region" aria-label="${phrase`Table history`}" tabindex="0"><table><thead><tr>`+HISTORY_COLUMNS.map(name=>'<th scope="col">'+esc(name)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+historyCells(row).map(value=>'<td>'+(value===null||value===undefined||value===''?'':esc(String(value)))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'+(rows.length?'':`<p class="catalog-empty" role="status">${phrase`No history available for this table.`}</p>`)+(history?.nextCursor?'<div class="catalog-table-history-more"><button class="btn" data-a="catalogHistoryMore" '+(ui.historyLoading?'disabled':'')+'>'+(ui.historyLoading?phrase('Loading…'):phrase('Load more'))+'</button></div>':'')+'</div>';
}
export function popularityBars(value){
 const filled=value===null||value===undefined?0:value<=0?0:Math.min(4,Math.ceil(value/25));
 return `<span class="catalog-popularity" role="img" aria-label="${phrase`Popularity`}" title="`+(value===null||value===undefined?phrase('No usage data'):phrase`Popularity ${Math.round(value)} of 100`)+'">'+[3,6,9,12].map((h,i)=>'<span class="'+(i<filled?'on':'')+'" style="height:'+h+'px"></span>').join('')+'</span>';
}
function usageChart(days){
 const W=520,H=150,L=28,B=22,T=8,n=days.length||30,max=Math.max(2,...days.map(d=>d.reads)),top=Math.ceil(max),step=top>6?Math.ceil(top/4):top>2?1:0.5,ticks=[];
 for(let v=0;v<=top+1e-9;v+=step)ticks.push(v);
 const bw=(W-L)/n,y=v=>T+(H-T-B)*(1-v/(ticks[ticks.length-1]||1));
 const label=d=>{const t=new Date(d+'T00:00:00');return Number.isFinite(t.getTime())?t.toLocaleDateString(intlLocale(),{month:'short',day:'numeric'}):d;};
 return '<svg class="catalog-insights-chart" viewBox="0 0 '+W+' '+H+`" role="img" aria-label="${phrase`Table usage in the last 30 days`}"><g class="grid">`+ticks.map(v=>'<line x1="'+L+'" x2="'+W+'" y1="'+y(v)+'" y2="'+y(v)+'"/><text x="'+(L-6)+'" y="'+(y(v)+4)+'" text-anchor="end">'+v+'</text>').join('')+'</g>'+days.map((d,i)=>d.reads>0?'<rect x="'+(L+i*bw+1)+'" y="'+y(d.reads)+'" width="'+Math.max(1,bw-2)+'" height="'+(y(0)-y(d.reads))+'"><title>'+esc(label(d.date))+': '+d.reads+'</title></rect>':'').join('')+[0,7,14,21].filter(i=>i<days.length).map(i=>'<text class="tick" x="'+(L+i*bw+bw/2)+'" y="'+(H-6)+'" text-anchor="middle">'+esc(label(days[i].date))+'</text>').join('')+'</svg>';
}
const insightsIcon='<svg class="catalog-table-observed-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>';
export function catalogTableInsights(insights){
 const users=insights?.frequentUsers||[],queries=insights?.recentQueries||[],empty=text=>'<div class="catalog-insights-empty">'+insightsIcon+'<p>'+text+'</p></div>';
 const glyph=d=>'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+d+'</svg>';
 const icons={'Frequent users':glyph('<circle cx="8" cy="5.5" r="2.5"/><path d="M3 14c.6-2.6 2.6-4 5-4s4.4 1.4 5 4"/>'),'Frequent dashboards':glyph('<rect x="2.5" y="2.5" width="11" height="11" rx="1"/><path d="M2.5 7h11M7 7v6.5"/>'),'Frequent notebooks':glyph('<rect x="3.5" y="2" width="9" height="12" rx="1"/><path d="M6 2v12"/>'),'Frequent joined tables':glyph('<rect x="2.5" y="2.5" width="11" height="11" rx="1"/><path d="M2.5 6.5h11M2.5 10h11M6.5 6.5v7"/>'),'Frequent queries':glyph('<path d="M4 2.5h5.5L12 5v8.5H4z"/><path d="M6 8.5l1.5 1.5L6 11.5M8.5 11.5H10"/>')};
 const card=(title,body)=>'<section class="catalog-insights-card"><h4>'+(icons[title]||'')+phrase(title)+'</h4>'+body+'</section>';
 return `<div class="catalog-table-insights"><section class="catalog-insights-usage"><h4>${phrase`Table usage in the last 30 days`}</h4>`+usageChart(insights?.dailyReads||[])+'</section><div class="catalog-insights-grid">'
  +card('Frequent users',users.length?'<ul>'+users.map(u=>'<li><strong>'+esc(u.subjectId)+'</strong><span class="catalog-table-muted">'+phrase`Ran ${u.reads} ${u.reads===1?'query':'queries'}`+'</span></li>').join('')+'</ul>':empty(phrase('No users in the last 30 days')))
  +card('Frequent dashboards',empty(phrase('No dashboards used this table in the last 30 days')))
  +card('Frequent notebooks',empty(phrase('No notebooks used this table in the last 30 days')))
  +card('Frequent joined tables',empty(phrase('No tables were joined to this one in the last 90 days')))
  +card('Frequent queries',queries.length?'<ul>'+queries.map(q=>'<li><a class="text-link" href="#/editor?id='+encodeURIComponent(q.queryId||'')+'">'+esc(q.queryId||phrase('Query'))+'</a><span class="catalog-table-muted">'+esc(q.subjectId)+' · '+esc(ago(q.createdAt))+'</span></li>').join('')+'</ul>':empty(phrase('No queries were made against this table in the last 30 days')))
  +'</div>'+(insights?.truncated?`<p class="catalog-table-muted">${phrase`Only part of the usage was counted.`}</p>`:'')+'</div>';
}

/**
 * * state: {status:'loading'|'error'|'success'|'unavailable', error?:string|Error,
 * tableId?:string, canRetry?:boolean, details?:{about:[{label,value}],properties,note},
 * ui?:{expandedGroups:Set<string>|string[]}}. Details
 * group callback: catalogDetailsGroup, dataset.value is the literal top-level group. Retry
 * callback: catalogTablePanelRetry; dataset.tab and dataset.id identify the request.
 * Unsupported tabs return null so the parent can retain Overview/Sample Data rendering. No
 * store reads, mutation, HTML payload insertion, permission or read-only inference.
 */
export function catalogTablePanel(tab,state={}){
 if(!CATALOG_TABLE_PANEL_TABS.includes(tab))return null;
 const live=((tab==='History'&&(state.ui?.history||state.ui?.historyError))||(tab==='Insights'&&(state.ui?.insights||state.ui?.insightsError)));
 const status=state.status==='loading'?'loading':state.status==='error'?'error':live&&state.ui[tab.toLowerCase()+'Error']?'error':live?'success':tab==='Details'&&record(state.details)&&state.status!=='unavailable'?'success':'unavailable';
 let body;
 if(status==='loading')body=skeleton(phrase`Loading ${phrase(tab).toLowerCase()}`);
 else if(status==='error'){
  const message=typeof state.ui?.[tab.toLowerCase()+'Error']==='string'?state.ui[tab.toLowerCase()+'Error']:typeof state.error==='string'?state.error:typeof state.error?.message==='string'?state.error.message:phrase('Please try again.');
  body=`<div class="catalog-table-panel-message" role="alert"><h2>${phrase`Unable to load ${esc(phrase(tab).toLowerCase())}`}</h2><p>${esc(message)}</p>${state.canRetry?`<button class="btn" data-a="catalogTablePanelRetry" data-tab="${esc(tab)}" data-id="${esc(state.tableId||'')}">${phrase`Try again`}</button>`:''}</div>`;
 }else if(status==='success'&&tab==='Details')body=catalogTableDetails(state.details,state.ui||{});
 else if(status==='success'&&live&&tab==='History')body=catalogTableHistory(state.ui.history,state.ui);
 else if(status==='success'&&live&&tab==='Insights')body=catalogTableInsights(state.ui.insights);
 else body=`<div class="catalog-table-panel-message" role="status"><h2>${esc(phrase(tab))}</h2><p>${phrase`This view is not available for this table.`}</p></div>`;
 return `<section class="catalog-table-panel" data-catalog-panel="${tab.toLowerCase()}" data-panel-status="${status}" aria-label="${esc(phrase(tab))}" aria-busy="${status==='loading'}">${body}</section>`;
}
