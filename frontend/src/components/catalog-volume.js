import {catalogIcon} from './catalog-icon.js';
// Volume page of the Catalog (Catalog > schema > Volumes > volume): file browser, details and permissions, as in the reference product.
import {permissionsPanel} from './share-dialog.js';
import {policiesTab} from '../actions/policies.js';
import {tagsSection} from './tags-editor.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {skeleton} from '../shell/skeletons.js';
import {resourceTypeIcon} from './resource-type-icon.js';
import {S} from '../core/store.js';
import {formatBytes, volumePath} from '../services/volumes-api.js';
import {accountFeatures} from '../services/account-features-api.js';
import {phrase, intlLocale, t} from '../core/i18n.js';

const caret = '<span class="icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="chev-down" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg></span>';
const when = value => value && Number.isFinite(Date.parse(value)) ? esc(new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'})) : '—';
const sep = `<span class="catalog-crumb-sep" aria-hidden="true">${ic('chevron')}</span>`;
export const volumeHref = (id, params = {}) => `#/catalog?${new URLSearchParams({volume: id, ...params})}`;
const fileIcon = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path fill="currentColor" d="M3 1.75A.75.75 0 0 1 3.75 1h5.69c.2 0 .39.08.53.22l3.31 3.31c.14.14.22.33.22.53v9.19a.75.75 0 0 1-.75.75h-9a.75.75 0 0 1-.75-.75zm1.5.75v11h7V6H8.75A.75.75 0 0 1 8 5.25V2.5z"/></svg>';
const downloadIcon = '<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path fill="currentColor" d="M7.25 1h1.5v7.19l2.22-2.22 1.06 1.06L8 10.81 3.97 7.03l1.06-1.06 2.22 2.22zM2 12.5h12V14H2z"/></svg></span>';
const folderIcon = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path fill="currentColor" d="M.75 2a.75.75 0 0 0-.75.75v10.5c0 .414.336.75.75.75h14.5a.75.75 0 0 0 .75-.75v-8.5a.75.75 0 0 0-.75-.75H7.81L6.22 2.22A.75.75 0 0 0 5.69 2z"/></svg>';

function breadcrumbs(volume) {
  return `<nav class="catalog-breadcrumbs" aria-label="${phrase`Breadcrumb`}"><a href="#/catalog">${phrase`Catalog Explorer`}</a>${sep}<a href="#/catalog?catalog=${encodeURIComponent(volume.catalog)}">${esc(volume.catalog)}</a>${sep}<a href="#/catalog?schema=${encodeURIComponent(volume.catalog + '.' + volume.schema)}">${esc(volume.schema)}</a>${sep}</nav>`;
}
function pathCrumbs(volume, path) {
  const parts = path ? path.split('/') : [];
  const links = parts.map((part, index) => {
    const upTo = parts.slice(0, index + 1).join('/');
    return index === parts.length - 1 ? `<span aria-current="page">${esc(part)}</span>` : `<a href="${volumeHref(volume.id, {path: upTo})}">${esc(part)}</a>`;
  });
  return `<nav class="volume-path" aria-label="${phrase`Path in the volume`}" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:12px 0"><a href="${volumeHref(volume.id)}">${esc(volume.name)}</a>${links.map(link => ` / ${link}`).join('')}</nav>`;
}
function files(state) {
  const {volume, path, entries, status, error, query = '', nextCursor} = state;
  if (status === 'idle' || status === 'loading') return skeleton(phrase('Loading files'));
  if (status === 'error') return `<div class="catalog-message" role="alert"><strong>${phrase`Unable to load files`}</strong><p>${esc(error || phrase('Please try again.'))}</p><button class="btn" data-a="volumeReload">${phrase`Try again`}</button></div>`;
  const filter = query.trim().toLowerCase();
  const rows = entries.filter(entry => !filter || entry.name.toLowerCase().includes(filter));
  if (!rows.length) return `<div class="catalog-empty" role="status"><strong>${filter && entries.length ? phrase('No matching results') : phrase('This directory is empty')}</strong>${filter || entries.length ? '' : `<p>${phrase`Upload files or create a directory to get started.`}</p>`}</div>`;
  const body = rows.map(entry => {
    const dir = entry.kind === 'directory';
    const name = dir ? `<a href="${volumeHref(volume.id, {path: entry.path})}" data-a="volumeOpenDir" data-path="${esc(entry.path)}"><span class="catalog-row-icon small">${folderIcon}</span><span>${esc(entry.name)}</span></a>` : `<span class="catalog-row-icon small">${fileIcon}</span><span>${esc(entry.name)}</span>`;
    const actions = `${dir || accountFeatures.isOff('volume_download') ? '' : `<button class="icon-btn" data-a="volumeDownload" data-path="${esc(entry.path)}" aria-label="${phrase`Download ${esc(entry.name)}`}" title="${phrase`Download`}">${downloadIcon}</button>`}<button class="icon-btn" data-a="volumeDeleteAsk" data-path="${esc(entry.path)}" data-kind="${esc(entry.kind)}" aria-label="${phrase`Delete ${esc(entry.name)}`}" title="${phrase`Delete`}">${ic('Trash')}</button>`;
    return `<tr><td>${name}</td><td>${dir ? '—' : esc(formatBytes(entry.sizeBytes))}</td><td>${when(entry.updatedAt)}</td><td style="text-align:right;white-space:nowrap">${actions}</td></tr>`;
  }).join('');
  return `<div class="catalog-table-scroll" role="region" aria-labelledby="volume-files-caption" tabindex="0"><table class="catalog-landing-table catalog-object-table catalog-volume-files"><caption id="volume-files-caption" class="sr-only">${phrase`${esc(volume.name)} files`}</caption><thead><tr><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Size`}</th><th scope="col">${phrase`Last modified`}</th><th scope="col"><span class="sr-only">${phrase`Actions`}</span></th></tr></thead><tbody>${body}</tbody></table></div>${nextCursor ? `<p><button class="btn" data-a="volumeMore">${phrase`Load more`}</button></p>` : ''}`;
}
function toolbar(state) {
  return `<div class="catalog-object-toolbar"><div class="catalog-object-filter-group"><label class="catalog-search catalog-object-filter">${ic('Search')}<input data-in="volumeFilter" aria-label="${phrase`Filter files`}" placeholder="${phrase`Filter files`}" value="${esc(state.query || '')}"></label></div><div class="volume-toolbar-actions"><button class="btn" data-a="volumeReload" aria-label="${esc(t('volumes.refreshFiles'))}">${catalogIcon('Refresh catalog')}<span>${esc(t('volumes.refreshFiles'))}</span></button><button class="btn" data-a="volumeMkdirOpen">${phrase`Create directory`}</button><button class="btn primary" data-a="volumeUploadOpen">${phrase`Upload to this volume`}</button></div></div>`;
}
function about(volume) {
  return `<aside class="catalog-object-about"><h3>${phrase`About this volume`}</h3><dl><dt>${phrase`Type`}</dt><dd>${esc(volume.volumeType)}</dd><dt>${phrase`Owner`}</dt><dd>${esc(volume.owner || '—')}<button class="icon-btn" data-a="catalogOwnerOpen" data-target="volume" aria-label="${phrase`Edit owner`}">${ic('Edit')}</button></dd><dt>${phrase`Path`}</dt><dd><code>${esc(volumePath(volume))}</code> <button class="icon-btn" data-a="catalogCopy" data-value="${esc(volumePath(volume))}" aria-label="${phrase`Copy volume path`}">${ic('Copy')}</button></dd></dl><h4>${phrase`Tags`}</h4>${tagsSection({kind: 'volume', id: volume.volumeId, name: volume.fullName, heading: false})}</aside>`;
}
function details(volume) {
  const rows = [[phrase('Full name'), volume.fullName], [phrase('Volume path'), volumePath(volume)], [phrase('Type'), volume.volumeType], [phrase('Storage location'), volume.storageLocation], [phrase('Owner'), volume.owner], [phrase('Created at'), when(volume.createdAt) === '—' ? null : when(volume.createdAt)], [phrase('Last updated'), when(volume.updatedAt) === '—' ? null : when(volume.updatedAt)], [phrase('Comment'), volume.comment]].filter(([, v]) => v);
  return `<section class="catalog-object-details"><h3>${phrase`About this volume`}</h3><dl class="catalog-details-kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></section>`;
}
export function catalogVolume(state) {
  const volume = state.volume, tab = state.tab || 'Overview';
  // CAT-24: policies that are valid for volume come from schema, catalog and metastore (DENY ... FOR VOLUMES).
  const content = tab === 'Permissions' ? permissionsPanel(S.ui.catalogPerms) : tab === 'Details' ? details(volume)
    : tab === 'Policies' ? (volume.volumeId ? policiesTab({key: `volume:${volume.volumeId}`, securable: `volume:${volume.volumeId}`, label: phrase('Volume'), name: volume.fullName, entity: `${volume.catalog}.${volume.schema}`}) : `<p class="gv-empty">${phrase`No policies found for this Volume.`}</p>`)
    : `<div class="catalog-object-layout"><div class="catalog-object-main"><section class="catalog-object-description"><h3>${phrase`Description`}</h3>${volume.comment ? `<p>${esc(volume.comment)}</p>` : `<p>${phrase`No description available`}</p>`}</section><section class="catalog-object-section">${toolbar(state)}${pathCrumbs(volume, state.path)}${files(state)}</section></div>${about(volume)}</div>`;
  const link = volumeHref(volume.id);
  return `<section class="catalog-object catalog-table-detail"><div class="catalog-browse-row"><button class="btn catalog-browse-tree" data-a="catalogPanel" aria-label="${phrase`Browse tree`}">${phrase`Browse tree`}</button></div>${breadcrumbs(volume)}<header><div class="catalog-page-header"><button class="icon-btn catalog-panel-toggle" data-a="catalogPanel" aria-label="${phrase`Toggle catalog browser`}">${ic('Toggle navigation')}</button><span class="catalog-title-icon">${resourceTypeIcon('Volume', 'item')}</span><h1>${esc(volume.name)}</h1><button class="icon-btn" data-a="catalogCopy" data-value="${esc(volume.fullName)}" aria-label="${phrase`Copy ${esc(volume.fullName)}`}">${ic('Copy')}</button></div><div class="catalog-object-actions"><button class="icon-btn" data-a="catalogMenu" data-menu="volumeActions" aria-haspopup="menu" aria-label="${phrase`Actions`}">${ic('more')}</button><button class="btn" data-a="ishareOpenItem" data-kind="volume" data-id="${esc(volume.volumeId)}" data-name="${esc(volume.fullName)}" data-link="${esc(link)}">${phrase`Share ${caret}`}</button></div></header><div class="catalog-tabs" role="tablist" aria-label="${phrase`Volume views`}">${['Overview', 'Details', 'Permissions', 'Policies'].map(name => `<a role="tab" aria-selected="${name === tab}" href="${volumeHref(volume.id, {tab: name})}">${name}</a>`).join('')}</div><div role="tabpanel" aria-label="${esc(tab)}">${content}</div></section>`;
}
