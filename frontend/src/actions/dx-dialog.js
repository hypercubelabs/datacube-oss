// DAT-9: open/close of the generic dialog (form and confirmation) used by the CRUD of the new screens.
import {phrase} from '../core/i18n.js';
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {S} from '../core/store.js';
import {setUrlParams} from '../services/url-state.js';

const focusFirst=()=>queueMicrotask(()=>document.querySelector('.dx-modal input:not([type=checkbox]),.dx-modal select,.dx-modal textarea,.dx-modal [data-focus="dlg-ok"],.dx-modal .btn')?.focus());
/** Form dialog. fields: [{key,label,type,options,req,hint,ph}] (or a function of the current values). run(values) returns an error text, or nothing to close;
 *  it may return a promise of the same, and the dialog stays open (busy) until the server answers. */
// pinError: the refusal is next to the sending button (outside the body that rolls), as in the Foundry Action form.
export function openForm({title,fields,vals={},label,run,note,wide,onChange,pinError=false}){
 DX.ui.dlg={kind:'form',title,fields,vals:{...vals},label,run,note,wide,onChange,pinError,errors:{},error:''};
 render();focusFirst();
}
export function openConfirm({title,text,label,run,list,danger}){
 DX.ui.dlg={kind:'confirm',title,text,label,run,list,danger,error:''};
 render();focusFirst();
}
// stop: the window is in the address (?history=1 on the object screen); close takes the parameter.
export function openInfo({title,body,wide,param}){DX.ui.dlg={kind:'info',title,body,wide,param};render();focusFirst();}
export function closeDialog(){const param=DX.ui.dlg?.param;DX.ui.dlg=null;if(param)setUrlParams(S.ui.route,{[param]:''});render();}
const finish=(g,err)=>{
 if(err&&typeof err.then==='function'){
  g.busy=true;g.error='';render();
  err.then(e=>e,e=>e?.message||phrase('The operation was not confirmed.')).then(e=>{if(DX.ui.dlg!==g)return;g.busy=false;finish(g,e);});
  return;
 }
 if(err){g.error=err;render();return;}
 DX.ui.dlg=null;render();
};
export const DLGA={
 async dxDlgField(el){const g=DX.ui.dlg;if(!g||g.busy)return;const fields=typeof g.fields==='function'?g.fields(g.vals):g.fields;const field=fields.find(f=>f.key===el.dataset.key);if(field&&!field.disabled)await field.onClick?.(g.vals);if(DX.ui.dlg===g)render();},
 dxDlgClose(){closeDialog();},
 dxDlgRun(){const g=DX.ui.dlg;if(!g||g.busy)return;let err;try{err=g.run?.();}catch(e){err=e.message;}finish(g,err);}
};
export const DLGS={
 dxDlgSubmit(){
  const g=DX.ui.dlg;if(!g||g.kind!=='form'||g.busy)return;
  const fields=typeof g.fields==='function'?g.fields(g.vals):g.fields;
  g.errors={};
  for(const f of fields){
   if(f.disabled||f.lock)continue;
   const error=f.req&&!String(g.vals[f.key]??'').trim()?phrase('Required'):f.validate?.(g.vals[f.key],g.vals);
   if(error)g.errors[f.key]=error;
  }
  if(Object.keys(g.errors).length){g.error='';render();queueMicrotask(()=>{if(DX.ui.dlg!==g)return;const input=document.querySelector('.dx-modal [aria-invalid="true"]');input?.focus();input?.scrollIntoView({block:'nearest'});});return;}
  let err;try{err=g.run?.(g.vals);}catch(e){err=e.message;}
  finish(g,err);
 }
};
export const DLGI={
 dxDlgVal(el){
  const g=DX.ui.dlg;if(!g||g.kind!=='form')return;
  const k=el.dataset.key;g.vals[k]=el.multiple?[...el.selectedOptions].map(o=>o.value):el.type==='checkbox'?el.checked:el.value;
  if(g.errors)delete g.errors[k];
  g.onChange?.(g.vals,k);
  if(el.tagName==='SELECT'||el.type==='checkbox')render();
 }
};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&DX.ui.dlg){e.preventDefault();closeDialog();}});
export {toast};
window.addEventListener('hashchange',()=>{DX.ui.dlg=null;});
