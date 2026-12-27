import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {recents} from '../services/activity-api.js';
import {toast} from '../ui/toast.js';
import {recentsState} from '../core/recents-state.js';
let listRead;
const close=()=>{const opener=closeOverlay();render();focus(opener);};
export function cancelRecents(){listRead?.abort();listRead=null;}
export async function loadRecents({enter=false}={}){
 if(S.ui.route!=='recents')return;const u=recentsState();if(enter)Object.assign(u,{query:'',types:[],period:''});
 listRead?.abort();const controller=listRead=new AbortController();Object.assign(u,{status:'loading',items:[],error:null});render();
 try{const items=await recents.load({query:u.query,types:u.types,period:u.period,signal:controller.signal});if(listRead!==controller||S.ui.route!=='recents')return;Object.assign(u,{items,status:'success'});}
 catch(error){if(controller.signal.aborted||listRead!==controller)return;Object.assign(u,{items:[],status:'error',error:error.message});}
 if(S.ui.route==='recents'&&listRead===controller)render();
}
export const R={
 recentsMenu(el){if(S.ui.overlay?.type===el.dataset.menu){close();return;}openOverlay(el.dataset.menu,el);S.ui.overlay.id=el.dataset.id;render();focus('.recents-filter-menu [role="option"]');},
 recentsType(el){const top=el.closest('[data-pop-root]')?.scrollTop||0,u=recentsState(),type=el.dataset.value;u.types=u.types.includes(type)?u.types.filter(value=>value!==type):[...u.types,type];const read=loadRecents();const menu=document.querySelector('.recents-type-menu');if(menu){menu.scrollTop=top;focus('[data-a="recentsType"][data-value="'+CSS.escape(type)+'"]');}return read;},
 recentsPeriod(el){recentsState().period=el.dataset.value;close();return loadRecents();},
 recentsClearType(){recentsState().types=[];return loadRecents();},
 recentsClearPeriod(){recentsState().period='';return loadRecents();},
 recentsReset(){Object.assign(recentsState(),{types:[],period:''});close();return loadRecents();},
 recentsClearSearch(){recentsState().query='';focus('#recents-search');return loadRecents();},
 recentsRetry(){return loadRecents();},
 recentsSearchAll(){location.hash='#/search?'+new URLSearchParams({q:recentsState().query});},
 recentsOpen(el,event){if(el.tagName==='A'&&(event?.ctrlKey||event?.metaKey||event?.shiftKey||event?.altKey||event?.button>0))return;event?.preventDefault();const item=recentsState().items.find(row=>row.resource.id===el.dataset.id&&row.resource.kind===el.dataset.kind);if(!item){toast(phrase('Resource no longer available'),true);return;}close();location.hash=item.destination;}
};
export const RI={recentsSearch(el){recentsState().query=el.value;return loadRecents();}};
export const RS={};
document.addEventListener('keydown',event=>{
 if(S.ui.route!=='recents')return;
 const menu=event.target.closest('.recents-filter-menu');if(!menu||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;event.preventDefault();event.stopImmediatePropagation();const items=[...menu.querySelectorAll('[role="option"]')],index=items.indexOf(document.activeElement);items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
});
