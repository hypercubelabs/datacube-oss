import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {t,formatDate} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
import {S} from '../core/store.js';
import {personLabel} from '../services/people.js';

export const appPeriods = [1,7,30,365];
export const appSorts = ['name','state','creator','updated'];
export const appStates = ['ERROR','DELETING','STARTING','STOPPING','UPDATING','STOPPED','ACTIVE'];
export const appState = row => row.computeState === 'STARTING' && row.activeDeployment && row.pendingDeployment ? 'UPDATING' : row.computeState;
const label = (key,params) => t('hostedApps.index.'+key,params);
const fold = value => String(value ?? '').trim().toLocaleLowerCase();
export const appCreator = row => {
 const {subjectId,displayName} = row.creator ?? {};
 return displayName && displayName !== subjectId ? displayName : personLabel(subjectId);
};
export const indexFilters = () => ({query:'',creator:sessionInfo.get().subjectId || '',states:[],period:0,onlyFavorites:false});
export const indexCreators = rows => {
 const me = sessionInfo.get().subjectId;
 const choices = new Map(rows.filter(row => row.creator?.subjectId).map(row => [row.creator.subjectId,appCreator(row)]));
 if(me) choices.set(me,label('me'));
 return [...choices].sort(([a,left],[b,right]) => a===me ? -1 : b===me ? 1 : left.localeCompare(right));
};
export function indexAction(row) {
 if(!row.access?.canManage) return '';
 if(['ACTIVE','STARTING','ERROR'].includes(row.computeState)) return 'stop';
 return row.computeState==='STOPPED' && row.canStart ? 'start' : '';
}

export function hostedIndexOptions(u,o) {
 const filter = u.index;
 if(!filter) return '';
 const group = o.group;
 const option = (value,text,selected,disabled=false) => `<button type="button" class="ap-pop-opt" role="menuitem${group==='state'?'checkbox':'radio'}" aria-checked="${selected}" data-a="hostedIndexPick" data-id="${esc(value)}" data-focus="apps-choice-${esc(value)}" ${disabled?'disabled':''}><span class="ap-pop-check">${selected?ic('check'):''}</span><span>${esc(text)}</span></button>`;
 let options;
 if(group==='creator') {
  const choices = indexCreators(u.items).filter(([,name]) => fold(name).includes(fold(o.query)));
  options = `<div class="ap-pop-search">${ic('Search')}<input type="search" aria-label="${label('creatorSearch')}" data-in="hostedIndexCreatorSearch" data-focus="apps-creator-search" value="${esc(o.query || '')}"></div>`
   +option('',label('any'),!filter.creator)
   +choices.map(([id,name])=>option(id,name,id===filter.creator)).join('');
 } else if(group==='state') {
  options = option('',label('any'),!filter.states.length)
   +appStates.map(state=>option(state,label(state),filter.states.includes(state),state==='DELETING')).join('');
 } else {
  options = option('',label('any'),!filter.period)
   +appPeriods.map(days=>option(days,label('days'+days),filter.period===days)).join('');
 }
 return `<div class="popover ap-pop" role="menu" aria-label="${label(group)}" data-pop-root tabindex="-1">${options}</div>`;
}

export function hostedAppsIndex(u) {
 const filter = u.index ?? indexFilters();
 const favoriteIds = filter.favoriteIds;
 const favoritesReady = filter.favoriteStatus==='ready';
 const query = fold(filter.query);
 const cutoff = Date.now() - filter.period * 86400000;
 const rows = u.items.filter(row =>
  (!query || fold(row.name).includes(query) || fold(row.description).includes(query)) &&
  (!filter.creator || row.creator?.subjectId===filter.creator) &&
  (!filter.states.length || filter.states.includes(appState(row))) &&
  (!filter.period || Date.parse(row.updatedAt)>=cutoff) &&
  (!filter.onlyFavorites || favoriteIds?.has(row.id)));
 const sort = filter.sort || 'name';
 const value = row => ({name:row.name,state:label(appState(row)),creator:appCreator(row),updated:row.updatedAt || ''})[sort];
 rows.sort((left,right) => (filter.descending?-1:1)*value(left).localeCompare(value(right)) || left.name.localeCompare(right.name));
 const creator = filter.creator===sessionInfo.get().subjectId ? sessionInfo.chrome().userLabel : indexCreators(u.items).find(([id])=>id===filter.creator)?.[1];
 const menu = (group,text) => `<button type="button" class="ap-combo" aria-haspopup="menu" aria-expanded="${S.ui.overlay?.type==='appsIndexFilter' && S.ui.overlay.group===group}" data-a="hostedIndexMenu" data-id="${group}" data-focus="apps-filter-${group}"><span>${esc(text)}</span>${ic('chevron')}</button>`;
 const headers = {name:t('hostedApps.name'),state:t('hostedApps.compute'),creator:t('apps.creator'),updated:t('hostedApps.updated')};
 const cell = (text,cls='') => `<span class="ap-td ${cls}" role="cell" title="${esc(text)}">${esc(text)}</span>`;
 return `<div class="ap-title"><h1>${t('hostedApps.title')}</h1><div class="ap-actions">
 <button type="button" class="ap-btn" data-a="hostedIndexReload" data-focus="apps-refresh" ${u.busy?'disabled':''}>${t('hostedApps.reload')}</button>
 ${u.host.configured?`<a class="ap-btn primary" href="#/apps/create">${t('hostedApps.create')}</a>`:`<button class="ap-btn primary" disabled>${t('hostedApps.create')}</button>`}</div></div>
 <div class="ap-filters ap-index-filters">
 <div class="ap-search">${ic('Search')}<input type="search" aria-label="${label('keyword')}" placeholder="${label('keyword')}" data-in="hostedIndexQuery" data-focus="apps-keyword" value="${esc(filter.query)}"></div>
 ${menu('creator',creator?t('apps.creatorMe',{user:creator}):label('creator'))}
 ${menu('state',filter.states.length?label('stateCount',{count:filter.states.length}):label('state'))}
 ${menu('period',filter.period?label('days'+filter.period):label('period'))}
 <button type="button" class="ap-toggle" data-a="hostedIndexFavorites" data-focus="apps-favorites" aria-pressed="${filter.onlyFavorites}" ${!favoritesReady?'disabled':''}>${label('favorites')}</button>
 <button type="button" class="ap-toggle" disabled title="${label('marketplaceUnavailable')}">${label('marketplace')}</button>
 </div>
 ${filter.favoriteStatus==='error'?`<p role="alert">${label('favoritesError')}</p>`:''}
 <div class="ap-count"><span role="status">${label('count',{count:rows.length,total:u.items.length})}</span><button class="ap-link" type="button" data-a="hostedIndexReset">${label('clear')}</button></div>
 <div class="ap-table ap-hosted-table ap-index-table" role="table" aria-label="${t('hostedApps.title')}" data-keep="apps-index-table" tabindex="0">
 <div class="ap-tr ap-th" role="row"><span role="columnheader" aria-label="${label('favorites')}"></span>
 ${appSorts.map(key=>`<span role="columnheader" ${sort===key?`aria-sort="${filter.descending?'descending':'ascending'}"`:''}><button class="ap-link ap-index-sort" type="button" data-a="hostedIndexSort" data-id="${key}" data-focus="apps-sort-${key}">${headers[key]}${sort===key?`<span aria-hidden="true">${filter.descending?'↓':'↑'}</span>`:''}</button></span>`).join('')}
 <span role="columnheader">${label('actions')}</span></div>
 ${rows.map(row=>{
  const favorite = Boolean(favoriteIds?.has(row.id));
  const action = indexAction(row);
  const star = label(favorite?'unfavorite':'favorite',{name:row.name});
  return `<div class="ap-tr" role="row">
  <span role="cell"><button type="button" class="ap-icon-btn" data-a="hostedIndexFavorite" data-id="${esc(row.id)}" data-focus="apps-favorite-${esc(row.id)}" aria-label="${esc(star)}" title="${esc(star)}" aria-pressed="${favorite}" ${!favoritesReady||u.busy?'disabled':''}><span aria-hidden="true">${favorite?'★':'☆'}</span></button></span>
  <span class="ap-td name" role="cell"><a href="#/apps/${encodeURIComponent(row.name)}" title="${esc(row.name)}">${esc(row.name)}</a></span>
  <span role="cell"><span class="ap-state ${row.computeState==='ACTIVE'?'on':''}">${label(appState(row))}</span></span>
  ${cell(appCreator(row))}${cell(row.updatedAt?formatDate(row.updatedAt,{dateStyle:'medium',timeStyle:'short'}):'—')}
  <span role="cell">${action?`<button class="ap-btn small" type="button" data-a="hostedIndexAct" data-command="${action}" data-id="${esc(row.id)}" data-focus="apps-action-${esc(row.id)}" ${u.busy?'disabled':''}>${t('hostedApps.'+action)}</button>`:'—'}</span></div>`;
 }).join('')}</div>
 ${rows.length?'':`<p class="ap-empty">${label('empty')}</p>`}`;
}
