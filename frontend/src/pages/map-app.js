// DAT-11: operational Map. One drawing function serves the app (#/map) and the widget (Workshop and Object View): the state lives in services/dx-map.js and is
// shared, so the widget opens the full Map exactly as it is. The base map is our own vector drawing (data/dx-geo.js): pan, zoom, fit, compass and scale are ours.
// Pins carry a metrics card that opens the object; tools: Select, Area select, Search around, Draw, Measure, Delete; layers; color by property with legend;
// Legend/Find tabs; timeline with playback; Entity 360 panel; routes. Events live in actions/dx-map.js.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings-vertex.js';
import {BRAZIL,SOUTH_AMERICA,REF_CITIES,GEO_LICENSE,proj,pathOf} from '../data/dx-geo.js';
import {MST,LAYERS,DAYS,TODAY,dayLabel,dayIdx,entities,visible,keysOfObject,isOnMap,mapTypes,neighbors,linkPairs,colorIndex,legendFor,COLOR_BY,metricsOf,propsOf,
 activityOf,searchEntities,measureStats,fmtKm,fmtArea,shapes,routes} from '../services/dx-map.js';
import {typeById} from '../services/dx-data.js';
import {dxi,badge,kv,head} from './dx-kit.js';
import './dx-icons-ext.js';
import {intlLocale} from '../core/i18n.js';

const t=T.mp;
export const BBOX={x0:10,y0:-20,x1:800,y1:805};
export const KM_PER_UNIT=5.56;
export const ZMAXR=40;
export const BOXES={app:{w:820,h:560},widget:{w:520,h:360}};
export const kFit=b=>Math.min(b.w/(BBOX.x1-BBOX.x0),b.h/(BBOX.y1-BBOX.y0));
export const curView=()=>MST.view||(MST.view=viewFor(entities().filter(visible).map(e=>e.key)));
export const viewPx=(b,v=curView())=>{const k=kFit(b)*v.z;return {k,x:b.w/2-v.cx*k,y:b.h/2-v.cy*k};};
const cutS=(s,n)=>{s=String(s??'');return s.length>n?s.slice(0,n-1)+'…':s;};
const typeLabel=ty=>t.types[ty]||ty;
export const TYPE_ICON={warehouse:'cube',customer:'user',supplier:'link',delivery:'flow'};

/** View that frames a set of pins (used when the Map opens with a selection). */
export function viewFor(keys,b=BOXES.app){
 const pts=entities().filter(e=>keys.includes(e.key)).map(e=>proj(e.lon,e.lat));
 if(!pts.length)return {cx:(BBOX.x0+BBOX.x1)/2,cy:(BBOX.y0+BBOX.y1)/2,z:1};
 const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]),x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
 const k=Math.min(.78*b.w/Math.max(40,x1-x0),.78*b.h/Math.max(40,y1-y0));
 return {cx:(x0+x1)/2,cy:(y0+y1)/2,z:Math.max(1,Math.min(ZMAXR,k/kFit(b),pts.length===1?5:ZMAXR))};
}
/** Entry from "Open in Map" buttons: #/map?t=<type>&id=<id> (or ids=a,b,c). Applied once per link. */
function applyParams(){
 const p=S.ui.params||{},sig=JSON.stringify([p.t,p.id,p.ids]);
 if(MST.openSig===sig)return;
 MST.openSig=sig;
 if(!p.t)return;
 let keys=[];
 if(p.ids)keys=p.ids.split(',').flatMap(i=>keysOfObject(p.t,i));
 else if(p.id)keys=keysOfObject(p.t,decodeURIComponent(p.id));
 else if(mapTypes.includes(p.t))keys=entities().filter(e=>e.type===p.t).map(e=>e.key);
 if(!keys.length)return;
 MST.sel=keys;MST.link=[];MST.selShape=null;MST.tab='details';
 for(const e of entities().filter(x=>keys.includes(x.key)))MST.layers[e.layer]=true;
 MST.view=viewFor(keys);
}

// ---------- scene ----------
const GRAT=(()=>{
 const out=[];
 for(let lon=-70;lon<=-30;lon+=10){const [x]=proj(lon,0);out.push(`M${x.toFixed(1)} -40V840`);}
 for(let lat=0;lat>=-30;lat-=10){const [,y]=proj(0,lat);out.push(`M0 ${y.toFixed(1)}H900`);}
 return out.join('');
})();
const LAND=`<path class="dxm-sa" d="${pathOf(SOUTH_AMERICA)}"/><path class="dxm-br" d="${pathOf(BRAZIL)}"/>`;
const Z={delivery:0,customer:1,supplier:2,warehouse:3};
const pinShape=type=>type==='warehouse'?'<rect x="-7" y="-7" width="14" height="14" rx="3"/>':type==='supplier'?'<path d="M0 -8L8 0 0 8-8 0z"/>':type==='delivery'?'<path d="M0 -6L5.2 4.6H-5.2z"/>':'<circle r="6.5"/>';
function pinHtml(e,o){
 const [x,y]=proj(e.lon,e.lat),ci=colorIndex(e.attrs[MST.colorBy]);
 const lab=`${e.title}, ${typeLabel(e.type)}, ${e.attrs.status}`;
 return `<g class="pin t-${e.type} c${ci} ${o.sel?'sel':''} ${o.lk?'lk':''} ${e.type==='delivery'&&e.st.status==='Scheduled'?'idle':''}" style="transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px)" data-key="${esc(e.key)}" data-wx="${x.toFixed(1)}" data-wy="${y.toFixed(1)}" tabindex="0" role="button" aria-pressed="${!!o.sel}" aria-label="${esc(lab)}"><g class="pi" style="transform:scale(var(--ik))"><circle class="halo" r="13"/>${pinShape(e.type)}${e.type==='delivery'?'':`<text class="pl" x="11" y="4">${esc(cutS(e.title,22))}</text>`}</g><title>${esc(lab)}</title></g>`;
}
function shapeSvg(s){
 const on=MST.selShape===s.id,cls=`shp ${s.kind} ${on?'sel':''}`;
 if(s.kind==='point'){const [x,y]=proj(...s.pts[0]);return `<g class="${cls}" data-shape="${esc(s.id)}" style="transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px)" tabindex="0" role="button" aria-label="${esc(s.name)}"><g class="pi" style="transform:scale(var(--ik))"><path d="M0 0v-12M0 -12h9l-2 3 2 3H0" /><text class="pl" x="11" y="14">${esc(cutS(s.name,20))}</text></g></g>`;}
 const lab=(()=>{const [x,y]=proj(...s.pts[0]);return `<g style="transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px)"><g class="pi" style="transform:scale(var(--ik))"><text class="pl" x="6" y="-6">${esc(cutS(s.name,22))}</text></g></g>`;})();
 return `<g class="${cls}" data-shape="${esc(s.id)}" tabindex="0" role="button" aria-label="${esc(s.name)}"><path d="${pathOf(s.pts,s.kind==='polygon')}"/>${lab}</g>`;
}
function draftSvg(){
 const g=[];
 const mk=(pts,cls,close)=>{
  if(!pts.length)return;
  g.push(`<path class="${cls}" d="${pathOf(pts,close&&pts.length>2)}"/>`);
  pts.forEach((p,i)=>{const [x,y]=proj(p[0],p[1]);g.push(`<g style="transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px)"><g class="pi" style="transform:scale(var(--ik))"><circle class="dv" r="4"/>${cls.includes('meas')&&i?`<text class="pl seg" x="7" y="-6">${esc(fmtKm(measureStats(pts.slice(0,i+1),false).km))}</text>`:''}</g></g>`);});
 };
 mk(MST.draft,'dft',MST.drawKind==='polygon');
 mk(MST.measure,'dft meas',MST.closed);
 return g.join('');
}
function routeLines(all){
 const by=Object.fromEntries(all.map(e=>[e.key,e])),out=[];
 for(const e of all.filter(x=>x.type==='delivery'&&x.to&&by[x.from]&&by[x.to])){
  const a=proj(by[e.from].lon,by[e.from].lat),b=proj(by[e.to].lon,by[e.to].lat),c=proj(e.lon,e.lat);
  const cls=e.st.status==='Scheduled'?'idle':e.st.status==='In transit'?'go':e.st.status==='Delivered'?'done':'held';
  out.push(`<path class="rt ${cls}" d="M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}"/>`);
  if(e.st.f>0)out.push(`<path class="rt run ${cls}" d="M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${c[0].toFixed(1)} ${c[1].toFixed(1)}"/>`);
 }
 for(const r of routes()){
  out.push(`<path class="rt plan" d="${r.stops.map((s,i)=>{const [x,y]=proj(s.lon,s.lat);return (i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);}).join('')}"/>`);
  r.stops.forEach((s,i)=>{const [x,y]=proj(s.lon,s.lat);out.push(`<g style="transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px)"><g class="pi" style="transform:scale(var(--ik))"><circle class="stop" r="8" cx="-12" cy="-12"/><text class="stopn" x="-12" y="-8.5" text-anchor="middle">${i+1}</text></g></g>`);});
 }
 return out.join('');
}
function svgHtml(mode,all,vis,b){
 const v=viewPx(b),sel=new Set(MST.sel),lk=new Set(MST.link);
 const pairs=MST.sel.length>1||MST.link.length?linkPairs([...new Set([...MST.sel,...MST.link])],all):[];
 const by=Object.fromEntries(all.map(e=>[e.key,e]));
 const links=pairs.map(([a,c])=>{const p=proj(by[a].lon,by[a].lat),q=proj(by[c].lon,by[c].lat);return `<path class="lkl" d="M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${q[0].toFixed(1)} ${q[1].toFixed(1)}"/>`;}).join('');
 const refs=MST.layers.labels?REF_CITIES.map(([n,lo,la,r])=>{const [x,y]=proj(lo,la);return `<g class="ref r${r}" style="transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px)"><g class="pi" style="transform:scale(var(--ik))"><circle r="2.2"/><text x="5" y="3.5">${esc(n)}</text></g></g>`;}).join(''):'';
 const [bx,by2]=proj(-53,-9.5);
 const pins=vis.slice().sort((p,q)=>(sel.has(p.key)?10:0)+Z[p.type]-(sel.has(q.key)?10:0)-Z[q.type]).map(e=>pinHtml(e,{sel:sel.has(e.key),lk:lk.has(e.key)})).join('');
 return `<svg class="dxm-svg" style="--ik:${(1/v.k).toFixed(4)}" data-z="${v.k/kFit(b)>=2.2?2:1}" role="group" aria-label="${esc(t.mapLabel(vis.length))}">
  <rect class="dxm-sea" width="100%" height="100%"/>
  <g class="dxm-vp" transform="translate(${v.x.toFixed(1)} ${v.y.toFixed(1)}) scale(${v.k.toFixed(4)})">
   <path class="dxm-grat" d="${GRAT}"/>${LAND}
   <g style="transform:translate(${bx.toFixed(1)}px,${by2.toFixed(1)}px)"><g class="pi" style="transform:scale(var(--ik))"><text class="dxm-geo" text-anchor="middle">${esc(t.country)}</text></g></g>
   ${refs}${MST.layers.routes?routeLines(all):''}${links}
   <g class="dxm-shapes">${MST.layers.shapes?shapes().map(shapeSvg).join(''):''}</g>
   <g class="dxm-draft">${draftSvg()}</g>
   <g class="dxm-pins">${pins}</g>
  </g></svg>`;
}

// ---------- overlays ----------
const btn=(act,icon,label,o={})=>`<button class="btn dx-sm ${o.on?'on':''} ${o.cls||''}" data-a="${act}" ${o.v!==undefined?`data-value="${esc(o.v)}"`:''} ${o.on!==undefined?`aria-pressed="${!!o.on}"`:''} ${o.dis?'disabled':''} title="${esc(o.title||label)}">${dxi(icon)}<span>${esc(label)}</span></button>`;
const ib=(act,icon,label,v)=>`<button class="dxm-b" data-a="${act}" ${v!==undefined?`data-value="${v}"`:''} aria-label="${esc(label)}" title="${esc(label)}">${dxi(icon)}</button>`;
function toolbar(){
 const sel=MST.sel.length,hasShape=!!MST.selShape,tool=MST.tool;
 const draw=tool==='draw'?`<span class="dxm-seg" role="group" aria-label="${esc(t.drawKind)}">${['point','line','polygon'].map(k=>`<button class="${MST.drawKind===k?'on':''}" data-a="dxmDrawKind" data-value="${k}" aria-pressed="${MST.drawKind===k}" title="${esc(t.kinds[k])}">${dxi(k)}<span>${esc(t.kinds[k])}</span></button>`).join('')}</span>`:'';
 return `<div class="dxm-tools" role="toolbar" aria-label="${esc(t.toolsLabel)}">
  ${btn('dxmTool','cursor',t.tSelect,{v:'select',on:tool==='select',title:t.tSelectTip})}${btn('dxmTool','area',t.tArea,{v:'area',on:tool==='area',title:t.tAreaTip})}${btn('dxmAround','around',t.tAround,{dis:!sel,title:t.tAroundTip})}
  ${btn('dxmTool','polygon',t.tDraw,{v:'draw',on:tool==='draw',title:t.tDrawTip})}${draw}${btn('dxmTool','ruler',t.tMeasure,{v:'measure',on:tool==='measure',title:t.tMeasureTip})}
  ${btn('dxmDelete','trash',t.tDelete,{dis:!hasShape,title:t.tDeleteTip})}
  ${sel?`<span class="dxm-sep"></span><span class="dxm-selbadge">${esc(t.selected(sel))}</span>${btn('dxmClear','close',t.clear)}${sel>1?btn('dxmMakeRoute','route',t.makeRoute):''}`:''}
 </div>`;
}
function hint(){
 const tool=MST.tool;
 if(tool==='draw'){
  const n=MST.draft.length;
  return `<div class="dxm-hint" role="status"><span>${esc(t.hintDraw[MST.drawKind])}</span>${MST.drawKind!=='point'?`<span class="dx-mute">${esc(t.points(n))}</span>${btn('dxmFinish','check',t.finish,{dis:n<(MST.drawKind==='polygon'?3:2)})}${btn('dxmCancel','close',t.cancel,{dis:!n})}`:''}</div>`;
 }
 if(tool==='measure'){const n=MST.measure.length;return `<div class="dxm-hint" role="status"><span>${esc(t.hintMeasure)}</span><span class="dx-mute">${esc(t.points(n))}</span>${btn('dxmMeasureClose','polygon',MST.closed?t.openShape:t.closeShape,{dis:n<3})}${btn('dxmMeasureReset','undo',t.reset,{dis:!n})}</div>`;}
 return `<div class="dxm-hint" role="status"><span>${esc(tool==='area'?t.hintArea:t.hintSelect)}</span></div>`;
}
function scaleBar(b){
 const k=viewPx(b).k,kmPerPx=KM_PER_UNIT/k;
 let km=1;for(const c of [1,2,5,10,20,50,100,200,500,1000,2000]){km=c;if(c/kmPerPx>=64)break;}
 const w=Math.round(km/kmPerPx);
 return `<div class="dxm-scale dxm-ui" aria-label="${esc(t.scaleLabel)}"><i style="width:${w}px"></i><span>${km.toLocaleString(intlLocale())} km</span></div>`;
}
const compass=()=>`<button class="dxm-compass dxm-ui" data-a="dxmFit" aria-label="${esc(t.compass)}" title="${esc(t.compass)}"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="compass" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M8 1.5L13.63 4.75V11.25L8 14.5L2.37 11.25V4.75ZM10.5 5.5L9 9 5.5 10.5 7 7z" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg></button>`;
function cardHtml(e,mode,mod){
 const m=metricsOf(e),ci=colorIndex(e.attrs[MST.colorBy]);
 return `<aside class="dxm-card dxm-ui" data-card data-wx="${proj(e.lon,e.lat)[0].toFixed(1)}" data-wy="${proj(e.lon,e.lat)[1].toFixed(1)}" aria-label="${esc(t.cardLabel(e.title))}"><header><span class="sw c${ci}"></span><div><strong>${esc(e.title)}</strong><small>${esc(typeLabel(e.type))} · ${esc(e.sub)}</small></div><button class="dxm-x" data-a="dxmCardClose" aria-label="${esc(t.closeCard)}" title="${esc(t.closeCard)}">${dxi('close')}</button></header>
 <dl>${m.map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
 <footer><a class="btn dx-sm primary" href="#/object/${esc(e.type)}/${encodeURIComponent(e.id)}">${dxi('doc')}<span>${esc(t.openObject)}</span></a>${mode==='widget'?`<a class="btn dx-sm" href="#/vertex?t=${esc(e.type)}&id=${encodeURIComponent(e.id)}">${dxi('vertex')}<span>${esc(t.openVertex)}</span></a>`:''}</footer></aside>`;
}
function timeline(){
 const day=MST.day,deps=entities().filter(e=>e.type==='delivery').map(e=>dayIdx(e.rec.departed_at));
 const ticks=[...new Set(deps)].filter(d=>d>=0&&d<DAYS).map(d=>`<i style="left:${(d/(DAYS-1)*100).toFixed(2)}%" title="${esc(t.departures(deps.filter(x=>x===d).length,dayLabel(d)))}"></i>`).join('');
 const dl=entities(day).filter(e=>e.type==='delivery'),n=s=>dl.filter(e=>e.st.status===s).length;
 return `<div class="dxm-time" role="group" aria-label="${esc(t.timeline)}">
  <button class="btn dx-sm primary" data-a="dxmPlay" aria-pressed="${MST.playing}" title="${esc(MST.playing?t.pause:t.play)}">${dxi(MST.playing?'pause':'play')}<span>${esc(MST.playing?t.pause:t.play)}</span></button>
  <button class="dxm-b" data-a="dxmStep" data-value="-1" aria-label="${esc(t.stepBack)}" title="${esc(t.stepBack)}">${dxi('back')}</button>
  <div class="dxm-range"><input type="range" min="0" max="${DAYS-1}" step="1" value="${day}" data-in="dxmDay" data-focus="map-day" aria-label="${esc(t.timeline)}" aria-valuetext="${esc(dayLabel(day))}"><div class="ticks" aria-hidden="true">${ticks}<b style="left:${(TODAY/(DAYS-1)*100).toFixed(2)}%" title="${esc(t.now)}"></b></div></div>
  <button class="dxm-b" data-a="dxmStep" data-value="1" aria-label="${esc(t.stepNext)}" title="${esc(t.stepNext)}">${dxi('next')}</button>
  <strong class="dxm-day">${esc(dayLabel(day))}${day===TODAY?` <em>${esc(t.now)}</em>`:''}</strong>
  <span class="dxm-tsum">${esc(t.timeSummary(n('In transit'),n('Delivered'),n('Held at warehouse')+n('Scheduled')))}</span></div>`;
}
// ---------- legend / find ----------
function legendPanel(all,vis){
 const tab=MST.legendTab,tabs=['legend','find'].map(k=>`<button role="tab" class="${tab===k?'on':''}" aria-selected="${tab===k}" data-a="dxmLegendTab" data-value="${k}">${esc(t.tabs[k])}</button>`).join('');
 let body;
 if(tab==='find'){
  const res=searchEntities(MST.findQ);
  body=`<label class="dx-search">${dxi('search')}<input type="text" placeholder="${esc(t.findPh)}" value="${esc(MST.findQ)}" data-in="dxmFind" data-focus="map-find" aria-label="${esc(t.findPh)}"></label>
  <ul class="dxm-res">${res.map(e=>`<li><button data-a="dxmFound" data-value="${esc(e.key)}"><span class="sw c${colorIndex(e.attrs[MST.colorBy])}"></span><span>${esc(e.title)}<small>${esc(typeLabel(e.type))} · ${esc(e.sub)}</small></span></button></li>`).join('')||`<li class="dx-mute pad">${esc(MST.findQ?t.findNone:t.findHint)}</li>`}</ul>`;
 }else{
  const lg=legendFor(vis);
  body=`<h5>${esc(t.layers)}</h5>${LAYERS.map(l=>{const n=l==='routes'?routes().length+all.filter(e=>e.type==='delivery').length:l==='shapes'?shapes().length:l==='labels'?REF_CITIES.length:all.filter(e=>e.layer===l).length;
   return `<label class="dx-check"><input type="checkbox" data-in="dxmLayer" data-value="${l}" ${MST.layers[l]?'checked':''}><span>${esc(t.layer[l])}</span><em>${n}</em></label>`;}).join('')}
  <label class="dx-check"><input type="checkbox" data-in="dxmFollow" ${MST.follow?'checked':''}><span>${esc(t.follow)}</span></label>
  <h5>${esc(t.colorBy)}</h5><select class="dx-input sm" data-in="dxmColorBy" aria-label="${esc(t.colorBy)}">${COLOR_BY.map(k=>`<option value="${k}" ${MST.colorBy===k?'selected':''}>${esc(t.colorOpt[k])}</option>`).join('')}</select>
  <ul class="dxm-lg">${lg.map(x=>`<li><span class="sw c${x.c}"></span><span>${esc(x.value)}</span><em>${x.n}</em></li>`).join('')||`<li class="dx-mute">${esc(t.noPins)}</li>`}</ul>`;
 }
 return `<aside class="dxm-legend" aria-label="${esc(t.legend)}"><nav class="dx-tabs mini" role="tablist">${tabs}</nav>${body}</aside>`;
}
// ---------- details (Entity 360, measure, routes, drawings) ----------
function entity360(all){
 const sel=MST.sel.map(k=>all.find(e=>e.key===k)).filter(Boolean);
 if(!sel.length)return `<p class="dx-mute">${esc(t.pickPin)}</p>`;
 if(sel.length>1){
  const by={};sel.forEach(e=>{by[e.type]=(by[e.type]||0)+1;});
  return `<p><strong>${esc(t.selected(sel.length))}</strong></p><p class="dx-mute">${Object.entries(by).map(([k,n])=>`${n} ${esc(typeLabel(k).toLowerCase())}`).join(' · ')}</p>
  <ul class="dxm-res">${sel.map(e=>`<li><button data-a="dxmFound" data-value="${esc(e.key)}"><span class="sw c${colorIndex(e.attrs[MST.colorBy])}"></span><span>${esc(e.title)}<small>${esc(typeLabel(e.type))}</small></span></button><button class="dxm-x" data-a="dxmUnsel" data-value="${esc(e.key)}" aria-label="${esc(t.deselect(e.title))}" title="${esc(t.deselect(e.title))}">${dxi('close')}</button></li>`).join('')}</ul>
  <div class="dx-btnrow">${btn('dxmFitSel','fit',t.zoomSel)}<a class="btn dx-sm" href="#/vertex?${new URLSearchParams({t:sel[0].type,id:sel[0].id})}">${dxi('vertex')}<span>${esc(t.openVertex)}</span></a></div>`;
 }
 const e=sel[0],m=metricsOf(e),nb=neighbors(e.key,all).map(k=>all.find(x=>x.key===k)).filter(Boolean),act=activityOf(e);
 return `<header class="dxm-eh"><span class="dx-tile">${dxi(TYPE_ICON[e.type])}</span><div><strong>${esc(e.title)}</strong><small>${esc(typeLabel(e.type))} · ${esc(e.id)}</small></div>${badge(e.attrs.status,/Late|High|risk|Held/.test(e.attrs.status)?'bad':/Medium|Watch|Open|Scheduled/.test(e.attrs.status)?'warn':/transit/.test(e.attrs.status)?'info':'ok')}</header>
 <div class="dxm-kpis">${m.map(([k,v])=>`<div><strong>${esc(v)}</strong><small>${esc(k)}</small></div>`).join('')}</div>
 <h5>${esc(t.properties)}</h5>${kv(propsOf(e).slice(0,8).map(([k,v])=>[k,esc(typeof v==='number'?v.toLocaleString(intlLocale()):v)]))}
 <h5>${esc(t.linked)} <span class="dx-count">${nb.length}</span></h5>
 ${nb.length?`<ul class="dxm-res">${nb.map(x=>`<li><button data-a="dxmFound" data-value="${esc(x.key)}"><span class="sw c${colorIndex(x.attrs[MST.colorBy])}"></span><span>${esc(x.title)}<small>${esc(typeLabel(x.type))}</small></span></button></li>`).join('')}</ul>`:`<p class="dx-mute">${esc(t.noLinked)}</p>`}
 <h5>${esc(t.activity)}</h5>${act.length?`<ul class="dx-ul">${act.map(h=>`<li><span>${esc(h.what)} <small class="dx-mute">${esc(h.when)} · ${esc(h.who)}</small></span></li>`).join('')}</ul>`:`<p class="dx-mute">${esc(t.noActivity)}</p>`}
 <div class="dx-btnrow"><a class="btn dx-sm primary" href="#/object/${esc(e.type)}/${encodeURIComponent(e.id)}">${dxi('doc')}<span>${esc(t.openObject)}</span></a><a class="btn dx-sm" href="#/vertex?${new URLSearchParams({t:e.type,id:e.id})}">${dxi('vertex')}<span>${esc(t.openVertex)}</span></a>${btn('dxmCenter','target',t.center)}</div>`;
}
function measurePanel(){
 const pts=MST.measure;
 if(!pts.length)return `<p class="dx-mute">${esc(t.measureEmpty)}</p>${MST.tool==='measure'?'':`<div class="dx-btnrow">${btn('dxmTool','ruler',t.tMeasure,{v:'measure'})}</div>`}`;
 const s=measureStats(pts,MST.closed);
 return `${kv([[t.distance,esc(fmtKm(s.km)+' · '+s.mi.toFixed(1)+' mi')],[t.pointsLabel,String(s.n)],...(MST.closed&&s.area?[[t.area,esc(fmtArea(s.area))],[t.perimeter,esc(fmtKm(s.perimeter))]]:[])])}
 ${s.segments.length?`<h5>${esc(t.segments)}</h5><ol class="dx-ul dxm-seglist">${s.segments.map(v=>`<li>${esc(fmtKm(v))}</li>`).join('')}</ol>`:''}
 <div class="dx-btnrow">${btn('dxmMeasureSave','check',t.saveDrawing,{dis:pts.length<2})}${btn('dxmMeasureReset','undo',t.reset)}</div>`;
}
function routesPanel(){
 const list=routes(),n=MST.sel.length;
 return `<p class="dx-mute">${esc(t.routesText)}</p><div class="dx-btnrow">${btn('dxmMakeRoute','route',t.makeRouteN(n),{dis:n<2})}</div>
 ${list.length?`<ul class="dxm-res routes">${list.map(r=>`<li><button data-a="dxmRouteShow" data-value="${esc(r.id)}"><span class="sw c0"></span><span>${esc(r.name)}<small>${esc(t.routeInfo(r.stops.length,fmtKm(r.km),r.hours.toFixed(1)))}</small></span></button><button class="dxm-x" data-a="dxmRouteDel" data-value="${esc(r.id)}" aria-label="${esc(t.deleteRoute(r.name))}" title="${esc(t.deleteRoute(r.name))}">${dxi('trash')}</button></li>`).join('')}</ul>`:`<p class="dx-mute">${esc(t.noRoutes)}</p>`}`;
}
function shapesPanel(){
 const list=shapes();
 if(!list.length)return `<p class="dx-mute">${esc(t.noShapes)}</p>`;
 return `<ul class="dxm-res routes">${list.map(s=>{const st=measureStats(s.pts,s.kind==='polygon');
  return `<li class="${MST.selShape===s.id?'on':''}"><button data-a="dxmShapeSel" data-value="${esc(s.id)}"><span class="sw c3"></span><span>${esc(s.name)}<small>${esc(t.kinds[s.kind])}${s.kind==='line'?' · '+esc(fmtKm(st.km)):s.kind==='polygon'?' · '+esc(fmtArea(st.area)):''}</small></span></button>${s.kind==='polygon'?`<button class="dxm-x" data-a="dxmInside" data-value="${esc(s.id)}" aria-label="${esc(t.selectInside(s.name))}" title="${esc(t.selectInside(s.name))}">${dxi('cursor')}</button>`:''}<button class="dxm-x" data-a="dxmShapeDel" data-value="${esc(s.id)}" aria-label="${esc(t.deleteShape(s.name))}" title="${esc(t.deleteShape(s.name))}">${dxi('trash')}</button></li>`;}).join('')}</ul>`;
}
function detailsPanel(all){
 const tabs=['details','measure','routes','shapes'].map(k=>`<button role="tab" class="${MST.tab===k?'on':''}" aria-selected="${MST.tab===k}" data-a="dxmTab" data-value="${k}">${esc(t.dtabs[k])}</button>`).join('');
 const body=MST.tab==='measure'?measurePanel():MST.tab==='routes'?routesPanel():MST.tab==='shapes'?shapesPanel():entity360(all);
 return `<aside class="dxm-details" aria-label="${esc(t.detailsLabel)}"><nav class="dx-tabs mini" role="tablist">${tabs}</nav><div class="dxm-dbody">${body}</div></aside>`;
}
// ---------- main ----------
/** The map. mode: 'app' (full page, with all panels) or 'widget' (Workshop, Object View: toolbar, canvas, card, legend, timeline). mod: Workshop module that receives the selection. */
export function mapHtml({mode='app',mod='',focusKeys=null}={}){
 const all=entities(),vis=all.filter(visible),b=BOXES[mode]||BOXES.app;
 const prim=MST.sel.length&&MST.card&&(MST.tool==='select'||MST.tool==='area')?all.find(e=>e.key===MST.sel[MST.sel.length-1]&&visible(e)):null;
 const wide=mode==='app';
 return `<div class="dxm ${wide?'app':'widget'}" data-m="${mode}" data-mod="${esc(mod)}" ${wide?'data-live="1"':''}>
 <div class="dxm-top">${toolbar()}${hint()}</div>
 <div class="dxm-body">
  ${legendPanel(all,vis)}
  <div class="dxm-main">
   <div class="dxm-stage" data-stage>
    <div class="dxm-canvas" data-tool="${MST.tool}">${svgHtml(mode,all,vis,b)}<div class="dxm-box" hidden></div></div>
    ${prim?cardHtml(prim,mode,mod):''}
    ${compass()}
    <div class="dxm-zoom dxm-ui" role="group" aria-label="${esc(t.zoomLabel)}">${ib('dxmZoom','plus',t.zoomIn,'in')}${ib('dxmZoom','minus',t.zoomOut,'out')}${ib('dxmFit','fit',t.fit)}</div>
    ${scaleBar(b)}
   </div>
   ${timeline()}
  </div>
  ${wide?detailsPanel(all):''}
 </div>
 ${mode==='widget'?`<footer class="dxm-foot"><a class="dx-more" href="#/map">${esc(t.openFull)} ${dxi('next')}</a><small class="dx-mute">${esc(GEO_LICENSE)}</small></footer>`:`<footer class="dxm-foot"><small class="dx-mute">${esc(t.baseMap)} ${esc(GEO_LICENSE)}</small></footer>`}
 </div>`;
}
/** Map widget of the Object View (F-OV11): frames the pins of the object (an order shows its customer and deliveries). Same state as the full Map. */
export function objectMapWidget(typeId,id){
 const keys=keysOfObject(typeId,id);
 if(!keys.length)return `<p class="dx-mute">${esc(t.noLocation(typeById(typeId)?.name||typeId))}</p>`;
 const sig=typeId+':'+id;
 if(MST.objSig!==sig){MST.objSig=sig;MST.sel=keys;MST.link=[];MST.selShape=null;MST.card=true;for(const e of entities().filter(x=>keys.includes(x.key)))MST.layers[e.layer]=true;MST.view=viewFor(keys,BOXES.widget);}
 return mapHtml({mode:'widget'});
}
export function pageMap(){
 applyParams();
 return `<div class="dx-page dxm-page">${head(t.title,{icon:'map',sub:t.sub})}${mapHtml({mode:'app'})}</div>`;
}

// ---------- measurement of the canvas (after each render) ----------
/** Pin position on screen for a world point. */
export const toScreen=(wx,wy,b,v=viewPx(b))=>[wx*v.k+v.x,wy*v.k+v.y];
export function applyMapView(root){
 const mode=root.dataset.m,c=root.querySelector('.dxm-canvas');if(!c)return;
 const w=c.clientWidth,h=c.clientHeight;if(!w||!h)return;
 const b=BOXES[mode]={w,h},v=viewPx(b),svg=root.querySelector('.dxm-svg'),vp=root.querySelector('.dxm-vp');
 if(!svg||!vp)return;
 vp.setAttribute('transform',`translate(${v.x.toFixed(1)} ${v.y.toFixed(1)}) scale(${v.k.toFixed(4)})`);
 svg.style.setProperty('--ik',(1/v.k).toFixed(4));
 svg.dataset.z=v.k/kFit(b)>=2.2?'2':'1';
 const sc=root.querySelector('.dxm-scale');
 if(sc){
  const kmPerPx=KM_PER_UNIT/v.k;let km=1;for(const q of [1,2,5,10,20,50,100,200,500,1000,2000]){km=q;if(q/kmPerPx>=64)break;}
  sc.querySelector('i').style.width=Math.round(km/kmPerPx)+'px';sc.querySelector('span').textContent=km.toLocaleString(intlLocale())+' km';
 }
 const card=root.querySelector('[data-card]');
 if(card){
  const stage=root.querySelector('.dxm-stage'),[sx,sy]=toScreen(+card.dataset.wx,+card.dataset.wy,b,v);
  const cw=card.offsetWidth,ch=card.offsetHeight,sw=stage.clientWidth;
  const left=Math.max(8,Math.min(sw-cw-8,sx-cw/2)),below=sy-ch-18<8;
  card.style.left=left+'px';card.style.top=Math.max(8,below?sy+18:sy-ch-18)+'px';
  card.classList.toggle('below',below);
 }
}
export const mountMaps=()=>requestAnimationFrame(()=>document.querySelectorAll('.dxm[data-m]').forEach(applyMapView));
if(typeof window!=='undefined'){
 window.addEventListener('resize',mountMaps);
 new MutationObserver(()=>{if(!document.querySelector('.dxm[data-m]'))return;mountMaps();}).observe(document.getElementById('app')||document.body,{childList:true,subtree:true});
}

// "Open in Map" menu from "Open in..." is in pages/map-real.js (the real map reads t and id); this old screen no longer records.
