// DAT-9 part 4: reusable graph (own SVG, layered layout by dagre). Used by the Map tab of the Ontology Manager and the Graph mode of Quiver;
// DAT-10 (lineage, Workflow Lineage) and DAT-11 (Vertex) reuse it. Pure drawing + view state: events live in actions/dx-graph.js.
//
//   graphHtml({
//     id,                       // state key (selection, zoom, hidden types survive re-render)
//     label,                    // short name used in the text alternative
//     nodes:[{id,type,title,tone,icon,counters:[{icon,n,label}],badge,code,sub,strip,col,tip}],
//     edges:[{from,to,label}],  // from = left side (source), to = right side (consumer)
//     columns:[{key,title}],    // optional: fixed columns by node.col; the vertical order comes from dagre
//     legend:[{key,label,tone,extra}], // clickable legend; node.type matches key; count is computed
//     mode:'neighbors'|'deps',  // what stays lit when a node is selected (direct neighbors or the full dependency chain)
//     defaultSel, onSelect(id|null), panel(node)=>html, panelEmpty, depLabel(node)=>text,
//     toolbar, footer, legendExtra, eye, empty:{title,text,btn},
//     flow (dots running on the edges, in the color of the source), expand(id)=>({up,down}) hidden neighbors (arrows < and > on the node) + onExpand(id,dir),
//     noDim (the selection does not fade the rest), noPanel (no side panel: the screen shows the details itself), legendPos 'top'.'strip',
//     mode 'down' (only what depends on the selection stays lit: impact analysis)
// DAT-10 extras on a node: ctx ("kind:id", feeds the right-click Open in menu), cls (extra class, e.g. stale), tone also by criterion.
//     // DAT-11 (Vertex): free layout (drag nodes), swimlanes, grouped nodes, edge badge, faded nodes
//     free:true,                // nodes can be dragged; their positions are kept in the view state (gst(id).pos)
//     lanes:[{key,title}],      // horizontal lanes: node.lane picks the lane, dagre only decides the order from left to right
//     faded:Set<id>,            // nodes drawn at low opacity (for example "not yet happened" on the timeline)
//   })
// Node extras: stack (number of objects behind a grouped node, drawn as stacked cards), size (how many objects the node stands for in the legend count),
// state ('ok'|'warn'|'bad': colored ring). Edge extras: label, badge:{text,tone}, tone ('ok'|'warn'|'bad'), dash.
// Node: 160x52 card, 24 px icon tile, title on one line, counters (or $code + tag) below, red status badge. Tones: type, action, auto, neutral, blue, teal,
// indigo, purple, lime, brown, charcoal (see styles/pages/dx-graph.css).
import dagre from '@dagrejs/dagre';
import {esc} from '../core/utils.js';
import {T} from '../core/foundry-strings.js';
import {dxi,dxPaths} from './dx-kit.js';
import '../core/foundry-strings-lineage.js';

export const NW=160,NH=52,GAPX=72,GAPY=24,LEFT=48,TOP=48;
export const ZMIN=.4,ZMAX=2,MINI=.55;
export const G={};
const t=T.gr;
export const gst=id=>G[id]||(G[id]={sel:undefined,view:null,auto:true,off:new Set(),ready:false,box:null,timer:0,pos:{}});
const cut=(s,n)=>{s=String(s??'');return s.length>n?s.slice(0,n-1)+'…':s;};
const ico=(name,tr)=>`<g class="ico" transform="${tr}"><path d="${dxPaths[name]||dxPaths.cube}"/></g>`;

/** Layered layout. Without columns dagre decides x and y; with columns x follows the column and dagre only orders the nodes inside each one. */
export function layoutGraph(nodes,edges,columns,opts={}){
 const g=new dagre.graphlib.Graph();
 g.setGraph({rankdir:'LR',nodesep:GAPY,ranksep:opts.lanes?.length?44:GAPX,edgesep:10,marginx:0,marginy:0});
 g.setDefaultEdgeLabel(()=>({}));
 nodes.forEach(n=>g.setNode(n.id,{width:NW,height:NH}));
 edges.forEach(e=>{if(e.from!==e.to&&g.hasNode(e.from)&&g.hasNode(e.to))g.setEdge(e.from,e.to);});
 dagre.layout(g);
 const pos={},cols=[];
 if(opts.lanes&&opts.lanes.length){
  const lanes=opts.lanes.filter(l=>nodes.some(n=>n.lane===l.key)),LW=44,xs={};
  nodes.forEach(n=>{xs[n.id]=g.node(n.id).x-NW/2;});
  const minx=Math.min(...Object.values(xs));
  const bands=[];let y0=TOP-16,mx=0;
  lanes.forEach(l=>{
   const list=nodes.filter(n=>n.lane===l.key).sort((a,b)=>xs[a.id]-xs[b.id]),placed=[],slot={};
   list.forEach(n=>{const x=xs[n.id]-minx;let j=0;while(placed.some(p=>p.j===j&&Math.abs(p.x-x)<NW+16))j++;placed.push({x,j});slot[n.id]=j;});
   const rows=Math.max(1,...Object.values(slot).map(j=>j+1)),h=rows*NH+(rows-1)*GAPY+32;
   list.forEach(n=>{pos[n.id]={x:LEFT+LW+(xs[n.id]-minx),y:y0+16+slot[n.id]*(NH+GAPY)};mx=Math.max(mx,pos[n.id].x+NW);});
   bands.push({key:l.key,title:l.title,y:y0,h,n:list.length});y0+=h+8;
  });
  return withFree({pos,cols,bands,W:mx+24,H:y0+16},opts);
 }
 if(columns&&columns.length){
  const used=columns.filter(c=>nodes.some(n=>n.col===c.key));
  const byCol=used.map(c=>nodes.filter(n=>n.col===c.key).sort((a,b)=>g.node(a.id).y-g.node(b.id).y));
  const heights=byCol.map(list=>list.length*NH+(list.length-1)*GAPY),H0=Math.max(0,...heights);
  used.forEach((c,i)=>{
   const x=LEFT+i*(NW+GAPX),off=0;
   cols.push({key:c.key,title:c.title,x,n:byCol[i].length});
   byCol[i].forEach((n,j)=>{pos[n.id]={x,y:TOP+off+j*(NH+GAPY)};});
  });
  return withFree({pos,cols,W:LEFT+used.length*NW+Math.max(0,used.length-1)*GAPX+24,H:TOP+H0+24},opts);
 }
 let mx=0,my=0;
 nodes.forEach(n=>{const p=g.node(n.id);pos[n.id]={x:p.x-NW/2+24,y:p.y-NH/2+24};mx=Math.max(mx,pos[n.id].x+NW);my=Math.max(my,pos[n.id].y+NH);});
 return withFree({pos,cols,W:mx+24,H:my+24},opts);
}
/** Free layout: positions the user dragged (opts.free = {id:{x,y}}) replace the computed ones; the canvas grows to hold them. */
function withFree(lay,opts){
 const f=opts.free;if(!f)return lay;
 let W=lay.W,H=lay.H;
 for(const id of Object.keys(lay.pos)){if(f[id]){lay.pos[id]={x:f[id].x,y:f[id].y};}W=Math.max(W,lay.pos[id].x+NW+24);H=Math.max(H,lay.pos[id].y+NH+24);}
 return {...lay,W,H};
}
/** Scale and offset that put the whole graph inside a w x h box. */
export function fitView(W,H,w,h,inset={}){
 const t=inset.t||0,b=inset.b||0,r=inset.r||0,hr=h-t-b,wr=w-r;
 const k=Math.max(ZMIN,Math.min((wr-48)/W,(hr-24)/H,1));
 return {k,x:W*k<wr?(wr-W*k)/2:16,y:t+8};
}
const mid=(a,b,c,d)=>(a+3*b+3*c+d)/8;
/** Edge path: leaves the right side of the source and enters the left side of the target; same column or backwards edges loop around the left side. */
function edgePath(A,B){
 const ay=A.y+NH/2,by=B.y+NH/2;
 if(B.x>=A.x+NW+8){
  const x1=A.x+NW,x2=B.x,d=Math.max(36,(x2-x1)/2);
  return {d:`M${x1} ${ay}C${x1+d} ${ay} ${x2-d} ${by} ${x2} ${by}`,mx:mid(x1,x1+d,x2-d,x2),my:mid(ay,ay,by,by)};
 }
 const x1=A.x,x2=B.x,o=48;
 return {d:`M${x1} ${ay}C${x1-o} ${ay} ${x2-o} ${by} ${x2} ${by}`,mx:mid(x1,x1-o,x2-o,x2),my:mid(ay,ay,by,by)};
}
function closure(start,adj){
 const seen=new Set(),walk=id=>(adj[id]||[]).forEach(n=>{if(!seen.has(n)){seen.add(n);walk(n);}});
 walk(start);return seen;
}
function expandHtml(gid,n,x){
 if(!x)return '';
 const one=(dir,cnt)=>cnt>0?`<g class="xp ${dir}" transform="translate(${dir==='up'?0:NW} ${NH/2})" data-a="dxgExp" data-g="${esc(gid)}" data-dir="${dir}" data-value="${esc(n.id)}" role="button" tabindex="0" aria-label="${esc(T.gr.expandLabel(dir,cnt,n.title))}"><circle r="9"/><path d="${dir==='up'?'M2.5-3.5-1 0l3.5 3.5':'M-2.5-3.5 1 0l-3.5 3.5'}"/><title>${esc(T.gr.expandLabel(dir,cnt,n.title))}</title></g>`:'';
 return one('up',x.up)+one('down',x.down);
}
function nodeHtml(gid,n,p,o){
 const ghost=n.stack>1?`<rect class="ghost" x="8" y="8" width="${NW}" height="${NH}" rx="8"/><rect class="ghost" x="4" y="4" width="${NW}" height="${NH}" rx="8"/>`:'';
 const full=(()=>{
  const row=n.counters?.length
   ?n.counters.slice(0,3).map((c,i)=>`<g transform="translate(${40+i*38} 0)">${ico(c.icon,'translate(0 32) scale(.62)')}<text class="cnt" x="13" y="41">${esc(String(c.n))}</text><title>${esc(c.n+' '+(c.label||''))}</title></g>`).join('')
   :n.code?`<rect class="chip" x="40" y="31" width="${n.code.length*7+8}" height="15" rx="4"/><text class="code" x="44" y="42">${esc(n.code)}</text>${n.sub?`<text class="sub" x="${40+n.code.length*7+14}" y="42">${esc(cut(n.sub,Math.max(4,Math.floor((112-n.code.length*7)/6))))}</text>`:''}`
   :n.sub?`<text class="sub" x="40" y="42">${esc(cut(n.sub,18))}</text>`:'';
  return `<g class="full"><rect class="pill" x="8" y="8" width="24" height="24" rx="6"/>${ico(n.icon||'cube','translate(13 13) scale(.875)')}<text class="ttl" x="40" y="24">${esc(cut(n.title,17))}</text>${row}</g>`;
 })();
 const lw=Math.min(150,cut(n.title,20).length*6.4+16);
 const mini=`<g class="mini"><rect class="pill" x="60" y="10" width="40" height="32" rx="9"/>${ico(n.icon||'cube','translate(70 17) scale(1.25)')}<g transform="translate(80 66)"><rect class="lbl" x="${-lw/2}" y="-11" width="${lw}" height="17" rx="8.5"/><text class="lt" text-anchor="middle" y="1.5">${esc(cut(n.title,20))}</text></g></g>`;
 const strip=o.band?`<path class="strip gold" d="M.6 5A8 8 0 0 1 8 0h144a8 8 0 0 1 7.4 5z"/>`:n.strip?`<path class="strip" d="M.6 5A8 8 0 0 1 8 0h144a8 8 0 0 1 7.4 5z"/>`:'';
 const badge=n.badge?`<g class="badge" transform="translate(154 3)"><circle r="8"/><text y="3.5" text-anchor="middle">${esc(cut(n.badge,2))}</text></g>`:'';
 return `<g class="dxg-n tone-${n.tone||'neutral'} ${n.cls||''} ${o.dim?'dim':''} ${o.sel?'sel':''} ${o.nb?'nb':''} ${n.stack>1?'grp':''}" ${o.free?'data-free="1"':''} transform="translate(${p.x} ${p.y})" data-x="${p.x}" data-y="${p.y}" data-nid="${esc(n.id)}" data-nxt="${esc(o.nxt)}" data-prv="${esc(o.prv)}" data-tip="${esc(n.tip||n.title)}" ${n.ctx?`data-ctx="${esc(n.ctx)}" `:''}tabindex="0" role="button" aria-pressed="${o.sel}" aria-label="${esc(n.title+(n.sub?', '+n.sub:'')+(n.counters?.length?', '+n.counters.map(c=>c.n+' '+(c.label||'')).join(', '):''))}" data-a="dxgSel" data-g="${esc(gid)}" data-value="${esc(n.id)}">${ghost}<rect class="card" width="${NW}" height="${NH}" rx="8"/>${n.state?`<rect class="ring ${n.state}" width="${NW}" height="${NH}" rx="8"/>`:''}${strip}${full}${mini}${badge}${expandHtml(gid,n,o.exp)}</g>`;
}
function skeleton(){
 return `<div class="dxg-stage dxg-skel" role="status" aria-label="${esc(t.loading)}"><div class="dxg-canvas"><div class="dxg-sk-row">${[0,1,2].map(()=>`<div class="dxg-sk"><i></i><b></b><s></s></div>`).join('')}</div></div></div>`;
}
export function graphHtml(o){
 const id=o.id,st=gst(id),T0=T.gr;
 st.onSelect=o.onSelect||null;st.onExpand=o.onExpand||null;
 if(!st.ready){
  if(!st.timer)st.timer=setTimeout(()=>{st.ready=true;st.timer=0;window.dispatchEvent(new CustomEvent('dxg-ready'));},120);
  return `<div class="dxg" data-g="${esc(id)}">${skeleton()}<aside class="dxg-panel"><header><h3>${esc(T0.loading)}</h3></header></aside></div>`;
 }
 const nodes=o.nodes||[],edges=(o.edges||[]).filter(e=>nodes.some(n=>n.id===e.from)&&nodes.some(n=>n.id===e.to));
 if(!nodes.length)return `<div class="dxg-empty">${o.empty?`<strong>${esc(o.empty.title)}</strong><p>${esc(o.empty.text)}</p>${o.empty.btn||''}`:`<strong>${esc(T0.emptyTitle)}</strong><p>${esc(T0.emptyText)}</p>`}</div>`;
 const byId=Object.fromEntries(nodes.map(n=>[n.id,n]));
 const lay=layoutGraph(nodes,edges,o.columns,{lanes:o.lanes,free:o.free?st.pos:null});
 st.W=lay.W;st.H=lay.H;
 const sel=(()=>{const s=st.sel===undefined?o.defaultSel:st.sel;return s&&byId[s]?s:null;})();
 const fade=!o.noDim;
 const off=st.off,visible=n=>!off.has(n.type);
 const out={},inn={};edges.forEach(e=>{(out[e.from]||=[]).push(e.to);(inn[e.to]||=[]).push(e.from);});
 let focus=null,activeE=()=>false;
 if(sel){
  if(o.mode==='down'){
   if(o.impactFn){focus=new Set([sel,...o.impactFn(sel)]);activeE=e=>focus.has(e.from)&&focus.has(e.to)&&(!e.link||e.from===sel||e.to===sel);}
   else{const down=closure(sel,out);focus=new Set([sel,...down]);activeE=e=>(down.has(e.from)||e.from===sel)&&down.has(e.to);}
  }else if(o.mode==='deps'){
   const up=closure(sel,inn),down=closure(sel,out);
   focus=new Set([sel,...up,...down]);
   activeE=e=>(up.has(e.from)||e.from===sel)&&(up.has(e.to)||e.to===sel)||(down.has(e.from)||e.from===sel)&&(down.has(e.to)||e.to===sel);
  }else{
   focus=new Set([sel,...(out[sel]||[]),...(inn[sel]||[])]);
   activeE=e=>e.from===sel||e.to===sel;
  }
 }
 st.inset={t:56,b:56,r:o.legendPos=='top'?276:0};
 if(!st.view){const b=st.box||{w:820,h:520};st.view=fitView(lay.W,lay.H,b.w,b.h,st.inset);st.auto=true;}
 const v=st.view,mini=v.k<MINI;
 const gid=esc(id).replace(/[^a-zA-Z0-9_-]/g,'_');
 const bands=(lay.bands||[]).map(b=>`<g class="dxg-lane"><rect x="8" y="${b.y}" width="${lay.W-16}" height="${b.h}" rx="10"/><rect class="tab" x="8" y="${b.y}" width="28" height="${b.h}" rx="10"/><text transform="translate(26 ${b.y+b.h/2}) rotate(-90)" text-anchor="middle">${esc(cut(b.title,Math.max(6,Math.floor(b.h/7))))}</text></g>`).join('');
 const lanes=bands+lay.cols.map(c=>`<g class="dxg-col"><rect x="${c.x-12}" y="8" width="${NW+24}" height="${lay.H-16}" rx="10"/><text x="${c.x}" y="30">${esc(c.title)}</text><text class="n" x="${c.x+NW}" y="30" text-anchor="end">${c.n}</text></g>`).join('');
 const edgeSvg=edges.filter(e=>visible(byId[e.from])&&visible(byId[e.to])).map(e=>{
  const A=lay.pos[e.from],B=lay.pos[e.to],p=edgePath(A,B),on=sel&&activeE(e),dim=fade&&sel&&!on&&!(focus.has(e.from)&&focus.has(e.to));
  const lab=e.label?`<g class="elab" transform="translate(${p.mx} ${p.my})"><rect x="${-(e.label.length*3.2+8)}" y="-9" width="${e.label.length*6.4+16}" height="18" rx="9"/><text text-anchor="middle" y="4">${esc(e.label)}</text></g>`:'';
  const fl=o.flow&&!on?`<path class="fl tone-${byId[e.from].tone||'neutral'}" d="${p.d}"/>`:'';
  return `<g class="dxg-e ${on?'on':''} ${dim?'dim':''} ${e.tone?'t-'+e.tone:''} ${e.dash?'dash':''}"><path class="ln" d="${p.d}" marker-end="url(#${gid}-${on?'on':'off'})"/>${fl}${lab}</g>`;
 }).join('');
 const nodeSvg=nodes.filter(visible).map(n=>nodeHtml(id,n,lay.pos[n.id],{
  dim:fade&&focus&&!focus.has(n.id)||o.faded?.has(n.id),free:!!o.free,sel:n.id===sel,nb:focus&&focus.has(n.id)&&n.id!==sel,band:(o.mode==='deps'||o.mode==='down')&&n.id===sel,
  exp:o.expand?o.expand(n.id):null,nxt:(out[n.id]||[]).filter(x=>visible(byId[x])).join(','),prv:(inn[n.id]||[]).filter(x=>visible(byId[x])).join(',')
 })).join('');
 const shown=nodes.filter(visible).length;
 const counts={};nodes.forEach(n=>{counts[n.type]=(counts[n.type]||0)+(n.size||1);});
 const legend=(o.legend||[]).map(l=>{
  const hid=off.has(l.key);
  return `<div class="dxg-lg-row"><button class="dxg-lg ${hid?'off':''}" data-a="dxgType" data-g="${esc(id)}" data-value="${esc(l.key)}" aria-pressed="${!hid}" title="${esc(hid?T0.show:T0.hide)}"><i class="sw tone-${l.tone||'neutral'}"></i><span>${esc(l.label)}</span><em>${counts[l.key]||0}</em>${o.eye?dxi(hid?'eyeoff':'eye'):''}</button>${l.extra||''}</div>`;
 }).join('');
 const selNode=sel?byId[sel]:null;
 const btn=(act,val,icon,label)=>`<button class="dxg-b" data-a="${act}" data-g="${esc(id)}" ${val?`data-value="${val}"`:''} aria-label="${esc(label)}" title="${esc(label)}">${dxi(icon)}</button>`;
 const summary=T0.summary(o.label||'',shown,edges.length);
 return `<div class="dxg ${o.mode==='deps'||o.mode==='down'?'deps':''} ${o.flow?'flow':''} ${o.legendPos==='top'?'lg-top':''} ${o.legendPos==='strip'?'lg-strip':''} ${o.noPanel?'nopanel':''} ${o.free?'free':''}" data-g="${esc(id)}">
 <div class="dxg-stage ${mini?'mini':''}" data-stage>
  <div class="dxg-canvas">
   <svg class="dxg-svg" role="group" aria-label="${esc(summary)}"><defs>${['off','on'].map(k=>`<marker id="${gid}-${k}" class="mk-${k}" viewBox="0 0 6 6" refX="6" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 6 3 0 6z"/></marker>`).join('')}</defs>
    <g class="dxg-vp" transform="translate(${v.x.toFixed(1)} ${v.y.toFixed(1)}) scale(${v.k.toFixed(3)})">${lanes}<g class="dxg-edges">${edgeSvg}</g><g class="dxg-nodes">${nodeSvg}</g></g></svg>
  </div>
  <div class="dxg-tip" role="tooltip" hidden></div>
  <div class="dxg-bar dxg-ui" role="toolbar" aria-label="${esc(T0.tools)}"><button class="btn dx-sm" data-a="dxgReset" data-g="${esc(id)}">${dxi('flow')}${esc(T0.reset)}</button>${o.toolbar||''}</div>
  ${selNode&&(o.mode==='deps'||o.mode==='down')?`<div class="dxg-band dxg-ui" role="status">${dxi('eye')}<strong>${esc(T0.viewing)}</strong><span>${esc(o.depLabel?o.depLabel(selNode):selNode.title)}</span><button class="btn dx-sm" data-a="dxgClear" data-g="${esc(id)}">${esc(T0.exit)}</button></div>`:''}
  <div class="dxg-legend dxg-ui" role="group" aria-label="${esc(T0.legend)}"><strong>${esc(o.legendTitle||T0.legend)}</strong>${legend}${o.legendExtra||''}</div>
  <div class="dxg-zoom dxg-ui" role="group" aria-label="${esc(T0.zoomLabel)}">${btn('dxgZoom','in','plus',T0.zoomIn)}${btn('dxgZoom','out','minus',T0.zoomOut)}${btn('dxgZoom','fit','fit',T0.fit)}<span class="dxg-pct" aria-live="polite">${Math.round(v.k*100)}%</span></div>
  ${o.footer?`<div class="dxg-foot dxg-ui">${o.footer}</div>`:''}
 </div>
 ${o.noPanel?'':`<aside class="dxg-panel" aria-label="${esc(T0.details)}"><header><h3>${selNode?esc(selNode.title):esc(T0.details)}</h3>${selNode?`<button class="btn dx-sm" data-a="dxgClear" data-g="${esc(id)}">${esc(T0.clear)}</button>`:''}</header>${selNode&&o.panel?o.panel(selNode):`<p class="dx-mute">${esc(o.panelEmpty||T0.selectNode)}</p>`}</aside>`}
</div>`;
}
/** After the HTML is in the page: measures the canvas and, while the user has not moved the view, fits the graph to it. */
export function mountGraph(id){
 const root=document.querySelector(`.dxg[data-g="${CSS.escape(id)}"]`),st=G[id];
 if(!root||!st||!st.W)return;
 const c=root.querySelector('.dxg-canvas');if(!c)return;
 const w=c.clientWidth,h=c.clientHeight;if(!w||!h)return;
 st.box={w,h};
 if(st.auto){const lg=root.querySelector('.dxg-legend'),floating=lg&&getComputedStyle(lg).position==='absolute';st.view=fitView(st.W,st.H,w,h,floating?st.inset:{t:8,b:56});}
 applyView(root,st);
}
export function applyView(root,st){
 const vp=root.querySelector('.dxg-vp');if(!vp)return;
 const v=st.view;
 vp.setAttribute('transform',`translate(${v.x.toFixed(1)} ${v.y.toFixed(1)}) scale(${v.k.toFixed(3)})`);
 const p=root.querySelector('.dxg-pct'),txt=Math.round(v.k*100)+'%';if(p&&p.textContent!==txt)p.textContent=txt;
 root.querySelector('.dxg-stage')?.classList.toggle('mini',v.k<MINI);
}
export const mountAll=()=>requestAnimationFrame(()=>document.querySelectorAll('.dxg[data-g]').forEach(r=>mountGraph(r.dataset.g)));
if(typeof window!=='undefined'){
 window.addEventListener('resize',mountAll);
 new MutationObserver(()=>{if(!document.querySelector('.dxg[data-g]'))return;mountAll();}).observe(document.getElementById('app')||document.body,{childList:true,subtree:true});
}
