import {standardModal} from '../components/modal-standard.js';
import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import ART from '../core/discover-form-art.json';
import {discoverDomainForm} from '../components/discover-domain-form.js';
import {discoverGrantDialog} from '../components/discover-permissions.js';
import {discoverPageForm} from '../components/discover-page-form.js';
import {phrase, t} from '../core/i18n.js';
import {UNAVAILABLE_TEXT} from '../core/capabilities.js';
import {supportsDiscoverType} from '../services/discover-api.js';
import {glyph} from '../core/dc-icons.js';
import {MORE_TYPE_GLYPH} from '../core/more-type-glyphs.js';

const item=(label,action,extra='')=>`<button class="menu-item" role="menuitem" data-a="${action}" ${extra}>${label}</button>`;
function listbox(label,body){return `<div class="popover discover-picker" role="listbox" aria-label="${label}" data-pop-root tabindex="-1">${body}</div>`;}
const option=(label,action,selected,extra='')=>`<button class="menu-item" role="option" aria-selected="${!!selected}" data-a="${action}" ${extra}>${selected?ic('check'):'<span class="discover-option-spacer"></span>'}${label}</button>`;
export function discoverOverlay(o){
 if(!o.type.startsWith('discover'))return null;const u=S.ui.discover||{},form=u.form,domain=u.allDomains?.find(d=>d.id===o.id&&d.exists)||u.allDomains?.find(d=>d.id===o.id);
 if(o.type==='discoverDomainForm')return discoverDomainForm(form);
 if(o.type==='discoverPageForm')return discoverPageForm(form,u.localDomains||[]);
 if(o.type==='discoverPermissionGrant')return discoverGrantDialog(u.permissionsState?.form);
 if(o.type==='discoverTrash')return standardModal({id:'discover-trash-title',title:o.page?t('discoverPage.trashTitle'):phrase('Delete domain'),body:`<p>${o.page?esc(t('discoverPage.trashConfirm',{name:o.name||''})):phrase`Move ${esc(domain?.name||phrase('this domain'))} to Trash?`}</p>`,footer:`<button class="btn" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn danger" data-a="discoverConfirmTrash">${phrase`Delete`}</button>`,closeAction:'closeOverlay',closeLabel:t('discoverPage.close')});
 if(o.type==='discoverFeedback')return standardModal({id:'discover-feedback-title',title:phrase('Send feedback'),body:`<form data-submit="discoverSendFeedback"><label class="form-field" for="discover-feedback">${phrase`Feedback`}<textarea id="discover-feedback" name="feedback" required></textarea></label><footer><button type="button" class="btn" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn primary">${phrase`Send`}</button></footer></form>`,closeAction:'closeOverlay',closeLabel:t('discoverPage.close')});
 if(o.type==='discoverScope')return listbox(phrase('Scope options'),[['current',phrase('Current workspace')],['all',phrase('All workspaces')]].map(([value,label])=>option(label,'discoverScopeSelect',u.scope===value,`data-value="${value}" `)).join(''));
 if(o.type==='discoverTypes'){
  const types=Object.entries(ART.moreTypes).filter(([name])=>name.toLowerCase().includes((o.query||'').toLowerCase())).map(([name,art])=>{
   const svg=MORE_TYPE_GLYPH[name]?glyph(MORE_TYPE_GLYPH[name]):art;
   const available=supportsDiscoverType(name);
   const state=available?'':` disabled aria-disabled="true" title="${esc(UNAVAILABLE_TEXT)}"`;
   return option(`<span class="discover-type-option-icon">${svg}</span>${esc(phrase(name))}`,'discoverType',available&&u.types?.includes(name),`data-value="${esc(name)}"${state}`);
  }).join('');
  return listbox(phrase('More types options'),`<input type="search" placeholder="${phrase`Search types`}" aria-label="${phrase`Search types`}" value="${esc(o.query||'')}" data-in="discoverTypeSearch" data-focus="discover-type-search"><div class="discover-type-options">${types}</div>`);
 }
 if(o.type==='discoverDomains'){const domains=(u.localDomains||[]).filter(d=>!d.deletedAt&&d.name.toLowerCase().includes((o.query||'').toLowerCase()));return listbox(phrase('Domain options'),`<input aria-label="${phrase`Search domains`}" placeholder="${phrase`Search`}" value="${esc(o.query||'')}" data-in="discoverDomainMenuQuery" data-focus="discover-domain-filter">${u.domain?option(phrase('Clear selection'),'discoverDomainSelect',false,'data-id=""'):''}${domains.map(d=>option(esc(d.name),'discoverDomainSelect',u.domain===d.id,`data-id="${esc(d.id)}"`)).join('')||`<p class="muted">${phrase`No results found`}</p>`}`);}
 if(o.type==='discoverLocation')return listbox(phrase('Location options'),(u.real?['',...(u.locations||[])]:['',phrase('Workspace'),'samples.bakehouse']).map(value=>option(value||phrase('All locations'),'discoverLocationSelect',u.locationLabel===value,`data-value="${value}"`)).join(''));
 let body='',name='';
 if(o.type==='discoverCreate'){name=phrase('Create');body=(u.canManage||!u.real?item(phrase('Create domain'),'discoverCreateDomain'):'')+item(phrase('Create page'),'discoverCreatePage');}
 if(o.type==='discoverMore'){name=phrase('More actions');body=item(phrase('Manage domains'),'discoverManage');}
 if(o.type==='discoverEdit'){name=phrase('Edit');body=item(phrase('Edit sections'),'discoverEditSections');}
 if(o.type==='discoverDomainActions'){name=phrase('Domain actions');body=domain?.exists?domain.deletedAt?item(phrase('Restore'),'discoverRestoreDomain',`data-id="${esc(domain.id)}"`):item(phrase('Edit domain'),'discoverEditDomain',`data-id="${esc(domain.id)}"`)+item(phrase('Delete domain'),'discoverTrashDomain',`data-id="${esc(domain.id)}"`):item(phrase('Dismiss for me'),'discoverDismissRecommendation','data-value="me"')+item(phrase('Dismiss for all'),'discoverDismissRecommendation','data-value="all"');}
 return body?`<div class="popover" role="menu" aria-label="${name}" data-pop-root tabindex="-1">${body}</div>`:'';
}
