// Synced table view (CAT-16): state, last sync, rows, message, "Sync now" and "Delete". Pure renderer shared by the Catalog table
// (Overview) and the Datacube Database Tables tab; actions/catalog-synced-table.js owns the state (S.ui.synced) and the timer.
import {esc} from '../core/utils.js';
import {t, formatNumber, intlLocale} from '../core/i18n.js';
import {isActive, stateLabel} from '../services/synced-tables.js';

const when = value => (value ? new Date(value).toLocaleString(intlLocale()) : t('synced.never'));
const count = value => (value === null || value === undefined ? '—' : formatNumber(Number(value)));

/** The synced table (if any) whose target is this Postgres table; the Preview of it is read-only. */
export function syncedTarget(ui, project, branch, schema, name) {
  if (ui?.kind !== 'target' || ui.status !== 'ready' || ui.key !== `${project?.id}/${branch}`) return null;
  return ui.items.find(item => item.target.schema === schema && item.target.table === name && item.target.branch === branch) || null;
}

const row = (label, value) => `<div><dt>${esc(t(label))}</dt><dd>${value}</dd></div>`;
function card(ui, item) {
  const manage = ui.managed?.[item.target.projectId] === true, busy = ui.busy === item.id || isActive(item.state), asking = ui.confirm === item.id;
  const bad = item.state === 'FAILED' || item.state === 'source_access_denied' || item.state === 'needs_recreate' || item.state === 'source_deleted';
  const message = item.message || (bad ? t('synced.note.' + item.state) : '');
  const actions = manage
    ? `<button class="btn primary" type="button" data-a="syncedSyncNow" data-id="${esc(item.id)}" ${busy ? 'disabled aria-busy="true"' : ''}>${esc(t(isActive(item.state) || ui.busy === item.id ? 'synced.syncing' : 'synced.syncNow'))}</button> <button class="btn" type="button" data-a="syncedDeleteAsk" data-id="${esc(item.id)}" ${ui.busy === item.id ? 'disabled' : ''}>${esc(t('synced.delete'))}</button>`
    : `<p class="catalog-form-help" role="status">${esc(t('synced.readOnlyNeedManage'))}</p>`;
  const confirm = asking ? `<div class="form-error" role="alertdialog" aria-label="${esc(t('synced.confirmTitle'))}"><strong>${esc(t('synced.confirmTitle'))}</strong><p>${esc(t('synced.confirmBody', {table: item.target.schema + '.' + item.target.table}))}</p><button class="btn primary" type="button" data-a="syncedDeleteConfirm" data-id="${esc(item.id)}">${esc(t('synced.deleteConfirm'))}</button> <button class="btn" type="button" data-a="syncedDeleteCancel">${esc(t('synced.cancel'))}</button></div>` : '';
  return `<article class="synced-table-card" data-synced="${esc(item.id)}" aria-label="${esc(item.target.schema + '.' + item.target.table)}">
   <p role="status"><strong>${esc(item.target.schema)}.${esc(item.target.table)}</strong> · ${esc(t('synced.statusLabel'))} <strong data-synced-state="${esc(item.state)}">${esc(stateLabel(item.state))}</strong></p>
   ${message ? `<div class="${bad ? 'form-error' : 'catalog-form-help'}" role="${bad ? 'alert' : 'status'}">${esc(message)}</div>` : ''}
   <dl class="catalog-details-kv">${[
    row('synced.source', esc([item.source.catalog, item.source.schema, item.source.table].join('.'))),
    row('synced.target', esc(`${item.target.branch} · ${item.target.schema}.${item.target.table}`)),
    row('synced.primaryKey', esc(item.primaryKey.join(', '))), row('synced.mode', esc(t('synced.snapshot'))),
    row('synced.lastSynced', esc(when(item.lastSyncedAt))), row('synced.rows', esc(count(item.rowCount))),
   ].join('')}</dl>
   ${ui.error ? `<div class="form-error" role="alert">${esc(ui.error)}</div>` : ''}
   <p>${actions}</p>${confirm}</article>`;
}

/** kind: 'source' (Catalog table Overview) or 'target' (Datacube Database Tables tab, one Postgres table: pass its schema and name). */
export function syncedPanel(ui, kind, key, filter = null) {
  if (!ui || ui.kind !== kind || ui.key !== key) return '';
  const items = filter ? ui.items.filter(filter) : ui.items;
  if (ui.status === 'loading' && !ui.items.length) return `<section class="synced-table-panel" aria-label="${esc(t('synced.title'))}"><h3>${esc(t('synced.title'))}</h3><p class="catalog-form-help" role="status" aria-busy="true">${esc(t('synced.loading'))}</p></section>`;
  if (ui.status === 'error') return `<section class="synced-table-panel" aria-label="${esc(t('synced.title'))}"><h3>${esc(t('synced.title'))}</h3><div class="form-error" role="alert">${esc(ui.error)}</div><button class="btn" type="button" data-a="syncedReload">${esc(t('synced.retry'))}</button></section>`;
  if (!items.length) return '';
  return `<section class="synced-table-panel" id="synced-tables" aria-label="${esc(t('synced.title'))}"><h3>${esc(t('synced.title'))}</h3>${items.map(item => card(ui, item)).join('')}</section>`;
}
