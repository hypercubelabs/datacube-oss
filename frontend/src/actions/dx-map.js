// DAT-11: events of the operational Map (pages/map-app.js): buttons, inputs, and the pointer on the canvas (pan, wheel zoom, click to select, box select,
// draw, measure). The view is only repainted (no full render) while panning or zooming, so the management stays smooth.
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {T} from '../core/foundry-strings-vertex.js';
import {unproj,proj,inPolygon} from '../data/dx-geo.js';
import {MST,DAYS,entities,visible,neighbors,planRoute,routes,shapes,addShape,removeShapes,addRoute,removeRoute,nextShapeId,pushToWorkshop} from '../services/dx-map.js';
import {curView,viewPx,kFit,viewFor,applyMapView,toScreen,BOXES,ZMAXR} from '../pages/map-app.js';

const t=T.mp;
const clampZ=z=>Math.max(.8,Math.min(ZMAXR,z));
const boxOf=root=>{const c=root.querySelector('.dxm-canvas');return {w:c.clientWidth,h:c.clientHeight};};
const rootOfDoc=()=>document.querySelector('.dxm[data-m="app"]')||document.querySelector('.dxm[data-m]');
const minPts=k=>k==='polygon'?3:2;

function select(keys,root){
 MST.sel=[...new Set(keys)];MST.link=[];MST.selShape=null;MST.card=true;
 if(MST.sel.length)MST.tab='details';
 const mod=root?.dataset?.mod;
 if(mod&&MST.sel.length)pushToWorkshop(mod,MST.sel[MST.sel.length-1]);
}
function finishDraft(){
 const k=MST.drawKind,pts=MST.draft;
 if(pts.length<minPts(k))return;
 const id=nextShapeId(),n=shapes().filter(s=>s.kind===k).length+1;
 addShape({id,kind:k,pts:pts.map(p=>[+p[0].toFixed(4),+p[1].toFixed(4)]),name:t.shapeName(k,n)});
 MST.draft=[];MST.selShape=id;MST.tab='shapes';MST.layers.shapes=true;
 toast(t.shapeSaved(t.kinds[k]));render();
}
function centerOn(key,z){
 const e=entities().find(x=>x.key===key);if(!e)return;
 const [x,y]=proj(e.lon,e.lat);MST.layers[e.layer]=true;
 MST.view={cx:x,cy:y,z:Math.max(curView().z,z)};
}
/** With "Follow moving deliveries" on, the view frames the deliveries that are on the road at the day shown. */
function follow(){
 if(!MST.follow)return;
 const keys=entities().filter(e=>e.type==='delivery'&&e.st.status==='In transit').map(e=>e.key);
 if(keys.length){const v=viewFor(keys,BOXES.app);MST.view={...v,z:Math.min(v.z,5)};}
}
const stop=()=>{if(MST.timer)clearInterval(MST.timer);MST.timer=0;MST.playing=false;};
function tick(){
 if(!document.querySelector('.dxm[data-m]')){stop();return;}
 if(MST.day>=DAYS-1){stop();render();return;}
 MST.day++;follow();render();
}

export const MAPA={
 dxmTool(el){
  const k=el.dataset.value;
  MST.tool=k;MST.draft=[];
  if(k==='measure')MST.tab='measure';
  if(k==='draw')MST.tab='shapes';
  render();
 },
 dxmDrawKind(el){MST.drawKind=el.dataset.value;MST.draft=[];render();},
 dxmAround(){
  const all=entities(),found=new Set();
  for(const k of MST.sel)for(const n of neighbors(k,all))if(!MST.sel.includes(n))found.add(n);
  if(!found.size){toast(t.noLinkedToast);return;}
  for(const e of all.filter(x=>found.has(x.key)))MST.layers[e.layer]=true;
  MST.link=[...found];MST.sel=[...found,...MST.sel];MST.tab='details';
  toast(t.aroundToast(found.size));render();
 },
 dxmDelete(){
  const id=MST.selShape;if(!id)return;
  const s=shapes().find(x=>x.id===id);
  removeShapes([id]);MST.selShape=null;toast(t.shapeDeleted(s?.name||''));render();
 },
 dxmClear(){MST.sel=[];MST.link=[];MST.selShape=null;render();},
 dxmFinish(){finishDraft();},
 dxmCancel(){MST.draft=[];render();},
 dxmMeasureClose(){MST.closed=!MST.closed;render();},
 dxmMeasureReset(){MST.measure=[];MST.closed=false;render();},
 dxmMeasureSave(){
  const pts=MST.measure;if(pts.length<2)return;
  const kind=MST.closed&&pts.length>2?'polygon':'line',id=nextShapeId(),n=shapes().filter(s=>s.kind===kind).length+1;
  addShape({id,kind,pts:pts.map(p=>[+p[0].toFixed(4),+p[1].toFixed(4)]),name:t.shapeName(kind,n)});
  MST.selShape=id;MST.measure=[];MST.closed=false;MST.tab='shapes';MST.layers.shapes=true;
  toast(t.shapeSaved(t.kinds[kind]));render();
 },
 dxmZoom(el){const v=curView();MST.view={...v,z:clampZ(el.dataset.value==='in'?v.z*1.5:v.z/1.5)};render();},
 dxmFit(){MST.view=MST.sel.length?viewFor(MST.sel,BOXES.app):null;curView();render();},
 dxmFitSel(){MST.view=viewFor(MST.sel,BOXES.app);render();},
 dxmCenter(){const k=MST.sel[MST.sel.length-1];if(k)centerOn(k,4);render();},
 dxmPlay(){
  if(MST.playing){stop();render();return;}
  if(MST.day>=DAYS-1)MST.day=0;
  MST.playing=true;MST.timer=setInterval(tick,900);render();
 },
 dxmStep(el){stop();MST.day=Math.max(0,Math.min(DAYS-1,MST.day+Number(el.dataset.value)));follow();render();},
 dxmLegendTab(el){MST.legendTab=el.dataset.value;render();},
 dxmFound(el){
  const root=el.closest('.dxm')||rootOfDoc();
  select([el.dataset.value],root);centerOn(el.dataset.value,3);render();
 },
 dxmUnsel(el){MST.sel=MST.sel.filter(k=>k!==el.dataset.value);MST.link=MST.link.filter(k=>k!==el.dataset.value);render();},
 dxmCardClose(){MST.card=false;render();},
 dxmTab(el){MST.tab=el.dataset.value;render();},
 dxmMakeRoute(){
  const r=planRoute(MST.sel);if(!r)return;
  const n=routes().length+1;
  addRoute({id:'rt'+Date.now().toString(36),name:t.routeName(n,r.stops[0].title,r.stops[r.stops.length-1].title),...r});
  MST.tab='routes';MST.layers.routes=true;toast(t.routeSaved(r.stops.length));render();
 },
 dxmRouteShow(el){
  const r=routes().find(x=>x.id===el.dataset.value);if(!r)return;
  MST.sel=r.stops.map(s=>s.key);MST.link=[];MST.view=viewFor(MST.sel,BOXES.app);render();
 },
 dxmRouteDel(el){removeRoute(el.dataset.value);toast(t.routeDeleted);render();},
 dxmShapeSel(el){MST.selShape=el.dataset.value;const s=shapes().find(x=>x.id===el.dataset.value);if(s){const p=proj(...s.pts[0]);MST.view={cx:p[0],cy:p[1],z:Math.max(curView().z,2)};}render();},
 dxmShapeDel(el){removeShapes([el.dataset.value]);if(MST.selShape===el.dataset.value)MST.selShape=null;toast(t.shapeDeleted(''));render();},
 dxmInside(el){
  const s=shapes().find(x=>x.id===el.dataset.value);if(!s)return;
  const keys=entities().filter(e=>visible(e)&&inPolygon([e.lon,e.lat],s.pts)).map(e=>e.key);
  if(!keys.length){toast(t.noneInside);return;}
  select(keys,rootOfDoc());MST.selShape=s.id;toast(t.insideToast(keys.length));render();
 }
};
export const MAPI={
 dxmDay(el){stop();MST.day=Number(el.value);follow();render();},
 dxmFollow(el){MST.follow=el.checked;follow();render();},
 dxmLayer(el){MST.layers[el.dataset.value]=el.checked;render();},
 dxmColorBy(el){MST.colorBy=el.value;render();},
 dxmFind(el){MST.findQ=el.value;render();}
};

// ---------- pointer on the canvas ----------
let g=null,last=null;
const hit=el=>({pin:el.closest?.('.pin'),shape:el.closest?.('[data-shape]')});
document.addEventListener('pointerdown',e=>{
 if(e.button!==0)return;
 const c=e.target.closest?.('.dxm-canvas');if(!c)return;
 const root=c.closest('.dxm'),b=boxOf(root);
 if(!b.w)return;
 const mode=MST.tool==='area'&&!hit(e.target).pin?'box':'pan';
 g={root,c,b,sx:e.clientX,sy:e.clientY,moved:false,mode,v0:{...curView()},add:e.shiftKey||e.ctrlKey||e.metaKey,target:e.target,rect:c.getBoundingClientRect()};
});
document.addEventListener('pointermove',e=>{
 if(!g)return;
 const dx=e.clientX-g.sx,dy=e.clientY-g.sy;
 if(!g.moved){if(Math.hypot(dx,dy)<4)return;g.moved=true;g.root.classList.add('panning');}
 if(g.mode==='box'){
  const bx=g.root.querySelector('.dxm-box'),x0=Math.min(g.sx,e.clientX)-g.rect.left,y0=Math.min(g.sy,e.clientY)-g.rect.top;
  bx.hidden=false;bx.style.cssText=`left:${x0}px;top:${y0}px;width:${Math.abs(dx)}px;height:${Math.abs(dy)}px`;
  return;
 }
 const k=viewPx(g.b,g.v0).k;
 MST.view={...g.v0,cx:g.v0.cx-dx/k,cy:g.v0.cy-dy/k};
 applyMapView(g.root);
});
function worldAt(gs,clientX,clientY){
 const v=viewPx(gs.b),px=clientX-gs.rect.left,py=clientY-gs.rect.top;
 return {wx:(px-v.x)/v.k,wy:(py-v.y)/v.k,px,py};
}
function clickAt(gs,e){
 const {pin,shape}=hit(gs.target),tool=MST.tool,now=Date.now();
 const dbl=last&&now-last.t<350&&Math.hypot(e.clientX-last.x,e.clientY-last.y)<8;
 last={t:now,x:e.clientX,y:e.clientY};
 if((tool==='select'||tool==='area')||pin&&!['draw','measure'].includes(tool)){
  if(pin){
   const k=pin.dataset.key;
   select(gs.add?(MST.sel.includes(k)?MST.sel.filter(x=>x!==k):[...MST.sel,k]):[k],gs.root);
  }else if(shape){MST.selShape=shape.dataset.shape;MST.tab='shapes';}
  else{MST.sel=[];MST.link=[];MST.selShape=null;}
  render();return;
 }
 const {wx,wy}=worldAt(gs,e.clientX,e.clientY),ll=unproj(wx,wy);
 if(tool==='draw'){
  const k=MST.drawKind;
  if(k==='point'){
   const id=nextShapeId(),n=shapes().filter(s=>s.kind==='point').length+1;
   addShape({id,kind:'point',pts:[[+ll[0].toFixed(4),+ll[1].toFixed(4)]],name:t.shapeName('point',n)});
   MST.selShape=id;MST.tab='shapes';toast(t.shapeSaved(t.kinds.point));render();return;
  }
  if(dbl&&MST.draft.length>=minPts(k)){finishDraft();return;}
  MST.draft=[...MST.draft,ll];render();return;
 }
 if(tool==='measure'){
  if(dbl&&MST.measure.length>=3){MST.closed=true;render();return;}
  MST.measure=[...MST.measure,ll];MST.tab='measure';render();
 }
}
const endGesture=e=>{
 if(!g)return;
 const gs=g;g=null;gs.root.classList.remove('panning');
 if(gs.moved){
  if(gs.mode==='box'){
   gs.root.querySelector('.dxm-box').hidden=true;
   const r=gs.rect,x0=Math.min(gs.sx,e.clientX)-r.left,x1=Math.max(gs.sx,e.clientX)-r.left,y0=Math.min(gs.sy,e.clientY)-r.top,y1=Math.max(gs.sy,e.clientY)-r.top;
   const v=viewPx(gs.b),keys=entities().filter(visible).filter(en=>{const [wx,wy]=proj(en.lon,en.lat),[sx,sy]=toScreen(wx,wy,gs.b,v);return sx>=x0&&sx<=x1&&sy>=y0&&sy<=y1;}).map(en=>en.key);
   if(keys.length)select(gs.add?[...MST.sel,...keys]:keys,gs.root);else if(!gs.add){MST.sel=[];MST.link=[];}
   toast(keys.length?T.mp.areaToast(keys.length):T.mp.areaNone);render();
  }
  return;
 }
 if(e.type==='pointerup')clickAt(gs,e);
};
document.addEventListener('pointerup',endGesture);
document.addEventListener('pointercancel',()=>{if(!g)return;g.root.classList.remove('panning');g.root.querySelector('.dxm-box').hidden=true;g=null;});
document.addEventListener('wheel',e=>{
 const c=e.target.closest?.('.dxm-canvas');if(!c)return;
 const root=c.closest('.dxm'),b=boxOf(root);if(!b.w)return;
 e.preventDefault();
 const r=c.getBoundingClientRect(),px=e.clientX-r.left,py=e.clientY-r.top,v=curView(),vp=viewPx(b);
 const z=clampZ(v.z*Math.exp(-e.deltaY*.0018)),k=kFit(b)*z,wx=(px-vp.x)/vp.k,wy=(py-vp.y)/vp.k;
 MST.view={z,cx:wx-(px-b.w/2)/k,cy:wy-(py-b.h/2)/k};
 applyMapView(root);
},{passive:false});
document.addEventListener('keydown',e=>{
 const root=e.target.closest?.('.dxm');
 if(!root||e.target.matches?.('input,select,textarea'))return;
 const pin=e.target.closest('.pin'),shape=e.target.closest('[data-shape]');
 if((e.key==='Enter'||e.key===' ')&&pin){
  e.preventDefault();const k=pin.dataset.key;
  select(e.shiftKey?(MST.sel.includes(k)?MST.sel.filter(x=>x!==k):[...MST.sel,k]):[k],root);render();return;
 }
 if((e.key==='Enter'||e.key===' ')&&shape){e.preventDefault();MST.selShape=shape.dataset.shape;MST.tab='shapes';render();return;}
 if(e.key==='Enter'&&MST.tool==='draw'&&MST.draft.length>=minPts(MST.drawKind)){e.preventDefault();finishDraft();return;}
 if(e.key==='Escape'){
  e.preventDefault();
  if(MST.draft.length){MST.draft=[];}else if(MST.measure.length){MST.measure=[];MST.closed=false;}else{MST.sel=[];MST.link=[];MST.selShape=null;}
  render();return;
 }
 if((e.key==='Delete'||e.key==='Backspace')&&MST.selShape){e.preventDefault();MAPA.dxmDelete();}
});
