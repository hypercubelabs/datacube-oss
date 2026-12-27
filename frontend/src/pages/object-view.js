import {markingBadges} from '../components/marking-badges.js';
// DAT-8/DAT-9: Object View (object record), full screen (#/object/<type>/<id>) and as a panel (used by Workshop).
// The page is built from a layout per object type (tabs with widgets) that can be customized and is saved in the workspace.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {objectMedia} from './object-media.js';
import {T} from '../core/foundry-strings.js';
import {DX} from '../data/dx-lumina.js';
import {typeById,findObj,objId,objTitle,isFav,commentsOf} from '../services/dx-data.js';
import {actionsFor,actionBlocked,asGroup} from '../services/dx-actions.js';
import {layoutFor,isCustom,kindsFor} from '../services/dx-layout.js';
import {dxi,statusBadge,tabs,empty,menuBtn,menuItem,menuLink,menuSep} from './dx-kit.js';
import {actionDialog} from './action-types.js';
import {explorationsMenu,listsMenu} from './dx-menus.js';
import {openInMenu} from './dx-lineage.js';
import {orderById,OV,kpis,props,historyList,linkedObjects,typeIcon,tabCount,widgetBox,body} from './object-widgets.js';
import {objectView} from '../services/object-view-state.js';
import {realState} from '../services/dx-real.js';
import {OBJECT_VIEW} from '../core/object-view-strings.js';
import {skeleton} from '../shell/skeletons.js';
import {objectFavorites,objectFavoriteBusy} from '../services/object-favorites.js';

export {orderById,historyList,linkedObjects};
const t=T.obj,k=T.ov;
/** Panel view (narrow column) used by Workshop. */
export function objectPanel(p,tab,act){
 return `<div class="dx-opanel"><div class="dx-opanel-h"><span class="dx-tile">${dxi('doc')}</span><div><strong>${p.id}</strong><small>${t.type}</small></div></div><div class="dx-btnrow"><button class="btn primary" data-a="dxActionOpen" data-id="${esc(p.id)}">${dxi('bolt')}${t.reschedule}</button><button class="btn" data-a="dxOrderCancel" data-id="${esc(p.id)}" ${p.status==='Cancelled'||p.status==='Delivered'?'disabled':''}>${t.cancelOrder}</button></div><nav class="dx-tabs mini">${[['overview',t.panelOverview],['props',t.panelProps],['hist',t.panelHistory]].map(([kk,l])=>`<button class="${tab===kk?'on':''}" data-a="${act}" data-value="${kk}">${l}</button>`).join('')}</nav>${tab==='hist'?historyList(p.id):tab==='props'?props(p):kpis(p)+`<div class="dx-box"><header><h3>${t.summary}</h3></header>${props(p).replace(/<dt>(Region|Priority)[\s\S]*?<\/dd>/g,'')}</div>`}<a class="dx-more" href="#/object/order/${encodeURIComponent(p.id)}">${t.openFull} ${dxi('next')}</a></div>`;
}
/** Widgets of a tab in a two-column grid (half-width boxes sit side by side). */
function widgetGrid(list,ctx,edit){
 if(!list.length)return `<p class="dx-mute dx-wempty">${k.emptyTab}</p>`;
 return `<div class="dx-wgrid">${list.map((w,i)=>widgetBox(w,ctx,{first:i===0,last:i===list.length-1},edit)).join('')}</div>`;
}
function actionsMenu(x){
 const acts=actionsFor(x.id),can=!acts.some(a=>actionBlocked(x,a));
 const items=acts.length?acts.map(a=>menuItem(a.name,'dxOvRun',`data-id="${esc(a.id)}"`,{sub:a.status==='Draft'?k.draftAction:a.rule,disabled:a.status==='Draft'||actionBlocked(x,a)})).join(''):`<span class="dx-mute pad">${k.noActions}</span>`;
 return menuBtn('ovactions',k.actionsMenu,`${items}${menuSep}${menuLink(k.manageActions,'#/actions')}${!can?`<span class="dx-mute pad">${esc(T.ex.blocked)}</span>`:''}`,{cls:'btn',icon:'bolt'});
}
function moreMenu(x,id){
 return menuBtn('ovmore',k.moreMenu,`${menuItem(k.copyLink,'dxOvCopyLink')}${menuItem(k.viewHistory,'dxOvHistory')}${menuLink(k.openExplorer(x.name),`#/explorer?t=${esc(x.id)}`)}${menuItem(k.addToList,'dxOvAddToList')}${menuItem(k.customize,'dxOvEdit','',{disabled:x.real&&!objectView(x.id)?.data?.canEdit})}${menuLink(t.openType,`#/ontology?view=type&t=${esc(x.id)}`)}`,{cls:'btn'});
}
function editBar(x,layout){
 if(x.real){const view=objectView(x.id);return `<div class="dx-banner info dx-editbar"><span>${view?.kind==='panel'?`${OBJECT_VIEW.panelView}: `:''}${OBJECT_VIEW.editing}</span><span class="grow"></span><button class="btn dx-sm" data-a="dxOvTabAdd" ${view?.saving?'disabled':''}>${k.addTab}</button><button class="btn dx-sm" data-a="dxOvWAdd" ${view?.saving?'disabled':''}>${k.addWidget}</button><button class="btn dx-sm" data-a="dxOvReset" ${view?.saving?'disabled':''}>${OBJECT_VIEW.reset}</button><button class="btn dx-sm" data-a="ovCancel" ${view?.saving?'disabled':''}>${OBJECT_VIEW.cancel}</button><button class="btn primary dx-sm" data-a="ovPublish" ${view?.saving?'disabled':''}>${OBJECT_VIEW.publish}</button></div>`;}
 return `<div class="dx-banner info dx-editbar">${dxi('edit')}<span>${esc(k.editing(x.name))}</span><span class="grow"></span><button class="btn dx-sm" data-a="dxOvTabAdd">${dxi('plus')}${k.addTab}</button><button class="btn dx-sm" data-a="dxOvWAdd">${dxi('plus')}${k.addWidget}</button>${isCustom(x.id)?`<button class="btn dx-sm" data-a="dxOvReset">${dxi('undo')}${k.reset}</button>`:''}<button class="btn primary dx-sm" data-a="dxOvEdit">${k.done}</button></div>`;
}
function tabBar(layout,cur,ctx,edit){
 const items=layout.tabs.map(tab=>[tab.id,tab.name,tabCount(tab,ctx)]);
 if(!edit)return tabs(items,cur.id,'dxObjTab');
 return `<nav class="dx-tabs dx-tabsedit" role="tablist" aria-label="${T.c.sections}">${layout.tabs.map((tab,i)=>`<span class="dx-tabedit ${tab.id===cur.id?'on':''}"><button role="tab" class="${tab.id===cur.id?'on':''}" aria-selected="${tab.id===cur.id}" data-a="dxObjTab" data-value="${esc(tab.id)}">${esc(tab.name)}</button><span class="dx-tabtools">${i?`<button class="icon-btn dx-ibtn" data-a="dxOvTabMove" data-id="${esc(tab.id)}" data-dir="-1" aria-label="${k.moveLeft}" title="${k.moveLeft}">${dxi('back')}</button>`:''}${i<layout.tabs.length-1?`<button class="icon-btn dx-ibtn" data-a="dxOvTabMove" data-id="${esc(tab.id)}" data-dir="1" aria-label="${k.moveRight}" title="${k.moveRight}">${dxi('next')}</button>`:''}<button class="icon-btn dx-ibtn" data-a="dxOvTabRename" data-id="${esc(tab.id)}" aria-label="${k.renameTab}" title="${k.renameTab}">${dxi('edit')}</button>${layout.tabs.length>1?`<button class="icon-btn dx-ibtn" data-a="dxOvTabDel" data-id="${esc(tab.id)}" aria-label="${k.removeTab}" title="${k.removeTab}">${dxi('trash')}</button>`:''}</span></span>`).join('')}</nav>`;
}
// DAT-248 (OBJ-05): real object star = server favorite (server id); it is turned off until the bookmark list arrives.
function favButton(x,rec,oid){
 const id=x.real?rec.__oid:oid,on=isFav(x.id,id),wait=x.real&&(!id||objectFavorites.status!=='ready'||objectFavoriteBusy(id));
 return `<button class="icon-btn" ${wait?'disabled':''} data-a="dxObjFav" data-type="${esc(x.id)}" data-id="${esc(id)}" aria-pressed="${on}" aria-label="${on?k.unfav:t.star}" title="${x.real&&objectFavorites.status==='error'?esc(objectFavorites.error):on?k.unfav:t.star}">${dxi('star')}</button>`;
}
export function pageObject(){
 const p=S.ui.params||{},id=decodeURIComponent(p.id||'');
 const x=typeById(p.t);
 if(!x)return `<div class="dx-page">${empty(T.ont.typeNotFound,T.ont.backToList,`<a class="btn" href="#/explorer">${t.backExplorer}</a>`)}</div>`;
 const isOrder=x.id==='order'&&!x.real,rec=isOrder?orderById(id):findObj(x.id,id);
 if(x.real){const view=objectView(x.id),error=realState.objects[x.id]?.error;if(error||view?.status==='error')return `<div class="dx-page"><p class="dx-banner bad" role="alert">${esc(error||view.error)}</p><button class="btn" data-a="otRetry">${OBJECT_VIEW.refresh}</button></div>`;if(!view||view.status==='loading'||view.record.id!==rec?.__oid)return `<div class="dx-page">${skeleton(OBJECT_VIEW.loading)}</div>`;}
 if(!rec)return `<div class="dx-page">${empty(t.notFound,isOrder?t.notFoundText:t.notFoundGeneric(x.name),`<a class="btn" href="#/explorer?t=${esc(x.id)}">${t.backExplorer}</a>`)}</div>`;
 const oid=isOrder?rec.id:objId(x,rec),title=isOrder?rec.id:objTitle(x,rec),ctx={x,rec,id:oid,isOrder};
 const layout=layoutFor(x.id),cur=layout.tabs.find(q=>q.id===DX.objTab)||layout.tabs[0],edit=!!OV().edit;
 const resched=isOrder&&actionsFor('order').find(a=>a.id==='reschedule');
 const sub=isOrder?`${t.type} · ${esc(rec.customer)} · ${esc(rec.supplier)}`:`${esc(x.name)} · ${esc(oid)}`;
 return `<div class="dx-objpage"><div class="dx-opentabs"><span class="on">${dxi(typeIcon(x.id))}${esc(title)}</span><a href="#/explorer?t=${esc(x.id)}">${dxi('plus')}${t.newExploration}</a><span class="grow"></span>${explorationsMenu(x.id,false)}${listsMenu(x.id,true)}</div>
 <div class="dx-pane"><div class="dx-type-head"><span class="dx-tile big">${dxi(typeIcon(x.id))}</span><div><h1>${esc(title)} ${markingBadges('object-type',x.id)}${favButton(x,rec,oid)} ${isOrder?statusBadge(rec.status):''}</h1><small>${sub}</small></div><div class="dx-head-a">${resched?`<button class="btn primary" data-a="dxOvRun" data-id="reschedule" ${!actionBlocked(x,resched)&&resched.status!=='Draft'?'':'disabled'}>${dxi('bolt')}${t.reschedule}</button>`:''}${x.real?`<button class="btn" data-a="ovCommentsOpen">${OBJECT_VIEW.comments}</button>`:''}${actionsMenu(x)}${openInMenu('object',x.id+'/'+oid,{cls:'btn'})}${moreMenu(x,oid)}</div></div>
 ${x.real&&objectView(x.id)?.error?`<p class="dx-banner bad" role="alert">${esc(objectView(x.id).error)}</p>`:''}${x.real?`<p class="dx-mute">${OBJECT_VIEW.version(objectView(x.id)?.data?.revision??0)}</p>`:''}${edit?editBar(x,layout):''}${tabBar(layout,cur,ctx,edit)}${widgetGrid(cur.widgets,ctx,edit)}${x.real&&!edit?objectMedia():''}</div></div>${actionDialog()}`;
}
