import {catalogCache,catalogScope} from '../core/catalog-cache.js';
import {CATALOG_PANEL_TEXT as T} from '../core/catalog-panel-strings.js';
import {skeleton} from '../shell/skeletons.js';
// Lineage list of an object, one piece for every screen (Catalog table tab, Workspace "<Type> details" panel...).
//   lineageSection({kind, id}) -> HTML; it loads itself. kind: "dataset" (id = dataset id) for tables.
// The list reads the same graph of the Data Lineage and Workflow Lineage (GET /v1/lineage-graph) screens and shows an
// asset per line (services/lineage-assets.js): tables, queries, jobs, panels, object types, apps... without a line per run.
// Controls: text filter, All assets, Up and Downstream, Last year and Refresh lineage data. Columns: Name, Direction, Type,
// Last activity, Actions. Actions (lineageFilter, lineageQuery, lineageRefresh) are in actions/lineage-section.js.
import {esc} from '../core/utils.js';
import {healthIndicator} from './data-quality-views.js';
import {render} from '../shell/render.js';
import {DIRECTIONS, TYPES, PERIODS} from '../services/lineage-api.js';
import {lineageGraph} from '../services/lineage-graph-api.js';
import {lineageRows} from '../services/lineage-assets.js';
import {hrefOf} from '../services/dx-lineage.js';
import {phrase, intlLocale, t} from '../core/i18n.js';

const cache = catalogCache();
const keyOf = (kind, id, catalog='') => `${catalog}:${kind}:${id}`;
export const lineageCache = {get: (kind, id, catalog) => cache.get(keyOf(kind, id, catalog)), key: keyOf};
const controllers = new Map();

export function forgetLineage(kind,id,catalog=''){const key=keyOf(kind,id,catalog);controllers.get(key)?.abort();controllers.delete(key);cache.delete(key);}
export async function loadLineage(kind,id,catalog='') {
  const key=keyOf(kind,id,catalog),scope=catalogScope(),entry=cache.get(key)||{direction:'both',type:'',period:'year',q:''};
  cache.set(key,entry);controllers.get(key)?.abort();const controller=new AbortController();controllers.set(key,controller);
  Object.assign(entry,{status:'loading',graph:null,truncated:false,error:null});render();
  try{const graph=await lineageGraph(controller.signal);if(controller.signal.aborted||controllers.get(key)!==controller||scope!==catalogScope())return;Object.assign(entry,{graph,truncated:graph.truncated,status:'ready'});}
  catch(error){if(controller.signal.aborted||controllers.get(key)!==controller||scope!==catalogScope())return;Object.assign(entry,{status:'error',graph:null,error:error.message});}
  render();
}
const stamp = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—'; };
// Type in singular, with names of Lineage screens ("Table" for a dataset, as in reference).
const typeLabel = kind => kind === 'dataset' ? t('lineage.kind.table') : t('lineage.kind.' + kind);
const fullName = n => n.catalog && n.schema && n.table ? `${n.catalog}.${n.schema}.${n.table}` : n.name;
// Lines of the active opened, with the bar filters, from the graph loaded.
const rowsOf = (kind, id, e) => e.graph ? lineageRows(e.graph, {kind, id, direction: e.direction, type: e.type, period: e.period, ...(e.levels ? {levels: e.levels} : {})}).rows : [];
/** Tables linked to the asset, from the same graph in the list; null while the graph did not arrive. */
export function lineageTables(kind, id, catalog = '') { const e = cache.get(keyOf(kind, id, catalog)); return e?.status === 'ready' ? rowsOf(kind, id, e).filter(r => r.node.kind === 'dataset') : null; }
// "See lineage graph" of the reference: opens the Data Lineage focused on the table (by full name; without it, by the dataset id).
const graphHref = (id, name) => '#/lineage?focus=' + encodeURIComponent('tbl:' + (name || id));
const select = (label, field, options, current, attrs) => `<select class="btn lineage-select" aria-label="${esc(label)}" data-in="lineageFilter" data-field="${field}" ${attrs}>${options.map(([value, text]) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>`;

export function lineageSection({kind, id, catalog='', name = '', retryAction='lineageRefresh', compact = false, period = 'year', levels = 0}) {
  const sample = !id; // a table without a dataset (the observed sample) has nothing captured
  let entry = id ? cache.get(keyOf(kind, id, catalog)) : null;
  if (id && !entry) { entry = {direction: 'both', type: '', period, levels, q: '', status: 'loading', graph: null}; cache.set(keyOf(kind, id, catalog), entry); queueMicrotask(() => loadLineage(kind, id, catalog)); }
  const attrs = `data-catalog="${esc(catalog)}" data-kind="${esc(kind)}" data-id="${esc(id || '')}"`, e = entry || {direction: 'both', type: '', period: 'year', q: '', status: 'ready', graph: null};
  // Workspace "<Type> details" panel: short list of linked tables, with reference empty text (checked in 26/10).
  if (compact) {
    if(e.status==='loading')return skeleton(T.lineageLoading);if(e.status==='error')return `<p class="form-error" role="alert">${esc(e.error)}</p><button class="text-link" data-a="${retryAction==='catalogRefresh'?'catalogRefresh':'lineageRefresh'}" ${attrs}>${T.lineageRetry}</button>`;
    const tables = rowsOf(kind, id, e).filter(r => r.node.kind === 'dataset');
    return tables.length ? `<ul class="perm-compact" aria-label="${phrase`Lineage`}">${tables.map(({node, direction}) => `<li class="perm-compact-row"><span><a class="text-link" href="${hrefOf(node)}">${esc(fullName(node))}</a></span><span class="perm-compact-level">${direction === 'upstream' ? phrase('Upstream') : phrase('Downstream')}</span></li>`).join('')}</ul>` : `<p class="catalog-form-help">${phrase`No linked tables found for this item in the past three months.`}</p>`;
  }
  const q = (e.q || '').trim().toLowerCase(), items = rowsOf(kind, id, e).filter(({node}) => !q || `${fullName(node)} ${typeLabel(node.kind)}`.toLowerCase().includes(q));
  const rows = items.map(({node, direction}) => { const href = hrefOf(node); return `<tr><td>${href ? `<a class="text-link" href="${href}">${esc(fullName(node))}</a>` : esc(fullName(node))}${node.kind === 'dataset' ? healthIndicator(fullName(node)) : ''}</td><td>${direction === 'upstream' ? phrase('Upstream') : phrase('Downstream')}</td><td>${esc(typeLabel(node.kind))}</td><td>${node.lastActivityAt ? esc(stamp(node.lastActivityAt)) : '—'}</td><td>${href ? `<a class="text-link" href="${href}">${phrase`Open`}</a>` : ''}</td></tr>`; }).join('');
  const state = sample || e.status === 'ready' && !items.length ? `<div class="catalog-table-observed-state"><h2>${phrase`No lineage data`}</h2><p>${e.period === 'all' ? phrase('No lineage data is captured for this table') : phrase('No lineage data is captured for ') + esc(PERIODS.find(([value]) => value === e.period)?.[1].toLowerCase() || phrase('the last year'))}</p>${e.period === 'all' ? '' : `<p>${phrase`Change the lineage period to all if you want to see more data`}</p>`}</div>`
    : e.status==='error'?`<div class="catalog-table-panel-message" role="alert"><h2>${T.lineageError}</h2><p>${esc(e.error)}</p><button class="btn" data-a="${retryAction==='catalogRefresh'?'catalogRefresh':'lineageRefresh'}" ${attrs}>${T.lineageRetry}</button></div>`:e.status==='loading'?skeleton(T.lineageLoading):'';
  return `<section class="catalog-table-panel" data-catalog-panel="lineage"><div class="catalog-table-lineage lineage-section" data-lineage="${esc(keyOf(kind, id || '', catalog))}"><div class="catalog-table-lineage-toolbar"><label><span class="sr-only">${phrase`Filter lineage`}</span><input class="lineage-filter" data-in="lineageQuery" ${attrs} placeholder="${phrase`Filter lineage`}" value="${esc(e.q || '')}"></label>${select(phrase('Asset type'), 'type', TYPES, e.type, attrs)}${select(phrase('Direction'), 'direction', DIRECTIONS, e.direction, attrs)}${select(phrase('Period'), 'period', PERIODS, e.period, attrs)}<button class="btn" data-a="lineageRefresh" ${attrs} ${sample || e.status === 'loading' ? 'disabled' : ''}>${phrase`Refresh lineage data`}</button>${kind === 'dataset' && id ? `<a class="btn" href="${esc(graphHref(id, name))}">${esc(t('lineage.seeGraph'))}</a>` : ''}</div><div class="catalog-table-lineage-scroll" role="region" aria-label="${phrase`Lineage`}" tabindex="0"><table class="catalog-table-lineage-head"><thead><tr><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Direction`}</th><th scope="col">${phrase`Type`}</th><th scope="col">${phrase`Last activity`}</th><th scope="col">${phrase`Actions`}</th></tr></thead><tbody>${rows}</tbody></table></div>${e.truncated?`<p class="catalog-form-help" role="status">${T.lineageTruncated}</p>`:''}${state}</div></section>`;
}
