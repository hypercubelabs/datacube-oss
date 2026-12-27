import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {contextualPanel} from './contextual-panel.js';
import {workspaceRowIcon} from './workspace-resource-icon.js';
import {titleName} from '../services/workspace-api.js';
import {date} from './workspace-table.js';
import {isFavorite,favoritable} from '../actions/workspace.js';
import {tagsSection} from './tags-editor.js';
import {permissionsSection} from './permissions-section.js';
import {lineageSection} from './lineage-section.js';
import {TAG_KINDS} from '../services/tags-api.js';
import {personLabel,UNKNOWN_USER} from '../services/people.js';
import '../styles/components/asset-details.css';
// Side panel of the Workspace ("View details" and the info mark next to a name). Shows what the server has for the item;
// what it does not have yet is listed and marked as not available.
const OFF=phrase('Not available in this installation yet');
const row=(key,value)=>`<div class="metadata-row"><dt>${esc(key)}</dt><dd>${esc(value??'—')}</dd></div>`;
// Size as the reference product writes it: 1.13 KB.
const size=bytes=>!Number.isFinite(bytes)?null:bytes<1024?`${bytes} B`:bytes<1048576?`${(bytes/1024).toFixed(2)} KB`:`${(bytes/1048576).toFixed(2)} MB`;
const LANGUAGES={python:phrase('Python'),sql:'SQL',scala:'Scala',r:'R',markdown:'Markdown'};
const createdRow=item=>{const who=item.createdBy?personLabel(item.createdBy):null;return `<div class="metadata-row"><dt>${phrase`Created`}</dt><dd>${esc(date(item.createdAt))}${who&&who!==UNKNOWN_USER?`<br><span class="metadata-unavailable">${phrase`by ${esc(who)}`}</span>`:''}</dd></div>`;};
// Description: text saved on the asset (PATCH /v1/assets/{id}); "Add a description" turns into a box with Save / Cancel.
function descriptionSection(item,u){
 const d=u.details,editable=u.rows.has(item.id)&&item.revision!=null;
 if(d?.editing&&editable)return `<div class="metadata-description-edit"><textarea id="ws-description" maxlength="10000" rows="4" aria-label="${phrase`Description`}" data-in="detailsDesc" ${d.saving?'disabled':''}>${esc(d.draft||'')}</textarea>${d.error?`<div class="form-error" role="alert">${esc(d.error)}</div>`:''}<div class="metadata-description-actions"><button class="btn primary" data-a="detailsDescSave" ${d.saving?'disabled':''}>${d.saving?phrase('Saving...'):phrase('Save')}</button><button class="btn" data-a="detailsDescCancel" ${d.saving?'disabled':''}>${phrase`Cancel`}</button></div></div>`;
 const edit=text=>editable?`<button class="text-link" data-a="detailsDescEdit">${text}</button>`:`<button class="text-link" disabled aria-disabled="true" title="${OFF}">${text}</button>`;
 return item.description?`<p class="metadata-description">${esc(item.description)}</p>${edit(phrase('Edit'))}`:edit(phrase('Add a description'));
}
const missing=()=>`<p class="metadata-unavailable">${OFF}</p>`;
export function workspaceDetails(){
 const u=S.ui.workspace,item=u.rows.get(u.details?.id)||u.viewItems?.find(r=>r.id===u.details?.id);
 if(!item)return '';
 const drafts=item.role==='drafts'||(!!u.roots?.drafts&&u.roots.drafts.id===item.id),rid=item.ref?.id||item.id,tagKind=item.kind==='app'?'dashboard':item.kind,type=item.type||phrase('Asset'),kind=drafts?'drafts folder':type.toLowerCase(),name=titleName(item),fav=isFavorite(u,item),path=item.path||item.location||'';
 const about=row(phrase('Owner'),item.owner)+(item.createdAt?createdRow(item):'')+(item.updatedAt?row(phrase('Last modified'),date(item.updatedAt)):'')+(item.language?row(phrase('Language'),LANGUAGES[String(item.language).toLowerCase()]||item.language):'')+(size(item.sizeBytes)?row(phrase('Size'),size(item.sizeBytes)):'')+(item.deletedAt?row(phrase('Deleted'),date(item.deletedAt)):'')+(item.sharedAt?row(phrase('Shared'),date(item.sharedAt)):'');
 const body=`<div class="metadata-identity"><span class="metadata-type" role="img" aria-label="${esc(type)}">${workspaceRowIcon(item,name,'metadata')}</span><h3>${esc(name)}</h3><button class="icon-btn ${fav?'is-favorite':''}" data-a="favorite" data-id="${esc(item.id)}" aria-pressed="${fav}" aria-label="${fav?phrase('Remove from favorites'):phrase('Add to favorites')}" ${favoritable(item)?'':`disabled aria-disabled="true" title="${OFF}"`}>${ic('Favorite')}</button></div>`
  +(path?`<div class="metadata-path" title="${esc(path)}"><span>${esc(path)}</span></div>`:'')
  +`<section class="metadata-section"><h4>${phrase`About this ${esc(kind)}`}</h4><dl>${about}</dl></section><section class="metadata-section"><h4>${phrase`Description`}</h4>${descriptionSection(item,u)}</section><section class="metadata-section"><h4>${phrase`Permissions`}</h4>${permissionsSection({kind:item.kind,id:rid,name,compact:true})}</section>${type==='Folder'?'':`<section class="metadata-section"><h4>${phrase`Tags`}</h4>${TAG_KINDS.includes(tagKind)?tagsSection({kind:tagKind,id:rid,name,heading:false}):missing()}</section><section class="metadata-section"><h4>${phrase`Lineage`}</h4>${lineageSection({kind:tagKind,id:rid,compact:true})}</section>`}`;
 // The same menu as the row of the item, next to Close (only for items of the folder tree: Shared with me and Trash rows have no row menu).
 const actions=u.rows.has(item.id)?`<button class="icon-btn" data-a="workspaceMenu" data-menu="resourceActions" data-id="${esc(item.id)}" data-focus="details-actions" aria-haspopup="menu" aria-label="${phrase`Overflow actions for ${esc(name)}`}">${ic('Overflow actions')}</button>`:'';
 return contextualPanel({title:drafts?phrase('Drafts folder details'):phrase`${type} details`,label:phrase('Asset information'),body,actions,closeAction:'workspaceCloseDetails'});
}
