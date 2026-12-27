import {standardModal} from '../components/modal-standard.js';
import {S} from '../core/store.js';
import {catalogScope} from '../core/catalog-cache.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {activeColumns} from '../components/workspace-table.js';
import {resourceTypeOption} from '../components/resource-type-options.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';
import {displayName,titleName,trashRetentionDays} from '../services/workspace-api.js';
import {isFavorite,workspaceState,favoritable,shareable,ancestorsOf} from '../actions/workspace.js';
import {sessionInfo} from '../core/session-info.js';
import {workspaceMoreDialog} from './workspace-more.js';
import {menu,createEntries,rowEntries,headerEntries,treeEntries,viewEntries} from '../components/workspace-menus.js';
import {PANEL_SORTS,panelTreeOn} from '../components/workspace-tree.js';
import {phrase, t} from '../core/i18n.js';
const OFF_TEXT=phrase('Not available in this installation yet');
const item=(text,action,value,disabled=false)=>`<button class="menu-item" role="menuitem" data-a="${action}" data-value="${esc(value)}" ${disabled?`disabled aria-disabled="true" title="${OFF_TEXT}"`:''}>${esc(text)}</button>`;
const createMenu=canCreate=>menu(createEntries(canCreate),'right');
const TYPES=[['Notebooks','Notebook'],['Queries','Query'],['Dashboards','Dashboard'],['Tess Agents','Tess Agent'],['Folders','Folder'],['Git folders','Git folder'],['Files','File'],['Alerts','Alert'],['Visual data prep','Visual data prep'],['Migration Projects','Migration Project']],REAL_TYPES=['Notebook','Query','Dashboard','Folder','Git folder','File','Alert','Tess Agent','Visual data prep','Migration Project'];
// Owner filter list: "Me (<e-mail>)" first, then the other owners present. Also redrawn alone while the person types in the search box.
export const ownerList=u=>{const q=(u.ownerQuery||'').toLowerCase(),me=sessionInfo.get().email||'',others=[...new Set((u.view?u.viewItems:u.query?.trim()?(u.search?.scope===catalogScope()?u.search.items:[]):u.items||[]).map(r=>r.owner).filter(o=>o&&o!==me))];return [...(me?[[phrase`Me (${me})`,me]]:[]),...others.map(o=>[o,o])].filter(([label])=>!q||label.toLowerCase().includes(q)).map(([label,value])=>`<button class="menu-item resource-type-option" role="menuitemcheckbox" aria-checked="${u.owners.includes(value)}" data-a="workspaceOwner" data-value="${esc(value)}"><span class="type-checkbox" aria-hidden="true">${u.owners.includes(value)?'✓':''}</span><span>${esc(label)}</span></button>`).join('')||`<p class="menu-empty">${phrase`No owners found`}</p>`;};
const descendantOf=(u,id,ancestorId)=>{for(let row=u.rows.get(id);row;row=u.rows.get(row.parent))if(row.id===ancestorId)return true;return false;};
export function workspaceOverlay(o){
 if(!['create','folderActions','resourceActions','treeActions','trashActions','columns','typeFilter','ownerFilter','modifiedFilter','resourceForm','editorSort','editorTreeView'].includes(o.type))return null;
 const u=workspaceState(),row=u.rows.get(o.id||u.folder);
 if(o.type==='create')return createMenu(!!row?.canCreate);
 // SQL Editor panel: order of the folder contents and Tree view ON/OFF.
 if(o.type==='editorSort')return PANEL_SORTS.map(([value,key])=>{const on=(u.panelSort||'name')===value;return `<button class="menu-item" role="menuitemradio" aria-checked="${on}" data-a="editorWsSort" data-value="${value}"><span class="checkmark">${on?'✓':''}</span>${esc(t(key))}</button>`;}).join('');
 if(o.type==='editorTreeView')return [['on','workspace.treeViewOn'],['off','workspace.treeViewOff']].map(([value,key])=>{const on=(value==='on')===panelTreeOn(u);return `<button class="menu-item" role="menuitemradio" aria-checked="${on}" data-a="editorWsTreeView" data-value="${value}"><span class="checkmark">${on?'✓':''}</span>${esc(t(key))}</button>`;}).join('');
 if(o.type==='treeActions'){const id=String(o.id||'');if(id==='view:shared')return menu(treeEntries(null,{shared:true}),'right');if(id.startsWith('view:'))return menu(viewEntries(),'right');if(!row)return `<p role="alert">${phrase`This item is unavailable.`}</p>`;return menu(treeEntries(row,{favorite:isFavorite(u,row),favoriteOk:favoritable(row),shareOk:shareable(row)}),'right');}
 if(o.type==='trashActions')return item(phrase('Permanently delete'),'trashAction','purge')+item(phrase('Restore'),'trashAction','restore');
 if(['folderActions','resourceActions'].includes(o.type)){
  if(!row)return `<p role="alert">${phrase`This item is unavailable.`}</p>`;
  return menu(o.type==='folderActions'?headerEntries({favorite:isFavorite(u,row),favoriteOk:favoritable(row),canCreate:!!row.canCreate}):rowEntries(row,{favorite:isFavorite(u,row),favoriteOk:favoritable(row),shareOk:shareable(row)}));
 }
 if(o.type==='columns'){const on=u.view?(u.viewColumns[u.view]||[]):u.columns;return activeColumns().filter(([id])=>id!=='name'&&id!=='star').map(([id,label])=>`<button role="menuitemcheckbox" aria-checked="${on.includes(id)}" class="menu-item" data-a="workspaceColumn" data-value="${id}"><span class="checkmark">${on.includes(id)?'✓':''}</span>${label}</button>`).join('');}
 if(o.type==='typeFilter')return TYPES.map(([label,type])=>REAL_TYPES.includes(type)?resourceTypeOption(label,type,u.types.includes(type)):`<button class="menu-item resource-type-option" role="menuitemcheckbox" aria-checked="false" disabled aria-disabled="true" title="${OFF_TEXT}"><span class="type-checkbox" aria-hidden="true"></span>${resourceTypeIcon(type,'menu')}<span>${esc(label)}</span></button>`).join('');
 if(o.type==='ownerFilter')return `<label class="ws-owner-search">${ic('Search')}<input type="search" aria-label="${phrase`Search owners`}" placeholder="${phrase`Search`}" autocomplete="off" data-in="workspaceOwnerSearch" value="${esc(u.ownerQuery||'')}"></label><div class="ws-owner-list" data-owner-list>${ownerList(u)}</div>`;
 if(o.type==='modifiedFilter')return [[phrase('Anytime'),''],[phrase('Within 24 hours'),'1'],[phrase('Within 7 days'),'7'],[phrase('Within 30 days'),'30']].map(([t,v])=>{const on=(u.modified||'')===v;return `<button class="menu-item" role="menuitemradio" aria-checked="${on}" data-a="workspaceModified" data-value="${v}"><span class="checkmark">${on?'✓':''}</span>${t}</button>`;}).join('');
 // resourceForm: new folder, rename, move / restore, move to Trash, permanently delete, empty Trash
 const target=o.id?(u.rows.get(o.id)||u.viewItems.find(r=>r.id===o.id)):null,name=target?displayName(target):'';
 const frame=(title,body,{id='dialog-title',titleHtml,className}={})=>standardModal({id,title,titleHtml,body,className,closeAction:'closeOverlay'});
 const err=o.error?`<div class="form-error" role="alert">${esc(o.error)}</div>`:'';
 if(['clone','import'].includes(o.operation))return workspaceMoreDialog(o.operation);
 if(['move','restore','pick'].includes(o.operation)){
  if(o.sub==='newFolder')return folderDialog(o,frame,err,'moveNewCancel');
  if(o.confirm)return frame(phrase('Change who has access?'),`<p>${phrase`Moving these items will update their permission settings according to the new parent folder, if permissions differ.`}</p>${err}<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn primary" type="button" data-a="moveSubmit" ${o.saving?'disabled':''}>${phrase`Confirm`}</button></footer>`);
  const folder=u.rows.get(o.folder),crumbs=[...ancestorsOf(u,o.folder),...(folder?[folder]:[])],forYou=o.scope==='foryou',moving=(o.ids||[o.id]).map(id=>u.rows.get(id)).filter(Boolean),ok=!forYou&&!!(o.anyFolder?folder:folder?.canCreate)&&!(o.operation==='move'&&moving.length&&moving.every(r=>r.parent===o.folder));
  return frame(o.title||(o.ids?.length>1?phrase`Move ${o.ids.length} items`:phrase`Move "${name}"`),`<div class="ws-move"><label class="ws-move-search"><input type="search" aria-label="${phrase`Search`}" placeholder="${phrase`Search`}" autocomplete="off" data-in="moveSearch" value="${esc(o.query||'')}"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3.5h12L9.5 9v4l-3 1.5V9z"/></svg></label><div class="ws-move-pills" role="radiogroup" aria-label="${phrase`Scope`}"><button type="button" class="pill btn" role="radio" aria-checked="${forYou}" data-a="moveScope" data-value="foryou">${phrase`For you`}</button><button type="button" class="pill btn" role="radio" aria-checked="${!forYou}" data-a="moveScope" data-value="all">${phrase`All`}</button></div><div class="ws-move-to"><span>${o.toLabel?esc(o.toLabel):phrase('Move to:')}</span><nav class="ws-move-crumbs" aria-label="${phrase`Move to`}">${crumbs.map((r,i)=>`${i?ic('chevron'):''}<button type="button" data-a="moveEnter" data-id="${esc(r.id)}"${i===crumbs.length-1?' aria-current="true"':''}>${esc(titleName(r))}</button>`).join('')}</nav><button type="button" class="icon-btn" data-a="moveNewFolder" aria-label="${phrase`Create folder`}" ${folder?.canCreate?'':'disabled aria-disabled="true"'}>${ic('plus')}</button></div><div class="ws-move-list" data-move-list>${moveList(o,u)}</div></div>${err}<footer><button class="btn" type="button" data-a="${o.operation==='pick'?o.cancelAction||'clonePickCancel':'closeOverlay'}">${phrase`Cancel`}</button><button class="btn primary" type="button" data-a="moveSubmit" ${ok&&!o.saving?'':'disabled'}>${o.saving?phrase('Saving...'):o.confirmLabel||phrase('Move')}</button></footer>`);
 }
 if(o.operation==='create')return folderDialog(o,frame,err,'closeOverlay');
 if(o.operation==='createFile'){
  const current=o.draft?.language??'Python';
  return frame(t('workspace.fileDialog.title'),`<form data-submit="workspaceForm">
    <label class="form-field" for="file-language">${esc(t('workspace.fileDialog.language'))}
      <select id="file-language" name="language" data-in="workspaceDraft" ${o.saving?'disabled':''}>
        <option value="Python" ${current==='Python'?'selected':''}>Python (.py)</option>
        <option value="SQL" ${current==='SQL'?'selected':''}>SQL (.sql)</option>
      </select>
    </label>${err}
    <footer><button class="btn" type="button" data-a="closeOverlay">${esc(t('bundle.cancel'))}</button>
    <button class="btn primary" type="submit" ${o.saving?'disabled':''}>${esc(t('workspace.folderDialog.create'))}</button></footer>
  </form>`,{className:'workspace-create-dialog'});
 }
 if(o.operation==='rename')return frame(phrase('Rename'),`<form data-submit="workspaceForm"><input id="resource-name" name="name" aria-label="${phrase`Name`}" data-in="workspaceDraft" autocomplete="off" maxlength="120" value="${esc(o.draft?.name??target?.name??'')}">${err}<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving?'disabled':''}>Ok</button></footer></form>`);
 if(o.operation==='delete')return frame(phrase('Confirm and move to Trash'),`<form data-submit="workspaceForm"><p>${o.ids?.length>1?phrase`Are you sure you want to move ${o.ids.length} items to the trash?`:`${phrase`Are you sure you want to move`} <b>${esc(name)}</b> ${phrase`to the trash?`}`}${trashRetentionDays()?phrase` Items in the trash are permanently deleted after ${trashRetentionDays()} days.`:''}</p><label class="ws-confirm-skip"><input type="checkbox" name="skip"> ${phrase`Don't show me this again`}</label>${err}<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn danger" type="submit" ${o.saving?'disabled':''}>${phrase`Confirm and move to Trash`}</button></footer></form>`,{titleHtml:`<span class="ws-confirm-title">${ALERT}${phrase`Confirm and move to Trash`}</span>`});
 if(o.operation==='purge')return frame(phrase('Delete'),`<form data-submit="workspaceForm"><p>${phrase`Are you sure you want to delete ${esc(name)}? This cannot be undone.`}</p>${err}<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn danger" type="submit" ${o.saving?'disabled':''}>${phrase`Delete`}</button></footer></form>`);
 return frame(phrase('Empty Trash'),`<form data-submit="workspaceForm"><p>${phrase`Are you sure you want to permanently delete all items in this trash folder? This cannot be undone.`}</p>${trashRetentionDays()?`<p>${phrase`Note: items in the Trash are automatically permanently deleted after ${trashRetentionDays()} days.`}</p>`:''}${err}<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn danger" type="submit" ${o.saving?'disabled':''}>${phrase`Confirm and delete`}</button></footer></form>`);
}
const ALERT='<svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 14.7 13.5H1.3zM8 6.2v3.3M8 11.5v.1"/></svg>';
function folderDialog(o,frame,err,cancel){
 return frame(t('workspace.folderDialog.title'),`<form data-submit="workspaceForm">
   <label class="form-field" for="resource-name">${esc(t('workspace.folderDialog.name'))}
     <input id="resource-name" name="name" data-in="workspaceDraft" autocomplete="off" maxlength="120" required value="${esc(o.draft?.name??'')}">
   </label>${err}
   <footer><button class="btn" type="button" data-a="${cancel}">${esc(t('bundle.cancel'))}</button>
   <button class="btn primary" type="submit" ${o.saving?'disabled':''}>${esc(t('workspace.folderDialog.create'))}</button></footer>
 </form>`,{className:'workspace-create-dialog'});
}
// Contents of the folder shown in Move: folders open with the arrow, everything else is gray and disabled. Also redrawn alone while the person types in Search.
export function moveList(o,u){
 if(o.scope==='foryou'){
  const f=o.forYou;if(!f||f.status==='loading')return `<p class="ws-move-note">${phrase`Loading...`}</p>`;if(f.status==='error')return `<p class="form-error" role="alert">${esc(f.error)}</p>`;
  const q=(o.query||'').toLowerCase(),skip=new Set(o.ids||[o.id]),items=f.items.filter(r=>!skip.has(r.id)&&(!q||r.name.toLowerCase().includes(q)));
  return items.map(r=>`<button type="button" class="ws-move-row" data-a="moveEnter" data-id="${esc(r.id)}" title="${esc(r.path||'')}">${resourceTypeIcon('Folder','menu')}<span>${esc(r.name)}</span>${ic('chevron')}</button>`).join('')||`<p class="ws-move-note">${phrase`No recent or favorite folders`}</p>`;
 }
 const list=u.children[o.folder];if(!list||list.status==='loading')return `<p class="ws-move-note">${phrase`Loading...`}</p>`;if(list.status==='error')return `<p class="form-error" role="alert">${esc(list.error)}</p>`;
 const q=(o.query||'').toLowerCase(),items=list.items.filter(r=>!q||displayName(r).toLowerCase().includes(q));
 return items.map(r=>r.kind==='folder'&&r.id!==o.id?`<button type="button" class="ws-move-row" data-a="moveEnter" data-id="${esc(r.id)}">${resourceTypeIcon(r.type,'menu')}<span>${esc(displayName(r))}</span>${ic('chevron')}</button>`:`<div class="ws-move-row" aria-disabled="true">${resourceTypeIcon(r.type,'menu')}<span>${esc(displayName(r))}</span></div>`).join('')||`<p class="ws-move-note">${phrase`No items`}</p>`;
}

