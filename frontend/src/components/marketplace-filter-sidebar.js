import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {marketplaceIcon} from './marketplace-cards.js';

const PRODUCT_OPTIONS=['Apps','Tables','Files','Models','SaaS','Notebooks','Partner Connect integrations'];
const SOURCE_CATEGORIES=['Advertising and marketing','Climate and environment','Commerce','Demographics','Economics','Education','Energy'];
const SOURCE_MODEL_TASKS=['Assertion status','Embeddings','Entity resolution','Named entity recognition','Question answering','Relation extraction','Summarization','Text classification','Text generation','Translation','Zero shot classification','Code generation','Text2text generation','Fill-Mask','Automatic speech recognition','Text to speech','Text to image','Document question answering'];
const values=value=>Array.isArray(value)?value.filter(item=>typeof item==='string') : [];
const selected=(items,value)=>values(items).includes(value);
const checked=value=>value?' checked':'';

function option(type,value,isChecked){
 return `<label class="marketplace-sidebar-option"><input type="checkbox" data-a="marketplaceOption" data-type="${esc(type)}" data-value="${esc(value)}"${checked(isChecked)}>${type==='product'?marketplaceIcon('sidebar-'+value.toLowerCase().replace(/[^a-z0-9]+/g,'-')):''}<span>${esc(type==='provider'?value:phrase(value))}</span></label>`;
}
function group(key,title,content,u,hasSelection=false){
 const closed=!!u.collapsedGroups?.[key];
 return `<section class="marketplace-sidebar-group"><header><button class="marketplace-sidebar-group-toggle" data-a="marketplaceFilterGroup" data-value="${esc(key)}" aria-expanded="${!closed}">${esc(title)}<span aria-hidden="true">⌄</span></button>${hasSelection?`<button class="marketplace-sidebar-clear" data-a="marketplaceClearGroup" data-value="${esc(key)}">${phrase`Clear`}</button>`:''}</header>${closed?'':`<div class="marketplace-sidebar-group-content">${content}</div>`}</section>`;
}
function choiceGroup(key,title,type,items,selectedValues,u,{showAll=false}={}){
 const expanded=!!u.expandedGroups?.[key],visible=showAll&&!expanded?items.slice(0,7):items;
 const controls=visible.map(value=>option(type,value,selected(selectedValues,value))).join('');
 const more=showAll&&items.length>7?`<button class="marketplace-sidebar-show-all" data-a="marketplaceShowAll" data-value="${esc(key)}">${expanded?phrase('Show less'):phrase('Show all')}</button>`:'';
 return group(key,title,controls+more,u,values(selectedValues).length>0);
}

/** Sidebar for captured Marketplace result filters. Data options remain service-owned. */
export function marketplaceFilterSidebar(state={}){
 const u={products:[],categories:[],providerFilters:[],modelTasks:[],free:false,commitDrawdown:false,privateOnly:false,providerQuery:'',collapsedGroups:{},expandedGroups:{},data:{},...state};
 const data=u.data||{},providerNeedle=String(u.providerQuery||'').trim().toLocaleLowerCase();
 const providers=values(data.providerOptions).filter(value=>!providerNeedle||value.toLocaleLowerCase().includes(providerNeedle));
 // The source is re-established seven category labels. A full service-supplied
 // option list may extend them; no unseen categories are invented here.
 const categories=values(data.categoryOptions).length?values(data.categoryOptions):SOURCE_CATEGORIES;
 const modelTasks=values(data.modelTaskOptions).length?values(data.modelTaskOptions):SOURCE_MODEL_TASKS;
 const providerContent=`<label class="marketplace-provider-search"><span class="sr-only">${phrase`Search providers`}</span><input type="search" data-in="marketplaceProviderSearch" aria-label="${phrase`Search providers`}" value="${esc(u.providerQuery)}" placeholder="${phrase`Search providers`}"></label><div class="marketplace-provider-options" data-keep="marketplace-provider-scroll">${providers.map(value=>option('provider',value,selected(u.providerFilters,value))).join('')||`<p class="marketplace-sidebar-empty">${phrase`No providers found`}</p>`}</div>`;
 return `<aside class="marketplace-filter-sidebar" aria-label="${phrase`Marketplace filters`}">${choiceGroup('product',phrase('Product'),'product',PRODUCT_OPTIONS,u.products,u)}${group('providers',phrase('Providers'),providerContent,u,values(u.providerFilters).length>0)}${choiceGroup('category',phrase('Category'),'category',categories,u.categories,u,{showAll:true})}${choiceGroup('modelTask',phrase('Model task'),'modelTask',modelTasks,u.modelTasks,u,{showAll:true})}${group('billing',phrase('Billing'),option('billing','Eligible for Commit Drawdown',!!u.commitDrawdown),u,!!u.commitDrawdown)}${group('pricing',phrase('Pricing'),option('pricing','Free',!!u.free),u,!!u.free)}${group('access',phrase('Access'),option('access','Private',!!u.privateOnly),u,!!u.privateOnly)}</aside>`;
}
