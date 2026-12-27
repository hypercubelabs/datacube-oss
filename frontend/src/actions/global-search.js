import {phrase} from '../core/i18n.js';
import {loadSemantic,cancelSemantic} from './semantic-search.js';
import {S} from '../core/store.js';
import {searchState,searchUi} from '../core/search-state.js';
import {csv} from '../services/search-filters.js';
import {toast} from '../ui/toast.js';
import {searchApi,resolveDataset} from '../services/search-api.js';
import {permissionsApi} from '../services/permissions-api.js';
import {userPreferences} from '../core/theme.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {homeInlineBody} from '../components/home-search-view.js';
let homeRead,homeTyping,popupRead,pageRead,suppressFocus=false,keyboardFocus=false,typing;

function position(){const rect=document.querySelector('.global-search-trigger')?.getBoundingClientRect(),width=rect?.width||Math.min(560,innerWidth-24);searchState().position={left:rect?.width?rect.left:(innerWidth-width)/2,width};}
async function loadPopup(){
 const u=searchState();popupRead?.abort();const controller=popupRead=new AbortController();Object.assign(u,{status:'loading',items:[],error:null,index:-1});renderOverlay();
 try{const items=await searchApi.list({query:u.query,type:u.type,mine:u.mine,recent:!u.query.trim(),mode:'prefix',limit:8,signal:controller.signal});if(controller!==popupRead||S.ui.overlay?.type!=='search')return;Object.assign(u,{items,status:'success'});}
 catch(error){if(controller.signal.aborted||controller!==popupRead)return;Object.assign(u,{items:[],status:'error',error:error.message});}
 if(S.ui.overlay?.type==='search'&&controller===popupRead)renderOverlay();
}
export function closeGlobalSearch({restoreFocus=true}={}){popupRead?.abort();popupRead=null;const opener=closeOverlay();renderOverlay();const trigger=document.querySelector('#global-search-trigger-input');if(trigger)trigger.value=searchState().query;if(restoreFocus){suppressFocus=true;focus(opener||'#global-search-trigger-input');suppressFocus=false;}}
export function cancelSearch(){cancelSemantic();popupRead?.abort();pageRead?.abort();popupRead=pageRead=null;}
export async function loadSearch({more=false}={}){
 if(S.ui.params.mode==='semantic')return loadSemantic();
 pageRead?.abort();const controller=pageRead=new AbortController(),p=searchState().page,keep=more?p.items:[],cursor=more?p.nextCursor:'';
 if(!more)Object.assign(p,{query:S.ui.params.q||'',type:S.ui.params.type||'',mine:S.ui.params.mine==='true',certification:['certified','deprecated'].includes(S.ui.params.certification)?S.ui.params.certification:'',owner:S.ui.params.owner||'',after:S.ui.params.after||'',before:S.ui.params.before||'',sort:S.ui.params.sort==='title'?'title':'relevance'});
 if(!S.ui.searchPeople&&!more)permissionsApi.principals('').then(result=>{S.ui.searchPeople=result.items.filter(item=>item.kind==='human');if(S.ui.route==='search')render();}).catch(()=>{S.ui.searchPeople=[];});
 Object.assign(p,{status:more?'success':'loading',more,items:keep,error:null});if(!more)p.nextCursor=null;render();
 try{const result=await searchApi.page({query:p.query,type:p.type,mine:p.mine,certification:p.certification,owner:p.owner,after:p.after,before:p.before,sort:p.sort,mode:'fulltext',limit:30,cursor,signal:controller.signal});if(pageRead!==controller||S.ui.route!=='search')return;Object.assign(p,{items:keep.concat(result.items),nextCursor:result.nextCursor,status:'success',more:false});}
 catch(error){if(controller.signal.aborted||pageRead!==controller)return;Object.assign(p,{items:more?keep:[],status:more?'success':'error',more:false,error:error.message});}
 if(pageRead===controller&&S.ui.route==='search')render();
}
function fullHref(state=searchState()){const params=new URLSearchParams({q:state.query});if(state.type)params.set('type',state.type);if(state.mine)params.set('mine','true');if(state.certification)params.set('certification',state.certification);if(state.owner)params.set('owner',state.owner);if(state.after)params.set('after',state.after);if(state.before)params.set('before',state.before);if(state.sort==='title')params.set('sort','title');return '#/search?'+params;}
// Search inside the Home card (Search mode): same global search service, self state, without re-render of the page.
const homeInline=()=>S.ui.homeInline||={type:'',mine:false,status:'idle',items:[],error:null,query:''};
function paintHome(){const q=String(S.ui.homeQuery||''),box=document.querySelector('#home-inline'),clear=document.querySelector('#home-clear');if(clear)clear.hidden=!q;if(!box)return;box.hidden=!q.trim()||!!S.ui.homeInlineClosed;const body=box.querySelector('.global-search-body');if(body)body.innerHTML=q.trim()?homeInlineBody(homeInline(),q):'';}
async function loadHomeSearch(){const h=homeInline(),query=String(S.ui.homeQuery||'');homeRead?.abort();if(!query.trim()){Object.assign(h,{status:'idle',items:[]});paintHome();return;}const controller=homeRead=new AbortController();Object.assign(h,{status:'loading',items:[],error:null,query});paintHome();try{const items=await searchApi.list({query,type:h.type,mine:h.mine,recent:false,mode:'prefix',limit:8,signal:controller.signal});if(controller!==homeRead)return;Object.assign(h,{items,status:'success'});}catch(error){if(controller.signal.aborted||controller!==homeRead)return;Object.assign(h,{items:[],status:'error',error:error.message});}paintHome();}
// Entering the Home (reload or coming back): empty field and closed list, never the text of the last visit.
export function resetHomeSearch(){homeRead?.abort();clearTimeout(homeTyping);S.ui.homeQuery='';S.ui.homeInlineClosed=true;Object.assign(homeInline(),{status:'idle',items:[],error:null,query:''});}
export function closeHomeInline(){if(S.ui.homeInlineClosed)return;S.ui.homeInlineClosed=true;paintHome();}
export function openHomeInline(){if(!S.ui.homeInlineClosed)return;S.ui.homeInlineClosed=false;if(String(S.ui.homeQuery||'').trim())loadHomeSearch();}
export function homeInlineInput(){S.ui.homeInlineClosed=false;clearTimeout(homeTyping);const q=String(S.ui.homeQuery||'');if(!q.trim()){homeRead?.abort();paintHome();return;}const box=document.querySelector('#home-inline');if(box&&box.hidden){Object.assign(homeInline(),{status:'loading',items:[]});}paintHome();homeTyping=setTimeout(loadHomeSearch,150);}
export function openHomeSearchFull(newTab=false){const q=String(S.ui.homeQuery||'').trim(),h=homeInline(),params=new URLSearchParams({q});if(h.type)params.set('type',h.type);if(h.mine)params.set('mine','true');const href='#/search?'+params;if(newTab){window.open(href,'_blank','noopener');return;}location.hash=href;}
export const G={
 homeSearchType(el){const h=homeInline();h.type=h.type===el.dataset.value?'':el.dataset.value;return loadHomeSearch();},
 homeSearchMine(){const h=homeInline();h.mine=!h.mine;return loadHomeSearch();},
 homeSearchClear(){S.ui.homeQuery='';const field=document.querySelector('#home-query');if(field)field.value='';homeRead?.abort();paintHome();focus('#home-query');},
 homeSearchFull(el){openHomeSearchFull(el?.dataset?.newTab==='true');},
 globalSearch(el){if(S.ui.overlay?.type==='search'){focus('#global-search-input');return;}position();const control=document.querySelector(innerWidth<768?'.global-search-compact':'#global-search-trigger-input'),opener=control||el;openOverlay('search',opener);renderOverlay();focus('#global-search-input');return loadPopup();},
 searchClear(){searchState().query='';const trigger=document.querySelector('#global-search-trigger-input');if(trigger)trigger.value='';if(S.ui.overlay?.type!=='search')return G.globalSearch(trigger);focus('#global-search-input');return loadPopup();},
 searchType(el){const u=searchState();u.type=u.type===el.dataset.value?'':el.dataset.value;return loadPopup();},
 searchMine(){searchState().mine=!searchState().mine;return loadPopup();},
 searchRetry(){return loadPopup();},
 searchFull(el,event){const href=fullHref();if(event?.ctrlKey||event?.metaKey||el?.dataset.newTab==='true'){window.open(href,'_blank','noopener');return;}closeGlobalSearch({restoreFocus:false});location.hash=href;},
 searchOpen(el,event){
  const item=[...searchState().items,...searchState().page.items,...(S.ui.homeInline?.items||[])].find(value=>value.id===el.dataset.id);
  if(!item||event&&(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button>0))return;
  event?.preventDefault();
  if(S.ui.overlay?.type==='search')closeGlobalSearch({restoreFocus:false});
  if(item.resolve)return resolveDataset(item.resolve).then(href=>{location.hash=href;}).catch(error=>toast(error.message,true));
  location.hash=item.href;
 },
 searchPageType(el){const p=searchState().page,list=csv(p.type),value=el.dataset.value;p.type=(list.includes(value)?list.filter(t=>t!==value):[...list,value]).join(',');closeMenu();location.hash=fullHref(p);},
 searchPageMine(){const p=searchState().page;p.mine=!p.mine;p.owner='';location.hash=fullHref(p);},
 // Status: Certified and Deprecated filter by the certification seal (GET /v1/search?certification=); the server accepts one of the two at a time.
 searchPageCertified(){const p=searchState().page;p.certification=p.certification==='certified'?'':'certified';location.hash=fullHref(p);},
 searchPageDeprecated(){const p=searchState().page;p.certification=p.certification==='deprecated'?'':'deprecated';location.hash=fullHref(p);},
 searchPageOwner(el){const p=searchState().page;p.owner=p.owner===el.dataset.value?'':el.dataset.value;p.mine=false;location.hash=fullHref(p);},
 searchPageSort(){const p=searchState().page;p.sort=p.sort==='title'?'relevance':'title';location.hash=fullHref(p);},
 searchPageLoadMore(){return loadSearch({more:true});},
 searchPageClear(){const p=searchState().page;p.query='';location.hash=fullHref(p);},
 searchPageRetry(){return loadSearch();},
 searchPagePanel(){const u=searchUi();u.panel=!u.panel;render();},
 searchPageSection(el){const u=searchUi(),key=el.dataset.value;u.closed={...u.closed,[key]:!u.closed[key]};render();},
 searchPageShowAll(){searchUi().allTypes=true;render();},
 searchPageScroll(){const row=document.querySelector('.sr-fscroll .sr-frow');row?.parentElement?.scrollBy?.({left:240});row?.scrollBy?.({left:240});},
 searchPageMenu(el){const kind=el.dataset.value,type='searchPage'+kind[0].toUpperCase()+kind.slice(1);if(S.ui.overlay?.type===type){closeMenu();render();return;}openOverlay(type,el);if(kind==='more')searchUi().moreQuery='';render();if(kind==='more')focus('#search-page-more');},
 searchPageScope(el){searchUi().scope=el.dataset.value;closeMenu();render();},
 searchPageMore(el){G.searchPageType(el);},
 searchPageView(el){searchUi().view=el.dataset.value;closeMenu();render();focus('.sr-view');},
 searchPageSelect(){toast(phrase('This filter has no values in Datacube.'),false,{placement:'side'});}
};
function closeMenu(){if(S.ui.overlay?.type?.startsWith('searchPage'))closeOverlay();}
export const GI={searchPageMoreQuery(el){searchUi().moreQuery=el.value;if(S.ui.overlay?.type==='searchPageMore')renderOverlay();},searchPageUsers(el){searchUi().userQuery=el.value;render();const input=document.querySelector('[data-in=searchPageUsers]');if(input){input.focus();input.setSelectionRange(el.value.length,el.value.length);}},searchPageDate(el){const p=searchState().page;p[el.dataset.field]=el.value;location.hash=fullHref(p);},workspaceFilter(el){const q=el.value.trim().toLowerCase(),show=!q||'workspace'.includes(q)||'local'.includes(q);const row=document.querySelector('.shell-ws-current');if(row)row.hidden=!show;},globalSearch(el){searchState().query=el.value;clearTimeout(typing);return new Promise(resolve=>{typing=setTimeout(()=>resolve(loadPopup()),150);});},searchPageQuery(el){searchState().page.query=el.value;}};
export const GS={searchPage(form){searchState().page.query=new FormData(form).get('q')||'';location.hash=fullHref(searchState().page);}};

// Mouse focus precedes click; open on click or Tab, without reopening on render's focus restore.
document.addEventListener('pointerdown',()=>{keyboardFocus=false;});
document.addEventListener('keydown',event=>{keyboardFocus=event.key==='Tab';});
document.addEventListener('focusin',event=>{if(!suppressFocus&&keyboardFocus&&event.target.id==='global-search-trigger-input'&&S.ui.overlay?.type!=='search'){keyboardFocus=false;G.globalSearch(event.target);}});
document.addEventListener('keydown',event=>{
 if(S.ui.overlay?.type!=='search')return;
 if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();closeGlobalSearch();return;}
 if(event.target.id!=='global-search-input')return;
 const u=searchState();
 if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();if(!u.items.length)return;u.index=event.key==='ArrowDown'?(u.index+1)%u.items.length:(u.index<0?u.items.length-1:(u.index-1+u.items.length)%u.items.length);renderOverlay();document.querySelector('#global-search-option-'+u.index)?.scrollIntoView({block:'nearest'});}
 if(event.key==='Enter'){event.preventDefault();if(event.ctrlKey||event.metaKey)return G.searchFull(null,event);const item=u.items[u.index];if(item)G.searchOpen({dataset:{id:item.id}},event);else G.searchFull();}
});
window.addEventListener('resize',()=>{if(S.ui.overlay?.type==='search'){position();renderOverlay();}});

window.addEventListener('local:state',()=>{if(S.ui.overlay?.type==='search')loadPopup();if(S.ui.route==='search')loadSearch();});

// The search shortcut comes from the user's preferences (default Ctrl+P).
export function shortcutMatches(spec,event){
 const parts=String(spec||'').split('+').map(part=>part.trim().toLowerCase()).filter(Boolean),key=parts.pop();if(!key)return false;
 const want={ctrl:parts.some(part=>['ctrl','control','mod'].includes(part)),meta:parts.some(part=>['cmd','command','meta'].includes(part)),alt:parts.some(part=>['alt','option'].includes(part)),shift:parts.includes('shift')};
 const pressed=event.key.length===1?event.key.toLowerCase():event.key.toLowerCase().replace('arrow','arrow');
 const named={enter:'enter',escape:'escape',space:' ',tab:'tab'}[key]??key;
 return pressed===named&&event.ctrlKey===want.ctrl&&event.altKey===want.alt&&event.shiftKey===want.shift&&(want.meta?event.metaKey:!event.metaKey||want.ctrl);
}
document.addEventListener('keydown',event=>{
 if(event.repeat||S.ui.overlay?.type==='search'||!document.querySelector('.topbar'))return;
 const spec=userPreferences()?.shortcuts?.search||'Ctrl+P';
 if(!shortcutMatches(spec,event))return;
 const trigger=document.querySelector('#global-search-trigger-input')||document.querySelector('.global-search-compact');
 event.preventDefault();G.globalSearch(trigger||event.target);
});

document.addEventListener('pointerdown',event=>{const box=document.querySelector('#home-inline');if(!box||box.hidden||event.target.closest?.('.search-card'))return;closeHomeInline();});
document.addEventListener('focusin',event=>{if(event.target.id==='home-query')openHomeInline();});
