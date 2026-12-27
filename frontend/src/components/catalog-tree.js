import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {spinner} from '../shell/skeletons.js';
import {resourceTypeIcon} from './resource-type-icon.js';
import {catalogIcon} from './catalog-icon.js';
import {treeRow,treeLeaf,treeFilter,treeColumn} from './tree-column.js';
import {panelCollapsed} from '../services/settings.js';
import {computeInfo} from '../services/compute-api.js';
import {sessionCompute} from '../services/session-compute.js';
import {phrase, t} from '../core/i18n.js';
const HIDDEN_BY_FOCUS=['system','samples','information_schema','hive_metastore'];
// Name search plus the Add filter choices (Type, Owners, Certification, "Show only objects I can query"): the server says which objects
// qualify (treeFilterIds, full names); a catalog or schema stays when something inside it qualifies.
const filter=()=>{
 const base=treeFilter(S.ui.catalog.treeQuery,item=>S.ui.catalog.children[item.id]||[]),ids=S.ui.catalog.treeFilterIds;
 if(!ids)return base;
 const inSet=item=>ids.has(item.id)||(item.fullName&&ids.has(item.fullName))||[...ids].some(id=>id.startsWith(item.id+'.'));
 const matches=item=>inSet(item)&&base.matches(item);
 return {active:true,matches,opensBranch:item=>(S.ui.catalog.children[item.id]||[]).some(matches)};
};
const FILTER_LABELS={types:phrase('Type'),tags:phrase('Tag'),domains:phrase('Domain'),locations:phrase('Location'),owners:phrase('Owner'),certification:phrase('Certification')};
function filterChips(){
 const f=S.ui.catalog.treeFilters;if(!f)return '';
 const chips=[...['types','tags','domains','locations','owners','certification'].flatMap(group=>(f[group]||[]).map(value=>[group,value])),...(f.queryable?[['queryable','true']]:[])];
 if(!chips.length)return '';
 const owners=new Map([...S.ui.catalog.catalogs,...Object.values(S.ui.catalog.children).flat()].filter(row=>row.ownerId).map(row=>[row.ownerId,row.owner]));
 const text=(group,value)=>group==='queryable'?phrase('Objects I can query'):`${FILTER_LABELS[group]}: ${group==='owners'?owners.get(value)||value:['tags','domains','locations'].includes(group)?value:value.charAt(0).toUpperCase()+value.slice(1)}`;
 return `<div class="catalog-filter-chips" role="list" aria-label="${phrase`Active filters`}">${chips.map(([group,value])=>`<span class="catalog-filter-chip" role="listitem">${esc(text(group,value))}<button type="button" class="icon-btn" data-a="catalogFilterRemove" data-group="${group}" data-value="${esc(value)}" aria-label="${phrase`Remove filter ${esc(text(group,value))}`}">${ic('close')}</button></span>`).join('')}</div>${S.ui.catalog.treeFilterStatus==='loading'?`<p class="catalog-branch-message" role="status">${phrase`Filtering…`}</p>`:S.ui.catalog.treeFilterStatus==='error'?`<p class="catalog-branch-message" role="alert">${esc(S.ui.catalog.treeFilterError)}</p>`:''}`;
}
const treeQuery=()=>filter().active,matchesQuery=item=>filter().matches(item);
const groupNames={Table:'Tables',Volume:'Volumes',Function:'Functions','Metric view':'Metric views'};
const collapseIcon='<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path fill="currentColor" d="M3.5 9.5 8 5l4.5 4.5-1 1L8 7l-3.5 3.5zM3.5 5.5 8 1l4.5 4.5-1 1L8 3 4.5 6.5z"/></svg></span>';
// One tree for the Catalog Explorer and the SQL Editor panel. In the editor nothing navigates: rows expand, tables show their
// columns and a table's menu offers "Insert in editor". Set by catalogTree() for the duration of one render.
let mode='explorer',menuAction='editorTableMenu';
const inEditor=()=>mode==='editor';
function group(id,label,items,level,highlight=null){const state=S.ui.catalog,open=state.expanded.has(id)||!!treeQuery(),childHighlight=items.some(child=>child.id===state.selected)?level-1:highlight;return `<li role="none">${treeRow({level,highlight,cls:'catalog-tree-group',name:label,actions:'',toggle:`<button class="tree-chevron" data-a="catalogExpand" data-id="${esc(id)}" aria-label="${open?phrase('Collapse'):phrase('Expand')} ${esc(label)}" aria-expanded="${open}">${ic('chevron')}</button>`,link:`<button class="catalog-group-label" role="treeitem" aria-level="${level}" aria-expanded="${open}" data-a="catalogExpand" data-id="${esc(id)}">${esc(label)}</button>`})}${open?`<ul role="group">${items.map(item=>node(item,level+1,childHighlight)).join('')}</ul>`:''}</li>`;}
// Menu of each node in SQL Editor: Insert in editor, Copy name and Open in Catalog Explorer (table also has the table items).
const tableMenu=item=>`<button class="tree-actions icon-btn" data-a="${menuAction}" data-id="${esc(item.id)}" data-kind="${esc(item.type)}" data-name="${esc(item.name)}" data-focus="tree-menu-${esc(item.id)}" aria-haspopup="menu" aria-label="${phrase`All actions for ${esc(item.name)}`}">${ic('more')}</button>`;
// Catalog tree line: in hover, Focus appears and the menu .
const rowActions=item=>`<button type="button" class="catalog-row-focus" data-a="catalogRowFocus" data-id="${esc(item.id)}" data-kind="${esc(item.type)}" tabindex="-1">${phrase`Focus`}</button><button class="tree-actions icon-btn" data-a="catalogRowMenu" data-id="${esc(item.id)}" data-kind="${esc(item.type)}" data-focus="tree-row-${esc(item.type)}-${esc(item.id)}" aria-haspopup="menu" aria-label="${phrase`All actions for ${esc(item.name)}`}">${ic('more')}</button>`;
function node(item,level=2,highlight=null){const state=S.ui.catalog,all=state.children[item.id]||[],open=state.expanded.has(item.id)||(!!treeQuery()&&all.some(matchesQuery)),items=all.filter(matchesQuery),load=state.treeLoads[item.id]||{},leafTypes=inEditor()?['Column','Volume','Function','Metric view']:['Table','Volume','Function','Metric view'],expandable=!leafTypes.includes(item.type),childHighlight=(state.selected===item.id&&open)||all.some(child=>child.id===state.selected)?level-1:highlight;let content='';
 if(open){if(load.status==='loading')content=`<li role="none"><span class="sr-only" role="status">${phrase`Loading contents`}</span></li>`;else if(load.status==='error')content=`<li role="none" class="catalog-branch-message">${esc(load.error)}<button class="text-link" data-a="catalogRetryBranch" data-id="${esc(item.id)}">${phrase`Try again`}</button></li>`;else if(load.status==='success'&&!items.length&&treeQuery())content='';else if(load.status==='success'&&!items.length)content=`<li role="none" class="catalog-branch-message">${item.childrenObserved===false?phrase('Contents are not included in this preview'):phrase('No items')}</li>`;else if(item.type==='Schema')content=Object.entries(groupNames).map(([type,label])=>{const matching=items.filter(child=>child.type===type);return matching.length?group(`group:${item.id}:${type}`,`${label} (${matching.length})`,matching,level+1,childHighlight):'';}).join('');else content=items.map(child=>node(child,level+1,childHighlight)).join('');}
 const parameter=item.type==='Metric view'?'metric':item.type==='Table'?'table':item.type==='Volume'?'volume':item.type==='Function'?'function':item.type==='Schema'?'schema':'catalog',icon=resourceTypeIcon(['workspace','system','samples'].includes(item.id)?item.id:item.type,'catalog-tree');
 const link=item.type==='Column'?`<span class="tree-link catalog-column" role="treeitem" aria-level="${level}" title="${esc(item.name)}: ${esc(item.dataType)}"><span>${esc(item.name)}</span><small>${esc(item.dataType)}</small></span>`
  :inEditor()?`<button type="button" class="tree-link" role="treeitem" aria-level="${level}" aria-selected="false" ${expandable?`aria-expanded="${open}"`:''} data-a="catalogExpand" data-id="${esc(item.id)}">${icon}<span>${esc(item.name)}</span></button>`
  :`<a role="treeitem" aria-level="${level}" aria-selected="${state.selected===item.id}" ${expandable?`aria-expanded="${open}"`:''} href="#/catalog?${parameter}=${encodeURIComponent(item.id)}" data-a="catalogOpen" data-id="${esc(item.id)}">${icon}<span>${esc(item.name)}</span></a>`;
 return `<li role="none">${treeRow({level,highlight,selected:!inEditor()&&state.selected===item.id,busy:load.status==='loading',name:item.name,actions:inEditor()?tableMenu(item):item.type==='Column'?'':rowActions(item),toggle:expandable?`<button class="tree-chevron" data-a="catalogExpand" data-id="${esc(item.id)}" aria-label="${open?phrase('Collapse'):phrase('Expand')} ${esc(item.name)}" aria-expanded="${open}">${load.status==='loading'?spinner('inline'):ic('chevron')}</button>`:treeLeaf,link})}${open?`<ul role="group">${content}</ul>`:''}</li>`;
}
// options (SQL Editor): {mode:'editor', cls, attrs, close (html), refreshAction, resize, handle, collapsed, menuAction}
// menuAction: the action of the ⋮ of each node (the alert editor inserts the name in its own SQL editor).
export function catalogTree(options={}){
 mode=options.mode||'explorer';menuAction=options.menuAction||'editorTableMenu';
 try{
  const state=S.ui.catalog,editor=inEditor();const items=state.catalogs.filter(item=>(!state.focus||!HIDDEN_BY_FOCUS.includes(item.id))&&(!state.focusRoot||item.id===state.focusRoot)&&matchesQuery(item));
  const actions=`<button class="catalog-focus btn" data-a="catalogMenu" data-menu="catalogFocusInfo" aria-haspopup="dialog" aria-expanded="${S.ui.overlay?.type==='catalogFocusInfo'}">${phrase`Focus: ${state.focus?'ON':'OFF'}`} ${catalogIcon('Connect',1)}</button>${editor?'':`<button class="icon-btn" data-a="catalogMenu" data-menu="catalogSettings" aria-haspopup="menu" aria-label="${phrase`Catalog settings`}">${catalogIcon('Settings')}</button>`}<button class="icon-btn" data-a="${options.refreshAction||'catalogRefresh'}" aria-label="${phrase`Refresh catalog`}">${catalogIcon('Refresh catalog')}</button><button class="icon-btn" data-a="catalogMenu" data-menu="catalogPlus" aria-haspopup="menu" aria-label="${phrase`Add data`}">${catalogIcon('Add data')}</button>${options.close||`<button class="icon-btn catalog-panel-close" data-a="catalogPanel" aria-label="${phrase`Close catalog browser`}">${ic('close')}</button>`}`;
  // Compute of the Catalog (CAT-30): the SQL warehouse chosen for this session; the menu lists the ones the person can see.
  const pool=sessionCompute.current(),poolName=pool?.name||computeInfo.label(),poolState=pool?.status||computeInfo.state();
  const engine=editor?'':`<button class="catalog-warehouse" data-a="catalogMenu" data-menu="catalogCompute" aria-haspopup="menu" aria-expanded="${S.ui.overlay?.type==='catalogCompute'}" title="${esc(t('catalogCompute.title',{name:poolName,state:poolState}))}">${catalogIcon('Inactive')}<span class="catalog-warehouse-name">${esc(poolName)}</span><span class="status-badge">${esc(poolState)}</span></button>`;
  const intro=`<div class="catalog-browser-tools">${catalogIcon('Catalog')}<span>${phrase`Catalog`}</span>${catalogIcon('Connect',1)}<span class="spacer"></span><button class="icon-btn" data-a="catalogCollapseAll" aria-label="${esc(t('catalogTree.collapseAll'))}" title="${esc(t('catalogTree.collapseAllHint'))}">${collapseIcon}</button></div>`;
  return treeColumn({cls:options.cls||`catalog-panel ${state.panelOpen?'open':''}`,attrs:options.attrs||'',title:phrase('Catalog'),actions,engine,intro,search:{action:'catalogTreeSearch',value:state.treeQuery,filter:`<button class="icon-btn" data-a="catalogMenu" data-menu="catalogAddFilter" aria-haspopup="dialog" aria-label="${phrase`Add filter`}">${catalogIcon('Add filter')}</button>`},treeLabel:phrase('Catalog browser'),treeCls:'catalog-tree',treeAttrs:'data-keep="catalog-tree"',body:(editor?'':filterChips())+(state.status==='error'?`<p class="catalog-branch-message" role="alert">${esc(state.error||phrase('Unable to load catalog'))}<button class="text-link" data-a="${options.refreshAction||'catalogRefresh'}">${phrase`Try again`}</button></p>`:state.status==='loading'&&!state.catalogs.length?`<p class="catalog-branch-message" role="status">${phrase`Loading…`}</p>`:`<ul>${group('organization',phrase('My organization'),items,1)}</ul>`),resize:options.resize||{key:'catalog',min:240,max:640},handle:options.handle||{key:'catalog',label:phrase('Catalog browser')},collapsed:options.collapsed??panelCollapsed('catalog')});
 }finally{mode='explorer';menuAction='editorTableMenu';}
}
