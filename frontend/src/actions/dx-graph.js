// DAT-9 part 4: events of the reusable graph (pages/dx-graph.js): selection, legend filter, zoom buttons, wheel zoom, drag to pan, keyboard.
import {render} from '../shell/render.js';
import {G,gst,fitView,applyView,mountAll,ZMIN,ZMAX} from '../pages/dx-graph.js';

const stOf=el=>gst(el.dataset.g);
const select=(st,id)=>{st.sel=id;st.onSelect?.(id);};

export const GRA={
 dxgSel(el){const st=stOf(el);select(st,el.dataset.value);render();},
 dxgClear(el){const st=stOf(el);select(st,null);render();},
 dxgType(el){const st=stOf(el),k=el.dataset.value;if(st.off.has(k))st.off.delete(k);else st.off.add(k);render();},
 dxgExp(el){const st=stOf(el);st.onExpand?.(el.dataset.value,el.dataset.dir);},
 dxgReset(el){const st=stOf(el);st.off.clear();st.pos={};select(st,null);st.view=null;st.auto=true;render();},
 dxgZoom(el){
  const st=stOf(el),how=el.dataset.value;
  if(how==='fit'){st.view=null;st.auto=true;render();return;}
  const b=st.box||{w:820,h:520},v=st.view,k=Math.max(ZMIN,Math.min(ZMAX,how==='in'?v.k*1.25:v.k/1.25)),cx=b.w/2,cy=b.h/2;
  st.view={k,x:cx-(cx-v.x)/v.k*k,y:cy-(cy-v.y)/v.k*k};st.auto=false;render();
 }
};

const rootOf=el=>el?.closest?.('.dxg[data-g]');
let drag=null,suppress=false,ndrag=null;
// free layout (Vertex): a node can be dragged; the new position is kept in the view state
document.addEventListener('pointerdown',e=>{
 if(e.button!==0||e.target.closest?.('.dxg-ui'))return;
 const fn=e.target.closest?.('.dxg-n[data-free]'),froot=rootOf(fn),fst=froot&&G[froot.dataset.g];
 if(fn&&fst&&fst.view){ndrag={root:froot,st:fst,el:fn,id:fn.dataset.nid,sx:e.clientX,sy:e.clientY,x:+fn.dataset.x,y:+fn.dataset.y,moved:false};return;}
 const c=e.target.closest?.('.dxg-canvas'),root=rootOf(c);if(!root)return;
 const st=G[root.dataset.g];if(!st||!st.view)return;
 drag={root,st,sx:e.clientX,sy:e.clientY,vx:st.view.x,vy:st.view.y,moved:false};
});
document.addEventListener('pointermove',e=>{
 if(ndrag){
  const dx=e.clientX-ndrag.sx,dy=e.clientY-ndrag.sy;
  if(!ndrag.moved){if(Math.hypot(dx,dy)<4)return;ndrag.moved=true;ndrag.el.classList.add('moving');}
  const k=ndrag.st.view.k;ndrag.nx=ndrag.x+dx/k;ndrag.ny=ndrag.y+dy/k;
  ndrag.el.setAttribute('transform','translate('+ndrag.nx.toFixed(1)+' '+ndrag.ny.toFixed(1)+')');
  return;
 }
 if(!drag)return;
 const dx=e.clientX-drag.sx,dy=e.clientY-drag.sy;
 if(!drag.moved){if(Math.hypot(dx,dy)<4)return;drag.moved=true;drag.root.classList.add('panning');}
 drag.st.view={...drag.st.view,x:drag.vx+dx,y:drag.vy+dy};drag.st.auto=false;
 applyView(drag.root,drag.st);
});
const endDrag=()=>{
 if(ndrag){
  const d=ndrag;ndrag=null;
  if(d.moved){suppress=true;setTimeout(()=>{suppress=false;},0);d.st.pos[d.id]={x:Math.round(d.nx),y:Math.round(d.ny)};render();}
  return;
 }
 if(!drag)return;
 if(drag.moved){suppress=true;setTimeout(()=>{suppress=false;},0);}
 drag.root.classList.remove('panning');drag=null;
};
document.addEventListener('pointerup',endDrag);
document.addEventListener('pointercancel',endDrag);
// a drag must not count as a click on the node under the pointer
document.addEventListener('click',e=>{if(suppress){e.stopPropagation();e.preventDefault();suppress=false;}},true);
document.addEventListener('wheel',e=>{
 const c=e.target.closest?.('.dxg-canvas'),root=rootOf(c);if(!root)return;
 const st=G[root.dataset.g];if(!st||!st.view)return;
 e.preventDefault();
 const r=c.getBoundingClientRect(),px=e.clientX-r.left,py=e.clientY-r.top,v=st.view;
 const k=Math.max(ZMIN,Math.min(ZMAX,v.k*Math.exp(-e.deltaY*.0015)));
 st.view={k,x:px-(px-v.x)/v.k*k,y:py-(py-v.y)/v.k*k};st.auto=false;
 applyView(root,st);
},{passive:false});

// tooltip with the full name
const tipFor=n=>{const root=rootOf(n),tip=root?.querySelector('.dxg-tip');return tip?{root,tip}:null;};
document.addEventListener('pointerover',e=>{
 const n=e.target.closest?.('.dxg-n'),x=n&&tipFor(n);if(!x||drag)return;
 const stage=x.root.querySelector('.dxg-stage'),sr=stage.getBoundingClientRect(),nr=n.getBoundingClientRect();
 x.tip.textContent=n.dataset.tip;x.tip.hidden=false;
 x.tip.style.left=Math.max(8,Math.min(sr.width-x.tip.offsetWidth-8,nr.left-sr.left+nr.width/2-x.tip.offsetWidth/2))+'px';
 x.tip.style.top=Math.max(8,nr.top-sr.top-x.tip.offsetHeight-8)+'px';
});
document.addEventListener('pointerout',e=>{
 const n=e.target.closest?.('.dxg-n');if(!n)return;
 const x=tipFor(n);if(x)x.tip.hidden=true;
});
document.addEventListener('focusin',e=>{
 const n=e.target.closest?.('.dxg-n'),x=n&&tipFor(n);if(!x)return;
 const stage=x.root.querySelector('.dxg-stage'),sr=stage.getBoundingClientRect(),nr=n.getBoundingClientRect();
 x.tip.textContent=n.dataset.tip;x.tip.hidden=false;
 x.tip.style.left=Math.max(8,Math.min(sr.width-x.tip.offsetWidth-8,nr.left-sr.left+nr.width/2-x.tip.offsetWidth/2))+'px';
 x.tip.style.top=Math.max(8,nr.top-sr.top-x.tip.offsetHeight-8)+'px';
});
document.addEventListener('focusout',e=>{const n=e.target.closest?.('.dxg-n'),x=n&&tipFor(n);if(x)x.tip.hidden=true;});

// keyboard: arrows follow connections (left/right) or move inside the column (up/down); Enter selects; Escape clears
document.addEventListener('keydown',e=>{
 const n=e.target.closest?.('.dxg-n'),root=rootOf(e.target);
 if(!root)return;
 const st=G[root.dataset.g];
 if(e.key==='Escape'&&!e.target.closest('[aria-modal="true"]')){
  if(st&&(st.sel||st.sel===undefined)){e.preventDefault();select(st,null);render();}
  return;
 }
 if(!n)return;
 if(e.key==='Enter'||e.key===' '){e.preventDefault();GRA.dxgSel({dataset:{g:root.dataset.g,value:n.dataset.nid}});return;}
 const all=[...root.querySelectorAll('.dxg-n')],byId=Object.fromEntries(all.map(x=>[x.dataset.nid,x]));
 let next=null;
 if(e.key==='ArrowRight')next=(n.dataset.nxt||'').split(',').map(i=>byId[i]).find(Boolean);
 else if(e.key==='ArrowLeft')next=(n.dataset.prv||'').split(',').map(i=>byId[i]).find(Boolean);
 else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
  const col=all.filter(x=>x.dataset.x===n.dataset.x).sort((a,b)=>a.dataset.y-b.dataset.y),i=col.indexOf(n);
  next=col[i+(e.key==='ArrowDown'?1:-1)];
 }
 if(next){e.preventDefault();next.focus();}
});
mountAll();
// the skeleton gives way to the graph once it is ready
window.addEventListener('dxg-ready',()=>render());
