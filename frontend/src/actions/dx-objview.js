// DAT-9 part 2: actions of the Object View: menus, favorites, lists and the layout customization (tabs and widgets saved per object type).
// The object comments are those of the server (ovComment* in object-view-real.js); the demo widget has gone out (DAT-269).
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {D,save,typeById,findObj,objId,toggleFav,isFav} from '../services/dx-data.js';
import {layoutFor,editLayout,resetLayoutOf,findWidget,kindsFor,CONTAINERS,newId} from '../services/dx-layout.js';
import {openForm,openConfirm,openInfo,toast} from './dx-dialog.js';
import {runActionDialog} from './dx-actionrun.js';
import {historyList} from '../pages/object-widgets.js';

const k=T.ov;
const params=()=>S.ui.params||{};
const OV=()=>(DX.ov||={edit:false,wtab:{},collapsed:{},cmtFilter:'open',draft:''});
const typeIdOf=()=>params().t;
const curId=()=>{const id=decodeURIComponent(params().id||'');if(typeIdOf()==='order')return id;const x=typeById(typeIdOf()),r=x&&findObj(x.id,id);return r?objId(x,r):id;};
const curTab=()=>{const l=layoutFor(typeIdOf());return l.tabs.find(q=>q.id===DX.objTab)||l.tabs[0];};
const widthOpts=()=>[['full',k.widthFull],['half',k.widthHalf]];
const kindOpts=()=>kindsFor(typeIdOf()).map(x=>[x,k.kinds[x]]);
const childKinds=()=>[['','—'],...kindsFor(typeIdOf()).filter(x=>!CONTAINERS.includes(x)).map(x=>[x,k.kinds[x]])];
const childFields=v=>CONTAINERS.includes(v.kind)?[1,2,3].map(i=>({key:'c'+i,label:k.childN(i),type:'select',options:childKinds()})):[];
const kids=(w,v)=>[1,2,3].map(i=>v['c'+i]).filter(Boolean).map((kind,i)=>({id:newId('c'),kind,title:(w.children||[])[i]?.kind===kind?(w.children[i].title||''):''}));

export const OVA={
 dxObjTab(el){DX.objTab=el.dataset.value;render();},
 dxObjFav(el){
  const ty=el.dataset.type||typeIdOf(),id=el.dataset.id;
  toggleFav(ty,id);toast(isFav(ty,id)?k.favAdded:k.favRemoved);render();
 },
 dxOvRun(el){runActionDialog(el.dataset.id,[curId()]);},
 dxActionOpen(el){runActionDialog('reschedule',[el.dataset.id]);},
 dxActionOpenTest(){const o=D().orders.find(q=>q.status!=='Delivered')||D().orders[0];if(o)runActionDialog('reschedule',[o.id]);},
 dxOvCopyLink(){
  const link=location.href;
  try{navigator.clipboard?.writeText(link).catch(()=>{});}catch{/* the toast still tells what happened */}
  toast(k.linkCopied);
 },
 dxOvHistory(){
  const layout=layoutFor(typeIdOf()),tab=layout.tabs.find(q=>JSON.stringify(q.widgets).includes('"kind":"history"'));
  if(tab){DX.objTab=tab.id;render();return;}
  openInfo({title:k.historyTitle,body:historyList(curId())});
 },
 dxOvAddToList(){
  const ty=typeIdOf(),id=curId(),lists=D().explorations.filter(s=>s.kind==='List'&&s.type===ty);
  openForm({title:k.addToListT,vals:{list:lists[0]?.id||'__new',name:''},fields:v=>[{key:'list',label:k.listL,type:'select',options:[...lists.map(s=>[s.id,s.name]),['__new',k.newList]]},...(v.list==='__new'?[{key:'name',label:T.ex.nameL,req:true}]:[])],label:T.c.add,run(v){
   if(v.list==='__new'){save('explorations',{id:'l'+Date.now(),kind:'List',name:v.name.trim(),type:ty,n:1,ids:[id],f:{},folder:''});toast(k.listCreated(v.name.trim()));return;}
   const s=lists.find(q=>q.id===v.list);if(!s)return;
   if((s.ids||[]).includes(id)){toast(k.alreadyInList);return;}
   save('explorations',{id:s.id,ids:[...(s.ids||[]),id],n:(s.ids||[]).length+1});toast(k.addedToList(s.name));
  }});
 },
 // layout
 dxOvEdit(){OV().edit=!OV().edit;DX.ui.menu=null;render();},
 dxOvReset(){openConfirm({title:k.resetT,text:k.resetText(typeById(typeIdOf())?.name||''),label:k.reset,run(){resetLayoutOf(typeIdOf());DX.objTab=null;toast(k.resetDone);}});},
 dxOvTabAdd(){
  openForm({title:k.addTab,vals:{name:''},fields:[{key:'name',label:T.ex.nameL,req:true}],label:T.c.add,run(v){
   const id=newId('t');editLayout(typeIdOf(),l=>{l.tabs.push({id,name:v.name.trim(),widgets:[]});});DX.objTab=id;toast(k.tabAdded);
  }});
 },
 dxOvTabRename(el){
  const tab=layoutFor(typeIdOf()).tabs.find(q=>q.id===el.dataset.id);if(!tab)return;
  openForm({title:k.renameTab,vals:{name:tab.name},fields:[{key:'name',label:T.ex.nameL,req:true}],label:T.c.save,run(v){editLayout(typeIdOf(),l=>{l.tabs.find(q=>q.id===tab.id).name=v.name.trim();});}});
 },
 dxOvTabDel(el){
  const tab=layoutFor(typeIdOf()).tabs.find(q=>q.id===el.dataset.id);if(!tab)return;
  openConfirm({title:k.removeTab,text:k.removeTabText(tab.name,tab.widgets.length),label:T.c.remove,run(){editLayout(typeIdOf(),l=>{l.tabs=l.tabs.filter(q=>q.id!==tab.id);});DX.objTab=null;}});
 },
 dxOvTabMove(el){
  editLayout(typeIdOf(),l=>{const i=l.tabs.findIndex(q=>q.id===el.dataset.id),j=i+ +el.dataset.dir;if(i<0||j<0||j>=l.tabs.length)return;[l.tabs[i],l.tabs[j]]=[l.tabs[j],l.tabs[i]];});render();
 },
 dxOvWAdd(){
  const tab=curTab();
  openForm({title:k.addWidget,wide:true,vals:{kind:kindOpts()[0][0],title:'',w:'full',c1:'',c2:'',c3:''},fields:v=>[{key:'kind',label:k.kindL,type:'select',options:kindOpts()},{key:'title',label:k.titleL,hint:k.titleHint},{key:'w',label:k.widthL,type:'select',options:widthOpts()},...childFields(v)],label:T.c.add,run(v){
   if(CONTAINERS.includes(v.kind)&&!kids({},v).length)return k.needChild;
   editLayout(typeIdOf(),l=>{const tb=l.tabs.find(q=>q.id===tab.id);tb.widgets.push({id:newId('w'),kind:v.kind,w:v.w,title:v.title.trim(),...(CONTAINERS.includes(v.kind)?{children:kids({},v)}:{}),...(v.kind==='series'?{cfg:{m:'supplier'}}:{})});});
   toast(k.widgetAdded);
  }});
 },
 dxOvWEdit(el){
  const f=findWidget(layoutFor(typeIdOf()),el.dataset.w);if(!f)return;const w=f.w;
  openForm({title:k.editWidget,wide:true,vals:{title:w.title||'',w:w.w||'full',c1:w.children?.[0]?.kind||'',c2:w.children?.[1]?.kind||'',c3:w.children?.[2]?.kind||'',kind:w.kind},fields:v=>[{key:'title',label:k.titleL,hint:k.titleHint},{key:'w',label:k.widthL,type:'select',options:widthOpts()},...childFields(v)],label:T.c.save,run(v){
   if(CONTAINERS.includes(w.kind)&&!kids(w,v).length)return k.needChild;
   editLayout(typeIdOf(),l=>{const x=findWidget(l,w.id).w;x.title=v.title.trim();x.w=v.w;if(CONTAINERS.includes(x.kind))x.children=kids(x,v);});
  }});
 },
 dxOvWDel(el){
  const f=findWidget(layoutFor(typeIdOf()),el.dataset.w);if(!f)return;
  openConfirm({title:k.removeWidget,text:k.removeWidgetText(f.w.title||k.kinds[f.w.kind]),label:T.c.remove,run(){editLayout(typeIdOf(),l=>{const x=findWidget(l,f.w.id);x.list.splice(x.i,1);});}});
 },
 dxOvWMove(el){
  editLayout(typeIdOf(),l=>{const x=findWidget(l,el.dataset.w);if(!x)return;const j=x.i+ +el.dataset.dir;if(j<0||j>=x.list.length)return;[x.list[x.i],x.list[j]]=[x.list[j],x.list[x.i]];});render();
 },
 dxOvWCollapse(el){const c=OV().collapsed;c[el.dataset.w]=!c[el.dataset.w];render();}
};
