import {semanticPage} from '../components/semantic-search.js';
import {SEM} from '../core/semantic-search-strings.js';
import {spinner} from '../shell/skeletons.js';
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {searchState,searchUi} from '../core/search-state.js';
import icons from '../core/search-page-icons.json';
import {SEARCH_TYPES,MORE_TYPES,csv} from '../services/search-filters.js';
import {supportedType} from '../services/search-api.js';
import {ago} from '../components/ml-kit.js';
import {personLabel} from '../services/people.js';
import {sessionInfo} from '../core/session-info.js';
import {phrase, intlLocale} from '../core/i18n.js';
import {glyph} from '../core/dc-icons.js';
import {MORE_TYPE_GLYPH} from '../core/more-type-glyphs.js';
const OFF=` disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;

const ico=(name,cls='')=>`<span class="sr-i ${cls}" aria-hidden="true">${icons[name]||''}</span>`;
const CHIP_ICON={Notebook:'notebooks',Table:'tables',Job:'jobs',Dashboard:'dashboards'};
const typeIcon=(label,type)=>`<span class="sr-i" aria-hidden="true">${MORE_TYPE_GLYPH[label]?glyph(MORE_TYPE_GLYPH[label]):icons[CHIP_ICON[type]]||icons.types[label]||icons.card}</span>`;
const kindIcon=item=>ico(item.type==='Partner'?'stripe':item.kind==='listing'?'card':'card');
const tag=t=>`<span class="sr-tag">${esc(t)}</span>`;
const card=item=>`<li><a class="sr-card" href="${esc(item.href)}" data-a="searchOpen" data-id="${esc(item.id)}"><span class="sr-card-i">${kindIcon(item)}</span><h4 class="sr-card-t" title="${esc(item.name)}">${esc(item.name)}</h4>${item.path?`<span class="sr-card-s">${esc(item.path)}</span>`:''}${item.modified||item.owner?`<span class="sr-card-m">${[item.modified?phrase('Modified ')+ago(item.modified):'',item.owner].filter(Boolean).map(esc).join(' · ')}</span>`:''}${item.description?`<span class="sr-card-d">${esc(item.description)}</span>`:''}${item.tags?.length?`<span class="sr-tags">${item.tags.map(tag).join('')}</span>`:''}<span class="sr-preview"><span class="sr-preview-b">${phrase`Preview`}</span></span></a></li>`;
const pill=(label,action,{value='',pressed=false,icon='',extra=''}={})=>`<button type="button" class="sr-pill sr-chip" data-a="${action}"${value?` data-value="${esc(value)}"`:''} aria-pressed="${pressed}" ${extra}>${icon?`<span class="sr-chip-i">${icon}</span>`:''}<span class="sr-chip-l">${esc(label)}</span></button>`;
const combo=(label,aria,action,open,{value='',pad=false}={})=>`<button type="button" class="sr-pill sr-combo" role="combobox" aria-label="${esc(aria)}" aria-haspopup="listbox" aria-expanded="${open}" data-a="${action}"${value?` data-value="${esc(value)}"`:''}><span class="sr-combo-l${pad?' sr-pad':''}">${esc(label)}</span>${ico('scope')}</button>`;

function filterRow(p,u){
 const openMenu=S.ui.overlay?.type||'';
 const types=csv(p.type),extra=MORE_TYPES.filter(([label,type])=>types.includes(type));
 const more=extra.length?phrase`More types, ${extra.length} option${extra.length===1?'':'s'} selected`:phrase('More types, no option selected');
 return `<div class="sr-filters"><button type="button" class="sr-pill sr-icon-pill" aria-label="${phrase`${u.panel?phrase('Hide'):phrase('Show')} all filters`}" aria-expanded="${u.panel}" data-a="searchPagePanel">${ico('filters')}</button><div class="sr-fscroll"><div class="sr-frow">${combo(u.scope==='all'?phrase('All workspaces'):phrase('Current workspace'),phrase('Scope'),'searchPageMenu',openMenu==='searchPageScope',{value:'scope'})}${SEARCH_TYPES.map(([label,type])=>pill(phrase(label),'searchPageType',{value:type,pressed:types.includes(type),icon:ico(CHIP_ICON[type])})).join('')}${combo(extra.length?phrase`More types (${extra.length})`:phrase('More types'),more,'searchPageMenu',openMenu==='searchPageMore',{value:'more',pad:true})}${combo(u.domain||phrase('Domain'),phrase('Domain filter'),'searchPageMenu',openMenu==='searchPageDomain',{value:'domain',pad:true})}${pill(phrase('Owned by me'),'searchPageMine',{pressed:p.mine})}${pill(phrase('Certified'),'searchPageCertified',{pressed:p.certification==='certified',icon:ico('certified','sr-blue')})}</div><button type="button" class="sr-next" data-a="searchPageScroll" aria-label="${phrase`Scroll right`}">${ico('right')}</button></div></div>`;
}

const checkRow=(label,action,on,value='')=>`<label class="sr-check"><input type="checkbox" data-a="${action}"${value?` data-value="${esc(value)}"`:''}${on?' checked':''}><span class="sr-box"></span><span>${esc(label)}</span></label>`;
function ownerBody(p,u){
 const me=sessionInfo.get(),q=(u.userQuery||'').trim().toLowerCase(),people=(S.ui.searchPeople||[]).filter(person=>person.id!==me.subjectId&&(!q||person.displayName.toLowerCase().includes(q)));
 return `<input class="sr-input" type="search" placeholder="${phrase`Search users`}" aria-label="${phrase`Search users`}" data-in="searchPageUsers" value="${esc(u.userQuery||'')}">${checkRow(phrase('Me (')+(me.email||'you')+')','searchPageMine',p.mine)}${people.slice(0,20).map(person=>checkRow(person.displayName,'searchPageOwner',p.owner===person.id,person.id)).join('')}`;
}
function panel(p,u){
 const types=csv(p.type),sec=(key,title,body)=>`<section class="sr-sec"><button type="button" class="sr-sec-h" data-a="searchPageSection" data-value="${key}" aria-expanded="${!u.closed[key]}">${title}<span class="${u.closed[key]?'sr-flip':''}">${ico('up')}</span></button>${u.closed[key]?'':`<div class="sr-sec-b">${body}</div>`}</section>`;
 const FIRST=[['Tables','Table'],['Notebooks','Notebook'],['Jobs','Job'],['Alerts','Alert'],['Apps','App'],['Connections','Connection'],['Dashboards','Dashboard']];
 const typeOpts=(u.allTypes?FIRST.concat(MORE_TYPES.filter(([l])=>!FIRST.some(([f])=>f===l))):FIRST).map(([label,type])=>`<button type="button" role="radio" class="sr-opt" aria-checked="${types.includes(type)}" data-a="searchPageType" data-value="${esc(type)}"${supportedType(type)?'':OFF}><span class="sr-radio"></span>${typeIcon(label,type)}<span>${esc(phrase(label))}</span></button>`).join('');
 const check=(label,action,on,icon='',off=false)=>`<label class="sr-check"><input type="checkbox" data-a="${action}"${on?' checked':''}${off?OFF:''}><span class="sr-box"></span>${icon}<span>${label}</span></label>`;
 const select=(label,aria)=>`<button type="button" class="sr-select" aria-label="${aria}" data-a="searchPageSelect"><span>${label}</span>${ico('scope')}</button>`;
 return `<div class="sr-panel-wrap"><div class="sr-scrim" data-a="searchPagePanel"></div><aside class="sr-panel" aria-label="${phrase`Search filters`}"><header class="sr-panel-head"><h2>${phrase`Filters`}</h2><button type="button" class="sr-panel-x" data-a="searchPagePanel" aria-label="${phrase`Close`}">${ico('clear')}</button></header><div class="sr-panel-body">${sec('type',phrase('Type'),typeOpts+(u.allTypes?'':`<button type="button" class="sr-link" data-a="searchPageShowAll">${phrase`Show all`}</button>`))}${sec('owner',phrase('Owner'),ownerBody(p,u))}${sec('location',phrase('Location'),select(phrase('Select location'),phrase('Select location')))}${sec('status',phrase('Status'),check(phrase('Certified'),'searchPageCertified',p.certification==='certified',ico('certified','sr-blue'))+check(phrase('Deprecated'),'searchPageDeprecated',p.certification==='deprecated',ico('deprecated','sr-dep')))}${sec('tags',phrase('Tags'),select(phrase('Search tags'),phrase('Search tags')))}${sec('domains',phrase('Domains'),select(phrase('Search domains'),phrase('Search domains')))}</div><footer class="sr-panel-foot"><button type="button" class="btn primary" data-a="searchPagePanel">${phrase`See results`}</button></footer></aside></div>`;
}

function listView(items){
 return `<div class="sr-table" role="table" aria-label="${phrase`Search results`}"><div class="sr-tr sr-th" role="row"><button type="button" class="sr-sort" role="columnheader" data-a="searchPageSort" title="${phrase`Sort by name`}">${phrase`Name ${searchSortMark()}`}</button><span role="columnheader">${phrase`Modified`}</span><span role="columnheader">${phrase`Viewed`}</span><span role="columnheader">${phrase`Type`}</span><span role="columnheader">${phrase`Owner`}</span><span class="sr-col-btn">${ico('columns')}</span></div>${items.map(item=>`<a class="sr-tr" role="row" href="${esc(item.href)}" data-a="searchOpen" data-id="${esc(item.id)}"><span class="sr-name"><span class="sr-ti">${kindIcon(item)}</span><span title="${esc(item.name)}">${esc(item.name)}</span></span><span>${item.modified?esc(new Date(item.modified).toLocaleDateString(intlLocale())):'-'}</span><span>-</span><span>${esc(phrase(item.type))}</span><span>${esc(item.owner||'-')}</span></a>`).join('')}</div>`;
}

const searchSortMark=()=>searchState().page.sort==='title'?'↑':'';
function keywordSearch(){
 const p=searchState().page,u=searchUi(),openMenu=S.ui.overlay?.type||'';
 let body;
 if(p.status==='error')body=`<div class="sr-status" role="alert"><strong>${phrase`Unable to load search`}</strong><p>${esc(p.error)}</p><button class="btn" data-a="searchPageRetry">${phrase`Try again`}</button></div>`;
 else if(p.status!=='success')body=`<div class="sr-status" role="status">${spinner('inline')}${phrase`Searching...`}</div>`;
 else if(!p.items.length)body=`<div class="sr-status"><strong>${phrase`No results found`}</strong><p>${phrase`Try another search or adjust your filters.`}</p></div>`;
 else body=(u.view==='list'?listView(p.items,true):`<ul class="sr-list">${p.items.map(card).join('')}</ul>`)+(p.nextCursor?`<div class="sr-more"><button type="button" class="btn" data-a="searchPageLoadMore"${p.more?' disabled':''}>${p.more?phrase('Loading…'):phrase('Show more results')}</button></div>`:'')+(p.error?`<p class="sr-status" role="alert">${esc(p.error)}</p>`:'');
 return `<section class="sr-page" aria-labelledby="search-page-title"><div class="sr-top"><form class="sr-search" data-submit="searchPage" role="search"><span class="sr-s-i">${ico('search')}</span><input name="q" id="search-page-query" data-in="searchPageQuery" aria-label="${phrase`Search across assets...`}" placeholder="${phrase`Search across assets...`}" autocomplete="off" maxlength="300" value="${esc(p.query)}">${p.query?`<button type="button" class="sr-clear" data-a="searchPageClear" aria-label="${phrase`Clear search`}">${ico('clear')}</button>`:''}</form>${filterRow(p,u)}</div><div class="sr-body${u.panel?' has-panel':''}">${u.panel?panel(p,u):''}<div class="sr-main${u.view==='list'?' sr-wide':''}"><div class="sr-head"><h3 id="search-page-title">${p.query.trim()?phrase`Search results for "${esc(p.query)}"`:phrase('Search results')}</h3><div class="sr-tools"><button type="button" class="sr-feedback" data-a="discoverFeedback">${ico('feedback')}<span>${phrase`Send feedback`}</span></button><button type="button" class="sr-view" aria-haspopup="menu" aria-expanded="${openMenu==='searchPageView'}" data-a="searchPageMenu" data-value="view">${ico(u.view==='list'?'list':'detail')}<span>${u.view==='list'?phrase('List'):phrase('Detail')}</span>${ico('scope')}</button></div></div><div class="sr-scroll" aria-live="polite" aria-busy="${p.status==='loading'}">${body}</div></div></div></section>`;
}

export function pageSearch(){const semantic=S.ui.params.mode==='semantic';return `<nav class="semantic-mode" aria-label="${phrase`Search mode`}"><a href="#/search"${!semantic?' aria-current="page"':''}>${SEM.keyword}</a><a href="#/search?mode=semantic"${semantic?' aria-current="page"':''}>${SEM.semantic}</a></nav>${semantic?semanticPage():keywordSearch()}`;}
