// Details tab of a catalog or a schema: "About this catalog" and "Advanced". Data Quality Monitoring and Data Classification are their
// own products: they show Disabled with Enable turned off. Values the server does not give show a dash.
import {esc} from '../core/utils.js';
import {advancedRow} from './data-quality-views.js';
import {dcDetailsRow} from './data-classification-catalog.js';
import {phrase, intlLocale} from '../core/i18n.js';

const OFF = `aria-disabled="true" disabled title="${phrase`Not available in this installation yet`}"`;
const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const dash = value => value === null || value === undefined || value === '' ? '—' : String(value);
const switchRow = (label, hint) => `<div class="catalog-details-row"><dt>${label}</dt><dd><span class="catalog-state-pill">${phrase`Disabled`}</span> <button class="btn catalog-mini-btn" ${OFF}>${phrase`Enable`}</button>${hint ? ` <small class="catalog-table-muted">${esc(hint)}</small>` : ''}</dd></div>`;
const row = (label, value) => `<div class="catalog-details-row"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;

export function objectDetails(object) {
  const catalog = object.type === 'Catalog', kind = catalog ? 'catalog' : 'schema';
  const about = [
    ...(catalog ? [[phrase('Browse only'), object.browseOnly === true ? phrase('Yes') : phrase('No')]] : []),
    [catalog ? phrase('Catalog ID') : phrase('Schema ID'), dash(object.refId)], [phrase('Created at'), when(object.createdAt)], [phrase('Created by'), dash(object.createdBy || object.owner)],
    [phrase('Storage location'), dash(object.storageRoot)], ...(catalog ? [['Type', 'MANAGED_CATALOG']] : []), [phrase('Updated at'), when(object.updatedAt)], [phrase('Updated by'), dash(object.updatedBy || object.owner)],
  ];
  return `<section class="catalog-table-panel" data-catalog-panel="details"><div class="catalog-details catalog-object-details"><section class="catalog-details-card"><h2 class="catalog-details-card-heading">${phrase`About this ${kind}`}</h2><dl class="catalog-details-about">${about.map(([label, value]) => row(label, esc(value))).join('')}</dl></section><section class="catalog-details-card"><h2 class="catalog-details-card-heading">${phrase`Advanced`}</h2><dl class="catalog-details-about">${advancedRow(kind, object.id)}${catalog ? dcDetailsRow(object) : ''}${row(phrase('Predictive Optimization'), `<span>${phrase`(Inherited)`}</span>`)}${row(phrase('Storage Root'), esc(dash(object.storageRoot)))}${row(phrase('Encryption Settings'), '—')}</dl></section></div></section>`;
}
