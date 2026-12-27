// DAT-9 part 3: logic of the Workshop. Variables (object set, selected object, page value) that bind widgets, widget settings, KPIs with
// comparison, and the simulated data of the extra pages (Alerts, Material Orders, Process Mining). Pure logic: no HTML here.
import {phrase} from '../core/i18n.js';
import {DX} from '../data/dx-lumina.js';
import {D,mutate,objectsOf,val,typeById,objId,findObj,now} from './dx-data.js';

const clone=x=>structuredClone(x);
export const WSV=()=>DX.workshop;
export const modById=id=>D().modules.find(m=>m.id===id);

// ---------- variables ----------
/** Variables every module starts with. "mapSel" is the selection variable the map widget writes to (DAT-11 reads it). */
export const defaultVars=m=>[
 {id:'fStatus',name:phrase('Status filter'),kind:'page',type:m?.type||'order',prop:'status',value:'Late'},
 {id:'fPrio',name:phrase('Priority filter'),kind:'page',type:m?.type||'order',prop:'priority',value:''},
 {id:'orders',name:phrase('Orders'),kind:'set',type:m?.type||'order',src:'all',by:['fStatus','fPrio']},
 {id:'sel',name:phrase('Selected object'),kind:'object',type:m?.type||'order',value:m?.id==='m1'?'LUM-2026-004871':''},
 {id:'mapSel',name:phrase('Map selection'),kind:'object',type:m?.type||'order',value:'',note:'map'}
];
export const MAP_SELECTION_VAR='mapSel';
export const varsOf=m=>m?.vars||defaultVars(m);
export const varById=(m,id)=>varsOf(m).find(v=>v.id===id);
const key=(m,id)=>m.id+'.'+id;
/** Current value of a page or object variable (volatile while the app is open; the start value is saved with the module). */
export function getVal(m,id){
 const k=key(m,id),st=(WSV().vals||={});
 if(k in st)return st[k];
 return varById(m,id)?.value??'';
}
export function setValue(m,id,v){(WSV().vals||={})[key(m,id)]=v;}
export const selectedId=(m,id='sel')=>getVal(m,id);
/** Writes the start value of a variable into the module (so a reload starts from it). */
export function editVars(modId,fn){
 mutate(d=>{const m=d.modules.find(x=>x.id===modId);if(!m)return;m.vars||=clone(defaultVars(m));fn(m.vars,m);});
}
export function editCfg(modId,widget,patch){
 mutate(d=>{const m=d.modules.find(x=>x.id===modId);if(!m)return;((m.wcfg||={})[widget]||={});Object.assign(m.wcfg[widget],patch);});
}
export const cfgOf=(m,w)=>m?.wcfg?.[w]||{};
const firstOf=(m,kind)=>varsOf(m).find(v=>v.kind===kind)?.id||'';
/** Variable a widget reads (set for table, chart, metric; object for the record panel and the buttons). */
export function inVar(m,w){
 const c=cfgOf(m,w);
 if(c.in!==undefined&&c.in!=='')return c.in;
 return ['object','buttons','timeline','image'].includes(w)?(varById(m,'sel')?'sel':firstOf(m,'object')):(varById(m,'orders')?'orders':firstOf(m,'set'));
}
export const outVar=(m,w)=>{const c=cfgOf(m,w);return c.out!==undefined&&c.out!==''?c.out:(varById(m,'sel')?'sel':firstOf(m,'object'));};
export const filterVars=(m)=>{const c=cfgOf(m,'filters');return Array.isArray(c.vars)?c.vars.filter(id=>varById(m,id)):['fStatus','fPrio'].filter(id=>varById(m,id));};
/** Objects of a set variable, after its source and the page values that filter it. */
export function setRows(m,id){
 const v=varById(m,id);
 if(!v||v.kind!=='set')return objectsOf(m?.type||'order');
 let rows=objectsOf(v.type);
 if(v.src&&v.src!=='all')rows=rows.filter(r=>String(val(v.type,r,v.srcProp||'status'))===v.src);
 for(const pid of v.by||[]){
  const pv=varById(m,pid);if(!pv)continue;
  const x=getVal(m,pid);if(x==='')continue;
  rows=rows.filter(r=>String(val(v.type,r,pv.prop))===String(x));
 }
 return rows;
}
export const widgetRows=(m,w)=>setRows(m,inVar(m,w));
export function selectedObject(m,id='sel'){
 const v=varById(m,id),x=getVal(m,id);
 return v&&x?findObj(v.type,x):null;
}
/** Names of the variables that change what a variable shows (for the editor summary). */
export const usedBy=(m,id)=>(m.widgets||[]).filter(w=>{const c=cfgOf(m,w);return inVar(m,w)===id||outVar(m,w)===id&&['table'].includes(w)||(w==='filters'&&filterVars(m).includes(id));});
const STATUSES=['Open','Late','Rescheduled','Delivered','Cancelled'];
/** Values a property takes in the objects (the order statuses always list all of them). */
export const distinctValues=(typeId,prop)=>{
 const v=[...new Set(objectsOf(typeId).map(r=>String(val(typeId,r,prop)??'')).filter(Boolean))].sort();
 return typeId==='order'&&prop==='status'?[...STATUSES,...v.filter(x=>!STATUSES.includes(x))]:v;
};
/** Count and filters of what the Workshop shows now (context passed to the agent). */
export function workshopState(){
 const m=modById('m1')||D().modules.find(x=>x.status==='Published');
 if(!m)return null;
 const sid=inVar(m,'table'),v=varById(m,sid);
 const rows=setRows(m,sid),t=typeById(v?.type||'order');
 const filters=(v?.by||[]).map(pid=>{const pv=varById(m,pid),x=getVal(m,pid);return pv&&x?{prop:pv.prop,value:x,label:pv.name}:null;}).filter(Boolean);
 const sel=selectedObject(m);
 return {source:'workshop',module:m.name,type:v?.type||'order',typeName:t?.name||phrase('Order'),ids:rows.map(r=>objId(t,r)),n:rows.length,filters,selected:sel?objId(t,sel):''};
}

// ---------- KPIs with comparison to last year ----------
export const KPI_LAST_YEAR={action:3,auto:9860,rate:88,time:131.2};
/** {text, tone} for the comparison line: tone is ok when the change is good, bad when it is not. */
export function vsLast(value,last,lowerIsBetter){
 const pct=last?Math.round((value-last)/last*100):0;
 if(!pct)return {pct:0,tone:'ok',sign:''};
 const good=lowerIsBetter?pct<0:pct>0;
 return {pct,tone:good?'ok':'bad',sign:''};
}

// ---------- extra pages: simulated data ----------
export const WS_SEED={
 alerts:[
  {id:'al1',sev:'High',title:'Supplier Aurora Packaging missed 3 deliveries in 30 days',obj:'LUM-2026-004875',at:'12:05 PM',state:'New'},
  {id:'al2',sev:'High',title:'Order 6 days late with customer in the South',obj:'LUM-2026-004873',at:'11:40 AM',state:'New'},
  {id:'al3',sev:'Medium',title:'Warehouse PR-01 above 92% of capacity',obj:'LUM-2026-004873',at:'10:15 AM',state:'Acknowledged'},
  {id:'al4',sev:'Medium',title:'Vehicle breakdown on trip ENT-77120',obj:'LUM-2026-004871',at:'9:50 AM',state:'New'},
  {id:'al5',sev:'Low',title:'Customer asked for a new delivery date',obj:'LUM-2026-004877',at:'8:30 AM',state:'Resolved'},
  {id:'al6',sev:'Low',title:'Promised date changed 3 times',obj:'LUM-2026-004880',at:'7:55 AM',state:'New'}
 ],
 materials:[
  {id:'MO-5501',material:'Cooler box 20 L',supplier:'Aurora Packaging',qty:400,eta:'2026-10-24',status:'In transit',site:'Warehouse SP-02'},
  {id:'MO-5502',material:'Vacuum bag 1 kg',supplier:'Aurora Packaging',qty:5000,eta:'2026-10-22',status:'Ordered',site:'Warehouse SP-02'},
  {id:'MO-5503',material:'Wheat flour 25 kg',supplier:'Valley Grains',qty:900,eta:'2026-10-21',status:'In transit',site:'Warehouse PR-01'},
  {id:'MO-5504',material:'PBR pallet',supplier:'Aurora Packaging',qty:150,eta:'2026-10-19',status:'Delayed',site:'Warehouse RJ-01'},
  {id:'MO-5505',material:'Whole milk 1 L',supplier:'Serra Dairy',qty:2400,eta:'2026-10-20',status:'Received',site:'Warehouse SP-02'},
  {id:'MO-5506',material:'Sparkling water 500 ml',supplier:'Coastal Beverages',qty:3000,eta:'2026-10-26',status:'Ordered',site:'Warehouse BA-01'},
  {id:'MO-5507',material:'Industrial tape',supplier:'Aurora Packaging',qty:800,eta:'2026-10-18',status:'Delayed',site:'Warehouse PR-01'}
 ],
 mining:{
  steps:[
   {id:'placed',name:'Order placed',cases:48210,hours:0,late:0.01},
   {id:'credit',name:'Credit check',cases:47900,hours:0.2,late:0.02},
   {id:'pick',name:'Picking',cases:46100,hours:4.2,late:0.05},
   {id:'ship',name:'Shipping',cases:45800,hours:41.5,late:0.18},
   {id:'deliver',name:'Delivered',cases:45866,hours:6.8,late:0.06}
  ],
  variants:[
   {id:'v1',path:'Placed > Credit > Picking > Shipping > Delivered',share:81,cases:39050,days:3.4,late:0.04},
   {id:'v2',path:'Placed > Credit > Picking > Shipping > Reschedule > Delivered',share:12,cases:5785,days:6.9,late:0.52},
   {id:'v3',path:'Placed > Credit > Hold > Credit > Picking > Shipping > Delivered',share:5,cases:2410,days:5.1,late:0.21},
   {id:'v4',path:'Placed > Credit > Picking > Cancel',share:2,cases:965,days:1.2,late:0}
  ]
 }
};
export const wsData=()=>D().ws||WS_SEED;
const wsEdit=fn=>mutate(d=>{d.ws||=clone(WS_SEED);fn(d.ws);});
export const ALERT_STATES=['New','Acknowledged','Resolved'];
export function setAlertState(id,state){wsEdit(w=>{const a=w.alerts.find(x=>x.id===id);if(a)a.state=state;});}
export function setMaterial(id,patch){wsEdit(w=>{const a=w.materials.find(x=>x.id===id);if(a)Object.assign(a,patch);});}
export const alertCount=()=>wsData().alerts.filter(a=>a.state==='New').length;
export function addDays(iso,n){const m=/^(\d{4})-(\d\d)-(\d\d)$/.exec(iso||'');if(!m)return iso;const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]+n));return d.toISOString().slice(0,10);}
export const stampNow=now;
