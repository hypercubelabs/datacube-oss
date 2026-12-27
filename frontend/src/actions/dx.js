// Shared actions and inputs for the Ontology and object screens.
import {phrase} from '../core/i18n.js';
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {S} from '../core/store.js';
import {setUrlParams} from '../services/url-state.js';
import {T} from '../core/foundry-strings.js';
import {M,mutate,mutateModel,mutateAutos,AUTOS,now,uniqueId,allTypes,typeById,makeAction,colsFor,guessNames,ME} from '../services/dx-data.js';
import {applyReschedule} from '../services/dx-actions.js';
import {runActionDialog} from './dx-actionrun.js';
import {EXA,EXI,EXS} from './dx-explorer.js';
import {OVA} from './dx-objview.js';
import {ACTA,ACTI} from './dx-actedit.js';
import {MAPA,MAPI} from './dx-map.js';
import {openForm,openConfirm,DLGA,DLGS,DLGI} from './dx-dialog.js';
import {ONTA,ONTI,ONTS} from './dx-ontology.js';
import {GRA} from './dx-graph.js';
import {LNA,LNI} from './dx-lineage.js';

const go=h=>{location.hash=h.replace(/^#/,'');};
const AC=()=>DX.action,AU=()=>DX.automate;
const params=()=>S.ui.params||{};
const ta=T.act,tu=T.au;

export {applyReschedule};
const setVal=(obj,key)=>el=>{obj()[key]=el.value;render();};
const condType=c=>/^Objects/.test(c)?phrase('Objects'):c==='Time'?'Time':c==='Metric changed'?phrase('Metric'):c==='Threshold crossed'?phrase('Threshold'):c==='Automation dependency'?phrase('Dependency'):phrase('Objects');
const wsTypeOpts=()=>allTypes().map(x=>[x.id,x.name]);

export const DXA={
 dxClose(){render();},
 ...DLGA,
 ...ONTA,
 ...GRA,
 ...LNA,
 ...EXA,
 ...OVA,
 ...ACTA,
 dxOrderCancel(el){runActionDialog('cancel',[el.dataset.id]);},
 // Actions
 dxActNew(){
  const types=allTypes();
  if(!types.length){toast(ta.needType);return;}
  openForm({title:ta.newTitle,wide:true,note:ta.newNote,vals:{name:'',kind:ta.kinds[0],type:types[0].id,op:ta.ops[1]},fields:[{key:'name',label:ta.name,req:true,ph:ta.namePh},{key:'kind',label:ta.kindL,type:'select',options:ta.kinds},{key:'type',label:ta.objType,type:'select',options:wsTypeOpts()},{key:'op',label:ta.opL,type:'select',options:ta.ops}],label:ta.createDraft,run(v){
   const name=v.name.trim(),m=M();
   if(m.actions.some(a=>a.name.toLowerCase()===name.toLowerCase()))return ta.nameTaken;
   const x=typeById(v.type),id=uniqueId(name,m.actions.map(a=>a.id));
   const params=[{id:'target',name:x.name,type:'object',req:true},...x.props.filter(p=>!p.pk).slice(0,3).map(p=>({id:p.key,name:p.name,type:p.type==='Date'?'date':'text',req:false}))];
   mutateModel(mm=>{mm.actions.unshift(makeAction({id,name,type:v.type,rule:`${v.op} ${x.name}`,params,rules:[{id:'r0',title:`${v.op}`,detail:x.name}]}));},phrase`Created action type "${name}"`);
   toast(ta.draftToast(name));go('#/actions?a='+id);
  }});
 },
 dxActEdit(el){
  const a=M().actions.find(x=>x.id===el.dataset.id);if(!a)return;
  openForm({title:ta.editTitle,wide:true,vals:{name:a.name,type:a.type,status:a.status,owner:a.owner,rule:a.rule},fields:[{key:'name',label:ta.name,req:true},{key:'type',label:ta.objType,type:'select',options:wsTypeOpts()},{key:'status',label:ta.kStatus,type:'select',options:ta.statuses},{key:'owner',label:ta.kOwner,req:true},{key:'rule',label:ta.kRule,req:true}],run(v){
   const name=v.name.trim();
   if(M().actions.some(x=>x.id!==a.id&&x.name.toLowerCase()===name.toLowerCase()))return ta.nameTaken;
   mutateModel(m=>{const x=m.actions.find(y=>y.id===a.id);if(x)Object.assign(x,{name,type:v.type,status:v.status,owner:v.owner.trim(),rule:v.rule.trim()});},phrase`Edited action type "${name}"`);
   toast(ta.saved(name));
  }});
 },
 dxActDelete(el){
  const a=M().actions.find(x=>x.id===el.dataset.id);if(!a)return;
  openConfirm({title:ta.deleteTitle,text:ta.deleteText(a.name),list:a.usedBy?.length?[ta.usedWarn(a.usedBy.length)]:[],label:T.c.delete,run(){
   mutateModel(m=>{m.actions=m.actions.filter(x=>x.id!==a.id);},phrase`Deleted action type "${a.name}"`);
   toast(ta.deleted(a.name));if(params().a)go('#/actions');
  }});
 },
 dxActTab(el){AC().editorTab=el.dataset.value;setUrlParams('actions',{tab:AC().editorTab==='overview'?'':AC().editorTab});render();},
 dxActTest(el){AC().test=!!el.dataset.value;render();},
 // Automate
 dxAutoTab(el){AU().tab=el.dataset.value;render();},
 dxAutoClear(){AU().q='';AU().status='';render();},
 dxAutoNew(el){AU().step=0;AU().edit=null;AU().wiz={cond:'',fx:[],name:'',type:el?.dataset?.type||params().t||'order'};render();},
 dxAutoCond(el){AU().wiz.cond=el.dataset.value;render();},
 dxAutoFx(el){const f=AU().wiz.fx,v=el.dataset.value,i=f.indexOf(v);if(i<0)f.push(v);else f.splice(i,1);render();},
 dxAutoNext(){AU().step=Math.min(3,AU().step+1);render();},
 dxAutoBack(){AU().step=Math.max(0,AU().step-1);render();},
 dxAutoCreate(){
  const w=AU().wiz,editing=AU().edit,name=(w.name||'').trim()||tu.wiz.newDefault;
  if(editing){
   mutateAutos(l=>{const a=l.find(x=>x.id===editing);if(a)Object.assign(a,{name,cond:w.cond,condType:condType(w.cond),effects:[...w.fx],type:w.type});},phrase`Edited automation "${name}"`);
   AU().edit=null;toast(tu.wiz.saved);go('#/automate?id='+editing);return;
  }
  const id='n'+Date.now();
  mutateAutos(l=>{l.unshift({id,name,cond:w.cond,condType:condType(w.cond),status:'Active',freq:'every 5 min',creator:ME.name,review:0,effects:[...w.fx],type:w.type||'order'});},phrase`Created automation "${name}"`);
  AU().dtab='history';AU().ev=0;toast(tu.wiz.created);go('#/automate?id='+id);
 },
 dxAutoEdit(el){
  const a=AUTOS().find(x=>x.id===el.dataset.id);if(!a)return;
  AU().step=0;AU().edit=a.id;AU().wiz={cond:a.cond,fx:[...a.effects],name:a.name,type:a.type||'order'};go('#/automate?new=1&edit='+a.id);
 },
 dxAutoDelete(el){
  const a=AUTOS().find(x=>x.id===el.dataset.id);if(!a)return;
  openConfirm({title:tu.deleteTitle,text:tu.deleteText(a.name),label:T.c.delete,run(){
   mutateAutos(l=>{const i=l.findIndex(x=>x.id===a.id);if(i>=0)l.splice(i,1);},phrase`Deleted automation "${a.name}"`);mutate(d=>{d.runs=d.runs.filter(r=>r.auto!==a.id);});
   toast(tu.deleted(a.name));if(params().id)go('#/automate');
  }});
 },
 dxAutoToggle(el){
  mutateAutos(l=>{const a=l.find(x=>x.id===el.dataset.id);if(a)a.status=a.status==='Paused'?'Active':'Paused';});
  const a=AUTOS().find(x=>x.id===el.dataset.id);toast(a?.status==='Paused'?tu.paused:tu.resumed);render();
 },
 dxAutoDtab(el){AU().dtab=el.dataset.value;render();},
 dxAutoEv(el){AU().ev=+el.dataset.value;render();},
 dxAutoRun(el){mutate(d=>{d.runs.unshift({auto:el.dataset.id,ev:tu.manual,when:now(),err:'',fx:phrase('Effect completed')});});AU().dtab='history';AU().ev=0;toast(tu.ran);render();},
 dxAutoTick(){toast(tu.tick);},
 dxAutoRetry(el){
  const id=el.dataset.id,idx=AU().ev||0;
  mutate(d=>{const r=d.runs.filter(x=>x.auto===id)[idx];if(r){r.err='';r.fx=phrase('Effect completed');}});
  toast(tu.retryDone);render();
 },
 ...MAPA,
};
export const DXI={
 ...DLGI,
 ...ONTI,
 ...LNI,
 dxOntQuery:setVal(()=>DX.ontology,'q'),
 dxWizTable(el){const x=el.value,cols=colsFor(x),n=guessNames(x);DX.ontology.wizard={...DX.ontology.wizard,table:x,cols,name:n.name,plural:n.plural,pk:cols[0],title:cols[1]||cols[0],desc:undefined};render();},
 dxWizName(el){DX.ontology.wizard.name=el.value;render();},
 dxWizPlural(el){DX.ontology.wizard.plural=el.value;render();},
 dxWizPk(el){DX.ontology.wizard.pk=el.value;render();},
 dxWizTitle(el){DX.ontology.wizard.title=el.value;render();},
 dxWizGen(el){DX.ontology.wizard.gen=el.checked;},
 ...EXI,
 ...ACTI,
 dxActQuery:setVal(AC,'q'),
 dxAutoQuery:setVal(AU,'q'),
 dxAutoStatus(el){AU().status=el.checked?el.dataset.value:'';render();},
 dxAutoName(el){AU().wiz.name=el.value;document.querySelector('[data-a="dxAutoNext"]')?.toggleAttribute('disabled',!el.value.trim());},
 dxAutoType(el){AU().wiz.type=el.value;},
 dxAutoMute(el){AU().muted[el.dataset.id]=el.checked;toast(el.checked?tu.muted:tu.unmuted);},
 ...MAPI,
};
export const DXS={...DLGS,...ONTS,...EXS};
