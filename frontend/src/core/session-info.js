// Identity shown in the shell. Filled once from the real /v1/session and /auth/state; never persisted.
import {setDateFormats} from './date-format.js';
// Workspace standards that are valid for every member (GET /v1/session, DAT-272): label next to name, date and time formats, standard catalog.
// Plotly (SET-07): Toolbar in figures; Ideas Portal and Help Center (SET-19): Send feedback entries. Without the field, connected (server default).
const DEFAULTS=Object.freeze({label:null,dateFormat:'locale',timeFormat:'locale',defaultCatalog:'workspace',dashboardTheme:null,plotlyToolbar:true,ideasPortal:true,helpCenter:true});
// Help Center (SET-19): the documentation address comes from the installation (GET /v1/session docsUrl); only https/http.
const DOCS_DEFAULT='https://datacube.hypercubelabs.xyz/docs/',docsOf=v=>{try{const u=new URL(String(v));if(u.protocol!=='https:'&&u.protocol!=='http:')return DOCS_DEFAULT;if(!u.pathname.endsWith('/'))u.pathname+='/';return u.href;}catch{return DOCS_DEFAULT;}};
// Workspace theme (SET-09): only #RRGGBB colors reach the dashboards' inline style.
const HEX=/^#[0-9a-fA-F]{6}$/,hex=v=>typeof v==='string'&&HEX.test(v)?v:null;
const themeOf=x=>x&&typeof x==='object'?{canvasBackground:hex(x.canvasBackground),widgetBackground:hex(x.widgetBackground),widgetBorder:hex(x.widgetBorder),selection:hex(x.selection),fontColor:hex(x.fontColor),titleAlignment:['left','center','right'].includes(x.titleAlignment)?x.titleAlignment:'left',categoricalColors:Array.isArray(x.categoricalColors)?x.categoricalColors.filter(c=>HEX.test(c)).slice(0,20):[]}:null;
const defaultsOf=d=>({label:d?.label&&typeof d.label.text==='string'?{text:d.label.text,color:String(d.label.color||'default')}:null,dateFormat:typeof d?.dateFormat==='string'?d.dateFormat:'locale',timeFormat:typeof d?.timeFormat==='string'?d.timeFormat:'locale',defaultCatalog:typeof d?.defaultCatalog==='string'&&d.defaultCatalog?d.defaultCatalog:'workspace',dashboardTheme:themeOf(d?.dashboardTheme),plotlyToolbar:d?.plotlyToolbar!==false,ideasPortal:d?.ideasPortal!==false,helpCenter:d?.helpCenter!==false});
let value={email:'',workspaceId:'',workspaceName:'',subjectId:'',tenantId:'',groups:[]},workspaces=[],switchFn=async()=>{},defaults=DEFAULTS,docsUrl=DOCS_DEFAULT,logoutFn=async()=>{};
export const sessionInfo={
 set({email,principal,workspaceName,workspaceDefaults,docsUrl:docs,logout,workspaces:list,switchWorkspace}){workspaces=Array.isArray(list)?list.filter(x=>x&&typeof x.workspaceId==='string').map(x=>({workspaceId:x.workspaceId,name:typeof x.name==='string'?x.name:x.workspaceId})):[];if(typeof switchWorkspace==='function')switchFn=switchWorkspace;docsUrl=docs===undefined?DOCS_DEFAULT:docsOf(docs);value={email:String(email??''),workspaceId:principal.workspaceId,workspaceName:typeof workspaceName==='string'?workspaceName:'',subjectId:principal.subjectId,tenantId:principal.tenantId,groups:Array.isArray(principal.groups)?[...principal.groups]:[]};logoutFn=logout;sessionInfo.setWorkspaceDefaults(workspaceDefaults);},
 // Settings › Workspace admin saves; the top, dates and SQL Editor read from here without reloading the page.
 setWorkspaceDefaults(d){defaults=defaultsOf(d);setDateFormats(defaults);},
 defaults:()=>({...defaults,label:defaults.label&&{...defaults.label},dashboardTheme:defaults.dashboardTheme&&{...defaults.dashboardTheme,categoricalColors:[...defaults.dashboardTheme.categoricalColors]}}),
 // Name given by the administrator (first configuration or Settings); no name, shows ID.
 setWorkspaceName(name){if(typeof name==='string'&&name.trim())value={...value,workspaceName:name.trim()};},
 workspaceLabel:()=>value.workspaceName||value.workspaceId,
 docsUrl:()=>docsUrl,
 // DAT-248 (slice 4): workspaces where the person has membership (server) and exchange, which the server validates.
 workspaces:()=>workspaces.map(x=>({...x})),
 // Account console (DAT-335): What the person has just changed on the server is worth in the selector without reloading the page.
 rememberWorkspace({workspaceId,name}){const found=workspaces.find(x=>x.workspaceId===workspaceId);if(found)found.name=name;else workspaces.push({workspaceId,name});if(workspaceId===value.workspaceId)sessionInfo.setWorkspaceName(name);},
 forgetWorkspace(id){workspaces=workspaces.filter(x=>x.workspaceId!==id);},
 switchWorkspace:id=>switchFn(id),
 get:()=>({...value,groups:[...value.groups]}),
 // Workspace admins are the members of the reserved group "admin"; the server decides, this only decides what to show.
 isAdmin:()=>value.groups.includes('admin'),
 chrome:()=>({workspaceName:value.workspaceName||value.workspaceId,workspaceTag:defaults.label,userLabel:value.email,avatarInitial:(value.email[0]||'?').toUpperCase()}),
 logout:()=>logoutFn(),
};
