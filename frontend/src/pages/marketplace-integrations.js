import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {skeleton} from '../shell/skeletons.js';
import {marketplaceIcon} from '../components/marketplace-cards.js';

const TOUR='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="learn" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M8 3L1 6.5 8 10l7-3.5zM4 8v4l4 2 4-2V8M15 6.5v4" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
const KEBAB='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="kebab" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M7.25 2.75h1.5v1.5h-1.5zM7.25 7.25h1.5v1.5h-1.5zM7.25 11.75h1.5v1.5h-1.5z" fill="currentColor" stroke="none"/></svg>';
const CHECK=marketplaceIcon('check');

function text(value){return String(value||'').trim();}
function matches(item,query){return !query||text(item?.name).toLocaleLowerCase().includes(query);}

function manualCard(item={}){
  return `<button class="marketplace-manual-integration-card" data-a="marketplaceOpen" data-id="${esc(item.id)}"><strong>${esc(item.name||'')}</strong></button>`;
}

function partnerCard(item={}){
  const initials=text(item.name).split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase();
  const note=item.supportsAllUsers?phrase('Supports all users'):text(item.badge);
  // Connected: Check on the card, as in the reference; click opens Partner Connect wizard (connect or manage the connection).
  const connected=item.connected===true?`<span class="marketplace-pc-check" title="${esc(t('partner.connected'))}">${CHECK}</span>`:'';
  return `<button class="marketplace-pc-card" data-a="marketplacePartnerOpen" data-id="${esc(item.id)}" aria-pressed="${item.connected===true}"><span class="marketplace-pc-title"><span class="marketplace-logo-fallback marketplace-pc-logo" aria-hidden="true">${esc(initials)}</span><strong>${esc(item.name)}</strong>${connected}</span><span class="marketplace-pc-desc">${esc(item.description||'')}</span><span class="marketplace-pc-foot"><span class="marketplace-pc-chip">${marketplaceIcon('product-292a043451cf')}${note?`<span>${esc(note)}</span>`:''}</span></span></button>`;
}

function renderedGroups(data,query,category){
  const source=Array.isArray(data?.groups)?data.groups:[];
  return source.map((group,index)=>{
    const title=text(group?.title);
    const entries=Array.isArray(group?.items)?group.items:[];
    if(!title||(category!=='All categories'&&title!==category))return '';
    const visible=entries.filter(item=>item&&typeof item==='object'&&matches(item,query));
    if(!visible.length)return '';
    const headingId=`marketplace-integration-group-${index}`;
    const cards=visible.map(item=>item.manual===true?manualCard(item):partnerCard(item)).join('');
    return `<section class="marketplace-integration-group" aria-labelledby="${headingId}"><div class="marketplace-pc-group-head"><h3 id="${headingId}">${esc(phrase(title))}</h3></div><div class="marketplace-integrations-grid">${cards}</div></section>`;
  }).filter(Boolean);
}

const popup=(label,options,current,action)=>`<div class="marketplace-filter-popup marketplace-pc-popup" role="listbox" aria-label="${label}">${options.map(value=>`<button type="button" role="option" aria-selected="${value===current}" data-a="${action}" data-value="${esc(value)}"><span class="marketplace-check" aria-hidden="true">${value===current?CHECK:''}</span><span>${esc(phrase(value))}</span></button>`).join('')}</div>`;

export function pageMarketplaceIntegrations(u={}){
  if(u.status==='loading')return skeleton(phrase('Loading Partner Connect integrations'));
  if(u.status==='error')return `<section class="marketplace-page marketplace-integrations-page" data-keep="marketplace-integration-scroll"><div class="marketplace-frame"><div class="marketplace-state" role="alert"><p>${esc(u.error||phrase('Partner Connect integrations could not be loaded.'))}</p><button class="marketplace-btn" data-a="marketplaceRetry">${phrase`Try again`}</button></div></div></section>`;

  const groups=Array.isArray(u.integrationData?.groups)?u.integrationData.groups:[];
  const category=text(u.integrationCategory)||'All categories';
  const query=text(u.integrationQuery).toLocaleLowerCase();
  const categories=[...new Set(groups.map(group=>text(group?.title)).filter(Boolean))];
  const partners=groups.flatMap(group=>(group?.items||[]).filter(item=>item&&item.manual!==true).map(item=>text(item.name))).filter(Boolean);
  const content=renderedGroups(u.integrationData,query,category);
  const open=u.openFilter;

  return `<section class="marketplace-page marketplace-integrations-page" data-keep="marketplace-integration-scroll"><div class="marketplace-frame">
    <div class="marketplace-pc-head"><nav class="marketplace-integration-breadcrumb" aria-label="${phrase`Breadcrumb`}"><button class="marketplace-link" data-a="marketplaceCatalog">${phrase`Marketplace`}</button><span class="marketplace-pc-sep" aria-hidden="true">${marketplaceIcon('chevron-right')}</span></nav><h2>${phrase`Partner Connect integrations`}</h2></div>
    <div class="marketplace-integration-controls"><div class="marketplace-pc-left"><div class="marketplace-filter-field marketplace-pc-search"><span class="marketplace-pc-search-box"><input type="text" role="combobox" aria-expanded="${open==='integrationSearch'}" data-in="marketplaceIntegrationSearch" aria-label="${phrase`Search by partner name`}" placeholder="${phrase`Search by partner name`}" autocomplete="off" value="${esc(u.integrationQuery||'')}"><button type="button" aria-label="${phrase`toggle menu`}" data-a="marketplaceIntegrationSearchToggle">${marketplaceIcon('chevron')}</button></span>${open==='integrationSearch'?popup(phrase('Partners'),partners,text(u.integrationQuery),'marketplaceIntegrationSearchOption'):''}</div><div class="marketplace-filter-field marketplace-pc-category"><button type="button" role="combobox" aria-label="${phrase`Partner category select`}" aria-haspopup="listbox" aria-expanded="${open==='integrationCategory'}" data-a="marketplaceIntegrationCategoryToggle"><span>${esc(phrase(category))}</span>${marketplaceIcon('chevron')}</button>${open==='integrationCategory'?popup(phrase('Partner category'),['All categories',...categories],category,'marketplaceIntegrationCategoryOption'):''}</div></div><div class="marketplace-integration-header-actions"><button class="marketplace-pc-tour" data-a="marketplaceIntegrationTour"><span aria-hidden="true">${TOUR}</span>${phrase`Launch tour`}</button><button class="marketplace-pc-kebab marketplace-integration-menu" data-a="marketplaceIntegrationMenu" aria-label="${phrase`Partner Connect action menu`}" aria-haspopup="menu"><span aria-hidden="true">${KEBAB}</span></button></div></div>
    <div class="marketplace-integrations-groups">${content.join('')||`<p class="marketplace-state">${phrase`No Partner Connect integrations found.`}</p>`}</div>
  </div></section>`;
}
