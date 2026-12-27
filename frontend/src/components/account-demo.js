import {esc} from '../core/utils.js';
import {ic as referenceIcon} from '../core/icons.js';
import {glyph} from '../core/dc-icons.js';
import {brandMark} from '../core/brand.js';
import {accountDemoText as baseText,accountDemoNav as nav,accountDemoViews as views,accountDemoTabs as tabs,accountDemoNetwork as network,accountDemoColumns as columns,accountDemoAttributes as attributes,accountDemoScopes as scopes,accountDemoFormTitles as formTitles,accountDemoCreateLabels as createLabels} from './account-demo-strings.js';
import {phrase, intlLocale,t as tr} from '../core/i18n.js';
import {legacyRows,LEGACY_MEASURES} from '../services/usage-dashboard.js';
import {sessionInfo} from '../core/session-info.js';
import {renderPlatformConfig,renderPlatformConfigDialog} from './platform-config.js';

// Account console (R5D): without example. Everything that appears comes from the server (session, GET /v1/installation,
// GET /v1/account and APIs of each area, loaded by actions/account-demo.js); which the installation does not have output "—".
let t=baseText;
const STATE_LABEL={ready:'Running',installing:phrase('Provisioning'),maintenance:phrase('Maintenance'),degraded:phrase('Degraded'),failed:phrase('Failed')};
const when=iso=>{const d=new Date(iso);return Number.isFinite(d.getTime())?d.toLocaleString(intlLocale(),{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}):'—';};
// What Datacube does not have (region, cloud plan) appears as "—"; what the session has not yet brought either.
const textOf=(w={})=>{const install=w?.install||{},state=install.state;return {...baseText,
 ...(typeof w?.name==='string'&&w.name?{workspace:w.name,account:w.name}:{}),sampleUrl:w?.url?String(w.url):'—',...(w?.email?{user:w.email,email:w.email,name:w.email}:{}),
 workspaceId:typeof w?.id==='string'&&w.id?w.id:'—',stateRaw:state||'',accountId:typeof w?.accountId==='string'&&w.accountId?w.accountId:'—',metastore:install.storage?.catalog||'—',created:install.installedAt?when(install.installedAt):'—',running:state?(STATE_LABEL[state]||state):baseText.running,
 workspaceRunning:state&&state!=='ready'?phrase`Workspace is ${String(STATE_LABEL[state]||state).toLowerCase()}.`:baseText.workspaceRunning};};
export const newAccountDemoState=()=>({view:'W01',query:'',sort:null,descending:false,modal:null,modalQuery:'',collapsed:false,menu:false,page:0});
// Public documentation of Datacube: "Learn more" of each area opens the page that handles it in another tab.
export const ACCOUNT_DOCS='https://datacube.hypercubelabs.xyz/docs/';
const DOC_PATH={workspaces:'getting-started/installation/',catalog:'features/catalog/',usage:'operate/monitoring/',identity:'operate/users-and-access/',security:'concepts/access-and-audit/',cloud:'operate/configuration/',previews:'resources/release-notes/',settings:'operate/configuration/'};
let section='workspaces';
export const PAGE_SIZE=20;
// Equivalents confirmed by the fingerprint of the visible SVGs of Account Console.
const glyphs={Workspace:'gateway',navigation:'panel',Catalog:'catalog',Quiver:'line-chart',users:'users',shield:'govern',lock:'lock',cloud:'sliders',settings:'gear',preview:'gift',list:'list',edit:'edit',check:'check',close:'close',chevron:'chev-down',Search:'search',external:'external',more:'menu',comment:'chat',copy:'copy',Info:'info',help:'help',ok:'check-solid',off:'minus',warn:'warn'};
const ic=name=>glyphs[name]?`<span class="icon" aria-hidden="true">${glyph(glyphs[name])}</span>`:referenceIcon(name);
const cell=(html,sort='')=>({html,sort});
const button=(label,action=null,value='',cls='')=>`<button type="button" class="ac-btn ${cls}" ${action?`data-a="${action}" data-value="${esc(value)}"`:`disabled title="${esc(t.unavailable)}"`}>${esc(label)}</button>`;
const go=(label,view,cls='')=>button(label,view?'acNavigate':null,view||'',cls);
const link=(label,view)=>cell(`<button type="button" class="ac-link" data-a="acNavigate" data-value="${esc(view)}">${esc(label)}</button>`,label);
const open=()=>cell(`<button type="button" class="ac-link ac-open" data-a="acOpenWorkspace" title="${esc(t.workspace)}">${esc(t.open)} ${ic('external')}</button>`,t.open);
const chip=value=>`<span class="ac-chip">${esc(value)}</span>`;
const chipOk=value=>`<span class="ac-chip ac-chip-ok">${ic('ok')} ${esc(value)}</span>`;
const info=()=>`<span class="ac-info" aria-hidden="true">${ic('Info')}</span>`;
const req=label=>esc(label).replace(/^\* /,'<b class="ac-req" aria-hidden="true">*</b> ').replace(/ \*$/,' <b class="ac-req" aria-hidden="true">*</b>');
const state=(label,off=false)=>`<span class="ac-state">${off?ic('off'):''}${esc(label)}</span>`;
const check=(checked=false,label='')=>`<label class="ac-check"><input type="checkbox" ${checked?'checked':''} disabled>${esc(label)}</label>`;
const toggle=(checked=false,label='')=>`<span class="ac-toggle-wrap">${label?esc(label):''}<button type="button" class="ac-switch" role="switch" aria-checked="${checked}" aria-label="${esc(label||t.unavailable)}" disabled><span></span></button></span>`;
const select=(label,cls='')=>`<select class="ac-select ${cls}" aria-label="${esc(label)}" disabled><option>${esc(label)}</option></select>`;
const input=(label,value='',type='text',placeholder='')=>`<label class="ac-field"><span>${req(label)}</span><input type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" readonly aria-readonly="true"></label>`;
const fieldHint=(label,hint,value='',placeholder='')=>`<div class="ac-form-field">${input(label,value,'text',placeholder)}${hint?`<p>${esc(hint)}</p>`:''}</div>`;
const external=(label,href,cls='ac-link')=>`<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)} ${ic('external')}</a>`;
const docs=(area=section)=>ACCOUNT_DOCS+(DOC_PATH[area]||'');
// Feature enablement (T05): the switch only turns on if the feature exists in this installation and the person is Account admin; the rest is disabled with the reason.
const featureRow=(u,key,title,help,extra='')=>{
 const item=u.features?.items?.find(x=>x.key===key),mine=!!u.account?.roles?.includes('account_admin');
 const on=!!item?.available&&mine&&!u.busy,why=!item?t.unavailable:!item.available?phrase(item.reason||t.notInInstallation):!mine?t.featureNeedsAdmin:'';
 const sw=`<span class="ac-toggle-wrap"><button type="button" class="ac-switch" role="switch" aria-checked="${!!item?.enabled}" aria-label="${esc(title)}" ${on?`data-a="acFeature" data-value="${key}"`:`disabled title="${esc(why)}"`}><span></span></button></span>`;
 const notes=(key==='volume_download'?`<p>${esc(t.downloadNote)}</p>`:'')+(item&&!item.available?`<p class="ac-description" data-feature-unavailable>${esc(phrase(item.reason||t.notInInstallation))}</p>`:'')+extra;
 return row(title,help,sw,notes);
};
// Account resources, in the order of Feature enablement; the Previews tab lists those that have pre-phase (the server says which) with the same switch.
const featureDefs=()=>[['personal_compute',t.personalCompute,t.personalComputeHelp],['web_terminal',t.webTerminal,t.webTerminalHelp],['predictive_optimization',t.predictive,t.predictiveHelp],['volume_download',t.download,t.downloadHelp],['tess',t.tess,t.tessHelp]];
const PHASES={public_preview:'publicPreview',beta:'beta'};
const previews=u=>{
 const q=(u.query||'').toLowerCase(),items=u.features?.items||[];
 const rows=featureDefs().filter(([key])=>PHASES[items.find(x=>x.key===key)?.phase]).filter(([key,a,b])=>(!u.phase||items.find(x=>x.key===key).phase===u.phase)&&(!q||(a+' '+b).toLowerCase().includes(q)));
 const options=['public_preview','beta'].map(p=>`<option value="${p}"${u.phase===p?' selected':''}>${esc(t[PHASES[p]])}</option>`).join('');
 const phase=`<select class="ac-select" aria-label="${esc(t.phase)}" data-in="acPhase"><option value="">${esc(t.phase)}</option>${options}</select>`;
 const body=rows.length?rows.map(([key,a,b])=>featureRow(u,key,a,b,`<p class="ac-description">${chip(t[PHASES[items.find(x=>x.key===key).phase]])} ${external(t.documentation,new URL('operate/configuration/',sessionInfo.docsUrl()).href)}</p>`)).join(''):`<div class="ac-empty"><h3>${esc(t.noPreviews)}</h3></div>`;
 return `<div class="ac-previews">${heading(nav[6][1])}${hint(t.previewsHelp)}${liveStatus(u)}<div class="ac-toolbar">${toolbar(u,{placeholder:t.filterPreviews})}${phase}</div><div class="ac-settings-page">${u.loading&&!u.features?'':body}</div></div>`;
};
const na=body=>`<p class="ac-description ac-not-applicable" role="note" data-not-applicable>${esc(body)}</p>`;
const hint=(body,learn=true)=>`<p class="ac-description">${esc(body)} ${learn?external(t.learn,docs()):''}</p>`;
// Copy a real value (address, account ID, metastore ID). No value, the button is turned off.
const copyButton=(label,value)=>`<button type="button" class="ac-icon" ${value&&value!=='—'?`data-a="acCopy" data-value="${esc(value)}"`:'disabled'} aria-label="${esc(label)}">${ic('copy')}</button>`;
const tabsHtml=(items,view)=>`<div class="ac-tabs" role="tablist">${items.map(([id,label])=>`<button type="button" role="tab" ${id?`data-a="acNavigate" data-value="${id}"`:`disabled title="${esc(t.outside)}"`} aria-selected="${id===view||id==='S01'&&/^S0[1-4]$/.test(view)||id==='T02'&&view==='T03'||id==='U02'&&/^U0[34]$/.test(view)}">${esc(label)}</button>`).join('')}</div>`;
const breadcrumb=(label,view,last='')=>`<nav class="ac-crumb" aria-label="${esc(t.console)}">${go(label,view,'ac-link')}<span>›</span>${esc(last)}<span>›</span></nav>`;
const workspaceRows=()=>[[link(t.workspace,'W03'),t.running,t.premium,t.region,cell(`<em>${esc(t.default)}</em>`,t.default),cell(`<em>${esc(t.serverless)}</em>`,t.serverless),t.created,link(t.metastore,'C02'),open()]];
// Real account workspaces (GET/POST/PATCH /v1/account/workspaces): Account admin only writes; others see everything for reading, with motive.
const wsMine=u=>!!u.account?.roles?.includes('account_admin');
const wsEditable=u=>wsMine(u)&&!u.ws?.readOnly;
const wsStateText=x=>typeof x?.state==='string'&&x.state?phrase(x.state[0].toUpperCase()+x.state.slice(1)):'—';
const wsSelected=u=>{const items=u.ws?.items||[];return items.find(x=>x.workspaceId===u.wsId)||(u.wsId?null:items.find(x=>x.workspaceId===u.workspace?.id))||null;};
const wsGate=(u,label,action,value='',cls='')=>wsEditable(u)&&!u.busy?button(label,action,value,cls):`<button type="button" class="ac-btn ${cls}" disabled title="${esc(wsEditable(u)?t.loading:t.wsReadOnly)}">${esc(label)}</button>`;
const wsStatus=u=>(u.wsError?`<p class="ac-description ac-live-error" role="alert">${esc(u.wsError)}</p>`:u.wsLoading?`<p class="ac-description" role="status">${esc(t.loading)}</p>`:'')+(u.wsNotice?`<p class="ac-description" role="status">${esc(u.wsNotice)}</p>`:'')+(u.ws&&!wsEditable(u)&&u.account?`<p class="ac-description" role="status">${esc(t.wsReadOnly)}</p>`:'')+(u.ws?.fallback?`<p class="ac-description" role="status">${esc(t.wsFallback)}</p>`:'');
const wsOpenCell=(u,x)=>x.member?cell(`<button type="button" class="ac-link ac-open" data-a="acWsOpen" data-value="${esc(x.workspaceId)}" title="${esc(x.name)}">${esc(t.open)} ${ic('external')}</button>`,t.open)
 :cell(wsEditable(u)&&!u.busy?`<button type="button" class="ac-link" data-a="acWsOpen" data-value="${esc(x.workspaceId)}">${esc(t.wsAssignMe)}</button>`:`<button type="button" class="ac-link" disabled title="${esc(wsMine(u)?t.loading:t.wsReadOnly)}">${esc(t.wsAssignMe)}</button>`,t.wsAssignMe);
const wsListRows=u=>(u.ws?.items||[]).map(x=>[cell(`<button type="button" class="ac-link" data-a="acWsDetail" data-value="${esc(x.workspaceId)}">${esc(x.name)}</button>${x.member?' '+chip(t.wsMember):''}`,x.name),wsStateText(x),t.premium,t.region,cell(`<em>${esc(t.default)}</em>`,t.default),cell(`<em>${esc(t.serverless)}</em>`,t.serverless),cell(esc(x.createdAt?when(x.createdAt):'—'),x.createdAt||''),link(t.metastore,'C02'),wsOpenCell(u,x)]);

// A column title can be text or {html} (such as the selection column, only for screen reader); it does not order.
function table(headings,rows,u,{empty=t.empty,search=true,extra=false,sortable=true,resizable=false,paged=false}={}){
 const value=v=>typeof v==='object'?v.sort:String(v??'');
 let filtered=search?rows.filter(row=>row.some(v=>value(v).toLowerCase().includes((u.query||'').toLowerCase()))):rows;
 if(sortable&&u.sort!==null&&u.sort!==undefined){const index=Math.min(headings.length-1,Math.max(0,Number(u.sort)||0));filtered=[...filtered].sort((a,b)=>value(a[index]).localeCompare(value(b[index]))*(u.descending?-1:1));}
 const total=filtered.length,page=paged?pageOf(u,total):0;
 if(paged)filtered=filtered.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE);
 const widths=resizable&&Array.isArray(u.columnWidths)&&u.columnWidths.length===headings.length+1&&u.columnWidths.every(n=>Number.isFinite(n)&&n>=80&&n<=600)?u.columnWidths:null;
 const title=(label,i)=>typeof label==='object'?label.html:sortable&&label?`<button type="button" data-a="acSort" data-value="${i}" title="${esc(t.sort)}">${esc(label)}${u.sort===i?(u.descending?' ↓':' ↑'):''}</button>`:label===''&&u.modal==='C04'?`<label class="ac-check ac-check-all"><input type="checkbox" aria-label="${esc(t.selectAll)}" disabled></label>`:esc(label);
 return `<div class="ac-table-scroll"><table class="ac-table" ${widths?`style="width:${widths.reduce((a,b)=>a+b,0)}px"`:''}><thead><tr>${headings.map((label,i)=>`<th scope="col" ${widths?`style="width:${widths[i]}px"`:''} ${u.sort===i?`aria-sort="${u.descending?'descending':'ascending'}"`:''}>${title(label,i)}${resizable?`<button type="button" class="ac-column-resize" data-ac-resize="${i}" aria-label="${esc(t.resize)}" title="${esc(t.resize)}"></button>`:''}</th>`).join('')}${extra?`<th ${widths?`style="width:${widths.at(-1)}px"`:''}></th>`:''}</tr></thead><tbody>${filtered.map(row=>`<tr>${row.map(v=>`<td>${typeof v==='object'?v.html:esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>${filtered.length?'':`<div class="ac-empty"><span class="ac-empty-symbol" aria-hidden="true">${ic('list')}</span><h3>${esc(empty)}</h3>${u.query?`<p>${esc(t.emptyHint)}</p>`:''}</div>`}</div>${paged?pager(u,total):''}`;
}
// PAGE_SIZE pages lines, such as reference lists; the current page never goes past the last one.
const pageOf=(u,total)=>Math.max(0,Math.min(Number.isInteger(u.page)?u.page:0,Math.ceil(total/PAGE_SIZE)-1));
function pager(u,total){
 const page=pageOf(u,total),pages=Math.max(1,Math.ceil(total/PAGE_SIZE));
 const step=(label,dir,on)=>`<button type="button" class="ac-btn" ${on?`data-a="acPage" data-value="${dir}"`:'disabled'}>${esc(label)}</button>`;
 return `<footer class="ac-pagination">${step('‹ '+t.previous,'prev',page>0)}<span class="ac-total">${esc(tr('acc.page',{page:page+1,pages}))}</span>${step(t.next+' ›','next',page<pages-1)}</footer>`;
}
function toolbar(u,{placeholder=t.search,create,form,action=null,admins=false,total=false,createOff=''}={}){
 return `<div class="ac-toolbar"><label class="ac-search"><input type="search" value="${esc(u.query)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" data-in="acFilter" data-focus="ac-search" autocomplete="off">${ic('Search')}</label>${admins?`<label class="ac-admin-filter"><input type="checkbox" data-in="acAdminFilter" ${u.admins?'checked':''}>${esc(t.onlyAdmins)}</label>`:''}${total?`<span class="ac-total">${esc(total)} ${esc(t.total)}</span>`:''}${create?(createOff?`<button type="button" class="ac-btn ac-primary ac-toolbar-end" disabled title="${esc(createOff)}">${esc(create)}</button>`:button(create,form?'acForm':action,form||'','ac-primary ac-toolbar-end')):''}</div>`;
}
const heading=(title,actions='',afterTitle='',leading='')=>`<div class="ac-heading"><div class="ac-heading-title"><h1 tabindex="-1" data-focus="ac-title">${esc(title)}</h1>${afterTitle}</div><span class="ac-heading-actions">${leading}<button type="button" class="ac-feedback" data-a="acFeedback">${ic('comment')}${esc(t.feedback)}</button>${actions}</span></div>`;
const details=(title,rows)=>`<aside class="ac-about"><h3>${esc(title)}</h3><dl>${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></aside>`;
function panel(title,body,{edit=false,form=null,key=''}={}){
 return `<section class="ac-panel"><header>${button(title,'acPanel',key,'ac-panel-title')}${edit?`<button type="button" class="ac-icon" ${form?`data-a="acForm" data-value="${form}"`:`disabled title="${esc(t.cloudOnly)}"`} aria-label="${esc(t.edit+' '+title)}">${ic('edit')}</button><button type="button" class="ac-icon" data-a="acWorkspaceDetails" aria-label="${esc(t.moreDetails)}">${ic('Info')}</button>`:''}<button type="button" class="ac-icon" data-a="acPanel" data-value="${esc(key)}" aria-expanded="true" aria-label="${esc(title)}">${ic('chevron')}</button></header><div class="ac-panel-body" data-ac-panel="${esc(key)}">${body}</div></section>`;
}
const kv=(label,value)=>`<div class="ac-kv"><span>${esc(label)}</span><div>${value}</div></div>`;
const row=(title,description,control,extra='',learn=true)=>`<section class="ac-setting-row"><div><h3>${esc(title)}</h3>${description?hint(description,learn):''}${extra}</div><div class="ac-setting-control">${control}</div></section>`;
// Workspace label (/v1/workspace-settings label field, administrator only) and Actions: Open and Copy ID/URL menu work; cloud is turned off.
const labelOf=u=>u.settings?.label??u.workspace?.label??null;
function workspaceLabel(u){
 const l=labelOf(u),on=!!u.settings&&!u.busy;
 return `<span class="ac-title-label${l?' workspace-tag':''}" ${l?`data-color="${esc(l.color)}"`:''}>${esc(l?l.text:t.noLabel)}</span><button type="button" class="ac-icon" ${on?'data-a="acForm" data-value="WL"':`disabled title="${esc(t.labelNeedsAdmin)}"`} aria-label="${esc(t.editLabel)}">${ic('edit')}</button>`;
}
function workspaceActions(u){
 const off=[t.editComputeAction,t.editNetworkingAction,t.editStorageAction].map(x=>`<button type="button" class="ac-btn" role="menuitem" disabled title="${esc(t.cloudOnly)}">${esc(x)}</button>`).join('');
 const menu=u.wsMenu?`<div class="ac-row-menu" role="menu">${button(t.open,'acOpenWorkspace')}${button(t.copyIdUrl,'acWorkspaceCopy')}${off}</div>`:'';
 return `<span class="ac-row-actions"><button type="button" class="ac-icon" data-a="acWsMenu" aria-haspopup="menu" aria-expanded="${!!u.wsMenu}" aria-label="${esc(t.actions)}">${ic('kebab')}</button>${menu}</span>`;
}
function workspace(u){
 if(u.view==='W01')return heading(nav[0][1])+wsStatus(u)+toolbar(u,{placeholder:t.filterWorkspace,create:createLabels.W01,form:'W02',createOff:wsEditable(u)&&!u.busy?'':(wsMine(u)?t.loading:t.wsReadOnly)})+table(columns.workspace,u.ws?wsListRows(u):workspaceRows(),u,{extra:true,sortable:false,resizable:true});
 const sel=u.ws?wsSelected(u):null,here=!sel||sel.workspaceId===u.workspace?.id;
 const wsButtons=sel?(sel.member?`<button type="button" class="ac-btn ac-primary ac-open" data-a="acWsOpen" data-value="${esc(sel.workspaceId)}">${esc(t.open+' '+t.workspaceType.toLowerCase())} ${ic('external')}</button>`:wsGate(u,t.wsAssignMe,'acWsAssign',sel.workspaceId,'ac-primary'))+wsGate(u,t.wsRename,'acForm','WR')+wsGate(u,t.wsDeleteAction,'acForm','WX','ac-danger-text'):`<button type="button" class="ac-btn ac-primary ac-open" data-a="acOpenWorkspace">${esc(t.open+' '+t.workspaceType.toLowerCase())} ${ic('external')}</button>`;
 const head=breadcrumb(nav[0][1],'W01',sel?.name||t.workspace)+heading(sel?.name||t.workspace,u.view==='W03'?wsButtons:'',u.view==='W03'&&here?workspaceLabel(u):'',u.view==='W03'&&here?workspaceActions(u):'')+tabsHtml(tabs.workspace,u.view);
 if(u.view==='W04')return head+`<p class="ac-description ac-permission-help">${esc(t.assignHelp.split('Users & Groups')[0])}${go(t.usersGroups,'I01','ac-link')}${esc(t.assignHelp.split('Users & Groups')[1])}</p>`+liveStatus(u)+toolbar(u,{create:createLabels.W04})+table(columns.permissions,livePermissions(u),u,{paged:true});
 if(u.view==='W06')return head+na(t.naCompliance)+row(t.compliance,t.complianceHint,button(t.configure)+state(t.disabled),`<p class="ac-supported"><button type="button" class="ac-link" disabled>${esc(t.supportedRegions)} ${ic('external')}</button></p>`)+row(t.geography,t.geographyHint,toggle(false,t.disabled));
 return head+wsStatus(u)+na(t.naWorkspaceCloud)+`<div class="ac-detail-grid"><div><div class="ac-url"><span class="ac-status">${ic('check')} ${esc(sel?wsStateText(sel):t.running)}</span><span>${esc(t.sampleUrl)}</span><button type="button" class="ac-icon" data-a="acWorkspaceCopy" aria-label="${esc(t.copyWorkspace)}">${ic('copy')}</button><button type="button" class="ac-icon" data-a="acOpenWorkspace" aria-label="${esc(t.open)}">${ic('external')}</button></div>${panel(t.compute,kv(t.serverlessCompute,chipOk(t.enabled)),{edit:true,key:'compute'})}${panel(t.storage,kv(t.workspaceStorage,esc(t.managedStorage))+kv(t.metastoreLabel,link(t.metastore,'C02').html),{edit:true,key:'storage'})}${panel(t.networking,`<h4>${esc(t.connectivity)}</h4>`+kv(t.ncc,esc(t.none))+kv(t.workspaceUrl,esc(t.sampleUrl))+`<h4>${esc(t.policies)}</h4>`+kv(t.networkPolicy,esc(t.defaultPolicy))+kv(t.privateAccess,esc(t.none)),{edit:true,key:'network'})}</div>${details(t.aboutWorkspace,[[t.regionLabel,t.region],[t.tier,t.premium],[t.federation,'—'],[t.createdLabel,sel?.createdAt?when(sel.createdAt):t.created],[t.workspaceStatus,sel?wsStateText(sel):t.workspaceRunning]])}</div>`;
}
// Catalog with session: the metastore is the Iceberg catalog of this installation (GET /v1/installation › storage), one; the
// catalogs inside it come from GET /v1/catalogs. Without online storage, the list is empty. Create another does not exist here.
// App connections with session: the applications that log in to this installation (GET /v1/installation › signInApps).
const liveApps=u=>(u.workspace?.install?.signInApps||[]).map(app=>[app.name,t.workspace,t.created,app.clientId,cell(chipOk(t.active),t.active)]);
// Workspace permissions with session: real workspace groups and people (the same as User management). Who is
// admin (and admin group) appears as Admin; the others, as User. Giving access is by User management (invitation and groups).
const livePermissions=u=>[...(u.groups||[]).filter(g=>!g.deleted).map(g=>{const role=g.id==='admin'?t.workspaceAdmin:t.userRole;return [link(g.name,'I07'),t.group,cell(chip(role),role)];}),...(u.users||[]).filter(x=>x.active!==false).map(x=>{const role=x.workspaceAdmin?t.workspaceAdmin:t.userRole;return [cell(`<button type="button" class="ac-link" data-a="acUser" data-value="${esc(x.id)}">${esc(x.email||x.displayName)}</button>`,x.email||x.displayName),t.userType,cell(chip(role),role)];})];
// Admin & Sharing (GET/PATCH /v1/metastore): owner, admins, OpenSharing and recipient token time; read only without permission.
const actorName=(u,p)=>{const id=p?.id;if(!id)return '—';const hit=p.kind==='group'?(u.groups||[]).find(x=>x.id===id):p.kind==='service'?(u.principals||[]).find(x=>x.id===id):(u.users||[]).find(x=>x.id===id);return hit?(hit.displayName||hit.email||hit.name||id):id;};
export const ownerChoices=u=>[...(u.users||[]).filter(x=>x.active!==false).map(x=>['human',x.id,x.displayName||x.email||x.id]),...(u.principals||[]).filter(x=>x.active!==false).map(x=>['service',x.id,x.name||x.id]),...(u.groups||[]).map(x=>['group',x.id,x.name||x.id])];
function sharingBody(u){
 const ms=u.ms?.item,off=!ms||u.msReadOnly||u.busy;
 const notice=u.msNotice?`<p class="ac-description ac-live-error" role="alert">${esc(u.msNotice)}</p>`:u.msReadOnly?`<p class="ac-description" role="status">${esc(t.msReadOnly)}</p>`:'';
 if(!ms)return notice+(u.loading?`<p class="ac-description" role="status">${esc(t.loading)}</p>`:`<p class="ac-description">${esc(u.ms?.error||t.msLoadFailed)}</p>`);
 const admins=(ms.admins||[]).map(a=>chip(actorName(u,a))).join(' ')||esc(t.msNone);
 const owner=esc(actorName(u,ms.owner))+' '+`<button type="button" class="ac-btn" ${off?'disabled':'data-a="acMsOwner"'}>${esc(t.msChange)}</button>`;
 const sw=`<span class="ac-toggle-wrap">${esc(t.openSharingHint)}<button type="button" class="ac-switch" role="switch" aria-checked="${!!ms.externalSharingEnabled}" aria-label="${esc(t.openSharing)}" ${off?'disabled':'data-a="acMsSharing"'}><span></span></button></span>`;
 const secs=u.msLifetime??String(ms.recipientTokenLifetimeSeconds);
 const life=`<input type="number" class="ac-select" min="1" max="31536000" step="1" value="${esc(secs)}" aria-label="${esc(t.msLifetime)}" data-in="acMsLifetime" ${off?'disabled':''}> <button type="button" class="ac-btn" ${off?'disabled':'data-a="acMsLifetimeSave"'}>${esc(t.msLifetimeSave)}</button>${u.msLifetimeError?`<p class="ac-description ac-live-error" role="alert">${esc(u.msLifetimeError)}</p>`:''}`;
 const auto=`<label class="ac-check"><input type="checkbox" disabled title="${esc(t.msAutoAssignHint)}">${esc(t.autoAssign)}</label><p class="ac-description">${esc(t.msAutoAssignHint)}</p>`;
 return notice+kv(t.msOwner,owner)+kv(t.msAdmins,admins)+kv(t.openSharing,sw)+kv(t.msLifetime,life)+kv(t.assignment,auto);
}
function liveCatalog(u){
 const store=u.workspace?.install?.storage||null;
 // Own installation: the storage speaks the S3 protocol, but stays on this machine; it does not show "s3://" or region, which
 // would make it look like AWS. In AWS in fact (provider 'aws'), shows the path and region as the reference.
 const local=store&&store.provider!=='aws',folder=store?String(store.root).replace(/^s3:\/\//,''):'';
 const region=local?'—':store?.region;
 const where=local?cell(`${esc(t.localStorage)}<br><small>${esc(folder)}</small>`,t.localStorage+' '+folder):store?.root;
 if(u.view==='C01')return heading(nav[1][1])+`<h2 class="ac-subheading">${esc(t.metastores)}</h2>`+hint(t.metastoreHelp)+toolbar(u,{placeholder:t.filterMetastores,create:createLabels.C01})+table(columns.metastores,store?[[link(store.catalog,'C02'),region,where,t.created,t.created]]:[],u,{empty:t.noMetastores});
 if(!store)return breadcrumb(nav[1][1],'C01','')+`<p class="ac-description">${esc(t.noMetastores)}</p>`;
 const names=Array.isArray(u.catalogs)?u.catalogs:[];
 const list=u.loading?`<p class="ac-description" role="status">${esc(t.loading)}</p>`:names.length?names.map(chip).join(' '):esc(t.noCatalogs);
 return breadcrumb(nav[1][1],'C01',store.catalog)+heading(store.catalog)+tabsHtml([['C02',views.C02[1]]],u.view)+(u.error?liveStatus(u):'')+`<div class="ac-detail-grid"><div>${panel(t.storage,(local?kv(t.storageLocation,esc(t.localStorage))+kv(t.folderLabel,esc(folder)):kv(t.s3,esc(store.root)))+kv(t.catalogsLabel,list)+`<p class="ac-description">${esc(t.msStorageHint)}</p>`,{key:'storage'})}${panel(nav[0][1],kv(nav[0][1],chip(t.workspace)),{key:'workspaces'})}${panel(t.sharing,sharingBody(u),{key:'sharing'})}</div>${details(t.aboutMetastore,[[t.createdLabel,t.created],[t.regionLabel,region],[t.metastoreId,store.catalog]])}</div>`;
}
function catalog(u){
 if(u.view!=='C03')return liveCatalog(u);
 // Create another metastore does not exist in an installation (an Iceberg catalog per installation): the form is unsuppended.
 if(u.view==='C03')return breadcrumb(nav[1][1],'C01',createLabels.C01)+heading(createLabels.C01)+na(t.naMetastore)+`<div class="ac-form-page">${panel(t.basics,fieldHint(t.nameLabel+' *','','',t.metastorePlaceholder)+`<label class="ac-field">${esc(t.regionLabel+' *')}${select(t.selectRegion)}</label>`,{key:'basics'})}${panel(t.storage,fieldHint(t.s3,t.storageHint,'',t.s3Placeholder)+fieldHint(t.iam,t.iamHint,'',t.arnPlaceholder),{key:'storage'})}${panel(t.assignOptional,kv(nav[0][1],select(t.selectCloud)),{key:'assign'})}<footer>${go(t.cancel,'C01')}${button(createLabels.C01,null,'','ac-primary')}</footer></div>`;
}
// Real users and groups (DAT-168): the actions load through the owner API (identity-api) and store in u.users/u.groups.
const liveStatus=u=>u.error?`<p class="ac-description ac-live-error" role="alert">${esc(u.error)}</p>`:u.loading?`<p class="ac-description" role="status">${esc(t.loading)}</p>`:'';
const liveInput=(label,name,{type='text',placeholder='',focus=''}={})=>`<label class="ac-field"><span>${req(label)}</span><input type="${type}" name="${name}" placeholder="${esc(placeholder)}" autocomplete="off" ${focus?`data-focus="${focus}"`:''}></label>`;
const groupNames=(u,user)=>(user.groups||[]).map(id=>(u.groups||[]).find(g=>g.id===id)?.name||id);
function liveUser(u){
 const user=(u.users||[]).find(x=>x.id===u.userId);
 if(!user)return breadcrumb(tabs.identity[0][1],'I01','')+liveStatus(u)+`<p class="ac-description">${esc(t.userMissing)}</p>`;
 const head=breadcrumb(tabs.identity[0][1],'I01',user.displayName)+heading(user.displayName)+tabsHtml(tabs.user,u.view)+liveStatus(u);
 if(u.view==='I04')return head+rolesTable(u,user);
 if(u.view==='I09')return head+table(columns.attributes,attributes.map(key=>[key,'–']),u,{search:false});
 const groups=groupNames(u,user);
 return head+`<div class="ac-user-form"><p><strong>${esc(t.id)}</strong></p><p>${esc(user.id)}</p><p><strong>${esc(t.emailLabel)}</strong></p><p>${esc(user.email||'—')}</p><p><strong>${esc(t.nameLabel)}</strong></p><p>${esc(user.displayName)}</p><p><strong>${esc(t.status)}</strong></p><p>${esc(user.active?t.active:t.deactivated)}</p><p class="ac-description">${esc(t.identityFromLogin)}</p><h3>${esc(t.parentGroups)}</h3>${groups.length?groups.map(name=>chip(name)).join(' '):esc(t.none)}</div>`;
}
// Roles (ACC-05), as in the reference: Account admin is the installation administrator (GET/PUT/DELETE /v1/account/roles);
// only who is already Account admin changes. Marketplace admin follows the same path when the server says it is attributable;
// Billing admin brings the reason to the server and stays off.
// Workspace admin continues here: it is the admin group of workspace (the only one of this installation).
function rolesTable(u,user){
 const list=u.accountRoles,items=list?.items||[],own=(u.account?.roles||[]).includes('account_admin');
 const def=role=>(list?.roles||[]).find(r=>r.role===role);
 const locked=!list?(u.rolesError||tr('acc.roles.onlyAccountAdmin')):null;
 const sw=(checked,label,action,on,why='')=>`<span class="ac-toggle-wrap"><button type="button" class="ac-switch" role="switch" aria-checked="${checked}" aria-label="${esc(label)}" ${on?`data-a="${action}" data-value="${esc(user.id)}"`:`disabled${why?` title="${esc(why)}"`:''}`}><span></span></button></span>`;
 const reason=role=>def(role)?.reason||locked;
 const note=text=>text?`<p class="ac-description">${esc(text)}</p>`:'';
 const has=role=>items.some(x=>x.subjectId===user.id&&x.role===role);
 const assignable=role=>own&&!!def(role)?.assignable&&!u.busy;
 const rows=[
  [cell(sw(has('account_admin'),t.admin,'acAccountRole',own&&!!list&&!u.busy,locked)),t.admin,cell(esc(t.roleAdmin)+note(locked),t.roleAdmin)],
  [cell(sw(!!user.workspaceAdmin,t.workspaceAdminRole,'acUserAdmin',u.canManage&&!u.busy)),t.workspaceAdminRole,t.roleWorkspaceAdmin],
  [cell(sw(has('marketplace_admin'),t.marketplaceAdmin,'acMarketplaceRole',assignable('marketplace_admin'),reason('marketplace_admin'))),t.marketplaceAdmin,cell(esc(t.roleMarketplace)+note(def('marketplace_admin')?.reason),t.roleMarketplace)],
  [cell(sw(false,t.billingAdmin,'',false,reason('billing_admin'))),t.billingAdmin,cell(esc(t.roleBilling)+note(def('billing_admin')?.reason),t.roleBilling)]];
 return table(columns.roles,rows,u,{search:false,sortable:false});
}
// Token report (ACC-09), as in the reference: filters by main, type, workspace, creation, validity and last use;
// Export generates CSV from what is filtered; mark and Remake revokes. The administrator sees tokens from all workspace
// (GET /v1/workspace-tokens); those who do not manage only sees themselves (GET /v1/access-tokens).
const DAY=864e5;
export const TOKEN_RANGES={created:[7,30,90],expires:[7,30,90],lastUsed:[7,30,90]};
const principalNames=u=>new Map([...(u.principals||[]).map(x=>[x.id,x.name]),...(u.users||[]).map(x=>[x.id,x.email||x.displayName])]);
const scopeText=s=>typeof s==='string'?s:`${s?.family}:${s?.access}`;
export function tokenRows(u,now=Date.now()){
 const f=u.tokenFilter||{},people=principalNames(u),q=(u.query||'').toLowerCase();
 const within=(iso,days,future)=>{const v=Date.parse(iso);return Number.isFinite(v)&&(future?v>=now&&v<=now+days*DAY:v<=now&&v>=now-days*DAY);};
 return (u.tokens||[]).map(x=>({...x,principal:people.get(x.subjectId)||x.principalName||x.subjectId,kind:x.subjectKind==='service'?'service':'user'})).filter(x=>{
  if(f.principal&&x.subjectId!==f.principal)return false;
  if(f.type&&x.kind!==f.type)return false;
  if(f.created&&!within(x.createdAt,Number(f.created),false))return false;
  if(f.expires&&!within(x.expiresAt,Number(f.expires),true))return false;
  if(f.lastUsed==='never'&&x.lastUsedAt)return false;
  if(f.lastUsed&&f.lastUsed!=='never'&&!(x.lastUsedAt&&within(x.lastUsedAt,Number(f.lastUsed),false)))return false;
  return !q||[x.name,x.principal,...(x.scopes||[]).map(scopeText)].some(v=>String(v??'').toLowerCase().includes(q));
 });
}
// CSV report. Cell starting with = + - @ wins an apostrophe, so the spreadsheet does not run formula.
const csvCell=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return /[",\r\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;};
export function tokenCsv(rows,workspace){
 const [token,principal,...rest]=columns.tokens;
 return [[token,principal,baseText.principalType,...rest],...rows.map(x=>[x.name,x.principal,x.kind==='service'?tr('acc.tokens.servicePrincipal'):baseText.userType,workspace,x.createdAt,x.expiresAt,x.lastUsedAt||'',(x.scopes||[]).map(scopeText).join(' ')])].map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
function liveTokens(u){
 const tokens=u.tokens||[],admins=new Set((u.users||[]).filter(x=>x.workspaceAdmin).map(x=>x.id));
 // Main inactive: user disabled or main service turned off (such as reference report).
 const inactive=new Set([...(u.users||[]).filter(x=>x.active===false).map(x=>x.id),...(u.principals||[]).filter(x=>x.active===false).map(x=>x.id)]);
 const counts=[[t.allWs,t.inactiveTokens,tokens.filter(x=>inactive.has(x.subjectId)).length],[t.allWs,t.noExpiry,tokens.filter(x=>!x.expiresAt).length],[t.allWs,t.adminTokens,tokens.filter(x=>admins.has(x.subjectId)).length]];
 const rows=tokenRows(u),f=u.tokenFilter||{},picked=new Set(u.tokenSelected||[]),chosen=rows.filter(x=>picked.has(x.id)).length;
 const people=[...new Map(tokens.map(x=>[x.subjectId,principalNames(u).get(x.subjectId)||x.principalName||x.subjectId])).entries()].sort((a,b)=>String(a[1]).localeCompare(String(b[1])));
 const pick=(field,label,options)=>`<select class="ac-select" aria-label="${esc(label)}" data-in="acTokenFilter" data-field="${field}"><option value="">${esc(label)}</option>${options.map(([value,text])=>`<option value="${esc(value)}"${String(f[field]??'')===String(value)?' selected':''}>${esc(text)}</option>`).join('')}</select>`;
 const days=(field,key)=>TOKEN_RANGES[field].map(n=>[n,tr(key,{n})]);
 const filters=pick('principal',t.principal,people)+pick('type',t.principalType,[['user',baseText.userType],['service',tr('acc.tokens.servicePrincipal')]])+pick('workspace',t.workspaceType,[[t.workspace,t.workspace]])+pick('created',t.createdLabel,days('created','acc.tokens.lastDays'))+pick('expires',t.expires,days('expires','acc.tokens.nextDays'))+pick('lastUsed',t.lastUsed,[...days('lastUsed','acc.tokens.lastDays'),['never',t.never]]);
 const select=x=>cell(`<label class="ac-check"><input type="checkbox" data-in="acTokenSelect" data-value="${esc(x.id)}" ${picked.has(x.id)?'checked':''} ${u.busy?'disabled':''} aria-label="${esc(tr('acc.tokens.select',{name:x.name}))}"></label>`,'');
 const body=rows.map(x=>[select(x),x.name,x.principal,t.workspace,cell(esc(when(x.createdAt)),x.createdAt),cell(esc(x.expiresAt?when(x.expiresAt):t.never),x.expiresAt||''),cell(esc(x.lastUsedAt?when(x.lastUsedAt):t.never),x.lastUsedAt||''),(x.scopes||[]).map(scopeText).join(', ')]);
 const act=(label,action,on,cls='')=>`<button type="button" class="ac-btn ${cls}" ${on?`data-a="${action}"`:'disabled'}>${esc(label)}</button>`;
 const actions=`<span>${esc(tr('acc.tokens.count',{count:rows.length}))}</span>${act(t.export,'acTokenExport',rows.length>0)}${act(chosen?tr('acc.tokens.revokeCount',{count:chosen}):t.revoke,'acTokenRevoke',chosen>0&&!u.busy,'ac-danger-text')}`;
 return `<div class="ac-token-stats">${counts.map(([scope,title,n])=>`<article><small>${esc(scope)}</small><p>${esc(title)}</p><strong>${n}</strong></article>`).join('')}</div><div class="ac-token-filter">${toolbar(u,{placeholder:t.filterTokens})}${filters}${actions}</div>${table([{html:`<span class="sr-only">${esc(tr('acc.tokens.selection'))}</span>`},...columns.tokens],body,u,{empty:t.noTokens,search:false,paged:true})}${tokens.length?'':`<p class="ac-center-note">${esc(t.noTokensHint)}</p>`}`;
}
// Real Preferences of those who open (GET/PUT /v1/preferences): changes and saves on time, as in the reference.
const prefSelect=(field,value,options,u,cls='')=>`<select class="ac-select ${cls}" aria-label="${esc(field==='theme'?t.theme:t.changeLanguage)}" data-in="acPreference" data-field="${field}" ${u.busy?'disabled':''}>${options.map(o=>`<option value="${esc(o.value)}"${o.value===value?' selected':''}>${esc(o.label)}</option>`).join('')}</select>`;
// Use › Consumption (GET /v1/usage): Real use per day and cost of Tess informed by the provider. Nothing in DCU.
const USAGE_METRICS=[['queries',phrase('Queries')],['queryMillis',phrase('Query time')],['computeHours',phrase('Compute hours')],['jobRuns',phrase('Job runs')],['tessCalls',phrase('Tess calls')],['tessTokens',phrase('Tess tokens')],['tessCostUsd',phrase('Tess cost (USD)')]];
const usageValue=(d,metric)=>metric==='tessTokens'?d.tessInputTokens+d.tessOutputTokens:metric==='tessCostUsd'?(d.tessCostUsd??0):d[metric]??0;
const fmtUsage=(metric,v)=>metric==='queryMillis'?(v>=3600000?(v/3600000).toFixed(1)+' h':v>=60000?(v/60000).toFixed(1)+' min':(v/1000).toFixed(1)+' s'):metric==='computeHours'?v.toFixed(2)+' h':metric==='tessCostUsd'?'$'+v.toFixed(v<1?4:2):Math.round(v).toLocaleString(intlLocale());
function usageChart(days,metric,label){
 const W=720,H=180,pad=28,max=Math.max(...days.map(d=>usageValue(d,metric)),0),bw=(W-pad)/days.length;
 const bars=days.map((d,i)=>{const v=usageValue(d,metric),h=max?Math.max(v?2:0,(H-pad)*v/max):0,x=pad+i*bw+1,y=H-pad-h;return `<g class="ac-usage-bar"><rect x="${(pad+i*bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H-pad}" fill="transparent"><title>${esc(d.date+': '+fmtUsage(metric,v))}</title></rect>${h?`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1,bw-2).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(4,bw/2).toFixed(1)}" class="ac-usage-mark"><title>${esc(d.date+': '+fmtUsage(metric,v))}</title></rect>`:''}</g>`;}).join('');
 return `<figure class="ac-usage-chart"><figcaption>${esc(label)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(phrase`${label} per day`)}"><line x1="${pad}" y1="${H-pad}" x2="${W}" y2="${H-pad}" class="ac-usage-axis"/><text x="${pad-4}" y="10" text-anchor="end" class="ac-usage-tick">${esc(fmtUsage(metric,max))}</text><text x="${pad-4}" y="${H-pad}" text-anchor="end" class="ac-usage-tick">0</text>${bars}<text x="${pad}" y="${H-8}" class="ac-usage-tick">${esc(days[0]?.date||'')}</text><text x="${W}" y="${H-8}" text-anchor="end" class="ac-usage-tick">${esc(days.at(-1)?.date||'')}</text></svg></figure>`;
}
function liveUsage(u){
 const r=u.usage,days=r.days||[],metric=USAGE_METRICS.some(([k])=>k===u.usageMetric)?u.usageMetric:'queries',label=USAGE_METRICS.find(([k])=>k===metric)[1];
 const sum=k=>days.reduce((a,d)=>a+usageValue(d,k),0),measured=days.some(d=>d.tessCostUsd!==null);
 const cards=[['queries',sum('queries')],['computeHours',sum('computeHours')],['jobRuns',sum('jobRuns')],['tessTokens',sum('tessTokens')],['tessCostUsd',measured?sum('tessCostUsd'):null]];
 const period=`<select class="ac-select" aria-label="${esc(t.usagePeriod)}" data-in="acUsageDays">${[7,30,90].map(n=>`<option value="${n}"${days.length===n?' selected':''}>${esc(t.lastDays.replace('{n}',n))}</option>`).join('')}</select>`;
 const pick=`<select class="ac-select" aria-label="${esc(t.usageMetric)}" data-in="acUsageMetric">${USAGE_METRICS.map(([k,l])=>`<option value="${k}"${k===metric?' selected':''}>${esc(l)}</option>`).join('')}</select>`;
 const rows=days.slice().reverse().map(d=>[d.date,fmtUsage('queries',d.queries),fmtUsage('queryMillis',d.queryMillis),fmtUsage('computeHours',d.computeHours),fmtUsage('jobRuns',d.jobRuns),fmtUsage('tessCalls',d.tessCalls),fmtUsage('tessTokens',d.tessInputTokens+d.tessOutputTokens),d.tessCostUsd===null?'—':fmtUsage('tessCostUsd',d.tessCostUsd)]);
 const legacy=u.usageMode==='legacy';
 const setup=`<section class="ac-usage-setup"><div><strong>${esc(t.usageTitle)}</strong><p class="ac-description">${esc(t.usageSetupHelp)}</p></div>${u.usageSetupBusy?`<button type="button" class="ac-btn" disabled>${esc(t.usageSetupBusy)}</button>`:button(t.setupDashboard,'acUsageSetup','','primary')}${u.usageSetupError?`<p class="ac-description ac-live-error" role="alert">${esc(u.usageSetupError)}</p>`:''}</section>`;
 const mode=`<div class="ac-toolbar" role="group" aria-label="${esc(t.usageView)}">${button(t.usageConsumption,'acUsageMode','current',legacy?'':'primary')}${button(t.usageLegacy,'acUsageMode','legacy',legacy?'primary':'')}</div>`;
 if(legacy)return setup+mode+legacyUsage(u,period);
 return setup+mode+`<p class="ac-description">${esc(t.usageLiveHelp)}</p><div class="ac-toolbar">${period}${pick}<span class="ac-total">${esc(r.from+' – '+r.to+' (UTC)')}</span></div><div class="ac-token-stats ac-usage-stats">${cards.map(([k,v])=>`<article><small>${esc(t.lastDays.replace('{n}',days.length))}</small><p>${esc(USAGE_METRICS.find(([m])=>m===k)[1])}</p><strong>${esc(v===null?'—':fmtUsage(k,v))}</strong></article>`).join('')}</div>${usageChart(days,metric,label)}${table([phrase('Date'),phrase('Queries'),phrase('Query time'),phrase('Compute hours'),phrase('Job runs'),phrase('Tess calls'),phrase('Tess tokens'),phrase('Tess cost (USD)')],rows,{...u,query:''},{search:false,sortable:false})}`;
}
// Use › Consumption (Legacy): the old view, one line per day and measured (date, measure, quantity, unit), with measurement filter and CSV.
function legacyUsage(u,period){
 const r=u.usage,measure=LEGACY_MEASURES.some(([k])=>k===u.usageMeasure)?u.usageMeasure:'',all=legacyRows(r,measure);
 const pick=`<select class="ac-select" aria-label="${esc(t.usageMetric)}" data-in="acUsageMeasure"><option value="">${esc(t.allMeasures)}</option>${LEGACY_MEASURES.map(([k,l])=>`<option value="${k}"${k===measure?' selected':''}>${esc(l)}</option>`).join('')}</select>`;
 const rows=all.map(x=>[x.date,x.label,x.measure==='queryMillis'?fmtUsage('queryMillis',x.quantity):x.measure==='computeHours'?fmtUsage('computeHours',x.quantity):x.measure==='tessCostUsd'?fmtUsage('tessCostUsd',x.quantity):fmtUsage(x.measure,x.quantity),phrase(x.unit)]);
 return `<p class="ac-description">${esc(t.usageLegacyHelp)}</p><div class="ac-toolbar">${period}${pick}<span class="ac-total">${esc(r.from+' – '+r.to+' (UTC)')}</span>${button(t.usageLegacyExport,all.length?'acUsageLegacyExport':null)}</div>${table([phrase('Date'),phrase('Measure'),phrase('Quantity'),phrase('Unit')],rows,{...u,query:''},{search:false,sortable:false,paged:true,empty:t.usageLegacyEmpty})}${pager(u,rows.length)}`;
}
// Use › Budgets (/v1/budgets), as in the reference: name and up to four monthly limits with e-mails. Just warn.
const usd=v=>'$'+Number(v).toLocaleString(intlLocale(),{minimumFractionDigits:2,maximumFractionDigits:2});
const budgetHead=u=>heading(nav[2][1])+tabsHtml(tabs.usage,u.view);
function liveBudgets(u){
 const people=new Map((u.users||[]).map(x=>[x.id,x.email||x.displayName])),who=id=>people.get(id)||id;
 const items=u.budgets||[],menu=id=>u.budgetMenu===id?`<div class="ac-row-menu" role="menu">${button(t.editBudget,'acBudgetEdit',id)}${button(t.deleteBudget,'acBudgetDelete',id)}</div>`:'';
 const rows=items.map(b=>[cell(`<button type="button" class="ac-link" data-a="acBudget" data-value="${esc(b.id)}">${esc(b.name)}</button>`,b.name),b.thresholds.map(x=>usd(x.amountUsd)).join(', '),b.measured?usd(b.spentUsd):'—',who(b.createdBy),when(b.updatedAt),cell(`<span class="ac-row-actions"><button type="button" class="ac-icon" data-a="acBudgetMenu" data-value="${esc(b.id)}" aria-haspopup="menu" aria-expanded="${u.budgetMenu===b.id}" aria-label="${esc(t.actions+' '+b.name)}">${ic('kebab')}</button>${menu(b.id)}</span>`,'')]);
 return budgetHead(u)+hint(t.budgetsHelp,false)+`<p class="ac-description">${esc(t.budgetSpendHelp)}</p>`+liveStatus(u)+toolbar(u,{placeholder:t.filterBudgets,total:String(items.length),create:u.canManage?t.addBudget:null,action:'acBudgetNew'})+table([phrase('Name'),phrase('Monthly thresholds'),t.spendThisMonth,phrase('Created by'),phrase('Updated'),''],rows,u,{empty:t.noBudgets});
}
function budgetChart(b){
 const W=720,H=200,pad=44,[y,m]=b.month.split('-').map(Number),days=new Date(Date.UTC(y,m,0)).getUTCDate();
 let sum=0;const points=b.daily.map((d,i)=>{sum+=d.spentUsd;return [i+1,sum,d.date];});
 const max=Math.max(sum,...b.thresholds.map(x=>Number(x.amountUsd)))*1.1||1,X=day=>pad+(W-pad-8)*(day-1)/Math.max(1,days-1),Y=v=>H-24-(H-40)*v/max;
 const line=points.map(([d,v],i)=>`${i?'L':'M'}${X(d).toFixed(1)} ${Y(v).toFixed(1)}`).join(' ');
 const limits=b.thresholds.map(x=>{const v=Number(x.amountUsd),yy=Y(v).toFixed(1);return `<line x1="${pad}" x2="${W-8}" y1="${yy}" y2="${yy}" class="ac-budget-limit"/><text x="${W-8}" y="${(Number(yy)-4).toFixed(1)}" text-anchor="end" class="ac-usage-tick">${esc(usd(v))}</text>`;}).join('');
 const marks=points.map(([d,v,date])=>`<circle cx="${X(d).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="4" class="ac-budget-point"><title>${esc(date+': '+usd(v))}</title></circle>`).join('');
 return `<figure class="ac-usage-chart"><figcaption>${esc(t.cumulativeSpend)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t.cumulativeSpend)}"><line x1="${pad}" y1="${H-24}" x2="${W-8}" y2="${H-24}" class="ac-usage-axis"/><text x="${pad-6}" y="${H-24}" text-anchor="end" class="ac-usage-tick">$0</text>${limits}${points.length?`<path d="${line}" class="ac-budget-line"/>`:''}${marks}<text x="${pad}" y="${H-6}" class="ac-usage-tick">${esc(b.month+'-01')}</text><text x="${W-8}" y="${H-6}" text-anchor="end" class="ac-usage-tick">${esc(b.month+'-'+String(days).padStart(2,'0'))}</text></svg></figure>`;
}
function liveBudget(u){
 const b=(u.budgets||[]).find(x=>x.id===u.budgetId);
 if(!b)return breadcrumb(tabs.usage[1][1],'U02','')+liveStatus(u)+(u.loading?'':`<p class="ac-description">${esc(t.budgetMissing)}</p>`);
 const top=Math.max(...b.thresholds.map(x=>Number(x.amountUsd)));
 const cards=[[t.currentMonthSpend,b.measured?usd(b.spentUsd):'—'],[t.remainingBudget,usd(Math.max(0,top-b.spentUsd))],[t.thresholds,String(b.thresholds.length)]];
 const rows=b.thresholds.map(x=>[usd(x.amountUsd),x.emails.length?x.emails.join(', '):t.noEmails,cell(Number(x.amountUsd)<=b.spentUsd?chip(t.passed):state(t.notReached),'')]);
 return breadcrumb(tabs.usage[1][1],'U02',b.name)+heading(b.name,u.canManage?button(t.editBudget,'acBudgetEdit',b.id):'')+liveStatus(u)+`<p class="ac-description">${esc(b.measured?t.budgetSpendHelp:t.notMeasured)}</p><div class="ac-token-stats ac-usage-stats">${cards.map(([k,v])=>`<article><small>${esc(b.month)}</small><p>${esc(k)}</p><strong>${esc(v)}</strong></article>`).join('')}</div>${budgetChart(b)}${table([t.monthlyThreshold,t.emailAddresses,phrase('Status')],rows,{...u,query:''},{search:false,sortable:false})}`;
}
function budgetForm(u){
 const d=u.budgetDraft||{name:'',thresholds:[{amountUsd:'',emails:''}]},title=d.id?t.editBudget:t.addBudget;
 const rows=d.thresholds.map((x,i)=>`<div class="ac-threshold"><label class="ac-field"><span>${req('* '+t.monthlyThreshold)}</span><input type="number" min="0.01" step="0.01" inputmode="decimal" value="${esc(x.amountUsd)}" data-in="acBudgetField" data-field="amount" data-index="${i}"></label><label class="ac-field"><span>${esc(t.emailAddresses)}</span><input type="text" value="${esc(x.emails)}" placeholder="name@example.com, other@example.com" data-in="acBudgetField" data-field="emails" data-index="${i}" autocomplete="off"></label>${d.thresholds.length>1?`<button type="button" class="ac-icon" data-a="acBudgetThresholdRemove" data-value="${i}" aria-label="${esc(t.removeThreshold)}">${ic('close')}</button>`:''}</div>`).join('');
 return breadcrumb(tabs.usage[1][1],'U02',title)+heading(title)+`<div class="ac-form-page ac-budget-form"><label class="ac-field"><span>${req('* '+t.budgetName)}</span><input type="text" maxlength="200" value="${esc(d.name)}" data-in="acBudgetField" data-field="name" data-focus="ac-budget-name" autocomplete="off"></label><h3>${esc(t.definitions)}</h3><p>${esc(t.definitionsHelp)}</p><div class="ac-form-pair"><label class="ac-field"><span>${esc(t.workspacesLabel)}</span><select class="ac-select" disabled><option>${esc(t.workspace)}</option></select></label><label class="ac-field"><span>${esc(t.resourceTypes)}</span><select class="ac-select" disabled><option>${esc(t.allResources)}</option></select></label></div><label class="ac-field"><span>${esc(t.resourceTags)}</span><select class="ac-select" disabled><option>${esc(t.noTags)}</option></select></label><h3>${esc(t.thresholds)}</h3><p>${esc(t.thresholdsHelp)}</p><p class="ac-description">${esc(t.emailAddressesHint)}</p>${rows}${d.thresholds.length<4?button(t.addThreshold,'acBudgetThresholdAdd'):''}${u.modalError?`<p class="ac-description ac-live-error" role="alert">${esc(u.modalError)}</p>`:''}<footer>${button(d.id?t.save:t.create,u.busy?null:'acBudgetSave','','ac-primary')}${go(t.cancel,d.id?'U03':'U02')}${d.id?button(t.deleteBudget,u.busy?null:'acBudgetDelete',d.id,'ac-danger-text'):''}</footer></div>`;
}
function liveList(u){
 let help='',placeholder,rows,cols,form,empty=t.empty,total='';
 if(u.view==='I01'){
  help=t.usersHelp;placeholder=t.filterUsers;cols=columns.users;form='I02';
  // "Only account admins" filters through the account administrators, which only an Account admin can read.
  const accountAdmins=new Set((u.accountRoles?.items||[]).map(x=>x.subjectId));
  const users=(u.users||[]).filter(x=>!u.admins||!u.accountRoles||accountAdmins.has(x.id));
  rows=users.map(x=>[cell(`<span class="ac-status" role="img" aria-label="${esc(x.active?t.active:t.deactivated)}"><span class="ac-dot${x.active?'':' ac-dot-off'}"></span></span>`,x.active?t.active:t.deactivated),cell(`<button type="button" class="ac-link" data-a="acUser" data-value="${esc(x.id)}">${esc(x.displayName)}</button>`,x.displayName),x.email||'—',t.workspaceSource,'—',[accountAdmins.has(x.id)?t.admin:'',x.workspaceAdmin?t.workspaceAdminRole:''].filter(Boolean).join(', ')]);
  total=String(users.length);
 }else if(u.view==='I05'){
  help=t.spHelp;placeholder=t.filterSp;cols=columns.serviceprincipals;form='I06';empty=t.noSp;
  const items=u.principals||[];
  rows=items.map(x=>[cell(`<span class="ac-status" role="img" aria-label="${esc(x.active===false?t.deactivated:t.active)}"><span class="ac-dot${x.active===false?' ac-dot-off':''}"></span></span>`,x.active===false?t.deactivated:t.active),x.name,x.id,t.workspaceSource,'']);
  total=String(items.length);
 }
 else{
  placeholder=t.filterGroups;cols=columns.groups;form='I08';empty=t.noGroups;
  const groups=(u.groups||[]).filter(g=>!g.deleted);
  rows=groups.map(g=>[cell(`<button type="button" class="ac-link" data-a="acGroup" data-value="${esc(g.id)}">${esc(g.name)}</button>`,g.name),String(g.memberCount??'—'),g.reserved?t.system:t.workspaceSource,'']);
  total=String(groups.length);
 }
 const create=form&&u.canManage?createLabels[u.view]:null;
 return heading(nav[3][1])+tabsHtml(tabs.identity,u.view)+(help?hint(help):'')+liveStatus(u)+toolbar(u,{placeholder,create,form,admins:u.view==='I01'&&!!u.accountRoles,total})+table(cols,rows,u,{empty,paged:true});
}
// Group detail (DAT-248): GET /v1/workspace-groups/{id} members, list paged as the others; write is only from the administrator.
function liveGroup(u){
 const g=u.groupDetail?.group,crumb=breadcrumb(tabs.identity[2][1],'I07',g?.name||'');
 if(!g)return crumb+liveStatus(u)+(u.loading?'':`<p class="ac-description">${esc(t.groupMissing)}</p>`);
 const members=u.groupDetail.members||[],manage=u.canManage,canRemove=manage&&g.id!=='users',hidden=!members.length&&Number(g.memberCount)>0;
 const actions=manage?button(t.addMembers,'acForm','I11')+(g.reserved?'':button(t.deleteGroup,'acForm','I12','ac-danger')):'';
 const rows=members.map(m=>[m.displayName||m.id,m.email||'—',...(canRemove?[cell(button(t.removeMember,u.busy?null:'acGroupMemberRemove',m.id),'')]:[])]);
 return crumb+heading(g.name,actions)+liveStatus(u)+`<div class="ac-user-form"><p><strong>${esc(t.origin)}</strong></p><p>${esc(g.reserved?t.system:t.workspaceSource)}</p><p><strong>${esc(t.groupMembers)}</strong></p><p>${esc(String(g.memberCount??members.length))}</p></div>`+toolbar(u,{placeholder:t.filterMembers,total:String(members.length)})+table([t.nameLabel,t.emailLabel,...(canRemove?['']:[])],rows,u,{empty:hidden?t.membersAdminsOnly:t.noMembers,paged:true,sortable:false});
}
function identity(u){
 if(u.view==='I10')return liveGroup(u);
 return ['I03','I04','I09'].includes(u.view)?liveUser(u):liveList(u);
}
function security(u){
 const head=heading(nav[4][1])+tabsHtml(tabs.security,u.view);
 if(/^S0[1-4]$/.test(u.view)){
  const defs={S01:[t.networkHelp,columns.network,t.noNetwork],S02:[t.nccHelp,columns.ncc,t.noNcc],S03:[t.privateHelp,columns.endpoints,t.noEndpoint],S04:[t.accessHelp,columns.privateAccess,t.noAccess]},d=defs[u.view];
  return head+na(t.naNetwork)+`<div class="ac-network-grid"><nav aria-label="${esc(t.networking)}"><h3>${esc(t.connectivityLabel)}</h3>${network.map(([id,label],i)=>`${i===3?`<h3>${esc(t.policiesLabel)}</h3>`:''}<button type="button" class="ac-btn ${u.view===id?'ac-network-active':''}" data-a="acNavigate" data-value="${id}"><span>${esc(label)}</span>${ic('Info')}${id==='S01'?chip(t.classic):id==='S02'?chip(t.serverlessLabel):''}</button>`).join('')}</nav><section>${u.view==='S03'?`<h2>${esc(network[0][1])}</h2>`:''}${hint(d[0])}${/^S0[34]$/.test(u.view)?`<p class="ac-outside">${esc(t.outside)}</p>`:(u.view==='S02'?`<div class="ac-ncc-filter">`+toolbar(u,{placeholder:t.filterNcc,create:createLabels[u.view]})+select(t.regionFilter,'ac-region')+`</div>`:toolbar(u,{placeholder:u.view==='S01'?t.filterNetworks:t.filterNcc,create:createLabels[u.view]}))+table(d[1],[],u,{empty:d[2]})}</section></div>`;
 }
 if(u.view==='S05')return head+liveStatus(u)+liveTokens(u);
 if(u.view==='S07')return head+na(t.naCompliance)+row(t.complianceNew,t.complianceHint,button(t.configure)+state(t.disabled))+row(t.monitoring,t.monitoringHelp,toggle(false,t.disabled)+info());
 return head+na(t.naSso)+`<div class="ac-settings-narrow"><h2>${esc(t.authentication)}</h2>${row(t.signIn,t.signInHint,`<button type="button" class="ac-icon" disabled aria-label="${esc(t.edit)}">${ic('edit')}</button>`+select(t.emailPassword),chipOk(t.emailPassword))}${row(t.mfaTitle,t.mfaHelp,select(t.disabled))}<h2>${esc(t.identityManagement)}</h2>${row(t.aim,t.aimHelp,state(t.disabled,true)+button(t.configure))}${row(t.newIdentities,t.newIdentityHelp,toggle(false,t.disabled))}${row(t.scim,t.scimHelp,button(t.scimToken))}<h2>${esc(t.emergency)}</h2>${row(t.breakGlass,t.breakGlassHelp,button(t.manageUsers))}<h2>${esc(t.federationPolicies)}</h2>${row(t.workload,t.workloadHelp,button(t.createPolicy))}${table([t.id,t.provider,t.createdLabel],[],u,{empty:t.noPolicies})}</div>`;
}
function settings(u){
 if(u.view==='T09')return heading(nav[7][1])+tabsHtml(tabs.settings,u.view)+renderPlatformConfig(u.pc);
 if(u.view==='T04')return breadcrumb(nav[7][1],'T08',views.T02[1])+heading(views.T04[1])+hint(t.connectionHelp)+`<div class="ac-form-page ac-connection-form"><label class="ac-field"><span>${esc(t.applicationName)}</span><small>${esc(t.applicationHint)}</small><input readonly></label><label class="ac-field">${esc(t.redirects)}<small>${esc(t.redirectsHint)}</small><textarea readonly></textarea></label><h3>${esc(t.accessScopes)}</h3><p>${esc(t.scopesHint)}</p><div class="ac-scopes"><header>${button(t.addScope)}</header>${scopes.map(([key,label])=>`<div class="ac-scope"><div><strong>${esc(key)}</strong><p>${esc(label)}</p></div>${button('×')}</div>`).join('')}</div><h3>${esc(t.clientSecret)}</h3><p>${esc(t.clientSecretHelp)}</p><p>${esc(t.clientSecretNote)}</p>${check(true,t.generateSecret)}<h3>${esc(t.refreshRotation)}</h3><p>${esc(t.refreshHelp)}</p>${check(false,t.enableRefresh)}${fieldHint(t.accessTtl,t.accessTtlHelp,'60')}${fieldHint(t.refreshTtl,t.refreshTtlHelp,'10080')}<footer>${button(t.add,null,'','ac-primary')}${go(t.cancel,'T03')}</footer></div>`;
 const head=heading(nav[7][1])+tabsHtml(tabs.settings,u.view);
 if(['T02','T03'].includes(u.view))return head+hint(t.appsHelp)+`<div class="ac-radios" role="radiogroup">${[['T02',t.published],['T03',t.custom]].map(([id,label])=>`<button type="button" role="radio" aria-checked="${u.view===id}" data-a="acNavigate" data-value="${id}"><span></span>${esc(label)}</button>`).join('')}</div>`+toolbar(u,{placeholder:t.filterApps,...(u.view==='T03'?{create:createLabels.T03}:{})})+table(u.view==='T02'?columns.apps:columns.customApps,u.view!=='T02'?[]:liveApps(u),u,{empty:t.noApps});
 if(u.view==='T06'&&u.prefs)return head+liveStatus(u)+`<h3 class="ac-subheading">${esc(t.changeLanguage)}</h3>${prefSelect('locale',u.prefs.locale,u.locales||[],u,'ac-language')}`;
 if(u.view==='T06')return head+liveStatus(u)+`<h3 class="ac-subheading">${esc(t.changeLanguage)}</h3>${select(u.loading?t.loading:'—','ac-language')}`;
 if(u.view==='T07')return head+liveStatus(u)+`<div class="ac-settings-page"><h2>${esc(t.emailPreferences)}</h2><p>${esc(t.emailPreferencesHint)}</p>${row(t.promotional,t.promotionalHelp,`<button type="button" class="ac-btn" disabled>${esc(t.manage)} ${ic('external')}</button>`,'',false)}<h2>${esc(t.authentication)}</h2>${row(t.mfaShort,t.mfaPreferenceHelp,button(t.register,'acRegisterMfa'),'',false)}<h2>${esc(t.appearance)}</h2>${row(t.theme,t.themeHint,u.prefs?prefSelect('theme',u.prefs.theme,u.themes||[],u):select(u.loading?t.loading:'—'),'',false)}${row(t.tessHome,t.tessHomeHint,button(t.edit),'',false)}</div>`;
 if(u.view==='T05')return head+hint(t.featureHelp,false)+liveStatus(u)+`<div class="ac-settings-page">${featureDefs().map(([key,a,b])=>featureRow(u,key,a,b)).join('')}</div>`;
 const nameField=u.workspace&&u.settings?`<label class="ac-field"><span>${esc(t.accountName)}</span><input type="text" name="accountName" maxlength="200" value="${esc(u.settings.name)}" data-focus="ac-account-name" autocomplete="off"></label>${u.settingsError?`<p class="ac-description ac-live-error" role="alert">${esc(u.settingsError)}</p>`:''}<footer>${button(t.save,u.busy?null:'acAccountNameSave','','ac-primary')}${button(t.cancel,'acAccountNameCancel')}</footer>`:`${input(t.accountName,t.account)}<footer>${button(t.save,null,'','ac-primary')}${button(t.cancel)}</footer>`;
 return head+`<div class="ac-settings-page"><div class="ac-account-name"><div>${nameField}</div><div><h3>${esc(t.preview)}</h3><div class="ac-name-preview">${brandMark()} ${esc(t.account)}</div></div></div>${row(t.customUrl,t.customUrlHint,'')}<section class="ac-setting-row"><div><h3>${esc(t.accountOnly)}</h3><p>${esc(t.accountOnlyHint)}</p></div>${toggle(false,t.off)}</section><div class="ac-managed"><p class="ac-warning">${ic('warn')} <span>${esc(t.customUrlWarning)}</span></p><div class="ac-managed-fields"><div><label class="ac-field"><span>${esc(t.metastoreId)} ${chip(t.managed)}</span><input value="${esc(t.metastore==='—'?t.notSet:t.metastore)}" readonly>${copyButton(t.copy,t.metastore).replace('class="ac-icon"','class="ac-icon ac-copy"')}</label></div><div><label class="ac-field"><span>${esc(t.subscriptionId)} ${chip(t.managed)}</span><input value="—" readonly><button type="button" class="ac-icon ac-copy" disabled aria-label="${esc(t.copy)}">${ic('copy')}</button></label></div></div></div>${row(t.discover,t.discoverHelp,toggle(true,t.on))}${row(t.retention,t.retentionHint,input(t.days,'','number')+button(t.save))}</div>`;
}
// Cloud resources (GET/POST/DELETE /v1/storage-credentials and /v1/external-locations): R01 lists credentials (AWS IAM role) and
// R03 as storage settings (external locations S3). Only account or metastore admin writes; the others see only reading.
const cloudEdit=u=>!!u.cloud&&u.cloud.canEdit&&!u.cloud.readOnly&&!u.busy;
function liveCloud(u){
 const c=u.cloud,cred=u.view==='R01',head=heading(nav[5][1])+tabsHtml(tabs.cloud,u.view)+hint(cred?t.credentialHelp:t.storageHelp)+`<p class="ac-description">${esc(cred?t.cloudScopeCred:t.cloudScopeStore)}</p>`;
 if(!c)return head+(liveStatus(u)||(u.loading?'':`<p class="ac-description ac-live-error" role="alert">${esc(t.cloudLoadFailed)}</p>`));
 const notice=!c.canEdit||c.readOnly?`<p class="ac-description" role="status">${esc(t.cloudReadOnly)}</p>`:'';
 const item=x=>cell(`<button type="button" class="ac-link" data-a="acCloudOpen" data-value="${esc(x.name)}">${esc(x.name)}</button>`,x.name);
 const rows=cred?c.credentials.map(x=>[item(x),x.type==='aws_iam_role'?t.iamRoleType:t.accessKeyType,x.roleArn||'—',when(x.createdAt)]):c.locations.map(x=>[item(x),x.url,x.credential,when(x.createdAt)]);
 return head+notice+liveStatus(u)+toolbar(u,{placeholder:cred?t.filterCredentials:t.filterStorage,total:String(rows.length),create:cloudEdit(u)?createLabels[u.view]:null,form:cred?'R02':'R04'})+table(cred?columns.credentials:columns.storage,rows,u,{empty:cred?t.noCredential:t.noStorage,paged:true});
}
const cloudCheck=(label,name,u={})=>{const bad=u.cloudFields?.[name];return `<label class="ac-check"><input type="checkbox" name="${name}"${u.cloudDraft?.[name]?' checked':''}${bad?` aria-invalid="true" aria-describedby="ac-err-${name}"`:''}> ${esc(label)}</label>${bad?cloudFieldError(name,bad):''}`;};
// The fields save what was typed in u.cloudDraft (the server can refuse and the dialogue repaints); u.cloudFields has the error of each field.
const cloudText=(label,name,{hint:h='',focus='',required=false}={},u={})=>{const bad=u.cloudFields?.[name];return `<div class="ac-form-field"><label class="ac-field"><span>${required?req('* '+label):esc(label)}</span><input type="text" name="${name}" autocomplete="off" value="${esc(u.cloudDraft?.[name]??'')}"${bad?` aria-invalid="true" aria-describedby="ac-err-${name}"`:''} ${focus?`data-focus="${focus}"`:''}></label>${bad?cloudFieldError(name,bad):h?`<p>${esc(h)}</p>`:''}</div>`;};
// Server error attached to the field: id connects text to control (aria-describedby) to screen reader.
const cloudFieldError=(name,text)=>`<p class="ac-description ac-live-error" id="ac-err-${name}" role="alert">${esc(text)}</p>`;
function cloudModal(u,kind){
 const c=u.cloud,d=u.cloudDetail,cancel=button(t.cancel,'acFormCancel');
 if(kind==='R02')return liveDialog(kind,cloudText(t.credentialColumn,'name',{required:true,hint:t.credNameHint,focus:'ac-cloud-name'},u)+cloudText(t.roleArn,'roleArn',{required:true,hint:t.roleArnHint},u)+cloudText(t.commentLabel,'comment',{},u)+cloudCheck(t.readOnlyLabel,'readOnly',u),cancel+button(formTitles[kind],u.busy?null:'acCloudCreate','','ac-primary'),u);
 if(kind==='R04'){const names=(c?.credentials||[]).map(x=>x.name);
  return liveDialog(kind,cloudText(t.nameLabel,'name',{required:true,hint:t.credNameHint,focus:'ac-cloud-name'},u)+cloudText(t.storeUrlLabel,'url',{required:true,hint:t.storeUrlHint},u)+(names.length?`<label class="ac-field"><span>${req('* '+t.credentialPick)}</span><select class="ac-select" name="credential"${u.cloudFields?.credential?' aria-invalid="true" aria-describedby="ac-err-credential"':''}>${names.map(n=>`<option value="${esc(n)}"${u.cloudDraft?.credential===n?' selected':''}>${esc(n)}</option>`).join('')}</select></label>${u.cloudFields?.credential?cloudFieldError('credential',u.cloudFields.credential):''}`:`<p class="ac-description">${esc(t.noCredentialToPick)}</p>`)+cloudText(t.commentLabel,'comment',{},u)+cloudCheck(t.readOnlyLabel,'readOnly',u),cancel+button(formTitles[kind],u.busy||!names.length?null:'acCloudCreate','','ac-primary'),u);}
 const cred=d?.kind==='credential',x=d&&(cred?c?.credentials:c?.locations||[])?.find(y=>y.name===d.name);
 if(!x)return liveDialog(kind,`<p class="ac-description">${esc(t.cloudLoadFailed)}</p>`,button(t.close,'acFormCancel'),u,t.cloudCredDetails);
 if(kind==='RX')return liveDialog(kind,`<p>${esc(t.cloudDeleteConfirm.replace('{name}',x.name))}</p>`,cancel+button(t.delete,u.busy?null:'acCloudDeleteConfirm','','ac-primary ac-danger'),u,cred?t.cloudDeleteCred:t.cloudDeleteStore);
 const rows=cred?[[t.credentialColumn,x.name],[t.typeLabel,x.type==='aws_iam_role'?t.iamRoleType:t.accessKeyType],[t.roleArn,x.roleArn||'—'],[t.commentLabel,x.comment||'—'],[t.readOnlyLabel,x.readOnly?phrase('Yes'):phrase('No')],[t.usedByLabel,String(x.usedBy??0)],[t.createdLabel,when(x.createdAt)],[t.updatedLabel,when(x.updatedAt)]]:[[t.nameLabel,x.name],[t.storeUrlLabel,x.url],[t.credentialPick,x.credential],[t.commentLabel,x.comment||'—'],[t.readOnlyLabel,x.readOnly?phrase('Yes'):phrase('No')],[t.createdLabel,when(x.createdAt)],[t.updatedLabel,when(x.updatedAt)]];
 return liveDialog(kind,`<div class="ac-about ac-about-dialog"><dl>${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>`,button(t.close,'acFormCancel')+(cloudEdit(u)?button(t.delete,'acCloudDelete','','ac-danger'):''),u,cred?t.cloudCredDetails:t.cloudStoreDetails);
}
function labelModal(u){
 const l=labelOf(u),colors=['default','brown','coral','charcoal','indigo','lemon','lime','pink','purple','teal','turquoise'];
 return liveDialog('WL',`<p>${esc(t.labelHelp)}</p><label class="ac-field"><span>${esc(t.labelText)}</span><input type="text" name="labelText" maxlength="40" autocomplete="off" value="${esc(l?.text||'')}" data-focus="ac-label-text"></label><label class="ac-field"><span>${esc(t.labelColor)}</span><select class="ac-select" name="labelColor">${colors.map(c=>`<option value="${c}"${(l?.color||'default')===c?' selected':''}>${c[0].toUpperCase()+c.slice(1)}</option>`).join('')}</select></label>`,button(t.cancel,'acFormCancel')+(l?button(t.removeLabel,u.busy?null:'acWorkspaceLabelRemove'):'')+button(t.save,u.busy?null:'acWorkspaceLabelSave','','ac-primary'),u,t.editLabel);
}
function content(u){
 section=views[u.view]?.[0]||'workspaces';
 if(section==='workspaces')return workspace(u);
 if(section==='catalog')return catalog(u);
 if(section==='identity')return identity(u);
 if(section==='security')return security(u);
 if(section==='settings')return settings(u);
 if(section==='cloud')return liveCloud(u);
 if(section==='usage'&&u.view==='U02')return liveBudgets(u);
 if(section==='usage'&&u.view==='U03')return liveBudget(u);
 if(section==='usage'&&u.view==='U04')return budgetForm(u);
 if(section==='usage')return heading(nav[2][1])+tabsHtml(tabs.usage,u.view)+liveStatus(u)+(u.usage?liveUsage(u):'');
 // Previews (ACC-06): Feature enablement registry features that are in the pre-stage phase.
 return previews(u);
}
// Create, rename and delete workspace: only the name is editable; region, storage and computing are disabled with the no-applicable warning.
function workspaceModal(u,kind){
 const cancel=button(t.cancel,'acFormCancel'),sel=wsSelected(u);
 const nameField=(value,name='name',label=t.workspaceName)=>`<label class="ac-field"><span>${req('* '+label)}</span><input type="text" name="${name}" maxlength="200" autocomplete="off" value="${esc(value)}" data-focus="ac-ws-name"></label>`;
 if(kind==='WR')return liveDialog(kind,nameField(u.wsDraft??sel?.name??''),cancel+button(t.save,u.busy?null:'acWsRename','','ac-primary'),u);
 if(kind==='WX')return liveDialog(kind,`<p>${esc(t.wsDeleteHelp.replace('{name}',sel?.name||''))}</p>`+nameField('','confirm',t.wsDeleteName),cancel+button(t.delete,u.busy?null:'acWsDelete','','ac-primary ac-danger'),u);
 const off=`disabled title="${esc(t.cloudOnly)}"`;
 return liveDialog(kind,nameField(u.wsDraft??'')+na(t.wsFormNote)+`<label class="ac-field">${esc(t.regionLabel)}<select class="ac-select" aria-label="${esc(t.selectRegion)}" ${off}><option>${esc(t.selectRegion)}</option></select></label><h3>${esc(t.storageCompute)}</h3><div class="ac-compute-choices">${[[t.serverlessChoice,t.serverlessHint,true],[t.cloudChoice,t.cloudHint,false]].map(([a,b,checked])=>`<article class="${checked?'selected':''}"><label><input type="radio" ${off} ${checked?'checked':''}>${esc(a)}</label><p>${esc(b)}</p></article>`).join('')}</div>`,cancel+(wsEditable(u)&&!u.busy?button(t.create,'acWsCreate','','ac-primary'):`<button type="button" class="ac-btn ac-primary" disabled title="${esc(wsMine(u)?t.loading:t.wsReadOnly)}">${esc(t.create)}</button>`),u);
}
const liveDialog=(kind,body,footer,u={},title=formTitles[kind])=>`<div class="ac-dialog-scrim"><section class="ac-dialog" role="dialog" aria-modal="true" aria-labelledby="ac-dialog-title" data-account-form="${kind}" data-ac-dialog><header><h2 id="ac-dialog-title">${esc(title)}</h2><button type="button" class="ac-icon" data-a="acFormCancel" aria-label="${esc(t.close)}">${ic('close')}</button></header><div class="ac-dialog-body">${body}${u.modalError?`<p class="ac-description ac-live-error" role="alert">${esc(u.modalError)}</p>`:''}</div><footer>${footer}</footer></section></div>`;
function modal(u){
 const kind=u.modal;
 if(kind==='WL')return labelModal(u);
 if(['R02','R04','RD','LD','RX'].includes(kind))return cloudModal(u,kind);
 // Send feedback (POST /v1/feedback) and Remake confirmation from Token report.
 if(kind==='FB')return liveDialog(kind,`<label class="ac-field"><span>${esc(tr('acc.feedback.label'))}</span><textarea name="feedback" rows="6" maxlength="10000" data-focus="ac-feedback-text"></textarea></label>`,button(t.cancel,'acFormCancel')+button(tr('acc.feedback.send'),u.busy?null:'acFeedbackSend','','ac-primary'),u,t.feedback);
 if(kind==='TR'){const n=(u.tokenSelected||[]).length;return liveDialog(kind,`<p>${esc(tr('acc.tokens.revokeConfirm',{count:n}))}</p>`,button(t.cancel,'acFormCancel')+button(t.revoke,u.busy?null:'acTokenRevokeConfirm','','ac-primary ac-danger'),u,t.revoke);}
 if(kind==='WD'){const created=t.created,rows=[[t.nameLabel,t.workspace],[t.workspaceIdLabel,t.workspaceId],[t.workspaceUrl,t.sampleUrl],[t.locationLabel,t.localInstallation],[t.workspaceStatus,t.stateRaw?t.running:''],[t.createdLabel,created],[t.metastoreLabel,t.metastore],[t.accountIdLabel,t.accountId]].filter(([,v])=>v&&v!=='—');return liveDialog(kind,`<dl class="ac-about">${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`,button(t.close,'acFormCancel'),u,t.workspaceDetails);}
 if(kind==='MS')return liveDialog(kind,`<p>${esc(t.msSharingConfirm)}</p>`,button(t.cancel,'acFormCancel')+button(t.msTurnOn,u.busy?null:'acMsSharingConfirm','','ac-primary'),u,t.msSharingTitle);
 if(kind==='MO'){const cur=u.ms?.item?.owner,opts=ownerChoices(u);return liveDialog(kind,`<p>${esc(t.msOwnerHelp)}</p><label class="ac-field"><span>${esc(t.msOwnerPick)}</span><select class="ac-select" name="msOwner" data-in="acMsOwnerPick">${opts.map(([k,id,n])=>`<option value="${esc(k+':'+id)}"${u.msOwnerPick?(u.msOwnerPick===k+':'+id?' selected':''):(cur&&cur.kind===k&&cur.id===id?' selected':'')}>${esc(n)}</option>`).join('')}</select></label>`,button(t.cancel,'acFormCancel')+button(t.save,u.busy||!opts.length?null:'acMsOwnerSave','','ac-primary'),u,t.msOwnerTitle);}
 if(kind==='PC')return renderPlatformConfigDialog(u.pc);
 if(kind==='W02'||kind==='WR'||kind==='WX')return workspaceModal(u,kind);
 if(!formTitles[kind])return '';
 if(kind==='I11'){const ids=new Set((u.groupDetail?.members||[]).map(m=>m.id)),left=(u.users||[]).filter(x=>x.active!==false&&!ids.has(x.id)),picked=new Set(u.memberPick||[]);
  return liveDialog(kind,`<p>${esc(t.addMembersHelp)}</p>`+(left.length?`<div role="group" aria-label="${esc(t.addMembers)}">${left.map(x=>`<label class="ac-check"><input type="checkbox" data-in="acMemberPick" data-value="${esc(x.id)}" ${picked.has(x.id)?'checked':''}> ${esc(x.displayName)}${x.email?` <small>${esc(x.email)}</small>`:''}</label>`).join('')}</div>`:`<p class="ac-description">${esc(t.noMembersLeft)}</p>`),button(t.cancel,'acFormCancel')+button(t.add,u.busy?null:'acGroupMembersAdd','','ac-primary'),u);}
 if(kind==='I12'){const g=u.groupDetail?.group;return liveDialog(kind,`<p>${esc(t.deleteGroupConfirm.replace('{name}',g?.name||''))}</p>`,button(t.cancel,'acFormCancel')+button(t.delete,u.busy?null:'acGroupDeleteConfirm','','ac-primary ac-danger'),u);}
 if(kind==='U05'){const b=(u.budgets||[]).find(x=>x.id===u.budgetId);return liveDialog(kind,`<p>${esc(t.deleteBudgetConfirm.replace('{name}',b?.name||''))}</p>`,button(t.cancel,'acFormCancel')+button(t.delete,u.busy?null:'acBudgetDeleteConfirm','','ac-primary ac-danger'),u);}
 let body='',submit=t.add;
 if(kind==='W02'){submit=t.create;body=input(t.workspaceName)+`<label class="ac-field">${esc(t.regionLabel)}${select(t.selectRegion)}</label><h3>${esc(t.storageCompute)}</h3><div class="ac-compute-choices">${[[t.serverlessChoice,t.serverlessHint,true],[t.cloudChoice,t.cloudHint,false]].map(([a,b,checked])=>`<article class="${checked?'selected':''}"><label><input type="radio" disabled ${checked?'checked':''}>${esc(a)}</label><p>${esc(b)}</p></article>`).join('')}</div><button type="button" class="ac-link" disabled>${esc(t.serverlessLearn)}</button>`;}
 else if(kind==='W05')body=`<p>${esc(t.identityHelp)}</p><label class="ac-field">${esc(t.identity)}${select(t.select)}</label>`;
 else if(kind==='I02'){
  if(u.invite)return liveDialog(kind,`<p>${esc(t.inviteDone.replace('{email}',u.invite.email))}</p><label class="ac-field"><span>${esc(t.inviteLink)}</span><input type="text" readonly value="${esc(u.invite.url)}" data-focus="ac-invite-link"></label>`,button(t.close,'acFormCancel','','ac-primary'));
  return liveDialog(kind,hint(t.inviteHelp,false)+liveInput('* '+t.newUserEmail,'email',{type:'email',focus:'ac-invite-email'})+`<label class="ac-check"><input type="checkbox" name="workspaceAdmin"> ${esc(t.workspaceAdminRole)}</label>`,button(t.cancel,'acFormCancel')+button(formTitles[kind],u.busy?null:'acInvite','','ac-primary'),u);
 }
 else if(kind==='I06')return liveDialog(kind,hint(t.newSpHelp,false)+liveInput('* '+t.spName,'name',{focus:'ac-sp-name'}),button(t.cancel,'acFormCancel')+button(formTitles[kind],u.busy?null:'acPrincipalCreate','','ac-primary'),u);
 else if(kind==='I08')return liveDialog(kind,`<p>${esc(t.newGroupHelp)}</p>`+liveInput('* '+t.newGroupName,'name',{focus:'ac-group-name'}),button(t.cancel,'acFormCancel')+button(formTitles[kind],u.busy?null:'acGroupCreate','','ac-primary'),u);
 else if(kind==='C04'){submit=t.save;body=`<label class="ac-search"><input type="search" value="${esc(u.modalQuery)}" placeholder="${esc(t.filterWorkspace)}" aria-label="${esc(t.filterWorkspace)}" data-in="acModalFilter" data-focus="ac-modal-search">${ic('Search')}</label>`+table(['',...columns.assign],[[cell(check(true)),t.workspace,t.running,t.premium,t.region,t.created,t.metastore]],{...u,query:u.modalQuery},{sortable:false});}
 if(kind!=='W02'&&kind!=='C04')submit=formTitles[kind];
 return `<div class="ac-dialog-scrim"><section class="ac-dialog ${kind==='C04'?'ac-dialog-wide':''}" role="dialog" aria-modal="true" aria-labelledby="ac-dialog-title" data-account-form="${kind}" data-ac-dialog><header><h2 id="ac-dialog-title">${esc(formTitles[kind])}</h2><button type="button" class="ac-icon" data-a="acFormCancel" aria-label="${esc(t.close)}">${ic('close')}</button></header><div class="ac-dialog-body">${body}</div><footer>${button(t.cancel,'acFormCancel')}${button(submit,null,'','ac-primary')}</footer></section></div>`;
}
export function renderAccountDemo(value={}){
 const u={...newAccountDemoState(),...value};t=textOf(u.workspace);if(!Object.hasOwn(views,u.view))u.view='W01';u.query=typeof u.query==='string'?u.query.slice(0,256):'';
 return `<section class="ac-console ${u.collapsed?'ac-collapsed':''}" data-modal-root role="dialog" aria-modal="true" aria-label="${esc(t.console)}" data-account-demo data-account-view="${u.view}"><header class="ac-top" ${u.modal?'inert':''}><button type="button" class="ac-icon" data-a="acCollapse" aria-label="${esc(t.toggle)}">${ic('navigation')}</button><div class="ac-brand">${brandMark()}<span>${esc(t.account)}</span></div><a class="ac-icon" href="${esc(ACCOUNT_DOCS)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(t.help)}">${ic('help')}</a><button type="button" class="ac-avatar" data-a="acMenu" aria-haspopup="menu" aria-expanded="${!!u.menu}" aria-label="${esc(t.user)}">${esc(t.user==='—'?'—':t.user.charAt(0).toUpperCase())}</button></header><nav class="ac-sidebar" ${u.modal?'inert':''} aria-label="${esc(t.console)}">${nav.map(([id,label,icon,view])=>`<button type="button" class="sitem" data-a="acNavigate" data-value="${view}" ${views[u.view][0]===id?'aria-current="page"':''} title="${esc(label)}">${ic(icon)}<span>${esc(label)}</span></button>`).join('')}</nav><main class="ac-main" ${u.modal?'inert':''} data-keep="account:${u.view}" tabindex="-1">${content(u)}</main>${u.menu?`<div class="ac-account-menu" role="menu"><p>${esc(t.user)}</p><strong>${esc(t.account)}</strong><small>${esc(t.accountIdLabel+' '+t.accountId)} ${copyButton(t.copy,t.accountId)}</small>${button(t.backToWorkspace,'acReturn')}${go(t.userPreferences,'T07')}${button(t.feedback,'acFeedback')}<hr>${button(t.logout,'acLogout')}</div>`:''}${modal(u)}</section>`;
}
