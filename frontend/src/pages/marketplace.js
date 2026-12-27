import {phrase, t} from '../core/i18n.js';
import {pageMarketplaceProvider} from './marketplace-provider.js';
import {pageMarketplaceRequests} from './marketplace-requests.js';
import {pageMarketplaceDetails} from './marketplace-details.js';
import {marketplaceFilterSidebar} from '../components/marketplace-filter-sidebar.js';
import {marketplaceResults} from '../components/marketplace-results.js';
import {pageMarketplaceIntegrations} from './marketplace-integrations.js';
import {esc} from '../core/utils.js';
import {sessionInfo} from '../core/session-info.js';
import {MARKETPLACE_PRODUCTS,MARKETPLACE_CATEGORIES} from '../core/marketplace-filters.js';
import {skeleton} from '../shell/skeletons.js';
import {marketplaceIcon as icon,marketplaceImage,marketplaceProviderCard,marketplaceSection} from '../components/marketplace-cards.js';

const PRODUCT_ICONS={Files:'sidebar-files',Tables:'sidebar-tables',Models:'sidebar-models','MCP servers':'sidebar-mcp-servers',Apps:'sidebar-apps',SaaS:'sidebar-saas',Notebooks:'sidebar-notebooks','Partner Connect integrations':'sidebar-partner-connect-integrations'};
export function pageMarketplace(state={}){return marketplaceContent(state);}
function marketplaceContent(state={}){
 if(state.view==='provider-console')return pageMarketplaceProvider(state);
 if(state.view==='integrations')return pageMarketplaceIntegrations(state);
 const detail=pageMarketplaceDetails(state);if(detail)return detail;
 const u={query:'',products:[],categories:[],providerFilters:[],modelTasks:[],free:false,...state},data=u.data||{},providers=Array.isArray(data.providers)?data.providers:[],sections=Array.isArray(data.sections)?data.sections:[];
 const filtered=!!(u.query||u.products.length||u.categories.length||u.providerFilters.length||u.modelTasks.length||u.free||u.commitDrawdown||u.privateOnly||u.instantOnly||u.browse);
 const option=(value,key,values)=>`<button type="button" role="option" aria-selected="${values.includes(value)}" data-a="marketplaceOption" data-type="${key}" data-value="${esc(value)}"><span class="marketplace-check" aria-hidden="true">${values.includes(value)?icon('check'):''}</span>${key==='product'?icon(PRODUCT_ICONS[value]||''):''}<span>${esc(phrase(value))}</span></button>`;
 const choices=(key,values)=>key==='product'?MARKETPLACE_PRODUCTS.map(([name,items])=>`<div class="marketplace-filter-group">${phrase(name)}</div>${items.map(item=>option(item,key,values)).join('')}`).join(''):MARKETPLACE_CATEGORIES.map(item=>option(item,key,values)).join('');
 const filter=(label,key,values)=>`<div class="marketplace-filter-field"><button class="marketplace-btn" role="combobox" aria-label="${label}, ${phrase`multiselectable, ${Array.isArray(values)?values.length:0} options selected`}" aria-expanded="${u.openFilter===key}" aria-haspopup="listbox" data-a="marketplace${key==='product'?'Product':'Category'}">${label}${Array.isArray(values)&&values.length?` (${values.length})`:''}${icon('chevron')}</button>${u.openFilter===key?`<div class="marketplace-filter-popup" role="listbox" aria-label="${phrase`${label} options`}" aria-multiselectable="true">${choices(key,values)}</div>`:''}</div>`;
 const header=`<header class="marketplace-heading"><div class="marketplace-heading-title"><h2>${t('marketplace.title')}</h2></div><div class="marketplace-heading-actions"><button class="marketplace-link" data-a="marketplaceFeedback">${t('marketplace.feedback')}</button><a class="marketplace-link" href="${esc(sessionInfo.docsUrl())}" target="_blank" rel="noopener noreferrer">${t('marketplace.learn')}</a><button class="marketplace-link" data-a="marketplaceRequests">${t('marketplace.myRequests')}</button><button class="marketplace-link" data-a="marketplaceProviderConsole">${t('marketplace.providerConsole')}</button></div></header>`;
 const toolbar=`<div class="marketplace-toolbar"><button class="marketplace-btn marketplace-icon-btn" data-a="marketplaceFilters" aria-label="${phrase`${u.filtersOpen?phrase('Hide'):phrase('Show all')} filters`}" aria-expanded="${!!u.filtersOpen}">${icon('filters')}</button><label class="marketplace-search">${icon('search')}<input aria-label="${phrase`Search bar`}" placeholder="${phrase`Search for products`}" data-in="marketplaceSearch" data-focus="marketplace-search" type="search" value="${esc(u.query)}"></label>${filter(phrase('Product'),'product',u.products)}${filter(phrase('Category'),'category',u.categories)}<button class="marketplace-free-filter" data-a="marketplaceFree" aria-pressed="${!!u.free}">${phrase`Free`}</button>${filtered?`<button class="marketplace-link" data-a="marketplaceClear">${phrase`Reset filters`}</button>`:''}</div>`;
 if(u.view==='requests')return pageMarketplaceRequests(u);
 let content;
 if(u.status==='loading')content=skeleton(phrase('Loading Marketplace'));
 else if(u.status==='error')content=`<div class="marketplace-state" role="alert"><p>${esc(u.error||phrase('Unable to load Marketplace.'))}</p><button class="marketplace-btn" data-a="marketplaceRetry">${phrase`Try again`}</button></div>`;
 else content=filtered?marketplaceResults(u):`${providers.length?`<section class="marketplace-section marketplace-providers"><header><h2>${phrase`Featured providers`}</h2><button class="marketplace-link" data-a="marketplaceViewAll" data-id="providers">${phrase`View all providers`}${icon('chevron-right')}</button></header><div class="marketplace-provider-grid">${providers.map(marketplaceProviderCard).join('')}</div></section>`:''}${sections.map(marketplaceSection).join('')}`;
 if(!content)content=`<p class="marketplace-state">${t('marketplace.noProducts')}</p>`;
 return `<section class="marketplace-page" data-keep="marketplace-catalog-scroll"><div class="marketplace-frame">${header}${toolbar}<div class="marketplace-body${u.filtersOpen?' marketplace-filter-results-layout':''}">${u.filtersOpen?marketplaceFilterSidebar({...u,data:{...data,categoryOptions:MARKETPLACE_CATEGORIES}}):''}<div class="marketplace-results" aria-busy="${u.status==='loading'}">${content}</div></div><footer class="marketplace-suggest"><span>${phrase`What would you like to see here?`}</span><button class="marketplace-btn" data-a="marketplaceSuggest">${phrase`Suggest a product`}</button></footer></div></section>`;
}
