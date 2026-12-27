// Datacube Database Postgres (DAT-279, CMP-05, SHL-07): own app like the reference /lakebase/projects ("Database Projects"), with real server
// projects. Each project has the standard production branch with the primary computer (the project database). What the server hasn't yet
// makes (other branches, replicas, backup, Data API, Tess, settings) it is visible and turned off with the motive. Monitoring reads a real snapshot.
import {S} from '../core/store.js';
import {setPageObject} from '../core/page-title.js';
import {esc} from '../core/utils.js';
import {sessionInfo} from '../core/session-info.js';
import {phrase, t,formatDate,formatNumber,intlLocale} from '../core/i18n.js';
import {DEFAULT_BRANCH,resourceName,ACTIVITY_WINDOWS,restoreRange} from '../services/lakebase.js';
import {dataApiBase,dataApiExample,DATA_API_TRY_LIMIT} from '../services/lakebase-data-api.js';
import {connectionChart} from '../components/lakebase-chart.js';
import {li,lbLogo,spinner,badge,status,select} from '../components/lakebase-ui.js';
import {permissionsPanel} from '../components/share-dialog.js';
import {syncedPanel,syncedTarget} from '../components/synced-table-panel.js';
import {cdfPanel} from '../components/lakebase-cdf-panel.js';

export const lbState=()=>S.ui.lakebase||={status:'loading',error:null,data:null,project:null,projectStatus:'idle',projectError:null,nav:false,collapsed:false,menu:null,branchTab:'computes',listQuery:'',branchQuery:'',tables:null,metrics:null,activity:null,preview:null,tableQuery:'',tableSelected:'',branches:null,restore:null,lastBranch:null,sql:{},path:{},busy:null,settingsOpen:'general'};

// ---- Route: #/lakebase[/projects[/<id>[/branches[/production[/<section>]]
export function lbPath(params){
 const parts=String(params?.sub||'').split('/').filter(Boolean);
 if(parts[0]==='projects')parts.shift();
 const out={projectId:parts[0]||null,area:'list',branchId:null,section:null};
 if(!out.projectId)return out;
 if(parts[1]==='settings'){out.area='settings';return out;}
 if(parts[1]==='branches'){
  if(!parts[2]){out.area='branches';return out;}
  out.area='branch';out.branchId=parts[2];out.section=parts[3]||'overview';
  return out;
 }
 out.area='dashboard';return out;
}
export const lbHref=(projectId,area='',branchId='',section='')=>`#/lakebase${projectId?`/projects/${projectId}`:'/projects'}${area==='settings'?'/settings':area==='branches'?'/branches':area==='branch'?`/branches/${branchId}${section&&section!=='overview'?'/'+section:''}`:''}`;

/** The branch that the screen shows: the production comes from the project itself; the others, from the server list (null = not yet arrived or does not exist). */
export function branchOf(u,project,branchId){
 if(!branchId||branchId===DEFAULT_BRANCH)return {id:DEFAULT_BRANCH,name:DEFAULT_BRANCH,isDefault:true,parent:null,database:project.connection.database,compute:project.compute,createdAt:project.createdAt,revision:project.revision};
 return (u.branches?.projectId===project.id?u.branches.items:[]).find(b=>b.name===branchId)||null;
}
export const branchList=(u,project)=>u.branches?.projectId===project.id&&u.branches.status==='ready'?u.branches.items:[branchOf(u,project,DEFAULT_BRANCH)];
/** SQL Editor Draft: one per project and branch. */
export const sqlKey=(project,branchId)=>`${project.id}/${branchId||DEFAULT_BRANCH}`;
/** Can manage only creates branch; the server limit is 10 in addition to production. Returns the reason for being turned off ('' = can). */
export const createBranchBlock=(u,project)=>!project.access.canManage?t('lakebase.branches.needManage'):project.state!=='ready'?(project.message||t('lakebase.tables.notReady')):branchList(u,project).length>=11?t('lakebase.branches.limit'):'';

const OFF=()=>`disabled aria-disabled="true" title="${esc(t('lakebase.unavailable'))}"`;
const when=iso=>iso?formatDate(iso,{dateStyle:'medium',timeStyle:'short'}):'-';
/** Status of a branch born of restoration: CREATING (Restoring...) and FAILED appear; ACTIVE (or without state) do not. */
export const restoreTag=b=>b?.state==='CREATING'?`<span class="lb-status wait"><i></i>${esc(t('lakebase.branch.restoring'))}</span>`:b?.state==='FAILED'?`<span class="lb-status off"><i></i>${esc(t('lakebase.branch.failed'))}</span>`:'';
const restoredFrom=b=>{const m=/^restore@(.+)$/.exec(b?.origin||'');return m?t('lakebase.branch.origin.restore',{parent:b.parent||DEFAULT_BRANCH,when:when(m[1])}):'';};
const crumb=(...items)=>`<nav class="lb-crumbs" aria-label="${esc(t('lakebase.breadcrumb'))}">${items.map(([label,href,icon],i)=>(href?`<a href="${href}">${icon?li(icon,14):''}${esc(label)}</a>`:`<span>${esc(label)}</span>`)+(i<items.length-1?`<span class="lb-crumb-sep">${li('chevRight',12)}</span>`:'')).join('')}</nav>`;
const head=(title,{extra='',sub='',menu=true}={})=>`<header class="lb-head">${menu?`<button class="lb-burger" data-a="lbNav" aria-label="${esc(t('lakebase.nav.open'))}">${li('menu',18)}</button>`:''}<h1>${esc(title)}</h1>${sub}<span class="lb-spacer"></span>${extra}</header>`;
const btn=(label,action,{kind='',icon='',extra='',disabled=false,locked=false,aria=''}={})=>`<button class="lb-btn ${kind}" data-a="${action}" ${extra} ${locked?OFF():disabled?'disabled':''} ${aria?`aria-label="${esc(aria)}"`:''}>${icon?li(icon,16):''}${label?`<span>${esc(label)}</span>`:''}</button>`;
const copy=(value,label)=>`<button class="lb-icon-btn" data-a="lbCopy" data-value="${esc(value)}" aria-label="${esc(label)}">${li('copy',14)}</button>`;
const projectsCrumb=project=>crumb([t('lakebase.projects'),'#/lakebase'],[project.name,lbHref(project.id)]);
const branchCrumb=(project,br)=>crumb([t('lakebase.projects'),'#/lakebase'],[project.name,lbHref(project.id)],[br.name,lbHref(project.id,'branch',br.name),'branch']);

// ---- Structure: top, navigation and content -----
function topbar(){
 const chrome=sessionInfo.chrome();
 return `<header class="lb-top" aria-label="${esc(t('lakebase.topNav'))}"><a class="lb-brand" href="#/lakebase" aria-label="${esc(t('lakebase.brand'))}">${lbLogo(18)}<span>Datacube Database<span class="lb-brand-long"> Postgres</span></span></a><span class="lb-spacer"></span><button class="lb-ws" data-a="menu" data-menu="workspace" data-focus="workspace-menu" aria-haspopup="menu"><span>${esc(chrome.workspaceName||'')}</span>${li('chevDown',12)}</button><button class="lb-top-globe" data-a="menu" data-menu="workspace" aria-label="${esc(t('lakebase.switchWorkspace'))}" aria-haspopup="menu">${li('globe',20)}</button><button class="lb-top-btn" data-a="menu" data-menu="apps" data-focus="apps" aria-label="${esc(t('lakebase.switchApps'))}" aria-haspopup="menu">${li('appsF',16)}</button><button class="lb-avatar" data-a="menu" data-menu="profile" data-focus="profile" aria-label="${esc(chrome.userLabel||t('lakebase.profile'))}" aria-haspopup="menu">${esc(chrome.avatarInitial)}</button></header>`;
}
const navLink=(href,icon,label,active,{genie=false}={})=>`<a class="lb-nav-item sitem${active?' active':''}" href="${href}" ${active?'aria-current="page"':''}>${genie?`<span class="lb-genie-i">${li('genie',16)}</span>`:li(icon,16)}<span>${esc(label)}</span></a>`;
const navOff=(icon,label,{genie=false,reason=t('lakebase.unavailable')}={})=>`<span class="lb-nav-item off" role="link" aria-disabled="true" title="${esc(reason)}">${genie?`<span class="lb-genie-i">${li('genie',16)}</span>`:li(icon,16)}<span>${esc(label)}</span></span>`;
function switcher(project,u){
 const open=u.menu?.type==='switch';
 return `<div class="lb-switch-wrap"><button class="lb-switcher" data-a="lbSwitcher" data-kind="project" aria-haspopup="listbox" aria-expanded="${open}" data-focus="lb-sw-project">${li('project',16)}<span>${esc(project.name)}</span>${li('chevUpDown',16,'lb-sw-chev')}</button>${open?switchMenu(project,u.menu):''}</div>`;
}
function switchMenu(project,menu){
 const items=lbState().data?.items||[project];
 const needle=(menu.query||'').trim().toLowerCase();const shown=items.filter(item=>!needle||item.name.toLowerCase().includes(needle));
 return `<div class="lb-pop lb-switch-pop" role="listbox" aria-label="${esc(t('lakebase.projects'))}"><input class="lb-pop-search" data-in="lbSwitchQuery" data-focus="lb-sw-search" placeholder="${esc(t('lakebase.searchProject'))}" value="${esc(menu.query||'')}" aria-label="${esc(t('lakebase.searchProject'))}" autocomplete="off"><div class="lb-pop-group">${esc(t('lakebase.yourProjects'))}</div>${shown.map(item=>{const on=item.id===project.id;return `<button role="option" aria-selected="${on}" class="lb-pop-item${on?' on':''}" data-a="lbPick" data-id="${esc(item.id)}"><span>${esc(item.name)}</span>${on?li('check',16):''}</button>`;}).join('')||`<div class="lb-pop-empty">${esc(t('lakebase.noResults'))}</div>`}</div>`;
}
function branchSwitch(u,project,br){
 const open=u.menu?.type==='branch';
 return `<div class="lb-switch-wrap"><button class="lb-switcher" data-a="lbBranchSwitcher" aria-haspopup="listbox" aria-expanded="${open}" data-focus="lb-sw-branch">${li('branch',16)}<span>${esc(br.name)}</span>${li('chevUpDown',16,'lb-sw-chev')}</button>${open?branchMenu(u,project,br):''}</div>`;
}
function branchMenu(u,project,br){
 return `<div class="lb-pop lb-switch-pop" role="listbox" aria-label="${esc(t('lakebase.nav.branches'))}"><div class="lb-pop-group">${esc(t('lakebase.nav.branches'))}</div>${branchList(u,project).map(item=>{const on=item.id===br.id;return `<button role="option" aria-selected="${on}" class="lb-pop-item${on?' on':''}" data-a="lbBranchPick" data-id="${esc(item.name)}"><span>${esc(item.name)}</span>${on?li('check',16):''}</button>`;}).join('')}</div>`;
}
function sidebar(u,path,project){
 const sec=path.area==='branch'?path.section:'';
 const known=project&&(path.area==='branch'?path.branchId:u.lastBranch?.projectId===project.id?u.lastBranch.name:DEFAULT_BRANCH);
 const br=project&&(branchOf(u,project,known)||branchOf(u,project,DEFAULT_BRANCH)),bid=br?.name,prod=br?.isDefault;
 const only=t('lakebase.branches.productionOnly');
 const body=project?`<div class="lb-nav-group"><div class="lb-nav-label">${esc(t('lakebase.nav.project'))}</div>${switcher(project,u)}${navLink(lbHref(project.id),'dashboard',t('lakebase.nav.dashboard'),path.area==='dashboard')}${navLink(lbHref(project.id,'branches'),'branch',t('lakebase.nav.branches'),path.area==='branches')}${navLink(lbHref(project.id,'settings'),'settings',t('lakebase.nav.settings'),path.area==='settings')}</div><div class="lb-nav-group"><div class="lb-nav-label">${esc(t('lakebase.nav.branch'))}</div>${branchSwitch(u,project,br)}${navOff('genie',phrase('Tess'),{genie:true})}${navLink(lbHref(project.id,'branch',bid),'dashboard',t('lakebase.nav.overview'),sec==='overview')}${!prod?navOff('monitoring',t('lakebase.nav.monitoring'),{reason:only}):project.access.canManage?navLink(lbHref(project.id,'branch',bid,'monitoring'),'monitoring',t('lakebase.nav.monitoring'),sec==='monitoring'):navOff('monitoring',t('lakebase.nav.monitoring'),{reason:t('lakebase.metrics.managerOnly')})}${navLink(lbHref(project.id,'branch',bid,'sql-editor'),'sql',t('lakebase.nav.sqlEditor'),sec==='sql-editor')}${project.access.canManage?navLink(lbHref(project.id,'branch',bid,'tables'),'table',t('lakebase.nav.tables'),sec==='tables'):navOff('table',t('lakebase.nav.tables'),{reason:t('lakebase.tables.managerOnly')})}${navLink(lbHref(project.id,'branch',bid,'restore'),'restore',t('lakebase.nav.restore'),sec==='restore')}</div><div class="lb-nav-group"><div class="lb-nav-label sp">${esc(t('lakebase.nav.appBackend'))}</div>${prod?navLink(lbHref(project.id,'branch',bid,'data-api'),'api',t('lakebase.nav.dataApi'),sec==='data-api'):navOff('api',t('lakebase.nav.dataApi'),{reason:only})}</div>`
 :`<div class="lb-nav-group"><div class="lb-nav-label">${esc(t('lakebase.nav.workspace'))}</div>${navLink('#/lakebase','projectF',t('lakebase.projects'),true)}</div><div class="lb-nav-group"><div class="lb-nav-label">${esc(t('lakebase.nav.resources'))}</div><a class="lb-nav-item" href="https://datacube.hypercubelabs.xyz/docs/" target="_blank" rel="noopener noreferrer">${li('docF',16)}<span>${esc(t('lakebase.nav.docs'))}</span><span class="lb-nav-ext">${li('externalF',12)}</span></a></div>`;
 return `<aside class="lb-nav${u.collapsed?' collapsed':''}${u.nav?' open':''}" aria-label="${esc(t('lakebase.nav.label'))}" data-keep="lb-nav"><button class="lb-nav-close" data-a="lbNav" aria-label="${esc(t('lakebase.nav.close'))}">${li('close',18)}</button><div class="lb-nav-scroll">${body}<div class="lb-nav-bottom"><button class="lb-nav-item" data-a="oneFeedback" data-focus="lb-feedback">${li('feedbackF',16)}<span>${esc(t('lakebase.nav.feedback'))}</span></button></div></div><div class="lb-nav-foot"><button class="lb-nav-item lb-collapse" data-a="lbCollapse" aria-expanded="${!u.collapsed}">${li('collapseF',16)}<span>${esc(t(u.collapsed?'lakebase.nav.expand':'lakebase.nav.collapse'))}</span></button></div></aside>`;
}

// ---- States ----
const loading=()=>`<div class="lb-state" role="status" aria-live="polite">${spinner(t('lakebase.loading'))}</div>`;
const failure=(message,retry='lbRetry')=>`<div class="lb-state lb-error" role="alert"><h2>${esc(t('lakebase.error.title'))}</h2><p>${esc(message)}</p>${btn(t('lakebase.retry'),retry,{kind:'primary'})}</div>`;
const missing=key=>`<div class="lb-state"><h2>${esc(t(key))}</h2><p>${esc(t('lakebase.missing.body'))}</p><a class="lb-btn primary" href="#/lakebase">${esc(t('lakebase.goProjects'))}</a></div>`;
const unavailable=()=>`<div class="lb-state"><h2>${esc(t('lakebase.unavailable'))}</h2><p>${esc(t('lakebase.unavailable.body'))}</p></div>`;
// The Postgres server is not connected (or does not respond): the list says why and create is turned off with the reason.
function hostNote(host){
 if(host.configured&&host.pgVersion&&!host.message)return '';
 return `<div class="lb-card lb-note warn" role="status">${li('warning',16)}<span>${esc(host.configured?host.message||t('lakebase.host.down'):t('lakebase.host.notConfigured'))}</span></div>`;
}
const canCreate=host=>Boolean(host?.configured&&host.pgVersion);
function createButton(host,label,empty){
 const ok=canCreate(host),why=ok?'':`disabled aria-disabled="true" title="${esc(host?.configured?host.message||t('lakebase.host.down'):t('lakebase.host.notConfigured'))}"`;
 return `<button class="lb-btn primary" data-a="lbDialog" data-type="lbCreateProject" data-focus="lb-create" ${why}>${li(empty?'plusCircleF':'plusCircle',16)}<span>${esc(label)}</span></button>`;
}

// ---- Projects ----
function projectsPage(u){
 const {items,host}=u.data,needle=u.listQuery.trim().toLowerCase();
 const shown=items.filter(p=>!needle||p.name.toLowerCase().includes(needle));
 if(!items.length)return `<section class="lb-page lb-page-empty">${head(t('lakebase.title'))}${hostNote(host)}<div class="lb-card lb-empty"><span class="lb-empty-i">${li('projectF',36)}</span><h2>${esc(t('lakebase.empty.title'))}</h2><p>${esc(t('lakebase.empty.body'))}</p>${createButton(host,t('lakebase.create'),true)}</div></section>`;
 return `<section class="lb-page lb-page-list">${head(t('lakebase.title'),{extra:createButton(host,t('lakebase.newProject'),false)})}${hostNote(host)}<label class="lb-search">${li('search',16)}<input data-in="lbListSearch" data-focus="lb-list-search" placeholder="${esc(t('lakebase.search'))}" value="${esc(u.listQuery)}" aria-label="${esc(t('lakebase.searchProjects'))}" autocomplete="off"></label>
 <div class="lb-table-wrap"><table class="lb-table lb-table-list"><colgroup><col class="c-name"><col class="c-created"><col class="c-active"><col class="c-branches"><col class="c-menu"></colgroup><thead><tr><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.col.created'))}</th><th>${esc(t('lakebase.col.lastActive'))}</th><th>${esc(t('lakebase.col.branches'))}</th><th class="lb-col-menu"><span class="sr-only">${esc(t('lakebase.col.actions'))}</span></th></tr></thead><tbody>${shown.map(p=>`<tr><td><a class="lb-row-link" href="${lbHref(p.id)}">${li('project',16)}<strong>${esc(p.name)}</strong></a></td><td>${esc(when(p.createdAt))}</td><td>${p.compute.state==='ACTIVE'?esc(t('lakebase.now')):esc(when(p.compute.changedAt))}</td><td>${esc(p.branchCount??1)}</td><td class="lb-col-menu"><button class="lb-icon-btn" data-a="lbRowMenu" data-id="${esc(p.id)}" aria-label="${esc(t('lakebase.rowActions',{name:p.name}))}" aria-haspopup="menu">${li('kebab',16)}</button></td></tr>`).join('')||`<tr><td colspan="5" class="lb-noresult">${esc(t('lakebase.noMatch',{query:u.listQuery}))}</td></tr>`}</tbody></table></div></section>`;
}

// ---- Project Dashboard ----
function dashboardPage(u,project){
 return `<section class="lb-page">${projectsCrumb(project)}${head(t('lakebase.dashboard.title'),{extra:btn(t('lakebase.connect'),'lbDialog',{kind:'primary',icon:'link',extra:'data-type="lbConnect" data-focus="lb-connect"',disabled:!project.access.canUse})})}
 <div class="lb-dash"><div class="lb-dash-col"><section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.monitoring'))}</h2></div>${project.access.canManage?`<a class="lb-link" href="${lbHref(project.id,'branch',DEFAULT_BRANCH,'monitoring')}">${esc(t('lakebase.metrics.open'))}</a>`:`<p class="lb-muted">${esc(t('lakebase.metrics.managerOnly'))}</p>`}</section>
 <section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.connection'))}</h2></div><dl class="lb-kv"><div><dt>${esc(t('lakebase.host'))}</dt><dd><code>${esc(project.connection.host)}</code></dd></div><div><dt>${esc(t('lakebase.port'))}</dt><dd>${esc(project.connection.port)}</dd></div><div><dt>${esc(t('lakebase.database'))}</dt><dd><code>${esc(project.connection.database)}</code></dd></div><div><dt>${esc(t('lakebase.sslmode'))}</dt><dd>${esc(project.connection.sslmode)}</dd></div></dl></section></div>
 <div class="lb-dash-col"><section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.branchCount',{count:branchList(u,project).length}))}</h2><a href="${lbHref(project.id,'branches')}">${esc(t('lakebase.viewAll'))}</a></div><table class="lb-table compact"><thead><tr><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.col.primary'))}</th><th>${esc(t('lakebase.col.createdBy'))}</th></tr></thead><tbody>${branchList(u,project).map(b=>`<tr><td><span class="lb-bname">${li('branch',16)}<strong>${esc(b.name)}</strong>${b.isDefault?badge(t('lakebase.default')):''}</span></td><td><a href="${lbHref(project.id,'branch',b.name)}">primary</a> ${status(b.compute.state)}</td><td>${esc(project.owner.displayName)}</td></tr>`).join('')}</tbody></table></section>
 <section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.projectSettings'))}</h2><a href="${lbHref(project.id,'settings')}">${esc(t('lakebase.manage'))}</a></div><dl class="lb-kv"><div><dt>${esc(t('lakebase.region'))}</dt><dd>${esc(t('lakebase.region.installation'))}</dd></div><div><dt>${esc(t('lakebase.pgVersion'))}</dt><dd>${esc(project.pgVersion)}</dd></div><div><dt>${esc(t('lakebase.createdAt'))}</dt><dd>${esc(when(project.createdAt))}</dd></div><div><dt>${esc(t('lakebase.yourAccess'))}</dt><dd>${esc(t(project.access.canManage?'lakebase.perm.manage':'lakebase.perm.use'))}</dd></div></dl></section></div></div></section>`;
}

// ---- Branches: the production and copies of it ----
const createBranchBtn=(u,project,{kind='primary',label=t('lakebase.branches.create'),icon='plusCircle'}={})=>{
 const why=createBranchBlock(u,project);
 return btn(label,'lbDialog',{kind,icon,extra:`data-type="lbCreateBranch" data-focus="lb-create-branch"${why?` title="${esc(why)}"`:''}`,disabled:Boolean(why)});
};
function branchesPage(u,project){
 const b=u.branches?.projectId===project.id?u.branches:null,items=branchList(u,project),manage=project.access.canManage;
 const start=`<section class="lb-page">${projectsCrumb(project)}${head(t('lakebase.branchCount',{count:items.length}),{extra:manage?createBranchBtn(u,project):''})}<p class="lb-lead">${esc(t('lakebase.branches.lead'))}</p>`;
 if(!b||b.status==='loading')return `${start}${loading()}</section>`;
 if(b.status==='error')return `${start}${failure(b.error,'lbRetryBranches')}</section>`;
 const row=item=>`<tr><td><a class="lb-row-link" href="${lbHref(project.id,'branch',item.name)}">${li('branch',16)}<strong>${esc(item.name)}</strong>${item.isDefault?badge(t('lakebase.default')):''}</a>${item.origin?`<small class="lb-muted"> ${esc(restoredFrom(item))}</small>`:''}</td><td>${esc(item.parent||'-')}</td><td>${esc(when(item.createdAt))}</td><td>${restoreTag(item)||status(item.compute.state)}</td><td class="lb-col-menu">${item.isDefault?'':`<button class="lb-icon-btn" data-a="lbBranchMenu" data-id="${esc(item.id)}" aria-label="${esc(t('lakebase.branches.actions',{name:item.name}))}" aria-haspopup="menu" ${manage?'':`disabled aria-disabled="true" title="${esc(t('lakebase.branches.needManage'))}"`}>${li('kebab',16)}</button>`}</td></tr>`;
 return `${start}<div class="lb-table-wrap"><table class="lb-table"><thead><tr><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.col.parent'))}</th><th>${esc(t('lakebase.col.created'))}</th><th>${esc(t('lakebase.compute'))}</th><th class="lb-col-menu"><span class="sr-only">${esc(t('lakebase.col.actions'))}</span></th></tr></thead><tbody>${items.map(row).join('')}</tbody></table></div></section>`;
}

// ---- Settings ----
// Settings > Permissions: Common permissions panel (components/share-dialog.js) over GET /v1/permissions/lakebase_project/{id}.
// The state comes from actions/lakebase.js (loadPermsTab when opening Settings); here only draws. Grant and Revoke open the common dialogue.
function permissionsCard(project){
 const p=S.ui.catalogPerms,mine=p&&p.kind==='lakebase_project'&&p.id===project.id;
 const panel=permissionsPanel(mine?{...p,canEdit:project.access.canManage}:null);
 return `<section class="lb-card lb-sec" id="permissions"><div class="lb-card-head"><h2>${esc(t('lakebase.settings.permissionsTitle'))}</h2></div><p>${esc(t('lakebase.settings.permissionsBody'))}</p>${panel}</section>`;
}
function settingsPage(u,project){
 const sections=[['general',t('lakebase.settings.general')],['permissions',t('lakebase.settings.permissions')],['connections',t('lakebase.settings.connections')],['delete',t('lakebase.settings.delete')]];
 const general=`<section class="lb-card lb-sec" id="general"><h2>${esc(t('lakebase.settings.general'))}</h2><div class="lb-fields"><label class="lb-field"><span>${esc(t('lakebase.displayName'))}</span><input value="${esc(project.name)}" readonly aria-readonly="true"></label><div class="lb-field"><span>${esc(t('lakebase.resourceName'))}</span><div class="lb-copybox"><code>${esc(resourceName(project))}</code>${copy(resourceName(project),t('lakebase.copyResource'))}</div></div><div class="lb-field"><span>UID</span><div class="lb-copybox"><code>${esc(project.id)}</code>${copy(project.id,t('lakebase.copyUid'))}</div></div><div class="lb-field"><span>${esc(t('lakebase.pgVersion'))}</span><b>${esc(project.pgVersion)}</b></div></div></section>`;
 const perms=permissionsCard(project);
 const conns=`<section class="lb-card lb-sec" id="connections"><h2>${esc(t('lakebase.settings.connections'))}</h2><p>${esc(t('lakebase.settings.connectionsBody'))}</p><ul class="lb-bullets"><li><b>${esc(t('lakebase.conn.oauth'))}</b> ${esc(t('lakebase.conn.oauthBody'))}</li></ul></section>`;
 const del=`<section class="lb-card lb-sec danger" id="delete"><h2>${esc(t('lakebase.settings.deleteTitle'))}</h2><p>${esc(t('lakebase.settings.deleteBody',{name:project.name}))}</p>${btn(t('lakebase.settings.deleteTitle'),'lbDialog',{kind:'danger',extra:`data-type="lbDeleteProject" data-id="${esc(project.id)}" data-focus="lb-delete-project"`,disabled:!project.access.canManage})}</section>`;
 return `<section class="lb-page lb-wide-pad">${projectsCrumb(project)}${head(t('lakebase.projectSettings'))}<div class="lb-settings"><div class="lb-settings-main">${general}${perms}${conns}${del}</div><nav class="lb-anchors" aria-label="${esc(t('lakebase.settings.sections'))}">${sections.map(([id,label])=>`<a href="${lbHref(project.id,'settings')}#${id}" class="${u.settingsOpen===id?'on':''}" data-a="lbAnchor" data-id="${id}">${esc(label)}</a>`).join('')}</nav></div></section>`;
}

// ---- Branch production overview ----
function overviewPage(u,project,br){
 const c=br.compute,tab=u.branchTab;
 const tabs=[['computes',t('lakebase.tab.computes')],['roles',t('lakebase.tab.roles')],['children',t('lakebase.tab.children')],['cdf',t('lakebase.tab.cdf')]];
 const info=`<section class="lb-card lb-info"><div><small>${esc(t('lakebase.resourceName'))}</small><div class="lb-copyline"><span>${esc(resourceName(project))}/branches/${esc(br.id)}</span>${copy(`${resourceName(project)}/branches/${br.id}`,t('lakebase.copyResource'))}</div></div><div><small>${esc(t('lakebase.database'))}</small><div class="lb-copyline"><span>${esc(br.database)}</span>${copy(br.database,t('lakebase.copyDatabase'))}</div></div><div><small>${esc(t('lakebase.createdAt'))}</small><div>${esc(when(br.createdAt))}</div></div>${br.parent?`<div><small>${esc(t('lakebase.col.parent'))}</small><div><a href="${lbHref(project.id,'branch',br.parent)}">${esc(br.parent)}</a></div></div>`:''}${restoredFrom(br)?`<div><small>${esc(t('lakebase.branch.origin'))}</small><div>${esc(restoredFrom(br))}</div></div>`:''}</section>`;
 const progress=restoreProgress(project,br);
 const busy=u.busy===(br.isDefault?project.id:br.id);
 const menuOpen=u.menu?.type==='compute';
 const computeMenu=menuOpen?`<div class="lb-pop lb-right" role="menu">${c.state==='ACTIVE'?`<button role="menuitem" class="lb-pop-item" data-a="lbComputeState" data-value="SUSPENDED">${li('hourglass',16)}<span>${esc(t('lakebase.suspend'))}</span></button>`:`<button role="menuitem" class="lb-pop-item" data-a="lbComputeState" data-value="ACTIVE">${li('play',16)}<span>${esc(t('lakebase.start'))}</span></button>`}</div>`:'';
 const computes=`<div class="lb-compute"><div class="lb-compute-name"><div class="lb-compute-title"><strong>primary</strong><span class="lb-pill ${c.state==='ACTIVE'?'on':''}">${esc(phrase(c.state))}</span></div><span class="lb-muted">${esc(t(c.state==='ACTIVE'?'lakebase.compute.activeSince':'lakebase.compute.suspendedSince',{when:when(c.changedAt)}))}</span></div><div class="lb-menu-wrap">${project.access.canManage?`<button class="lb-icon-btn" data-a="lbComputeMenu" aria-haspopup="menu" aria-expanded="${menuOpen}" aria-label="${esc(t('lakebase.computeActions'))}" ${busy?'disabled':''}>${busy?spinner(t('lakebase.working')):li('kebab',16)}</button>${computeMenu}`:''}</div></div><div class="lb-banner"><span class="lb-banner-i">${li('chip',24)}</span><span>${esc(t('lakebase.replicas.body'))}</span>${btn(t('lakebase.replicas.add'),'lbNone',{locked:true})}</div>`;
 const roles=`<div class="lb-two"><section class="lb-card"><div class="lb-card-head"><h3>${esc(t('lakebase.roles'))}</h3>${btn(t('lakebase.roles.add'),'lbNone',{icon:'plus',locked:true})}</div><table class="lb-table compact"><thead><tr><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.col.type'))}</th><th>${esc(t('lakebase.col.identity'))}</th></tr></thead><tbody>${project.roles.map(r=>`<tr><td><code>${esc(r.name)}</code></td><td>${esc(t(r.kind==='oauth'?'lakebase.role.oauth':'lakebase.role.noLogin'))}</td><td>${esc(r.identity||t('lakebase.role.owner'))}</td></tr>`).join('')}</tbody></table></section><section class="lb-card"><div class="lb-card-head"><h3>${esc(t('lakebase.databases'))}</h3>${btn(t('lakebase.databases.add'),'lbNone',{icon:'plus',locked:true})}</div><table class="lb-table compact"><thead><tr><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.col.owner'))}</th></tr></thead><tbody><tr><td><code>${esc(br.database)}</code></td><td><code>${esc(project.roles.find(r=>r.kind==='no_login')?.name||'')}</code></td></tr></tbody></table></section></div>`;
 const kids=branchList(u,project).filter(b=>b.parent===br.name);
 const childBtn=(kind)=>createBranchBtn(u,project,{kind,label:t('lakebase.children.create')});
 const children=kids.length?`<div class="lb-table-wrap"><table class="lb-table compact"><thead><tr><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.col.created'))}</th><th>${esc(t('lakebase.compute'))}</th></tr></thead><tbody>${kids.map(k=>`<tr><td><a class="lb-row-link" href="${lbHref(project.id,'branch',k.name)}">${li('branch',16)}<strong>${esc(k.name)}</strong></a></td><td>${esc(when(k.createdAt))}</td><td>${status(k.compute.state)}</td></tr>`).join('')}</tbody></table></div>`:`<div class="lb-tab-empty"><p>${esc(t('lakebase.children.none',{name:br.name}))}</p>${childBtn('primary')}</div>`;
 const body=tab==='roles'?roles:tab==='children'?children:tab==='cdf'?cdfPanel(u.cdf,project):computes;
 return `<section class="lb-page">${branchCrumb(project,br)}${head(t('lakebase.branchOverview'),{sub:br.isDefault?badge(t('lakebase.default')):restoreTag(br),extra:`${btn(t('lakebase.connect'),'lbDialog',{kind:'primary',icon:'link',extra:'data-type="lbConnect" data-focus="lb-connect"',disabled:!project.access.canUse})}${childBtn('')}`})}${progress}${info}<div class="lb-tabs" role="tablist" aria-label="${esc(t('lakebase.branchOverview'))}">${tabs.map(([k,label])=>`<button role="tab" aria-selected="${tab===k}" class="${tab===k?'on':''}" data-a="lbBranchTab" data-value="${k}">${esc(label)}</button>`).join('')}</div><div class="lb-tabpanel">${body}</div></section>`;
}

/** Restore in progress (Restoring... and screen updates) or crash (message and Delete). Empty for branch ACTIVE. */
function restoreProgress(project,br){
 if(br.state==='CREATING')return `<div class="lb-card lb-note warn" role="status" aria-live="polite">${spinner(t('lakebase.branch.restoring'))}<span><strong>${esc(t('lakebase.branch.restoring'))}</strong> ${esc(t('lakebase.branch.restoring.body'))}</span></div>`;
 if(br.state==='FAILED')return `<div class="lb-card lb-note warn" role="alert">${li('warning',16)}<span><strong>${esc(t('lakebase.branch.failed.title'))}</strong> ${esc(br.message||t('lakebase.branch.failed.body'))}</span>${project.access.canManage?btn(t('lakebase.branches.delete'),'lbBranchAsk',{kind:'danger',icon:'trash',extra:`data-type="lbDeleteBranch" data-id="${esc(br.id)}"`}):''}</div>`;
 return '';
}
/** Branch that is not yet ready: the other sections wait (CREATING) or show failure (FAILED). */
const branchNotReady=(project,br)=>`<section class="lb-page">${branchCrumb(project,br)}${restoreProgress(project,br)}</section>`;

// ---- Backup & Restore: the restore window and Restore from history (creates a new branch) ----
function restorePage(u,project,br){
 const r=u.restore?.projectId===project.id?u.restore:null,manage=project.access.canManage;
 const range=r?.status==='ready'?restoreRange(r.window):null;
 const why=!manage?t('lakebase.restore.needManage'):!range?t('lakebase.restore.noWindow'):'';
 const action=manage?btn(t('lakebase.restore.action'),'lbDialog',{kind:'primary',icon:'restore',extra:`data-type="lbRestore" data-focus="lb-restore"${why?` title="${esc(why)}"`:''}`,disabled:Boolean(why)}):'';
 let body;
 if(!r||r.status==='loading')body=loading();
 else if(r.status==='error')body=r.errorStatus===503?`<div class="lb-card lb-note warn" role="status">${li('warning',16)}<span><strong>${esc(t('lakebase.restore.unavailable'))}</strong> ${esc(r.error)}</span></div>`:failure(r.error,'lbRetryRestore');
 else if(!range)body=`<div class="lb-card lb-note warn" role="status">${li('warning',16)}<span><strong>${esc(t('lakebase.restore.noWindow'))}</strong> ${esc(t('lakebase.restore.noWindow.body'))}</span></div>`;
 else body=`<section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.restore.action'))}</h2></div><p>${esc(t('lakebase.restore.window',{from:when(r.window.restorableFrom),to:when(r.window.restorableTo)}))}</p><p class="lb-muted">${esc(t('lakebase.restore.retention',{days:r.window.retentionDays}))}</p></section>`;
 return `<section class="lb-page">${branchCrumb(project,br)}${head(t('lakebase.restore.title'),{extra:action})}<p class="lb-lead">${esc(t('lakebase.restore.lead'))}</p>${manage?'':`<div class="lb-card lb-note" role="status">${li('info',16)}<span>${esc(t('lakebase.restore.needManage'))}</span></div>`}${body}</section>`;
}

// ---- SQL Editor (really: runs on the project database as the role owner) ----
const SAMPLE=`-- Runs on the database of this project, as its owner role.\nCREATE TABLE IF NOT EXISTS playing_with_lakebase(id SERIAL PRIMARY KEY, name TEXT NOT NULL, value REAL);\nINSERT INTO playing_with_lakebase(name, value)\n  SELECT LEFT(md5(i::TEXT), 10), random() FROM generate_series(1, 10) s(i);\nSELECT * FROM playing_with_lakebase;`;
export const sampleSql=SAMPLE;
export function highlight(code){
 return esc(code).replace(/(\/\*[\s\S]*?\*\/|--[^\n]*)|('(?:[^']|'')*')|\b(SERIAL|TEXT|REAL|INTEGER|INT|BIGINT|BOOLEAN|TIMESTAMP|UUID|JSONB|VARCHAR|NUMERIC)\b|\b(CREATE|TABLE|IF|NOT|EXISTS|PRIMARY|KEY|INSERT|INTO|SELECT|FROM|VALUES|DELETE|DROP|WHERE|LIMIT|AS|NULL|DEFAULT|UPDATE|SET|ORDER|BY|GROUP)\b|\b(LEFT|md5|random|generate_series|count|version)\b(?=\()/gi,(m,c,s,ty,k,f)=>c?`<i class="c">${c}</i>`:s?`<i class="s">${s}</i>`:ty?`<i class="t">${ty}</i>`:k?`<i class="k">${k}</i>`:f?`<i class="f">${f}</i>`:m);
}
// Server output as grid; with columns, you get Download CSV/JSON (generated here) and the server cut-off notice.
const exportBar=(r,src)=>`<div class="lb-export"><span class="lb-export-btns">${btn(t('lakebase.export.csv'),'lbExport',{kind:'small',icon:'doc',extra:`data-value="csv" data-src="${src}"`})}${btn(t('lakebase.export.json'),'lbExport',{kind:'small',icon:'doc',extra:`data-value="json" data-src="${src}"`})}</span>${r.truncated?`<span class="lb-note warn" role="status">${esc(t('lakebase.export.partial',{count:r.rows.length}))}</span>`:''}</div>`;
export const resultView=(r,src)=>r.columns.length?`<div class="lb-grid-scroll"><table class="lb-table grid"><thead><tr>${r.columns.map(col=>`<th>${esc(col.name)} <span class="lb-type">${esc(phrase(col.type))}</span></th>`).join('')}</tr></thead><tbody>${r.rows.slice(0,1000).map(row=>`<tr>${row.map(v=>`<td>${v===null?'<span class="lb-null">NULL</span>':esc(v)}</td>`).join('')}</tr>`).join('')||`<tr><td colspan="${r.columns.length}" class="lb-noresult">${esc(t('lakebase.sql.noRows'))}</td></tr>`}</tbody></table></div>${r.truncated?`<p class="lb-muted">${esc(t('lakebase.sql.truncated'))}</p>`:''}${exportBar(r,src)}`:`<p class="lb-run-msg">${esc(r.command)}${r.rowCount!==null?` ${esc(r.rowCount)}`:''}</p>`;
function sqlPage(u,project,br){
 const st=u.sql[sqlKey(project,br.name)]||={},value=st.value??SAMPLE;
 const c=br.compute,lines=value.split('\n').length;
 const res=st.results||[],act=Math.min(st.active||0,Math.max(0,res.length-1)),r=res[act];
 const manage=project.access.canManage,active=c.state==='ACTIVE';
 const strip=st.running?`<span class="lb-run-state">${spinner(t('lakebase.sql.running'))}<span>${esc(t('lakebase.sql.running'))}</span></span>`:st.error?`<span class="lb-run-state err">${li('warning',16)}<span>${esc(t('lakebase.sql.failed'))}</span></span>`:res.length?`<span class="lb-run-state ok">${li('check',16)}<span>${esc(t('lakebase.sql.done',{count:res.length}))}</span></span>`:`<span class="lb-run-state">${li('link',16)}<span>${esc(t(active?'lakebase.sql.ready':'lakebase.sql.suspended'))}</span></span>`;
 const grid=r?resultView(r,'sql'):'';
 const results=st.error?`<div class="lb-run-error" role="alert"><strong>ERROR</strong><pre>${esc(st.error)}</pre></div>`:res.length?`<div class="lb-run-tabs" role="tablist">${res.map((x,i)=>`<button role="tab" aria-selected="${i===act}" class="${i===act?'on':''}" data-a="lbSqlTab" data-value="${i}">${i+1}: ${esc(x.command)}</button>`).join('')}</div>${grid}`:'';
 const why=!manage?t('lakebase.sql.needManage'):!active?t('lakebase.sql.suspended'):'';
 return `<section class="lb-page lb-sqlpage">${branchCrumb(project,br)}<header class="lb-head lb-sqlhead"><button class="lb-burger" data-a="lbNav" aria-label="${esc(t('lakebase.nav.open'))}">${li('menu',18)}</button><h1>${esc(t('lakebase.nav.sqlEditor'))}</h1><div class="lb-sql-selects">${select({name:'compute',value:'primary',options:[['primary',`primary ${c.state==='ACTIVE'?'●':'○'} ${t(c.state==='ACTIVE'?'lakebase.state.active':'lakebase.state.suspended')}`]],label:t('lakebase.compute'),disabled:true})}${select({name:'database',value:br.database,options:[br.database],label:t('lakebase.database'),disabled:true})}</div></header>
 <div class="lb-editor"><div class="lb-gutter" aria-hidden="true">${Array.from({length:Math.max(lines,11)},(_,i)=>`<span>${i+1}</span>`).join('')}</div><div class="lb-code"><pre class="lb-hl" aria-hidden="true">${highlight(value)}\n</pre><textarea class="lb-ta" data-in="lbSqlInput" data-focus="lb-sql" spellcheck="false" aria-label="${esc(t('lakebase.nav.sqlEditor'))}" wrap="off" rows="${Math.max(lines,11)}" maxlength="20000">${esc(value)}</textarea></div></div>
 <div class="lb-runbar">${strip}</div><div class="lb-runtools"><button class="lb-btn primary" data-a="lbSqlRun" data-focus="lb-run" ${st.running||why?'disabled':''} ${why?`title="${esc(why)}"`:''}>${li('play',16)}<span>${esc(t('lakebase.sql.run'))}</span></button><span class="lb-spacer"></span>${st.ms!==undefined&&res.length?`<span class="lb-muted">${esc(t('lakebase.sql.ms',{ms:st.ms}))}</span>`:''}${r?.columns.length?`<span class="lb-muted">${esc(t('lakebase.sql.rows',{count:r.rows.length}))}</span>`:''}</div><div class="lb-results" data-keep="lb-results">${results}</div></section>`;
}

// ---- Tables: read-only catalog; records and changes continue in SQL Editor ----
const tableKey=item=>[item.schema,item.name].map(encodeURIComponent).join('/');
/** Why lines cannot be edited ('' = can): only tables with whole primary key in the preview. */
export function rowEditBlock(item,result){
 if(!item||!['table','partitioned_table'].includes(item.kind))return 'lakebase.rows.notEditable';
 const key=item.primaryKey||[];
 if(!key.length)return 'lakebase.rows.noKey';
 if(result&&!key.every(name=>result.columns.some(c=>c.name===name)))return 'lakebase.rows.keyHidden';
 return '';
}
/** Same character limit per server cell (platform/api/src/lakebase/host.ts, CELL_LIMIT). */
const LB_CELL_LIMIT=100000;
/** Primary key of a preview line: {column: value}. */
export const rowKeyOf=(item,result,row)=>Object.fromEntries((item.primaryKey||[]).map(name=>[name,row[result.columns.findIndex(c=>c.name===name)]]));
/** Synced tables are read-only; while the list loads for the first time the Preview stays locked too. */
function syncedBlock(project,br,item,other){
 const ui=S.ui.synced;
 if(syncedTarget(ui,project,br.name,item.schema,item.name))return 'synced.readOnlyTable';
 if(ui?.kind==='target'&&ui.key===`${project.id}/${br.name}`&&ui.status==='loading'&&!ui.items.length)return 'synced.checking';
 return other();
}
function previewEditor(pv,item,project,br){
 const r=pv.result,block=br.isDefault?syncedBlock(project,br,item,()=>rowEditBlock(item,r)):'lakebase.rows.productionOnly';
 if(!r.columns.length)return resultView(r,'preview');
 const edit=pv.edit,editable=!block&&project.access.canManage&&br.compute.state==='ACTIVE';
 const cell=(v,ri,ci)=>{
  if(edit?.r===ri&&edit?.c===ci)return `<td class="lb-cell-edit"><div class="lb-cell-box"><input class="lb-cell-input" data-in="lbCellInput" data-focus="lb-cell" value="${esc(edit.value)}" ${edit.isNull?'disabled':''} aria-label="${esc(r.columns[ci].name)}" autocomplete="off"><label class="lb-cell-null"><input type="checkbox" data-a="lbCellNull" ${edit.isNull?'checked':''}> ${esc(t('lakebase.rows.null'))}</label><button type="button" class="lb-btn small primary" data-a="lbCellSave" ${pv.busy?'disabled':''}>${esc(t(pv.busy?'lakebase.rows.saving':'lakebase.rows.save'))}</button><button type="button" class="lb-btn small" data-a="lbCellCancel" ${pv.busy?'disabled':''}>${esc(t('lakebase.rows.cancel'))}</button></div></td>`;
  // The server cuts the cell into 100.000 characters: editing the cut text would save only the beginning, so read only here.
  const cut=v!==null&&String(v).length>=LB_CELL_LIMIT;
  return `<td ${editable&&!cut?`class="lb-cell" data-dbl="lbCellEdit" data-r="${ri}" data-c="${ci}"`:cut&&editable?`title="${esc(t('lakebase.rows.tooLong'))}"`:''}>${v===null?`<span class="lb-null">NULL</span>`:esc(v)}</td>`;
 };
 const head=r.columns.map(c=>`<th>${esc(c.name)} <span class="lb-type">${esc(phrase(c.type))}</span></th>`).join('')+(editable?`<th class="lb-chk"><span class="sr-only">${esc(t('lakebase.rows.actions'))}</span></th>`:'');
 const body=r.rows.map((row,ri)=>`<tr>${row.map((v,ci)=>cell(v,ri,ci)).join('')}${editable?`<td class="lb-chk"><button class="lb-icon-btn" data-a="lbRowDelete" data-r="${ri}" aria-label="${esc(t('lakebase.rows.delete'))}" title="${esc(t('lakebase.rows.delete'))}">${li('trash',14)}</button></td>`:''}</tr>`).join('')||`<tr><td colspan="${r.columns.length+(editable?1:0)}" class="lb-noresult">${esc(t('lakebase.sql.noRows'))}</td></tr>`;
 const add=pv.add?`<form class="lb-addrow lb-form" data-submit="lbRowInsert" novalidate><h3>${esc(t('lakebase.rows.addTitle'))}</h3><p class="lb-hint">${esc(t('lakebase.rows.addHint'))}</p><div class="lb-two-cols">${r.columns.map((c,ci)=>`<div class="lb-field"><span>${esc(c.name)} <span class="lb-type">${esc(phrase(c.type))}</span></span><input name="v${ci}" data-focus="${ci?'':'lb-first'}" autocomplete="off" aria-label="${esc(c.name)}"><label class="lb-cell-null"><input type="checkbox" name="n${ci}"> ${esc(t('lakebase.rows.null'))}</label></div>`).join('')}</div><footer><button class="lb-btn primary" ${pv.busy?'disabled':''}>${esc(t(pv.busy?'lakebase.rows.saving':'lakebase.rows.insert'))}</button><button type="button" class="lb-btn" data-a="lbAddCancel">${esc(t('lakebase.rows.cancel'))}</button></footer></form>`:'';
 const note=block?`<p class="lb-note" role="status">${esc(t(block))}</p>`:editable?`<p class="lb-hint">${esc(t('lakebase.rows.edit'))}</p>`:'';
 return `${note}<div class="lb-grid-scroll"><table class="lb-table grid"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${r.truncated?`<p class="lb-muted">${esc(t('lakebase.sql.truncated'))}</p>`:''}${pv.writeError?`<div class="lb-run-error" role="alert"><strong>ERROR</strong><pre>${esc(pv.writeError)}</pre></div>`:''}${add}${exportBar(r,'preview')}`;
}
function dataApiPage(u,project,br){
 const on=project.dataApiEnabled,st=u.dataApi||{},manage=project.access.canManage;
 const toggle=manage?btn(t(on?'lakebase.dataApi.disable':'lakebase.dataApi.enable'),'lbDataApiAsk',{kind:on?'':'primary',extra:'data-focus="lb-dataapi-toggle"',disabled:u.busy===project.id||project.state!=='ready'}):'';
 const start=`<section class="lb-page lb-dataapi-page">${branchCrumb(project,br)}${head(t('lakebase.nav.dataApi'))}`;
 const status=`<section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.dataApi.status'))}</h2>${toggle}</div><p><span class="lb-pill ${on?'on':''}">${esc(t(on?'lakebase.dataApi.on':'lakebase.dataApi.off'))}</span></p><p>${esc(t('lakebase.dataApi.about'))}</p>${manage?'':`<p class="lb-note" role="status">${esc(t('lakebase.dataApi.managerOnly'))}</p>`}</section>`;
 // Can use also reads: Reading runs with the role of the person himself (only what received by GRANT, with her RLS). Just turning on and off is Can manage.
 if(!on)return `${start}${status}</section>`;
 const origin=location.origin,url=dataApiBase(origin,project.id),example=dataApiExample(origin,project.id,'public','my_table');
 const items=u.tables?.projectId===project.id&&u.tables.status==='ready'?u.tables.data.items:[];
 const options=items.map(item=>`<option value="${esc(item.schema)}.${esc(item.name)}"></option>`).join('');
 const running=st.status==='loading';
 const form=`<form data-submit="lbDataApiTry" novalidate class="lb-form lb-dataapi-try"><label class="lb-field"><span>${esc(t('lakebase.dataApi.table'))}</span><input name="table" list="lb-dataapi-tables" data-in="lbDataApiTable" value="${esc(st.table??'public.')}" autocomplete="off" spellcheck="false" data-focus="lb-dataapi-table"><datalist id="lb-dataapi-tables">${options}</datalist></label><button class="lb-btn primary" type="submit" data-focus="lb-dataapi-run" ${running||project.compute.state!=='ACTIVE'?'disabled':''}><span>${esc(t(running?'lakebase.dataApi.running':'lakebase.dataApi.run'))}</span></button></form>`;
 const outcome=st.status==='error'?`<p class="lb-error-text" role="alert">${esc(st.error)}</p>`:st.status==='loading'?loading():st.status==='ready'?resultView(st.result,'dataapi'):'';
 const warn=project.compute.state!=='ACTIVE'?`<p class="lb-note warn" role="status">${esc(t('lakebase.connect.suspended'))}</p>`:'';
 return `${start}${status}<section class="lb-card"><h2>${esc(t('lakebase.dataApi.url'))}</h2><p class="lb-hint">${esc(t('lakebase.dataApi.urlHint'))}</p><div class="lb-copybox"><code>${esc(url)}</code>${copy(url,t('lakebase.dataApi.copyUrl'))}</div></section><section class="lb-card"><h2>${esc(t('lakebase.dataApi.example'))}</h2><p class="lb-hint">${esc(t('lakebase.dataApi.exampleHint'))}</p><pre class="lb-pre">${esc(example)}</pre><p class="lb-muted">${esc(t('lakebase.dataApi.limits'))}</p></section><section class="lb-card"><h2>${esc(t('lakebase.dataApi.try'))}</h2><p class="lb-hint">${esc(t('lakebase.dataApi.tryHint',{count:DATA_API_TRY_LIMIT}))}</p>${warn}${form}${outcome}</section></section>`;
}
function tablesPage(u,project,br){
 const catalog=u.tables?.projectId===project.id&&u.tables.branch===br.name?u.tables:null;
 const refresh=btn(esc(t('lakebase.tables.refresh')),'lbRefreshTables',{icon:'refresh',extra:'data-focus="lb-tables-refresh"',disabled:catalog?.status==='loading'||!project.access.canManage||br.compute.state!=='ACTIVE'});
 const start=`<section class="lb-page lb-tables-page">${branchCrumb(project,br)}${head(t('lakebase.nav.tables'),{extra:refresh})}`;
 if(!project.access.canManage)return `${start}<p class="lb-note" role="status">${esc(t('lakebase.tables.managerOnly'))}</p></section>`;
 if(project.state!=='ready')return `${start}<p class="lb-note warn" role="status">${esc(project.message||t('lakebase.tables.notReady'))}</p></section>`;
 if(br.compute.state!=='ACTIVE')return `${start}<p class="lb-note warn" role="status">${esc(t('lakebase.connect.suspended'))}</p></section>`;
 if(!catalog||catalog.status==='loading')return `${start}${loading()}</section>`;
 if(catalog.status==='error')return `${start}${failure(catalog.error,'lbRefreshTables')}</section>`;
 const data=catalog.data,needle=(u.tableQuery||'').trim().toLocaleLowerCase();
 const shown=data.items.filter(item=>!needle||`${item.schema}.${item.name}`.toLocaleLowerCase().includes(needle));
 const selected=shown.find(item=>tableKey(item)===u.tableSelected)||shown[0];
 const rows=shown.map(item=>{const key=tableKey(item),on=selected===item;return `<tr class="${on?'lb-table-selected':''}"><td><button class="lb-link-btn lb-table-pick" data-a="lbSelectTable" data-value="${esc(key)}" data-focus="lb-table-${esc(key)}" aria-pressed="${on}" title="${esc(item.name)}">${li('table',16)}<span>${esc(item.name)}</span></button></td><td><code>${esc(item.schema)}</code></td><td>${esc(t('lakebase.tables.type.'+item.kind))}</td><td>${esc(String(item.columnCount))}</td></tr>`;}).join('');
 const columns=selected?`<section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.tables.columns'))}</h2></div><p class="lb-hint lb-tables-object"><code>${esc(selected.schema)}</code> / <code>${esc(selected.name)}</code></p>${selected.columnsTruncated?`<p class="lb-note" role="status">${esc(t('lakebase.tables.columnsTruncated',{count:selected.columnCount}))}</p>`:''}<div class="lb-table-wrap lb-columns-scroll"><table class="lb-table compact"><thead><tr><th>${esc(t('lakebase.tables.position'))}</th><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.tables.dataType'))}</th><th>${esc(t('lakebase.tables.notNull'))}</th></tr></thead><tbody>${selected.columns.map(column=>`<tr><td>${esc(String(column.position))}</td><td><code>${esc(column.name)}</code></td><td><code>${esc(column.dataType)}</code></td><td>${esc(t(column.notNull?'lakebase.tables.yes':'lakebase.tables.no'))}</td></tr>`).join('')||`<tr><td colspan="4">${esc(t('lakebase.tables.noColumns'))}</td></tr>`}</tbody></table></div></section>`:'';
 const syncedView=selected?syncedPanel(S.ui.synced,'target',`${project.id}/${br.name}`,i=>i.target.schema===selected.schema&&i.target.table===selected.name):'';
 const blockOf=r=>br.isDefault?syncedBlock(project,br,selected,()=>rowEditBlock(selected,r)):'lakebase.rows.productionOnly';
 const pv=selected&&u.preview?.key===`${project.id}/${br.name}/${tableKey(selected)}`?u.preview:null;
 const preview=selected?`<section class="lb-card lb-preview"><div class="lb-card-head"><h2>${esc(t('lakebase.tables.preview'))}</h2>${btn(t(pv?'lakebase.tables.previewReload':'lakebase.tables.previewRun'),'lbPreviewTable',{kind:'small',icon:pv?'refresh':'play',extra:`data-value="${esc(tableKey(selected))}" data-focus="lb-preview-run"`,disabled:pv?.status==='loading'})}${pv?.status==='ready'&&pv.result.columns.length?btn(t('lakebase.rows.add'),'lbAddRow',{kind:'small',icon:'plus',extra:`data-focus="lb-add-row"${blockOf(pv.result)?` title="${esc(t(blockOf(pv.result)))}"`:''}`,disabled:Boolean(blockOf(pv.result))||pv.busy||Boolean(pv.add),aria:t('lakebase.rows.add')}):''}</div><p class="lb-hint">${esc(t('lakebase.tables.previewHint'))}</p>${pv?.status==='loading'?`<div class="lb-state" role="status" aria-live="polite">${spinner(t('lakebase.tables.previewLoading'))}</div>`:pv?.status==='error'?`<div class="lb-run-error" role="alert"><strong>ERROR</strong><pre>${esc(pv.error)}</pre></div>`:pv?.status==='ready'?previewEditor(pv,selected,project,br):''}</section>`:'';
 return `${start}<div class="lb-card"><p class="lb-lead">${esc(t('lakebase.tables.readOnly'))} <a class="lb-link" href="${lbHref(project.id,'branch',br.name,'sql-editor')}">${esc(t('lakebase.nav.sqlEditor'))}</a></p><p class="lb-hint lb-tables-context">${esc(t('lakebase.database'))}: <code>${esc(data.database)}</code> · ${esc(t('lakebase.connect.role'))}: <code>${esc(data.role)}</code></p><p class="lb-hint">${esc(t('lakebase.tables.refreshed',{when:when(data.observedAt)}))}</p></div><section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.tables.relations',{count:shown.length}))}</h2></div><label class="lb-search">${li('search',16)}<input data-in="lbTableSearch" data-focus="lb-table-filter" placeholder="${esc(t('lakebase.tables.filter'))}" aria-label="${esc(t('lakebase.tables.filter'))}" value="${esc(u.tableQuery||'')}" autocomplete="off"></label>${data.truncated?`<p class="lb-note" role="status">${esc(t('lakebase.tables.truncated'))}</p>`:''}<div class="lb-table-wrap lb-relations-scroll"><table class="lb-table compact"><thead><tr><th>${esc(t('lakebase.col.name'))}</th><th>${esc(t('lakebase.tables.schema'))}</th><th>${esc(t('lakebase.tables.kind'))}</th><th>${esc(t('lakebase.tables.columns'))}</th></tr></thead><tbody>${rows||`<tr><td colspan="4">${esc(t(data.items.length?'lakebase.tables.noMatch':'lakebase.tables.empty'))}</td></tr>`}</tbody></table></div></section>${columns}${syncedView}${preview}</section>`;
}

// ---- Page ----
// Actual database snapshot; exact counters are cumulative, without inventing historical series or CPU/RAM per project.
function activityCard(u,project){
 const a=u.activity?.projectId===project.id?u.activity:null,win=a?.window||'hour';
 const picker=select({name:'activityWindow',value:win,options:ACTIVITY_WINDOWS.map(w=>[w,t('lakebase.metrics.activity.'+w)]),label:t('lakebase.metrics.activity.window'),action:'lbActivityWindow',extra:'data-focus="lb-activity-window"'});
 const body=!a||a.status==='loading'?`<div class="lb-state" role="status" aria-live="polite">${spinner(t('lakebase.loading'))}</div>`:a.status==='error'?`<p class="lb-note warn" role="alert">${esc(a.error)}</p>${btn(t('lakebase.metrics.activity.retry'),'lbRefreshActivity')}`:connectionChart(a.data,{emptyText:t('lakebase.metrics.activity.empty')});
 return `<section class="lb-card lb-activity"><div class="lb-card-head"><h2>${esc(t('lakebase.metrics.activity.title'))}</h2>${picker}</div>${body}</section>`;
}
function metricsPage(u,project,br){
 const snapshot=u.metrics?.projectId===project.id?u.metrics:null;
 const refresh=btn(t('lakebase.metrics.refresh'),'lbRefreshMetrics',{icon:'refresh',extra:'data-focus="lb-metrics-refresh"',disabled:snapshot?.status==='loading'||!project.access.canManage||project.compute.state!=='ACTIVE'});
 const start=`<section class="lb-page lb-metrics-page">${branchCrumb(project,br)}${head(t('lakebase.nav.monitoring'),{extra:refresh})}`;
 if(!project.access.canManage)return `${start}<p class="lb-note" role="status">${esc(t('lakebase.metrics.managerOnly'))}</p></section>`;
 if(project.state!=='ready')return `${start}<p class="lb-note warn" role="status">${esc(project.message||t('lakebase.tables.notReady'))}</p></section>`;
 if(project.compute.state!=='ACTIVE')return `${start}<p class="lb-note warn" role="status">${esc(t('lakebase.connect.suspended'))}</p></section>`;
 if(!snapshot||snapshot.status==='loading')return `${start}${loading()}</section>`;
 if(snapshot.status==='error')return `${start}${failure(snapshot.error,'lbRefreshMetrics')}</section>`;
 const data=snapshot.data,exact=value=>esc(BigInt(value).toLocaleString(intlLocale()));
 const hits=BigInt(data.blocksHit),read=BigInt(data.blocksRead),total=hits+read,cache=total===0n?esc(t('lakebase.metrics.notObserved')):esc(formatNumber(Number((hits*10000n+total/2n)/total)/100,{maximumFractionDigits:2})+'%');
 const card=(title,rows)=>`<section class="lb-card"><div class="lb-card-head"><h2>${esc(t('lakebase.metrics.'+title))}</h2></div><dl>${rows.map(([key,value])=>`<dt>${esc(t('lakebase.metrics.'+key))}</dt><dd>${value}</dd>`).join('')}</dl></section>`;
 return `${start}<section class="lb-card"><h2>${esc(t('lakebase.metrics.snapshot'))}</h2><p class="lb-hint">${esc(t('lakebase.database'))}: <code>${esc(data.database)}</code></p><p class="lb-hint">${esc(t('lakebase.tables.refreshed',{when:when(data.observedAt)}))}</p><p class="lb-hint">${esc(t('lakebase.metrics.reset',{when:data.statsResetAt?when(data.statsResetAt):t('lakebase.metrics.notReported')}))}</p><p class="lb-muted">${esc(t('lakebase.metrics.cumulative'))}</p>${!data.trackCounts?`<p class="lb-note warn" role="status">${esc(t('lakebase.metrics.trackingOff'))}</p>`:''}<p class="lb-muted">${esc(t('lakebase.metrics.limits'))}</p></section>${activityCard(u,project)}<div class="lb-mon-grid">${card('size',[['bytes',exact(data.databaseSizeBytes)]])}${card('connections',[['connections',exact(data.connections)]])}${card('cache',[['hitRate',cache],['blocksRead',exact(data.blocksRead)],['blocksHit',exact(data.blocksHit)]])}${card('transactions',[['committed',exact(data.transactionsCommitted)],['rolledBack',exact(data.transactionsRolledBack)]])}${card('rows',[['returned',exact(data.rowsReturned)],['fetched',exact(data.rowsFetched)],['inserted',exact(data.rowsInserted)],['updated',exact(data.rowsUpdated)],['deleted',exact(data.rowsDeleted)]])}${card('other',[['deadlocks',exact(data.deadlocks)],['tempFiles',exact(data.tempFiles)],['bytes',exact(data.tempBytes)]])}</div></section>`;
}
export function pageLakebase(params){
 const u=lbState(),path=lbPath(params);u.path=path;
 let project=null,body='';
 if(u.status==='error')body=failure(u.error||t('lakebase.error.load'));
 else if(u.status==='loading'||!u.data)body=loading();
 else if(path.area==='list')body=projectsPage(u);
 else if(u.projectStatus==='missing')body=missing('lakebase.missing.project');
 else if(u.projectStatus==='error')body=failure(u.projectError||t('lakebase.error.load'),'lbRetryProject');
 else if(!u.project||u.project.id!==path.projectId)body=loading();
 else{
  project=u.project;setPageObject(project.name);
  const loaded=u.branches?.projectId===project.id?u.branches:null;
  if(path.area==='dashboard')body=dashboardPage(u,project);
  else if(path.area==='branches')body=branchesPage(u,project);
  else if(path.area==='settings')body=settingsPage(u,project);
  else if(path.branchId!==DEFAULT_BRANCH&&loaded?.status!=='ready')body=loaded?.status==='error'?failure(loaded.error,'lbRetryBranches'):loading();
  else{
   const br=branchOf(u,project,path.branchId);
   if(!br)body=missing('lakebase.missing.branch');
   else{
    setPageObject(`${project.name} / ${br.name}`);
    if(['monitoring','data-api'].includes(path.section)&&!br.isDefault)body=`<section class="lb-page">${branchCrumb(project,br)}<div class="lb-state"><h2>${esc(t('lakebase.branches.productionOnly'))}</h2><a class="lb-btn primary" href="${lbHref(project.id,'branch',br.name)}">${esc(t('lakebase.nav.overview'))}</a></div></section>`;
    else if(br.state==='CREATING'||br.state==='FAILED'){if(path.section==='overview')body=overviewPage(u,project,br);else if(path.section==='restore')body=restorePage(u,project,br);else body=branchNotReady(project,br);}
    else if(path.section==='overview')body=overviewPage(u,project,br);
    else if(path.section==='sql-editor')body=sqlPage(u,project,br);
    else if(path.section==='tables')body=tablesPage(u,project,br);
    else if(path.section==='monitoring')body=metricsPage(u,project,br);
    else if(path.section==='data-api')body=dataApiPage(u,project,br);
    else if(path.section==='restore')body=restorePage(u,project,br);
    else if(path.section==='genie')body=`<section class="lb-page">${branchCrumb(project,br)}${unavailable()}</section>`;
    else body=missing('lakebase.missing.page');
   }
  }
 }
 return `<button class="skip" data-a="skip">${esc(t('lakebase.skip'))}</button><div class="lb-shell${u.collapsed?' nav-collapsed':''}${u.nav?' nav-open':''}">${topbar()}${sidebar(u,path,project)}${u.nav?`<button class="lb-scrim" data-a="lbNav" aria-label="${esc(t('lakebase.nav.close'))}"></button>`:''}<main id="main-content" class="lb-main" tabindex="-1" data-keep="page:lakebase:${esc(path.area)}:${esc(path.section||'')}">${body}</main>${u.menu?.type==='rowMenu'?rowMenu(u.menu):''}${u.menu?.type==='branchMenu'?branchRowMenu(u.menu):''}</div>`;
}
function rowMenu(menu){
 return `<div class="lb-pop lb-floating" role="menu" style="left:${Number(menu.x)||0}px;top:${Number(menu.y)||0}px"><a role="menuitem" class="lb-pop-item" href="${lbHref(menu.id)}">${li('dashboard',16)}<span>${esc(t('lakebase.nav.dashboard'))}</span></a><a role="menuitem" class="lb-pop-item" href="${lbHref(menu.id,'branch',DEFAULT_BRANCH,'sql-editor')}">${li('sql',16)}<span>${esc(t('lakebase.nav.sqlEditor'))}</span></a><a role="menuitem" class="lb-pop-item" href="${lbHref(menu.id,'settings')}">${li('settings',16)}<span>${esc(t('lakebase.nav.settings'))}</span></a></div>`;
}
function branchRowMenu(menu){
 return `<div class="lb-pop lb-floating" role="menu" style="left:${Number(menu.x)||0}px;top:${Number(menu.y)||0}px"><button role="menuitem" class="lb-pop-item" data-a="lbBranchAsk" data-type="lbResetBranch" data-id="${esc(menu.id)}">${li('refresh',16)}<span>${esc(t('lakebase.branches.reset'))}</span></button><button role="menuitem" class="lb-pop-item" data-a="lbBranchAsk" data-type="lbDeleteBranch" data-id="${esc(menu.id)}">${li('trash',16)}<span>${esc(t('lakebase.branches.delete'))}</span></button></div>`;
}
