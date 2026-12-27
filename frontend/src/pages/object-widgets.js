// DAT-9 part 2: widgets of the Object View. Every widget kind has a renderer; the page and the layout editor put them in tabs and boxes.
import {esc} from '../core/utils.js';
import {T} from '../core/foundry-strings.js';
import '../core/foundry-strings-lineage.js';
import {DX} from '../data/dx-lumina.js';
import {D,M,typeById,objectsOf,val,objId,objTitle,findObj,linksOf,related,otherEnd,pkKey,MON} from '../services/dx-data.js';
import {flat} from '../services/dx-layout.js';
import {isKeyProp} from '../services/dx-explore.js';
import {dxi,badge,statusBadge,usd,dt,dtFull,formatted,shownProps,objLink,kv,num,propNum,ibtn} from './dx-kit.js';
import {dateTimeText} from './object-dates.js';
import {timelineW,imageW} from './dx-widgets.js';
import {objectMapWidget} from './map-app.js';
import {richValueHtml,isRich} from '../services/ontology-rich-values.js';
import {timeSeriesObject} from './time-series.js';
import {SERIES} from '../core/time-series-strings.js';
import {objectComments,objectImage,objectLinks} from './object-view-content.js';
import {objectView} from '../services/object-view-state.js';
import {OBJECT_VIEW} from '../core/object-view-strings.js';
import {realState} from '../services/dx-real.js';
import {tableHref,rowSqlHref} from '../services/source-links.js';
import {phrase, t as tr} from '../core/i18n.js';

const t=T.obj,k=T.ov;
export const orderById=id=>D().orders.find(p=>p.id===id);
export const OV=()=>(DX.ov||={edit:false,wtab:{},collapsed:{},cmtFilter:'open',draft:''});
export const collapseKey=(typeId,widgetId)=>`${typeId}/${widgetId}`;
export const deliveriesOf=o=>{const l=M().links.find(x=>x.from==='delivery'&&x.to==='order');return l?related(l,'order',o):[];};
export const itemsOf=o=>{const ps=objectsOf('product').filter(x=>x.supplier===o.supplier).slice(0,4);return ps.map(x=>{const q=Math.max(1,Math.round(o.value/Math.max(1,ps.length)/x.unit_price));return [x.description,q,Math.round(q*x.unit_price*100)/100];});};
const numProps=x=>x.props.filter(p=>['Integer','Long','Double','Decimal'].includes(p.type)&&!p.pk&&p.vis!=='Hidden');
export const fmtVal=(p,v)=>v==null||v===''?'—':isRich(p.column?.type)?richValueHtml(v):isKeyProp(p)?esc(v):formatted(p,v)??(p.type==='Date'?dtFull(v):p.type==='Timestamp'?esc(dateTimeText(v)):!p.column&&p.type==='Decimal'&&/(price|value|total|amount|limit)/i.test(p.key)?usd(v):!p.column&&p.type==='Double'&&/rate/i.test(p.key)?Math.round(v*100)+'%':['Integer','Long','Double','Decimal'].includes(p.type)?propNum(p,v):esc(v));
export const kpis=p=>`<div class="dx-kpis"><div class="dx-kpi"><span class="dx-tile">${dxi('clock')}</span><strong>${p.days}</strong><small>${t.daysLate}</small></div><div class="dx-kpi"><span class="dx-tile">${dxi('chart')}</span><strong>${usd(p.value)}</strong><small>${t.orderValue}</small></div><div class="dx-kpi"><span class="dx-tile">${dxi('send')}</span><strong>${deliveriesOf(p).length}</strong><small>${t.deliveriesN}</small></div></div>`;
function genericKpis(x,rec){
 const ps=numProps(x).slice(0,2),nl=linksOf(x.id).reduce((a,l)=>a+related(l,x.id,rec).length,0);
 return `<div class="dx-kpis">${ps.map(p=>`<div class="dx-kpi"><span class="dx-tile">${dxi('chart')}</span><strong>${fmtVal(p,val(x.id,rec,p.key))}</strong><small>${esc(p.name)}</small></div>`).join('')}<div class="dx-kpi"><span class="dx-tile">${dxi('link')}</span><strong>${nl}</strong><small>${k.linkedN}</small></div></div>`;
}
// ---------- charts ----------
const dayLabel=(i,n)=>{const d=new Date();d.setDate(d.getDate()-(n-1-i));return `${MON[d.getMonth()]} ${d.getDate()}`;};
/** Mini chart with a number: hovering a point shows its interval. */
export const sparkline=(data,w=300,h=70,unit='')=>{
 const mx=Math.max(...data),mn=Math.min(...data),n=data.length,step=w/(n-1);
 const X=i=>i*step,Y=v=>h-(v-mn)/(mx-mn||1)*(h-14)-6;
 const pts=data.map((v,i)=>`${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
 const hits=data.map((v,i)=>{
  const txt=`${dayLabel(i,n)} – ${dayLabel(i+1,n)} · ${v}${unit}`,tw=txt.length*5.4+12,tx=Math.min(Math.max(X(i)-tw/2,0),w-tw);
  return `<g class="pt"><rect class="hit" x="${(X(i)-step/2).toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${h}"/><circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3.5"/><g class="tip"><rect x="${tx.toFixed(1)}" y="0" width="${tw.toFixed(1)}" height="17" rx="3"/><text x="${(tx+6).toFixed(1)}" y="12">${esc(txt)}</text></g></g>`;
 }).join('');
 return `<svg class="dx-spark dx-spark-h" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(t.sparkLabel)}"><polyline points="${pts}"/>${hits}</svg>`;
};
/** Bars (late orders, left axis) and line (on-time rate, right axis) with labels; options come from the widget settings. */
export function combo(cfg={}){
 const c={labels:true,line:true,axes:true,...cfg},bars=[38,52,47,66,58,74,69,81],rate=[91,89,90,86,87,83,84,80];
 const w=520,h=210,l=36,r=40,top=16,bot=34,pw=w-l-r,ph=h-top-bot,bw=pw/bars.length,Y=v=>top+ph-v/90*ph,Y2=v=>top+ph-(v-70)/30*ph;
 const lt=[0,30,60,90],rt=[70,80,90,100];
 const grid=c.axes?`${lt.map(v=>`<line class="gr" x1="${l}" y1="${Y(v)}" x2="${w-r}" y2="${Y(v)}"/><text class="axl" x="${l-5}" y="${Y(v)+3}" text-anchor="end">${v}</text>`).join('')}${c.line?rt.map(v=>`<text class="axl r" x="${w-r+5}" y="${Y2(v)+3}">${v}%</text>`).join(''):''}<text class="axl" x="${l-5}" y="${top-5}" text-anchor="end">${esc(k.axisLeft)}</text>${c.line?`<text class="axl r" x="${w-r+5}" y="${top-5}">${esc(k.axisRight)}</text>`:''}`:'';
 const rects=bars.map((v,i)=>`<rect x="${(l+i*bw+8).toFixed(1)}" y="${Y(v).toFixed(1)}" width="${(bw-16).toFixed(1)}" height="${(top+ph-Y(v)).toFixed(1)}" rx="2"><title>W${i+1}: ${v}</title></rect>${c.labels?`<text class="t" x="${(l+i*bw+bw/2).toFixed(1)}" y="${(Y(v)-4).toFixed(1)}" text-anchor="middle">${v}</text>`:''}<text class="axl" x="${(l+i*bw+bw/2).toFixed(1)}" y="${h-bot+14}" text-anchor="middle">W${i+1}</text>`).join('');
 const line=c.line?`<polyline class="ln" points="${rate.map((v,i)=>`${(l+i*bw+bw/2).toFixed(1)},${Y2(v).toFixed(1)}`).join(' ')}"/>${rate.map((v,i)=>`<circle class="dot" cx="${(l+i*bw+bw/2).toFixed(1)}" cy="${Y2(v).toFixed(1)}" r="3"><title>W${i+1}: ${v}%</title></circle>`).join('')}`:'';
 const leg=`<g class="lg"><rect x="${l}" y="${h-10}" width="10" height="8" rx="2"/><text class="axl" x="${l+14}" y="${h-3}">${esc(k.legBars)}</text>${c.line?`<line x1="${l+130}" y1="${h-6}" x2="${l+146}" y2="${h-6}"/><text class="axl" x="${l+150}" y="${h-3}">${esc(k.legLine)}</text>`:''}</g>`;
 return `<svg class="dx-combo" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(t.comboLabel)}"><line class="ax" x1="${l}" y1="${top+ph}" x2="${w-r}" y2="${top+ph}"/>${grid}${rects}${line}${leg}</svg>`;
}
// ---------- order specifics ----------
export function props(p){
 const kk=t.props;
 const cu=findObj('customer',p.customer),su=findObj('supplier',p.supplier);
 return kv([[kk.customer,cu?`<a href="${objLink('customer',objId(typeById('customer'),cu))}">${esc(p.customer)}</a>`:esc(p.customer)],[kk.supplier,su?`<a href="${objLink('supplier',objId(typeById('supplier'),su))}">${esc(p.supplier)}</a>`:esc(p.supplier)],[kk.total,usd(p.value)],[kk.status,statusBadge(p.status)],[kk.promised,dtFull(p.due)],[kk.owner,esc(p.owner)],[kk.region,esc(p.region)],[kk.priority,esc(T.c.status[p.prio]||p.prio)]]);
}
export function historyList(id){
 const rows=D().history.filter(h=>!id||h.obj===id);
 if(!rows.length)return `<p class="dx-mute">${t.noEdits}</p>`;
 return `<ol class="dx-timeline">${rows.map(h=>`<li><span class="dx-avatar">${esc(h.who[0])}</span><div><strong>${esc(h.who)}</strong> ${esc(h.what)} <small>${esc(h.when)}</small><div class="dx-diff">${esc(h.diff)}</div></div></li>`).join('')}</ol>`;
}
export const aiBanner=()=>{const n=D().automations.filter(a=>a.status==='Active').length;return `<div class="dx-aibanner"><span class="ico">${dxi('bolt')}</span><div><strong>${t.aiBanner}</strong><small>${t.aiText}</small></div><a class="btn" href="#/automate?tab=list" data-a="dxAutoTab" data-value="list">${t.activeAutos(n)}</a><a class="btn" href="#/workshop?mode=app&page=ai">${t.reviewQueue}</a></div>`;};
const ICON={order:'doc',customer:'user',supplier:'flow',product:'cube',delivery:'send',warehouse:'grid'};
export const typeIcon=id=>ICON[id]||'cube';
/** Objects related to one object, grouped by link type. */
export function linkedObjects(typeId,rec){
 const groups=linksOf(typeId).map(l=>{const oid=otherEnd(l,typeId),ot=typeById(oid);return {l,ot,rows:ot?related(l,typeId,rec):[]};}).filter(g=>g.ot);
 if(!groups.length)return `<p class="dx-mute">${t.noLinks}</p>`;
 return groups.map(({l,ot,rows})=>`<h4 class="dx-label">${esc(typeId===l.to&&l.inverse?l.inverse:l.name)} <span class="dx-count">${rows.length}</span></h4>${rows.length?`<div class="dx-links">${rows.slice(0,6).map(r=>`<a class="dx-card dx-row" href="${objLink(ot.id,r.__oid||objId(ot,r))}"><span class="dx-tile">${dxi(ICON[ot.id]||'cube')}</span><span class="dx-card-t"><strong>${esc(objTitle(ot,r))}</strong><small>${esc(ot.name)}</small>${Object.entries(r.__relationProperties||{}).map(([key,value])=>`<small>${esc(key)}: ${richValueHtml(value)}</small>`).join('')}</span></a>`).join('')}${rows.length>6?`<span class="dx-mute">+${rows.length-6}</span>`:''}</div>`:`<p class="dx-mute">${t.noRelated}</p>`}`).join('');
}
export const linkedCount=(typeId,rec)=>linksOf(typeId).reduce((a,l)=>a+(typeById(otherEnd(l,typeId))?related(l,typeId,rec).length:0),0);
// ---------- widget bodies ----------
function source(ctx){
 const {x,rec,id}=ctx;
 // The source table opens in the Catalog by full name and the line opens in SQL Editor with its SELECT. Without the name (table without
 // access or prototype type), the buttons are turned off with the motive.
 const ds=x.ds[0],full=x.real&&ds?realState.datasets?.[ds.id]||'':'',pk=x.props.find(p=>p.pk),value=x.real?rec?.[x.identifier]:id;
 const catalogHref=tableHref(full),sqlHref=rowSqlHref(full,pk?.column?.name||pk?.key,value,pk?.column?.type||pk?.type),off=`disabled title="${esc(tr('navigation.sourceTableUnavailable'))}"`;
 const link=(href,label)=>href?`<a class="btn" href="${esc(href)}">${label}</a>`:`<button class="btn" type="button" ${off}>${label}</button>`;
 const rec2=x.real&&rec&&rec.__oid?[[phrase('Object ID'),`<code>${esc(rec.__oid)}</code>`],[phrase('Revision'),esc(rec.__revision??'—')],[phrase('State'),esc(rec.__state??'—')]]:[];
 return `${kv([[t.srcTable,catalogHref?`<a href="${esc(catalogHref)}"><code>${esc(full)}</code></a>`:`<code>${esc(ds?.table||x.source||'—')}</code>`],[t.srcRow,esc(pkKey(x))+' = '+esc(id)],[t.srcSynced,esc(String(ds?.synced||'—').replace(/^on /,''))],...rec2])}<div class="dx-btnrow">${link(catalogHref,t.openCatalog)}${link(sqlHref,t.openSql)}<a class="btn" href="#/lineage?focus=${encodeURIComponent('ty:'+x.id)}">${dxi('flow')}${T.ln.viewLineage}</a></div>`;
}
function genericTimeline(ctx){
 const ev=D().history.filter(h=>h.obj===ctx.id);
 if(!ev.length)return `<p class="dx-mute">${k.timelineNone}</p>`;
 return `<ol class="dx-evline">${ev.slice(0,6).map(h=>`<li><span class="dot"></span><strong>${esc(h.what)}</strong><small>${esc(h.when)} · ${esc(h.who)}</small></li>`).join('')}</ol>`;
}
// Object time series comes from server (time-series-api); there is no demonstration series.
function seriesBody(w,ctx){return timeSeriesObject(ctx.x,ctx.rec);}
const seriesTitle=()=>SERIES.single;
function itemsBody(ctx){const it=itemsOf(ctx.rec);return it.length?`<table class="dx-mini"><thead><tr>${t.itemCols.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${it.map(r=>`<tr><td>${esc(r[0])}</td><td>${r[1]}</td><td>${usd(r[2])}</td></tr>`).join('')}</tbody></table>`:`<p class="dx-mute">${t.noItems}</p>`;}
function deliveriesBody(ctx){const dl=deliveriesOf(ctx.rec);return dl.length?`<table class="dx-mini"><thead><tr>${t.delCols.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${dl.map(r=>`<tr><td><a href="${objLink('delivery',r.delivery_id)}">${esc(r.code)}</a></td><td>${dt(r.departed_at)}</td><td>${badge(r.situation,r.situation==='Delivered'?'ok':r.situation==='Scheduled'?'info':r.situation==='In transit'?'gray':'warn')}</td></tr>`).join('')}</tbody></table>`:`<p class="dx-mute">${t.noDeliveries}</p>`;}
function queueBody(){return `<div class="dx-table" style="--cols:1.4fr 1.4fr 90px 100px">${D().orders.filter(o=>o.status==='Late').slice(0,5).map(o=>`<a class="dx-tr" href="${objLink('order',o.id)}"><span>${o.id}</span><span>${esc(o.customer)}</span><span>${usd(o.value)}</span><span>${statusBadge(o.status)}</span></a>`).join('')}</div><div class="dx-btnrow"><a class="btn dx-sm" href="#/workshop?mode=app">${t.openApp}</a></div>`;}
/** Content of one widget (in box). */
export function body(w,ctx){
 const {x,rec,isOrder}=ctx;
 if(x.real&&!['properties','links','image','comments','series','source'].includes(w.kind))return `<p class="dx-mute">${OBJECT_VIEW.unavailable}</p>`;
 if(x.real&&w.kind==='properties'&&w.binding?.properties)return kv(x.props.filter(p=>w.binding.properties.includes(p.key)).map(p=>[p.name,fmtVal(p,val(x.id,rec,p.key))]));
 switch(w.kind){
  case 'properties':return isOrder?props(rec):x.props.length?kv(shownProps(x.props).map(p=>[p.name,fmtVal(p,val(x.id,rec,p.key))])):`<p class="dx-mute">${t.noProps}</p>`;
  case 'links':return x.real?objectLinks(w):linkedObjects(x.id,rec);
  case 'history':return historyList(ctx.id);
  case 'timeline':return isOrder?timelineW():genericTimeline(ctx);
  case 'kpis':return isOrder?kpis(rec):genericKpis(x,rec);
  case 'banner':return aiBanner();
  case 'combo':return combo(w.cfg);
  case 'series':return seriesBody(w,ctx);
  case 'map':return objectMapWidget(x.id,ctx.id);
  case 'image':return x.real?objectImage(w,rec):imageW();
  case 'source':return source(ctx);
  case 'comments':return objectComments();
  case 'items':return isOrder?itemsBody(ctx):'';
  case 'deliveries':return isOrder?deliveriesBody(ctx):'';
  case 'queue':return queueBody();
  case 'stack':return (w.children||[]).length?(w.children||[]).map(c=>`<div class="dx-stackitem"><h4 class="dx-label">${esc(c.title||k.kinds[c.kind])}</h4>${body(c,ctx)}</div>`).join(''):`<p class="dx-mute">${k.emptyContainer}</p>`;
 }
 return '';
}
const BARE=new Set(['banner','kpis']);
export const widgetTitle=(w,ctx)=>w.title||(w.kind==='series'?seriesTitle(w,ctx):k.kinds[w.kind]);
/** Number shown on a tab: items, deliveries, history entries, comments, linked objects or properties. */
export function tabCount(tab,ctx){
 if(ctx.x.real){const view=objectView(ctx.x.id);if(tab.widgets.some(w=>w.kind==='comments')&&view?.comments.counts)return view.comments.counts.open+view.comments.counts.resolved;return null;}
 if(tab.id==='overview')return null;
 for(const w of tab.widgets.flatMap(flat)){
  const {x,rec,id,isOrder}=ctx;
  if(w.kind==='items'&&isOrder)return itemsOf(rec).length;
  if(w.kind==='deliveries'&&isOrder)return deliveriesOf(rec).length;
  if(w.kind==='history')return D().history.filter(h=>h.obj===id).length;
  if(w.kind==='queue')return D().orders.filter(o=>o.status==='Late').length;
  if(tab.id!=='overview'&&w.kind==='links')return linkedCount(x.id,rec);
  if(tab.id!=='overview'&&w.kind==='properties')return x.props.filter(p=>p.vis!=='Hidden').length;
 }
 return null;
}
/** Widget frame with a picker and controls for moving, editing and removing widgets. */
export function widgetBox(w,ctx,pos,edit){
 // DAT-248 (OBJ-04): Collecting is screen status, by type and widget (the same widget in another type does not collect together); does not change the posted view.
 const o=OV(),col=!!o.collapsed[collapseKey(ctx.x.id,w.id)];
 const ed=edit?`<span class="dx-wedit">${ibtn('up',k.moveUp,'dxOvWMove',`data-w="${esc(w.id)}" data-dir="-1" ${pos.first?'disabled':''}`)}${ibtn('chev',k.moveDown,'dxOvWMove',`data-w="${esc(w.id)}" data-dir="1" ${pos.last?'disabled':''}`)}${ibtn('edit',k.editWidget,'dxOvWEdit',`data-w="${esc(w.id)}"`)}${ibtn('trash',k.removeWidget,'dxOvWDel',`data-w="${esc(w.id)}"`)}</span>`:'';
 if(BARE.has(w.kind)&&!edit)return `<div class="dx-wbare full">${body(w,ctx)}</div>`;
 const tools=`<span class="dx-wtools">${ibtn(col?'chev':'up',col?k.expand:k.collapse,'dxOvWCollapse',`data-w="${esc(w.id)}"`)}</span>`;
 return `<section class="dx-box dx-wbox ${w.w==='half'?'half':'full'} ${edit?'editing':''}" data-w="${esc(w.id)}"><header><h3>${esc(widgetTitle(w,ctx))}</h3>${tools}${ed}</header>${col?'':`<div class="dx-wbody">${body(w,ctx)}</div>`}</section>`;
}
