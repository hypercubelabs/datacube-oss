import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {t} from '../core/i18n.js';
import {skeleton} from '../shell/skeletons.js';
import {ASSET_FACETS,facetLabel} from '../services/asset-facets.js';

export function assetFacetPopover(f){
 if(!f?.open)return '';
 const title=f.tagKey?facetLabel('tagAny')+': '+f.tagKey:f.group?facetLabel(f.group):t('assetFilters.add');
 const rows=!f.group?ASSET_FACETS.map(group=>`<button type="button" class="asset-facet-choice" role="menuitem" data-a="hostedBrowseFilterGroup" data-id="${group}" data-focus="asset-facet-group-${group}"><span>${esc(facetLabel(group))}</span><span class="asset-facet-next">${ic('chevron')}</span></button>`).join(''):
 f.items.map((item,i)=>`<div class="asset-facet-row"><button type="button" class="asset-facet-choice" role="menuitemcheckbox" aria-checked="${f.values[f.group].includes(item.value)}" data-a="hostedBrowseFilterPick" data-id="${i}" data-focus="asset-facet-choice-${i}" title="${esc(item.chipLabel||item.label)}"><span>${esc(item.label)}</span>${f.values[f.group].includes(item.value)?ic('check'):''}</button>${item.childKey?`<button type="button" class="icon-btn asset-facet-next" data-a="hostedBrowseFilterChild" data-id="${i}" data-focus="asset-facet-child-${i}" aria-label="${esc(t('assetFilters.valuesFor',{key:item.label}))}">${ic('chevron')}</button>`:''}</div>`).join('');
 return `<section class="asset-facet" role="dialog" aria-label="${esc(t('assetFilters.options'))}" data-pop-root>
 <header>${f.group?`<button type="button" class="icon-btn asset-facet-back" data-a="hostedBrowseFilterBack" data-focus="asset-facet-back" aria-label="${esc(t('assetFilters.back'))}">${ic('chevron')}</button>`:''}<strong title="${esc(title)}">${esc(title)}</strong></header>
 ${f.group&&f.group!=='certifications'?`<label class="asset-facet-search"><span class="sr-only">${esc(t('assetFilters.search.'+f.group))}</span><input type="search" data-in="hostedBrowseFilterSearch" data-focus="asset-facet-query" value="${esc(f.query)}" placeholder="${esc(t('assetFilters.search.'+f.group))}" maxlength="256"></label>`:''}
 ${f.error?`<p role="alert" class="form-error">${esc(f.error)}</p><button class="btn" type="button" data-a="hostedBrowseFilterReload">${esc(t('assetFilters.retry'))}</button>`:''}
 <div class="asset-facet-list" role="menu" aria-label="${esc(title)}" aria-busy="${f.loading}">${f.loading?skeleton(t('assetFilters.loading')):rows||(f.error?'':`<p class="asset-facet-empty">${esc(t('assetFilters.empty'))}</p>`)}</div>
 ${!f.loading&&f.cursor?`<button type="button" class="btn" data-a="hostedBrowseFilterMore" data-focus="asset-facet-more">${esc(t('tableBrowser.more'))}</button>`:''}
 ${f.hint?`<p class="asset-facet-hint">${esc(f.hint)}</p>`:''}${f.group==='tagAny'&&!f.tagKey?`<p class="asset-facet-hint">${esc(t('assetFilters.tagHint'))}</p>`:''}</section>`;
}
export function assetFacetChips(f){
 if(!f?.active())return '';
 return `<div class="table-browser-filter-bar"><div class="table-browser-filter-chips" role="list" aria-label="${esc(t('assetFilters.active'))}">${ASSET_FACETS.filter(group=>f.values[group].length).map(group=>{
  const names=f.values[group].map(value=>f.labels.get(group+'\n'+value)||value),label=facetLabel(group)+': '+names[0];
  return `<span class="asset-filter-chip" role="listitem"><button type="button" data-a="hostedBrowseFilterChip" data-id="${group}" data-focus="asset-filter-chip-${group}" title="${esc(facetLabel(group)+': '+names.join(', '))}"><span>${esc(label)}</span>${names.length>1?`<b>+${names.length-1}</b>`:''}</button><button type="button" class="icon-btn" data-a="hostedBrowseFilterRemove" data-id="${group}" data-focus="asset-filter-remove-${group}" aria-label="${esc(t('assetFilters.remove',{name:facetLabel(group)}))}">${ic('close')}</button></span>`;
 }).join('')}</div><button type="button" class="btn" data-a="hostedBrowseFilterReset" data-focus="asset-filter-reset">${esc(t('assetFilters.reset'))}</button></div>`;
}
