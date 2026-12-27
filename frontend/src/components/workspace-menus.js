import {isCreatable} from '../core/capabilities.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {resourceTypeIcon} from './resource-type-icon.js';
import {phrase, t} from '../core/i18n.js';
import {BRANCH_ICON} from './git-folders.js';
// Every Workspace menu (row, folder header, tree) is a list of entries drawn by one function.
// Entry: null = separator | {t:text, v:value, a:action, icon, off, danger, info, sub:[entries]}. Submenus open to the side given to menu().
const OFF_TEXT=phrase('Not available in this installation yet');
const P={details:'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M8 7.5v3.5M8 5v.1',rename:'M10.5 2.5l3 3L5.5 13.5h-3v-3z',move:'M2 8h10M8 4l4 4-4 4',clone:'M5.5 5.5h8v8h-8zM3 10.5v-8h8',download:'M8 2v8M4.5 7 8 10.5 11.5 7M2.5 13.5h11',share:'M8 8a2.8 2.8 0 1 0 0-5.6A2.8 2.8 0 0 0 8 8M2.5 14c0-3 2.5-4.5 5.5-4.5s5.5 1.5 5.5 4.5',certify:'M8 1.5 13 3.5v4c0 3-2 5.5-5 7-3-1.5-5-4-5-7v-4zM5.5 8l2 2 3-3.5',trash:'M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.5 9h6l.5-9',create:'M8 3v10M3 8h10',import:'M8 10.5V2M4.5 5 8 1.5 11.5 5M2.5 13.5h11'};
export const mi=name=>`<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${P[name]}"/></svg></span>`;
const offAttr=`disabled aria-disabled="true" title="${OFF_TEXT}"`;
function entry(e,side){
 if(e===null)return '<hr role="separator" aria-orientation="horizontal">';
 const off=e.off?offAttr:'',icon=e.icon??'',info=e.off&&e.info?`<span class="ws-info" aria-hidden="true">${mi('details')}</span>`:'';
 if(e.sub)return `<div class="ws-sub ws-sub-${side}"><button class="menu-item" type="button" role="menuitem" aria-haspopup="menu" aria-expanded="false" data-focus="ws-submenu-${esc(e.v)}" data-ws-submenu="${esc(e.v)}" ${off}>${icon}<span>${esc(e.t)}</span>${info}<span class="ws-sub-arrow" aria-hidden="true">${ic('chevron')}</span></button><div class="ws-submenu" role="menu">${e.sub.map(s=>entry(s,side)).join('')}</div></div>`;
 return `<button class="menu-item ${e.danger?'danger':''}" role="menuitem" data-a="${e.a||'resourceAction'}" data-value="${esc(e.v)}"${e.data?Object.entries(e.data).map(([k,v])=>` data-${k}="${esc(v??'')}"`).join(''):''} ${off}>${icon}<span>${esc(e.t)}</span>${info}</button>`;
}
export const menu=(entries,side='left')=>entries.map(e=>entry(e,side)).join('');
// Types of the Create button and of the Create submenu. What can be created is decided by isCreatable (core/capabilities.js).
export const CREATE_TYPES=['Folder','Git folder','Bundle',null,'Notebook','File','Query','Dashboard','Tess Agent','Visual data prep','Markdown',null,'ETL Pipeline','Alert','MLflow experiment'];
// File and Markdown are created through the Workspace files API (POST /v1/files).
const FILE_TYPES=['File','Markdown'];
export const createEntries=canCreate=>CREATE_TYPES.map(type=>type===null?null:{t:type==='MLflow experiment'?t('workspace.createMlExperiment'):phrase(type),v:type,a:'workspaceCreate',icon:resourceTypeIcon(type,'create'),off:!((isCreatable(type)||FILE_TYPES.includes(type))&&canCreate)});
const DOWNLOADS=['DBC archive','Source file','HTML','R markdown','IPython'],FOLDER_DOWNLOADS=[phrase('DBC archive (notebooks only)'),phrase('Zip - Source (notebooks + files only)'),phrase('Zip - HTML (notebooks only)')];
// A notebook exports as DBC, source file, HTML, R markdown or IPython; a folder as DBC, Zip - Source or Zip - HTML (format= of the export routes).
const EXPORT={'DBC archive':'dbc','Source file':'source',HTML:'html','R markdown':'rmd',IPython:'ipynb'},FOLDER_EXPORT={'DBC archive (notebooks only)':'dbc','Zip - Source (notebooks + files only)':'source-zip','Zip - HTML (notebooks only)':'html-zip'};
export const downloadEntries=(folder,notebook=false)=>folder?FOLDER_DOWNLOADS.map(t=>({t:phrase(t),v:FOLDER_EXPORT[t],a:'workspaceDownload'})):DOWNLOADS.map(t=>notebook&&EXPORT[t]?{t:phrase(t),v:EXPORT[t],a:'workspaceDownload'}:{t:phrase(t),v:'download',off:true});
// Clone works on every item the server copies (notebook, query, dashboard, folder, file, alert, Tess Agent); the reserved folders are not copied.
const CLONE_KINDS=['folder','query','app','notebook','file','alert','tess_agent'];
export const cloneable=row=>!!row&&!row.protected&&!row.virtual&&CLONE_KINDS.includes(row.kind);
export const copyEntries=[{t:'URL',v:'copyUrl'},{t:phrase('Full path'),v:'copyPath'}];
const fav=(on,off)=>({t:on?phrase('Remove from favorites'):phrase('Add to favorites'),v:'favorite',icon:ic('Favorite'),off});
// Menu of a row of the list. favorite: already a favorite. favoriteOk / shareOk: the backend handles this kind.
export function rowEntries(row,{favorite,favoriteOk,shareOk}){
 const folder=row.kind==='folder',editable=!!row.canEdit,open={t:phrase('Open in new browser tab'),v:'openTab',icon:ic('external')},details={t:phrase('View details'),v:'details',icon:mi('details')},copy={t:phrase('Copy URL/path'),v:'copy',icon:ic('Copy'),sub:copyEntries};
 const edit=[{t:phrase('Rename'),v:'rename',icon:mi('rename'),off:!editable},{t:phrase('Move'),v:'move',icon:mi('move'),off:!editable},{t:phrase('Clone'),v:'clone',a:'workspaceClone',icon:mi('clone'),off:!cloneable(row)}];
 const download={t:phrase('Download as'),v:'download',icon:mi('download'),sub:downloadEntries(folder,row.kind==='notebook')},share={t:phrase('Share (Permissions)'),v:'share',icon:mi('share'),off:!shareOk};
 const trash={t:folder?phrase('Move this folder to Trash'):phrase('Move to Trash'),v:'delete',icon:mi('trash'),danger:true,off:!editable};
 // DAT-248 (WSP-01): Git folder has Git... (Opens Git dialog: branch, Pull, Commit & Push, Reset) as in reference.
 const git=row.gitFolder?[{t:t('git.menu.git'),v:'git',a:'gitOpenRow',icon:BRANCH_ICON,data:{id:row.id}},null]:[];
 if(folder)return [open,details,copy,null,...git,{t:phrase('Create'),v:'create',icon:mi('create'),off:!row.canCreate,sub:createEntries(row.canCreate)},null,...edit,null,{t:phrase('Import'),v:'import',a:'workspaceImport',icon:mi('import'),off:!row.canCreate},download,null,share,fav(favorite,!favoriteOk),null,trash];
 // the reference product lists by type: a notebook has Download as and certification; a query has neither; a dashboard has certification only.
 const certify={t:phrase('Assign certification'),v:'certify',icon:mi('certify'),a:'certifyOpen',data:{kind:row.kind==='notebook'?'notebook':'dashboard',id:row.ref?.id||row.id,name:row.name||row.title||'',certification:row.certification||'',etag:row.certificationEtag||''}},query=row.kind==='query',notebook=row.kind==='notebook';
 return [open,details,copy,null,...edit,null,...(notebook?[download,null]:[]),share,fav(favorite,!favoriteOk),...(query?[]:[certify]),null,trash];
}
export const headerEntries=({favorite,favoriteOk,canCreate=false})=>[{t:phrase('View details'),v:'details',icon:mi('details')},{t:phrase('Copy URL/path'),v:'copy',icon:ic('Copy'),sub:copyEntries},null,{t:phrase('Import'),v:'import',a:'workspaceImport',icon:mi('import'),off:!canCreate},{t:phrase('Download as'),v:'download',icon:mi('download'),sub:downloadEntries(true)},null,fav(favorite,!favoriteOk)];
// Tree: folders (Home, folders) and the Shared with me entry (Create, Import and Share shown disabled with the info mark).
export const treeEntries=(row,{favorite,favoriteOk,shareOk,shared=false})=>{
 const can=!shared&&!!row?.canCreate;
 return [{t:phrase('Open in new browser tab'),v:'openTab',icon:ic('external')},{t:phrase('Copy URL/path'),v:'copy',icon:ic('Copy'),sub:shared?[{t:'URL',v:'copyUrl'}]:copyEntries},null,{t:phrase('Create'),v:'create',icon:mi('create'),off:!can,info:shared,sub:createEntries(can)},null,{t:phrase('Import'),v:'import',a:'workspaceImport',icon:mi('import'),off:!can,info:shared},{t:phrase('Download as'),v:'download',icon:mi('download'),off:shared,sub:downloadEntries(true)},null,{t:phrase('Share (Permissions)'),v:'share',icon:mi('share'),off:shared||!shareOk,info:shared},fav(favorite,shared||!favoriteOk)];
};
export const viewEntries=()=>[{t:phrase('Open in new browser tab'),v:'openTab',icon:ic('external')},{t:phrase('Copy URL'),v:'copyUrl',icon:ic('Copy')}];
