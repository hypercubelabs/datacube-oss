// DAT-9: front screen reading model Palantir (Ontology, applications, IA). The document is the server's
// (services/dx-real.js, filled by API); nothing stays in the browser and mutate() refuses local edition.
import {phrase} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
import {SEED_PROPS} from '../data/dx-seed.js';
import {T} from '../core/foundry-strings.js';
import {realDocument,knownObjects,realRelated,isRealDoc} from './dx-real.js';
import {objectLabel} from './object-label.js';
import {objectFavorites,isObjectFavorite} from './object-favorites.js';

const clone=x=>structuredClone(x);
const p2=n=>String(n).padStart(2,'0');
export const MON=[phrase('Jan'),phrase('Feb'),phrase('Mar'),phrase('Apr'),phrase('May'),phrase('Jun'),phrase('Jul'),phrase('Aug'),phrase('Sep'),phrase('Oct'),phrase('Nov'),phrase('Dec')];
export const now=()=>{const d=new Date(),h=d.getHours();return `${MON[d.getMonth()]} ${d.getDate()} ${h%12||12}:${p2(d.getMinutes())} ${h<12?'AM':'PM'}`;};
export const slug=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'new';
export const titleCase=s=>String(s||'').replace(/[_-]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
export const uniqueId=(base,taken)=>{let id=slug(base),n=2;while(taken.includes(id))id=slug(base)+'-'+n++;return id;};

// ---------- reads and writes ----------
// The document behind the approved screens is the real one (services/dx-real.js), filled from the API.
export function D(){return realDocument();}
/** Runs fn on the persistent document and saves it. */
// Editing the ontology locally is not possible: every change goes through the API, and the screens show what has no backend as unavailable.
export function mutate(){throw new Error(phrase('Not available in this installation yet.'));}
/** Automations of the active branch (Main uses the stored list; a branch edits its own copy until merged). */
export const autosOf=d=>{const b=d.branch!=='main'&&d.branches[d.branch];if(!b)return d.automations;if(!b.autos){b.autosBase=clone(d.automations);b.autos=clone(d.automations);}return b.autos;};
export const AUTOS=()=>{const d=D(),b=d.branch!=='main'&&d.branches[d.branch];return b&&b.autos?b.autos:d.automations;};
export const mutateAutos=(fn,what)=>mutate(d=>{fn(autosOf(d),d);if(what)log(d,what);});
export const activeModel=d=>d.branch!=='main'&&d.branches[d.branch]?d.branches[d.branch].model:d.model;
export const M=()=>activeModel(D());
export const branchId=()=>{const d=D();return d.branch!=='main'&&d.branches[d.branch]?d.branch:'main';};
export const branchInfo=()=>D().branches[branchId()]||null;
export function log(d,what){d.log.unshift({id:'lg'+Date.now()+Math.random().toString(36).slice(2,5),who:ME.name,when:now(),branch:d.branch,what});if(d.log.length>200)d.log.length=200;}
/** Changes to the ontology model (types, properties, links, actions) land in the active branch. */
export function mutateModel(fn,what){mutate(d=>{fn(activeModel(d),d);if(what)log(d,what);});}
export const save=(coll,item)=>mutate(d=>{const a=d[coll],i=a.findIndex(x=>x.id===item.id);if(i<0)a.unshift(item);else a[i]={...a[i],...item};});
export const remove=(coll,id)=>mutate(d=>{d[coll]=d[coll].filter(x=>x.id!==id);});

// ---------- types and objects ----------
export const allTypes=()=>M().types;
export const typeById=id=>M().types.find(t=>t.id===id);
export const typeName=id=>typeById(id)?.name||titleCase(id);
export const pkKey=t=>t?.props.find(p=>p.pk)?.key;
export const titleKey=t=>t?.props.find(p=>p.title)?.key||(t?.real?t.props.find(p=>p.type==='String'&&!p.pk)?.key:undefined)||pkKey(t);
const ORDER_KEY={order_id:'id',order_number:'id',total_value:'value',status:'status',promised_date:'due',owner:'owner',region:'region',priority:'prio',customer:'customer',supplier:'supplier',days_late:'days'};
/** Writes a property (by storage key) in an object record of the given type. */
export function setVal(typeId,rec,key,v){
 if(typeId==='order'&&!isRealDoc()){const k=ORDER_KEY[key];if(key==='order_date')return;if(k)rec[k]=v;else (rec.extra||={})[key]=v;return;}
 rec[key]=v;
}
export const orderDate=o=>{const m=/^(\d{4})-(\d\d)-(\d\d)$/.exec(o.due||'');if(!m)return '';const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]-10));return d.toISOString().slice(0,10);};
/** Value of a property (by storage key) in an object of the given type. */
export function val(typeId,rec,key){
 if(typeId==='order'&&!isRealDoc()){if(key==='order_date')return orderDate(rec);const k=ORDER_KEY[key];if(k)return rec[k];return rec.extra?.[key];}
 return rec[key];
}
export const objectsOf=typeId=>typeId==='order'&&!isRealDoc()?D().orders:(D().objects[typeId]||[]);
// After a primary key exchange, the object may not yet have the value of the new key: until then, the server id is the one who identifies it.
export const objId=(t,rec)=>String(val(t.id,rec,pkKey(t))??rec.__oid??'');
export const objTitle=(t,rec)=>objectLabel({titleProperty:'label'},{label:val(t.id,rec,titleKey(t))},rec.__oid||objId(t,rec));
export function findObj(typeId,id){
 const t=typeById(typeId);if(!t)return null;
 // In a large type, the object may have come from the server search and not from the loaded set.
 const list=t.real?knownObjects(typeId):objectsOf(typeId);
 if(t.real){const exact=list.find(r=>r.__oid===id);if(exact)return exact;}
 return list.find(r=>objId(t,r)===id)||list.find(r=>objTitle(t,r)===id)||null;
}
export const typeCount=t=>t.real||t.id==='order'?t.count:objectsOf(t.id).length;
export const linksOf=typeId=>M().links.filter(l=>l.from===typeId||l.to===typeId);
/** Objects on the other side of a link, for one object. */
export function related(link,typeId,rec){
 if(isRealDoc())return realRelated(link,typeId,rec);
 const [k0,k1]=link.fk||[];
 if(typeId===link.from){const v=val(link.from,rec,k0);return v==null||v===''?[]:objectsOf(link.to).filter(o=>String(val(link.to,o,k1))===String(v));}
 const v=val(link.to,rec,k1);
 return v==null||v===''?[]:objectsOf(link.from).filter(o=>String(val(link.from,o,k0))===String(v));
}
export const otherEnd=(link,typeId)=>link.from===typeId?link.to:link.from;
export const depsOf=typeId=>{const d=D();return linksOf(typeId).length+M().actions.filter(a=>a.type===typeId).length+['modules','analyses','automations'].reduce((n,c)=>n+d[c].filter(x=>(x.type||'order')===typeId).length,0);};

// ---------- simulated rows from a source table ----------
const NAMES=['Alpha','Beta','Gamma','Delta','Epsilon','Zeta','Eta','Theta','Iota','Kappa','Lambda','Sigma'];
const CITIES=['São Paulo','Curitiba','Recife','Salvador','Porto Alegre','Belo Horizonte'];
const REGIONS=['Southeast','South','Northeast','Midwest'];
const STATES=['Open','Active','Pending','Done'];
export const inferType=c=>/(_at|_date|date)$/i.test(c)?'Date':/(value|total|price|amount|limit|rate)/i.test(c)?'Decimal':/(qty|quantity|count|stock|capacity|rating|number$)/i.test(c)?'Integer':'String';
export function synthRows(cols,n,table=''){
 const pre=(String(table).split('.').pop()||'obj').replace(/s$/,'').slice(0,3).toUpperCase();
 return Array.from({length:n},(_,i)=>Object.fromEntries(cols.map((c,j)=>{
  const k=c.toLowerCase();let v;
  if(/(^id$|_id$|^code$|^sku$)/.test(k))v=`${pre}-${1001+i}`;
  else if(/(name|title|description|label)/.test(k))v=`${titleCase(String(table).split('.').pop()||'Item').replace(/s$/,'')} ${NAMES[i%NAMES.length]}${i>=NAMES.length?' '+(Math.floor(i/NAMES.length)+1):''}`;
  else if(inferType(c)==='Date')v=`2026-${p2(1+(i+j)%10)}-${p2(1+(i*3+j)%27)}`;
  else if(inferType(c)==='Decimal')v=Math.round((120+((i*37+j*11)%90)*13.5)*100)/100;
  else if(inferType(c)==='Integer')v=10+((i*17+j*5)%90);
  else if(/city/.test(k))v=CITIES[(i+j)%CITIES.length];
  else if(/region/.test(k))v=REGIONS[(i+j)%REGIONS.length];
  else if(/(status|situation|state)/.test(k))v=STATES[(i+j)%STATES.length];
  else v=`${c} ${1+(i+j)%5}`;
  return [c,v];
 })));
}

// ---------- ontology branches ----------
const byId=a=>Object.fromEntries(a.map(x=>[x.id,x]));
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const core=t=>{const {props,...rest}=t;return rest;};
/** Differences between the model on a branch and the snapshot it was created from, as operations applicable by id. */
export function diffModel(base,cur){
 const ops=[];
 const bt=byId(base.types);
 for(const t of cur.types){
  const b=bt[t.id];
  if(!b){ops.push({k:'type',op:'add',id:t.id,label:t.name,val:clone(t)});continue;}
  if(!eq(core(b),core(t)))ops.push({k:'type',op:'set',id:t.id,label:t.name,val:clone(core(t))});
  const bp=byId(b.props),cp=byId(t.props);
  for(const p of t.props){
   if(!bp[p.id])ops.push({k:'prop',op:'add',type:t.id,id:p.id,label:`${t.name}.${p.name}`,val:clone(p)});
   else if(!eq(bp[p.id],p))ops.push({k:'prop',op:'set',type:t.id,id:p.id,label:`${t.name}.${p.name}`,val:clone(p)});
  }
  for(const p of b.props)if(!cp[p.id])ops.push({k:'prop',op:'del',type:t.id,id:p.id,label:`${t.name}.${p.name}`});
 }
 const ct=byId(cur.types);
 for(const t of base.types)if(!ct[t.id])ops.push({k:'type',op:'del',id:t.id,label:t.name});
 for(const [coll,k] of [['links','link'],['actions','action']]){
  const bm=byId(base[coll]),cm=byId(cur[coll]);
  for(const x of cur[coll]){if(!bm[x.id])ops.push({k,op:'add',id:x.id,label:x.name,val:clone(x)});else if(!eq(bm[x.id],x))ops.push({k,op:'set',id:x.id,label:x.name,val:clone(x)});}
  for(const x of base[coll])if(!cm[x.id])ops.push({k,op:'del',id:x.id,label:x.name});
 }
 return ops;
}
export function applyOps(model,ops){
 for(const o of ops){
  if(o.k==='type'){
   if(o.op==='add'){if(!model.types.some(t=>t.id===o.id))model.types.push(clone(o.val));}
   else if(o.op==='del'){model.types=model.types.filter(t=>t.id!==o.id);}
   else{const t=model.types.find(x=>x.id===o.id);if(t)Object.assign(t,clone(o.val));}
  }else if(o.k==='prop'){
   const t=model.types.find(x=>x.id===o.type);if(!t)continue;
   if(o.op==='add'){if(!t.props.some(p=>p.id===o.id))t.props.push(clone(o.val));}
   else if(o.op==='del')t.props=t.props.filter(p=>p.id!==o.id);
   else{const i=t.props.findIndex(p=>p.id===o.id);if(i>=0)t.props[i]=clone(o.val);else t.props.push(clone(o.val));}
  }else{
   const coll=o.k==='link'?'links':'actions';
   if(o.op==='add'){if(!model[coll].some(x=>x.id===o.id))model[coll].push(clone(o.val));}
   else if(o.op==='del')model[coll]=model[coll].filter(x=>x.id!==o.id);
   else{const i=model[coll].findIndex(x=>x.id===o.id);if(i>=0)model[coll][i]=clone(o.val);else model[coll].push(clone(o.val));}
  }
 }
}
function diffList(k,base,cur){
 const ops=[],bm=byId(base),cm=byId(cur);
 for(const x of cur){if(!bm[x.id])ops.push({k,op:'add',id:x.id,label:x.name,val:clone(x)});else if(!eq(bm[x.id],x))ops.push({k,op:'set',id:x.id,label:x.name,val:clone(x)});}
 for(const x of base)if(!cm[x.id])ops.push({k,op:'del',id:x.id,label:x.name});
 return ops;
}
export const branchDiff=id=>{const b=D().branches[id];return b?[...diffModel(b.base,b.model),...diffList('auto',b.autosBase||[],b.autos||[])]:[];};
export function branchCreate(name){
 let id;
 mutate(d=>{
  id=uniqueId(name,['main',...Object.keys(d.branches)]);
  d.branches[id]={id,name:String(name).trim(),by:ME.name,created:now(),base:clone(d.model),model:clone(d.model),autosBase:clone(d.automations),autos:clone(d.automations)};
  d.branch=id;log(d,`Created branch "${name}"`);
 });
 return id;
}
export const branchSwitch=id=>mutate(d=>{d.branch=id==='main'||!d.branches[id]?'main':id;});
/** Types that exist only on a branch own objects that are not part of Main; they are dropped with the branch. */
function dropOrphanObjects(d,types){for(const id of types)if(!d.model.types.some(t=>t.id===id))delete d.objects[id];}
export function branchMerge(id){
 mutate(d=>{
  const b=d.branches[id];if(!b)return;
  const ops=[...diffModel(b.base,b.model),...diffList('auto',b.autosBase||[],b.autos||[])];
  applyOps(d.model,ops.filter(o=>o.k!=='auto'));
  for(const o of ops.filter(o=>o.k==='auto')){
   if(o.op==='add'){if(!d.automations.some(x=>x.id===o.id))d.automations.push(clone(o.val));}
   else if(o.op==='del')d.automations=d.automations.filter(x=>x.id!==o.id);
   else{const i=d.automations.findIndex(x=>x.id===o.id);if(i>=0)d.automations[i]=clone(o.val);else d.automations.push(clone(o.val));}
  }
  const gone=ops.filter(o=>o.k==='type'&&o.op==='del').map(o=>o.id);
  for(const x of gone){d.model.links=d.model.links.filter(l=>l.from!==x&&l.to!==x);d.model.actions=d.model.actions.filter(a=>a.type!==x);delete d.objects[x];}
  for(const p of d.proposals)if(p.branch===id&&p.status==='Open')p.status='Merged';
  delete d.branches[id];d.branch='main';
  log(d,`Merged branch "${b.name}" into Main (${ops.length} changes)`);
 });
}
export function branchDiscard(id){
 mutate(d=>{
  const b=d.branches[id];if(!b)return;
  dropOrphanObjects(d,b.model.types.map(t=>t.id).filter(x=>!d.model.types.some(t=>t.id===x)));
  for(const p of d.proposals)if(p.branch===id&&p.status==='Open')p.status='Rejected';
  delete d.branches[id];d.branch='main';log(d,`Discarded branch "${b.name}"`);
 });
}

// ---------- derived views: health, cleanup, usage ----------
export function healthIssues(){
 const m=M(),out=[];
 for(const t of m.types){
  if(!t.props.some(p=>p.pk))out.push({sev:'bad',type:t.id,msg:T.ont.health.noPk(t.name)});
  else if(!t.props.some(p=>p.title))out.push({sev:'warn',type:t.id,msg:T.ont.health.noTitle(t.name)});
  if(!t.props.length)out.push({sev:'bad',type:t.id,msg:T.ont.health.noProps(t.name)});
  if(!t.ds.length)out.push({sev:'warn',type:t.id,msg:T.ont.health.noDs(t.name)});
  if(!t.desc)out.push({sev:'info',type:t.id,msg:T.ont.health.noDesc(t.name)});
 }
 for(const l of m.links){
  const a=m.types.find(t=>t.id===l.from),b=m.types.find(t=>t.id===l.to);
  if(!a||!b){out.push({sev:'bad',link:l.id,msg:T.ont.health.linkType(l.name)});continue;}
  if(!a.props.some(p=>p.key===l.fk[0])||!b.props.some(p=>p.key===l.fk[1]))out.push({sev:'bad',type:l.from,link:l.id,msg:T.ont.health.linkKey(l.name)});
 }
 for(const a of m.actions)if(!m.types.some(t=>t.id===a.type))out.push({sev:'bad',action:a.id,msg:T.ont.health.actionType(a.name)});
 return out;
}
export function cleanupCandidates(){
 const m=M(),out=[];
 for(const t of m.types)if(!linksOf(t.id).length&&!m.actions.some(a=>a.type===t.id)&&typeCount(t)===0)out.push({k:'type',id:t.id,label:t.name,why:T.ont.cleanupWhy.type});
 for(const a of m.actions)if(a.status==='Draft'&&!a.used)out.push({k:'action',id:a.id,label:a.name,why:T.ont.cleanupWhy.action});
 for(const l of m.links){const a=m.types.find(t=>t.id===l.from),b=m.types.find(t=>t.id===l.to);if(a&&b&&a.props.some(p=>p.key===l.fk[0])&&b.props.some(p=>p.key===l.fk[1])&&!related(l,l.from,objectsOf(l.from)[0]||{}).length&&objectsOf(l.from).length&&objectsOf(l.to).length&&!objectsOf(l.from).some(o=>related(l,l.from,o).length))out.push({k:'link',id:l.id,label:l.name,why:T.ont.cleanupWhy.link});}
 return out;
}
/** What uses a type, derived from the stored data. */
export function usageOf(typeId){
 const d=D(),m=M();
 const monthOf=w=>MON.indexOf(String(w||'').split(' ')[0]);
 const events=[...d.history.filter(h=>d.orders.some(o=>o.id===h.obj)&&typeId==='order'),...(typeId==='order'?d.runs:[]),...d.log];
 const nowM=new Date().getMonth();
 const months=Array.from({length:6},(_,i)=>(nowM-5+i+12)%12);
 const bars=months.map(mi=>events.filter(e=>monthOf(e.when)===mi).length);
 return {
  links:linksOf(typeId),actions:m.actions.filter(a=>a.type===typeId),automations:d.automations.filter(a=>(a.type||'order')===typeId),
  modules:d.modules.filter(x=>(x.type||'order')===typeId),analyses:d.analyses.filter(x=>(x.type||'order')===typeId),
  objects:typeCount(typeById(typeId)||{id:typeId,count:0}),months,bars
 };
}
/** Map of dependencies generated from the model (types, links and actions); who consumes each item the screen adds with what comes from the server. */
export function mapGraph(){
 const m=M(),nodes=[],edges=[];
 const TY=m.types;
 TY.forEach((t,i)=>nodes.push({id:t.id,kind:'type',label:t.name,x:i%2?235:10,y:20+Math.floor(i/2)*85+(i%2?42:0),href:`#/ontology?view=type&t=${t.id}`}));
 m.links.forEach(l=>{if(TY.some(t=>t.id===l.from)&&TY.some(t=>t.id===l.to))edges.push([l.from,l.to]);});
 m.actions.forEach((a,i)=>{if(!TY.some(t=>t.id===a.type))return;nodes.push({id:a.id,kind:'action',label:a.name,x:455,y:20+i*60,href:`#/actions?a=${a.id}`});edges.push([a.id,a.type]);});
 const h=Math.max(...nodes.map(n=>n.y))+60;
 return {nodes,edges,h};
}

// ---------- source tables ----------
const keysOf=t=>SEED_PROPS[t].map(p=>p.key);
/** Columns of a Catalog table (simulated) used by the creation wizard and the data source tab. */
export const colsFor=x=>/orders$/.test(x)&&!/lumina_ext/.test(x)?keysOf('order'):/customers$/.test(x)?keysOf('customer'):/deliveries$/.test(x)?keysOf('delivery'):/suppliers$/.test(x)?keysOf('supplier'):/products$/.test(x)?keysOf('product'):/warehouses$/.test(x)?keysOf('warehouse'):/lumina_ext/.test(x)?['order_id','order_number','total_value','status']:['id','name','created_at','value'];

// ---------- factories ----------
export const makeProp=(typeId,key,type='String',o={})=>({id:`${typeId}.${key}`,key,name:o.name||key,desc:o.desc||'',type,pk:!!o.pk,title:!!o.title,vis:'Normal',hint:phrase('Default'),editable:true,searchable:true,sensitive:false,required:!!o.pk});
export function makeType({id,name,plural,desc='',groups=['Sales'],source='',props=[],virtual=false}){
 return {
  id,name,plural:plural||name+'s',groups,desc,source,count:0,fav:false,aliases:[],contact:ME.name,status:'Active',visibility:'Normal',props,
  security:{policy:'Restricted',groups:[{group:'Logistics',role:'Viewer'},{group:'Analysts',role:'Viewer'}]},
  ds:source?[{id:'ds1',table:source,mode:virtual?'Virtual':'Synced',status:'Active',synced:'just now'}]:[],
  caps:{search:true,edits:true,actions:true,views:true,agents:true,series:false,geo:false},
  views:[{id:'full',name:T.ont.defaultView.full,kind:'Full',tabs:['overview','links','history','source'],def:true},{id:'panel',name:T.ont.defaultView.panel,kind:'Panel',tabs:['overview','history'],def:false}]
 };
}
export const makeAction=({id,name,type,rule,status='Draft',params=[],rules=[],criteria=[],failMsg=''})=>({id,name,type,rule,status,used:0,owner:ME.name,usedBy:[],params,rules,criteria,failMsg});
/** Removes a type and everything that points at it (links, actions); the objects go too unless the removal happens on a branch. */
export function dropType(m,d,id){
 m.types=m.types.filter(t=>t.id!==id);m.links=m.links.filter(l=>l.from!==id&&l.to!==id);m.actions=m.actions.filter(a=>a.type!==id);
 if(m===d.model)delete d.objects[id];
}
/** Singular and plural names suggested for a Catalog table ("lumina.logistics.deliveries" gives Delivery and Deliveries). */
export function guessNames(table){
 const last=String(table).split('.').pop()||'item',plural=titleCase(last);
 const one=/ies$/i.test(plural)?plural.replace(/ies$/i,'y'):/s$/i.test(plural)?plural.replace(/s$/i,''):plural;
 return {name:one,plural};
}
/** Version after publishing: v1.0 the first time, then the minor number goes up. */
export const publishVersion=(wasPublished,v)=>{const m=/^v(\d+)\.(\d+)$/.exec(v||'');return !wasPublished&&(!m||m[1]==='0')?'v1.0':m?`v${m[1]}.${+m[2]+1}`:'v1.0';};

// --------DAT-9 part 2: action runs (write-back log), object view layouts, comments, favors ------R3G: who
// acts is the person of the session (GET /v1/session), never a fixed name in the code.
export const ME=Object.freeze({get name(){return sessionInfo.get().email;}});
export const USER_GROUPS=['Logistics','Sales','Analysts','Finance','Purchasing'];
/** Execution log derived from the edit history (documents saved before the log existed). */
export function legacyRuns(d){
 const acts=(d.model?.actions)||[];
 return (d.history||[]).map((h,i)=>{const a=acts.find(x=>h.what.includes(x.name));return a?{id:'lr'+i,action:a.id,when:h.when,who:h.who,as:phrase('Logistics'),target:h.obj,type:a.type,status:'Success',source:'lumina.sales.orders',writeback:h.diff,effects:[]}:null;}).filter(Boolean);
}
export const allRuns=()=>D().actionRuns||legacyRuns(D());
/** Adds a run to the execution log (call inside mutate). */
export function logRun(d,run){
 if(!d.actionRuns)d.actionRuns=legacyRuns(d);
 d.actionRuns.unshift({id:'run'+Date.now()+Math.random().toString(36).slice(2,5),when:now(),who:ME.name,as:phrase('Logistics'),...run});
 if(d.actionRuns.length>300)d.actionRuns.length=300;
}
export function saveLayout(typeId,layout){mutate(d=>{(d.layouts||={})[typeId]=layout;});}
export function resetLayout(typeId){mutate(d=>{if(d.layouts)delete d.layouts[typeId];});}
export const layoutSaved=typeId=>D().layouts?.[typeId]||null;
export const commentsOf=(typeId,id)=>D().comments?.[typeId+':'+id]||[];
export function editComments(typeId,id,fn){mutate(d=>{const k=typeId+':'+id;const c=((d.comments||={})[k]||=[]);fn(c);});}
export function recordRef(typeId,id){const t=typeById(typeId);return t?findObj(typeId,id):null;}
// DAT-248 (OBJ-05): Object favourite is from server (GET /v1/favorites?kind=object); id is the server id (<type>:<key>).
export const isFav=(typeId,id)=>isObjectFavorite(id);
export function toggleFav(typeId,id){
 mutate(d=>{const list=typeId==='order'?d.orders:(d.objects[typeId]||[]);const t=typeById(typeId);const r=list.find(x=>String(val(typeId,x,pkKey(t))??'')===id||String(val(typeId,x,titleKey(t))??'')===id);if(r)r.fav=!r.fav;});
}
export const favorites=()=>objectFavorites.items.map(f=>({type:f.type,id:f.id,title:f.title}));
