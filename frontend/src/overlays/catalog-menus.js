// Menus, balloons and dialogs of the Catalog screen. Every menu opens equal to that of the reference (same items, order and separators);
// item without backend stays on the menu, disabled.
import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {sessionInfo} from '../core/session-info.js';
import {S} from '../core/store.js';
import {columnPrefs,COLUMN_PREF_LABELS} from '../components/catalog-table.js';
import {metastoreState} from '../actions/catalog-metastore.js';
import {sessionCompute} from '../services/session-compute.js';

export const CATALOG_MENU_RE=/^catalog(Govern|Connect|Share|More|Create|Plus|Settings|FocusInfo|AddFilter|RowMenu|AiIndexActions|ObjectActions|ObjectShare|TableActions|TableOpen|TableShare|TableCreate|SchemaCreate|TableColumns|FunctionActions|FunctionShare|ExternalActions|Compute)$/;
const TIP=phrase('Not available in this installation yet');
const externalIcon='<span class="icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="external" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M7 3H2.5v10.5H13V9M9.5 2.5h4v4M13.5 2.5l-6 6" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg></span>';
// Item: {label, details, a (action), value, off (without backend), ext (external link icon), date (extra attributes)}
const item=(label,options={})=>({label,...options});
const off=(label,detail='')=>item(label,{detail,off:true});
const SEP=null;
const sharedCreate=()=>[item(phrase('Add data'),{value:'Add data',a:'catalogMenuDestination',ext:true}),item(phrase('Ingest via partner'),{value:'Ingest via partner',a:'catalogMenuDestination',ext:true}),item(phrase('Upload to volume'),{value:'Upload to volume',a:'catalogMenuDestination'}),SEP,item(phrase('Create a catalog'),{value:'Create a catalog',a:'catalogCreateItem'}),item(phrase('Create an external location'),{a:'xdCreateOpen',value:'location'}),item(phrase('Create a volume'),{value:'Create a volume',a:'catalogMenuDestination'}),item(phrase('Create a secret'),{value:'Create a secret',a:'catalogSecretCreateOpen'}),item(phrase('Create a credential'),{a:'xdCreateOpen',value:'credential'}),item(phrase('Create a connection'),{a:'catalogMenuDestination',value:'Connections'}),item(phrase('Create a service'),{a:'xdCreateOpen',value:'service'}),item(phrase('Create a skill'),{value:'Create a skill',a:'catalogSkillCreateOpen'})];
// ⋮ of a catalog, schema or table: Rename, Manage access request destinations, Delete and Assign certification. target says which object is open.
const governance=(target,{del})=>{const data=`data-target="${target}"`;return [item(phrase('Rename'),{value:'Rename',a:'catalogRenameOpen',data}),item(phrase('Manage access request destinations'),{value:'Manage access request destinations',a:'catalogDestinationsOpen',data}),item(phrase('Delete'),{a:del,data}),item(phrase('Assign certification'),{value:'Assign certification',a:'catalogCertifyOpen',data})];};
const MENUS={
 catalogMore:()=>[item(phrase('Send feedback'),{value:'Send feedback',a:'catalogFeedbackOpen'})],
 catalogGovern:()=>[item(phrase('Governed Tags'),{detail:phrase('Tag usage controls'),a:'govNavigate',value:'#/catalog?govern=tags'}),item(phrase('Data Quality Monitoring'),{value:'Data Quality Monitoring',detail:phrase('Monitor data quality at scale'),a:'dqOpenPage'}),item('Data Classification',{detail:phrase('Automatically detect sensitive data'),a:'dcOpenPage'}),item(phrase('Tag Automations'),{detail:phrase('Beta · Author business rules for tagging at scale'),a:'govNavigate',value:'#/catalog?govern=tags&tab=automations'})],
 catalogFunctionActions:()=>{const data='data-target="function"';return [item(phrase('Manage access request destinations'),{value:'Manage access request destinations',a:'catalogDestinationsOpen',data}),item(phrase('Delete'),{value:'Delete',a:'gvFnDelete'}),item(phrase('Assign certification'),{value:'Assign certification',a:'catalogCertifyOpen',data})];},
 catalogExternalActions:()=>[item(phrase('Delete'),{value:'Delete',a:'xdDeleteOpen'})],
 // Compute of the Catalog (CAT-30): the SQL warehouses the person can see; the one chosen stays for this session.
 catalogCompute:()=>{const pools=sessionCompute.pools(),now=sessionCompute.current();return pools.length?pools.map(p=>item(p.name,{detail:p.status,a:'catalogComputePick',value:p.id,check:p.id===now?.id})):[off(t('catalogCompute.none'))];},
 catalogFunctionShare:()=>{const f=S.ui.gov?.fn?.page?.fn;return [item(phrase('Manage permissions'),{value:'Manage permissions',a:'ishareOpenItem',off:!f,data:`data-kind="function" data-id="${esc(f?.id||'')}" data-name="${esc(f?.id||'')}" data-link="#/catalog?function=${encodeURIComponent(f?.id||'')}"`}),SEP,off(phrase('View all shares'))];},
 catalogConnect:()=>[item(phrase('External locations'),{detail:phrase('Access to cloud storage'),a:'xdOpen',value:'locations'}),item(phrase('Credentials'),{detail:phrase('Authorize cloud access'),a:'xdOpen',value:'credentials'}),item(phrase('Connections'),{value:'Connections',detail:phrase('Access external systems'),a:'catalogMenuDestination'}),item(phrase('External metadata'),{detail:phrase('Manage external lineage'),a:'xdOpen',value:'metadata'})],
 catalogShare:()=>[item('OpenSharing',{detail:phrase('OpenSharing protocol'),a:'sharingOpen'}),item(phrase('Clean Rooms'),{detail:phrase('Privacy-centric collaboration'),a:'govNavigate',value:'#/catalog?cleanRooms=1'})],
 catalogCreate:sharedCreate,
 catalogPlus:sharedCreate,
 catalogSettings:()=>[item('OpenSharing',{a:'sharingOpen'}),item(phrase('Clean Rooms'),{a:'govNavigate',value:'#/catalog?cleanRooms=1'}),SEP,item(phrase('External locations'),{a:'xdOpen',value:'locations'}),item(phrase('Credentials'),{a:'xdOpen',value:'credentials'}),item(phrase('Connections'),{value:'Connections',a:'catalogMenuDestination'}),SEP,item(phrase('Governed Tags'),{a:'govNavigate',value:'#/catalog?govern=tags'}),item(phrase('Metastore'),{value:'Metastore',detail:metastoreState().item?.name||sessionInfo.get().workspaceId||'',a:'catalogMetastoreOpen'})],
 catalogAiIndexActions:()=>[item(t('aiIndex.delete'),{a:'catalogAiIndexDeleteAsk'})],
 catalogObjectActions:()=>governance('object',{del:'catalogDeleteOpen'}),
 catalogTableActions:()=>governance('table',{del:'catalogTableDeleteAsk'}),
 catalogTableColumns:()=>{const prefs=columnPrefs();return COLUMN_PREF_LABELS.map(([key,label])=>item(label,{a:'catalogColumnToggle',value:key,check:!!prefs[key]}));},
 catalogObjectShare:()=>{const o=S.ui.catalog.object||{},kind=o.type==='Schema'?'schema':'catalog';return [item(phrase('Manage permissions'),{value:'Manage permissions',a:'ishareOpenItem',data:`data-kind="${kind}" data-id="${esc(o.id)}" data-name="${esc(o.fullName||o.id)}" data-link="#/catalog?${kind}=${encodeURIComponent(o.id)}"`}),SEP,off(phrase('View all shares'))];},
 catalogTableShare:()=>{const table=S.ui.catalog.table||{};return [item(phrase('Manage permissions'),{value:'Manage permissions',a:'ishareOpenItem',off:!table.datasetId,data:`data-kind="dataset" data-id="${esc(table.datasetId||'')}" data-name="${esc(table.fullName||table.name||'')}" data-link="#/catalog?table=${encodeURIComponent(table.id||'')}"`}),SEP,off(phrase('Share via OpenSharing')),item(t('marketplace.publishToMarketplace'),{a:'marketplacePublishTable',off:!table.datasetId}),off(phrase('View all shares'))];},
 catalogTableOpen:()=>[item(phrase('Open in a dashboard'),{value:'Open in a dashboard',a:'catalogOpenDashboard'}),item(phrase('Open in Visual data prep'),{value:'Open in Visual data prep',a:'catalogVisualPrep'}),item(phrase('Open in Tess'),{a:'catalogTableCreateItem',value:'Tess Agent'}),item(phrase('Open in Tableau Desktop'),{a:'catalogOpenBiTool',value:'Tableau'}),item(phrase('Open in Tableau Cloud'),{a:'catalogOpenBiCloud',value:'Tableau'}),item(phrase('Open in Power BI Desktop'),{a:'catalogOpenBiTool',value:'Power BI'}),item(phrase('Open in Power BI workspace'),{a:'catalogOpenBiCloud',value:'Power BI'})],
 catalogTableCreate:()=>[item(phrase('Query'),{value:'Query',a:'catalogTableCreateItem'}),item(phrase('Notebook'),{value:'Notebook',a:'catalogTableCreateItem'}),item(phrase('Dashboard'),{value:'Dashboard',a:'catalogTableCreateItem'}),item(phrase('Tess Agent'),{a:'catalogTableCreateItem',value:'Tess Agent'}),item(phrase('Visual data prep'),{value:'Visual data prep',a:'catalogVisualPrep'}),item(phrase('AI Search index'),{value:'AI Search index',a:'catalogAiIndexOpen'}),item(phrase('Synced table'),{value:'Synced table',a:'catalogTableCreateItem'}),item(phrase('Online table'),{value:'Online table',a:'catalogTableCreateItem'}),item(phrase('Metric view'),{value:'Metric view',a:'catalogTableCreateItem'}),SEP,item(phrase('Create object type'),{value:'Create object type',a:'dxFromTable',data:tableTypeAttrs()})],
 catalogSchemaCreate:()=>[item(phrase('Table'),{value:'Table',a:'catalogSchemaNew'}),item(phrase('Volume'),{value:'Volume',a:'volumeCreateOpen'}),item(phrase('Function'),{value:'Function',a:'catalogSchemaNew'}),item(phrase('Model'),{value:'Model',a:'catalogSchemaNew'}),item(phrase('Metric view'),{value:'Metric view',a:'catalogTableCreateItem'})]
};
function tableTypeAttrs(){const t=S.ui.catalog.table;if(!t)return '';return `data-table="${esc(t.fullName||t.id)}" data-cols="${esc((t.columns||[]).slice(0,200).map(c=>c.name).join('|'))}"`;}
function renderItem(entry){
 if(entry===null)return '<hr role="separator">';
 const {label,detail='',a='',value=label,off:disabled=false,ext=false,data='',check}=entry,two=detail?' catalog-menu-two':'',blocked=disabled||!a,checkable=check!==undefined;
 return `<button class="menu-item${two}" role="${checkable?'menuitemcheckbox':'menuitem'}" ${checkable?`aria-checked="${check}"`:''} ${blocked?`disabled aria-disabled="true" title="${TIP}"`:`data-a="${a}" data-value="${esc(value)}" ${data}`}>${checkable?`<span class="share-check">${check?'✓':''}</span>`:''}<span>${esc(label)}${detail?`<small>${esc(detail)}</small>`:''}</span>${ext?externalIcon:''}</button>`;
}
// Focus Balloon: text from the Catalog bar and the ON/OFF button.
function focusCard(){
 const on=S.ui.catalog.focus;
 return `<div class="catalog-focus-card"><div class="catalog-focus-head"><strong>${phrase`Focus`}</strong><span class="catalog-focus-badge">${phrase`Preview`}</span><button type="button" class="btn" data-a="catalogFocus" role="switch" aria-checked="${on}">${on?'ON':'OFF'}</button></div><p>${phrase`With Focus on, the Catalog bar shows only the catalogs of this workspace, so you reach the objects you use most faster. Turn it off to show every catalog you can access.`}</p><button type="button" class="text-link" data-a="catalogFeedbackOpen">${phrase`Send feedback`}</button></div>`;
}
// Tree Add filter balloon (Type, Tag, Domain, Location, Owners, Certification) and the option to only show what the user consults.
function filterCard(o){
 const f=S.ui.catalog.treeFilters||{types:[],owners:[],certification:[],tags:[],domains:[],locations:[],queryable:false},open=o.section||'',tagKeys=S.ui.catalog.tagKeys,domainKeys=S.ui.catalog.domainKeys;
 // Domain: the domains of Manage Discover (GET /v1/discover/domains, DAT-248 GOV-03). Location: the catalogs and schemas already loaded in the tree.
 const owners=catalogOwners(),options={Type:['Catalog','Schema','Table','Volume'].map(name=>[name.toLowerCase(),name]),Tag:(tagKeys?.items||[]).map(key=>[key,key]),Domain:(domainKeys?.items||[]).map(name=>[name,name]),Location:catalogLocations(),Owners:owners,Certification:[['certified',phrase('Certified')],['deprecated',phrase('Deprecated')]]},group={Type:'types',Tag:'tags',Domain:'domains',Location:'locations',Owners:'owners',Certification:'certification'};
 const pending=name=>{const keys=name==='Tag'?tagKeys:name==='Domain'?domainKeys:null;return keys?.status==='loading'?`<p class="catalog-form-help" role="status">${esc(t(name==='Tag'?'catalogFilter.loadingTags':'catalogFilter.loadingDomains'))}</p>`:keys?.status==='error'?`<p class="catalog-form-help" role="alert">${esc(keys.error)}</p>`:'';};
 const section=name=>{const on=open===name,count=(f[group[name]]||[]).length;return `<button class="menu-item catalog-filter-head" role="menuitem" aria-expanded="${on}" data-a="catalogFilterSection" data-value="${name}"><span>${phrase(name)}${count?` <small>(${count})</small>`:''}</span><span class="catalog-filter-caret" aria-hidden="true">${on?'▾':'▸'}</span></button>${on?`<div class="catalog-filter-options" role="group" aria-label="${phrase(name)}">${options[name].map(([value,label])=>`<label class="catalog-choice"><input type="checkbox" data-in="catalogFilterToggle" data-group="${group[name]}" data-value="${esc(value)}" ${(f[group[name]]||[]).includes(value)?'checked':''}> ${esc(label)}</label>`).join('')||pending(name)||`<p class="catalog-form-help">${phrase`Nothing to choose from yet.`}</p>`}</div>`:''}`;};
 return `<div class="catalog-filter-card">${['Type','Tag','Domain','Location','Owners','Certification'].map(name=>group[name]?section(name):`<button class="menu-item" role="menuitem" disabled aria-disabled="true" title="${TIP}"><span>${phrase(name)}</span></button>`).join('')}<hr role="separator"><label class="catalog-choice"><input type="checkbox" data-in="catalogFilterQueryable" ${f.queryable?'checked':''}> ${phrase`Show only objects I can query`}</label></div>`;
}
// Catalogs and schemas already loaded in the tree: [[catalog or catalog.schema, label]]
function catalogLocations(){const state=S.ui.catalog,seen=new Map();for(const row of state.catalogs||[])if(row.name)seen.set(row.name,row.name);for(const rows of Object.values(state.children||{}))for(const row of rows||[])if(row.type==='Schema'&&/^[^.]+\.[^.]+$/.test(row.id||''))seen.set(row.id,row.id);return [...seen].sort((a,b)=>a[0].localeCompare(b[0]));}
// People who own something already loaded in the tree: [[ownerId, label]]
function catalogOwners(){const state=S.ui.catalog,seen=new Map();for(const row of [...state.catalogs,...Object.values(state.children).flat()])if(row.ownerId&&!seen.has(row.ownerId))seen.set(row.ownerId,row.owner||row.ownerId);return [...seen];}
// Tree Line Menu: Copy catalog path and Add to favourites.
function rowMenu(o){
 const kind=o.kind||'catalog';
 return [item(phrase`Copy ${kind} path`,{a:'catalogRowCopy',value:o.copyPath||o.rowId||''}),item(o.favorite?phrase('Remove from favorites'):phrase('Add to favorites'),{a:'catalogRowFavorite',value:o.rowId||'',data:`data-kind="${esc(o.itemType||'')}"`,off:!o.favoritable})].map(renderItem).join('');
}
export function catalogMenuContent(o){
 if(o.type==='catalogFocusInfo')return focusCard();
 if(o.type==='catalogAddFilter')return filterCard(o);
 if(o.type==='catalogRowMenu')return rowMenu(o);
 const menu=MENUS[o.type];
 return menu?menu().map(renderItem).join(''):null;
}

// Dialogues
function frame(title,o,body){return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="catalog-dialog-title"><header><h2 id="catalog-dialog-title">${esc(title)}</h2><button type="button" class="icon-btn" data-a="catalogCloseCreate" aria-label="${phrase`Close`}" ${o.saving?'disabled':''}>×</button></header>${body}</section></div>`;}
const footer=(o,label)=>`${o.error?`<div class="form-error" role="alert">${esc(o.error)}</div>`:''}<footer><button class="btn" type="button" data-a="catalogCloseCreate" ${o.saving?'disabled':''}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving?'disabled aria-busy="true"':''}>${o.saving?spinner():''}${esc(o.saving?phrase('Saving…'):label)}</button></footer>`;
// CAT-19: Storage location (external location + subpath: the schema's managed location, CREATE MANAGED STORAGE checked by the server) and
// Access requests (the destination of the new schema, saved through /v1/access-request-destinations right after it is created).
const loadingOption=list=>list?.status==='loading'?`<option disabled>${esc(t('externalStorage.loading'))}</option>`:'';
function schemaStorage(o){
 const d=o.draft||{},list=o.locations||{items:[]},location=list.items.find(l=>l.name===d.location);
 const select=`<label class="form-field">${esc(t('externalStorage.storage'))}<select name="location" data-in="catalogSchemaDraft" aria-label="${esc(t('externalStorage.storage'))}"><option value="">${esc(t('externalStorage.catalogDefault'))}</option>${list.items.map(l=>`<option value="${esc(l.name)}" ${l.name===d.location?'selected':''}>${esc(l.name)} (${esc(l.url)})</option>`).join('')}${loadingOption(list)}</select></label>`;
 const error=list.status==='error'?`<p class="catalog-form-help" role="status">${esc(list.error)}</p>`:'';
 return select+error+(location?`<label class="form-field">${esc(t('externalStorage.path'))}<input name="subpath" data-in="catalogSchemaDraft" value="${esc(d.subpath||'')}" maxlength="900" placeholder="sub/path" aria-label="${esc(t('externalStorage.path'))}" autocomplete="off"></label><p class="catalog-form-help">${esc(t('externalStorage.schemaNote'))}</p>`:'');
}
function schemaAccess(o){
 const d=o.draft||{},list=o.destinations||{items:[]};
 const select=`<label class="form-field">${esc(t('externalStorage.access'))}<select name="access" data-in="catalogSchemaDraft" aria-label="${esc(t('externalStorage.access'))}"><option value="">${esc(t('externalStorage.inherit'))}</option><option value="email" ${d.access==='email'?'selected':''}>${esc(t('externalStorage.email'))}</option>${list.items.map(item=>`<option value="dest:${esc(item.id)}" ${d.access==='dest:'+item.id?'selected':''}>${esc(item.name||item.id)}</option>`).join('')}${loadingOption(list)}</select></label>`;
 return select+(d.access==='email'?`<label class="form-field">${esc(t('externalStorage.emailAddress'))}<input type="email" name="email" data-in="catalogSchemaDraft" value="${esc(d.email||'')}" placeholder="name@company.com" aria-label="${esc(t('externalStorage.emailAddress'))}" autocomplete="off"></label>`:'');
}
export function schemaForm(o){
 const d=o.draft||{};
 return frame(phrase('Create a new schema'),o,`<form data-submit="catalogSchemaCreate"><p class="catalog-form-help">${esc(o.catalog)}</p><label class="form-field">${phrase`Schema name`}*<input name="name" data-in="catalogSchemaDraft" data-focus="catalog-schema-name" value="${esc(d.name||'')}" required aria-label="${phrase`Schema name`}"></label>${schemaStorage(o)}${schemaAccess(o)}<label class="form-field">${phrase`Comment`}<textarea name="comment" rows="4" data-in="catalogSchemaDraft" aria-label="${phrase`Comment`}">${esc(d.comment||'')}</textarea></label>${footer(o,phrase('Create'))}</form>`);
}
export function feedbackForm(o){
 return frame(phrase('Send feedback'),o,`<form data-submit="catalogFeedbackSend"><label class="form-field">${phrase`Feedback`}<textarea name="text" rows="6" maxlength="10000" data-in="catalogFeedbackDraft" data-focus="catalog-feedback-text" aria-label="${phrase`Feedback`}">${esc(o.text||'')}</textarea></label>${footer(o,phrase('Send'))}</form>`);
}
