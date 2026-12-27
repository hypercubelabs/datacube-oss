import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {spinner} from '../shell/skeletons.js';
import {workspaceResourceIcon,workspaceRowIcon} from './workspace-resource-icon.js';
import {treeColumn,treeRow,treeLeaf,treeFilter} from './tree-column.js';
import {catalogIcon} from './catalog-icon.js';
import {panelCollapsed} from '../services/settings.js';
import {titleName,displayName} from '../services/workspace-api.js';
import {withRepos} from './workspace-order.js';
import {phrase, t} from '../core/i18n.js';
// The Workspace side column, as in the reference product. On the Workspace page it shows only folders (files live in the list on the right):
// Home, Shared with me, Workspace (Users, Repos, Shared), Favorites, Trash. In the SQL Editor ({files:true}) it lists one folder
// with its folders and query files; clicking a query opens it, folders expand in place.
const BACK='<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path fill="currentColor" d="M7 3 2 8l5 5 1-1-3.2-3.3H14V7.3H4.8L8 4z"/></svg></span>',SORT='<span class="icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="sort-asc" viewBox="0 0 16 16" fill="none" width="16" height="16" aria-hidden="true" focusable="false"><path d="M8 13.5V3M4.5 6.5L8 3l3.5 3.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg></span>';
const OFF=`aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
const OFF_ATTR=`aria-disabled="true" disabled title="${phrase`Not available in this installation yet`}"`;
const menuButton=(id,name,branch='workspace')=>`<button class="tree-actions icon-btn" data-a="workspaceMenu" data-menu="treeActions" data-id="${esc(id)}" data-focus="tree-actions-${branch==='home'?'home-':''}${esc(id)}" aria-haspopup="menu" aria-label="${phrase`All actions for ${esc(name)}`}">${ic('more')}</button>`;
const icon=(row,label)=>workspaceRowIcon(row,label,'tree');
const entries=(u,files)=>row=>{const items=(u.children[row.id]?.items||[]).filter(child=>files||child.kind==='folder');return files?panelOrder(u,items):items;};
// SQL Editor panel: Sort (name, created, last updated; folders first, as in the Workspace list) and Tree view (ON: folders expand in place; OFF: a click opens the folder).
export const PANEL_SORTS=[['name','workspace.sortName'],['createdAt','workspace.sortCreated'],['updatedAt','workspace.sortUpdated']];
const panelOrder=(u,items)=>{const key=u.panelSort||'name',value=row=>key==='name'?displayName(row):Date.parse(row[key])||0;return [...items].sort((a,b)=>(a.kind==='folder')!==(b.kind==='folder')?(a.kind==='folder'?-1:1):key==='name'?String(value(a)).localeCompare(String(value(b)),undefined,{numeric:true}):value(b)-value(a));};
export const panelTreeOn=u=>u.panelTree!==false;
// Workspace always lists Users, Repos (not available), Shared in this order.
const label=(row,parent)=>row.role==='home'&&parent?.role==='users'?titleName(row):displayName(row);
function node(row,level,highlight,u,filter,parent=null,opts={}){
 const name=label(row,parent),editor=!!opts.files,branch=opts.branch||'workspace';
 const expanded=branch==='home'?u.homeExpanded:branch==='editor'?u.editorExpanded:u.expanded;
 if(row.disabled)return `<li role="none">${treeRow({level,highlight,name,toggle:treeLeaf,link:`<span class="tree-link" ${OFF}>${workspaceResourceIcon({id:'workspace-repos',type:'Folder',name:'Repos'},'tree')}<span>${esc(name)}</span></span>`})}</li>`;
 if(row.kind==='query'||row.kind==='notebook'||row.kind==='file'){const rid=row.kind==='notebook'?'nb-'+row.ref.id:row.kind==='file'?'file-'+row.ref.id:row.ref.id,active=opts.activeId===rid;return `<li role="none">${treeRow({level,highlight,selected:active,name,toggle:treeLeaf,link:`<a role="treeitem" aria-level="${level}" aria-selected="${active}" class="ws-tree-link" href="#/editor?id=${encodeURIComponent(rid)}" data-id="${esc(row.id)}">${icon(row,name)}<span>${esc(name)}</span></a>`})}</li>`;}
 const load=u.children[row.id]||{status:'idle'},all=(editor?entries(u,true)(row):withRepos(entries(u,false)(row),row)),open=expanded?.has(row.id)||filter.opensBranch(row),items=all.filter(child=>child.disabled||filter.matches(child));
 const here=editor?(opts.activeId&&u.rows&&[...u.rows.values()].find(r=>r.ref?.id===opts.activeId)?.id):(u.view||branch!==(u.treeBranch||'workspace')?'':u.folder),selected=!editor&&row.id===here,busy=load.status==='loading',childHighlight=(selected&&open)||all.some(child=>child.id===here)?level-1:highlight;
 const toggleAttrs=`data-a="treeExpand" data-id="${esc(row.id)}" data-tree-branch="${branch}"`;
 const toggle=`<button type="button" class="tree-chevron" ${toggleAttrs} data-focus="tree-expand-${branch}-${esc(row.id)}" aria-label="${open?phrase('Collapse'):phrase('Expand')} ${esc(name)}" aria-expanded="${open}">${busy?spinner('inline'):ic('chevron')}</button>`;
 const flat=editor&&!panelTreeOn(u);if(flat)return `<li role="none">${treeRow({level,highlight,name,toggle:treeLeaf,link:`<button type="button" class="tree-link" role="treeitem" aria-level="${level}" data-a="editorWsOpen" data-id="${esc(row.id)}">${icon(row,name)}<span>${esc(name)}</span></button>`,actions:null})}</li>`;
 const homeShortcut=branch==='home'&&level===1;
 const folderRoute=homeShortcut?'Home':encodeURIComponent(row.id);
 const homeRoute=branch==='home'&&!homeShortcut?'&amp;branch=home':'';
 const link=editor?`<button type="button" class="tree-link" role="treeitem" aria-level="${level}" aria-expanded="${open}" ${toggleAttrs}>${icon(row,name)}<span>${esc(name)}</span></button>`
  :`<a role="treeitem" aria-level="${level}" aria-selected="${selected}" aria-expanded="${open}" class="ws-tree-link" href="#/workspace?folder=${folderRoute}${homeRoute}" data-id="${esc(row.id)}" data-tree-branch="${branch}" data-focus="ws-tree-${branch}-${esc(row.id)}" ${row.canEdit?`draggable="true" data-resource-drag="${esc(row.id)}"`:''}>${icon(row,name)}<span>${esc(name)}</span></a>`;
 let content='';
 if(open){if(load.status==='error')content=`<li role="none" class="catalog-branch-message">${esc(load.error)}<button class="text-link" ${toggleAttrs} data-tree-retry>${phrase`Try again`}</button></li>`;else content=items.map(child=>node(child,level+1,childHighlight,u,filter,row,opts)).join('');}
 return `<li role="none">${treeRow({level,highlight,selected,busy,name,toggle,link,actions:editor?null:menuButton(row.id,name,branch),attrs:!editor&&row.canCreate?`data-resource-drop="${esc(row.id)}"`:''})}${open?`<ul role="group">${content}</ul>`:''}</li>`;
}
// Shared with me, Favorites and Trash: their own pages, no children.
function listNode(view,text,type,u){
 const selected=u.view===view;
 return `<li role="none">${treeRow({level:1,selected,name:text,toggle:treeLeaf,link:`<a role="treeitem" aria-level="1" aria-selected="${selected}" class="ws-tree-link" href="#/workspace?view=${view}">${workspaceResourceIcon({id:view,type,name:text},'tree')}<span>${esc(text)}</span></a>`,actions:menuButton('view:'+view,text)})}</li>`;
}
export function workspaceTreeBody(){
 const u=S.ui.workspace;if(!u.roots)return `<p class="catalog-branch-message" role="status">${phrase`Loading…`}</p>`;
 const filter=treeFilter(u.treeQuery,entries(u,false)),{home,root}=u.roots,q=filter.active,text=u.treeQuery.trim().toLowerCase();
 const top=[];
 if(home&&filter.matches(home))top.push(node(home,1,null,u,filter,null,{branch:'home'}));
 if(!q||phrase('Shared with me').toLowerCase().includes(text))top.push(listNode('shared',phrase('Shared with me'),'Shared with me',u));
 if(filter.matches(root))top.push(node(root,1,null,u,filter));
 if(!q||phrase('Favorites').toLowerCase().includes(text))top.push(listNode('favorites',phrase('Favorites'),'Favorites',u));
 if(!q||phrase('Trash').toLowerCase().includes(text))top.push(listNode('trash',phrase('Trash'),'Trash',u));
 return `<ul>${top.join('')}</ul>`;
}
export function workspaceTree(){
 const u=S.ui.workspace;
 return treeColumn({cls:`workspace-panel ${u.panel?'':'closed'}`,title:phrase('Workspace'),actions:`<button class="icon-btn panel-close" data-a="workspacePanel" aria-label="${phrase`Close Workspace browser`}">${ic('close')}</button>`,
  treeLabel:phrase('Workspace browser'),treeCls:'workspace-tree',treeAttrs:'data-keep="workspace-tree"',body:workspaceTreeBody(),
  resize:{key:'workspace',min:200,max:500},handle:{key:'workspace',label:phrase('Workspace browser')},collapsed:panelCollapsed('workspace')});
}
// SQL Editor panel: "Tree view" header, a row to go up / refresh / collapse, search, then the folder's folders and queries.
export function workspaceEditorPanel({cls,attrs,close,resize,handle,collapsed,activeId}){
 const u=S.ui.workspace;
 const folder=u.rows?.get(u.panelFolder),parent=folder?.parent?u.rows.get(folder.parent):null,name=folder?titleName(folder):'';
 const intro=`<div class="workspace-panel-tools"><button class="icon-btn" data-a="editorWsUp" ${parent?'':OFF_ATTR} aria-label="${phrase`Up to ${esc(parent?titleName(parent):phrase('parent folder'))}`}">${BACK}</button><span class="workspace-panel-path" title="${esc(folder?.path||'')}">…/ ${esc(name)}</span><span class="spacer"></span><button class="icon-btn" data-a="editorWsCollapse" aria-label="${phrase`Collapse all`}">${ic('chevron')}</button><button class="icon-btn" data-a="editorWsRefresh" aria-label="${phrase`Refresh`}">${catalogIcon('Refresh catalog')}</button><button class="icon-btn" data-a="workspaceMenu" data-menu="editorSort" data-id="${esc(u.panelFolder||'')}" data-focus="editor-ws-sort" aria-haspopup="menu" aria-label="${esc(t('workspace.sort'))}">${SORT}</button><button class="icon-btn" data-a="workspaceMenu" data-menu="treeActions" data-id="${esc(u.panelFolder||'')}" data-focus="editor-ws-more" aria-haspopup="menu" aria-label="${esc(t('workspace.moreActions'))}" ${folder?'':OFF_ATTR}>${ic('more')}</button></div>`;
 const filter=treeFilter(u.treeQuery,entries(u,true));
 const status=!u.roots||u.panelStatus==='loading'?`<p class="catalog-branch-message" role="status">${phrase`Loading…`}</p>`:u.panelError?`<p class="catalog-branch-message" role="alert">${esc(u.panelError)}<button class="text-link" data-a="editorWsRefresh">${phrase`Try again`}</button></p>`:'';
 const body=status||(()=>{const items=panelOrder(u,(u.children[u.panelFolder]?.items||[]).filter(filter.matches));return `<ul>${items.length?items.map(row=>node(row,1,null,u,filter,folder,{files:true,activeId,branch:'editor'})).join(''):`<li class="catalog-branch-message">${phrase`This folder is empty`}</li>`}</ul>`;})();
 return treeColumn({cls,attrs,title:phrase('Workspace'),actions:`<button class="btn" data-a="workspaceMenu" data-menu="editorTreeView" data-id="${esc(u.panelFolder||'')}" data-focus="editor-ws-tree" aria-haspopup="menu">${esc(t(panelTreeOn(u)?'workspace.treeViewOn':'workspace.treeViewOff'))} ${ic('chevron')}</button>${close}`,intro,search:{action:'workspaceTreeSearch',value:u.treeQuery||''},treeLabel:phrase('Workspace browser'),treeCls:'workspace-tree',body,resize,handle,collapsed});
}
