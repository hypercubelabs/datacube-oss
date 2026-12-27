// DAT-9 part 2: the form that runs an action type on one object (Object View, Workshop) or on many (Object Explorer batch).
// Built from the action definition: parameters, sections, show-when conditions, button label and success message.
import {phrase} from '../core/i18n.js';
import {T} from '../core/foundry-strings.js';
import {typeById,objectsOf,objId,objTitle,findObj} from '../services/dx-data.js';
import {actionById,formParams,paramVisible,defaults,executeAction,executeBatch,asGroup} from '../services/dx-actions.js';
import {xs} from '../services/dx-explore.js';
import {openForm,openInfo,toast} from './dx-dialog.js';
import {esc} from '../core/utils.js';
import {realState} from '../services/dx-real.js';
import {runRealAction} from './action-propose.js';

const MON=[phrase('Jan'),phrase('Feb'),phrase('Mar'),phrase('Apr'),phrase('May'),phrase('Jun'),phrase('Jul'),phrase('Aug'),phrase('Sep'),phrase('Oct'),phrase('Nov'),phrase('Dec')];
const shortDate=iso=>{const m=/^\d{4}-(\d\d)-(\d\d)$/.exec(iso);return m?`${MON[+m[1]-1]} ${+m[2]}`:iso;};
const ta=T.act;
/** Parameters grouped for display: the ones without a section first, then each section in order. */
export function groupedParams(a,list=formParams(a)){
 const out=[],none=list.filter(p=>!p.section||!(a.sections||[]).some(s=>s.id===p.section));
 if(none.length)out.push({section:null,params:none});
 for(const s of a.sections||[]){const ps=list.filter(p=>p.section===s.id);if(ps.length)out.push({section:s,params:ps});}
 return out;
}
/** Form field of one parameter. */
export function paramField(a,p){
 const label=p.name,base={key:p.id,label,req:!!p.req};
 if(p.type==='object'){const ot=typeById(p.objType||a.type);return {...base,type:'select',options:ot?objectsOf(ot.id).map(r=>[objId(ot,r),objTitle(ot,r)]):[]};}
 if(p.type==='list')return {...base,type:'select',options:[...(p.req?[]:[['','—']]),...(p.options||[])]};
 if(p.type==='date')return {...base,type:'date'};
 if(p.type==='number')return {...base,type:'number'};
 if(p.type==='boolean')return {...base,type:'check',label:'',text:label};
 return {...base,type:'text'};
}
export function formFields(a,v){
 const out=[];
 for(const g of groupedParams(a)){
  const ps=g.params.filter(p=>paramVisible(p,v));
  if(!ps.length)continue;
  if(g.section)out.push({type:'heading',label:g.section.name});
  for(const p of ps){const f=paramField(a,p);if(f.type==='select'&&f.req&&!f.options.some(o=>String(o[0])===String(v[p.id]??'')))v[p.id]=f.options[0]?.[0]??'';out.push(f);}
 }
 return out;
}
export function runActionDialog(actionId,ids){
 const a=actionById(actionId);
 if(!a||!ids.length)return;
 // A published action type only proposes: the server applies it after a person approves.
 if(a.real){const def=realState.definitions.find(d=>d.id===a.id);if(def)runRealAction(def,ids);return;}
 const t=typeById(a.type),n=ids.length;
 const one=n===1?findObj(a.type,ids[0]):null;
 const note=n===1?ta.runNote1(a.type===t.id&&one?objTitle(t,one):ids[0],asGroup()):ta.runNoteN(n,t.plural||t.name,asGroup());
 openForm({title:n===1?a.name:ta.batchTitle(a.name,n),wide:true,note,vals:defaults(a),fields:v=>formFields(a,v),label:a.submitLabel||ta.submit,run(v){
  if(n===1){
   const r=executeAction(a.id,v,ids[0]);
   if(r.error)return r.error;
   const title=one?objTitle(t,one):ids[0];
   toast(a.successMsg||(a.id==='reschedule'?ta.doneToast(ids[0],shortDate(v['new-date'])):ta.doneGeneric(a.name,title)));
   return;
  }
  const r=executeBatch(a.id,v,ids);
  xs(a.type).sel=[];
  if(!r.failed.length){toast(a.successMsg||ta.batchDone(a.name,r.ok));return;}
  if(!r.ok)return r.failed[0].error;
  toast(ta.batchPartial(r.ok,r.failed.length));
  queueMicrotask(()=>openInfo({title:ta.batchFailT,body:`<p>${esc(ta.batchPartial(r.ok,r.failed.length))}</p><ul class="dx-ul">${r.failed.map(f=>`<li><strong>${esc(f.id)}</strong>: ${esc(f.error)}</li>`).join('')}</ul>`}));
 }});
}
