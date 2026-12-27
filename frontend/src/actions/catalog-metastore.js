// Catalog › Settings › Metastore (DAT-248, CAT-10): the metastore of this installation as the server keeps it (GET /v1/metastore).
// Details: Metastore ID, Owner (Edit opens the Set owner dialog of the Catalog), Metastore admins, Region, Storage root, Created/Updated.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {intlLocale, t} from '../core/i18n.js';
import {closeOverlay} from '../overlays/layer.js';
import {ic} from '../core/icons.js';
import {personLabel} from '../services/people.js';
import {metastoreApi, metastoreError} from '../services/metastore-api.js';

export const metastoreState = () => S.ui.catalogMetastore ||= {status: 'idle', item: null, error: null};
const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const label = key => esc(t('metastore.' + key));
export const principalLabel = p => !p ? '—' : p.kind === 'group' ? p.id : personLabel(p.id);

let epoch = 0;
export function cancelMetastore() { epoch++; const m = metastoreState(); if (m.status === 'loading') m.status = 'idle'; }
export async function loadMetastore() {
  if (S.ui.route !== 'catalog' || S.ui.catalog.destination !== 'Metastore' || S.ui.params?.metastore !== '1') return;
  const m = metastoreState(), mine = ++epoch, params = S.ui.params;
  const current = () => mine === epoch && S.ui.route === 'catalog' && S.ui.params === params && S.ui.catalog.destination === 'Metastore';
  m.status = 'loading'; m.error = null; m.item = null; render();
  try { const item = await metastoreApi.get(); if (!current()) return; Object.assign(m, {status: 'ready', item}); }
  catch (error) { if (!current()) return; Object.assign(m, {status: 'error', error: metastoreError(error)}); }
  render();
}
export function loadMetastoreRoute() { S.ui.catalog.destination = 'Metastore'; return loadMetastore(); }
export function openMetastore() { const href = '#/catalog?metastore=1'; if (location.hash === href) return loadMetastoreRoute(); location.hash = href; }
/** Target of the Set owner dialog when it is opened from this page (data-target="metastore"). */
export const metastoreTarget = () => { const item = metastoreState().item; return item ? {type: 'Metastore', kind: 'metastore', noun: 'metastore', id: item.metastoreId, name: item.name, etag: item.etag, metadataWritable: true} : null; };

export function metastorePage() {
  const m = metastoreState(), item = m.item;
  if (m.status === 'idle') queueMicrotask(loadMetastore);
  const crumbs = `<nav class="cc-crumb" aria-label="${label('breadcrumb')}"><button type="button" class="text-link" data-a="ccBack">${label('catalogExplorer')}</button> ›</nav>`;
  const row = (key, value) => `<dt>${label(key)}</dt><dd>${value}</dd>`;
  const body = m.status === 'error' ? `<div class="cc-empty" role="alert"><p>${esc(m.error)}</p><button type="button" class="btn" data-a="catalogMetastoreReload">${label('tryAgain')}</button></div>`
    : !item ? `<p class="cc-empty" role="status">${label('loading')}</p>`
    : `<div class="cc-tabs" role="tablist"><button type="button" role="tab" aria-selected="true" class="cc-tab">${label('details')}</button></div><section class="catalog-object-about cc-detail"><dl>${[
      row('metastoreId', `<code>${esc(item.metastoreId)}</code>`),
      row('owner', `${esc(principalLabel(item.owner))}<button class="icon-btn" data-a="catalogOwnerOpen" data-target="metastore" aria-label="${label('editOwner')}">${ic('Edit')}</button>`),
      row('admins', esc(item.admins.map(principalLabel).join(', ') || '—')),
      row('region', esc(item.region)),
      row('storageRoot', item.storageRoot ? `<code>${esc(item.storageRoot)}</code>` : esc(t('metastore.noStorageRoot'))),
      row('createdAt', esc(when(item.createdAt))),
      row('createdBy', esc(personLabel(item.createdBy))),
      row('updatedAt', esc(when(item.updatedAt))),
    ].join('')}</dl></section>`;
  return `<section class="cc">${crumbs}<div class="catalog-page-header"><h1>${esc(item?.name || t('metastore.title'))}</h1></div>${body}</section>`;
}

export const CMA = {
  catalogMetastoreOpen() { closeOverlay(); return openMetastore(); },
  catalogMetastoreReload() { return loadMetastore(); },
};
