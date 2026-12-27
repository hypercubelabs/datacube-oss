import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {skeleton} from '../shell/skeletons.js';
import {personLabel} from '../services/people.js';

export function pageMarketplaceProvider(u){
 const tab=['listings','requests','profiles'].includes(u.consoleTab)?u.consoleTab:'listings',data=u.consoleData||{};
 const button=(label,action,row,extra='')=>`<button type="button" class="marketplace-link" data-a="${action}" data-id="${esc(row.id)}" data-revision="${row.revision}" ${extra} ${u.consoleBusy?'disabled':''}>${t('marketplace.'+label)}</button>`;
 let body;
 if(u.status==='loading')body=skeleton(t('marketplace.loading'));
 else if(u.status==='error')body=`<div class="marketplace-state" role="alert">${esc(u.error)}<button class="marketplace-btn" data-a="marketplaceRetry">${t('marketplace.retry')}</button></div>`;
 else{
  const rows=tab==='listings'?data.listings||[]:tab==='profiles'?data.providers||[]:data.requests||[];
  const rendered=rows.map(row=>{
   if(tab==='profiles')return `<tr><td>${esc(row.name)}</td><td>${esc(row.website)}</td><td>${button('edit','marketplaceProfileEdit',row)}</td></tr>`;
   if(tab==='requests')return `<tr><td>${esc(row.listingName)}</td><td>${esc(personLabel(row.subjectId))}</td><td>${esc(phrase(row.status))}</td><td><div class="marketplace-console-row-actions">${row.status==='Pending'?button('approve','marketplaceProviderAccess',row,'data-action="approve"')+button('reject','marketplaceProviderAccess',row,'data-action="reject"'):row.status==='Installed'?button('revoke','marketplaceProviderAccess',row,'data-action="revoke"'):''}</div></td></tr>`;
   return `<tr><td><button class="marketplace-link" data-a="marketplaceListingEdit" data-id="${esc(row.id)}" ${row.state==='published'?'disabled':''}>${esc(row.name)}</button></td><td>${esc(row.providerName)}</td><td>${esc(phrase(row.state))}</td><td><div class="marketplace-console-row-actions">${row.state==='published'?button('unpublish','marketplaceListingAction',row,'data-action="unpublish"'):button('edit','marketplaceListingEdit',row)+button('publish','marketplaceListingAction',row,'data-action="publish"')+button('delete','marketplaceListingAction',row,'data-action="archive"')}</div></td></tr>`;
  }).join('');
  const columns=tab==='profiles'?['name','website','actions']:tab==='requests'?['name','requester','status','actions']:['name','provider','status','actions'];
  const cursor=tab==='profiles'?data.providerCursor:tab==='requests'?data.accessCursor:data.listingCursor;
  body=`<div class="discover-manage-scroll"><table class="discover-manage-table marketplace-requests-table"><thead><tr>${columns.map(label=>`<th>${t('marketplace.'+label)}</th>`).join('')}</tr></thead><tbody>${rendered}</tbody></table>${rows.length?'':`<p class="marketplace-state">${t('marketplace.'+(tab==='listings'?'noListings':tab==='profiles'?'noProfiles':'noRequests'))}</p>`}</div>${cursor?`<button class="marketplace-btn" data-a="marketplaceConsoleMore" ${u.consoleBusy?'disabled':''}>${t('marketplace.more')}</button>`:''}`;
 }
 return `<section class="marketplace-page"><div class="marketplace-frame"><nav class="marketplace-breadcrumb"><button class="marketplace-link" data-a="marketplaceCatalog">${t('marketplace.title')}</button></nav><header class="marketplace-heading"><h2>${t('marketplace.providerConsole')}</h2><button class="marketplace-btn marketplace-primary" data-a="${tab==='profiles'?'marketplaceProfileCreate':'marketplaceListingCreate'}" ${u.status!=='success'?'disabled':''}>${t('marketplace.'+(tab==='profiles'?'createProfile':'createListing'))}</button></header><div class="discover-manage-tabs marketplace-request-tabs" role="tablist" aria-label="${t('marketplace.providerConsole')}">${['listings','requests','profiles'].map(name=>`<button role="tab" aria-selected="${tab===name}" data-a="marketplaceConsoleTab" data-value="${name}">${t('marketplace.'+name)}</button>`).join('')}</div><div role="tabpanel" aria-label="${t('marketplace.'+tab)}">${body}</div></div></section>`;
}
