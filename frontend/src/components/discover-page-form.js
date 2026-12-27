// Create and edit a Discover page (DAT-248, GOV-07): a business term with title, subtitle, rich text and an optional domain,
// in the same dialog shape and rich text editor as Create domain. Saved by Manage Discover holders through /v1/discover/pages.
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {renderRichDoc} from '../ui/rich-text.js';
import {discoverRichToolbar,discoverRichChild} from './discover-rich-toolbar.js';
import {standardModal} from './modal-standard.js';

export function discoverPageForm(form={},domains=[]){
 const draft=form.draft||{},locked=!!form.saving||form.canEdit===false,live=domains.filter(d=>!d.deletedAt);
 const canPublish=!form.id||draft.state==='DRAFT';
 const options=[`<option value="">${esc(t('discoverPage.noDomain'))}</option>`,...live.map(d=>`<option value="${esc(d.id)}" ${draft.domainId===d.id?'selected':''}>${esc(d.name)}</option>`)].join('');
 const body=`<form id="discover-page-form" data-submit="discoverSavePage" class="discover-domain-body"><fieldset ${locked?'disabled':''}>`
  +`<label class="discover-domain-field"><span>${esc(t('discoverPage.title'))}</span><input id="discover-page-name" name="title" autocomplete="off" required maxlength="255" value="${esc(draft.title||'')}" data-in="discoverPageField" data-field="title" data-focus="discover-page-name"></label>`
  +`<label class="discover-domain-field"><span>${esc(t('discoverPage.subtitle'))}</span><textarea name="subtitle" rows="2" maxlength="1000" data-in="discoverPageField" data-field="subtitle" data-focus="discover-page-subtitle">${esc(draft.subtitle||'')}</textarea></label>`
  +`<label class="discover-domain-field"><span>${esc(t('discoverPage.domain'))}</span><select name="domainId" data-in="discoverPageField" data-field="domainId" data-focus="discover-page-domain">${options}</select></label>`
  +`<div class="discover-domain-field"><label id="discover-page-content-label">${esc(t('discoverPage.content'))}</label><div class="discover-rich-editor">${discoverRichToolbar(form)}<div class="discover-rich-content" role="textbox" contenteditable="${!locked}" aria-multiline="true" aria-labelledby="discover-page-content-label" data-in="discoverDomainDescription" data-focus="discover-domain-description" data-placeholder="${esc(t('discoverPage.placeholder'))}">${renderRichDoc(draft.descriptionDoc,draft.description||'')}</div></div></div>`
  +`</fieldset>${form.error?`<p class="form-error" role="alert">${esc(form.error)}</p>`:''}</form>`;
 const footer=`<button type="button" class="btn" data-a="discoverClose" ${form.saving?'disabled':''}>${esc(t('discoverPage.cancel'))}</button><button class="btn${canPublish?'':' primary'}" type="submit" form="discover-page-form" ${locked?'disabled':''}>${esc(t(form.saving?'discoverPage.saving':canPublish?'discoverPage.saveDraft':'discoverPage.save'))}</button>${canPublish?`<button class="btn primary" type="button" data-a="discoverPublishPage" data-publish="true" ${locked?'disabled':''}>${esc(t('discoverPage.publish'))}</button>`:''}`;
 return standardModal({
  id:'discover-page-title',title:t(form.id?'discoverPage.edit':'discoverPage.create'),className:'discover-domain-dialog',
  body,footer,afterBody:locked?'':discoverRichChild(form),busy:!!form.saving,
  closeAction:'discoverClose',closeLabel:t('discoverPage.close'),closeDisabled:!!form.saving,
 });
}
/** A page as Discover shows it: title, subtitle, domain and the rich text, with Edit and Delete for Manage Discover holders. */
export function discoverPageView(p,domains=[]){
 const domain=domains.find(d=>d.id===p.domainId);
 return `<header class="discover-domain-detail-heading"><h1>${esc(p.title)}</h1><span class="spacer"></span>${p.state==='DRAFT'?`<span class="discover-draft-tag" role="status">${esc(t('discoverPage.draft'))}</span>`:''}${p.canEdit?`<button class="btn" data-a="discoverPagePublish" data-publish="${p.state==='DRAFT'}">${esc(t(p.state==='DRAFT'?'discoverPage.publish':'discoverPage.unpublish'))}</button><button class="btn" data-a="discoverTrashPage" data-id="${esc(p.id)}">${esc(t('discoverPage.delete'))}</button><button class="btn primary" data-a="discoverEditPage" data-id="${esc(p.id)}">${esc(t('discoverPage.edit'))}</button>`:''}</header>${p.subtitle?`<p class="discover-card-description">${esc(p.subtitle)}</p>`:''}${domain?`<p><button class="discover-text-btn" data-a="discoverDomain" data-id="${esc(domain.id)}">${esc(domain.name)}</button></p>`:''}<div class="discover-domain-description">${renderRichDoc(p.contentDoc,p.content||'')}</div>`;
}
