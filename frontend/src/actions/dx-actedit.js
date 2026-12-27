// DAT-9 part 2: editing an action type: parameters (sections, defaults, show-when conditions), rules that modify or create objects, submission criteria,
// permissions by group, side effects (notification, simulated webhook), write-back to the source and the labels of the form.
import {phrase} from '../core/i18n.js';
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {M,mutateModel,typeById,allTypes,uniqueId,slug,USER_GROUPS} from '../services/dx-data.js';
import {openForm,openConfirm,toast} from './dx-dialog.js';

const ta=T.act,k=T.act.ed;
const aid=()=>(S.ui.params||{}).a;
const cur=()=>M().actions.find(x=>x.id===aid());
function mut(fn){
 const a=cur();if(!a)return;
 mutateModel(m=>{const x=m.actions.find(y=>y.id===a.id);if(x)fn(x);},phrase`Edited action type "${a.name}"`);
}
const typeOpts=()=>allTypes().map(x=>[x.id,x.name]);
const propOpts=typeId=>[['','—'],...(typeById(typeId)?.props||[]).map(p=>[p.key,p.name])];
const ruleTitle=(kind,typeId)=>`${kind==='create'?ta.create:ta.modify} ${typeById(typeId)?.name||typeId}`;
const ruleDetail=sets=>sets.map(s=>`${s.prop} = ${s.value}`).join('; ');
const summarize=x=>{if(x.rules.length)x.rule=x.rules.map(r=>ruleTitle(r.kind,r.objType||x.type)).join(' + ');};

const DIALOGS={
 params(a,cur0){
  const others=a.params.filter(p=>!cur0||p.id!==cur0.id);
  const vals={name:cur0?.name||'',type:cur0?.type||'text',req:!!cur0?.req,section:cur0?.section||'',def:cur0?.def??'',options:(cur0?.options||[]).join(', '),objType:cur0?.objType||a.type,condParam:cur0?.cond?.param||'',condValue:cur0?.cond?.value??''};
  return {title:cur0?ta.items.params.edit:ta.items.params.add,wide:true,vals,fields:v=>[
   {key:'name',label:k.name,req:true},
   {key:'type',label:k.type,type:'select',options:['object','date','list','text','number','boolean']},
   ...(v.type==='object'?[{key:'objType',label:k.objType,type:'select',options:typeOpts()}]:[]),
   ...(v.type==='list'?[{key:'options',label:k.options,hint:k.optionsHint}]:[]),
   ...(['date','text','number','list'].includes(v.type)?[{key:'def',label:k.def,type:v.type==='date'?'date':v.type==='number'?'number':'text'}]:[]),
   {key:'req',label:'',type:'check',text:ta.items.params.fields[2].text},
   {key:'section',label:k.section,type:'select',options:[['','—'],...(a.sections||[]).map(s=>[s.id,s.name])]},
   {key:'condParam',label:k.condParam,type:'select',options:[['','—'],...others.map(p=>[p.id,p.name])],hint:k.condHint},
   ...(v.condParam?[{key:'condValue',label:k.condValue}]:[])
  ],save(v,x){
   const name=v.name.trim();
   if(x.params.some(p=>p.id!==cur0?.id&&p.name.toLowerCase()===name.toLowerCase()))return k.paramTaken;
   const p={id:cur0?.id||uniqueId(name,x.params.map(q=>q.id)),name,type:v.type,req:!!v.req};
   if(v.section)p.section=v.section;
   if(v.type==='object')p.objType=v.objType;
   if(v.type==='list')p.options=String(v.options).split(',').map(s=>s.trim()).filter(Boolean);
   if(String(v.def).trim()!==''&&v.type!=='object'&&v.type!=='boolean')p.def=String(v.def).trim();
   if(v.condParam)p.cond={param:v.condParam,value:String(v.condValue).trim()};
   if(cur0){const i=x.params.findIndex(q=>q.id===cur0.id);x.params[i]=p;}else x.params.push(p);
  }};
 },
 rules(a,cur0){
  const s0=cur0?.sets||[];
  const vals={kind:cur0?.kind==='create'?'create':'modify',objType:cur0?.objType||a.type,p1:s0[0]?.prop||'',v1:s0[0]?.value||'',p2:s0[1]?.prop||'',v2:s0[1]?.value||'',p3:s0[2]?.prop||'',v3:s0[2]?.value||''};
  return {title:cur0?ta.items.rules.edit:ta.items.rules.add,wide:true,note:k.ruleNote,vals,fields:v=>[
   {key:'kind',label:k.ruleKind,type:'select',options:[['modify',ta.modify],['create',ta.create]]},
   {key:'objType',label:k.objType,type:'select',options:typeOpts()},
   ...[1,2,3].flatMap(i=>[{key:'p'+i,label:k.setProp(i),type:'select',options:propOpts(v.objType)},{key:'v'+i,label:k.setValue(i),hint:i===1?k.valueHint:''}])
  ],onChange(v,key){if(key==='objType'){v.p1=v.p2=v.p3='';}},save(v,x){
   const sets=[1,2,3].filter(i=>v['p'+i]).map(i=>({prop:v['p'+i],value:String(v['v'+i]).trim()}));
   if(!sets.length)return k.needSet;
   const r={id:cur0?.id||uniqueId(v.kind,x.rules.map(q=>q.id)),kind:v.kind,objType:v.objType,title:ruleTitle(v.kind,v.objType),detail:ruleDetail(sets),sets};
   if(cur0){const i=x.rules.findIndex(q=>q.id===cur0.id);x.rules[i]=r;}else x.rules.push(r);
   summarize(x);
  }};
 },
 criteria(a,cur0){
  const vals={kind:cur0?.kind==='prop'?'prop':'group',group:cur0?.group||USER_GROUPS[0],prop:cur0?.prop||'',op:cur0?.op||'is not',value:cur0?.value??''};
  return {title:cur0?ta.items.criteria.edit:ta.items.criteria.add,wide:true,vals,fields:v=>[
   {key:'kind',label:k.critKind,type:'select',options:[['group',k.critGroup],['prop',k.critProp]]},
   ...(v.kind==='group'?[{key:'group',label:k.group,type:'select',options:USER_GROUPS}]:[{key:'prop',label:k.property,type:'select',options:propOpts(a.type).slice(1)},{key:'op',label:k.condition,type:'select',options:['is','is not']},{key:'value',label:k.value,req:true}])
  ],save(v,x){
   const t0=typeById(x.type);
   let c;
   if(v.kind==='group')c={id:cur0?.id||uniqueId('group',x.criteria.map(q=>q.id)),kind:'group',group:v.group,who:ta.currentUser,cond:phrase`belongs to group "${v.group}"`};
   else{
    const prop=v.prop||t0?.props[0]?.key;
    c={id:cur0?.id||uniqueId('prop',x.criteria.map(q=>q.id)),kind:'prop',prop,op:v.op,value:String(v.value).trim(),who:`${t0?.name||''} › ${t0?.props.find(p=>p.key===prop)?.name||prop}`,cond:`${v.op} "${String(v.value).trim()}"`};
   }
   if(cur0){const i=x.criteria.findIndex(q=>q.id===cur0.id);x.criteria[i]=c;}else x.criteria.push(c);
  }};
 },
 effects(a,cur0){
  const vals={kind:cur0?.kind||'notification',to:cur0?.to||phrase('Order owner'),url:cur0?.url||'https://hooks.lumina.example/orders',msg:cur0?.msg||''};
  return {title:cur0?k.fxEdit:k.fxAdd,wide:true,note:k.fxHint,vals,fields:v=>[
   {key:'kind',label:k.fxKind,type:'select',options:[['notification',ta.fxNotification],['webhook',ta.fxWebhook]]},
   ...(v.kind==='webhook'?[{key:'url',label:k.url,req:true}]:[{key:'to',label:k.recipient,req:true}]),
   {key:'msg',label:v.kind==='webhook'?k.payloadMsg:k.message,type:'textarea'}
  ],save(v,x){
   if(v.kind==='webhook'&&!/^https?:\/\//.test(v.url.trim()))return k.urlBad;
   const f={id:cur0?.id||uniqueId(v.kind,(x.effects||[]).map(q=>q.id)),kind:v.kind,msg:v.msg.trim(),...(v.kind==='webhook'?{url:v.url.trim()}:{to:v.to.trim()})};
   x.effects||=[];
   if(cur0){const i=x.effects.findIndex(q=>q.id===cur0.id);x.effects[i]=f;}else x.effects.push(f);
  }};
 }
};
function itemDialog(kind,id){
 const a=cur();if(!a)return;
 const item=id?(a[kind]||[]).find(i=>i.id===id):null,d=DIALOGS[kind](a,item);
 openForm({title:d.title,wide:d.wide,note:d.note,vals:d.vals,fields:d.fields,onChange:d.onChange,label:item?T.c.save:T.c.add,run(v){
  let err;
  mut(x=>{err=d.save(v,x);});
  if(err)return err;
  toast(item?(kind==='effects'?k.fxSaved:ta.items[kind].saved):(kind==='effects'?k.fxAdded:ta.items[kind].added));
 }});
}
const secDialog=(id)=>{
 const a=cur();if(!a)return;const s=id?(a.sections||[]).find(q=>q.id===id):null;
 openForm({title:s?ta.editSection:ta.addSection,vals:{name:s?.name||''},fields:[{key:'name',label:k.name,req:true}],label:s?T.c.save:T.c.add,run(v){
  const name=v.name.trim();
  if((a.sections||[]).some(q=>q.id!==s?.id&&q.name.toLowerCase()===name.toLowerCase()))return k.sectionTaken;
  mut(x=>{x.sections||=[];if(s)x.sections.find(q=>q.id===s.id).name=name;else x.sections.push({id:uniqueId(name,x.sections.map(q=>q.id)),name});});
 }});
};
export const ACTA={
 dxActItemNew(el){itemDialog(el.dataset.k,null);},
 dxActItemEdit(el){itemDialog(el.dataset.k,el.dataset.id);},
 dxActItemDel(el){
  const kind=el.dataset.k,id=el.dataset.id,a=cur();
  if(kind==='params'&&a&&id===(a.params.find(p=>p.type==='object'&&(p.objType||a.type)===a.type)||a.params[0])?.id){toast(k.targetKeep);return;}
  openConfirm({title:ta.removeItemT,text:ta.removeItemText,label:T.c.remove,run(){
   mut(x=>{x[kind]=(x[kind]||[]).filter(i=>i.id!==id);if(kind==='params')x.params.forEach(p=>{if(p.cond?.param===id)delete p.cond;});if(kind==='rules')summarize(x);});
   toast(ta.itemRemoved);
  }});
 },
 dxActItemMove(el){
  mut(x=>{const arr=x[el.dataset.k]||[],i=arr.findIndex(q=>q.id===el.dataset.id),j=i+ +el.dataset.dir;if(i<0||j<0||j>=arr.length)return;[arr[i],arr[j]]=[arr[j],arr[i]];});
 },
 dxActSecNew(){secDialog(null);},
 dxActSecEdit(el){secDialog(el.dataset.id);},
 dxActSecDel(el){
  const id=el.dataset.id;
  openConfirm({title:ta.removeSection,text:k.sectionDelText,label:T.c.remove,run(){mut(x=>{x.sections=(x.sections||[]).filter(s=>s.id!==id);x.params.forEach(p=>{if(p.section===id)delete p.section;});});toast(ta.itemRemoved);}});
 },
 dxActSubmitLabel(){
  const a=cur();if(!a)return;
  openForm({title:ta.customSubmit,note:k.submitNote,vals:{v:a.submitLabel||''},fields:[{key:'v',label:k.buttonLabel,ph:ta.submit}],run(v){mut(x=>{x.submitLabel=v.v.trim();});toast(ta.saved(a.name));}});
 },
 dxActSuccessMsg(){
  const a=cur();if(!a)return;
  openForm({title:ta.customMsg,note:k.msgNote,vals:{v:a.successMsg||''},fields:[{key:'v',label:k.successMsgL,type:'textarea',ph:ta.defaultMsg}],run(v){mut(x=>{x.successMsg=v.v.trim();});toast(ta.saved(a.name));}});
 },
 dxActFailMsg(){
  const a=cur();if(!a)return;
  openForm({title:ta.failMsg,vals:{msg:a.failMsg||''},fields:[{key:'msg',label:ta.failMsg,type:'textarea'}],run(v){mut(x=>{x.failMsg=v.msg.trim();});toast(ta.saved(a.name));}});
 }
};
export const ACTI={
 dxActPerm(el){const g=el.dataset.group;mut(x=>{const s=new Set(x.groups||[]);if(el.checked)s.add(g);else s.delete(g);x.groups=[...s];});toast(k.permSaved);},
 dxActAs(el){DX.action.asGroup=el.value;render();},
 dxActWriteback(el){mut(x=>{x.writeback=el.checked;});}
};
