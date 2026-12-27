// DAT-9: actions of the Ontology Manager: object types, properties, link types, branches, security, data sources, capabilities, object views, proposals, cleanup.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {DX} from '../data/dx-lumina.js';
import {BASE_TYPES} from '../data/dx-seed.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {T} from '../core/foundry-strings.js';
import {guessNames,D,M,mutate,mutateModel,log,typeById,allTypes,objectsOf,uniqueId,titleCase,now,synthRows,inferType,colsFor,makeProp,makeType,makeAction,dropType,linksOf} from '../services/dx-data.js';
import {openForm,openConfirm,openInfo} from './dx-dialog.js';
import {TABLES} from '../pages/ontology-manager.js';
import {setUrlParams} from '../services/url-state.js';

const go=h=>{location.hash=h.replace(/^#/,'');};
const O=()=>DX.ontology;
const t=T.ont;
const curId=()=>(S.ui.params||{}).t;
const cur=()=>typeById(curId());
const NAME_RE=/^[A-Za-z][A-Za-z0-9_ ]*$/;
const KNOWN_GROUPS=['Logistics','Sales','Analysts','Finance','Admins'];
const typeOptions=()=>allTypes().map(x=>[x.id,x.name]);
const propOptions=id=>(typeById(id)?.props||[]).map(p=>[p.key,p.name]);
const editType=(fn,what)=>{const id=curId();mutateModel(m=>{const x=m.types.find(y=>y.id===id);if(x)fn(x,m);},what);};

export const ONTA={
 dxOntTab(el){O().tab=el.dataset.value;O().propErr='';setUrlParams('ontology',{tab:O().tab==='overview'?'':O().tab});render();},
 dxLinkView(el){O().linkView=el.dataset.value;render();},
 dxPropSel(el){O().propSel=el.dataset.value;O().propErr='';render();},
 dxPropGo(el){O().tab='properties';O().propSel=el.dataset.id;},
 // wizard
 dxWizardOpen(){const x='lumina.logistics.deliveries',cols=colsFor(x);O().wizard={table:x,name:t.wizard.newName,plural:t.wizard.newPlural,pk:cols[0],title:cols[1],cols,gen:true,group:'Logistics'};O().wizardStep=1;go('#/ontology?view=wizard');},
 dxFromTable(el){
  const x=el.dataset.table||'catalog.schema.table',cols=(el.dataset.cols||'').split('|').filter(Boolean);
  const {name,plural}=guessNames(x);
  O().wizard={table:x,name,plural,pk:cols[0]||'id',title:cols[1]||cols[0]||'id',cols:cols.length?cols:colsFor(x),gen:true,fromCatalog:true,group:'Sales'};O().wizardStep=1;
  go('#/ontology?view=wizard');
 },
 dxWizBack(){O().wizardStep=Math.max(1,O().wizardStep-1);render();},
 dxWizNext(){O().wizardStep=Math.min(5,O().wizardStep+1);render();},
 dxWizFinish(){
  const w=O().wizard,tw=t.wizard;
  const id=uniqueId(w.name,allTypes().map(x=>x.id));
  const rows=synthRows(w.cols,12,w.table);
  const props=w.cols.map(c=>makeProp(id,c,inferType(c),{pk:c===w.pk,title:c===w.title}));
  const type={...makeType({id,name:w.name.trim(),plural:(w.plural||'').trim(),desc:(w.desc??tw.descV)||tw.newDesc(w.table),groups:[w.group||'Sales'],source:w.table,props,virtual:/lumina_ext/.test(w.table)}),isNew:true};
  mutateModel((m,d)=>{
   m.types.unshift(type);
   if(w.gen)m.actions.unshift(makeAction({id:'edit-'+id,name:tw.editAction(type.name),type:id,rule:tw.modify(type.name),params:props.map(p=>({id:p.key,name:p.name,type:p.type,req:p.pk})),rules:[{id:'r0',title:tw.modify(type.name),detail:props.filter(p=>!p.pk).map(p=>p.name).join(', ')}]}));
   d.objects[id]=rows;
  },phrase`Created object type "${type.name}"`);
  O().tab='overview';toast(tw.created(type.name));go('#/ontology?view=type&t='+id);
 },
 // type
 dxTypeFav(){editType(x=>{x.fav=!x.fav;});render();},
 dxTypeEdit(){
  const x=cur();if(!x)return;const k=t.dlg;
  openForm({title:k.editType,wide:true,vals:{name:x.name,plural:x.plural||'',desc:x.desc||'',aliases:(x.aliases||[]).join(', '),contact:x.contact||'',groups:x.groups.join(', '),status:x.status,visibility:x.visibility},
   fields:[{key:'name',label:t.name,req:true},{key:'plural',label:t.pluralName},{key:'desc',label:t.description,type:'textarea'},{key:'aliases',label:t.aliases,hint:k.commaHint},{key:'contact',label:t.contact},{key:'groups',label:t.groups,hint:k.commaHint},{key:'status',label:t.statusL,type:'select',options:k.statuses},{key:'visibility',label:t.visibility,type:'select',options:k.visOpts}],
   run(v){
    const name=v.name.trim();
    if(allTypes().some(y=>y.id!==x.id&&y.name.toLowerCase()===name.toLowerCase()))return k.nameTaken;
    const list=s=>String(s).split(',').map(a=>a.trim()).filter(Boolean);
    editType(y=>{Object.assign(y,{name,plural:v.plural.trim()||name+'s',desc:v.desc.trim(),aliases:list(v.aliases),contact:v.contact.trim(),groups:list(v.groups),status:v.status,visibility:v.visibility});},phrase`Edited object type "${name}"`);
    toast(k.typeSaved(name));
   }});
 },
 dxTypeDelete(){
  const x=cur();if(!x)return;const k=t.dlg,m=M();
  const n=objectsOf(x.id).length,l=linksOf(x.id).length,a=m.actions.filter(y=>y.type===x.id).length;
  openConfirm({title:k.deleteType,text:k.deleteTypeText(x.name),list:[k.dLinks(l),k.dActions(a),k.dObjects(n)],label:T.c.delete,run(){
   mutateModel((mm,d)=>dropType(mm,d,x.id),phrase`Deleted object type "${x.name}"`);
   toast(k.typeDeleted(x.name));O().tab='overview';go('#/ontology');
  }});
 },
 // properties
 dxPropNew(){
  const x=cur();if(!x)return;const k=t.dlg;
  openForm({title:k.newProp,vals:{name:'',desc:'',type:'String',pk:false,title:false},
   fields:[{key:'name',label:t.name,req:true,hint:k.propNameHint},{key:'desc',label:t.description},{key:'type',label:t.baseType,type:'select',options:BASE_TYPES},{key:'pk',label:'',type:'check',text:t.pk},{key:'title',label:'',type:'check',text:t.titleKey}],
   run(v){
    const name=v.name.trim();
    if(!NAME_RE.test(name))return k.propNameBad;
    if(x.props.some(p=>p.name.toLowerCase()===name.toLowerCase()))return k.propNameTaken;
    const key=uniqueId(name.replace(/\s+/g,'_'),x.props.map(p=>p.key)).replace(/-/g,'_');
    const p=makeProp(x.id,key,v.type,{name,desc:v.desc.trim(),pk:v.pk,title:v.title});
    editType(y=>{if(p.pk)y.props.forEach(q=>{q.pk=false;});if(p.title)y.props.forEach(q=>{q.title=false;});y.props.push(p);},phrase`Added property "${name}" to ${x.name}`);
    O().propSel=p.id;O().tab='properties';toast(k.propCreated(name));
   }});
 },
 dxPropDel(el){
  const x=cur();const p=x?.props.find(q=>q.id===el.dataset.id);if(!p)return;const k=t.dlg;
  const used=M().links.filter(l=>(l.from===x.id&&l.fk[0]===p.key)||(l.to===x.id&&l.fk[1]===p.key)).length;
  openConfirm({title:k.deleteProp,text:k.deletePropText(p.name,x.name),list:[...(p.pk?[k.pkWarn]:[]),...(used?[k.linkWarn(used)]:[])],label:T.c.delete,run(){
   editType(y=>{y.props=y.props.filter(q=>q.id!==p.id);},phrase`Deleted property "${p.name}" from ${x.name}`);
   O().propSel=null;toast(k.propDeleted(p.name));
  }});
 },
 dxPropMapAll(){
  const x=cur();if(!x)return;
  const cols=colsFor(x.ds[0]?.table||x.source||'').filter(c=>!x.props.some(p=>p.key===c));
  if(!cols.length){toast(t.dlg.allMapped);return;}
  editType(y=>{cols.forEach(c=>y.props.push(makeProp(x.id,c,inferType(c))));},phrase`Mapped ${cols.length} columns of ${x.name}`);
  toast(t.dlg.mappedN(cols.length));render();
 },
 dxPropPreview(){
  const x=cur();if(!x)return;const k=t.dlg;
  const rows=(x.id==='order'?synthRows(x.props.map(p=>p.key),5,x.source):objectsOf(x.id).slice(0,5)).slice(0,5);
  const cols=x.props.slice(0,6);
  const val=(r,p)=>x.id==='order'?r[p.key]:r[p.key];
  openInfo({title:k.previewTitle(x.name),wide:true,body:`<p class="dx-mute">${esc(k.previewNote)}</p><div class="dx-table" style="--cols:repeat(${cols.length},minmax(90px,1fr))"><div class="dx-tr h">${cols.map(p=>`<span>${esc(p.name)}</span>`).join('')}</div>${rows.map(r=>`<div class="dx-tr">${cols.map(p=>`<span>${esc(val(r,p)??'—')}</span>`).join('')}</div>`).join('')||`<div class="dx-tr"><span class="dx-mute">${k.previewNone}</span></div>`}</div>`});
 },
 // links
 dxLinkNew(el){linkDialog(null,el?.dataset?.type);},
 dxLinkEdit(el){const l=M().links.find(y=>y.id===el.dataset.id);if(l)linkDialog(l);},
 dxLinkDel(el){
  const l=M().links.find(y=>y.id===el.dataset.id);if(!l)return;const k=t.dlg;
  openConfirm({title:k.deleteLink,text:k.deleteLinkText(l.name),label:T.c.delete,run(){mutateModel(m=>{m.links=m.links.filter(y=>y.id!==l.id);},phrase`Deleted link type "${l.name}"`);toast(k.linkDeleted(l.name));}});
 },
 // security
 dxSecAdd(){
  const x=cur();if(!x)return;
  const free=KNOWN_GROUPS.filter(g=>!x.security.groups.some(r=>r.group===g)),g=free.includes(O().secPick)?O().secPick:free[0];
  if(!g)return;
  editType(y=>{y.security.groups.push({group:g,role:phrase('Viewer')});},phrase`Added ${g} to the security of ${x.name}`);O().secPick=null;render();
 },
 dxSecDel(el){const x=cur();if(!x)return;editType(y=>{y.security.groups=y.security.groups.filter(r=>r.group!==el.dataset.group);},phrase`Removed ${el.dataset.group} from the security of ${x.name}`);render();},
 // data sources
 dxDsAdd(){
  const x=cur();if(!x)return;const k=t.dsx;
  const free=TABLES.filter(tb=>!x.ds.some(s=>s.table===tb));
  openForm({title:k.addTitle,note:k.addNote,vals:{table:free[0]||''},fields:[{key:'table',label:k.table,type:'select',options:free,req:true}],label:T.c.add,run(v){
   if(!v.table)return k.noFree;
   editType(y=>{y.ds.push({id:uniqueId('ds',y.ds.map(s=>s.id)),table:v.table,mode:/lumina_ext/.test(v.table)?'Virtual':'Synced',status:'Active',synced:'just now'});},phrase`Added data source ${v.table} to ${x.name}`);
   toast(k.added(v.table));
  }});
 },
 dxDsSync(el){const x=cur();if(!x)return;editType(y=>{const s=y.ds.find(q=>q.id===el.dataset.id);if(s){s.synced='just now';s.status='Active';}},phrase`Re-synced a data source of ${x.name}`);toast(t.dsx.syncDone);render();},
 dxDsDel(el){
  const x=cur();const s=x?.ds.find(q=>q.id===el.dataset.id);if(!s)return;const k=t.dsx;
  openConfirm({title:k.removeTitle,text:k.removeText(s.table),label:T.c.remove,run(){editType(y=>{y.ds=y.ds.filter(q=>q.id!==s.id);},phrase`Removed data source ${s.table} from ${x.name}`);toast(k.removed);}});
 },
 // object views
 dxViewNew(){viewDialog(null);},
 dxViewEdit(el){const v=cur()?.views.find(q=>q.id===el.dataset.id);if(v)viewDialog(v);},
 dxViewDef(el){editType(y=>{y.views.forEach(v=>{v.def=v.id===el.dataset.id;});},phrase`Changed the default object view of ${cur()?.name}`);render();},
 dxViewDel(el){
  const x=cur();const v=x?.views.find(q=>q.id===el.dataset.id);if(!v)return;const k=t.ovx;
  openConfirm({title:k.removeTitle,text:k.removeText(v.name),label:T.c.remove,run(){editType(y=>{y.views=y.views.filter(q=>q.id!==v.id);if(y.views.length&&!y.views.some(q=>q.def))y.views[0].def=true;},phrase`Removed object view "${v.name}" from ${x.name}`);toast(k.removed);}});
 },
 // cleanup
 dxCleanDel(el){
  const k=el.dataset.k,id=el.dataset.id,c=t.cln,m=M();
  const label=(k==='type'?m.types:k==='action'?m.actions:m.links).find(x=>x.id===id)?.name||id;
  openConfirm({title:c.confirmT,text:c.confirmText(label),label:T.c.delete,run(){
   mutateModel((mm,d)=>{if(k==='type')dropType(mm,d,id);else if(k==='action')mm.actions=mm.actions.filter(x=>x.id!==id);else mm.links=mm.links.filter(x=>x.id!==id);},phrase`Cleaned up ${k} "${label}"`);
   toast(c.done);
  }});
 }
};

function linkDialog(link,preType){
 const k=t.dlg,types=allTypes();
 if(types.length<1){toast(k.needTypes);return;}
 const first=preType&&typeById(preType)?preType:types[0].id,second=(types.find(x=>x.id!==first)||types[0]).id;
 const vals=link?{name:link.name,from:link.from,to:link.to,card:link.card,k0:link.fk[0],k1:link.fk[1]}:{name:'',from:first,to:second,card:'N:1',k0:propOptions(first)[0]?.[0]||'',k1:propOptions(second)[0]?.[0]||''};
 openForm({title:link?k.editLink:k.newLink,wide:true,vals,note:k.linkNote,
  fields:v=>[{key:'name',label:t.linkName,ph:k.linkNamePh,hint:k.linkNameHint},{key:'from',label:k.linkFrom,type:'select',options:typeOptions(),req:true},{key:'to',label:k.linkTo,type:'select',options:typeOptions(),req:true},{key:'card',label:t.linkCard,type:'select',options:t.cards},{key:'k0',label:k.keyFrom(typeById(v.from)?.name||''),type:'select',options:propOptions(v.from),req:true},{key:'k1',label:k.keyTo(typeById(v.to)?.name||''),type:'select',options:propOptions(v.to),req:true}],
  onChange(v,key){if(key==='from')v.k0=propOptions(v.from)[0]?.[0]||'';if(key==='to')v.k1=propOptions(v.to)[0]?.[0]||'';},
  run(v){
   if(!typeById(v.from)||!typeById(v.to))return k.needTypes;
   if(!v.k0||!v.k1)return k.needKeys;
   const name=v.name.trim()||phrase`${typeById(v.from).name} to ${typeById(v.to).name}`;
   mutateModel(m=>{
    if(link){const l=m.links.find(y=>y.id===link.id);if(l)Object.assign(l,{name,from:v.from,to:v.to,card:v.card,fk:[v.k0,v.k1]});}
    else m.links.push({id:uniqueId('l-'+name,m.links.map(y=>y.id)),name,from:v.from,to:v.to,card:v.card,fk:[v.k0,v.k1]});
   },phrase`${link?phrase('Edited'):phrase('Created')} link type "${name}"`);
   toast(link?k.linkSaved(name):k.linkCreated(name));
  }});
}
function viewDialog(view){
 const x=cur();if(!x)return;const k=t.ovx;
 const tabs=Object.entries(k.tabNames);
 const vals={name:view?.name||'',kind:view?.kind||'Full',def:!!view?.def,...Object.fromEntries(tabs.map(([key])=>['t_'+key,view?view.tabs.includes(key):key==='overview']))};
 openForm({title:view?k.editTitle:k.newTitle,vals,fields:[{key:'name',label:k.name,req:true},{key:'kind',label:k.kind,type:'select',options:['Full','Panel'].map(x=>[x,phrase(x)])},...tabs.map(([key,l])=>({key:'t_'+key,label:'',type:'check',text:l})),{key:'def',label:'',type:'check',text:k.def}],run(v){
  const name=v.name.trim(),sel=tabs.map(([key])=>key).filter(key=>v['t_'+key]);
  if(!sel.length)return k.needTab;
  if(x.views.some(y=>y.id!==view?.id&&y.name.toLowerCase()===name.toLowerCase()))return k.nameTaken;
  editType(y=>{
   if(v.def)y.views.forEach(q=>{q.def=false;});
   if(view){const q=y.views.find(z=>z.id===view.id);if(q)Object.assign(q,{name,kind:v.kind,tabs:sel,def:v.def||q.def});}
   else y.views.push({id:uniqueId(name,y.views.map(q=>q.id)),name,kind:v.kind,tabs:sel,def:v.def||!y.views.length});
  },phrase`${view?phrase('Edited'):phrase('Added')} object view "${name}" of ${x.name}`);
  toast(view?k.saved:k.added);
 }});
}

export const ONTI={
 dxResQuery(el){O().resQ=el.value;render();},
 dxSecPolicy(el){const x=cur();if(!x)return;editType(y=>{y.security.policy=el.value;},phrase`Changed the access policy of ${x.name}`);render();},
 dxSecGroupPick(el){O().secPick=el.value;},
 dxSecRole(el){const x=cur();if(!x)return;editType(y=>{const r=y.security.groups.find(q=>q.group===el.dataset.group);if(r)r.role=el.value;},phrase`Changed the role of ${el.dataset.group} on ${x.name}`);render();},
 dxCapTog(el){const x=cur();if(!x)return;editType(y=>{y.caps[el.dataset.key]=el.checked;},phrase`${el.checked?phrase('Enabled'):phrase('Disabled')} ${el.dataset.key} on ${x.name}`);render();},
 dxWizDesc(el){O().wizard.desc=el.value;},
 dxWizGroup(el){O().wizard.group=el.value;}
};

export const ONTS={
 dxPropSave(form){
  const x=cur();const p=x?.props.find(q=>q.id===O().propSel)||x?.props[0];if(!p)return;
  const f=new FormData(form),name=String(f.get('name')||'').trim(),k=t.dlg;
  if(!NAME_RE.test(name)){O().propErr=k.propNameBad;render();return;}
  if(x.props.some(q=>q.id!==p.id&&q.name.toLowerCase()===name.toLowerCase())){O().propErr=k.propNameTaken;render();return;}
  O().propErr='';
  const pk=f.has('pk'),title=f.has('title');
  editType(y=>{
   const q=y.props.find(z=>z.id===p.id);if(!q)return;
   if(pk&&!q.pk)y.props.forEach(z=>{z.pk=false;});
   if(title&&!q.title)y.props.forEach(z=>{z.title=false;});
   Object.assign(q,{name,desc:String(f.get('desc')||'').trim(),type:String(f.get('type')),pk,title,vis:String(f.get('vis')),hint:String(f.get('hint')),editable:f.has('editable'),searchable:f.has('searchable'),sensitive:f.has('sensitive'),required:f.has('required')});
  },phrase`Edited property "${name}" of ${x.name}`);
  toast(k.propSaved(name));render();
 }
};
