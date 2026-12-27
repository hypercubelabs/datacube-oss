import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {phrase, t} from '../core/i18n.js';
import {standardModal} from './modal-standard.js';
import {resourceTypeIcon} from './resource-type-icon.js';
import {skeleton} from '../shell/skeletons.js';
import {catalogIcon} from './catalog-icon.js';
import {assetFacetPopover,assetFacetChips} from './asset-facets.js';

export function tableBrowser(b){
 if(!b)return '';
 const volume=b.asset==='volume',search=t(volume?'tableBrowser.volumeSearch':'tableBrowser.search');
 let index=0;
 const button=(action,text,extra='')=>`<button type="button" class="btn" data-a="${action}" ${extra}>${esc(text)}</button>`;
 const rows=b.groups.map(group=>`${group.title?`<h3>${esc(group.title)}</h3>`:''}${group.items.map(row=>{
  const i=index++,selected=b.selected?.path===row.path,leaf=row.kind===b.asset;
  const type={table:phrase('Table'),volume:phrase('Volume'),schema:phrase('Schema'),catalog:phrase('Catalog')}[row.kind];
  return `<button type="button" class="table-browser-row" role="option" aria-selected="${Boolean(selected)}" data-a="hostedBrowsePick" data-id="${i}" data-focus="table-browser-row-${i}" title="${esc(row.path)}">${resourceTypeIcon(type)}<span><strong>${esc(row.name)}</strong>${row.path!==row.name?`<small>${esc(row.path)}</small>`:''}</span>${selected?ic('check'):leaf?'':ic('chevron')}</button>`;
 }).join('')}`).join('');
 const breadcrumb=`<nav class="table-browser-crumbs" aria-label="${esc(t('tableBrowser.location'))}">${button('hostedBrowsePath',t('tableBrowser.allCatalogs'),'data-id="0" data-focus="table-browser-path-0"')}${b.path.map((name,i)=>`${ic('chevron')}${button('hostedBrowsePath',name,`data-id="${i+1}" data-focus="table-browser-path-${i+1}"`)}`).join('')}</nav>`;
 return standardModal({id:'table-browser-title',title:t(volume?'tableBrowser.volumeTitle':'tableBrowser.title'),className:'table-browser',closeAction:'hostedBrowseClose',body:`
 <div class="table-browser-tools"><div class="table-browser-search">${ic('Search')}<input type="search" aria-label="${esc(search)}" data-in="hostedBrowseSearch" data-focus="table-browser-search" maxlength="256" value="${esc(b.query)}" placeholder="${esc(search)}"><button type="button" class="icon-btn table-browser-add-filter" data-a="hostedBrowseFilters" data-focus="table-browser-filters" aria-label="${esc(t('assetFilters.add'))}" aria-haspopup="dialog" aria-expanded="${Boolean(b.filters?.open)}">${catalogIcon('Add filter')}</button></div>${button('hostedBrowseReload',t('tableBrowser.refresh'),'data-focus="table-browser-refresh"')}</div>
 ${assetFacetPopover(b.filters)}${assetFacetChips(b.filters)}
 ${!b.filters?.active()&&!b.query.trim()?`<div class="table-browser-views" role="radiogroup" aria-label="${esc(t('tableBrowser.view'))}">${['forYou','all'].map(view=>`<button type="button" class="btn" role="radio" aria-checked="${b.view===view}" data-a="hostedBrowseView" data-id="${view}" data-focus="table-browser-view-${view}">${esc(t('tableBrowser.'+view))}</button>`).join('')}</div>`:''}
 ${!b.query.trim()&&(b.view==='all'||b.path.length)?breadcrumb:''}
 ${b.error?`<p class="form-error" role="alert">${esc(b.error)}</p>`:''}
 <div class="table-browser-list" role="listbox" aria-label="${esc(t(volume?'tableBrowser.volumeAssets':'tableBrowser.assets'))}" aria-busy="${b.loading}">${b.loading?skeleton(t('tableBrowser.loading')):rows||`<p class="table-browser-empty">${esc(t('tableBrowser.empty'))}</p>`}${!b.loading&&b.cursor?button('hostedBrowseMore',t('tableBrowser.more'),'data-focus="table-browser-more"'):''}</div>`,footer:`${button('hostedBrowseClose',t('tableBrowser.cancel'),'data-focus="table-browser-cancel"')}<button type="button" class="btn primary" data-a="hostedBrowseConfirm" data-focus="table-browser-confirm" ${b.loading||!b.selected?'disabled':''}>${esc(t('tableBrowser.confirm'))}</button>`});
}
