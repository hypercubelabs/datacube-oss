// Catalog > Clean Rooms (CAT-08, part 1): the list (#/catalog?cleanRooms=1) and the page of one room (#/catalog?cleanRoom=<id>&tab=...),
// laid out as the other Catalog pages: breadcrumb, header with the name and its actions, tabs. Pure renderers; actions/catalog-clean-rooms.js
// owns the state. Everything that comes from the server is escaped. Notebooks and Runs live in clean-rooms-notebooks.js.
import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {phrase, intlLocale, t} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {notebooksTab, runsTab} from './clean-rooms-notebooks.js';

export const TABS = ['Overview', 'Assets', 'Notebooks', 'Runs', 'Collaborators', 'Events'];
export const LIVE_TABS = ['Overview', 'Assets', 'Notebooks', 'Runs', 'Collaborators', 'Events'];
const when = value => value ? new Date(value).toLocaleString(intlLocale()) : '—';
const sep = `<span class="catalog-crumb-sep" aria-hidden="true">${ic('chevron')}</span>`;
const message = body => `<section class="catalog-message clean-rooms-page">${body}</section>`;
const alertBox = text => text ? `<div class="form-error" role="alert">${esc(text)}</div>` : '';
export const stateLabel = room => t(room.invited ? 'cleanRooms.state.invited' : 'cleanRooms.state.' + (room.state === 'deleted' ? 'deleted' : 'active'));
export const eventLabel = kind => { const key = 'cleanRooms.event.' + kind; const text = t(key); return text === key ? String(kind).replace(/_/g, ' ') : text; };

const crumbs = last => `<nav class="catalog-breadcrumbs" aria-label="${esc(t('cleanRooms.breadcrumb'))}"><a href="#/catalog">${esc(t('cleanRooms.explorer'))}</a>${sep}${last ? `<a href="#/catalog?cleanRooms=1">${esc(t('cleanRooms.title'))}</a>${sep}<span>${esc(last)}</span>` : `<span>${esc(t('cleanRooms.title'))}</span>`}</nav>`;
const header = (title, actions) => `<header><div class="catalog-page-header"><button class="icon-btn catalog-panel-toggle" data-a="catalogPanel" aria-label="${esc(t('cleanRooms.toggleBrowser'))}">${ic('Toggle navigation')}</button><h1 id="clean-rooms-title">${esc(title)}</h1><div class="catalog-object-actions">${actions}</div></div></header>`;

function identifierBox(context) {
  if (!context?.sharingIdentifier) return '';
  return `<div class="clean-rooms-identifier"><span>${esc(t('cleanRooms.yourIdentifier'))}</span> <code>${esc(context.sharingIdentifier)}</code> <button class="btn" type="button" data-a="catalogCopy" data-value="${esc(context.sharingIdentifier)}" aria-label="${esc(t('cleanRooms.copyIdentifier'))}">${ic('Copy')}${esc(t('cleanRooms.copy'))}</button></div>`;
}

// ---- List ----
export function pageCleanRoomsList() {
  const ui = S.ui.cleanRooms, title = esc(t('cleanRooms.title')), loading = !ui || ui.status === 'loading';
  if (ui?.status === 'error' && !ui.items?.length) return message(`<h1>${title}</h1><p role="alert">${esc(ui.error || t('cleanRooms.loadFailed'))}</p><button class="btn" type="button" data-a="cleanRoomsRefresh">${esc(t('cleanRooms.retry'))}</button>`);
  const items = ui?.items || [], readOnly = !!ui?.readOnly;
  const rows = items.map(room => `<tr><td><a href="#/catalog?cleanRoom=${encodeURIComponent(room.id)}">${esc(room.name)}</a></td><td>${esc(room.ownerAlias)}</td><td><span class="status-badge">${esc(stateLabel(room))}</span></td><td>${room.collaborators.length}</td><td>${esc(when(room.createdAt))}</td></tr>`).join('');
  const empty = !loading && !items.length ? `<div class="catalog-empty" role="status"><h3>${esc(t('cleanRooms.empty'))}</h3><p>${esc(t('cleanRooms.emptyHelp'))}</p></div>` : '';
  return `<section class="catalog-object catalog-table-detail clean-rooms-page" aria-labelledby="clean-rooms-title">${crumbs('')}
   ${header(t('cleanRooms.title'), `<button class="btn" type="button" data-a="cleanRoomsRefresh" ${loading ? 'disabled' : ''}>${esc(t('cleanRooms.refresh'))}</button><button class="btn primary" type="button" data-a="cleanRoomCreateOpen" ${readOnly || loading ? 'disabled' : ''} ${readOnly ? `title="${esc(t('cleanRooms.readOnlyTip'))}"` : ''}>${esc(t('cleanRooms.create'))}</button>`)}
   <p class="catalog-form-help">${esc(t('cleanRooms.listHelp'))}</p>${identifierBox(ui?.context)}${alertBox(ui?.error)}${readOnly ? `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.readOnly'))}</p>` : ''}
   ${loading ? `<div role="status" aria-busy="true">${spinner('inline')}${esc(t('cleanRooms.loading'))}</div>` : ''}
   ${items.length ? `<div class="catalog-grid"><table class="catalog-landing-table"><thead><tr><th>${esc(t('cleanRooms.col.name'))}</th><th>${esc(t('cleanRooms.col.owner'))}</th><th>${esc(t('cleanRooms.col.status'))}</th><th>${esc(t('cleanRooms.col.collaborators'))}</th><th>${esc(t('cleanRooms.col.created'))}</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}${empty}</section>`;
}

// ---- One room ----
const row = (key, value) => `<div><dt>${esc(t(key))}</dt><dd>${value}</dd></div>`;
function overview(ui) {
  const r = ui.room;
  return `<div class="catalog-object-details"><h3>${esc(t('cleanRooms.overview'))}</h3><dl class="catalog-details-kv">
   ${row('cleanRooms.row.status', `<span class="status-badge" role="status">${esc(stateLabel(r))}</span>`)}${row('cleanRooms.row.owner', esc(r.ownerAlias))}${row('cleanRooms.row.creator', esc(r.creatorAlias))}
   ${row('cleanRooms.row.yourAlias', esc(r.me?.alias || '—'))}${row('cleanRooms.row.network', esc(t('cleanRooms.restricted')))}${row('cleanRooms.row.collaborators', String(r.collaborators.length))}
   ${row('cleanRooms.row.created', esc(when(r.createdAt)))}${row('cleanRooms.row.updated', esc(when(r.updatedAt)))}</dl></div>`;
}
function collaborators(ui) {
  const r = ui.room;
  const rows = r.collaborators.map(c => `<tr><td>${esc(c.alias)}${c.current ? ` <small>(${esc(t('cleanRooms.you'))})</small>` : ''}</td><td>${esc(t('cleanRooms.role.' + c.role))}</td><td><span class="status-badge">${esc(t('cleanRooms.collabState.' + c.state))}</span></td><td><code>${esc(c.sharingIdentifier)}</code></td><td>${esc(when(c.acceptedAt))}</td></tr>`).join('');
  return `<div class="catalog-object-details"><h3>${esc(t('cleanRooms.collaborators'))}</h3><p class="catalog-form-help">${esc(t('cleanRooms.collaboratorsHelp'))}</p>${identifierBox(S.ui.cleanRooms?.context)}
   <div class="catalog-grid"><table class="catalog-landing-table"><thead><tr><th>${esc(t('cleanRooms.col.alias'))}</th><th>${esc(t('cleanRooms.col.role'))}</th><th>${esc(t('cleanRooms.col.status'))}</th><th>${esc(t('cleanRooms.col.identifier'))}</th><th>${esc(t('cleanRooms.col.accepted'))}</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
export const canEditAsset = (ui, asset) => !ui.readOnly && ui.room.canModify && ui.room.active && ui.room.state === 'active' && asset.collaboratorAlias === ui.room.me?.alias;
function assets(ui) {
  const r = ui.room, canAdd = !ui.readOnly && r.canModify && r.active && r.state === 'active';
  const list = (ui.assets || []).map(a => {
    // The source (catalogue.schema.tabela and partition) only appears in the employee's own asset; others' only show name, type and columns,
    // even if the server one day sends `source` by mistake.
    const own = a.collaboratorAlias === ui.room.me?.alias, mine = canEditAsset(ui, a), src = own && a.source ? [a.source.catalog, a.source.schema, a.source.table].join('.') : '';
    const part = a.partitioned ? ` <small>${esc(t('cleanRooms.partitioned'))}${own && a.source?.partition ? ': ' + esc(a.source.partition.column + ' = ' + a.source.partition.value) : ''}</small>` : '';
    const actions = mine ? `<button class="btn" type="button" data-a="cleanRoomAssetRefresh" data-id="${esc(a.id)}" ${ui.busy ? 'disabled' : ''}>${esc(t('cleanRooms.refreshAsset'))}</button> <button class="btn" type="button" data-a="cleanRoomAssetRemoveAsk" data-id="${esc(a.id)}" ${ui.busy ? 'disabled' : ''}>${esc(t('cleanRooms.remove'))}</button>` : '';
    return `<section class="clean-rooms-asset"><header><strong>${esc(a.alias)}</strong> <span class="status-badge">${esc(phrase(a.kind))}</span>${part} <small>${esc(t('cleanRooms.sharedBy'))} ${esc(a.collaboratorAlias)}${src ? ' · ' + esc(src) : ''}</small> ${actions}</header>
     <table class="catalog-landing-table"><caption class="visually-hidden">${esc(t('cleanRooms.columns'))}: ${esc(a.alias)}</caption><thead><tr><th>${esc(t('cleanRooms.col.column'))}</th><th>${esc(t('cleanRooms.col.type'))}</th></tr></thead><tbody>${a.columns.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(phrase(c.type))}</td></tr>`).join('')}</tbody></table></section>`;
  }).join('');
  return `<div class="catalog-object-details"><h3>${esc(t('cleanRooms.assets'))}</h3><p class="catalog-form-help">${esc(t('cleanRooms.assetsHelp'))}</p>
   <div><button class="btn primary" type="button" data-a="cleanRoomAssetAddOpen" ${canAdd && !ui.busy ? '' : 'disabled'} ${canAdd ? '' : `title="${esc(t('cleanRooms.readOnlyTip'))}"`}>${esc(t('cleanRooms.addAsset'))}</button></div>
   ${ui.assetsStatus === 'loading' ? `<div role="status">${spinner('inline')}${esc(t('cleanRooms.loading'))}</div>` : ''}${list || (ui.assetsStatus === 'loading' ? '' : `<div class="catalog-empty" role="status"><h3>${esc(t('cleanRooms.noAssets'))}</h3></div>`)}</div>`;
}
function events(ui) {
  const list = (ui.events || []).map(e => `<tr><td>${esc(when(e.occurredAt))}</td><td>${esc(eventLabel(e.kind))}</td><td>${esc(e.actorAlias || '—')}</td><td>${esc(e.target || '—')}</td></tr>`).join('');
  return `<div class="catalog-object-details"><h3>${esc(t('cleanRooms.events'))}</h3>${ui.eventsStatus === 'loading' ? `<div role="status">${spinner('inline')}${esc(t('cleanRooms.loading'))}</div>` : ''}
   <div class="catalog-grid"><table class="catalog-landing-table"><thead><tr><th>${esc(t('cleanRooms.col.when'))}</th><th>${esc(t('cleanRooms.col.event'))}</th><th>${esc(t('cleanRooms.col.by'))}</th><th>${esc(t('cleanRooms.col.target'))}</th></tr></thead><tbody>${list}</tbody></table></div>${list || ui.eventsStatus === 'loading' ? '' : `<p class="catalog-form-help">${esc(t('cleanRooms.noEvents'))}</p>`}</div>`;
}
function actions(ui) {
  const r = ui.room, off = ui.busy || ui.readOnly, parts = [];
  if (r.invited) parts.push(`<button class="btn primary" type="button" data-a="cleanRoomAccept" ${off ? 'disabled' : ''}>${esc(t('cleanRooms.accept'))}</button><button class="btn" type="button" data-a="cleanRoomLeaveAsk" data-value="decline" ${ui.busy ? 'disabled' : ''}>${esc(t('cleanRooms.decline'))}</button>`);
  else if (r.active && !r.isOwner) parts.push(`<button class="btn" type="button" data-a="cleanRoomLeaveAsk" data-value="leave" ${ui.busy ? 'disabled' : ''}>${esc(t('cleanRooms.leave'))}</button>`);
  if (r.isOwner && r.canManage) parts.push(`<button class="btn" type="button" data-a="cleanRoomOwnerOpen" ${off ? 'disabled' : ''}>${esc(t('cleanRooms.changeOwner'))}</button><button class="btn danger" type="button" data-a="cleanRoomDeleteAsk" ${off ? 'disabled' : ''}>${esc(t('cleanRooms.delete'))}</button>`);
  return parts.join('');
}
export function pageCleanRoom() {
  const ui = S.ui.cleanRoom, title = esc(t('cleanRooms.pageTitle'));
  const back = `<a class="btn" href="#/catalog?cleanRooms=1">${esc(t('cleanRooms.back'))}</a>`;
  if (!ui || ui.status === 'loading') return message(`<h1>${title}</h1><p role="status" aria-busy="true">${esc(t('cleanRooms.loadingRoom'))}</p>`);
  if (ui.status === 'error' || !ui.room) return message(`<h1>${title}</h1><p role="alert">${esc(ui.error || t('cleanRooms.loadFailed'))}</p>${back}`);
  const tab = LIVE_TABS.includes(ui.tab) ? ui.tab : 'Overview', id = encodeURIComponent(ui.room.id);
  const tabs = TABS.map(name => LIVE_TABS.includes(name)
    ? `<a role="tab" id="clean-room-tab-${name}" aria-selected="${name === tab}" aria-controls="clean-room-panel" tabindex="${name === tab ? 0 : -1}" href="#/catalog?cleanRoom=${id}&tab=${name}">${esc(t('cleanRooms.tab.' + name))}</a>`
    : `<button role="tab" aria-selected="false" aria-disabled="true" disabled title="${esc(t('cleanRooms.soon'))}">${esc(t('cleanRooms.tab.' + name))}</button>`).join('');
  const body = tab === 'Notebooks' ? notebooksTab(ui) : tab === 'Runs' ? runsTab(ui) : tab === 'Assets' ? assets(ui) : tab === 'Collaborators' ? collaborators(ui) : tab === 'Events' ? events(ui) : overview(ui);
  return `<section class="catalog-object catalog-table-detail clean-rooms-page" aria-labelledby="clean-rooms-title" aria-busy="${!!ui.busy}">${crumbs(ui.room.name)}
   ${header(ui.room.name, actions(ui))}
   ${ui.room.invited ? `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.invitedHelp', {owner: ui.room.ownerAlias}))}</p>` : ''}${ui.readOnly ? `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.readOnly'))}</p>` : ''}${alertBox(ui.error)}
   <div class="catalog-tabs" role="tablist" aria-label="${esc(t('cleanRooms.tabs'))}">${tabs}</div><div id="clean-room-panel" role="tabpanel" aria-labelledby="clean-room-tab-${tab}">${body}</div></section>`;
}
export const pageCleanRooms = () => S.ui.params?.cleanRoom ? pageCleanRoom() : pageCleanRoomsList();
