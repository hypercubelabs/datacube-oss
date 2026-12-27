// Services type of a schema page (DAT-248, CAT-21 and AIM-05). A service lives in a schema (catalog.schema.name) with an owner and its own
// permissions; today the registered kind is the MCP server. The other kinds (model, model provider and agent services) are listed as
// not available yet, with the reason, until the AI Gateway registers them in a schema.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {t, intlLocale} from '../core/i18n.js';
import {servicesApi, serviceError, SERVICE_TYPES} from '../services/catalog-services-api.js';
import {personLabel} from '../services/people.js';
import {sortObjects} from '../components/catalog-object.js';

const list = () => S.ui.schemaServices ||= {key: null, status: 'idle', items: [], error: null};
const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const label = key => esc(t('catalogServices.' + key));

async function load(object) {
  const l = list(), key = object.id;
  try { const items = await servicesApi.list({catalog: object.catalog || key.split('.')[0], schema: object.name}); if (l.key !== key) return; Object.assign(l, {status: 'ready', items}); }
  catch (error) { if (l.key !== key) return; Object.assign(l, {status: 'error', error: serviceError(error)}); }
  render();
}
export const serviceCount = object => { const l = list(); return l.key === object.id && l.status === 'ready' ? l.items.length : null; };
/** Services type of the schema page: the services of this schema the person can see. Each name opens the MCPs tab of the AI Gateway. */
export function schemaServices(object) {
  const l = list();
  if (l.key !== object.id || l.status === 'idle') { Object.assign(l, {key: object.id, status: 'loading', items: [], error: null}); queueMicrotask(() => load(object)); }
  if (l.status === 'loading') return `<p class="catalog-form-help" role="status">${label('loading')}</p>`;
  if (l.status === 'error') return `<div class="catalog-message" role="alert"><strong>${label('error')}</strong><p>${esc(l.error)}</p><button class="btn" data-a="catalogServicesRetry">${label('tryAgain')}</button></div>`;
  const q = String(S.ui.catalog?.objectQuery || '').trim().toLowerCase();
  const rows = sortObjects(l.items.filter(s => !q || `${s.name} ${s.comment || ''}`.toLowerCase().includes(q)), S.ui.catalog?.objectSort, {owner: s => personLabel(s.ownerSubjectId)});
  const note = `<p class="catalog-form-help">${label('otherTypes')}</p>`;
  if (!rows.length) return `<div class="catalog-empty" role="status"><strong>${label(l.items.length ? 'noMatch' : 'empty')}</strong></div>${note}`;
  const head = ['nameColumn', 'type', 'description', 'owner', 'updatedAt'].map(key => `<th scope="col">${label(key)}</th>`).join('');
  const row = s => `<tr><td><a class="text-link" href="#/ai-gateway?tab=mcps">${esc(s.name)}</a></td><td>${esc(t(SERVICE_TYPES[s.type] || 'catalogServices.typeMcp'))}</td><td>${esc(s.comment || '—')}</td><td>${esc(personLabel(s.ownerSubjectId))}</td><td>${esc(when(s.updatedAt))}</td></tr>`;
  return `<table class="catalog-landing-table catalog-object-table has-extra"><caption class="sr-only">${esc(t('catalogServices.caption', {name: object.name}))}</caption><thead><tr>${head}</tr></thead><tbody>${rows.map(row).join('')}</tbody></table>${note}`;
}

export const CSVA = {
  catalogServicesRetry() { const l = list(); if (l.key) { l.status = 'idle'; render(); } },
};
