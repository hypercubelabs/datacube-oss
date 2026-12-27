// DAT-11: logic of the operational Map (app and widget). Pure logic, no HTML: entities placed on the map (warehouses, customers, suppliers, deliverries) derived
// from the ontology objects of Lumina Distribution, layers, color by property, links between pins (search around), timeline, measurements, drawings and routes.
// Drawings and routes are saved in the local state (key "map" of the dx document); the view, tool and selection are volatile and shared by the Map app and the widgets,
// so the widget opens the full Map with the same state.
import {D,mutate,objectsOf,typeById,val} from './dx-data.js';
import {CITY,STATE_CITY,haversine,pathLength,polygonArea,inPolygon,lerp} from '../data/dx-geo.js';
import {MAP_SELECTION_VAR,modById,setValue,varById,cfgOf} from './dx-ws.js';
import {T} from '../core/foundry-strings-vertex.js';
import {phrase, intlLocale} from '../core/i18n.js';

// ---------- time ----------
export const T0='2026-10-10';
export const DAYS=15;
export const TODAY=11;
const MON=[phrase('Jan'),phrase('Feb'),phrase('Mar'),phrase('Apr'),phrase('May'),phrase('Jun'),phrase('Jul'),phrase('Aug'),phrase('Sep'),phrase('Oct'),phrase('Nov'),phrase('Dec')];
export const dayIdx=iso=>Math.round((Date.parse(iso+'T00:00:00Z')-Date.parse(T0+'T00:00:00Z'))/864e5);
export const dayLabel=i=>{const d=new Date(Date.parse(T0+'T00:00:00Z')+i*864e5);return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;};

// ---------- volatile state (shared by the app and the widgets) ----------
export const LAYERS=['warehouse','customer','supplier','delivery','routes','shapes','labels'];
export const MST={
 view:null,box:null,auto:true,
 tool:'select',        // select | area | draw | measure
 drawKind:'polygon',   // point | line | polygon
 draft:[],measure:[],closed:false,
 sel:[],selShape:null,link:[],
 layers:{warehouse:true,customer:true,supplier:false,delivery:true,routes:true,shapes:true,labels:true},
 colorBy:'type',legendTab:'legend',findQ:'',follow:false,
 day:TODAY,playing:false,timer:0,
 tab:'details',openKey:'',card:true
};

// ---------- persisted part ----------
const mapData=()=>D().map||{shapes:[],routes:[]};
export const shapes=()=>mapData().shapes||[];
export const routes=()=>mapData().routes||[];
const edit=fn=>mutate(d=>{d.map||={shapes:[],routes:[]};d.map.shapes||=[];d.map.routes||=[];fn(d.map);});
export const addShape=s=>edit(m=>m.shapes.push(s));
export const removeShapes=ids=>edit(m=>{m.shapes=m.shapes.filter(s=>!ids.includes(s.id));});
export const renameShape=(id,name)=>edit(m=>{const s=m.shapes.find(x=>x.id===id);if(s)s.name=name;});
export const addRoute=r=>edit(m=>m.routes.push(r));
export const removeRoute=id=>edit(m=>{m.routes=m.routes.filter(r=>r.id!==id);});
export const nextShapeId=()=>'sh'+Date.now().toString(36)+Math.random().toString(36).slice(2,4);

// ---------- entities ----------
const hash=s=>[...String(s)].reduce((h,c)=>(h*31+c.charCodeAt(0))>>>0,7);
const jitter=(id,amp)=>[((hash(id)%1000)/1000-.5)*amp,((hash(id+'y')%1000)/1000-.5)*amp];
const place=(city,id,amp)=>{const c=CITY[city]||CITY['São Paulo'],j=jitter(id,amp);return [c[0]+j[0],c[1]+j[1]];};
const UTIL={'WH-SP02':84,'WH-RJ01':71,'WH-PR01':93,'WH-BA01':66,'WH-RS01':58};
const STATE_REGION={SP:'Southeast',MG:'Southeast',RS:'South',BA:'Northeast',PE:'Northeast',AM:'North'};
export const LAYER_TYPE={warehouse:'warehouse',customer:'customer',supplier:'supplier',delivery:'delivery'};
const ordersOf=()=>objectsOf('order');
const orderByNumber=n=>ordersOf().find(o=>o.id===n);
const custByName=n=>objectsOf('customer').find(c=>c.name===n);

/** Where a delivery is on a given day: waiting at the warehouse, moving to the customer, or arrived. */
export function deliveryAt(d,wh,cu,day){
 const dep=dayIdx(d.departed_at),km=haversine(wh,cu),travel=Math.max(1,Math.round(km/600));
 const sit=d.situation;
 let status=sit,f=0;
 if(sit==='Held at warehouse'||sit==='Scheduled'){status=day<dep?'Scheduled':sit;f=0;}
 else{
  f=Math.max(0,Math.min(1,(day-dep)/travel));
  if(sit==='In transit')f=Math.min(f,.85);
  status=day<dep?'Scheduled':f>=1?'Delivered':'In transit';
  if(sit==='Delivered'&&f>=1)status='Delivered';
 }
 const j=jitter(d.delivery_id,.5);
 const base=lerp(wh,cu,f);
 return {pos:f===0?[wh[0]+j[0],wh[1]+j[1]]:f===1?cu:base,status,f,km,travel,dep};
}
/** All pins on the map for a given day of the timeline. */
export function entities(day=MST.day){
 const out=[];
 const whs=objectsOf('warehouse'),cus=objectsOf('customer'),sups=objectsOf('supplier'),dls=objectsOf('delivery');
 const openOf=name=>ordersOf().filter(o=>o.customer===name&&o.status!=='Delivered'&&o.status!=='Cancelled');
 for(const w of whs){
  const u=UTIL[w.warehouse_id]??70,[lon,lat]=place(w.city,w.warehouse_id,.12);
  out.push({key:'warehouse:'+w.warehouse_id,type:'warehouse',id:w.warehouse_id,title:w.name,sub:w.city,city:w.city,lon,lat,layer:'warehouse',
   attrs:{type:'Warehouse',region:w.region,status:u>=90?'High load':u>=70?'Medium load':'Low load'},rec:w,util:u});
 }
 for(const c of cus){
  const [lon,lat]=place(c.city,c.customer_id,.6),o=openOf(c.name),late=o.filter(x=>x.status==='Late');
  out.push({key:'customer:'+c.customer_id,type:'customer',id:c.customer_id,title:c.name,sub:c.city,city:c.city,lon,lat,layer:'customer',
   attrs:{type:'Customer',region:c.region,status:late.length?'Late orders':o.length?'Open orders':'No open orders'},rec:c,open:o,late});
 }
 for(const s of sups){
  const city=STATE_CITY[s.state]||'São Paulo',[lon,lat]=place(city,s.supplier_id,.9);
  const r=Number(s.on_time_rate);
  out.push({key:'supplier:'+s.supplier_id,type:'supplier',id:s.supplier_id,title:s.name,sub:s.category+' · '+s.state,city,lon,lat:lat+.5,layer:'supplier',
   attrs:{type:'Supplier',region:STATE_REGION[s.state]||'Southeast',status:r<.8?'At risk':r<.9?'Watch':'Reliable'},rec:s});
 }
 const byKey=Object.fromEntries(out.map(e=>[e.key,e]));
 for(const d of dls){
  const wh=byKey['warehouse:'+d.warehouse_id],ord=orderByNumber(d.order_id),cu=ord&&custByName(ord.customer),cue=cu&&byKey['customer:'+cu.customer_id];
  if(!wh)continue;
  const a=[wh.lon,wh.lat],b=cue?[cue.lon,cue.lat]:a,st=deliveryAt(d,a,b,day);
  out.push({key:'delivery:'+d.delivery_id,type:'delivery',id:d.delivery_id,title:d.code,sub:d.order_id,city:wh.city,lon:st.pos[0],lat:st.pos[1],layer:'delivery',
   attrs:{type:'Delivery',region:wh.attrs.region,status:st.status},rec:d,order:ord,from:wh.key,to:cue?.key||'',st});
 }
 return out;
}
export const entityByKey=(key,day)=>entities(day).find(e=>e.key===key)||null;
export const visible=(e)=>!!MST.layers[e.layer];

/** Orders that stand for a pin in the Workshop (the selection variable holds an order). */
export function orderOf(e){
 if(!e)return '';
 if(e.type==='delivery')return e.rec.order_id;
 const pick=list=>[...list].sort((a,b)=>(b.status==='Late')-(a.status==='Late')||b.days-a.days)[0]?.id||'';
 if(e.type==='customer')return pick(e.open.length?e.open:ordersOf().filter(o=>o.customer===e.rec.name));
 if(e.type==='supplier')return pick(ordersOf().filter(o=>o.supplier===e.rec.name&&o.status!=='Delivered'));
 if(e.type==='warehouse')return pick(objectsOf('delivery').filter(d=>d.warehouse_id===e.id).map(d=>orderByNumber(d.order_id)).filter(o=>o&&o.status!=='Delivered'));
 return '';
}
/** Pins that show an order: its customer and its deliveries. */
export function keysOfObject(typeId,id){
 const all=entities();
 if(typeId==='order'){
  const o=orderByNumber(id);if(!o)return [];
  const c=custByName(o.customer);
  return [...(c?['customer:'+c.customer_id]:[]),...all.filter(e=>e.type==='delivery'&&e.rec.order_id===id).map(e=>e.key)];
 }
 const k=typeId+':'+id;
 return all.some(e=>e.key===k)?[k]:[];
}
export const mapTypes=['warehouse','customer','supplier','delivery'];
export const isOnMap=typeId=>typeId==='order'||mapTypes.includes(typeId);

/** Pins linked to a pin (used by Search around). */
export function neighbors(key,all=entities()){
 const e=all.find(x=>x.key===key);if(!e)return [];
 const out=new Set(),by=Object.fromEntries(all.map(x=>[x.key,x]));
 const dls=all.filter(x=>x.type==='delivery');
 if(e.type==='warehouse')dls.filter(d=>d.from===key).forEach(d=>{out.add(d.key);if(d.to)out.add(d.to);});
 if(e.type==='customer')dls.filter(d=>d.to===key).forEach(d=>{out.add(d.key);out.add(d.from);});
 if(e.type==='delivery'){out.add(e.from);if(e.to)out.add(e.to);const s=all.find(x=>x.type==='supplier'&&x.rec.name===e.order?.supplier);if(s)out.add(s.key);}
 if(e.type==='supplier'){
  ordersOf().filter(o=>o.supplier===e.rec.name).forEach(o=>{const c=custByName(o.customer);if(c)out.add('customer:'+c.customer_id);dls.filter(d=>d.rec.order_id===o.id).forEach(d=>out.add(d.key));});
 }
 if(e.type==='customer'){
  ordersOf().filter(o=>o.customer===e.rec.name).forEach(o=>{const s=all.find(x=>x.type==='supplier'&&x.rec.name===o.supplier);if(s)out.add(s.key);});
 }
 out.delete(key);
 return [...out].filter(k=>by[k]);
}
/** Pairs of linked pins to draw as thin lines while something is selected. */
export function linkPairs(keys,all=entities()){
 const set=new Set(keys),pairs=[];
 for(const k of keys)for(const n of neighbors(k,all))if(set.has(n)&&k<n)pairs.push([k,n]);
 return pairs;
}

// ---------- color by property ----------
export const COLOR_BY=['type','region','status'];
const FIXED={
 Warehouse:0,Customer:1,Supplier:2,Delivery:6,
 Southeast:0,South:1,Northeast:2,Midwest:6,North:7,
 'High load':4,'Medium load':3,'Low load':5,'Late orders':4,'Open orders':3,'No open orders':5,'At risk':4,Watch:3,Reliable:5,
 Scheduled:7,'In transit':0,'Held at warehouse':4,Delivered:5
};
export const colorIndex=v=>FIXED[v]??(hash(v)%8);
export function legendFor(ents,by=MST.colorBy){
 const m=new Map();
 for(const e of ents){const v=e.attrs[by];m.set(v,(m.get(v)||0)+1);}
 return [...m.entries()].map(([value,n])=>({value,n,c:colorIndex(value)})).sort((a,b)=>a.c-b.c||String(a.value).localeCompare(String(b.value)));
}

// ---------- cards, 360 panel ----------
const usd=v=>'$'+Number(v).toLocaleString(intlLocale(),{maximumFractionDigits:0});
/** Metrics of the small card on the pin and of the Entity 360 panel. */
export function metricsOf(e){
 const t=T.mp.m;
 if(e.type==='warehouse'){
  const held=objectsOf('delivery').filter(d=>d.warehouse_id===e.id&&(d.situation==='Held at warehouse'||d.situation==='Scheduled')).length;
  return [[t.capacity,Number(e.rec.capacity).toLocaleString(intlLocale())+' '+t.pallets],[t.util,e.util+'%'],[t.waiting,String(held)],[t.manager,e.rec.manager]];
 }
 if(e.type==='customer'){
  const all=ordersOf().filter(o=>o.customer===e.rec.name);
  return [[t.openOrders,String(e.open.length)],[t.lateOrders,String(e.late.length)],[t.orderValue,usd(all.reduce((s,o)=>s+o.value,0))],[t.credit,usd(e.rec.credit_limit)]];
 }
 if(e.type==='supplier'){
  const open=ordersOf().filter(o=>o.supplier===e.rec.name&&o.status!=='Delivered').length;
  return [[t.onTime,Math.round(e.rec.on_time_rate*100)+'%'],[t.rating,e.rec.rating+' / 5'],[t.category,e.rec.category],[t.openOrders,String(open)]];
 }
 return [[t.order,e.rec.order_id],[t.status,e.attrs.status],[t.departed,dayLabel(dayIdx(e.rec.departed_at))],[t.distance,Math.round(e.st.km).toLocaleString(intlLocale())+' km']];
}
/** Properties of the object behind the pin, as the ontology defines them. */
export function propsOf(e){
 const x=typeById(e.type);if(!x)return [];
 return x.props.filter(p=>p.vis!=='Hidden').map(p=>[p.name,val(e.type,e.rec,p.key)]).filter(r=>r[1]!==undefined&&r[1]!=='');
}
/** Recent changes related to the pin (order history). */
export function activityOf(e){
 const ids=new Set(e.type==='delivery'?[e.rec.order_id]:e.type==='customer'?ordersOf().filter(o=>o.customer===e.rec.name).map(o=>o.id):e.type==='supplier'?ordersOf().filter(o=>o.supplier===e.rec.name).map(o=>o.id):objectsOf('delivery').filter(d=>d.warehouse_id===e.id).map(d=>d.order_id));
 return (D().history||[]).filter(h=>ids.has(h.obj)).slice(0,4);
}
export const searchEntities=q=>{
 const s=String(q||'').trim().toLowerCase();if(!s)return [];
 return entities().filter(e=>[e.title,e.id,e.sub,e.city,e.attrs.region,e.attrs.status].some(x=>String(x).toLowerCase().includes(s))).slice(0,30);
};

// ---------- measures ----------
export function measureStats(pts,closed){
 const km=pathLength(pts,closed&&pts.length>2);
 return {n:pts.length,km,mi:km*.621371,area:closed&&pts.length>2?polygonArea(pts):0,perimeter:closed&&pts.length>2?pathLength(pts,true):0,
  segments:pts.slice(1).map((p,i)=>haversine(pts[i],p))};
}
export const fmtKm=v=>v>=100?Math.round(v).toLocaleString(intlLocale())+' km':v.toFixed(1)+' km';
export const fmtArea=v=>v>=100?Math.round(v).toLocaleString(intlLocale())+' km²':v.toFixed(1)+' km²';

// ---------- routes ----------
/** Orders the stops by nearest neighbor, starting at a warehouse when there is one. */
export function planRoute(keys){
 const ents=entities().filter(e=>keys.includes(e.key));
 if(ents.length<2)return null;
 const start=ents.find(e=>e.type==='warehouse')||ents[0],rest=ents.filter(e=>e!==start),order=[start];
 while(rest.length){
  const last=order[order.length-1];
  rest.sort((a,b)=>haversine([last.lon,last.lat],[a.lon,a.lat])-haversine([last.lon,last.lat],[b.lon,b.lat]));
  order.push(rest.shift());
 }
 const pts=order.map(e=>[e.lon,e.lat]),km=pathLength(pts);
 return {stops:order.map(e=>({key:e.key,title:e.title,lon:e.lon,lat:e.lat})),km,hours:km/60+(order.length-1)*.5};
}

// ---------- Workshop link ----------
/** Writes the selected pin into the selection variable of the module (and into "Selected object" when the widget asks for it). Returns the order id. */
export function pushToWorkshop(modId,key){
 const m=modById(modId);if(!m)return '';
 const e=entityByKey(key),id=orderOf(e);
 if(!id)return '';
 const c=cfgOf(m,'map'),outId=c.out!==undefined&&c.out!==''?c.out:MAP_SELECTION_VAR;
 if(varById(m,outId))setValue(m,outId,id);
 if(String(c.alsoSel)!=='false'&&outId!=='sel'&&varById(m,'sel'))setValue(m,'sel',id);
 return id;
}
