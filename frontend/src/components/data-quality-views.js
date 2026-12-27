import {catalogCache,catalogScope} from '../core/catalog-cache.js';
import {CATALOG_PANEL_TEXT as T} from '../core/catalog-panel-strings.js';
// Data Quality Monitoring screens that are not dialogs: health indicators, the Quality tab of a table, the Quality block of the
// table overview, the Advanced rows of a catalog or schema and the page /governance/data-quality-monitoring.
// Dialogs live in data-quality-dialogs.js; actions and state in actions/data-quality.js.
import {esc} from '../core/utils.js';
import {render} from '../shell/render.js';
import {skeleton} from '../shell/skeletons.js';
import {computeInfo} from '../services/compute-api.js';
import {ic} from '../core/icons.js';
import {dataQualityApi, STATUS_LABEL, REFRESH_RUNNING} from '../services/data-quality-api.js';
import {phrase, intlLocale} from '../core/i18n.js';

export const DOCS = 'https://datacube.hypercubelabs.xyz/docs/features/data-quality/';
const stamp = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const dash = value => value === null || value === undefined || value === '' ? '—' : String(value);
const pct = value => Number.isFinite(value) ? `${Math.round(value * 10) / 10}%` : '—';
const learn = `<a class="text-link" href="${DOCS}" target="_blank" rel="noreferrer">${phrase`Learn more`} ${ic('external')}</a>`;
const svg = d => `<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${d}</svg></span>`;
// Small icons of the Data Quality screens (the shared set has no equivalent). Colors come from currentColor, so both themes work.
export const dqIcon = {
  disabled: svg('<circle cx="8" cy="8" r="6"/><path d="M3.8 12.2l8.4-8.4"/>'),
  enabled: svg('<circle cx="8" cy="8" r="6"/><path d="M5.5 8.2l1.8 1.8 3.4-3.6"/>'),
  back: svg('<path d="M13 8H3M7 4L3 8l4 4"/>'),
  pencil: svg('<path d="M10.5 2.5l3 3L5 14H2v-3z"/>'),
  bell: svg('<path d="M3.5 11.5h9L11.5 10V7a3.5 3.5 0 0 0-7 0v3zM6.5 13.5a1.6 1.6 0 0 0 3 0"/>'),
  sparkle: svg('<path d="M8 1.5l1.4 4.1 4.1 1.4-4.1 1.4L8 12.5 6.6 8.4 2.5 7l4.1-1.4zM13 11l.6 1.4L15 13l-1.4.6L13 15l-.6-1.4L11 13l1.4-.6z"/>'),
  info: svg('<circle cx="8" cy="8" r="6"/><path d="M8 7.2V11M8 5v.1"/>'),
  schema: svg('<ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>'),
  table: svg('<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M2 6.5h12M2 10h12M6 6.5V13"/>'),
  fn: svg('<path d="M9.5 2.5C7.5 2.5 8 4.5 7.6 7L7 11c-.3 1.6-.8 2.5-2.5 2.5M4.5 7h5"/>'),
  chart: svg('<path d="M2 13.5h12M4 11V8M8 11V4M12 11V6.5"/>'),
};
export const learnMore = learn;
export const chartIcon = '<span class="icon dq-big-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="line-chart" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M2 2v12h12M4.5 10.5l3-3.5 2.5 2L13.5 4" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg></span>';

// ---- Health indicators ----
const cache=catalogCache(),asked=new Set();let healthScope=catalogScope();
let timer=null,queued=new Set(),healthGeneration=0;
export const healthOf = name => cache.get(name);
export function forgetHealth(prefix) {healthGeneration++; for (const key of [...cache.keys()]) if (!prefix || key === prefix || key.startsWith(prefix + '.')) { cache.delete(key); asked.delete(key); } }
// Asks for the indicators of the tables shown, one batch for the whole screen; the screen draws again when they arrive.
function ask(names) {
  const scope=catalogScope();if(scope!==healthScope){healthScope=scope;cache.clear();asked.clear();queued.clear();clearTimeout(timer);timer=null;}
  const generation=healthGeneration;
  for (const name of names) if (!asked.has(name)) { asked.add(name); queued.add(name); }
  if (!queued.size || timer) return;
  timer = setTimeout(async () => {
    const batch = [...queued]; queued = new Set(); timer = null;
    try {const result=await dataQualityApi.health(batch);if(scope!==catalogScope())return;if(generation!==healthGeneration){for(const name of batch)asked.delete(name);render();return;}for(const [name,entry]of result)cache.set(name,entry); for (const name of batch) if (!cache.has(name)) cache.set(name, {table: name, status: 'not_enabled'}); }
    catch {if(scope!==catalogScope())return;for (const name of batch) { asked.delete(name); } return; }
    render();
  }, 30);
}
export const statePill = on => `<span class="catalog-state-pill dq-state">${on ? dqIcon.enabled : dqIcon.disabled}${on ? phrase('Enabled') : phrase('Disabled')}</span>`;
export const pill = (status, label = STATUS_LABEL[status]) => `<span class="dq-pill dq-${esc(status)}">${esc(label)}</span>`;
// Indicator of a table: nothing for tables that are not monitored (as the reference product).
export function healthIndicator(name) {
  if (!name || String(name).split('.').length !== 3) return '';
  const entry = cache.get(name);
  if (!entry) { ask([name]); return ''; }
  return entry.status === 'not_enabled' ? '' : ` <a class="text-link" href="#/catalog?table=${encodeURIComponent(name)}&tab=Quality" title="${T.qualityStatus}: ${esc(STATUS_LABEL[entry.status])}" aria-label="${T.qualityStatus}: ${esc(STATUS_LABEL[entry.status])}">${pill(entry.status,`${T.qualityStatus}: ${STATUS_LABEL[entry.status]}`)}</a>`;
}

// ---- Quality of a table (tab) and Details rows, loaded when first drawn ----
const qualities=catalogCache(),rows=catalogCache(),qualityRequests=new Map();
export const qualityFor = name => {
  let q = qualities.get(name);
  if (!q) { q = {status: 'loading'}; qualities.set(name, q); queueMicrotask(() => loadQuality(name)); }
  return q;
};
export async function loadQuality(name){
 const scope=catalogScope(),q={status:'loading',error:null,data:null};qualityRequests.get(name)?.abort();const ctl=new AbortController();qualityRequests.set(name,ctl);qualities.set(name,q);render();
 try{const data=await dataQualityApi.table(name,ctl.signal);if(ctl.signal.aborted||scope!==catalogScope()||qualities.get(name)!==q)return;Object.assign(q,{data,status:'ready'});}
 catch(error){if(ctl.signal.aborted||scope!==catalogScope()||qualities.get(name)!==q)return;Object.assign(q,{status:'error',data:null,error:error.message});}render();
}
export const forgetQuality=name=>{qualityRequests.get(name)?.abort();qualityRequests.delete(name);qualities.delete(name);};
export async function loadRow(kind, id) {
  const scope=catalogScope(),state = {status: 'loading'}; rows.set(`${kind}:${id}`, state); render();
  try {
    if (kind === 'schema') { const [catalog, schema] = id.split('.'); state.monitor = await dataQualityApi.getSchema(catalog, schema); }
    else { const list = await dataQualityApi.catalogSchemas(id); state.monitor = {enabled: list.some(s => s.enabled)}; }
    if(scope!==catalogScope()||rows.get(`${kind}:${id}`)!==state)return;state.status='ready';
  }catch(error){if(scope!==catalogScope()||rows.get(`${kind}:${id}`)!==state)return;state.status='error';state.error=error.message;}
  render();
}
export const forgetRow = (kind, id) => { rows.delete(`${kind}:${id}`); };
// ---- Rows of the Details tab (catalog and schema) ----
export function advancedRow(kind, id) {
  let state = rows.get(`${kind}:${id}`);
  if (!state) { state = {status: 'loading'}; rows.set(`${kind}:${id}`, state); queueMicrotask(() => loadRow(kind, id)); }
  const label = phrase('Data Quality Monitoring');
  if (!state || state.status === 'loading') return `<div class="catalog-details-row"><dt>${label}</dt><dd><span class="catalog-table-muted" role="status">${phrase`Loading…`}</span></dd></div>`;
  if (state.status === 'error') return `<div class="catalog-details-row"><dt>${label}</dt><dd><span class="form-error" role="alert">${esc(state.error)}</span> <button class="btn catalog-mini-btn" data-a="dqRowLoad" data-kind="${kind}" data-id="${esc(id)}">${phrase`Try again`}</button></dd></div>`;
  const on = !!state.monitor?.enabled, parts = String(id).split('.');
  const q = kind === 'schema' ? `catalog=${encodeURIComponent(parts[0])}&schema=${encodeURIComponent(parts[1] || '')}` : `catalog=${encodeURIComponent(parts[0])}`;
  const actions = on ? `<button class="btn catalog-mini-btn dq-adv-edit" data-a="dqOpen" data-view="${kind}" data-id="${esc(id)}" aria-label="${phrase`Edit Data Quality Monitoring`}">${dqIcon.pencil}</button><a class="btn catalog-mini-btn" href="#/governance/data-quality-monitoring?${q}">${phrase`View results`}</a>` : `<button class="btn catalog-mini-btn" data-a="dqOpen" data-view="${kind}" data-id="${esc(id)}">${phrase`Enable`}</button>`;
  return `<div class="catalog-details-row"><dt>${label}</dt><dd><div class="dq-adv"><div class="dq-adv-text">${statePill(on)}<small class="catalog-table-muted">${phrase`Monitor data quality at scale. ${learn}`}</small></div><div class="dq-adv-actions">${actions}</div></div></dd></div>`;
}

// ---- Quality block of the table overview ----
export function overviewQuality(table) {
  const name = table.fullName || table.id, health = healthOf(name);
  if (!health) { ask([name]); return `<span class="catalog-table-muted" role="status">${phrase`Loading…`}</span>`; }
  if(health.status==='not_enabled'){const q=qualityFor(name);return `<button class="btn catalog-mini-btn" data-a="dqOpen" data-view="table" data-id="${esc(name)}" ${q.status!=='ready'||!q.data?.canEnable?'disabled':''}>${phrase`Enable`}</button>`;}
  return `${pill(health.status)} <a class="text-link" href="#/catalog?table=${encodeURIComponent(table.id)}&tab=Quality">${phrase`View details`}</a>`;
}

// ---- Expected vs observed chart (last week) ----
function chart(check) {
  const pts = check.series; if (!pts.length) return `<p class="catalog-table-muted">${phrase`No points were recorded in the last week.`}</p>`;
  const W = 560, H = 140, L = 44, R = 8, T = 8, B = 22, times = pts.map(p => Date.parse(p.at));
  const t0 = Math.min(...times), t1 = Math.max(...times, t0 + 1);
  const vals = pts.flatMap(p => [p.observed, p.low, p.high]).filter(v => Number.isFinite(v)), lo = Math.min(0, ...vals), hi = Math.max(...vals, lo + 1);
  const x = t => L + (t - t0) / (t1 - t0) * (W - L - R), y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const band = pts.filter(p => Number.isFinite(p.low) && Number.isFinite(p.high));
  const area = band.length ? `<path class="dq-band" d="M${band.map(p => `${x(Date.parse(p.at)).toFixed(1)},${y(p.high).toFixed(1)}`).join(' L')} L${[...band].reverse().map(p => `${x(Date.parse(p.at)).toFixed(1)},${y(p.low).toFixed(1)}`).join(' L')}Z"/>` : '';
  const obs = pts.filter(p => Number.isFinite(p.observed));
  const line = obs.length ? `<polyline class="dq-line" fill="none" points="${obs.map(p => `${x(Date.parse(p.at)).toFixed(1)},${y(p.observed).toFixed(1)}`).join(' ')}"/>${obs.map(p => `<circle class="dq-dot ${Number.isFinite(p.low) && (p.observed < p.low || p.observed > p.high) ? 'out' : ''}" cx="${x(Date.parse(p.at)).toFixed(1)}" cy="${y(p.observed).toFixed(1)}" r="3"><title>${esc(stamp(p.at))}: ${p.observed}</title></circle>`).join('')}` : '';
  const day = t => new Date(t).toLocaleDateString(intlLocale(), {month: 'short', day: 'numeric'});
  return `<svg class="dq-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(check.kind)}: ${phrase`observed against expected, last week`}"><line class="dq-axis" x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}"/><text class="dq-tick" x="${L - 6}" y="${T + 8}" text-anchor="end">${Math.round(hi)}</text><text class="dq-tick" x="${L - 6}" y="${H - B}" text-anchor="end">${Math.round(lo)}</text><text class="dq-tick" x="${L}" y="${H - 6}">${day(t0)}</text><text class="dq-tick" x="${W - R}" y="${H - 6}" text-anchor="end">${day(t1)}</text>${area}${line}</svg><p class="dq-legend"><span class="dq-key dq-key-band"></span>${phrase`Expected range`} <span class="dq-key dq-key-line"></span>${phrase`Observed`}</p>`;
}
const CHECK_TITLE = {freshness: phrase('Freshness'), completeness: phrase('Completeness'), percent_null: phrase('Percent null'), percentnull: phrase('Percent null')};

// ---- Quality tab ----
export function qualityTab(table) {
  const name = table.fullName || table.id, q = qualityFor(name);
  if (!q || q.status === 'loading') return skeleton(phrase('Loading quality'));
  if (q.status === 'error') return `<div class="catalog-table-panel-message" role="alert"><h2>${phrase`Unable to load quality`}</h2><p>${esc(q.error)}</p><button class="btn" data-a="dqTableReload" data-id="${esc(name)}">${phrase`Try again`}</button></div>`;
  const d = q.data, profiling = d.profiling;
  if (!d.anomalyEnabled && !profiling) return `<section class="catalog-table-panel dq-empty" data-catalog-panel="quality">${chartIcon}<h2>${phrase`Enable Data Quality Monitoring for ${esc(name)}`}</h2><p>${phrase`Start monitoring the data quality of this table and receive actionable insights on any anomalies. ${learn}`}</p><button class="btn primary" data-a="dqOpen" data-view="table" data-id="${esc(name)}" ${!d.canEnable?'disabled':''}>${phrase`Enable`}</button></section>`;
  const checks = d.checks.length ? d.checks.map(check => `<article class="dq-check"><header><h3>${esc(CHECK_TITLE[check.kind] || check.kind)}${check.column ? ` · ${esc(check.column)}` : ''}${check.slice ? ` · ${esc(check.slice.column)} = ${esc(check.slice.value)}` : ''}</h3>${pill(check.status)}</header>${check.summary ? `<p>${esc(check.summary)}</p>` : ''}${chart(check)}</article>`).join('') : `<p class="catalog-table-muted">${d.status === 'training' ? phrase('Training: the baseline for this table is still being built.') : phrase('No checks have run yet.')}</p>`;
  const causes = d.rootCause.length ? `<section class="dq-cause"><h3>${phrase`Root cause`}</h3><ul>${d.rootCause.map(c => `<li>${c.kind === 'job' || c.kind === 'pipeline' ? `<a class="text-link" href="#/jobs-and-pipelines?${c.kind==='pipeline'?'pipeline':'id'}=${encodeURIComponent(c.id)}">${esc(c.name)}</a>` : esc(c.name)} <span class="catalog-table-muted">${esc(c.kind)}${c.detail ? ' · ' + esc(c.detail) : ''}</span></li>`).join('')}</ul></section>` : '';
  const anomaly = d.anomalyEnabled ? `<section class="dq-card"><header><h2>${phrase`Table Quality Details`}</h2>${pill(d.status)}<span class="spacer"></span><button class="btn catalog-mini-btn" data-a="dqOpen" data-view="table" data-id="${esc(name)}" ${!d.canEnable?'disabled':''}>${phrase`Manage`}</button></header><p class="catalog-table-muted">${phrase`Last scanned ${esc(stamp(d.lastScannedAt))}`}${d.reason ? ' · ' + esc(d.reason) : ''}</p>${d.errorState ? `<p class="form-error" role="alert">${esc(d.errorState)}</p>` : ''}<div class="dq-checks">${checks}</div>${causes}</section>` : '';
  return `<section class="catalog-table-panel dq-tab" data-catalog-panel="quality">${anomaly}${profilingCard(d, name, q)}</section>`;
}
function profilingCard(d, name, q) {
  const p = d.profiling;
  if (!p) return `<section class="dq-card"><header><h2>${phrase`Data profiling`}</h2><span class="catalog-state-pill">${phrase`Disabled`}</span></header><p>${phrase`Create detailed profiles for column and row-level metrics. Dashboards provide visibility into quality trends over time.`}</p><button class="btn catalog-mini-btn" data-a="dqOpen" data-view="create" data-id="${esc(name)}" ${!d.canEnable?'disabled':''}>${phrase`Configure`}</button></section>`;
  const r = p.lastRefresh, running = q.refreshing || REFRESH_RUNNING.includes(r?.state);
  const metricLinks = p.metricTables.length ? p.metricTables.map(n => `<a class="text-link" href="#/catalog?table=${encodeURIComponent(n)}">${esc(n.split('.').pop())}</a>`).join(', ') : '—';
  return `<section class="dq-card"><header><h2>${phrase`Data profiling`}</h2><span class="catalog-state-pill">${phrase`Enabled`}</span><span class="spacer"></span><button class="btn catalog-mini-btn" data-a="dqRefresh" data-id="${esc(name)}" ${running||!d.canEnable?'disabled':''}>${running ? phrase('Refreshing…') : phrase('Refresh')}</button><button class="btn catalog-mini-btn" data-a="dqOpen" data-view="create" data-id="${esc(name)}" ${!d.canEnable?'disabled':''}>${phrase`Edit`}</button></header><dl class="dq-facts"><dt>${phrase`Profile type`}</dt><dd>${esc(({time_series: phrase('Time series'), snapshot: phrase('Snapshot'), inference: phrase('Inference')})[p.monitor.profileType] || p.monitor.profileType)}</dd><dt>${phrase`Schedule`}</dt><dd>${p.monitor.schedule.mode === 'scheduled' ? esc(p.monitor.schedule.cron + ' (' + p.monitor.schedule.timezone + ')') : phrase('Manually')}</dd><dt>${phrase`Last refresh`}</dt><dd>${r ? esc(r.state) + (r.finishedAt ? ' · ' + esc(stamp(r.finishedAt)) : r.startedAt ? ' · ' + esc(stamp(r.startedAt)) : '') : phrase('Never')}</dd>${r?.error ? `<dt>${phrase`Error`}</dt><dd class="form-error">${esc(r.error)}</dd>` : ''}<dt>${phrase`Metric tables`}</dt><dd>${metricLinks}</dd></dl>${q.refreshError ? `<p class="form-error" role="alert">${esc(q.refreshError)}</p>` : ''}</section>`;
}

// ---- Page /governance/data-quality-monitoring ----
// Same compute the Catalog Explorer shows (computeInfo); here it can be chosen. The API takes no warehouse, so the choice lives in the URL (?warehouse=).
function warehouseSelect(u) {
  const pools = computeInfo.pools().filter(p => p?.id), current = computeInfo.label(), picked = u.warehouse || '';
  const options = pools.length ? pools.map(p => [p.id, p.name || p.id]) : [['', current]];
  if (picked && !options.some(([id]) => id === picked)) options.push([picked, picked]);
  return `<label class="catalog-warehouse dq-warehouse"><span class="sr-only">${phrase`SQL warehouse`}</span><select class="btn" aria-label="${phrase`SQL warehouse`}" data-in="dqWarehouse">${options.map(([id, name]) => `<option value="${esc(id)}" ${id === picked ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select><span class="status-badge">${esc(computeInfo.state())}</span></label>`;
}
const feedback = `<button class="btn" data-a="catalogFeedbackOpen">${phrase`Send feedback`}</button>`;
function card(title, big, lines) { return `<section class="dq-card dq-stat"><h3>${esc(title)}</h3><p class="dq-big">${big}</p>${lines.map(l => `<p>${l}</p>`).join('')}</section>`; }
const tableLink = name => `<a class="text-link" href="#/catalog?table=${encodeURIComponent(name)}&tab=Quality">${esc(name)}</a>`;
function incidentTable(u, rows) {
  const st = u.tab;
  const head = {unhealthy: [phrase('Status'), phrase('First Detected'), phrase('Reason'), phrase('Root Cause'), phrase('Impact'), phrase('Scan Frequency'), phrase('Results')], healthy: [phrase('Status'), phrase('Last Scanned'), phrase('Scan Frequency'), phrase('Results')], error: [phrase('Status'), phrase('Error State'), phrase('Details'), phrase('Results')]}[st];
  const cell = {
    unhealthy: r => [tableLink(r.table) + ' ' + pill('unhealthy'), esc(stamp(r.firstDetectedAt)), esc(dash(r.reason)), r.rootCause.length ? r.rootCause.map(c => esc(c.name)).join(', ') : '—', esc(dash(r.impact)), esc(dash(r.scanFrequency)), `<button class="btn catalog-mini-btn" data-a="dqReview" data-id="${esc(r.table)}" data-table-id="${esc(r.tableId)}">${phrase`Review`}</button>`],
    healthy: r => [tableLink(r.table) + ' ' + pill('healthy'), esc(stamp(r.lastScannedAt)), esc(dash(r.scanFrequency)), `<a class="text-link" href="#/catalog?table=${encodeURIComponent(r.table)}&tab=Quality">${phrase`Results`}</a>`],
    error: r => [tableLink(r.table) + ' ' + pill('error'), esc(dash(r.errorState)), esc(dash(r.details)), `<a class="text-link" href="#/catalog?table=${encodeURIComponent(r.table)}&tab=Quality">${phrase`Results`}</a>`],
  }[st];
  if (!rows.length) return `<p class="catalog-empty" role="status">${phrase`No ${st} tables.`}</p>`;
  return `<div class="catalog-table-scroll"><table class="dq-table"><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cell(r).map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
export function pageDataQuality(u) {
  const crumbs = `<nav class="catalog-breadcrumbs" aria-label="${phrase`Breadcrumb`}"><a href="#/catalog">Catalog Explorer</a><span aria-hidden="true">›</span></nav>`;
  const catalogs = (u.catalogs || []).map(c => `<option value="${esc(c)}" ${c === u.catalog ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const schemas = u.overview?.schemas || [];
  const head = `${crumbs}<header class="dq-head"><h1>${phrase`Data Quality Monitoring`}</h1><span class="spacer"></span>${feedback}<button class="btn" data-a="dqManageAlerts">${phrase`Manage alerts`}</button>${warehouseSelect(u)}</header><div class="dq-filters"><label>${phrase`Catalog:`} <select class="btn" aria-label="${phrase`Catalog`}" data-in="dqCatalog"><option value="">${phrase`All Catalogs`}</option>${catalogs}</select></label>${u.catalog ? `<label>${phrase`Schema:`} <select class="btn" aria-label="${phrase`Schema`}" data-in="dqSchema"><option value="">${phrase`All Schemas`}</option>${schemas.map(s => `<option value="${esc(s)}" ${s === u.schema ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>` : ''}</div>`;
  if (u.status === 'loading') return `<section class="dq-page">${head}${skeleton(phrase('Loading data quality'))}</section>`;
  if (u.status === 'error') return `<section class="dq-page">${head}<div class="catalog-message" role="alert"><strong>${phrase`Unable to load data quality monitoring overview`}</strong><p>${phrase`Error details: ${esc(u.error)}`}</p><button class="btn" data-a="dqPageReload">${phrase`Try again`}</button></div></section>`;
  const o = u.overview;
  if (!u.catalog) {
    const rows = [...o.catalogs].sort((a, b) => (b.criticalUnhealthy - a.criticalUnhealthy) || ((a.healthyPercent ?? 101) - (b.healthyPercent ?? 101)));
    return `<section class="dq-page">${head}<div class="dq-cards">${card(phrase('Data Quality'), pct(o.healthyPercent), [phrase`${o.healthy} healthy tables`, phrase`${o.unhealthy} unhealthy tables`])}</div><h2>${phrase`All monitored catalogs`}</h2>${rows.length ? `<div class="catalog-table-scroll"><table class="dq-table"><thead><tr><th scope="col">${phrase`Catalog`}</th><th scope="col">${phrase`Monitored tables`}</th><th scope="col">${phrase`Critical unhealthy tables`}</th><th scope="col">${phrase`% Healthy`}</th><th scope="col">${phrase`Owner`}</th></tr></thead><tbody>${rows.map(c => `<tr><td><a class="text-link" href="#/governance/data-quality-monitoring?catalog=${encodeURIComponent(c.name)}">${esc(c.name)}</a></td><td>${c.monitoredTables}</td><td>${c.criticalUnhealthy}</td><td>${pct(c.healthyPercent)}</td><td>${esc(dash(c.owner))}</td></tr>`).join('')}</tbody></table></div>` : `<p class="catalog-empty" role="status">${phrase`No monitored catalogs.`}</p>`}</section>`;
  }
  const buttons = [['unhealthy', phrase('Unhealthy'), o.unhealthy], ['healthy', phrase('Healthy'), o.healthy], ['error', phrase('Error'), o.error]].map(([k, t, n]) => `<button class="btn ${u.tab === k ? 'primary' : ''}" data-a="dqTab" data-value="${k}" aria-pressed="${u.tab === k}">${t} (${n})</button>`).join('');
  const rows = u.incidents?.[u.tab];
  const resolved = u.resolved || [];
  return `<section class="dq-page">${head}<div class="dq-cards">${card(phrase('Healthy'), pct(o.healthyPercent), [phrase`${o.healthy} healthy · ${o.unhealthy} unhealthy`])}${card(phrase('Monitored schemas'), pct(o.monitoredSchemasPercent), [])}${card(phrase('Monitored tables'), pct(o.monitoredTablesPercent), [])}</div><div class="dq-tabs" role="group" aria-label="${phrase`Incident status`}">${buttons}</div>${u.incidentsError ? `<p class="form-error" role="alert">${esc(u.incidentsError)}</p>` : !rows ? skeleton(phrase('Loading incidents')) : incidentTable(u, rows)}<h2>${phrase`Recently Resolved Incidents`} <span class="dq-beta">${phrase`Beta`}</span></h2>${u.resolvedError ? `<p class="form-error" role="alert">${esc(u.resolvedError)}</p>` : resolved.length ? `<div class="catalog-table-scroll"><table class="dq-table"><thead><tr><th scope="col">${phrase`Schema`}</th><th scope="col">${phrase`Table`}</th><th scope="col">${phrase`Status`}</th><th scope="col">${phrase`Resolution`}</th><th scope="col">${phrase`Resolved`}</th><th scope="col">${phrase`Impact`}</th><th scope="col">${phrase`Results`}</th></tr></thead><tbody>${resolved.map(r => `<tr><td>${esc(dash(r.schema))}</td><td>${tableLink(r.table)}</td><td>${pill('healthy')}</td><td>${esc(r.resolution === 'not_an_issue' ? phrase('Not an issue') : r.resolution === 'auto_resolved' ? phrase('Auto-resolved') : dash(r.resolution))}</td><td>${esc(stamp(r.resolvedAt))}</td><td>${esc(dash(r.impact))}</td><td><a class="text-link" href="#/catalog?table=${encodeURIComponent(r.table)}&tab=Quality">${phrase`Results`}</a></td></tr>`).join('')}</tbody></table></div>` : `<p class="catalog-empty" role="status">${phrase`No incidents were resolved recently.`}</p>`}</section>`;
}
