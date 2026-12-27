import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {searchState,searchUi} from '../core/search-state.js';
import {MORE_TYPES,csv} from '../services/search-filters.js';
import {supportedType} from '../services/search-api.js';
import icons from '../core/search-page-icons.json';
import {glyph} from '../core/dc-icons.js';
import {MORE_TYPE_GLYPH} from '../core/more-type-glyphs.js';
// Product icons for the types that the replica does not bring: same as the Catalog, ontology and Apps list.
const TYPE_GLYPH={...MORE_TYPE_GLYPH,Schemas:'schema',Catalogs:'catalog','Object types':'cube','Action types':'bolt'};
const typeIcon=label=>TYPE_GLYPH[label]?glyph(TYPE_GLYPH[label]):icons.types[label]||'';

const mark=on=>`<span class="sr-pop-check">${on?`<span class="sr-i">${icons.check}</span>`:''}</span>`;
const option=(label,action,on,{value='',icon='',role='option',off=false}={})=>`<button type="button" class="sr-pop-opt" role="${role}" aria-${role==='option'?'selected':'checked'}="${on}" data-a="${action}" data-value="${esc(value)}"${off?` disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`:''}>${mark(on)}${icon?`<span class="sr-i sr-pop-i">${icon}</span>`:''}<span>${esc(label)}</span></button>`;
export function searchPageOverlay(o){
 const u=searchUi(),p=searchState().page;
 if(o.type==='searchPageScope')return `<div class="popover sr-pop" role="listbox" aria-label="${phrase`Scope options`}" data-pop-root tabindex="-1">${[['current',phrase('Current workspace')],['all',phrase('All workspaces')]].map(([value,label])=>option(label,'searchPageScope',u.scope===value,{value})).join('')}</div>`;
 if(o.type==='searchPageMore'){const q=u.moreQuery.trim().toLowerCase(),types=csv(p.type);return `<div class="popover sr-pop sr-pop-more" role="listbox" aria-label="${phrase`More types options`}" data-pop-root tabindex="-1"><label class="sr-pop-search"><span class="sr-i">${icons.search}</span><input id="search-page-more" type="search" placeholder="${phrase`Search types`}" aria-label="${phrase`Search types`}" data-in="searchPageMoreQuery" autocomplete="off" value="${esc(u.moreQuery)}"></label><div class="sr-pop-list">${MORE_TYPES.filter(([label])=>phrase(label).toLowerCase().includes(q)).map(([label,type])=>option(phrase(label),'searchPageMore',types.includes(type),{value:type,icon:typeIcon(label),off:!supportedType(type)})).join('')||`<p class="sr-pop-empty">${phrase`No results found`}</p>`}</div></div>`;}
 if(o.type==='searchPageDomain')return `<div class="popover sr-pop sr-pop-domain" role="listbox" aria-label="${phrase`Domain options`}" data-pop-root tabindex="-1"><p class="sr-pop-empty">${phrase`No results found`}</p></div>`;
 if(o.type==='searchPageView')return `<div class="popover sr-pop sr-pop-view" role="menu" aria-label="${phrase`Result view`}" data-pop-root tabindex="-1">${[['list',phrase('List')],['detail',phrase('Detail')]].map(([value,label])=>option(label,'searchPageView',u.view===value,{value,icon:icons[value==='list'?'list':'detail'],role:'menuitemradio'})).join('')}</div>`;
 return '';
}
