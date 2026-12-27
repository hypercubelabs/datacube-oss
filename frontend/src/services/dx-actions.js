// DAT-9 part 2: action execution engine. Validates permissions and submission criteria, applies the rules (modify or create object),
// writes the change back to a simulated source system, fires the configured side effects and records everything in the execution log.
import {DX} from '../data/dx-lumina.js';
import {T} from '../core/foundry-strings.js';
import {D,M,mutate,now,activeModel,typeById,findObj,objectsOf,val,setVal,objId,objTitle,pkKey,logRun,ME} from './dx-data.js';

const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const shortDate=iso=>{const m=/^\d{4}-(\d\d)-(\d\d)$/.exec(iso);return m?`${MON[+m[1]-1]} ${+m[2]}`:iso;};
const NUM=['Integer','Long','Double','Decimal'];
/** Group the simulated user belongs to (changed on the Permissions tab of the action). */
export const asGroup=()=>DX.action.asGroup||'Logistics';
export const actionById=id=>M().actions.find(a=>a.id===id);
export const actionsFor=typeId=>M().actions.filter(a=>a.real?(a.selectionTypes||[]).includes(typeId):a.type===typeId);
/** Capabilities tab of the type: with "Actions" off no action takes its objects; with "User edits" off, only actions that do not change it. */
export const actionBlocked=(x,a)=>!x.caps.actions||(!x.caps.edits&&(a.writes||[a.type]).includes(x.id));
export const targetParam=a=>a.params.find(p=>p.type==='object'&&(p.objType||a.type)===a.type)||a.params[0];
export const formParams=a=>a.params.filter(p=>p!==targetParam(a));
export const paramVisible=(p,vals)=>!p.cond?.param||String(vals[p.cond.param]??'')===String(p.cond.value);
export const sourceOf=a=>{const x=typeById(a.type);return x?.ds?.[0]?.table||x?.source||'';};
const byName=(a,key)=>a.params.find(p=>p.id===key||p.name.toLowerCase()===String(key).toLowerCase());
/** Text of a parameter value for messages: objects show their title. */
function shown(a,p,v){
 if(v==null||v==='')return '';
 if(p?.type==='object'){const o=findObj(p.objType||a.type,String(v));const t=typeById(p.objType||a.type);return o&&t?objTitle(t,o):String(v);}
 return p?.type==='date'?shortDate(v):String(v);
}
/** Replaces {Parameter} and {id} in a message. */
export function fill(a,text,vals,targetId){
 return String(text||'').replace(/\{([^}]+)\}/g,(m,k)=>{
  if(k==='id')return targetId;
  const p=byName(a,k);
  if(!p)return m;
  return p===targetParam(a)?targetId:shown(a,p,vals[p.id]);
 });
}
export function defaults(a){
 const out={};
 for(const p of formParams(a))out[p.id]=p.def!=null?p.def:p.type==='list'?(p.options?.[0]??''):p.type==='boolean'?false:'';
 return out;
}
/** Error text when the user may not run the action on this object, or an empty string. */
export function checkRun(a,rec,vals){
 const g=asGroup();
 if(a.groups?.length&&!a.groups.includes(g))return T.act.noPermission(g);
 for(const c of a.criteria||[]){
  if(c.kind==='group'&&c.group&&c.group!==g)return a.failMsg||T.act.criteriaFail;
  if(c.kind==='prop'&&c.prop){
   const same=String(val(a.type,rec,c.prop)??'')===String(c.value);
   if(c.op==='is'?!same:same)return a.failMsg||T.act.criteriaFail;
  }
 }
 for(const p of formParams(a))if(p.req&&paramVisible(p,vals)&&!String(vals[p.id]??'').trim())return T.act.missing(p.name);
 return '';
}
const coerce=(p,v)=>!p?v:NUM.includes(p.type)?(Number.isFinite(+v)?+v:0):p.type==='Boolean'?(v===true||v==='true'):String(v??'');
const sql=v=>typeof v==='number'?String(v):`'${String(v).replace(/'/g,"''")}'`;
/** Side effects configured on the action, as log entries. */
export function buildEffects(a,vals,targetId){
 return (a.effects||[]).map(f=>{
  const msg=fill(a,f.msg,vals,targetId);
  if(f.kind==='webhook'){
   const payload=JSON.stringify({action:a.name,object:targetId,message:msg});
   return {kind:'webhook',to:f.url,msg:payload,status:T.act.webhookOk};
  }
  return {kind:'notification',to:f.to,msg,status:T.act.notifOk};
 });
}
const wbText=(a,ops)=>a.writeback===false?T.act.noWriteback:ops;
function nextPk(d,typeId){
 const t=typeById(typeId),list=typeId==='order'?d.orders:(d.objects[typeId]||[]);
 const pre=(t.source.split('.').pop()||typeId).replace(/s$/,'').slice(0,3).toUpperCase();
 let n=1001+list.length;const key=pkKey(t);
 while(list.some(r=>String(val(typeId,r,key))===`${pre}-${n}`))n++;
 return `${pre}-${n}`;
}
const blankOrder=id=>({id,customer:'',supplier:'',value:0,due:'',status:'Open',region:'',owner:ME.name,days:0,prio:'Low'});
/** Runs the action on one object. Returns {ok:true} or {error}. */
export function executeAction(actionId,vals,targetId,{who=ME.name}={}){
 const a=actionById(actionId);
 if(!a)return {error:T.act.notFound};
 const rec=findObj(a.type,targetId);
 if(!rec)return {error:T.act.noTarget};
 const fail=error=>{mutate(d=>logRun(d,{action:a.id,target:targetId,type:a.type,status:'Failed',error,source:sourceOf(a),writeback:'',effects:[],who,as:asGroup()}));return {error};};
 const err=checkRun(a,rec,vals);
 if(err)return fail(err);
 const tp=targetParam(a);
 if(a.id==='reschedule'||a.id==='cancel'){
  const r=a.id==='reschedule'?applyReschedule(targetId,vals['new-date'],vals.reason,who,vals):applyCancel(targetId,who,vals);
  return r.error?fail(r.error):r;
 }
 const t=typeById(a.type);
 let ops=[],nChanges=0,created=0;
 mutate(d=>{
  const model=activeModel(d),act=model.actions.find(x=>x.id===a.id);
  const diffs=[];
  const list=a.type==='order'?d.orders:(d.objects[a.type]||(d.objects[a.type]=[]));
  const target=list.find(r=>String(val(a.type,r,pkKey(t))??'')===targetId||String(val(a.type,r,t.props.find(p=>p.title)?.key)??'')===targetId);
  for(const rule of a.rules||[]){
   if(rule.kind!=='modify'&&rule.kind!=='create')continue;
   const rt=typeById(rule.objType||a.type);if(!rt)continue;
   const resolve=raw=>{const m=/^\{(.+)\}$/.exec(String(raw||''));if(!m)return raw;const p=byName(a,m[1]);if(!p)return raw;return p===tp?targetId:shown(a,p,vals[p.id]);};
   if(rule.kind==='modify'){
    const rec2=rt.id===a.type?target:null;
    if(!rec2)continue;
    for(const s of rule.sets||[]){
     const pr=rt.props.find(p=>p.key===s.prop);if(!pr)continue;
     const old=val(rt.id,rec2,s.prop),nv=coerce(pr,resolve(s.value));
     if(String(old)===String(nv))continue;
     setVal(rt.id,rec2,s.prop,nv);nChanges++;
     diffs.push(`${s.prop}: ${old??'—'} → ${nv}`);ops.push(`${s.prop} = ${sql(nv)}`);
    }
   }else{
    const dest=rt.id==='order'?d.orders:(d.objects[rt.id]||(d.objects[rt.id]=[]));
    const rec2=rt.id==='order'?blankOrder(nextPk(d,'order')):Object.fromEntries(rt.props.map(p=>[p.key,NUM.includes(p.type)?0:'']));
    for(const s of rule.sets||[]){const pr=rt.props.find(p=>p.key===s.prop);if(pr)setVal(rt.id,rec2,s.prop,coerce(pr,resolve(s.value)));}
    const pk=pkKey(rt);if(rt.id!=='order'&&!rec2[pk])rec2[pk]=nextPk(d,rt.id);
    dest.unshift(rec2);created++;diffs.push(`new ${rt.name}: ${val(rt.id,rec2,pk)}`);
   }
  }
  if(act)act.used++;
  if(nChanges||created)d.history.unshift({who,what:created&&!nChanges?`created ${created} ${created===1?'object':'objects'} using ${a.name}`:`changed ${nChanges} ${nChanges===1?'property':'properties'} using ${a.name}`,when:now(),obj:targetId,diff:diffs.join('; ')});
  const wb=nChanges?`UPDATE ${sourceOf(a)} SET ${ops.join(', ')} WHERE ${pkKey(t)} = ${sql(targetId)}`:created?`INSERT INTO ${sourceOf(a)} (${created} ${created===1?'row':'rows'})`:T.act.nothingChanged;
  logRun(d,{action:a.id,target:targetId,type:a.type,status:'Success',source:sourceOf(a),writeback:wbText(a,wb),effects:buildEffects(a,vals,targetId),who,as:asGroup()});
 });
 return {ok:true};
}
/** Runs the action on several objects; returns how many worked and the failures. */
export function executeBatch(actionId,vals,ids){
 let ok=0;const failed=[];
 for(const id of ids){const r=executeAction(actionId,vals,id);if(r.error)failed.push({id,error:r.error});else ok++;}
 return {ok,failed};
}

// ---------- built-in actions with their own business rules (also used by the Agent Studio and the AI proposals) ----------
export function applyReschedule(id,date,reason,who=ME.name,vals){
 const p=D().orders.find(x=>x.id===id);
 if(!p)return {error:'Order not found.'};
 if(p.status==='Delivered')return {error:'Only orders that are not delivered can be rescheduled.'};
 if(!date)return {error:'Enter the new date.'};
 const old=p.due,oldSt=p.status,when=now(),a=actionById('reschedule');
 const v=vals||{'new-date':date,reason,notes:''};
 mutate(d=>{
  const o=d.orders.find(x=>x.id===id);o.due=date;o.status='Rescheduled';o.days=0;
  d.history.unshift({who,what:'changed 2 properties using Reschedule delivery',when,obj:id,diff:`promised_date: ${shortDate(old)} → ${shortDate(date)}; status: ${oldSt} → Rescheduled${reason?` (reason: ${reason})`:''}`});
  d.runs.unshift({auto:'a3',ev:'Objects modified in set',when,err:'',fx:'Effect completed'});
  const act=activeModel(d).actions.find(x=>x.id==='reschedule');if(act)act.used++;
  logRun(d,{action:'reschedule',target:id,type:'order',status:'Success',source:a?sourceOf(a):'lumina.sales.orders',writeback:wbText(a||{},`UPDATE lumina.sales.orders SET promised_date = '${date}', status = 'Rescheduled' WHERE order_id = '${id}'`),effects:a?buildEffects(a,v,id):[],who,as:asGroup()});
 });
 return {ok:true};
}
export function applyCancel(id,who=ME.name,vals={}){
 const p=D().orders.find(x=>x.id===id);
 if(!p)return {error:'Order not found.'};
 if(p.status==='Delivered'||p.status==='Cancelled')return {error:'This order can no longer be cancelled.'};
 const old=p.status,a=actionById('cancel');
 mutate(d=>{
  const o=d.orders.find(x=>x.id===id);o.status='Cancelled';o.days=0;
  d.history.unshift({who,what:'changed 1 property using Cancel order',when:now(),obj:id,diff:`status: ${old} → Cancelled`});
  const act=activeModel(d).actions.find(x=>x.id==='cancel');if(act)act.used++;
  logRun(d,{action:'cancel',target:id,type:'order',status:'Success',source:a?sourceOf(a):'lumina.sales.orders',writeback:wbText(a||{},`UPDATE lumina.sales.orders SET status = 'Cancelled' WHERE order_id = '${id}'`),effects:a?buildEffects(a,vals,id):[],who,as:asGroup()});
 });
 return {ok:true};
}
