// DAT-8/DAT-9: Object Explorer. Home (saved explorations and lists in folders, object types) and one exploration engine for every object type:
// property filters, charts by any property (up to 8), search around by link, batch actions, comparison, export and open in Quiver.
import {esc} from '../core/utils.js';
import {phrase, t as tr} from '../core/i18n.js';
import {markingBadges} from '../components/marking-badges.js';
import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {T} from '../core/foundry-strings.js';
import {DX} from '../data/dx-lumina.js';
import {D,allTypes,typeById,typeCount,val,objId,objTitle,linksOf} from '../services/dx-data.js';
import {xs,exploreRows,chartData,hasFilter,filterText,opName,restore,isNum,isKeyProp,isMeasure,foldText,measureOf} from '../services/dx-explore.js';
import {realObjects,realState} from '../services/dx-real.js';
import {setKey} from '../services/explorations-api.js';
import {ensureFound,foundFor,partialText,setStatus} from '../services/explorer-found.js';
import {render} from '../shell/render.js';
import {describe} from './live-kit.js';
import {interfaceState} from '../services/ontology-interfaces-api.js';
import {objectKeyOf} from '../services/object-links.js';
import {skeleton} from '../shell/skeletons.js';
import {interfaceObjects} from './ontology-interfaces.js';
import {actionsFor,actionBlocked,actionById} from '../services/dx-actions.js';
import {inlineEditing,optionText} from '../services/action-rules.js';
import {PARAMETER_TYPES} from '../services/actions-bodies.js';
import {dxi,typeIcon,tileStyle,statusBadge,searchBox,usd,dtFull,formatted,shownProps,num,propNum,objLink,bar,empty,ibtn,menuBtn,menuItem} from './dx-kit.js';
import {explorationsMenu,listsMenu} from './dx-menus.js';
import {openInMenu,pageTypeGraph,typeGraphLink} from './dx-lineage.js';
import '../core/foundry-strings-lineage.js';

const t=T.ex;
const displayTotal=n=>n==null?'—':num(n);
const DXE=()=>DX.explorer;
// Property date shows the year (historical accretion needs it); currency only where the property has value formatting (the demo keeps its heuristic).
const fmt=(p,v)=>v==null||v===''?'—':isKeyProp(p)?esc(v):formatted(p,v)??((p.key==='status'||p.key==='situation')&&T.c.status[v]?statusBadge(v):!p.column&&p.type==='Decimal'&&/(price|value|total|amount|limit)/i.test(p.key)?usd(v):p.type==='Date'?dtFull(v):isNum(p)?(!p.column&&p.type==='Double'&&/rate/i.test(p.key)?Math.round(v*100)+'%':propNum(p,v)):esc(v));
const fmtMetric=(cd,v)=>v==null?'—':(cd.metric&&formatted(cd.metric,v))??(cd.metric&&!cd.metric.column&&/(price|value|total|amount|limit)/i.test(cd.metric.key)?usd(v):num(v));
/** Top number: total type without filter; with search or filter, the lines found. */
function headline(x,st,rows){
 // Real type with search or filter: the number only appears when the screen has all objects that marry (if not the count of a part).
 if(x.real){if(!(st.q||st.base||st.filters.length))return typeCount(x);return realObjects(x.id).status==='ready'&&setStatus(x.id,st)==='complete'?rows.length:null;}
 return st.q||st.base||st.filters.length?rows.length:typeCount(x);
}
// ---------- charts ----------
function chartBox(x,st,i){
 const spec=st.charts[i],cd=chartData(x.id,spec,exploreRows(x.id,st,spec.prop));
 const tools=`<span class="dx-wtools">${ibtn('gear',t.editChart,'dxExChartEdit',`data-i="${i}"`)}${st.charts.length>1?ibtn('trash',t.removeChart,'dxExChartDel',`data-i="${i}"`):''}</span>`;
 if(!cd)return `<section class="dx-box dx-chartbox"><header><h3>${esc(spec.prop)}</h3>${tools}</header><p class="dx-mute">${t.chartGone}</p></section>`;
 const title=cd.metric?t.sumBy(cd.metric.name,cd.prop.name):t.countBy(cd.prop.name);
 return `<section class="dx-box dx-chartbox"><header><h3>${esc(title)}</h3>${tools}</header>${cd.groups.length?`<ul class="dx-lbars">${cd.groups.map((g,gi)=>`<li><button data-a="dxExBar" data-i="${i}" data-g="${gi}" class="${hasFilter(st,cd.prop.key,g.filter)?'on':''}" title="${esc(t.drill)}"><span>${esc(g.label)}</span><em>${fmtMetric(cd,g.value)}</em>${bar((g.value??0)/cd.max*100)}</button></li>`).join('')}</ul>`:`<p class="dx-mute">${t.noObjects}</p>`}</section>`;
}
// Total and average with only objects that have value (empty does not count as zero, such as SQL and Foundry avg); without any value, "—".
const round2=v=>v==null?null:Math.round(v*100)/100;
function summaryBox(x,rows,tot){
 const np=x.props.find(isMeasure),m=np?measureOf(x.id,rows,np.key):null;
 return `<section class="dx-box"><header><h3>${t.summary}</h3></header><div class="dx-kpis"><div class="dx-kpi"><strong>${displayTotal(tot)}</strong><small>${t.matching}</small></div>${np?`<div class="dx-kpi"><strong>${fmt(np,round2(m.sum))}</strong><small>${esc(t.totalOf(np.name))}</small></div><div class="dx-kpi"><strong>${fmt(np,round2(m.avg))}</strong><small>${esc(t.avgOf(np.name))}</small></div>`:''}</div></section>`;
}
const charts=(x,st,rows,tot)=>`<div class="dx-charts">${summaryBox(x,rows,tot)}${st.charts.map((_,i)=>chartBox(x,st,i)).join('')}<button class="dx-add" data-a="dxExChartAdd" ${st.charts.length>=8?'disabled':''}>${dxi('plus')}${t.addChart} <small>(${st.charts.length}/8${st.charts.length>=8?' · '+t.max8:''})</small></button></div>`;
// No lines on the screen: "no one" only when nothing was left out; before that, he says he still looks or that he only looked at a part.
const noRows=(x,none)=>{const s=x.real?setStatus(x.id,xs(x.id)):'complete';return s==='complete'?none:esc(tr(s==='searching'?'explorer.searchingObjects':'explorer.noneLoaded'));};
// Type larger than the loaded set: it tells about how many objects the list and graphs speak. While they also arrive: sums and graphics change each part.
function partialNote(x,st){
 const s=x.real?setStatus(x.id,st):'complete',found=foundFor(x.id,st);
 if(!['more','error'].includes(s))return '';
 return `<div class="dx-banner info" role="status">${dxi(s==='error'?'warn':'search')}<span>${esc(s==='error'?describe(found.error):partialText(x.id,st))}</span></div>`;
}
// ---------- results ----------
function resultsList(x,rows,tot){
 return `<aside class="dx-box dx-reslist"><header><h3>${t.results} <span class="dx-count">${displayTotal(tot)}</span></h3></header><ul>${rows.slice(0,8).map(r=>`<li><a href="${objLink(x.id,objId(x,r))}">${dxi('doc')}<span>${esc(objTitle(x,r))} <small>${esc(objId(x,r))}</small></span></a></li>`).join('')||`<li class="dx-mute pad">${noRows(x,t.noResult)}</li>`}</ul><button class="dx-more" data-a="dxExMode" data-value="results">${t.viewAllResults} ${dxi('next')}</button></aside>`;
}
function tableCols(x){
 if(x.id==='order'){const c=['order_number','customer','supplier','total_value','promised_date','status'].map(k=>x.props.find(p=>p.key===k)).filter(Boolean);if(c.length)return c;}
 return shownProps(x.props).slice(0,6);
}
// Online editing (DAT-248, Foundry "inline edits"): per property, the Action published with online editing that changes it in this type (the
// first one in the order of the list). Type with Actions or offline edits does not edit online.
export function inlineActions(x){
 const out={};
 if(!x?.real)return out;
 for(const d of realState.definitions||[]){
  if(!d.inlineEdits||!d.parameters||d.archived)continue;
  const a=actionById(d.id),inline=inlineEditing(d);
  if(!a||actionBlocked(x,a)||inline.error||inline.typeId!==x.id)continue;
  for(const [prop,param] of Object.entries(inline.properties))out[prop]??={definition:d,param:d.parameters.find(p=>p.name===param),target:inline.target};
 }
 return out;
}
// Cell field: List of options turns selector; date and date and time use browser field; the rest is text.
export const inlineTyped=param=>PARAMETER_TYPES.includes(param?.column?.type);
export const inlineValue=(param,v)=>v==null?'':param.column.type==='timestamp'?String(v).slice(0,16):param.column.type==='date'?String(v).slice(0,10):String(v);
function inlineInput(p,edit,value){
 const label=esc(tr('actionRules.inlineValue',{property:p.name})),attrs=`data-in="dxExInlineVal" data-focus="ex-inline" aria-label="${label}"`,param=edit.param;
 if(param.allowedValues?.length)return `<select class="dx-input" ${attrs}>${param.allowedValues.map(o=>`<option ${optionText(o)===value?'selected':''}>${esc(optionText(o))}</option>`).join('')}</select>`;
 if(param.column.type==='boolean')return `<select class="dx-input" ${attrs}>${['true','false'].map(o=>`<option ${o===value?'selected':''}>${o}</option>`).join('')}</select>`;
 return `<input class="dx-input" ${attrs} type="${param.column.type==='date'?'date':param.column.type==='timestamp'?'datetime-local':'text'}" value="${esc(value)}">`;
}
function cell(x,st,inline,r,id,p,i){
 const shown=i===0?`<a href="${objLink(x.id,id)}">${esc(val(x.id,r,p.key))}</a>`:fmt(p,val(x.id,r,p.key)),edit=p.pk?null:inline[p.key];
 if(!edit)return `<span>${shown}</span>`;
 const name=edit.definition.displayName||edit.definition.id;
 if(st.inline?.id===id&&st.inline.prop===p.key)return `<span><form class="dx-inline-edit" data-submit="dxExInlineApply">${inlineInput(p,edit,st.inline.value)}<button class="btn primary dx-sm" type="submit">${esc(tr('actionRules.inlineApply'))}</button>${ibtn('close',T.c.cancel,'dxExInlineCancel')}</form></span>`;
 return `<span class="dx-cell-edit">${shown}${ibtn('edit',tr('actionRules.inlineEdit',{property:p.name,action:name}),'dxExInline',`data-id="${esc(id)}" data-prop="${esc(p.key)}"`)}</span>`;
}
// The table draws up to TABLE_ROWS lines (the whole set reaches 10000); selection, export and actions are valid for all who marry.
const TABLE_ROWS=500;
function table(x,st,rows){
 const cols=tableCols(x),ids=new Set(rows.map(r=>objId(x,r))),sel=st.sel.filter(id=>ids.has(id)),more=rows.length>TABLE_ROWS,inline=inlineActions(x);
 const acts=actionsFor(x.id),can=!acts.some(a=>actionBlocked(x,a));
 const batch=sel.length?`<span><strong>${sel.length}</strong> ${t.selectedN}</span>${menuBtn('apply',t.applyAction,acts.length?acts.map(a=>menuItem(a.name,'dxExApply',`data-id="${esc(a.id)}"`,{sub:a.status==='Draft'?t.draftAction:a.rule,disabled:a.status==='Draft'||actionBlocked(x,a)})).join(''):`<span class="dx-mute pad">${t.noActions}</span>`,{cls:'btn primary dx-sm',icon:'bolt'})}${!can?`<span class="dx-mute">${esc(t.blocked)}</span>`:''}${sel.length===1?`<a class="btn dx-sm" href="${objLink(x.id,sel[0])}">${t.openRecord}</a>`:''}<button class="btn dx-sm" data-a="dxExSelClear">${t.clearSel}</button>`:`<span class="dx-mute">${t.selectRow}</span>`;
 const all=rows.length&&sel.length===rows.length;
 return `<div class="dx-table-wrap"><div class="dx-tools">${batch}</div><div class="dx-table" style="--cols:32px ${cols.map(()=>'minmax(100px,1fr)').join(' ')}"><div class="dx-tr h"><span><input type="checkbox" data-in="dxExSelAll" ${all?'checked':''} aria-label="${t.selectAll}"></span>${cols.map(p=>`<span>${esc(p.name)}</span>`).join('')}</div>${rows.slice(0,TABLE_ROWS).map(r=>{const id=objId(x,r);return `<div class="dx-tr ${st.sel.includes(id)?'on':''}"><span><input type="checkbox" data-in="dxExSel" data-id="${esc(id)}" ${st.sel.includes(id)?'checked':''} aria-label="${esc(t.selectFor(id))}"></span>${cols.map((p,i)=>cell(x,st,inline,r,id,p,i)).join('')}</div>`;}).join('')||`<div class="dx-tr"><span class="dx-mute">${noRows(x,t.noObjects)}</span></div>`}</div>${more?`<p class="dx-mute pad">${esc(tr('explorer.tableFirst',{shown:num(TABLE_ROWS),total:num(rows.length)}))}</p>`:''}</div>`;
}
// ----------search around ----------
// Links of type with objects on the other side of the whole set (POST /v1/objects:around, requested when menu opens).
function aroundItems(x,rows){
 if(!linksOf(x.id).some(l=>l.from!==l.to))return `<span class="dx-mute pad">${t.noLinks}</span>`;
 if(DX.ui.menu!=='around')return '';
 const a=DXE().around;
 if(!a||a.key!==setKey(x.id,rows.map(r=>r.__oid||objId(x,r)))||a.status==='loading')return `<span class="dx-mute pad">${esc(tr('explorer.aroundLoading'))}</span>`;
 if(a.status==='error')return `<span class="dx-mute pad">${esc(a.error)}</span>`;
 if(!a.targets.length)return `<span class="dx-mute pad">${esc(tr('explorer.aroundNone'))}</span>`;
 return a.targets.map(g=>{const ot=typeById(g.typeId),name=g.direction==='incoming'&&g.link.inverse?g.link.inverse:g.link.name;return menuItem(ot?.plural||ot?.name||g.typeId,'dxExPivot',`data-link="${esc(g.link.id)}" data-dir="${g.direction}"`,{sub:`${name} · ${t.linkedN(g.ids.length)}`,disabled:!g.ids.length});}).join('');
}
// ---------- exploration ----------
function exploration(x,exp){
 const st=xs(x.id),rows=exploreRows(x.id,st),tot=headline(x,st,rows);
 const chips=st.filters.map(f=>{const p=x.props.find(q=>q.key===f.prop);return `<button class="dx-chip" data-a="dxExFilterDel" data-id="${esc(f.id)}" aria-label="${esc(t.removeFilter)}" title="${esc(t.removeFilter)}">${esc(p?.name||f.prop)} ${esc(opName(f.op))} ${esc(filterText(f,p))} ${dxi('close')}</button>`;}).join('');
 const around=menuBtn('around',t.searchAround,aroundItems(x,rows),{icon:'around'});
 const base=st.base?`<div class="dx-banner info">${dxi('around')}<span>${esc(st.base.label)}</span><button class="btn dx-sm" data-a="dxExBaseClear">${t.clearBase}</button>${st.base.from?`<a class="btn dx-sm" href="#/explorer?t=${esc(st.base.from)}">${t.backTo(typeById(st.base.from)?.plural||'')}</a>`:''}</div>`:'';
 return `<div class="dx-ex"><div class="dx-extabs"><span class="on" title="${esc(x.desc||'')}">${typeIcon(x)}${esc(x.name)}</span><a href="#/explorer?t=${esc(x.id)}" data-a="dxExNew" data-type="${esc(x.id)}">${dxi('plus')}${t.newExploration}</a><span class="grow"></span>${explorationsMenu(x.id,true)}${listsMenu(x.id,false)}</div>
 <div class="dx-exbar"><span class="dx-tile"${tileStyle(x)}>${typeIcon(x)}</span><strong title="${esc(x.desc||'')}">${esc(x.name)}</strong>${markingBadges('object-type',x.id)}${exp?`<span class="dx-badge gray">${esc(exp.name)}</span>`:''}${searchBox(st.q,t.searchObjects(x.plural||x.name),'dxExQuery','ex-q')}<span class="grow"></span><button class="btn" data-a="dxExShare" data-type="${esc(x.id)}">${dxi('share')}${T.c.share}</button><button class="btn primary" data-a="dxExSave" data-type="${esc(x.id)}">${T.c.save}</button></div>
 <div class="dx-exbar2"><button class="btn dx-sm" data-a="dxExFilterAdd" data-type="${esc(x.id)}">${dxi('filter')}${t.addFilter}</button>${chips}${st.filters.length>1?`<button class="dx-link" data-a="dxExFiltersClear">${t.clearFilters}</button>`:''}<span class="dx-badge info">${t.resultsN(displayTotal(tot))}</span><span class="grow"></span><span class="dx-seg"><button class="${st.mode==='explore'?'on':''}" data-a="dxExMode" data-value="explore">${dxi('bars')}${t.explore}</button><button class="${st.mode==='results'?'on':''}" data-a="dxExMode" data-value="results">${dxi('list')}${t.resultsTab}</button></span></div>
 <div class="dx-exbar2">${around}<a class="btn dx-sm" href="${typeGraphLink(x.id)}">${dxi('around')}${T.ln.tgOpen}</a>${openInMenu('type',x.id)}<button class="btn dx-sm" data-a="dxExCompare" data-type="${esc(x.id)}">${dxi('swap')}${t.compare}</button><button class="btn dx-sm" data-a="dxExQuiver" data-type="${esc(x.id)}">${t.openQuiver}</button><button class="btn dx-sm" data-a="dxExAuto" data-type="${esc(x.id)}">${t.createAuto}</button><button class="btn dx-sm" data-a="dxExExport" data-type="${esc(x.id)}">${dxi('download')}${T.c.export}</button></div>
 ${x.indexing?`<div class="dx-banner info">${dxi('clock')}<span>${tr('ontology.indexingNote')}</span></div>`:''}${partialNote(x,st)}${base}
 ${st.mode==='explore'?`<div class="dx-ex-body">${charts(x,st,rows,tot)}${resultsList(x,rows,tot)}</div>`:`<div class="dx-ex-body one">${table(x,st,rows)}</div>`}</div>`;
}
// ---------- home ----------
const savedCard=s=>`<div class="dx-card dx-savedcard"><a class="dx-savedlink" href="#/explorer?t=${esc(s.type)}&exp=${esc(s.id)}"><span class="dx-tile">${dxi(s.kind==='List'?'list':'search')}</span><span class="dx-card-t"><strong>${esc(s.name)}</strong><small>${esc(phrase(s.kind))}${s.n||s.ids?' · '+(s.ids?s.ids.length:s.n)+' '+T.c.objects:''}${typeById(s.type)?' · '+esc(typeById(s.type).name):''}</small></span></a>${ibtn('share',t.shareExp,'dxExShare',`data-id="${esc(s.id)}"`)}${ibtn('edit',t.renameExp,'dxExRename',`data-id="${esc(s.id)}"`)}${ibtn('trash',t.deleteExp,'dxExDelete',`data-id="${esc(s.id)}"`)}</div>`;
// Objects of all types found by the search of the server (title and text that the person reads, without accent), grouped by type in the order of relevance.
function foundSection(){
 const f=DXE().found,hq=(DXE().hq||'').trim();
 if(!hq)return '';
 const ready=f&&f.q===hq&&['ready','more'].includes(f.status);
 const head=`<h2 class="dx-label">${esc(tr('explorer.objects'))}${ready?` <span class="dx-count">${f.items.length}${f.nextCursor?'+':''}</span>`:''}</h2>`;
 if(f?.status==='error'&&f.q===hq)return head+`<p class="dx-mute">${esc(f.error)}</p>`;
 if(!ready)return head+skeleton(tr('explorer.searchingObjects'));
 if(!f.items.length)return head+`<p class="dx-mute">${esc(tr('explorer.noObjectMatch'))}</p>`;
 const groups=new Map();
 for(const row of f.items){const type=row.resourceId.slice(0,row.resourceId.indexOf(':'));(groups.get(type)||groups.set(type,[]).get(type)).push(row);}
 const card=(x,type,row)=>`<a class="dx-card dx-row" href="${esc(row.href)}"><span class="dx-tile"${tileStyle(x)}>${typeIcon(x)}</span><span class="dx-card-t"><strong>${esc(row.name)}</strong><small>${esc(objectKeyOf(type,row.resourceId))}</small></span></a>`;
 return head+[...groups].map(([type,rows])=>{const x=typeById(type);return `<h3 class="dx-label">${esc(x?.name||rows[0].description||type)} <span class="dx-count">${rows.length}</span></h3><div class="dx-cards">${rows.map(row=>card(x,type,row)).join('')}</div>`;}).join('')
  +(f.nextCursor?`<button class="dx-more" data-a="dxExFoundMore" ${f.status==='more'?'disabled':''}>${esc(tr('explorer.moreObjects'))} ${dxi('next')}</button>`:'');
}
const implementersOf=item=>realState.types.filter(type=>(type.raw?.interfaceImplementations||[]).some(x=>x.interface.id===item.ref.id&&x.interface.version===item.ref.version));
const interfaceHref=item=>`#/explorer?i=${encodeURIComponent(item.ref.id)}&version=${encodeURIComponent(item.ref.version)}`;
// Interfaces: each opens the exploration with objects of all types that implement it. Without readable interface, the section does not appear.
function interfacesSection(hq){
 const all=interfaceState.status==='ready'?interfaceState.items.filter(x=>!x.archived):[];
 if(!all.length)return '';
 const items=all.filter(x=>!hq||foldText(`${x.displayName} ${x.ref.id} ${x.description||''}`).includes(hq));
 return `<h2 class="dx-label">${esc(tr('explorer.interfaces'))} <span class="dx-count">${all.length}</span></h2>${items.length?`<div class="dx-cards">${items.map(x=>`<a class="dx-card dx-row" href="${interfaceHref(x)}" title="${esc(x.description||'')}"><span class="dx-tile">${dxi('grid')}</span><span class="dx-card-t"><strong>${esc(x.displayName)}</strong><small>${esc(tr('explorer.implementedBy',{count:implementersOf(x).length}))}</small></span></a>`).join('')}</div>`:`<p class="dx-mute">${esc(tr('explorer.noInterfaceMatch'))}</p>`}`;
}
// The list only has the types the person can read: with none, an admin sees that none exist; anyone else may lack access to the ones that exist.
const noTypesText=()=>sessionInfo.isAdmin()?t.noTypesYet:esc(tr('explorer.noTypesForYou'));
function home(){
 const types=allTypes(),ex=D().explorations,folders=D().expFolders||[],hq=foldText((DXE().hq||'').trim()),open=DXE().openFolders||{};
 const list=types.filter(x=>!hq||[x.name,x.id,x.plural||'',x.desc||'',...x.props.map(p=>p.name)].some(text=>foldText(text).includes(hq)));
 const root=ex.filter(s=>!s.folder||!folders.includes(s.folder));
 const fold=folders.map(f=>{const items=ex.filter(s=>s.folder===f),on=open[f]!==false;return `<section class="dx-folder"><header><button class="dx-folder-t" data-a="dxExFolderToggle" data-name="${esc(f)}" aria-expanded="${on}">${dxi(on?'chev':'next')}${dxi('folder')}<strong>${esc(f)}</strong><span class="dx-count">${items.length}</span></button>${ibtn('edit',t.renameFolder,'dxExFolderRename',`data-name="${esc(f)}"`)}${ibtn('trash',t.deleteFolder,'dxExFolderDel',`data-name="${esc(f)}"`)}</header>${on?(items.length?`<div class="dx-cards">${items.map(savedCard).join('')}</div>`:`<p class="dx-mute pad">${t.folderEmpty}</p>`):''}</section>`;}).join('');
 return `<div class="dx-page"><div class="dx-ex-home"><h1>${t.homeTitle}</h1><p class="dx-mute">${t.homeSub}</p><div class="dx-btnrow"><a class="btn dx-sm" href="${typeGraphLink()}">${dxi('around')}${T.ln.tgOpen}</a></div><label class="dx-search big">${dxi('search')}<input type="text" placeholder="${esc(tr('explorer.searchHome'))}" data-in="dxExHomeQ" data-focus="ex-home-q" value="${esc(DXE().hq||'')}" aria-label="${esc(tr('explorer.searchHomeLabel'))}"></label>
 ${foundSection()}
 <h2 class="dx-label">${t.saved} <span class="dx-count">${ex.length}</span><span class="grow"></span><button class="btn dx-sm" data-a="dxExFolderNew">${dxi('folder')}${t.newFolder}</button></h2>${ex.length||folders.length?`${root.length?`<div class="dx-cards">${root.map(savedCard).join('')}</div>`:''}${fold}`:`<p class="dx-mute">${t.savedNone}</p>`}
 <h2 class="dx-label">${t.types} <span class="dx-count">${types.length}</span></h2>${list.length?`<div class="dx-cards">${list.map(x=>`<a class="dx-card dx-row" href="#/explorer?t=${esc(x.id)}" title="${esc(x.desc||'')}"><span class="dx-tile"${tileStyle(x)}>${typeIcon(x)}</span><span class="dx-card-t"><strong>${esc(x.name)}</strong><small>${x.indexing?tr('ontology.indexingObjects'):`${displayTotal(typeCount(x))} ${T.c.objects}`}${(x.groups||[]).length?' · '+esc(x.groups.join(', ')):''}</small></span></a>`).join('')}</div>`:`<p class="dx-mute">${types.length?t.noTypeMatch:noTypesText()} <a href="#/ontology">${t.openOntology}</a></p>`}
 ${interfacesSection(hq)}</div></div>`;
}
// Open interface in Explorer: Search and table of objects of all types that implement it (the same table in the Objects tab of the interface).
function interfaceExploration(){
 const st=interfaceState,item=st.selected;
 if(st.selectedStatus==='error'&&[400,404].includes(st.errorStatus))return `<div class="dx-page">${empty(tr('navigation.interfaceNotFound'),tr('navigation.interfaceNotFoundText'),`<a class="btn" href="#/explorer">${esc(tr('navigation.backToExplorer'))}</a>`)}</div>`;
 if(st.selectedStatus==='error')return `<div class="dx-page">${empty(tr('explorer.interfaces'),st.error,`<a class="btn" href="#/explorer">${T.c.back}</a>`)}</div>`;
 if(!item||st.selectedStatus!=='ready'||item.ref.id!==S.ui.params?.i)return skeleton(tr('explorer.loadingInterface'));
 const types=implementersOf(item);
 return `<div class="dx-ex"><div class="dx-exbar"><span class="dx-tile">${dxi('grid')}</span><strong title="${esc(item.description||'')}">${esc(item.displayName)}</strong><span class="dx-badge gray">${esc(item.ref.version)}</span>${searchBox(st.objects.q,tr('explorer.searchInterface',{name:item.displayName}),'dxExInterfaceQ','ex-iq')}<span class="grow"></span><a class="btn" href="#/ontology?view=interface&id=${encodeURIComponent(item.ref.id)}&version=${encodeURIComponent(item.ref.version)}">${esc(tr('explorer.openInterface'))}</a></div>
 <div class="dx-exbar2"><span class="dx-mute">${esc(tr('explorer.implementedByTypes'))}</span>${types.map(x=>`<a class="btn dx-sm" href="#/explorer?t=${encodeURIComponent(x.id)}">${esc(x.displayName||x.id)}</a>`).join('')||'<span class="dx-mute">—</span>'}</div>
 <div class="dx-ex-body one">${interfaceObjects(item)}</div></div>`;
}
/** Applies a saved exploration (or list) when it is opened. */
function loadSaved(id,typeId){
 const s=D().explorations.find(x=>x.id===id);
 if(!s||DXE().loadedExp===id)return null;
 DXE().loadedExp=id;
 const st=restore(typeId,s.f||{},s.ids);
 if(s.ids)st.base.label=t.listBase(s.name,s.ids.length);
 return s;
}
export function pageExplorer(){
 const p=S.ui.params||{};
 if(p.view==='graph')return pageTypeGraph();
 if(p.i&&!p.t)return interfaceExploration();
 if(!p.t){DXE().loadedExp=null;return home();}
 const x=typeById(p.t);
 if(!x)return `<div class="dx-page">${empty(T.ont.typeNotFound,t.backHome,`<a class="btn" href="#/explorer">${T.c.back}</a>`)}</div>`;
 let exp=null;
 if(p.exp){loadSaved(p.exp,x.id);exp=D().explorations.find(s=>s.id===p.exp)||null;
  // Exploration saves that does not exist (or that the person does not read): warns once and follows with the type.
  if(!exp&&realState.explorationsStatus==='ready'&&DXE().missingExp!==p.exp){DXE().missingExp=p.exp;void import('../ui/toast.js').then(m=>m.toast(tr('navigation.savedExplorationNotFound'),true));}
 }else DXE().loadedExp=null;
 if(x.real)void ensureFound(x.id,xs(x.id),()=>{if(S.ui.route==='explorer'&&S.ui.params?.t===x.id)render();});
 return exploration(x,exp);
}
