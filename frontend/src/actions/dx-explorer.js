// DAT-9 part 2: actions of the Object Explorer (filters, charts, search around, batch actions, saving in folders, sharing, comparing, exporting, Quiver) and of the drop-down menus.
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {setUrlParams} from '../services/url-state.js';
import {checkpointGate} from '../components/checkpoint-gate.js';
import {CHECKPOINT_TEXT} from '../services/checkpoints-api.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {esc} from '../core/utils.js';
import {D,typeById,objectsOf,val,objId,favorites,linksOf} from '../services/dx-data.js';
import {xs,resetState,exploreRows,chartData,hasFilter,opsFor,opName,isNum,isMeasure,isDate,newFilterId,snapshot,parseSaved,compareSets,titleOf,toCsv,filterText} from '../services/dx-explore.js';
import {realState,realObjects,objectSetLoading,whenObjectSet,upsertRealExploration,dropRealExploration,explorationToDx} from '../services/dx-real.js';
import {explorationsApi,explorationBody,changedBody,aroundTargets,setKey,MAX_SET} from '../services/explorations-api.js';
import {reloadExplorations} from './explorer-saved.js';
import {openItemShare} from './permissions.js';
import {appsApi} from '../services/apps-api.js';
import {analysisBody,objectsCardQuery,card} from '../services/apps-bodies.js';
import {handoffFilters} from '../services/explorer-handoff.js';
import {ensureFound,foundFor,partialText,setStatus} from '../services/explorer-found.js';
import {objectHref} from '../services/object-links.js';
import {autoState,freshWizard} from './automate.js';
import {describe} from '../pages/live-kit.js';
import {t} from '../core/i18n.js';
import {openForm,openConfirm,openInfo,toast} from './dx-dialog.js';
import {runActionDialog} from './dx-actionrun.js';
import {openRulesAction} from './action-rules-propose.js';
import {inlineActions,inlineTyped,inlineValue} from '../pages/object-explorer.js';
import {searchApi} from '../services/search-api.js';
import {interfaceState} from '../services/ontology-interfaces-api.js';
import {loadInterfaceObjects} from './ontology-interfaces.js';

const te=T.ex;
const go=h=>{location.hash=h.replace(/^#/,'');};
const params=()=>S.ui.params||{};
const typeId=el=>el?.dataset?.type||params().t;
const E=()=>DX.explorer;
// Explorer home page search: objects of all kinds by server index (popup: start of any word, no accent).
let foundTimer=0,foundSeq=0,foundCtl=null,interfaceTimer=0;
export async function searchExplorerObjects(query,more=false){
 const f=E().found||(E().found={q:'',status:'idle',items:[],nextCursor:null,error:''}),q=String(query||'').trim(),seq=++foundSeq;
 foundCtl?.abort();foundCtl=new AbortController();const signal=foundCtl.signal;
 if(!q){Object.assign(f,{q:'',status:'idle',items:[],nextCursor:null,error:''});render();return;}
 if(more&&f.q===q&&f.nextCursor)f.status='more';else Object.assign(f,{q,status:'loading',items:[],nextCursor:null,error:''});
 render();
 try{
  const page=await searchApi.page({query:q,kinds:['object'],mode:'prefix',sort:'relevance',limit:24,cursor:f.status==='more'?f.nextCursor:'',signal});
  if(seq!==foundSeq)return;
  f.items=f.status==='more'?[...f.items,...page.items]:page.items;f.nextCursor=page.nextCursor;f.status='ready';
 }catch(error){if(signal.aborted||seq!==foundSeq)return;f.status='error';f.error=describe(error);}
 render();
}
export function download(name,text,type='text/csv'){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
const folderOpts=()=>[['','—'],...realState.expFolders.map(f=>[f.id,f.name])];
export const shareLink=(type,id)=>`${location.origin}${location.pathname}#/explorer?t=${type}&exp=${id}`;
const rowsOf=x=>exploreRows(x.id,xs(x.id));
const savedOf=id=>D().explorations.find(s=>s.id===id);
/** The exploration saves open now (?exp=), if it is of this type. */
const openSaved=id=>{const s=params().exp&&savedOf(params().exp);return s&&s.type===id?s:null;};
const folderByName=name=>realState.expFolders.find(f=>f.name===name);
const failure=e=>e?.status===409?t('explorer.changedReload'):describe(e);
/** The objects of the exploration over the whole set of type: waits for the load in the background (up to MAX_SET objects). partial: the type has more. */
async function fullRows(x){
 const st=xs(x.id);
 await ensureFound(x.id,st,render);
 // With the search answered by the server, the rest of the guy is not needed.
 if(!foundFor(x.id,st)&&objectSetLoading(x.id)){toast(t('explorer.loadingAll'));await whenObjectSet(x.id);await ensureFound(x.id,st,render);}
 return {rows:rowsOf(x),partial:setStatus(x.id,st)!=='complete'};
}
// Search around: request when the menu opens, for the set that the screen shows; the answer is worth while the set does not change.
async function searchAround(id){
 const x=typeById(id),type=realState.types.find(r=>r.id===id);if(!x||!type)return;
 const links=linksOf(id).filter(l=>l.from!==l.to);if(!links.length)return;
 const {rows}=await fullRows(x),ids=rows.map(r=>r.__oid||objId(x,r)),key=setKey(id,ids);
 if(E().around?.key===key&&E().around.status!=='error')return;
 const a=E().around={key,status:'loading',targets:[],count:rows.length,error:''};render();
 try{
  const result=ids.length?await explorationsApi.around(type.ref,ids.filter(i=>i.startsWith(id+':'))):{links:[]};
  if(E().around!==a)return;
  Object.assign(a,{status:'ready',targets:aroundTargets(id,links,result)});
 }catch(e){if(E().around!==a)return;Object.assign(a,{status:'error',error:describe(e)});}
 if(DX.ui.menu==='around')render();
}
// Save: saves the exploration (type, search, filters, graphics, mode and set of departure). Opens a save that the person can edit: update or save as new.
function saveDialog(id,{then}={}){
 const x=typeById(id);if(!x)return;
 const cur=openSaved(id),canUpdate=!!cur&&cur.kind==='Exploration'&&cur.access!=='view';
 openForm({title:te.saveTitle,note:then?t('explorer.saveToShare'):undefined,vals:{target:canUpdate?'update':'new',name:canUpdate?cur.name:te.defaultName(x.plural||x.name),folder:canUpdate?cur.folderId||'':''},
  fields:v=>[...(canUpdate?[{key:'target',label:t('explorer.saveAs'),type:'select',options:[['update',t('explorer.saveUpdate',{name:cur.name})],['new',t('explorer.saveNew')]]}]:[]),{key:'name',label:te.nameL,req:true},...(realState.expFolders.length&&(v.target==='new'||cur?.owned)?[{key:'folder',label:te.folderL,type:'select',options:folderOpts()}]:[])],
  label:T.c.save,
  async run(v){
   const update=canUpdate&&v.target==='update';
   let body;try{body=explorationBody({kind:'exploration',name:v.name,typeId:id,folderId:update&&!cur.owned?null:v.folder||null,state:snapshot(xs(id))});}catch(e){return e.message;}
   let saved;
   try{saved=update?await explorationsApi.update(cur.id,body,cur.revision):await explorationsApi.create(body);}
   catch(e){if(e?.status===409)void reloadExplorations();return failure(e);}
   upsertRealExploration(saved);E().loadedExp=saved.id;toast(te.savedToast);
   if(params().exp!==saved.id){history.replaceState(null,'',`#/explorer?t=${encodeURIComponent(id)}&exp=${encodeURIComponent(saved.id)}`);S.ui.params={...params(),t:id,exp:saved.id};}
   if(then)queueMicrotask(()=>then(explorationToDx(saved)));
  }});
}
function shareSaved(s,el){openItemShare({kind:'exploration',id:s.id,name:s.name,link:`#/explorer?t=${encodeURIComponent(s.type)}&exp=${encodeURIComponent(s.id)}`},el);}
// Text of a condition as the chip of the farm shows (property, operator, value).
const chipText=(x,f)=>{const p=x.props.find(q=>q.key===f.prop);return `${p?.name||f.prop} ${opName(f.op)} ${filterText(f,p)}`;};
// Phrase about what was not taken to Quiver or Automate; empty when all was taken.
function handoffNote(h){
 const parts=[];
 if(h.left.length)parts.push(t('explorer.handoffLeft',{list:h.left.join('; ')}));
 if(h.search)parts.push(t('explorer.handoffSearch'));
 if(h.around)parts.push(t('explorer.handoffAround'));
 return parts.join(' ');
}

// menus: opening one closes the other; a click anywhere else closes it
document.addEventListener('click',e=>{
 if(!DX.ui.menu||e.target.closest('[data-a="dxMenu"]'))return;
 setTimeout(()=>{DX.ui.menu=null;render();});
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&DX.ui.menu){DX.ui.menu=null;render();}});

export const EXA={
 dxMenu(el){DX.ui.menu=DX.ui.menu===el.dataset.value?null:el.dataset.value;render();if(DX.ui.menu==='around'&&S.ui.route==='explorer')void searchAround(params().t);},
 dxExFoundMore(){const f=E().found;if(f?.nextCursor&&f.status==='ready')searchExplorerObjects(f.q,true);},
 dxExNew(el){setUrlParams('explorer',{exp:null});resetState(typeId(el));E().loadedExp=null;render();},
 dxExMode(el){xs(params().t).mode=el.dataset.value;render();},
 // filters
 dxExFilterAdd(el){
  const id=typeId(el),x=typeById(id),st=xs(id);if(!x)return;
  const propOf=k=>x.props.find(p=>p.key===k);
  const first=x.props.find(p=>!p.pk)||x.props[0];
  const init=k=>({op:opsFor(propOf(k))[0][0],value:'',value2:''});
  openForm({title:te.addFilter,vals:{prop:first.key,...init(first.key)},fields:v=>{
   const p=propOf(v.prop),out=[{key:'prop',label:te.fProp,type:'select',options:x.props.map(q=>[q.key,q.name])},{key:'op',label:te.fOp,type:'select',options:opsFor(p)}];
   if(isNum(p)){out.push({key:'value',label:v.op==='between'?te.fFrom:te.fValue,type:'number',req:true});if(v.op==='between')out.push({key:'value2',label:te.fTo,type:'number',req:true});}
   else if(isDate(p))out.push({key:'value',label:te.fValue,type:v.op==='in month'?'month':'date',req:true});
   else if(p?.type==='Boolean'){if(!['true','false'].includes(String(v.value)))v.value='true';out.push({key:'value',label:te.fValue,type:'select',options:['true','false']});}
   else{
    const vals=[...new Set(objectsOf(id).map(r=>String(val(id,r,v.prop)??'')).filter(Boolean))].sort();
    if(v.op!=='contains'&&vals.length&&vals.length<=12){if(!vals.includes(v.value))v.value=vals[0];out.push({key:'value',label:te.fValue,type:'select',options:vals});}
    else out.push({key:'value',label:te.fValue,type:'text',req:true});
   }
   return out;
  },onChange(v,k){if(k==='prop')Object.assign(v,init(v.prop));if(k==='op'){v.value='';v.value2='';}},label:T.c.add,run(v){
   const p=propOf(v.prop);let value=v.value;
   if(v.op==='between'){if(+v.value2<+v.value)return te.rangeBad;value=`${v.value}|${v.value2}`;}
   st.filters.push({id:newFilterId(),prop:v.prop,op:v.op,value:String(value)});st.sel=[];
  }});
 },
 dxExFilterDel(el){const st=xs(params().t);st.filters=st.filters.filter(f=>f.id!==el.dataset.id);st.sel=[];render();},
 dxExFiltersClear(){const st=xs(params().t);st.filters=[];st.sel=[];render();},
 // charts
 dxExBar(el){
  const id=params().t,st=xs(id),spec=st.charts[+el.dataset.i];if(!spec)return;
  const cd=chartData(id,spec,exploreRows(id,st,spec.prop)),g=cd?.groups[+el.dataset.g];if(!g)return;
  const ex=hasFilter(st,cd.prop.key,g.filter);
  if(ex)st.filters=st.filters.filter(f=>f!==ex);else st.filters.push({id:newFilterId(),prop:cd.prop.key,...g.filter});
  st.sel=[];render();
 },
 dxExChartAdd(){chartDialog(null);},
 dxExChartEdit(el){chartDialog(+el.dataset.i);},
 dxExChartDel(el){const st=xs(params().t);if(st.charts.length>1)st.charts.splice(+el.dataset.i,1);render();},
 // selection and batch actions
 dxExSelClear(){xs(params().t).sel=[];render();},
 dxExApply(el){
  const id=params().t,x=typeById(id),st=xs(id),rows=rowsOf(x),ids=st.sel.filter(s=>rows.some(r=>objId(x,r)===s));
  runActionDialog(el.dataset.id,ids);
 },
 // Online editing (DAT-248, Foundry "inline edits"): the cell turns field; Apply opens the Action with the object and new value, and the proposal
 // follows the approval of the Action. Rich type value (media, structure...) opens the direct form, with the chosen object.
 dxExInline(el){
  const id=params().t,x=typeById(id),edit=inlineActions(x)[el.dataset.prop];if(!edit)return;
  if(!inlineTyped(edit.param))return openRulesAction(edit.definition,[el.dataset.id],{typeId:id,binding:edit.target});
  const r=rowsOf(x).find(row=>objId(x,row)===el.dataset.id);
  xs(id).inline={id:el.dataset.id,prop:el.dataset.prop,value:inlineValue(edit.param,r?val(id,r,el.dataset.prop):'')};render();
  queueMicrotask(()=>document.querySelector('[data-focus="ex-inline"]')?.focus());
 },
 dxExInlineCancel(){xs(params().t).inline=null;render();},
 // search around: objects connected to the whole set (POST /v1/objects:around), by link and direction
 dxExPivot(el){
  const id=params().t,x=typeById(id),a=E().around;if(!x||!a||a.status!=='ready')return;
  const g=a.targets.find(q=>q.link.id===el.dataset.link&&q.direction===el.dataset.dir);if(!g||!g.ids.length)return;
  const ot=typeById(g.typeId),name=g.direction==='incoming'&&g.link.inverse?g.link.inverse:g.link.name;
  const label=te.pivotLabel(ot?.plural||ot?.name||g.typeId,a.count,x.plural||x.name,name);
  resetState(g.typeId,{base:{ids:g.ids,label,from:id}});
  if(g.truncated)toast(t('explorer.aroundTruncated',{count:MAX_SET}));
  E().loadedExp=null;DX.ui.menu=null;go('#/explorer?t='+encodeURIComponent(g.typeId));
 },
 dxExBaseClear(){xs(params().t).base=null;render();},
 // saving, folders and sharing: all on the server (explorations and lists per person, personal folders, item permissions)
 dxExSave(el){saveDialog(typeId(el));},
 async dxExSaveList(el){
  const id=typeId(el),x=typeById(id);if(!x)return;
  const {rows,partial}=await fullRows(x),ids=rows.map(r=>r.__oid).filter(Boolean);
  openForm({title:te.saveListTitle,note:[te.saveListNote(ids.length),partial?partialText(x.id,xs(x.id)):''].filter(Boolean).join(' '),vals:{name:te.defaultListName(x.plural||x.name),folder:''},fields:[{key:'name',label:te.nameL,req:true},...(realState.expFolders.length?[{key:'folder',label:te.folderL,type:'select',options:folderOpts()}]:[])],label:T.c.save,async run(v){
   if(!ids.length)return te.listEmpty;
   let body;try{body=explorationBody({kind:'list',name:v.name,typeId:id,folderId:v.folder||null,state:{...snapshot(xs(id)),filters:[],base:null},objectIds:ids});}catch(e){return e.message;}
   try{upsertRealExploration(await explorationsApi.create(body));toast(te.listSaved);}catch(e){return failure(e);}
  }});
 },
 dxExRename(el){
  const s=savedOf(el.dataset.id);if(!s)return;
  if(s.access==='view'){toast(t('explorer.viewOnly'),true);return;}
  openForm({title:te.renameTitle,vals:{name:s.name,folder:s.folderId||''},fields:[{key:'name',label:te.nameL,req:true},...(s.owned?[{key:'folder',label:te.folderL,type:'select',options:folderOpts()}]:[])],label:T.c.save,async run(v){
   let body;try{body=changedBody(s.raw,{name:v.name,folderId:s.owned?v.folder||null:null});}catch(e){return e.message;}
   try{upsertRealExploration(await explorationsApi.update(s.id,body,s.revision));toast(te.renamed);}catch(e){if(e?.status===409)void reloadExplorations();return failure(e);}
  }});
 },
 dxExDelete(el){
  const s=savedOf(el.dataset.id);if(!s)return;
  if(s.access!=='manage'){toast(t('explorer.manageOnly'),true);return;}
  openConfirm({title:te.deleteTitle,text:te.deleteText(s.name),label:T.c.delete,async run(){
   try{await explorationsApi.remove(s.id,s.revision);dropRealExploration(s.id);if(E().loadedExp===s.id)E().loadedExp=null;toast(te.deleted);}catch(e){if(e?.status===409||e?.status===404)void reloadExplorations();return failure(e);}
  }});
 },
 // Share: The item permissions dialog (Can view, Can edit, Can manage). Unsaved exploration is saved before, as in Foundry.
 dxExShare(el){
  const s=savedOf(el.dataset.id)||openSaved(typeId(el));
  if(s)return shareSaved(s,el);
  saveDialog(typeId(el),{then:saved=>shareSaved(saved,el)});
 },
 dxExFolderNew(){
  openForm({title:te.newFolder,vals:{name:''},fields:[{key:'name',label:te.nameL,req:true}],label:T.c.create,async run(v){
   const name=v.name.trim();
   if(realState.expFolders.some(f=>f.name.toLowerCase()===name.toLowerCase()))return te.folderTaken;
   try{await explorationsApi.createFolder(name);}catch(e){return e?.status===409?te.folderTaken:failure(e);}
   E().openFolders={...(E().openFolders||{}),[name]:true};toast(te.folderCreated);await reloadExplorations();
  }});
 },
 dxExFolderRename(el){
  const old=el.dataset.name,f=folderByName(old);if(!f)return;
  openForm({title:te.renameFolder,vals:{name:old},fields:[{key:'name',label:te.nameL,req:true}],label:T.c.save,async run(v){
   const name=v.name.trim();
   if(realState.expFolders.some(g=>g.id!==f.id&&g.name.toLowerCase()===name.toLowerCase()))return te.folderTaken;
   try{await explorationsApi.renameFolder(f.id,name,f.revision);}catch(e){if(e?.status===409&&!e?.body?.errors?.some?.(x=>x.field==='name'))void reloadExplorations();return e?.status===409&&e?.body?.errors?.some?.(x=>x.field==='name')?te.folderTaken:failure(e);}
   const open=E().openFolders||{};if(old in open){E().openFolders={...open,[name]:open[old]};delete E().openFolders[old];}
   toast(te.renamed);await reloadExplorations();
  }});
 },
 dxExFolderDel(el){
  const name=el.dataset.name,f=folderByName(name);if(!f)return;
  openConfirm({title:te.deleteFolder,text:te.deleteFolderText(name),label:T.c.delete,async run(){
   try{await explorationsApi.removeFolder(f.id,f.revision);}catch(e){if(e?.status===409||e?.status===404)void reloadExplorations();return failure(e);}
   toast(te.deleted);await reloadExplorations();
  }});
 },
 dxExFolderToggle(el){const n=el.dataset.name,o=E().openFolders||(E().openFolders={});o[n]=o[n]===false;render();},
 // compare, Quiver, automation, export, favors: on the whole set of type (up to MAX_SET objects), not only the first page
 async dxExCompare(el){
  const id=typeId(el),x=typeById(id);if(!x)return;
  const {partial}=await fullRows(x);
  const others=D().explorations.filter(s=>s.type===id);
  openForm({title:te.compareTitle,note:[te.compareNote,partial?partialText(id,xs(id)):''].filter(Boolean).join(' '),vals:{other:'all'},fields:[{key:'other',label:te.compareWith,type:'select',options:[['all',te.allOf(x.plural||x.name)],...others.map(s=>[s.id,`${s.name} (${s.kind})`])]}],label:te.compareRun,run(v){
   const a=rowsOf(x),s=others.find(q=>q.id===v.other);
   const b=s?exploreRows(id,parseSaved(id,s.f||{},s.ids)):[...new Set([...objectsOf(id),...a])];
   const c=compareSets(id,a,b),nameB=s?s.name:te.allOf(x.plural||x.name);
   const list=(ids)=>ids.length?`<ul class="dx-ul">${ids.slice(0,6).map(i=>`<li><a href="${objectHref(id,i)}">${esc(titleOf(id,i))}</a></li>`).join('')}${ids.length>6?`<li class="dx-mute">+${ids.length-6}</li>`:''}</ul>`:`<p class="dx-mute">—</p>`;
   queueMicrotask(()=>openInfo({title:te.compareResult,wide:true,body:`<div class="dx-kpis"><div class="dx-kpi"><strong>${c.nA}</strong><small>${esc(te.currentSet)}</small></div><div class="dx-kpi"><strong>${c.nB}</strong><small>${esc(nameB)}</small></div><div class="dx-kpi"><strong>${c.both.length}</strong><small>${te.inBoth}</small></div></div><div class="dx-grid2 dx-cmp"><div><h4 class="dx-label">${te.onlyIn(te.currentSet)} <span class="dx-count">${c.onlyA.length}</span></h4>${list(c.onlyA)}</div><div><h4 class="dx-label">${te.onlyIn(nameB)} <span class="dx-count">${c.onlyB.length}</span></h4>${list(c.onlyB)}</div></div>`}));
  }});
 },
 // "Open in Quiver": creates an analysis of the server with the list of objects from this exploration and opens in Quiver.
 dxExQuiver(el){
  const id=typeId(el),x=typeById(id),type=realState.types.find(r=>r.id===id);if(!x||!type)return;
  const h=handoffFilters(type,xs(id),{target:'quiver',max:1000,label:f=>chipText(x,f)}),title=x.plural||x.name;
  openForm({title:te.openQuiver,note:[t('explorer.quiverNote'),handoffNote(h)].filter(Boolean).join(' '),vals:{name:title},fields:[{key:'name',label:t('explorer.analysisName'),req:true}],label:T.c.create,run(v){
   const name=v.name.trim();if(!name)return t('explorer.analysisNameRequired');
   let query;try{query=objectsCardQuery(type,{filters:h.filters,limit:50});}catch(e){return e.message;}
   appsApi.createAnalysis(analysisBody(name,[card('c1',title,'objects',query)])).then(({doc})=>{toast(t('explorer.analysisCreated',{name}));go('#/quiver?open='+encodeURIComponent(doc.application.ref.id));},e=>toast(describe(e),true));
  }});
 },
 // "Create automation": opens the Automate wizard with the chosen type and filters that the server accepts in the condition.
 dxExAuto(el){
  const id=typeId(el),x=typeById(id),type=realState.types.find(r=>r.id===id);if(!x||!type)return;
  const h=handoffFilters(type,xs(id),{target:'automate',max:8,label:f=>chipText(x,f)}),u=autoState();
  u.wiz=freshWizard(id);u.wiz.filters=h.filters;
  const left=handoffNote(h);
  toast(left?`${te.autoToast} ${left}`:te.autoToast);go('#/automate?new=1&t='+encodeURIComponent(id));
 },
 async dxExExport(el){
  const id=typeId(el),x=typeById(id);if(!x)return;
  if(!(await checkpointGate('object-type',id,'export'))){toast(CHECKPOINT_TEXT.exportCancelled);return;}
  const st=xs(id);let {rows,partial}=await fullRows(x);
  const sel=st.sel.filter(s=>rows.some(r=>objId(x,r)===s));
  if(sel.length)rows=rows.filter(r=>sel.includes(objId(x,r)));
  rows=rows.slice(0,MAX_SET);
  download(`${id}-export.csv`,toCsv(id,rows));toast(partial?`${te.exported(rows.length)} ${partialText(id,st)}`:te.exported(rows.length));
 },
 dxFavs(){
  const f=favorites();
  openInfo({title:T.m.favorites,body:f.length?`<ul class="dx-ul">${f.map(o=>`<li><a href="${objectHref(o.type,o.id)}">${esc(o.title)}</a> <small class="dx-mute">${esc(typeById(o.type)?.name||'')}</small></li>`).join('')}</ul>`:`<p class="dx-mute">${T.m.noFavorites}</p>`});
 }
};
function chartDialog(i){
 const id=params().t,x=typeById(id),st=xs(id);if(!x)return;
 const cur=i==null?null:st.charts[i];
 if(!cur&&st.charts.length>=8){toast(te.maxCharts);return;}
 const props=x.props.filter(p=>!p.pk);
 const metrics=[['count',te.metricCount],...props.filter(isMeasure).map(p=>['sum:'+p.key,te.metricSum(p.name)])];
 openForm({title:cur?te.editChart:te.addChart,vals:{prop:cur?.prop||(props.find(p=>!st.charts.some(c=>c.prop===p.key))||props[0]).key,metric:cur?.metric||'count'},fields:[{key:'prop',label:te.groupBy,type:'select',options:props.map(p=>[p.key,p.name])},{key:'metric',label:te.metric,type:'select',options:metrics}],label:cur?T.c.save:T.c.add,run(v){
  const spec={prop:v.prop,metric:v.metric};
  if(cur)st.charts[i]=spec;else st.charts.push(spec);
 }});
}
export const EXI={
 dxExInlineVal(el){const e=xs(params().t).inline;if(e)e.value=el.value;},
 dxExHomeQ(el){E().hq=el.value;render();clearTimeout(foundTimer);const value=el.value;foundTimer=setTimeout(()=>searchExplorerObjects(value),250);},
 dxExInterfaceQ(el){interfaceState.objects.q=el.value;render();clearTimeout(interfaceTimer);interfaceTimer=setTimeout(()=>loadInterfaceObjects(),300);},
 dxExQuery(el){xs(params().t).q=el.value;setUrlParams('explorer',{q:el.value.trim()?el.value:''});render();},
 dxExSel(el){const st=xs(params().t),id=el.dataset.id;st.sel=el.checked?[...new Set([...st.sel,id])]:st.sel.filter(x=>x!==id);render();},
 dxExSelAll(el){const id=params().t,x=typeById(id),st=xs(id);st.sel=el.checked?rowsOf(x).map(r=>objId(x,r)):[];render();}
};
export const EXS={
 dxExInlineApply(){
  const id=params().t,x=typeById(id),st=xs(id),e=st.inline;if(!e)return;
  const edit=inlineActions(x)[e.prop];st.inline=null;render();
  if(edit)return openRulesAction(edit.definition,[e.id],{typeId:id,binding:edit.target,values:{[edit.param.name]:e.value}});
 },
};
