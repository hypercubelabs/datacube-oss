import {placeWorkspaceSubmenus} from '../ui/workspace-submenus.js';
import {profileLocal} from '../services/profile-local.js';
import {resourceLifecycleMenu} from '../components/resource-lifecycle-menu.js';
import {renderAccountDemo} from '../components/account-demo.js';
import {sessionInfo} from '../core/session-info.js';
import {sharingId} from '../shell/sharing-id.js';
import {isCreatable,UNAVAILABLE_TEXT} from '../core/capabilities.js';
import {authoring} from '../services/authoring.js';
import {profileLocalOverlay} from './profile-local.js';
import {alertsOverlay} from '../actions/alerts.js';
import {genieAgentsOverlay} from '../actions/genie-agents.js';
import {dashboardsOverlay} from '../actions/dashboards.js';
import {jobDetailOverlay} from '../actions/job-details.js';
import {objectPermissionsOverlay} from '../actions/object-permissions.js';
import {queriesOverlay} from '../actions/queries.js';
import {itemShareOverlay} from '../actions/permissions.js';
import {queryTagsOverlay} from '../actions/query-tags.js';
import {snippetOverlay} from '../actions/query-snippets.js';
import {marketplaceOverlay} from './marketplace.js';
import {discoverOverlay} from './discover.js';
import {aiSearchOverlay} from '../actions/compute-ai-search.js';
import {warehousePermissionsOverlay} from '../actions/warehouse-permissions.js';
import {historyOverlay} from '../actions/query-history.js';
import {S,store} from '../core/store.js';
import {esc,$,focus,focusKey} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {ic} from '../core/icons.js';
import {href} from '../core/routes.js';
import {workspaceOverlay} from './workspace.js';
import {recentsOverlay} from './recents.js';
import {catalogOverlay} from './catalog.js';
import {dqOverlay} from '../components/data-quality-dialogs.js';
import {dcOverlay} from '../actions/data-classification.js';
import {CATALOG_MENU_RE} from './catalog-menus.js';
import {volumesOverlay} from '../actions/volumes.js';
import {catalogSecretDialog} from '../actions/catalog-secrets.js';
import {gitCreateDialog,gitDialog,credentialDialog,credentialMenu} from '../components/git-folders.js';
import {bundleCreateDialog,bundleDialog} from '../components/bundles.js';
import {linkedState} from '../actions/git-folders.js';
import {metricViewCreateOverlay} from './metric-view-create.js';
import {editorOverlay,editorPanels} from './editor.js';
import {jobsOverlay} from './jobs.js';
import {warehouseOverlay} from '../actions/compute-warehouses.js';
import {identityOverlay} from '../actions/identity.js';
import {serverlessOverlay} from '../actions/compute-serverless.js';
import {oneOverlay} from './genie-one.js';
import {lakebaseOverlay} from './lakebase.js';
import {globalSearch} from '../components/global-search.js';
import {srDialog} from '../components/settings-real.js';
import {searchPageOverlay} from './search-page.js';
import {appsDialog} from '../pages/apps.js';
import {migrationNewDialog} from './migration-new.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';
import {tessDrawer} from '../components/tess-drawer.js';
import {tessDrawerState} from '../actions/tess-home.js';
const newItems=['Add or upload data','Notebook','Query','Dashboard','Tess Agent','Metric view','Visual data prep','Migration Project','Job','ETL pipeline','Alert','Experiment','Model','Datacube Database','App','More'];
function off(text,cls='',icon=''){return `<button role="menuitem" class="menu-item ${cls}" aria-disabled="true" title="${esc(UNAVAILABLE_TEXT)}">${icon}<span>${esc(text)}</span></button>`;}
function item(text,action='newResource',extra=''){if(action==='newResource'&&!isCreatable(text)||action==='newUnavailable')return off(text,'',resourceTypeIcon(text,'new'));const icon=['newResource','newUnavailable'].includes(action)?resourceTypeIcon(text,'new'):ic(text);return `<button role="menuitem" class="menu-item" data-a="${action}" data-value="${esc(text)}" ${extra}>${icon}<span>${esc(text)}</span></button>`;}
function plain(text,action,cls=''){return `<button role="menuitem" class="menu-item ${cls}" data-a="${action}" data-value="${esc(text)}"><span>${esc(text)}</span></button>`;}
const newLinks={Experiment:'#/experiments?new=1',Model:'#/models?new=1'};
// SHL-09: New › More. Each entry opens the actual screen that Datacube already has; what the list reference and here does not exist is visible and disabled.
// DAT-271 (B7): Each entry falls into the same creation stream of the Create button from the target screen (Serving: Create serving endpoint; SQL warehouse and Vector search: form opened by create=1; Compute: only managed server, without creation, opens the list).
const moreItems=[['servingEndpoint','#/ai-gateway?create=model'],['compute','#/compute'],['sqlWarehouse','#/compute?tab=sql-warehouses&create=1'],['vectorSearch','#/compute?tab=ai-search&create=1']];
function moreMenu(){return `<div role="group" class="new-more-group" aria-label="${esc(t('shell.more.label'))}">${moreItems.map(([key,href])=>{const text=t('shell.more.'+key);return href?`<a role="menuitem" class="menu-item new-more-item" href="${href}" data-a="closeOverlay"><span>${esc(text)}</span></a>`:`<button role="menuitem" class="menu-item new-more-item" aria-disabled="true" title="${esc(UNAVAILABLE_TEXT)}"><span>${esc(text)}</span></button>`;}).join('')}</div>`;}
// SHL-10: Datacube (GET /v1/open-sharing/context) share identifier; no server response, stays as "not available".
function sharingIdRow(){const id=sharingId.value();return id?`<button role="menuitem" class="menu-item shell-id" data-a="workspaceCopy" data-value="OpenSharing ID" data-copy="${esc(id)}"><span><small data-brand-skip>${phrase`OpenSharing ID: ${esc(id)}`}${ic('Copy')}</small></span></button>`:`<button role="menuitem" class="menu-item shell-id shell-id-muted" aria-disabled="true" title="${esc(UNAVAILABLE_TEXT)}"><small>${esc(sharingId.loading()?t('shell.sharingIdLoading'):t('shell.sharingIdUnavailable'))}</small></button>`;}
function menuNew(){const moreOpen=S.ui.overlay?.moreOpen===true;return newItems.map((text,index)=>{const base=item(text,text==='More'?'newUnavailable':'newResource');const html=newLinks[text]?`<a role="menuitem" class="menu-item" href="${newLinks[text]}" data-a="closeOverlay">${resourceTypeIcon(text,'new')}<span>${esc(text)}</span></a>`:text==='More'?`<button role="menuitem" class="menu-item new-more" data-a="newMore" aria-haspopup="true" aria-expanded="${moreOpen}"><span>${phrase`More`}</span>${ic('chevron')}</button>${moreOpen?moreMenu():''}`:text==='Datacube Database'?base.replace('</button>',`${ic('external')}</button>`):text==='Add or upload data'?base.replace('class="menu-item"','class="menu-item new-upload"'):base;return `${html}${[0,7,14].includes(index)?'<hr role="separator">':''}`;}).join('');}
const apps=[
  ['Warehouse',phrase('Analytics & AI on large-scale data'),'<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="logo" viewBox="0 0 16 16" fill="none" height="32" width="32" aria-hidden="true" focusable="false"><path d="M8 1L14.06 4.5V11.5L8 15L1.94 11.5V4.5ZM8 2.7L12.59 5.35V10.65L8 13.3L3.41 10.65V5.35Z" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/><path d="M8 5.2l2.43 1.4L8 8 5.57 6.6z" fill="currentColor" stroke="none"/><path d="M8 5.2L10.42 6.6V9.4L8 10.8L5.58 9.4V6.6ZM5.58 6.6L8 8L10.42 6.6M8 8V10.8" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>'],
  ['Tess',phrase('Conversational AI for your data'),'<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="tess" viewBox="0 0 16 16" fill="none" height="32" width="32" aria-hidden="true" focusable="false"><path d="M8 1.5L13.63 4.75V11.25L8 14.5L2.37 11.25V4.75ZM2.37 4.75L8 8L13.63 4.75M8 8V14.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/><path d="M8 1.5L13.63 4.75L8 8L2.37 4.75Z" fill="currentColor" stroke="none"/></svg>'],
  ['Datacube Database Postgres',phrase('Operational databases for applications'),'<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="lakebase" viewBox="0 0 16 16" fill="none" height="32" width="32" aria-hidden="true" focusable="false"><path d="M2 4.5L8 1.5l6 3-6 3zM2 4.5v7l6 3 6-3v-7M2 8l6 3 6-3M8 7.5v7" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>'],
  ['Apps',phrase('Create and manage your Datacube apps'),'<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="apps" viewBox="0 0 16 16" fill="none" height="33" width="32" aria-hidden="true" focusable="false"><path d="M2 2h5v5h-5zM9 2h5v5h-5zM2 9h5v5h-5zM11.5 8.6L14.01 10.05V12.95L11.5 14.4L8.99 12.95V10.05ZM8.99 10.05L11.5 11.5L14.01 10.05M11.5 11.5V14.4" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>']
];
function appsInfo(overlay){const app=overlay.app||phrase('This app');const message=app==='Datacube Database Postgres'?phrase('Datacube Database Postgres is unavailable in Datacube. No compute or database resource was created.'):phrase('Apps is unavailable in Datacube. No app resource was created.');return `<div class="modal-wrap switch-apps-modal-wrap" data-modal-root><section class="modal switch-apps-modal" role="dialog" aria-modal="true" aria-labelledby="switch-apps-info-title"><header><h2 id="switch-apps-info-title">${esc(app)}</h2><button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${ic('close')}</button></header><div class="switch-apps-modal-body"><p>${message}</p></div><footer><button class="btn primary" data-a="closeOverlay">${phrase`Close`}</button></footer></section></div>`;}
function newInfo(overlay){const item=overlay.item||phrase('This item');const message=item==='More'?phrase('More creation options are unavailable in Datacube.'):phrase`${item} creation is unavailable in Datacube. No local resource was created.`;return `<div class="modal-wrap switch-apps-modal-wrap" data-modal-root><section class="modal switch-apps-modal" role="dialog" aria-modal="true" aria-labelledby="new-info-title"><header><h2 id="new-info-title">${esc(item)}</h2><button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${ic('close')}</button></header><div class="switch-apps-modal-body"><p>${esc(message)}</p></div><footer><button class="btn primary" data-a="closeOverlay">${phrase`Close`}</button></footer></section></div>`;}
export function renderLayer(){
 if(profileLocal.session().status!=='active'){if(S.ui.overlay?.type==='accountDemo'){S.ui.overlay=null;S.ui.accountDemo=null;}return '';}
 const overlay=S.ui.overlay;
 if(overlay?.type==='accountDemo')return renderAccountDemo(S.ui.accountDemo);
 if(overlay?.type.startsWith('profileLocal'))return profileLocalOverlay(overlay);
 if(!overlay)return S.ui.route==='editor'?editorPanels():'';
 if(overlay.type==='resourceLifecycleMenu')return resourceLifecycleMenu(overlay);
 if(overlay.type.startsWith('one'))return oneOverlay(overlay);
 if(overlay.type.startsWith('lb'))return lakebaseOverlay(overlay);
 if(/^dc[A-Z]/.test(overlay.type))return dcOverlay(overlay);
 if(overlay.type==='metricViewCreate')return metricViewCreateOverlay(overlay);
 if(overlay.type==='appsInfo')return appsInfo(overlay);
 if(overlay.type==='newInfo')return newInfo(overlay);
 if(overlay.type==='dqDialog')return dqOverlay(overlay);
 if(overlay.type.startsWith('alerts'))return alertsOverlay(overlay);
 if(overlay.type.startsWith('genieAgents'))return genieAgentsOverlay(overlay);
 if(overlay.type.startsWith('dashboards'))return dashboardsOverlay(overlay);
 if(overlay.type==='objPerm')return objectPermissionsOverlay();
 if(overlay.type.startsWith('jobDetail'))return jobDetailOverlay(overlay);
 if(overlay.type.startsWith('queries'))return queriesOverlay(overlay);
 if(overlay.type==='itemShare')return itemShareOverlay(overlay);
 if(overlay.type==='queryTags')return queryTagsOverlay(overlay);
 if(overlay.type.startsWith('snippet'))return snippetOverlay(overlay);
 if(['marketplaceDetail','marketplaceAccess'].includes(overlay.type))return marketplaceOverlay();
 if(overlay.type.startsWith('discover'))return discoverOverlay(overlay);
 if(overlay.type.startsWith('computeAi'))return aiSearchOverlay(overlay);
 if(overlay.type==='warehousePermissions')return warehousePermissionsOverlay();
 if(overlay.type==='identityDialog')return identityOverlay(overlay);
 if(overlay.type==='srDialog')return srDialog(overlay);
 if(overlay.type.startsWith('history'))return historyOverlay(overlay);
 if(overlay.type.startsWith('volume'))return volumesOverlay(overlay);
 if(overlay.type==='catalogSecretCreate')return catalogSecretDialog(overlay);
 if(overlay.type==='gitCreate')return gitCreateDialog(overlay);
 if(overlay.type==='bundleCreate')return bundleCreateDialog(overlay);
 if(overlay.type==='bundleDialog')return bundleDialog(overlay);
 if(overlay.type==='gitDialog')return gitDialog(overlay);
 if(overlay.type==='gitCredential')return credentialDialog(overlay);
 if(overlay.type==='gitCredentialMenu')return credentialMenu(linkedState().items.find(c=>c.id===overlay.id));
 if(overlay.type==='search')return globalSearch();
 if(overlay.type.startsWith('searchPage'))return searchPageOverlay(overlay);
 if(/^apps[A-Z]/.test(overlay.type))return appsDialog(overlay);
 if(overlay.type==='migrationNew')return migrationNewDialog(overlay);
 if(['computeActions','computePageSize','computePermissions'].includes(overlay.type))return serverlessOverlay(overlay);
 if(['computeConnectTool','computeWarehouseForm','computeWarehousePicker','computeWarehouseActions','computeWarehouseDelete','computeMonitorOptions','computeMonitorCalendar','computeMonitorPresets'].includes(overlay.type))return warehouseOverlay(overlay);
 if(['jobsPicker','jobsRunColumns','jobsRunActions','jobsListColumns','jobsRowActions','jobsDelete'].includes(overlay.type))return jobsOverlay(overlay);
 const workspace=editorOverlay(overlay)||workspaceOverlay(overlay)||recentsOverlay(overlay)||catalogOverlay(overlay)||jobsOverlay(overlay);
 if(['recentsTypes','recentsPeriod'].includes(overlay.type))return workspace||'';
 if(workspace?.startsWith('<div class="modal-wrap'))return workspace;
 let content=workspace||'';
 if(overlay.type==='new')content=menuNew();
 if(overlay.type==='profile'){const who=sessionInfo.get();content=`<div class="menu-header" data-brand-skip>${esc(who.email)}</div><button role="menuitem" class="menu-item shell-id" data-a="workspaceCopy" data-value="Workspace ID" data-copy="${esc(who.workspaceId)}"><span><span>workspace</span><small data-brand-skip>${phrase`Workspace ID: ${esc(who.workspaceId)}`}${ic('Copy')}</small></span></button>${sharingIdRow()}<hr role="separator"><a role="menuitem" class="menu-item menu-link" href="#/settings?section=profile" data-a="closeOverlay"><span>${phrase`Settings`}</span></a><a role="menuitem" class="menu-item menu-link" href="https://hypercubelabs.xyz/privacidade/" target="_blank" rel="noopener noreferrer" data-a="closeOverlay"><span>${esc(t('shell.privacyPolicy'))}</span></a><hr role="separator">${innerWidth<768?off('Tess Code'):''}${plain(phrase('Previews'),'previews','menu-link')}${plain(phrase('Send feedback'),'sendFeedback')}<hr role="separator">${plain(phrase('Log out'),'logout')}`;}
 if(overlay.type==='workspace'){const who=sessionInfo.get();content=`<div class="shell-ws-search"><label><span class="shell-ws-icon">${ic('Search')}</span><input type="search" placeholder="${phrase`Search workspaces`}" aria-label="${esc(t('shell.searchWorkspaces'))}" data-ws-search autocomplete="off"></label></div><p class="shell-ws-empty menu-header" hidden>${esc(t('shell.noWorkspaces'))}</p><div class="shell-ws-current"><div class="menu-header">${phrase`Current workspace`}</div><button role="menuitem" class="menu-item shell-ws-row" data-a="closeOverlay"><span><span data-brand-skip>${esc(sessionInfo.workspaceLabel())}</span><small data-brand-skip>${esc(who.workspaceId)}</small></span>${ic('chevron')}</button></div><hr role="separator"><a role="menuitem" class="menu-item menu-link" href="#/home?account=console" data-a="closeOverlay"><span>${esc(t('shell.manageAccount'))}</span></a>`;}
 if(overlay.type==='apps')content=apps.map(([title,description,svg])=>`<button type="button" role="menuitem" class="menu-item app-item switch-app-item" data-a="switchApp" data-value="${title}"><span class="switch-app-icon" aria-hidden="true">${svg}</span><span>${title}<small>${description}</small></span></button>`).join('');
 if(overlay.type==='theme')content=`<div class="menu-header">${phrase`Interface theme`}</div>${[['system',phrase('Use system default settings')],['dark',phrase('Prefer dark')],['light',phrase('Prefer light')]].map(([value,label])=>`<button role="menuitemradio" aria-checked="${store.get().preferences.theme===value}" class="menu-item" data-a="theme" data-value="${value}">${label}</button>`).join('')}`;
 if(overlay.type==='editorMenu'&&['queryRoot','queryRun'].includes(overlay.menu))return `<div class="popover editor-query-popover" data-pop-root tabindex="-1">${content}</div>`;
 if(content)return `<div class="popover ${overlay.type==='create'?'workspace-create-menu ':''}${/^(resourceActions|folderActions|treeActions)$/.test(overlay.type)?'ws-menu ':''}${overlay.type==='ownerFilter'?'ws-owner-menu ':''}${['new','profile','workspace','apps'].includes(overlay.type)?'shell-menu shell-menu-'+overlay.type+' ':''}${CATALOG_MENU_RE.test(overlay.type)?'catalog-menu catalog-menu-'+overlay.type+' ':''}${['recentsTypes','typeFilter'].includes(overlay.type)?'resource-type-menu '+(overlay.type==='recentsTypes'?'recents-type-menu':'workspace-type-menu'):''}" role="menu" data-pop-root tabindex="-1">${content}</div>`;
 if(overlay.type==='genie')return tessDrawer(tessDrawerState());
 return '';
}
export function placeOverlay(){const overlay=S.ui.overlay,pop=$('.popover');if(!overlay)return;const dialog=$('[aria-modal="true"]');if(dialog&&overlay.focusFirst){dialog.querySelector('input,textarea,select,button')?.focus();overlay.focusFirst=false;}if(!pop)return;const opener=$(overlay.opener);const rect=opener?.getBoundingClientRect()||{right:200,left:12,bottom:48,top:48};const shellRight=(overlay.type==='workspace'&&!opener?.classList.contains('hc-switch'))||['profile','apps','create','discoverCreate','discoverEdit'].includes(overlay.type)||CATALOG_MENU_RE.test(overlay.type);const anchor=/^(queries|dashboards|genieAgents)Sort$/.test(overlay.type)?$('.queries-feedback')?.getBoundingClientRect():null;const x=anchor?anchor.left-2:overlay.type==='new'&&innerWidth>=768?rect.right+4:shellRight?rect.right-pop.offsetWidth:Math.min(rect.left,innerWidth-pop.offsetWidth-8);const y=overlay.type==='new'&&innerWidth>=768?rect.top:rect.bottom+(overlay.type==='workspace'?2:4);pop.style.left=`${Math.max(pop.querySelector('.jobs-create-menu-item')?0:CATALOG_MENU_RE.test(overlay.type)?6:8,x)}px`;pop.style.top=`${Math.max(8,Math.min(y,innerHeight-pop.offsetHeight-8))}px`;if(overlay.focusFirst){pop.querySelector('[role^="menuitem"]')?.focus();overlay.focusFirst=false;}placeWorkspaceSubmenus(pop,overlay);}
export function openOverlay(type,element){const opener=focusKey(element)||S.ui.overlay?.opener||focusKey(document.activeElement);S.ui.overlay={type,opener,focusFirst:true};}
export function closeOverlay(){const overlay=S.ui.overlay,opener=overlay?.opener,returnFocusSelector=overlay?.type==='editorDialog'&&overlay.kind==='deleteCell'?overlay.returnFocusSelector:null;if(overlay?.type==='editorDialog'&&overlay.kind==='deleteCell')authoring.cancelCellDelete(overlay.intent);S.ui.overlay=null;if(typeof returnFocusSelector==='string'&&typeof document!=='undefined')queueMicrotask(()=>document.querySelector(returnFocusSelector)?.focus());return opener;}
window.addEventListener('resize',()=>placeOverlay());
