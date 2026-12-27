// Catalog › schema › Models (DAT-248, CAT-21): the registered models of the Catalog registry that live in this schema, read from
// GET /v1/registered-models?registry=catalog&schema=catalog.schema. Each name opens the model page in Models.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {t, intlLocale} from '../core/i18n.js';
import {listSchemaModels} from '../services/schema-models-api.js';
import {personLabel} from '../services/people.js';
import {sortObjects} from '../components/catalog-object.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';

const state = () => S.ui.schemaModels ||= {key: null, status: 'idle', items: [], error: null};
const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
async function load(schemaId) {
  const l = state();
  try {
    const items = await listSchemaModels(schemaId);
    if (l.key !== schemaId) return;
    Object.assign(l, {status: 'ready', items});
  } catch (error) { if (l.key !== schemaId) return; Object.assign(l, {status: 'error', error: error?.message || String(error)}); }
  render();
}
export const modelCount = object => { const l = state(); return l.key === object.id && l.status === 'ready' ? l.items.length : null; };
export function schemaModels(object) {
  const l = state();
  if (l.key !== object.id || l.status === 'idle') { Object.assign(l, {key: object.id, status: 'loading', items: [], error: null}); queueMicrotask(() => load(object.id)); }
  if (l.status === 'loading') return `<p class="catalog-form-help" role="status">${esc(t('schemaModels.loading'))}</p>`;
  if (l.status === 'error') return `<div class="catalog-message" role="alert"><strong>${esc(t('schemaModels.error'))}</strong><p>${esc(l.error)}</p><button class="btn" data-a="schemaModelsRetry">${esc(t('schemaModels.tryAgain'))}</button></div>`;
  const q = String(S.ui.catalog?.objectQuery || '').trim().toLowerCase(), rows = sortObjects(l.items.filter(m => !q || `${m.name} ${m.description}`.toLowerCase().includes(q)), S.ui.catalog?.objectSort, {owner: m => m.ownerSubjectId ? personLabel(m.ownerSubjectId) : '', popularity: () => null});
  if (!rows.length) return `<div class="catalog-empty" role="status"><strong>${esc(t(l.items.length ? 'schemaModels.noMatch' : 'schemaModels.empty'))}</strong></div>`;
  const head = ['name', 'owner', 'createdAt', 'comment'].map(key => `<th scope="col">${esc(t('schemaModels.' + key))}</th>`).join('');
  return `<table class="catalog-landing-table catalog-object-table has-extra"><caption class="sr-only">${esc(t('schemaModels.caption', {name: object.name}))}</caption><thead><tr>${head}</tr></thead><tbody>${rows.map(m => `<tr><td><a href="#/models?${new URLSearchParams({registry: 'catalog', id: m.ref.id})}"><span class="catalog-row-icon small">${resourceTypeIcon('Model')}</span>${esc(m.name)}</a></td><td>${esc(m.ownerSubjectId ? personLabel(m.ownerSubjectId) : '—')}</td><td>${esc(when(m.createdAt))}</td><td>${esc(m.description || '—')}</td></tr>`).join('')}</tbody></table>`;
}
export const SMA = {
  schemaModelsRetry() { const l = state(); if (l.key) { l.status = 'idle'; render(); } },
};
