// The ONE function chooser of the Catalog governance (DAT-102), as the reference "Choose a function*" box: used by Add row filter,
// Add column mask and New policy. A field that opens a panel with search, filters and refresh, the chips For you / All, "Recent (n)"
// and the catalogs > schemas > functions to walk down. The chosen function shows as "✓ fx name schema", with its "Function definition".
// Real data only: catalogs, schemas and functions come from the API; the recents are the functions chosen in this session.
import {phrase} from '../core/i18n.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';
import {functions} from '../services/governance-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {sessionInfo} from '../core/session-info.js';
import {gov, errorText, redraw} from './governance-core.js';
// The catalog `system` holds the functions the installation provides (system.data_classification.mask_value); it is not in the catalog tree (DAT-104).
const SYSTEM_CATALOG = 'system', SYSTEM_SCHEMA = 'data_classification';

export const signature = fn => `(${fn.parameters.map(p => `${p.name}: ${p.type}`).join(', ')}) → ${fn.returnType || '—'}`;
const FILTER = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path d="M2 3h12l-4.5 5.5V13l-3-1.5V8.5z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const fxIcon = '<span class="gv-fx-icon" aria-hidden="true">fx</span>';
// The functions chosen in this session (kept in memory only; nothing is stored in the browser).
let recent = [];
const readRecent = () => recent;
const writeRecent = list => { recent = list.slice(0, 10); };
const remember = fn => writeRecent([{id: fn.id, name: fn.name, catalog: fn.catalog, schema: fn.schema, owner: fn.owner, parameters: fn.parameters, returnType: fn.returnType}, ...readRecent().filter(f => f.id !== fn.id)]);

const boxes = () => gov().chooser ||= {};
const box = key => boxes()[key] ||= {open: false, query: '', chip: 'all', compatible: false, path: [], catalogs: null, schemas: {}, fns: {}, loading: false, error: null, onPick: null, accept: null};
// A new dialog or page starts with a closed chooser.
export const resetChooser = key => { delete boxes()[key]; };

const isCompatible = (b, f) => !b.accept || b.accept(f);
const mine = f => { const me = sessionInfo.get().subjectId; return (me && f.owner === me) || readRecent().some(r => r.id === f.id); };
const matches = (b, f) => (!b.query.trim() || f.name.toLowerCase().includes(b.query.trim().toLowerCase())) && (b.chip === 'all' || mine(f)) && (!b.compatible || isCompatible(b, f));

const fnRow = (key, f, chosen) => `<button type="button" role="option" class="gv-fn-item" aria-selected="${chosen?.id === f.id}" data-a="gvFcChoose" data-key="${esc(key)}" data-id="${esc(f.id)}">${chosen?.id === f.id ? '<span class="gv-check" aria-hidden="true">✓</span>' : ''}${fxIcon}<span><strong>${esc(f.name)}</strong><small>${esc(f.schema)}</small></span></button>`;
const navRow = (key, label, path, kind) => `<button type="button" class="gv-fn-item gv-fn-nav" data-a="gvFcOpen" data-key="${esc(key)}" data-path="${esc(path.join('.'))}"><span class="gv-nav-icon" aria-hidden="true">${resourceTypeIcon(kind === 'catalog' ? phrase('Catalog') : phrase('Schema'))}</span><span><strong>${esc(label)}</strong></span><span class="gv-nav-arrow" aria-hidden="true">›</span></button>`;

function panel(key, b, chosen) {
  const recent = readRecent().filter(f => matches(b, f));
  let rows = '';
  if (b.loading) rows = `<p class="gv-muted" role="status">${phrase`Loading…`}</p>`;
  else if (b.path.length === 0) {
    const q = b.query.trim().toLowerCase(), catalogs = (b.catalogs || []).filter(c => !q || c.toLowerCase().includes(q));
    if (q) {
      // As in the reference: the search finds the function by name in all accessible catalogs and schemas.
      const found = Object.values(b.fns).flat().filter(f => matches(b, f));
      rows = found.length ? found.map(f => fnRow(key, f, chosen)).join('') : b.scanning ? `<p class="gv-muted" role="status">${phrase`Searching…`}</p>` : `<p class="gv-muted gv-fn-empty">${phrase`No results`}</p>`;
    } else rows = `<div class="gv-fn-head">${phrase`Recent (${recent.length})`}</div>${recent.length ? recent.map(f => fnRow(key, f, chosen)).join('') : `<p class="gv-muted gv-fn-empty">${phrase`No recent functions`}</p>`}<div class="gv-fn-head">Catalogs</div>${catalogs.map(c => navRow(key, c, [c], 'catalog')).join('') || `<p class="gv-muted gv-fn-empty">${phrase`No catalogs`}</p>`}`;
  } else if (b.path.length === 1) {
    const q = b.query.trim().toLowerCase(), schemas = (b.schemas[b.path[0]] || []).filter(s => !q || s.toLowerCase().includes(q));
    rows = `<button type="button" class="gv-fn-item gv-fn-back" data-a="gvFcOpen" data-key="${esc(key)}" data-path=""><span aria-hidden="true">‹</span><span><strong>${esc(b.path[0])}</strong></span></button>${schemas.map(s => navRow(key, s, [b.path[0], s], 'schema')).join('') || `<p class="gv-muted gv-fn-empty">${phrase`No schemas`}</p>`}`;
  } else {
    const list = (b.fns[b.path.join('.')] || []).filter(f => matches(b, f));
    rows = `<button type="button" class="gv-fn-item gv-fn-back" data-a="gvFcOpen" data-key="${esc(key)}" data-path="${esc(b.path[0])}"><span aria-hidden="true">‹</span><span><strong>${esc(b.path.join('.'))}</strong></span></button>${list.map(f => fnRow(key, f, chosen)).join('') || `<p class="gv-muted gv-fn-empty">${phrase`No functions in ${esc(b.path.join('.'))}`}</p>`}`;
  }
  return `<div class="gv-fpanel"><div class="gv-frow"><input type="search" placeholder="${phrase`Search`}" aria-label="${phrase`Search functions`}" value="${esc(b.query)}" data-in="gvFcQuery" data-key="${esc(key)}" data-focus="gv-fc-query-${esc(key)}" autocomplete="off"><button type="button" class="icon-btn" aria-pressed="${b.compatible}" data-a="gvFcCompatible" data-key="${esc(key)}" aria-label="${phrase`Filters: only functions that fit`}" title="${phrase`Only functions that fit`}">${FILTER}</button><button type="button" class="icon-btn" data-a="gvFcRefresh" data-key="${esc(key)}" aria-label="${phrase`Refresh`}" title="${phrase`Refresh`}">↻</button></div><div class="gv-chips" role="group" aria-label="${phrase`Show`}">${[['foryou', phrase('For you')], ['all', phrase('All')]].map(([id, label]) => `<button type="button" class="gv-chip" aria-pressed="${b.chip === id}" data-a="gvFcChip" data-key="${esc(key)}" data-value="${id}">${label}</button>`).join('')}</div>${b.error ? `<div class="form-error" role="alert">${esc(b.error)}</div>` : ''}<div class="gv-fn-list" role="listbox" aria-label="Functions">${rows}</div></div>`;
}

export const definitionBlock = fn => `<section class="gv-fn-def"><h4>${phrase`Function definition`}</h4><div class="gv-code"><span class="gv-code-lang">${esc(fn.language || 'SQL')}</span><button type="button" class="icon-btn gv-code-copy" data-a="catalogCopy" data-value="${esc(fn.body)}" aria-label="${phrase`Copy function definition`}">${ic('Copy')}</button><pre><code>${esc(fn.body || '—')}</code></pre></div></section>`;

// functionChooser(key, {fn, onPick(fn), accept(fn) -> boolean, definition = true}) -> HTML. `fn` is the function chosen so far (or null).
export function functionChooser(key, {fn = null, onPick, accept = null, definition = true, catalog = '', schema = ''}) {
  const b = box(key);
  b.onPick = onPick; b.accept = accept; b.hint = {catalog, schema};
  if (b.open && b.catalogs === null && !b.loading) queueMicrotask(() => void loadCatalogs(key));
  const shown = fn ? `<span class="gv-check" aria-hidden="true">✓</span>${fxIcon}<span class="gv-fc-name">${esc(fn.name)}</span><small>${esc(fn.schema)}</small>` : `<span class="gv-muted">${phrase`Select a function`}</span>`;
  return `<div class="gv-fchoose"><p class="gv-label" id="gv-fc-label-${esc(key)}">${phrase`Choose a function`}*</p><button type="button" class="gv-fselect" aria-haspopup="listbox" aria-expanded="${b.open}" aria-labelledby="gv-fc-label-${esc(key)}" data-a="gvFcToggle" data-key="${esc(key)}">${shown}<span class="gv-nav-arrow" aria-hidden="true">▾</span></button>${b.open ? panel(key, b, fn) : ''}${fn && definition ? definitionBlock(fn) : ''}</div>`;
}

async function loadCatalogs(key) {
  const b = box(key);
  b.loading = true; b.error = null; render();
  try { b.catalogs = (await catalogApi.listCatalogs()).map(c => c.name); if (!b.catalogs.includes(SYSTEM_CATALOG)) b.catalogs.push(SYSTEM_CATALOG); }
  catch (error) { b.catalogs = []; b.error = errorText(error); }
  b.loading = false; render();
}
// Scan all catalogs and schemas (once opened) for the search for name; schema failure does not overturn the search.
async function scanAll(key) {
  const b = box(key);
  if (b.scanned || b.scanning) return;
  b.scanning = true; render();
  try {
    const catalogs = b.catalogs ?? (await catalogApi.listCatalogs()).map(c => c.name);
    if (!catalogs.includes(SYSTEM_CATALOG)) catalogs.push(SYSTEM_CATALOG);
    await Promise.all(catalogs.map(async catalog => {
      let schemas = b.schemas[catalog];
      if (!schemas) { try { schemas = catalog === SYSTEM_CATALOG ? [SYSTEM_SCHEMA] : (await catalogApi.listSchemas(catalog)).map(s => s.name); } catch { schemas = []; } b.schemas[catalog] = schemas; }
      await Promise.all(schemas.map(async schema => {
        const id = catalog + '.' + schema;
        if (!b.fns[id]) { try { b.fns[id] = await functions.list(catalog, schema); } catch { b.fns[id] = []; } }
      }));
    }));
    b.scanned = true;
  } catch (error) { b.error = errorText(error); }
  b.scanning = false; render();
}
async function loadSchemas(key, catalog) {
  const b = box(key);
  if (b.schemas[catalog]) return;
  b.loading = true; b.error = null; render();
  try { b.schemas[catalog] = catalog === SYSTEM_CATALOG ? [SYSTEM_SCHEMA] : (await catalogApi.listSchemas(catalog)).map(s => s.name); }
  catch (error) { b.schemas[catalog] = []; b.error = errorText(error); }
  b.loading = false; render();
}
async function loadFunctions(key, catalog, schema, force = false) {
  const b = box(key), id = `${catalog}.${schema}`;
  if (b.fns[id] && !force) return;
  b.loading = true; b.error = null; render();
  try { b.fns[id] = await functions.list(catalog, schema); }
  catch (error) { b.fns[id] = []; b.error = errorText(error); }
  b.loading = false; render();
}

export const FCA = {
  gvFcToggle(el) { const b = box(el.dataset.key); b.open = !b.open; render(); },
  gvFcChip(el) { const b = box(el.dataset.key); b.chip = el.dataset.value; render(); },
  gvFcCompatible(el) { const b = box(el.dataset.key); b.compatible = !b.compatible; render(); },
  async gvFcRefresh(el) {
    const key = el.dataset.key, b = box(key); b.catalogs = null; b.schemas = {}; b.scanned = false;
    const path = b.path; b.fns = {};
    if (path.length === 2) await loadFunctions(key, path[0], path[1], true);
    else if (path.length === 1) await loadSchemas(key, path[0]);
    await loadCatalogs(key);
  },
  async gvFcOpen(el) {
    const key = el.dataset.key, b = box(key), path = el.dataset.path ? el.dataset.path.split('.') : [];
    b.path = path; b.query = '';
    if (path.length === 1) await loadSchemas(key, path[0]);
    else if (path.length === 2) await loadFunctions(key, path[0], path[1]);
    else render();
  },
  async gvFcChoose(el) {
    const key = el.dataset.key, b = box(key);
    const known = readRecent().find(f => f.id === el.dataset.id) || Object.values(b.fns).flat().find(f => f.id === el.dataset.id);
    if (!known) return;
    try {
      const full = await functions.get(known.id);
      remember(full); b.open = false; b.query = '';
      b.onPick?.(full); render();
    } catch (error) { b.error = error?.status === 404 ? phrase('This function was not found or is not available to you.') : errorText(error); render(); }
  },
};
export const FCI = {
  gvFcQuery(el) { const b = box(el.dataset.key); b.query = el.value; redraw(el); if (b.query.trim() && b.path.length === 0) void scanAll(el.dataset.key); },
};
