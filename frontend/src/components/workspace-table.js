import {certificationBadge} from './catalog-certification.js';
import {hashOf} from '../actions/workspace.js';
import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {workspaceRowIcon} from './workspace-resource-icon.js';
import {displayName,titleName} from '../services/workspace-api.js';
import {isFavorite,favoritable} from '../actions/workspace.js';
import {emptyState} from './empty-state.js';
import {WORKSPACE_SEARCH_TEXT as T} from '../core/workspace-search-strings.js';
import {skeleton} from '../shell/skeletons.js';
import {catalogScope} from '../core/catalog-cache.js';
import {withRepos} from './workspace-order.js';
import {phrase, intlLocale, t} from '../core/i18n.js';
const sortIcon='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="sort-asc" viewBox="0 0 16 16" fill="none" width="16" height="16" aria-hidden="true" focusable="false"><path d="M8 13.5V3M4.5 6.5L8 3l3.5 3.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
const OFF=`aria-disabled="true" disabled title="${phrase`Not available in this installation yet`}"`;
export const columns=[['name',phrase('Name')],['type',phrase('Type')],['owner',phrase('Owner')],['createdAt',phrase('Created at')],['updatedAt',phrase('Last updated at')]];
// The columns the picker lists: those of the list on screen (a folder, Shared with me, Favorites or Trash).
export const activeColumns=()=>{const view=S.ui.workspace?.view;return view&&VIEWS[view]?VIEWS[view].columns.filter(([id,title])=>title):columns;};
export const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString(intlLocale(),{month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
const field=(item,key)=>key==='name'?titleName(item):item[key];
// Items of the open folder after the toolbar filters (search, type, owner, last modified) and the chosen order.
export function visibleItems(){
 const u=S.ui.workspace,q=(u.query||'').toLowerCase();
 const open=u.rows.get(u.folder),all=open?withRepos(u.items||[],open):(u.items||[]);
 return all.filter(item=>(!q||`${titleName(item)} ${item.owner}`.toLowerCase().includes(q))&&(!u.types?.length||u.types.includes(item.type))&&(!u.owners?.length||u.owners.includes(item.owner))&&(!u.modified||Date.now()-Date.parse(item.updatedAt)<=Number(u.modified)*86400000))
  .sort((a,b)=>{if(open?.role==='root')return 0;if(u.sort==='name'&&(a.type==='Folder')!==(b.type==='Folder'))return a.type==='Folder'?-1:1;return String(field(a,u.sort)||'').localeCompare(String(field(b,u.sort)||''),undefined,{numeric:true})*u.direction;});
}
// Selected rows that are still on screen (search and filters may hide some).
export const selectedItems=()=>{const u=S.ui.workspace;if(u.query?.trim()&&!u.view)return [];return visibleItems().filter(item=>!item.disabled&&u.selected?.has(item.id));};
function searchTable(u){
 const state=u.search?.scope===catalogScope()?u.search:{status:'loading',items:[]};
 const items=state.items.filter(item=>(!u.types?.length||u.types.includes(item.type))&&(!u.owners?.length||u.owners.includes(item.owner))&&(!u.modified||Date.now()-Date.parse(item.modified)<=Number(u.modified)*86400000));
 return `<p role="status">${T.scope}</p><div class="workspace-table-scroll" role="region" aria-label="${esc(t('nav.Workspace'))}" tabindex="0"><table class="workspace-table"><thead><tr><th>${phrase`Name`}</th><th>${phrase`Type`}</th><th>${phrase`Owner`}</th><th>${phrase`Location`}</th></tr></thead><tbody>${items.map(item=>`<tr><td><a class="text-link" href="${esc(item.href)}">${esc(item.name)}</a></td><td>${esc(phrase(item.type))}</td><td>${esc(item.owner)}</td><td>${esc(item.path||'—')}</td></tr>`).join('')}</tbody></table>${state.status==='loading'?skeleton(T.loading):state.status==='error'?`<div role="alert"><strong>${T.error}</strong><p>${esc(state.error)}</p><button class="btn" data-a="retryWorkspaceSearch">${T.retry}</button></div>`:!items.length?emptyState({title:T.empty}):''}${state.nextCursor&&state.status!=='loading'?`<button class="btn" data-a="workspaceSearchMore">${T.more}</button>`:''}</div>`;
}
export function workspaceTable(){
 if(S.ui.workspace.query?.trim())return searchTable(S.ui.workspace);
 const u=S.ui.workspace,items=visibleItems(),visible=columns.filter(([id])=>u.columns.includes(id)||id==='name');
 const selectable=items.filter(item=>!item.disabled),filtered=Boolean(u.types?.length||u.owners?.length||u.modified);
 const empty=filtered?emptyState({title:phrase('No results found')}):emptyState({title:phrase('This folder is empty'),art:ic('folder')});
 return `<div class="workspace-table-scroll" role="region" aria-label="${esc(t('nav.Workspace'))}" tabindex="0" data-keep="workspace-table"><table class="workspace-table"><thead><tr><th class="selection-col"><input type="checkbox" aria-label="${phrase`Select all`}" data-a="workspaceSelectAll" ${selectable.length&&selectable.every(item=>u.selected.has(item.id))?'checked':''} ${selectable.length?'':OFF}></th><th class="favorite-col"></th>${visible.map(([id,title])=>`<th class="column-${id}" aria-sort="${u.sort===id?(u.direction===1?'ascending':'descending'):'none'}"><button data-a="sortWorkspace" data-value="${id}"><span class="th-title" title="${title}">${title}</span>${u.sort===id?`<span class="sort-icon ${u.direction===1?'asc':'desc'}" aria-hidden="true">${sortIcon}</span>`:''}</button></th>`).join('')}<th class="actions-col"><button class="icon-btn" data-a="workspaceMenu" data-menu="columns" data-focus="columns" aria-label="${phrase`Select columns`}">${ic('Select columns')}</button></th></tr></thead><tbody>${items.map(item=>{const label=titleName(item),folder=item.kind==='folder',favorite=isFavorite(u,item);if(item.disabled)return `<tr aria-disabled="true"><td></td><td></td>${visible.map(([id])=>`<td class="column-${id}">${id==='name'?`<div class="name-cell">${workspaceRowIcon({id:'workspace-repos',type:'Folder',name:'Repos'},'Repos')}<span class="tree-link" aria-disabled="true" title="${phrase`Not available in this installation yet`}">Repos</span></div>`:id==='type'?phrase('Folder'):''}</td>`).join('')}<td></td></tr>`;return `<tr ${item.canEdit?`draggable="true" data-resource-drag="${esc(item.id)}"`:''} ${folder&&item.canCreate?`data-resource-drop="${esc(item.id)}"`:''}><td><input type="checkbox" aria-label="${phrase`Select row for ${esc(label)}`}" data-a="workspaceSelect" data-id="${esc(item.id)}" ${u.selected.has(item.id)?'checked':''}></td><td><button class="icon-btn row-hover ${favorite?'is-favorite':''}" data-a="favorite" data-id="${esc(item.id)}" ${favoritable(item)?'':OFF} aria-label="${favorite?phrase('Remove from favorites'):phrase('Favorite')} ${esc(label)}">${ic('Favorite')}</button></td>${visible.map(([id])=>`<td class="column-${id}">${id==='name'?`<div class="name-cell">${workspaceRowIcon(item,label)}<a href="${folder?`#/workspace?folder=${encodeURIComponent(item.id)}`:(hashOf(item)||"#/workspace")}" data-a="workspaceOpen" data-id="${esc(item.id)}">${esc(label)}</a>${item.certification?certificationBadge(item):""}<button class="icon-btn row-hover ${u.details?.id===item.id?'info-open':''}" data-a="workspaceDetails" data-id="${esc(item.id)}" aria-label="${phrase`Show asset information for ${esc(label)}`}">${ic('Show asset information')}</button></div>`:esc(id.endsWith('At')?date(item[id]):id==='type'?phrase(item.type):item[id])}</td>`).join('')}<td><button class="icon-btn row-hover" data-a="workspaceMenu" data-menu="resourceActions" data-id="${esc(item.id)}" data-focus="actions-${esc(item.id)}" aria-label="${phrase`Overflow actions for ${esc(label)}`}">${ic('Overflow actions')}</button></td></tr>`;}).join('')}</tbody></table>${items.length?'':empty}</div>`;
}

// Shared with me, Favorites and Trash.
const SHARED_NOTE=phrase('Shared with me includes objects shared directly to you in the last 90 days.');
const VIEWS={
 shared:{title:phrase('Shared with me'),columns:[['name',phrase('Name')],['type',phrase('Type')],['owner',phrase('Owner')],['location',phrase('Location')],['sharedAt',phrase('Shared at')]],sortable:['name','sharedAt'],empty:phrase('No assets found.'),note:SHARED_NOTE},
 favorites:{title:phrase('Favorites'),columns:[['star',''],['name',phrase('Name')],['type',phrase('Type')],['owner',phrase('Owner')],['location',phrase('Location')]],sortable:['name'],empty:phrase('No favorites yet')},
 trash:{title:phrase('Trash'),columns:[['name',phrase('Name')],['type',phrase('Type')],['owner',phrase('Owner')],['createdAt',phrase('Created')]],sortable:['name'],empty:phrase('Trash is empty')},
};
export const viewTitle=view=>VIEWS[view]?.title||'';
const viewValue=(view,item,id)=>{const r=item.resource;if(view==='favorites')return id==='name'?r.name:id==='type'?r.type:id==='location'?item.path:id==='owner'?item.owner:'';return id==='name'?titleName(item):item[id];};
export function workspaceViewTable(){
 const u=S.ui.workspace,config=VIEWS[u.view],q=(u.query||'').toLowerCase(),on=u.viewColumns?.[u.view]||[],visible=config.columns.filter(([id])=>id==='name'||id==='star'||on.includes(id));
 const items=(u.viewItems||[]).filter(item=>(!q||`${item.name||item.resource?.name} ${item.owner||''}`.toLowerCase().includes(q))&&(u.view!=='shared'||(!u.types?.length||u.types.includes(item.type))&&(!u.owners?.length||u.owners.includes(item.owner)))).sort((a,b)=>{const x=viewValue(u.view,a,u.viewSort),y=viewValue(u.view,b,u.viewSort);return (u.viewSort.endsWith('At')?(Date.parse(x)||0)-(Date.parse(y)||0):String(x||'').localeCompare(String(y||''),undefined,{numeric:true}))*u.viewDirection;});
 const cell=(item,id)=>{
  if(u.view==='favorites'){const r=item.resource;return id==='star'?`<button class="icon-btn is-favorite" data-a="favoriteRemove" data-id="${esc(r.id)}" data-kind="${esc(r.kind)}" aria-label="${phrase`Remove ${esc(r.name)} from favorites`}">${ic('Favorite')}</button>`:id==='name'?`<div class="name-cell">${workspaceRowIcon({id:r.id,type:r.type,name:r.name},r.name)}<a href="${esc(item.destination)}">${esc(r.name)}</a></div>`:id==='type'?esc(phrase(r.type)):id==='location'?esc(item.path):esc(item.owner||'—');}
  if(id==='name'&&u.view==='trash')return `<div class="name-cell">${workspaceRowIcon(item,titleName(item))}<span>${esc(titleName(item))}</span></div>`;
  if(id==='name')return `<div class="name-cell">${workspaceRowIcon(item,titleName(item))}<a href="${item.kind==='folder'?`#/workspace?folder=${encodeURIComponent(item.id)}`:(hashOf(item)||"#/workspace")}" data-a="workspaceOpen" data-id="${esc(item.id)}">${esc(titleName(item))}</a>${item.certification?certificationBadge(item):""}</div>`;
  return esc(['sharedAt','deletedAt','createdAt'].includes(id)?date(item[id]):id==='type'?phrase(item.type):item[id]);
 };
 const head=([id,title])=>{if(!title)return `<th class="column-${id}" style="width:40px"></th>`;const sorted=u.viewSort===id;return `<th class="column-${id}" aria-sort="${sorted?(u.viewDirection===1?'ascending':'descending'):'none'}">${config.sortable.includes(id)?`<button data-a="sortWorkspace" data-value="${id}"><span class="th-title" title="${title}">${title}</span>${sorted?`<span class="sort-icon ${u.viewDirection===1?'asc':'desc'}" aria-hidden="true">${sortIcon}</span>`:''}</button>`:`<span class="th-title">${title}</span>`}</th>`;};
 return `<div class="workspace-table-scroll" role="region" aria-label="${esc(t('nav.Workspace'))}" tabindex="0" data-keep="workspace-table"><table class="workspace-table"><thead><tr>${visible.map(head).join('')}<th class="actions-col"><button class="icon-btn" data-a="workspaceMenu" data-menu="columns" data-focus="columns" aria-label="${phrase`Select columns`}">${ic('Select columns')}</button></th></tr></thead><tbody>${items.map(item=>`<tr>${visible.map(([id])=>`<td class="column-${id}">${cell(item,id)}</td>`).join('')}<td>${u.view==='trash'?`<button class="icon-btn row-hover" data-a="workspaceMenu" data-menu="trashActions" data-id="${esc(item.id)}" data-focus="trash-${esc(item.id)}" aria-label="${phrase`Overflow actions for ${esc(titleName(item))}`}">${ic('Overflow actions')}</button>`:''}</td></tr>`).join('')}</tbody></table>${items.length?'':emptyState({title:config.empty,text:config.note?esc(config.note):''})}</div>`;
}
