import {MEDIA_ACTIONS,MEDIA_INPUTS,MEDIA_SUBMITS} from './media-extraction.js';
import {DX} from '../data/dx-lumina.js';
import {T} from '../core/foundry-strings.js';
import {S} from '../core/store.js';
import {OBJECT_VIEW as t} from '../core/object-view-strings.js';
import {objectView,clearObjectView,startViewDraft,discardViewDraft,publishViewDraft,changeViewDraft,loadObjectComments,changeObjectComment,loadObjectLinks,loadObjectImage,loadObjectHistory,standardViewLayout} from '../services/object-view-state.js';
import {isObjectFavorite,setObjectFavorite} from '../services/object-favorites.js';
import {collapseKey,widgetTitle} from '../pages/object-widgets.js';
import {describe} from '../pages/live-kit.js';
import {realState,upsertRealExploration} from '../services/dx-real.js';
import {explorationsApi,explorationBody,changedBody,MAX_SET} from '../services/explorations-api.js';
import {reloadExplorations} from './explorer-saved.js';
import {t as tr} from '../core/i18n.js';
import {ontologyApi} from '../services/ontology-api.js';
import {typeById} from '../services/dx-data.js';
import {layoutFor,findWidget,newId,KINDS} from '../services/dx-layout.js';
import {OVA} from './dx-objview.js';
import {openForm,openInfo,openConfirm} from './dx-dialog.js';
import {objectComments,objectHistory} from '../pages/object-view-content.js';
import {render} from '../shell/render.js';
import {setUrlParams} from '../services/url-state.js';
import {toast} from '../ui/toast.js';

const state=()=>DX.ov||={edit:false,wtab:{},collapsed:{},cmtFilter:'open',draft:''};
const selected=()=>objectView(S.ui.params?.t);
const supported=new Set(['properties','links','image','comments','series','source']);
const relationKey=binding=>JSON.stringify([binding.sourceType,binding.relation,binding.direction]);
export function cancelObjectView(){clearObjectView();state().edit=false;}
async function refresh(work){const view=objectView(),pending=work();render();await pending;if(objectView()===view)render();}
function widgetDialog(previous){
  const view=selected();if(!view?.draft||!view.data.canEdit)return;
  const type=typeById(view.type.id),layout=layoutFor(type.id),tab=layout.tabs.find(row=>row.id===DX.objTab)||layout.tabs[0];
  if(!previous&&tab.widgets.length>=30){toast(t.widgetLimit,true);return;}
  const relations=[];
  for(const from of realState.types)for(const relation of from.relations){
    if(from.id===type.id)relations.push({label:`${relation.displayName||relation.name} → ${realState.types.find(x=>x.id===relation.target)?.displayName||relation.target}`,binding:{sourceType:from.id,relation:relation.name,direction:'outgoing'}});
    if(relation.target===type.id)relations.push({label:`${from.displayName} → ${relation.inverseDisplayName||relation.displayName||relation.name}`,binding:{sourceType:from.id,relation:relation.name,direction:'incoming'}});
  }
  const media=view.type.properties.filter(p=>['media','attachment'].includes(p.type));
  const available=kind=>supported.has(kind)&&(kind!=='image'||media.length>0)&&(kind!=='series'||!!view.type.timeSeries?.length);
  const binding=previous?.binding;
  openForm({title:previous?T.ov.editWidget:T.ov.addWidget,wide:true,label:T.c.save,
    vals:{kind:previous?.kind||'properties',title:previous?.title||'',w:previous?.w||'full',allProperties:!binding?.properties,properties:binding?.properties||[],property:binding?.property||media[0]?.name||'',relation:binding?.relation?relationKey(binding):''},
    fields:v=>[{key:'kind',label:t.type,type:'select',disabled:!!previous,options:KINDS.map(kind=>[kind,T.ov.kinds[kind]+(available(kind)?'':' · '+t.unsupported),!available(kind)])},{key:'title',label:t.title},{key:'w',label:t.width,type:'select',options:[['full',T.ov.widthFull],['half',T.ov.widthHalf]]},
      ...(v.kind==='properties'?[{key:'allProperties',label:'',text:t.allFields,type:'check'},...(!v.allProperties?[{key:'properties',label:t.fields,type:'multiselect',options:view.type.properties.map(p=>[p.name,p.displayName||p.name])}]:[])]:[]),
      ...(v.kind==='image'?[{key:'property',label:t.property,type:'select',req:true,options:media.map(p=>[p.name,p.displayName||p.name])}]:[]),
      ...(v.kind==='links'?[{key:'relation',label:t.relation,type:'select',options:[['',t.allLinks],...relations.map(r=>[relationKey(r.binding),r.label])]}]:[])],
    run(v){
      if(objectView()!==view||!view.draft)return t.noAccess;if(!available(v.kind))return t.unsupported;
      if(v.title.trim().length>256)return t.nameLimit;
      let nextBinding;
      if(v.kind==='properties'&&!v.allProperties)nextBinding={properties:v.properties};
      if(v.kind==='image'){if(!media.some(p=>p.name===v.property))return t.unavailable;nextBinding={property:v.property};}
      if(v.kind==='links'&&v.relation){const relation=relations.find(r=>relationKey(r.binding)===v.relation);if(!relation)return t.unavailable;nextBinding=relation.binding;}
      const widget={id:previous?.id||newId('w'),kind:v.kind,title:v.title.trim(),w:v.w,...(nextBinding?{binding:nextBinding}:{})};
      changeViewDraft(type.id,next=>{if(previous){const found=findWidget(next,previous.id);found.list[found.i]=widget;}else next.tabs.find(row=>row.id===tab.id).widgets.push(widget);});
    },
  });
}
function commentDialog(operation,el){
  const view=selected(),thread=view?.comments.items.find(row=>row.id===el.dataset.thread),comment=thread?.comments.find(row=>row.id===el.dataset.comment);
  if(!view||!thread)return;
  openForm({title:operation==='edit'?t.edit:t.reply,vals:{text:comment?.text||''},fields:[{key:'text',label:t.comments,type:'textarea',req:true}],label:T.c.save,
    async run(v){if(objectView()!==view)return t.noAccess;const error=await changeObjectComment({operation,thread:thread.id,comment:comment?.id,text:v.text});render();return error;}});
}
export const OVRA={
  ...MEDIA_ACTIONS,
  dxOvEdit(){const view=selected();if(!view)return OVA.dxOvEdit();if(view.saving)return;if(view.draft){discardViewDraft();state().edit=false;}else{if(!startViewDraft()){toast(t.readonly,true);return;}state().edit=true;}DX.ui.menu=null;render();},
  dxOvTabAdd(){const view=selected();if(!view)return OVA.dxOvTabAdd();if(!view.draft||view.saving)return;if(view.draft.tabs.length>=12){toast(t.tabLimit,true);return;}openForm({title:T.ov.addTab,vals:{name:''},fields:[{key:'name',label:T.ex.nameL,req:true}],label:T.c.add,run(v){if(objectView()!==view)return t.noAccess;const name=v.name.trim();if(!name||name.length>128)return t.nameLimit;const id=newId('t');changeViewDraft(view.type.id,layout=>layout.tabs.push({id,name,widgets:[]}));DX.objTab=id;}});},
  dxOvTabRename(el){const view=selected();if(!view)return OVA.dxOvTabRename(el);const tab=view.draft?.tabs.find(row=>row.id===el.dataset.id);if(!tab)return;openForm({title:T.ov.renameTab,vals:{name:tab.name},fields:[{key:'name',label:T.ex.nameL,req:true}],label:T.c.save,run(v){if(objectView()!==view)return t.noAccess;const name=v.name.trim();if(!name||name.length>128)return t.nameLimit;changeViewDraft(view.type.id,layout=>{layout.tabs.find(row=>row.id===tab.id).name=name;});}});},
  async ovPublish(){const view=selected();if(!view?.draft)return;const pending=publishViewDraft();render();if(await pending){state().edit=false;toast(t.saved);}render();},
  ovCancel(){discardViewDraft();state().edit=false;render();},
  // DAT-248 (OBJ-01): The default view comes from the server (standard), the same as the type shows before any publication.
  dxOvReset(){const view=selected();if(!view)return OVA.dxOvReset();if(!view.draft||view.saving)return;openConfirm({title:t.reset,text:t.resetHint,label:t.reset,danger:false,run(){if(objectView()!==view||!view.draft)return t.noAccess;const standard=standardViewLayout();if(!standard)return t.failed;changeViewDraft(view.type.id,layout=>{layout.tabs=standard.tabs;});DX.objTab=null;}});},
  // DAT-248 (OBJ-02): moving and removing tabs only change the draft; others see the change after "Save & publish". The last tab does not exit (view is 1 to 12).
  dxOvTabMove(el){const view=selected();if(!view)return OVA.dxOvTabMove(el);if(!view.draft||view.saving)return;changeViewDraft(view.type.id,layout=>{const i=layout.tabs.findIndex(row=>row.id===el.dataset.id),j=i+Number(el.dataset.dir);if(i<0||j<0||j>=layout.tabs.length)return;[layout.tabs[i],layout.tabs[j]]=[layout.tabs[j],layout.tabs[i]];});render();},
  dxOvTabDel(el){const view=selected();if(!view)return OVA.dxOvTabDel(el);const tab=view.draft?.tabs.find(row=>row.id===el.dataset.id);if(!tab||view.saving||view.draft.tabs.length<2)return;
    openConfirm({title:T.ov.removeTab,text:T.ov.removeTabText(tab.name,tab.widgets.length),label:T.c.remove,run(){if(objectView()!==view||!view.draft)return t.noAccess;if(view.draft.tabs.length<2)return t.invalidLayout;changeViewDraft(view.type.id,layout=>{layout.tabs=layout.tabs.filter(row=>row.id!==tab.id);});if(DX.objTab===tab.id)DX.objTab=null;}});},
  // DAT-248 (OBJ-03): Climb, descend and remove widget from the tab, also only in draft.
  dxOvWMove(el){const view=selected();if(!view)return OVA.dxOvWMove(el);if(!view.draft||view.saving)return;changeViewDraft(view.type.id,layout=>{const found=findWidget(layout,el.dataset.w);if(!found)return;const j=found.i+Number(el.dataset.dir);if(j<0||j>=found.list.length)return;[found.list[found.i],found.list[j]]=[found.list[j],found.list[found.i]];});render();},
  dxOvWDel(el){const view=selected();if(!view)return OVA.dxOvWDel(el);const found=view.draft&&findWidget(view.draft,el.dataset.w);if(!found||view.saving)return;
    openConfirm({title:T.ov.removeWidget,text:T.ov.removeWidgetText(widgetTitle(found.w,{x:typeById(view.type.id),rec:null,isOrder:false})),label:T.c.remove,run(){if(objectView()!==view||!view.draft)return t.noAccess;changeViewDraft(view.type.id,layout=>{const hit=findWidget(layout,found.w.id);if(hit)hit.list.splice(hit.i,1);});}});},
  // DAT-248 (OBJ-04): Collecting and opening the widget is screen status (by type and widget), as in Foundry; it does not record anything.
  dxOvWCollapse(el){const type=S.ui.params?.t,key=collapseKey(type,el.dataset.w),c=state().collapsed||={};c[key]=!c[key];render();},
  // DAT-248 (OBJ-05): Object favorite on the server; the star changes only after the answer.
  async dxObjFav(el){const view=selected();if(!view)return OVA.dxObjFav(el);const id=view.record.id,on=!isObjectFavorite(id);const pending=setObjectFavorite(id,on);render();try{if(await pending)toast(on?T.ov.favAdded:T.ov.favRemoved);}catch(e){toast(describe(e),true);}render();},
  // DAT-248 (OBJ-06): "Add to list..." puts the object in a saved list of the same type (Object Explorer lists on the server), or creates a new
  // list with it only. Only lists that the person can edit appear; the server response replaces the list on screen and revision conflict rereads the lists.
  async dxOvAddToList(){const view=selected();if(!view)return OVA.dxOvAddToList();DX.ui.menu=null;
    if(realState.explorationsStatus!=='ready'){await reloadExplorations();if(realState.explorationsStatus!=='ready'||objectView()!==view)return;}
    const typeId=view.type.id,oid=view.record.id,lists=realState.explorations.filter(e=>e.kind==='list'&&e.typeId===typeId&&e.access!=='view');
    const failure=e=>{if(e?.status===409||e?.status===404)void reloadExplorations();return e?.status===409?tr('explorer.changedReload'):describe(e);};
    openForm({title:T.ov.addToListT,vals:{list:lists[0]?.id||'__new',name:''},fields:v=>[{key:'list',label:T.ov.listL,type:'select',options:[...lists.map(e=>[e.id,e.name]),['__new',T.ov.newList]]},...(v.list==='__new'?[{key:'name',label:T.ex.nameL,req:true}]:[])],label:T.c.add,async run(v){
      if(objectView()!==view)return t.noAccess;
      if(v.list==='__new'){let body;try{body=explorationBody({kind:'list',name:v.name,typeId,state:{},objectIds:[oid]});}catch(e){return e.message;}
        try{const saved=await explorationsApi.create(body);upsertRealExploration(saved);toast(T.ov.listCreated(saved.name));}catch(e){return failure(e);}return;}
      const list=realState.explorations.find(e=>e.id===v.list);if(!list){void reloadExplorations();return tr('explorer.changedReload');}
      if(list.objectIds.includes(oid)){toast(T.ov.alreadyInList);return;}
      if(list.objectIds.length>=MAX_SET)return tr('explorer.setTooLarge',{count:MAX_SET});
      let body;try{body=changedBody(list,{objectIds:[...list.objectIds,oid]});}catch(e){return e.message;}
      try{upsertRealExploration(await explorationsApi.update(list.id,body,list.revision));toast(T.ov.addedToList(list.name));}catch(e){return failure(e);}
    }});
  },
  dxOvWAdd(){return selected()?widgetDialog():OVA.dxOvWAdd();},
  dxOvWEdit(el){const view=selected();if(!view)return OVA.dxOvWEdit(el);const widget=findWidget(layoutFor(view.type.id),el.dataset.w)?.w;if(widget)widgetDialog(widget);},
  ovCommentsOpen(){if(!selected())return;openInfo({title:t.comments,wide:true,body:objectComments});return refresh(()=>loadObjectComments());},
  // . → View history: Object editions made by Actions, from the server execution record.
  dxOvHistory(){if(!selected())return OVA.dxOvHistory();setUrlParams('object',{history:'1'});openInfo({title:T.ov.historyTitle,wide:true,body:objectHistory,param:'history'});return refresh(()=>loadObjectHistory());},
  ovHistoryMore:()=>refresh(()=>loadObjectHistory({more:true})),
  ovCommentsRefresh:()=>refresh(()=>loadObjectComments()),ovCommentsMore:()=>refresh(()=>loadObjectComments({more:true})),
  ovCommentsFilter:el=>refresh(()=>loadObjectComments({filter:el.dataset.value})),
  ovCommentReply:el=>commentDialog('reply',el),ovCommentEdit:el=>commentDialog('edit',el),
  async ovCommentResolve(el){const view=selected();if(!view)return;const pending=changeObjectComment({operation:el.dataset.state==='resolved'?'reopen':'resolve',thread:el.dataset.thread});render();const error=await pending;if(error)toast(error,true);render();},
  ovCommentDelete(el){const view=selected();if(!view)return;openConfirm({title:t.remove,text:t.deleteHint,label:t.remove,async run(){if(objectView()!==view)return t.noAccess;return changeObjectComment({operation:'delete',thread:el.dataset.thread,comment:el.dataset.comment});}});},
  ovLinksMore:()=>refresh(()=>loadObjectLinks({more:true})),ovImageLoad:el=>refresh(()=>loadObjectImage(el.dataset.property)),
  async ovConfigureType(el){const id=S.ui.params?.t,panel=el?.dataset?.view==='panel';if(!id)return;try{const page=await ontologyApi.objects({type:id,limit:1});if(S.ui.route!=='ontology'||S.ui.params?.t!==id)return;if(!page.items.length){toast(t.noObjects,true);return;}location.hash=`#/object/${encodeURIComponent(id)}/${encodeURIComponent(page.items[0].id)}?edit=1${panel?'&view=panel':''}`;}catch{toast(t.noAccess,true);}},
};
export const OVRI={...MEDIA_INPUTS,ovCommentDraft(el){const view=selected();if(view)view.comments.text=el.value;}};
export const OVRS={...MEDIA_SUBMITS,async ovCommentPost(form){const view=selected();if(!view)return;const text=String(new FormData(form).get('text')||'');const pending=changeObjectComment({text});render();const error=await pending;if(error)toast(error,true);render();}};
