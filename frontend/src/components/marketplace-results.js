import {phrase, t} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {marketplaceProductCard} from './marketplace-cards.js';

const rows=value=>Array.isArray(value)?value.filter(item=>item&&typeof item==='object'):[];
const sortOptions=['Relevance','Newest','Name (A-Z)','Popularity'];
const countLabel=(count,query)=>query?phrase`${count} ${count===1?phrase('result'):phrase('results')} for "${query}"`:phrase`${count} filtered results`;

function sortControl(u){
 const value=sortOptions.includes(u.sort)?u.sort:'Relevance',open=u.openFilter==='sort';
 return `<div class="marketplace-sort"><span>${phrase`Sort:`}</span><button class="marketplace-sort-trigger" role="combobox" aria-label="${phrase`Sort, selected option: ${esc(phrase(value))}`}" aria-haspopup="listbox" aria-expanded="${open}" data-a="marketplaceSort">${esc(phrase(value))}<span aria-hidden="true">⌄</span></button>${open?`<div class="marketplace-sort-menu marketplace-filter-popup" role="listbox" aria-label="${phrase`Sort options`}">${sortOptions.map(option=>`<button role="option" aria-selected="${option===value}" data-a="marketplaceSortOption" data-value="${esc(option)}">${esc(phrase(option))}</button>`).join('')}</div>`:''}</div>`;
}
function resultGroup(title,items,limit,kind,more=false){
 const visible=items.slice(0,limit);
 return `<section class="marketplace-result-group" aria-label="${esc(title)}">${kind==='integrations'?`<header><h3>${esc(title)}</h3><span>${phrase`${items.length} results`}</span></header>`:''}<div class="marketplace-results-grid">${visible.map(marketplaceProductCard).join('')}</div>${items.length>visible.length||more?`<button class="marketplace-btn marketplace-results-more" data-a="marketplaceMore" data-value="${esc(kind)}">${phrase`Show more`}</button>`:''}</section>`;
}

/** Search result groups using service-filtered, service-sorted cards only. */
export function marketplaceResults(state={}){
 const u={query:'',resultLimit:20,integrationLimit:5,openFilter:'',data:{},...state},results=u.data?.results||{};
 const products=rows(results.products),integrations=rows(results.integrations);
 const productLimit=Math.max(1,Number(u.resultLimit)||20),integrationLimit=Math.max(1,Number(u.integrationLimit)||5);
 return `<section class="marketplace-results-panel">${integrations.length?resultGroup(phrase('Partner Connect integrations'),integrations,integrationLimit,'integrations'):''}<header class="marketplace-results-heading"><div><h2>${phrase`Data products`}</h2><p>${esc(countLabel(u.data.total??products.length,String(u.query||'').trim()))}</p></div>${sortControl(u)}</header>${products.length?resultGroup(t('marketplace.dataProducts'),products,productLimit,'products',!!u.data.nextCursor):`<p class="marketplace-results-empty">${phrase`No data products`}</p>`}</section>`;
}
