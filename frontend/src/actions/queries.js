import {friendlyError} from '../real/friendly.js';
import {S} from '../core/store.js';
import {queriesApi} from '../services/queries-api.js';
import {activityApi,favoriteKey} from '../services/activity-api.js';
import {toast} from '../ui/toast.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {esc,focus} from '../core/utils.js';
import {queryColumnLabels,defaultQueryColumns,querySorts} from '../pages/queries.js';
import {sinceDays,parseTags,putTags} from '../services/list-meta.js';
import {tagsDialog} from '../components/tags-dialog.js';
import {workspaceApi} from '../services/workspace-api.js';
import {phrase, t} from '../core/i18n.js';

let request,searchTimer;
// Query link: the editor's unique address (#/editor?id=).
export const queryLink=id=>location.origin+location.pathname+'#/editor?id='+encodeURIComponent(id);
const describe=error=>friendlyError(error);
export const queriesState=()=>S.ui.queries||={status:'idle',items:[],error:null,page:1,cursors:[undefined],nextCursor:null,view:'list',columns:[...defaultQueryColumns]};
export function cancelQueries(){request?.abort();request=null;}
export async function loadQueries({enter=false}={}){
 request?.abort();const controller=request=new AbortController(),u=queriesState(),current=()=>S.ui.route==='queries'&&request===controller;
 if(enter)Object.assign(u,{page:1,cursors:[undefined]});
 u.status='loading';u.error=null;render();
 try{const page=await queriesApi.list(u.cursors[u.page-1],25,controller.signal,{owner:u.mine?'me':undefined,tag:u.tag,modifiedSince:u.days?sinceDays(u.days):undefined,sort:u.sort||'relevance',q:u.q,favorite:u.favoriteOnly,shared:u.shared,parentId:u.parentId});if(!current())return;let favorites=new Set();try{favorites=await activityApi.favoriteKeys(controller.signal);}catch{/* the list still works without star state */}if(!current())return;Object.assign(u,{items:page.items.map(item=>({...item,favorite:item.favorite||favorites.has(favoriteKey('query',item.id))})),nextCursor:page.nextCursor,status:'ready'});}
 catch(error){if(controller.signal.aborted||!current())return;Object.assign(u,{items:[],nextCursor:null,status:'error',error:describe(error)});}
 if(current())render();
}
export function closeQueriesOverlay(options={}){const opener=closeOverlay();renderOverlay();if(options.restoreFocus!==false)focus(opener);}
const menu=content=>`<div class="popover queries-popover" role="menu" data-pop-root tabindex="-1">${content}</div>`;
const choice=(label,action,value,checked)=>`<button class="menu-item" role="menuitemcheckbox" aria-checked="${checked}" data-a="${action}" data-value="${esc(value)}"><span class="queries-menu-check" aria-hidden="true">${checked?'✓':''}</span>${esc(label)}</button>`;
export function queriesOverlay(o){
 const u=queriesState();
 if(o.type==='queriesView')return menu([['list',phrase('List')],['detail',phrase('Detail')]].map(([value,label])=>choice(label,'queriesView',value,u.view===value)).join(''));
 if(o.type==='queriesColumns')return menu(Object.entries(queryColumnLabels).map(([value,label])=>choice(label,'queriesColumn',value,u.columns.includes(value))).join(''));
 if(o.type==='queriesSort')return menu(querySorts.map(([value,label])=>choice(label,'queriesSort',value,(u.sort||'relevance')===value)).join(''));
 if(o.type==='queriesTags'){const item=u.items.find(row=>row.id===o.id);return item?tagsDialog({title:phrase('Edit query tags'),name:item.name,tags:item.tags,submit:'queriesTagsSave',close:'queriesClose',o}):'';}
 if(o.type==='queriesRow')return menu(`<button class="menu-item" role="menuitem" data-a="queriesOpen" data-id="${esc(o.id)}">${phrase`Open`}</button><button class="menu-item" role="menuitem" data-a="queriesRenameOpen" data-id="${esc(o.id)}">${esc(t('queries.rename'))}</button><button class="menu-item" role="menuitem" data-a="queriesTagsOpen" data-id="${esc(o.id)}">${phrase`Edit query tags`}</button><button class="menu-item" role="menuitem" data-a="ishareOpenItem" data-kind="query" data-id="${esc(o.id)}" data-name="${esc(u.items.find(r=>r.id===o.id)?.name||o.id)}" data-link="#/editor?id=${encodeURIComponent(o.id)}">${phrase`Share`}</button><button class="menu-item" role="menuitem" data-a="queriesCopyLink" data-id="${esc(o.id)}">${esc(t('queries.copyLink'))}</button><button class="menu-item" role="menuitem" data-a="queriesTrashOpen" data-id="${esc(o.id)}">${phrase`Move to trash`}</button>`);
 if(o.type==='queriesRename'){const item=u.items.find(row=>row.id===o.id);return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="queries-rename-title"><header><h2 id="queries-rename-title">${esc(t('queries.rename'))}</h2><button class="icon-btn" data-a="queriesClose" aria-label="${esc(t('queries.close'))}">×</button></header><form data-submit="queriesRenameSave"><label class="form-field">${esc(t('queries.name'))}<input name="name" value="${esc(o.draft??item?.name??'')}" maxlength="128" required autocomplete="off" data-focus="queries-rename-name"></label>${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="queriesClose">${esc(t('queries.cancel'))}</button><button class="btn primary" type="submit" ${o.saving?'disabled':''}>${esc(t(o.saving?'queries.saving':'queries.save'))}</button></footer></form></section></div>`;}
 if(o.type==='queriesTrash'){const item=u.items.find(row=>row.id===o.id);return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="queries-trash-title"><header><h2 id="queries-trash-title">${phrase`Move to trash`}</h2><button class="icon-btn" data-a="queriesClose" aria-label="${phrase`Close`}">×</button></header><form data-submit="queriesTrashConfirm"><p>${phrase`Move the query ${esc(item?.name||o.id)} to Trash? You can restore it from Trash in Workspace.`}</p>${o.error?`<p role="alert" class="form-error">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="queriesClose">${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving?'disabled':''}>${o.saving?phrase('Working…'):phrase('Move to trash')}</button></footer></form></section></div>`;}
 return '';
}
const reload=()=>loadQueries();
const refilter=()=>{const u=queriesState();Object.assign(u,{page:1,cursors:[undefined]});return loadQueries();};
export const Q={
 queriesClose:closeQueriesOverlay,
 queriesRetry(){return loadQueries();},
 async queriesFavorite(el){const u=queriesState(),item=u.items.find(row=>row.id===el.dataset.id);if(!item)return;const on=!item.favorite;try{await activityApi.setFavorite('query',item.id,on);item.favorite=on;}catch(error){toast(error.message,true);}render();},
 queriesMine(){const u=queriesState();u.mine=!u.mine;return refilter();},
 queriesWeek(){const u=queriesState();u.days=u.days===7?null:7;return refilter();},
 queriesTagFilter(el){const u=queriesState();u.tag=el.dataset.value&&el.dataset.value!==u.tag?el.dataset.value:'';return refilter();},
 queriesSortMenu(el){openOverlay('queriesSort',el);renderOverlay();},
 queriesSort(el){const u=queriesState();if(!querySorts.some(([k])=>k===el.dataset.value))return;u.sort=el.dataset.value;closeOverlay();return refilter();},
 // Rename and Copy link of the line (as in reference): the name is the file of Workspace (PATCH /v1/assets/{id}); the link opens the query in the editor.
 queriesRenameOpen(el){const id=el.dataset.id;closeOverlay();openOverlay('queriesRename',el);Object.assign(S.ui.overlay,{id,error:null,saving:false,draft:null});renderOverlay();focus('[data-focus="queries-rename-name"]');document.querySelector('[data-focus="queries-rename-name"]')?.select?.();},
 async queriesCopyLink(el){closeQueriesOverlay();try{await navigator.clipboard.writeText(queryLink(el.dataset.id));toast(t('queries.linkCopied'));}catch{toast(t('queries.linkNotCopied'),true);}},
 queriesTagsOpen(el){const id=el.dataset.id;closeOverlay();openOverlay('queriesTags',el);Object.assign(S.ui.overlay,{id,error:null,saving:false,draft:null});renderOverlay();},
 queriesFavoriteOnly(){const u=queriesState();u.favoriteOnly=!u.favoriteOnly;return refilter();},
 // Search and panel "Show all filters" (Location, Status, Last Modified): each change returns to the first page filtered by the server.
 queriesClearSearch(){const u=queriesState();clearTimeout(searchTimer);u.q='';focus('[data-focus="queries-search"]');return refilter();},
 queriesFilters(){const u=queriesState();u.filtersOpen=!u.filtersOpen;render();focus('[data-focus="queries-filters"]');},
 queriesFilterSection(el){const u=queriesState(),id=el.dataset.value;u.sections={...u.sections,[id]:u.sections?.[id]===false};render();},
 async queriesLocationPick(el){const u=queriesState();try{const {openFolderPick,workspaceState}=await import('./workspace.js');await openFolderPick(el,{title:t('queries.selectLocation'),confirmLabel:t('queries.select'),toLabel:t('queries.locationLabel'),start:u.parentId||null,onPick:id=>{const row=workspaceState().rows.get(id);Object.assign(u,{parentId:id,parentName:row?.path||row?.name||id});closeQueriesOverlay({restoreFocus:false});void refilter();}});}catch(error){toast(error.message,true);}},
 queriesLocationClear(){const u=queriesState();Object.assign(u,{parentId:null,parentName:''});return refilter();},
 queriesClearFilters(){const u=queriesState();Object.assign(u,{parentId:null,parentName:'',favoriteOnly:false,shared:false,days:null});return refilter();},
 queriesOpen(el,event){event?.preventDefault();closeOverlay();location.hash='#/editor?id='+encodeURIComponent(el.dataset.id);},
 queriesCreate(){location.hash='#/sql-editor?new=1';},
 queriesChipsNext(el){const row=el.parentElement?.querySelector('.queries-chips');if(!row)return;const next=Math.min(row.scrollLeft+160,row.scrollWidth-row.clientWidth);row.scrollTo({left:next});},
 queriesViewMenu(el){openOverlay('queriesView',el);renderOverlay();},
 queriesColumns(el){openOverlay('queriesColumns',el);renderOverlay();},
 queriesTrashOpen(el){const id=el.dataset.id;closeOverlay();openOverlay('queriesTrash',el);Object.assign(S.ui.overlay,{id,error:null,saving:false});renderOverlay();},
 queriesRowMenu(el){openOverlay('queriesRow',el);S.ui.overlay.id=el.dataset.id;renderOverlay();},
 queriesView(el){const u=queriesState();if(!['list','detail'].includes(el.dataset.value))return;u.view=el.dataset.value;closeOverlay();render();},
 queriesColumn(el){const u=queriesState(),key=el.dataset.value;if(!Object.hasOwn(queryColumnLabels,key))return;u.columns=u.columns.includes(key)?u.columns.filter(x=>x!==key):Object.keys(queryColumnLabels).filter(x=>u.columns.includes(x)||x===key);const opener=S.ui.overlay?.opener;closeOverlay();render();focus(opener);},
 queriesPage(el){const u=queriesState(),page=Number(el.dataset.value);if(page<1||page===u.page)return;if(page>u.page){if(!u.nextCursor)return;u.cursors[page-1]=u.nextCursor;}u.page=page;return reload();},
};
export const QI={
 queriesSearch(el){const u=queriesState();u.q=el.value;clearTimeout(searchTimer);searchTimer=setTimeout(()=>{if(S.ui.route==='queries')void refilter();},250);},
 queriesStatus(el){const u=queriesState();if(el.dataset.value==='favorite')u.favoriteOnly=el.checked;else if(el.dataset.value==='shared')u.shared=el.checked;else return;return refilter();},
 queriesDays(el){const u=queriesState(),days=Number(el.dataset.value);if(![1,7,30].includes(days))return;u.days=days;return refilter();},
};
export const QS={
 async queriesTrashConfirm(){
  const o=S.ui.overlay,u=queriesState();if(!o||o.saving||o.type!=='queriesTrash')return;
  o.saving=true;o.error=null;renderOverlay();
  try{await workspaceApi.trashItem(o.id);const name=u.items.find(row=>row.id===o.id)?.name||o.id;closeQueriesOverlay({restoreFocus:false});toast(phrase`${name} moved to Trash`);return loadQueries();}
  catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=describe(error);renderOverlay();}
 },
 async queriesRenameSave(form){
  const o=S.ui.overlay,u=queriesState(),item=u.items.find(row=>row.id===o?.id);if(!o||o.type!=='queriesRename'||!item||o.saving)return;
  const name=String(new FormData(form).get('name')??'').trim();o.draft=name;o.error=null;
  if(!name||name.length>128||/[\\/\0-\x1f]/.test(name)){o.error=t('queries.nameInvalid');renderOverlay();return;}
  if(name===item.name){closeQueriesOverlay();return;}
  o.saving=true;renderOverlay();
  try{const entry=await workspaceApi.renameAsset(item.id,name);item.name=entry.name;closeQueriesOverlay({restoreFocus:false});toast(t('queries.renamed'));render();}
  catch(error){if(S.ui.overlay!==o)return;o.saving=false;o.error=describe(error);renderOverlay();}
 },
 async queriesTagsSave(form){
  const o=S.ui.overlay,u=queriesState(),item=u.items.find(row=>row.id===o?.id);if(!o||!item||o.saving)return;
  const text=String(new FormData(form).get('tags')??'');o.draft=text.split(',').map(t=>t.trim()).filter(Boolean);o.error=null;
  let tags;try{tags=parseTags(text);}catch(error){o.error=error.message;renderOverlay();return;}
  o.saving=true;renderOverlay();
  try{const saved=await putTags('queries',item.id,tags,item.tagsRevision);Object.assign(item,{tags:saved.tags,tagsRevision:saved.revision,modified:saved.updatedAt,modifiedAt:saved.updatedAt});closeQueriesOverlay({restoreFocus:false});toast(phrase('Tags saved'));render();}
  catch(error){if(S.ui.overlay!==o)return;if(error.code==='revision_conflict'||error.status===409||error.status===412){closeQueriesOverlay({restoreFocus:false});toast(phrase('These tags changed elsewhere. The list was reloaded; try again.'),true);return loadQueries();}o.saving=false;o.error=describe(error);renderOverlay();}
 }
};
