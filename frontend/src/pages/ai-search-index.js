// Page of one AI Search index (Catalog > #/catalog?aiIndex=<id>), laid out as the Catalog pages: breadcrumb, header with the name and
// its actions (Sync now, Delete in the menu) and an Overview list of label -> value. It sits inside the Catalog frame (tree on the left).
import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {intlLocale, t} from '../core/i18n.js';

const when = value => value ? new Date(value).toLocaleString(intlLocale()) : t('aiIndex.never');
export const isSyncing = ui => ['queued', 'building'].includes(ui?.index?.state) || !!ui?.syncing;
const sep = `<span class="catalog-crumb-sep" aria-hidden="true">${ic('chevron')}</span>`;
const message = body => `<section class="catalog-message ai-index-page">${body}</section>`;

function crumbs(index) {
  const parts = String(index.table?.name || '').split('.'), link = (href, label) => `<a href="${href}">${esc(label)}</a>${sep}`;
  const trail = parts.length === 3 ? link('#/catalog?catalog=' + encodeURIComponent(parts[0]), parts[0]) + link('#/catalog?schema=' + encodeURIComponent(parts[0] + '.' + parts[1]), parts[1]) + link('#/catalog?table=' + encodeURIComponent(index.table.name), parts[2]) : '';
  return `<nav class="catalog-breadcrumbs" aria-label="${esc(t('aiIndex.breadcrumb'))}"><a href="#/catalog">${esc(t('aiIndex.explorer'))}</a>${sep}${trail}</nav>`;
}

export function pageAiIndex() {
  const ui = S.ui.aiIndex, index = ui?.index;
  const back = `<a class="btn" href="#/catalog">${esc(t('aiIndex.back'))}</a>`, title = esc(t('aiIndex.pageTitle'));
  if (!ui || ui.status === 'loading') return message(`<h1>${title}</h1><p role="status" aria-busy="true">${esc(t('aiIndex.loadingPage'))}</p>`);
  if (ui.status === 'error' || !index) return message(`<h1>${title}</h1><p role="alert">${esc(ui.error || t('aiIndex.loadFailed'))}</p>${back}`);
  const busy = isSyncing(ui), table = index.table;
  const row = (key, value) => `<div><dt>${esc(t(key))}</dt><dd>${value}</dd></div>`;
  const endpoints = (ui.endpoints || []).map(endpoint => esc(endpoint.name)).join(', ') || esc(t('aiIndex.noServer'));
  const rows = [
    row('aiIndex.status', `<span class="status-badge" role="status">${esc(t('aiIndex.state.' + index.state))}</span>`), row('aiIndex.servedBy', endpoints),
    row('aiIndex.sourceTable', table ? esc(table.name) : '—'), row('aiIndex.keyColumn', table ? esc(table.primaryKey) : '—'), row('aiIndex.textCol', table ? esc(table.textColumn) : '—'),
    row('aiIndex.returnedCols', table && table.columns.length ? esc(table.columns.join(', ')) : '—'), row('aiIndex.syncMode', esc(t('aiIndex.triggered'))),
    row('aiIndex.lastSynced', esc(when(index.lastSyncedAt))), row('aiIndex.rows', index.rowCount === null ? '—' : esc(Number(index.rowCount).toLocaleString(intlLocale()))),
  ].join('');
  return `<section class="catalog-object catalog-table-detail ai-index-page" aria-labelledby="ai-index-title">${crumbs(index)}
   <header><div class="catalog-page-header"><button class="icon-btn catalog-panel-toggle" data-a="catalogPanel" aria-label="${esc(t('aiIndex.toggleBrowser'))}">${ic('Toggle navigation')}</button><h1 id="ai-index-title">${esc(index.name)}</h1>
    <div class="catalog-object-actions"><button class="icon-btn" type="button" data-a="catalogMenu" data-menu="catalogAiIndexActions" aria-haspopup="menu" aria-label="${esc(t('aiIndex.actions'))}">${ic('more')}</button>
     <button class="btn primary" type="button" data-a="catalogAiIndexSync" ${busy ? 'disabled aria-busy="true"' : ''}>${esc(t(busy ? 'aiIndex.syncing' : 'aiIndex.syncNow'))}</button></div></div></header>
   ${ui.error ? `<div class="form-error" role="alert">${esc(ui.error)}</div>` : ''}
   ${index.error ? `<div class="form-error" role="alert">${esc(index.error.message)}</div>` : ''}
   <div class="catalog-object-details"><h3>${esc(t('aiIndex.overview'))}</h3><dl class="catalog-details-kv">${rows}</dl></div></section>`;
}
