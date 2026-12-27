// DAT-9 part 3: actions of the Workshop. Modules, widgets, undo, publish, AI lanes (review, approve, reject), variables that bind widgets (create, edit, delete),
// widget settings, open-application tabs, and the Alerts, Material Orders and Process Mining pages.
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {D,mutate,save,remove,uniqueId,allTypes,typeById,publishVersion,slug,objectsOf,objId,objTitle,ME} from '../services/dx-data.js';
import {applyReschedule} from '../services/dx-actions.js';
import {modById,varsOf,varById,setValue,editVars,editCfg,filterVars,distinctValues,setAlertState,setMaterial,wsData,addDays} from '../services/dx-ws.js';
import {findProposal} from '../pages/dx-widgets.js';
import {openForm,openConfirm,toast} from './dx-dialog.js';
import {runActionDialog} from './dx-actionrun.js';

const tw=T.ws;
const W=()=>DX.workshop;
const go=h=>{location.hash=h.replace(/^#/,'');};
const params=()=>S.ui.params||{};
const typeOpts=()=>allTypes().map(x=>[x.id,x.name]);
const TEMPLATES={Details:['object','buttons','timeline'],Grid:['table','filters','chart'],Inbox:['filters','table','object','buttons'],Overview:['metric','chart','map','lanes']};
const modId=()=>{const p=params(),ms=D().modules;return ms.some(m=>m.id===p.id)?p.id:p.mode==='edit'?(ms.some(m=>m.id==='m2')?'m2':ms[0]?.id):'m1';};
/** Edits the widgets of a Workshop module (keeps an undo stack for the editor). */
function editWidgets(fn){
 const id=modId();
 const before=[...(D().modules.find(m=>m.id===id)?.widgets||[])];
 ((W().undo||={})[id]||=[]).push(before);
 mutate(d=>{const m=d.modules.find(x=>x.id===id);if(m)fn(m.widgets,m);});
}
/** Form to create or edit a variable of the module. */
function varForm(modIdV,ex){
 const m=modById(modIdV);if(!m)return;
 const vars=varsOf(m);
 const vals={name:ex?.name||'',kind:ex?.kind||'set',type:ex?.type||m.type||'order',src:ex?.src||'all',prop:ex?.prop||'',value:ex?.value||'',by:[...(ex?.by||[])]};
 const pages=v=>vars.filter(p=>p.kind==='page'&&p.type===v.type&&p.id!==ex?.id);
 for(const p of pages(vals))vals['by_'+p.id]=(ex?.by||[]).includes(p.id);
 openForm({title:ex?tw.varEdit:tw.varNewT,wide:true,note:tw.varNote,vals,fields:v=>{
  const ty=typeById(v.type),props=(ty?.props||[]).filter(p=>p.type==='String'&&!p.pk&&!p.title);
  const f=[{key:'name',label:tw.varName,req:true},{key:'kind',label:tw.varKind,type:'select',options:tw.varKinds},{key:'type',label:tw.varType,type:'select',options:typeOpts()}];
  if(v.kind==='set'){
   const st=ty?.props.some(p=>p.key==='status')?['all',...distinctValues(v.type,'status')]:['all'];
   if(!st.includes(v.src))v.src='all';
   f.push({key:'src',label:tw.varSrc,type:'select',options:st.map(s=>[s,s==='all'?T.c.all:(T.c.status[s]||s)])});
   const ps=pages(v);
   if(ps.length){f.push({type:'heading',label:tw.varBy});ps.forEach(p=>f.push({key:'by_'+p.id,type:'check',label:'',text:`${p.name} (${p.prop})`}));}
  }else if(v.kind==='page'){
   if(!props.some(p=>p.key===v.prop))v.prop=props[0]?.key||'';
   f.push({key:'prop',label:tw.varProp,type:'select',options:props.map(p=>[p.key,p.name])});
   const o=[''].concat(v.prop?distinctValues(v.type,v.prop):[]);if(!o.includes(v.value))v.value='';
   f.push({key:'value',label:tw.varValue,type:'select',options:o.map(x=>[x,x||T.c.all])});
  }else{
   const x=typeById(v.type);
   f.push({key:'value',label:tw.varValue,type:'select',options:[['',tw.varNoSel],...(x?objectsOf(v.type).map(r=>[objId(x,r),objTitle(x,r)]):[])]});
  }
  return f;
 },label:ex?T.c.save:T.c.add,run(v){
  const name=v.name.trim();
  if(vars.some(x=>x.id!==ex?.id&&x.name.toLowerCase()===name.toLowerCase()))return tw.varNameTaken;
  if(v.kind==='page'&&!v.prop)return tw.varNeedProp;
  const by=pages(v).filter(p=>v['by_'+p.id]).map(p=>p.id);
  const item=v.kind==='set'?{kind:'set',type:v.type,src:v.src,by}:v.kind==='page'?{kind:'page',type:v.type,prop:v.prop,value:v.value}:{kind:'object',type:v.type,value:v.value};
  editVars(modIdV,list=>{
   if(ex){const i=list.findIndex(x=>x.id===ex.id);if(i>=0)list[i]={...list[i],name,...item,note:list[i].note};}
   else list.push({id:uniqueId(slug(name),list.map(x=>x.id)),name,...item});
  });
  if(ex&&item.kind!=='set')setValue(modById(modIdV),ex.id,item.value??'');
  toast(ex?tw.varSaved:tw.varAdded(name));
 }});
}
export const WSA={
 dxWsSel(el){
  const m=modById(modId())||modById('m1');if(!m)return;
  setValue(m,el.dataset.out||'sel',el.dataset.value);render();
 },
 dxWsPanel(el){W().panelTab=el.dataset.value;render();},
 dxWsPick(){W().widgetDlg=true;render();},
 dxWsPickClose(){W().widgetDlg=false;render();},
 dxWsWtab(el){W().wtab=el.dataset.value;render();},
 dxWsAdd(el){editWidgets(ws=>{if(!ws.includes(el.dataset.value))ws.push(el.dataset.value);});W().selWidget=el.dataset.value;W().widgetDlg=false;toast(tw.toasts.widget);render();},
 dxWsSelW(el){W().selWidget=el.dataset.value;render();},
 dxWsRemove(el){editWidgets(ws=>{const i=ws.indexOf(el.dataset.value);if(i>=0)ws.splice(i,1);});W().selWidget=null;render();},
 dxWsTemplate(el){editWidgets(ws=>{ws.splice(0,ws.length,...(TEMPLATES[el.dataset.value]||TEMPLATES.Details));});toast(tw.toasts.template);render();},
 dxWsUndo(el){
  const id=el.dataset.id,st=(W().undo||{})[id];if(!st?.length)return;
  const prev=st.pop();mutate(d=>{const m=d.modules.find(x=>x.id===id);if(m)m.widgets=prev;});W().selWidget=null;render();
 },
 dxWsPublish(el){
  const id=el.dataset.id;
  mutate(d=>{const m=d.modules.find(x=>x.id===id);if(m){m.version=publishVersion(m.status==='Published',m.version);m.status='Published';}});
  toast(tw.toasts.publish);go('#/workshop?mode=app&id='+id);
 },
 dxWsNew(){
  openForm({title:tw.newTitle,vals:{name:'',type:'order'},fields:[{key:'name',label:tw.nameL,req:true,ph:tw.namePh},{key:'type',label:tw.typeL,type:'select',options:typeOpts()}],label:T.c.create,run(v){
   const name=v.name.trim();
   if(D().modules.some(m=>m.name.toLowerCase()===name.toLowerCase()))return tw.nameTaken;
   const id=uniqueId(name,D().modules.map(m=>m.id));
   save('modules',{id,name,status:'Draft',version:'v0.1',owner:ME.name,type:v.type,widgets:[]});
   W().selWidget=null;toast(tw.created(name));go('#/workshop?mode=edit&id='+id);
  }});
 },
 dxWsRename(el){
  const m=D().modules.find(x=>x.id===el.dataset.id);if(!m)return;
  openForm({title:tw.renameTitle,vals:{name:m.name},fields:[{key:'name',label:tw.nameL,req:true}],label:T.c.save,run(v){
   const name=v.name.trim();
   if(D().modules.some(x=>x.id!==m.id&&x.name.toLowerCase()===name.toLowerCase()))return tw.nameTaken;
   save('modules',{id:m.id,name});toast(tw.renamed);
  }});
 },
 dxWsDelete(el){
  const m=D().modules.find(x=>x.id===el.dataset.id);if(!m)return;
  openConfirm({title:tw.deleteTitle,text:tw.deleteText(m.name),list:m.status==='Published'?[tw.deletePub]:[],label:T.c.delete,run(){remove('modules',m.id);W().open=(W().open||[]).filter(x=>x!==m.id);toast(tw.deleted(m.name));if(params().id)go('#/workshop');}});
 },
 // AI automation lanes: review, approve or reject an AI proposal
 dxLaneReview(el){W().review=el.dataset.id;render();},
 dxLaneClose(){W().review=null;render();},
 dxLaneApprove(){
  const f=findProposal(W().review);if(!f)return;
  const item=f.item,laneId=f.lane.id,r=applyReschedule(item.order,item.date,'AI proposal','AI agent');
  mutate(d=>{const l=d.lanes.find(x=>x.id===laneId);if(!l)return;l.appr=l.appr.filter(x=>x.id!==item.id);if(!r.error)l.done.unshift({id:'ap-'+item.id,title:item.title,recv:item.recv,approved:true});});
  W().review=null;toast(r.error||tw.approvedToast);render();
 },
 dxLaneReject(){
  const f=findProposal(W().review);if(!f)return;
  const itemId=f.item.id,laneId=f.lane.id;
  mutate(d=>{const l=d.lanes.find(x=>x.id===laneId);if(l)l.appr=l.appr.filter(x=>x.id!==itemId);});W().review=null;toast(tw.rejected);render();
 },
 // variables
 dxWsVarNew(el){varForm(el.dataset.id,null);},
 dxWsVarEdit(el){const m=modById(el.dataset.id),v=varById(m,el.dataset.var);if(v)varForm(m.id,v);},
 dxWsVarDel(el){
  const m=modById(el.dataset.id),v=varById(m,el.dataset.var);if(!m||!v)return;
  const users=(m.widgets||[]).filter(w=>(m.wcfg?.[w]&&Object.values(m.wcfg[w]).includes(v.id))||(w==='filters'&&filterVars(m).includes(v.id)));
  openConfirm({title:tw.varDelT,text:tw.varDelText(v.name),list:users.length?[tw.varUsedBy(users.join(', '))]:[],label:T.c.delete,run(){
   editVars(m.id,list=>{const i=list.findIndex(x=>x.id===v.id);if(i>=0)list.splice(i,1);list.forEach(x=>{if(x.by)x.by=x.by.filter(y=>y!==v.id);});});
   mutate(d=>{const mm=d.modules.find(x=>x.id===m.id);if(!mm?.wcfg)return;for(const c of Object.values(mm.wcfg)){for(const k of Object.keys(c))if(c[k]===v.id)delete c[k];if(Array.isArray(c.vars))c.vars=c.vars.filter(y=>y!==v.id);}});
   toast(tw.varDeleted);
  }});
 },
 // open-application tabs
 dxWsOpenApp(el){DX.ui.menu=null;const open=(W().open||=[]);if(!open.includes(el.dataset.id))open.push(el.dataset.id);go('#/workshop?mode=app&id='+el.dataset.id);},
 dxWsTabClose(el){
  const id=el.dataset.id,open=(W().open||[]).filter(x=>x!==id);W().open=open;
  if(params().id===id||(!params().id&&id==='m1'))go(open.length?'#/workshop?mode=app&id='+open[0]:'#/workshop');else render();
 },
 dxWsRunFor(el){runActionDialog(el.dataset.action,[el.dataset.id]);},
 // pages
 dxWsAlertFilter(el){W().alertSt=el.dataset.value;render();},
 dxWsAlertSet(el){setAlertState(el.dataset.id,el.dataset.value);toast(tw.alertToast(tw.alertStates[el.dataset.value]));render();},
 dxWsAlertEsc(el){const a=wsData().alerts.find(x=>x.id===el.dataset.id);if(a)runActionDialog('escalate',[a.obj]);},
 dxWsMatSel(el){W().matSel=el.dataset.value;render();},
 dxWsMatSet(el){
  const mo=wsData().materials.find(x=>x.id===el.dataset.id);if(!mo)return;
  if(el.dataset.value==='expedite'){setMaterial(mo.id,{eta:addDays(mo.eta,-2),status:'In transit'});toast(tw.expedited(mo.id));}
  else{setMaterial(mo.id,{status:'Received'});toast(tw.received(mo.id));}
  render();
 },
 dxWsMineSel(el){W().miningSel=W().miningSel===el.dataset.value?'':el.dataset.value;render();}
};
export const WSI={
 dxWsFilter(el){const m=modById(modId())||modById('m1');if(m)setValue(m,el.dataset.var,el.value);render();},
 dxWsQuery(el){W().q=el.value;render();},
 dxWsCfg(el){editCfg(modId(),el.dataset.w,{[el.dataset.key]:el.value});render();},
 dxWsCfgVar(el){
  const m=modById(el.dataset.id);if(!m)return;
  const cur=new Set(filterVars(m));if(el.checked)cur.add(el.dataset.value);else cur.delete(el.dataset.value);
  editCfg(m.id,'filters',{vars:[...cur]});render();
 },
 dxWsMatFilter(el){W().matSt=el.value;render();},
 dxWsMineLate(el){W().miningLate=el.checked;render();}
};
