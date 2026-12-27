// Actions of Data Quality Monitoring: the dialogs (components/data-quality-dialogs.js), the page /governance/data-quality-monitoring
// and the Quality tab. Registered in actions/actions.js. A route that fails shows its error and leaves the screen working.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {sessionInfo} from '../core/session-info.js';
import {catalogApi} from '../services/catalog-api.js';
import {functions as functionsApi} from '../services/governance-api.js';
import {permissionsApi} from '../services/permissions-api.js';
import {notificationsApi} from '../services/notifications-api.js';
import {dataQualityApi, splitName, validateSchemaDraft, validateMonitorDraft, monitorRequest, cronOf, parseCron, MAX_SLICES, REFRESH_RUNNING} from '../services/data-quality-api.js';
import {forgetHealth, forgetRow, forgetQuality, loadQuality, qualityFor} from '../components/data-quality-views.js';

const current = () => S.ui.overlay?.type === 'dqDialog' ? S.ui.overlay : null;
const say = error => { toast(error?.message || phrase('The action was not completed.'), true); };
const conflict = error => error?.status === 409 || error?.status === 412;
function done() { const opener = closeOverlay(); renderOverlay(); focus(opener); }
function open(el, view, fields) {
  closeOverlay(); openOverlay('dqDialog', el);
  const o = Object.assign(S.ui.overlay, {view, status: 'ready', error: null, saving: false, canBack: false}, fields);
  renderOverlay(); return o;
}
function guard(o, fn) { return async (...args) => { try { return await fn(...args); } catch (error) { if (error?.name === 'AbortError' || current() !== o) return; o.saving = false; o.status = o.status === 'loading' ? 'error' : o.status; o.error = error.message; renderOverlay(); } }; }
// After anything changes on the server, the indicators and rows drawn behind the dialog are fetched again.
function refreshBehind(catalog, schema, table) {
  forgetHealth(schema ? `${catalog}.${schema}` : catalog); forgetRow('schema', `${catalog}.${schema}`); forgetRow('catalog', catalog);
  if (table) forgetQuality(table);
  render();
}

// ---- Drafts ----
const blankMetric = () => ({name: '', type: 'aggregate', inputColumns: [], outputType: '', definition: ''});
function monitorDraft(table, existing) {
  const email = sessionInfo.get().email || 'user', [catalog, schema] = table.split('.');
  const base = {
    profileType: '', granularities: [], timestampColumn: '', inference: {problemType: 'classification', predictionColumn: '', labelColumn: '', modelIdColumn: ''},
    schedule: {mode: 'manual', cron: cronOf({every: 'day'}), timezone: 'UTC'}, notifications: {onFailure: []}, metricsSchema: `${catalog}.${schema}`,
    assetsDirectory: `/Users/${email}/datacube_lakehouse_monitoring`, baselineTable: '', slicingExpressions: [], customMetrics: [],
  };
  return existing ? {...base, ...structuredClone({...existing, etag: undefined, revision: undefined, lastRefresh: undefined}), inference: {...base.inference, ...existing.inference}, schedule: {...base.schedule, ...existing.schedule}} : base;
}
// Reads/writes o.<path> for the inputs of a dialog (path like "mdraft.schedule.timezone" or "mdraft.slicingExpressions.0").
function setPath(o, path, value) {
  const keys = path.split('.'); let node = o;
  for (const key of keys.slice(0, -1)) node = node[key];
  node[keys.at(-1)] = value;
}
const getPath = (o, path) => path.split('.').reduce((node, key) => node?.[key], o);

async function loadSchemaInto(o, catalog, schema) {
  const mon = await dataQualityApi.getSchema(catalog, schema);
  if (current() !== o) return;
  Object.assign(o, {schemaMon: mon, status: 'ready', draft: {anomalyDetection: mon.enabled ? mon.anomalyDetection : true, slices: [...mon.slices], alertsEnabled: mon.alertsEnabled, recipients: [...mon.recipients]}});
}
async function loadTableInto(o, name) {
  const {catalog, schema} = splitName(name);
  const [mon, monitor, table] = await Promise.all([dataQualityApi.getSchema(catalog, schema).catch(e => { if (e.status === 403 || e.status === 404) return null; throw e; }), dataQualityApi.getMonitor(name).catch(e => { if (e.status === 403) return null; throw e; }), catalogApi.getTable(name).catch(() => null)]);
  if (current() !== o) return;
  Object.assign(o, {schemaMon: mon, monitor: monitor?.monitor ?? null, cdfWarning: monitor?.cdfWarning === true, columns: table?.columns || [], status: 'ready'});
}

// ---- Page ----
let pageController = null;
const page = () => S.ui.dqPage ||= {status: 'loading', tab: 'unhealthy', catalogs: []};
export function cancelDataQuality() { pageController?.abort(); pageController = null; }
export async function loadDataQualityPage() {
  cancelDataQuality(); const controller = pageController = new AbortController(), {signal} = controller, p = S.ui.params || {};
  const u = page(); Object.assign(u, {status: 'loading', error: null, catalog: p.catalog || '', schema: p.schema || '', warehouse: p.warehouse || '', incidents: {}, incidentsError: null, resolved: null, resolvedError: null, overview: null});
  render();
  const alive = () => pageController === controller && S.ui.route === 'governance/data-quality-monitoring';
  try {
    const [catalogs, overview] = await Promise.all([catalogApi.listCatalogs({signal}).then(list => list.map(c => c.name)).catch(() => []), dataQualityApi.overview({catalog: u.catalog, schema: u.schema}, signal)]);
    if (!alive()) return; Object.assign(u, {catalogs, overview, status: 'ready'});
  } catch (error) { if (error?.name === 'AbortError' || !alive()) return; Object.assign(u, {status: 'error', error: error.message}); }
  render();
  if (u.status !== 'ready' || !u.catalog) return;
  await Promise.all(['unhealthy', 'healthy', 'error'].map(async st => { try { const rows = await dataQualityApi.incidents({catalog: u.catalog, schema: u.schema, status: st}, signal); if (alive()) u.incidents[st] = rows; } catch (error) { if (error?.name !== 'AbortError' && alive()) { u.incidents[st] = []; u.incidentsError = error.message; } } }));
  try { const rows = await dataQualityApi.resolved({catalog: u.catalog, schema: u.schema}, signal); if (alive()) u.resolved = rows; } catch (error) { if (error?.name !== 'AbortError' && alive()) { u.resolved = []; u.resolvedError = error.message; } }
  if (alive()) render();
}
const goto = (catalog, schema, warehouse = page().warehouse) => {
  const q = new URLSearchParams(); if (catalog) q.set('catalog', catalog); if (catalog && schema) q.set('schema', schema); if (warehouse) q.set('warehouse', warehouse);
  location.hash = `#/governance/data-quality-monitoring${q.size ? '?' + q : ''}`;
};

export const DQA = {
  dqOpenPage() { closeOverlay(); goto(); },
  dqPageReload() { return loadDataQualityPage(); },
  dqTab(el) { page().tab = el.dataset.value; render(); },
  dqRowLoad(el) { forgetRow(el.dataset.kind, el.dataset.id); render(); },
  dqTableReload(el) { return loadQuality(el.dataset.id); },
  dqClose() { const o = current(); if (o?.saving) return; done(); },
  dqMenu() { const o = current(); if (!o) return; o.menuOpen = !o.menuOpen; renderOverlay(); },
  async dqCopyJson() {
    const o = current(); if (!o) return; o.menuOpen = false; renderOverlay();
    const text = JSON.stringify(monitorRequest(o.mdraft), null, 2);
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else { const box = document.createElement('textarea'); box.value = text; box.setAttribute('readonly', ''); box.style.position = 'fixed'; box.style.opacity = '0'; document.body.append(box); box.select(); const copied = document.execCommand('copy'); box.remove(); if (!copied) throw new Error('copy'); }
      toast(phrase('Configuration copied as JSON'));
    } catch { say(new Error(phrase('The configuration could not be copied.'))); }
  },
  dqBack() { const o = current(); if (!o || o.saving) return; o.error = null; o.menuOpen = false; if (o.view === 'create' || o.view === 'schema') { o.view = 'table'; o.canBack = false; } else o.view = 'schema'; renderOverlay(); },
  dqBackToSchema() { const o = current(); if (!o || o.saving) return; o.view = 'schema'; o.error = null; renderOverlay(); },

  // Opens the dialog of a table ("table"), schema, catalog, job, the monitor form ("create"), a review or the list of alerts.
  async dqOpen(el) {
    const {view, id} = el.dataset;
    if (view === 'table' || view === 'create') {
      const o = open(el, view, {tableName: id, status: 'loading', schemaMon: null, monitor: null, columns: [], advanced: false, canBack: false});
      await guard(o, async () => { await loadTableInto(o, id); if (view === 'create') prepareCreate(o); renderOverlay(); })();
    } else if (view === 'schema') {
      const [catalog, schema] = id.split('.'), o = open(el, 'schema', {catalog, schema, status: 'loading', draft: null, recQuery: '', recResults: []});
      await guard(o, async () => { await loadSchemaInto(o, catalog, schema); renderOverlay(); })();
    } else if (view === 'catalog') {
      const o = open(el, 'catalog', {catalog: id, status: 'loading', schemas: [], selected: new Set()});
      await guard(o, async () => { o.schemas = await dataQualityApi.catalogSchemas(id); o.status = 'ready'; renderOverlay(); })();
    }
  },
  async dqJobOpen(el) {
    const o = open(el, 'job', {jobId: el.dataset.id, status: 'loading', groups: [], selected: new Set()});
    await guard(o, async () => {
      const names = await dataQualityApi.jobOutputTables(el.dataset.id), byKey = new Map();
      for (const name of names) { const {catalog, schema} = splitName(name), key = `${catalog}.${schema}`; if (!byKey.has(key)) byKey.set(key, {key, catalog, schema, tables: [], enabled: false, manageable: true}); byKey.get(key).tables.push(name.split('.')[2]); }
      const catalogs = new Map();
      await Promise.all([...new Set([...byKey.values()].map(g => g.catalog))].map(async c => { catalogs.set(c, await dataQualityApi.catalogSchemas(c).catch(() => [])); }));
      for (const g of byKey.values()) { const known = catalogs.get(g.catalog)?.find(s => s.name === g.schema); g.enabled = !!known?.enabled; g.manageable = !!known && known.manageable; }
      Object.assign(o, {groups: [...byKey.values()], status: 'ready'}); renderOverlay();
    })();
  },
  async dqReview(el) { open(el, 'review', {tableName: el.dataset.id, tableId: el.dataset.tableId}); },
  async dqManageAlerts(el) {
    const o = open(el, 'alerts', {status: 'loading', items: []}), u = page();
    await guard(o, async () => {
      const catalogs = u.catalog ? [u.catalog] : (u.overview?.catalogs || []).map(c => c.name), items = [];
      await Promise.all(catalogs.map(async c => { for (const s of (await dataQualityApi.catalogSchemas(c)).filter(s => s.enabled && (!u.schema || s.name === u.schema))) items.push({catalog: c, schema: s.name}); }));
      o.items = items; o.status = 'ready'; renderOverlay();
    })();
  },
  async dqAssign() { return decide('assign'); },
  async dqDismiss() { return decide('dismiss'); },

  // ---- table dialog ----
  dqToSchema() {
    const o = current(); if (!o) return; const {catalog, schema} = splitName(o.tableName);
    Object.assign(o, {view: 'schema', catalog, schema, status: 'loading', canBack: true, recQuery: '', recResults: [], error: null}); renderOverlay();
    return guard(o, async () => { await loadSchemaInto(o, catalog, schema); renderOverlay(); })();
  },
  dqToCreate() { const o = current(); if (!o) return; prepareCreate(o); o.view = 'create'; o.canBack = true; o.error = null; renderOverlay(); },
  dqTypeMenu() { const o = current(); if (o) { o.typeOpen = !o.typeOpen; o.granOpen = false; renderOverlay(); } },
  dqTypePick(el) {
    const o = current(); if (!o || o.saving) return; o.mdraft.profileType = el.dataset.value; o.typeOpen = false;
    if (o.mdraft.profileType === 'time_series' && !o.monitor && o.mdraft.schedule.mode === 'manual' && !o.scheduleTouched) o.mdraft.schedule.mode = 'scheduled';
    renderOverlay();
  },
  dqGranMenu() { const o = current(); if (o) { o.granOpen = !o.granOpen; o.typeOpen = false; renderOverlay(); } },
  dqGroupToggle(el) { const o = current(); if (!o) return; o.groupOpen ??= new Set(); if (o.groupOpen.has(el.dataset.name)) o.groupOpen.delete(el.dataset.name); else o.groupOpen.add(el.dataset.name); renderOverlay(); },
  dqToggleAdvanced() { const o = current(); if (o) { o.advanced = !o.advanced; renderOverlay(); } },
  dqToggleCron() { const o = current(); if (o) { o.showCron = !o.showCron; renderOverlay(); } },
  dqListAdd(el) { const o = current(); if (!o) return; getPath(o, el.dataset.path).push(el.dataset.blank === 'metric' ? blankMetric() : ''); renderOverlay(); },
  dqListRemove(el) { const o = current(); if (!o) return; getPath(o, el.dataset.path).splice(Number(el.dataset.index), 1); renderOverlay(); },
  dqToggle(el) {
    const o = current(); if (!o || o.saving) return; const path = el.dataset.path; setPath(o, path, !getPath(o, path));
    if (path === 'draft.anomalyDetection' && o.draft.anomalyDetection === false) o.draft.alertsEnabled = false;
    renderOverlay();
  },
  dqRecipientRemove(el) { const o = current(); if (o) { o.draft.recipients.splice(Number(el.dataset.index), 1); renderOverlay(); } },
  dqRecipientAdd(el) {
    const o = current(); if (!o) return; const r = (o.recResults || []).find(x => x.kind === el.dataset.kind && x.id === el.dataset.id);
    if (r) o.draft.recipients.push(r); o.recQuery = ''; o.recResults = []; renderOverlay(); focus('[data-focus="dq-recipient"]');
  },
  dqSlicesOpen() {
    const o = current(); if (!o) return; Object.assign(o, {view: 'slices', sliceDraft: new Set(o.draft.slices), treeOpen: new Set(), groupOpen: new Set(), tree: {status: 'loading'}, error: null}); renderOverlay();
    return guard(o, async () => {
      try { const [tables, fns] = await Promise.all([catalogApi.listTables(o.catalog, o.schema), functionsApi.list(o.catalog, o.schema).catch(() => [])]); o.tree = {status: 'ready', tables: tables.map(t => ({name: t.name, id: t.id})), functions: fns.map(f => f.name)}; }
      catch (error) { o.tree = {status: 'error', error: error.message}; }
      renderOverlay();
    })();
  },
  async dqTreeToggle(el) {
    const o = current(); if (!o) return; const name = el.dataset.name, tb = o.tree.tables.find(t => t.name === name);
    if (o.treeOpen.has(name)) o.treeOpen.delete(name); else o.treeOpen.add(name);
    renderOverlay();
    if (tb && tb.columns === undefined && o.treeOpen.has(name)) {
      try { tb.columns = (await catalogApi.getTable(tb.id)).columns || []; } catch (error) { tb.columns = []; tb.error = error.message; }
      if (current() === o) renderOverlay();
    }
  },
};
function prepareCreate(o) {
  if (!o.mdraft) o.mdraft = monitorDraft(o.tableName, o.monitor);
}
async function decide(kind) {
  const o = current(); if (!o || o.saving) return; o.saving = true; o.error = null; renderOverlay();
  await guard(o, async () => {
    if (kind === 'assign') await dataQualityApi.assign(o.tableId); else await dataQualityApi.dismiss(o.tableId);
    done(); toast(kind === 'assign' ? phrase('Assigned to you for 7 days') : phrase('Marked as not an issue')); void loadDataQualityPage();
  })();
}

export const DQI = {
  dqWarehouse(el) { const u = page(); goto(u.catalog, u.schema, el.value); },
  dqCatalog(el) { goto(el.value); },
  dqSchema(el) { goto(page().catalog, el.value); },
  dqField(el) {
    const o = current(); if (!o || o.saving) return; const path = el.dataset.path;
    let value = el.type === 'checkbox' ? el.checked : el.dataset.split ? el.value.split(',').map(x => x.trim()).filter(Boolean) : el.value;
    if (path.startsWith('sched.')) {
      const s = o.mdraft.schedule, c = parseCron(s.cron) || {every: 'day', hours: 0, minutes: 0, weekday: 1, monthday: 1}, key = path.slice(6);
      c[key] = key === 'every' ? value : Number(value); s.cron = cronOf(c);
    } else setPath(o, path, value);
    if (path === 'mdraft.profileType' && value === 'time_series' && !o.monitor && o.mdraft.schedule.mode === 'manual' && !o.scheduleTouched) { o.mdraft.schedule.mode = 'scheduled'; }
    if (path === 'mdraft.schedule.mode') o.scheduleTouched = true;
    if (el.dataset.render) renderOverlay();
  },
  dqToggle(el) {
    const o = current(); if (!o || o.saving) return; const list = getPath(o, el.dataset.path), v = el.dataset.value, i = list.indexOf(v);
    if (el.checked && i < 0) list.push(v); else if (!el.checked && i >= 0) list.splice(i, 1);
    renderOverlay();
  },
  dqSlice(el) {
    const o = current(); if (!o) return; const name = el.dataset.column;
    if (el.checked && o.sliceDraft.size >= MAX_SLICES) { el.checked = false; return; }
    if (el.checked) o.sliceDraft.add(name); else o.sliceDraft.delete(name);
    renderOverlay();
  },
  dqSchemaPick(el) { const o = current(); if (!o) return; if (el.checked) o.selected.add(el.dataset.name); else o.selected.delete(el.dataset.name); renderOverlay(); },
  dqSchemaAll(el) { const o = current(); if (!o) return; o.selected.clear(); if (el.checked) for (const s of o.schemas.filter(s => !s.enabled && s.manageable).slice(0, 50)) o.selected.add(s.name); renderOverlay(); },
  dqJobPick(el) { const o = current(); if (!o) return; if (el.checked) o.selected.add(el.dataset.key); else o.selected.delete(el.dataset.key); renderOverlay(); },
  async dqRecipientQuery(el) {
    const o = current(); if (!o) return; o.recQuery = el.value; const q = el.value.trim();
    clearTimeout(o.recTimer);
    if (!q) { o.recResults = []; renderOverlay(); focus('[data-focus="dq-recipient"]'); return; }
    o.recTimer = setTimeout(async () => {
      o.recSearching = true;
      try {
        const [people, destinations] = await Promise.all([permissionsApi.principals(q).then(r => r.items).catch(() => []), notificationsApi.usable().catch(() => [])]);
        if (current() !== o || o.recQuery.trim() !== q) return;
        o.recResults = [...people.map(p => ({kind: 'user', id: String(p.id), name: String(p.email || p.name || p.displayName || p.id)})), ...destinations.filter(d => String(d.name).toLowerCase().includes(q.toLowerCase())).map(d => ({kind: 'destination', id: String(d.id), name: String(d.name)}))];
      } catch { o.recResults = []; }
      o.recSearching = false;
      const input = document.querySelector('[data-focus="dq-recipient"]'), pos = input?.selectionStart; renderOverlay(); const next = document.querySelector('[data-focus="dq-recipient"]'); next?.focus(); try { next?.setSelectionRange(pos, pos); } catch { /* no career */ }
    }, 250);
  },
};

export const DQS = {
  async dqSave() {
    const o = current(); if (!o || o.saving) return; const problem = validateSchemaDraft(o.draft);
    if (o.draft.anomalyDetection && problem) { o.error = problem; renderOverlay(); return; }
    if (!o.draft.anomalyDetection) { if (!o.schemaMon?.enabled) { done(); return; } o.view = 'confirmOff'; o.error = null; renderOverlay(); return; }
    o.saving = true; o.error = null; renderOverlay();
    await guard(o, async () => {
      try { await dataQualityApi.putSchema(o.catalog, o.schema, o.draft, o.schemaMon?.etag); }
      catch (error) { if (conflict(error)) { await loadSchemaInto(o, o.catalog, o.schema); throw new Error(phrase('This configuration changed elsewhere. The latest one was loaded; review it and save again.')); } throw error; }
      const table = o.tableName; done(); toast(phrase('Data Quality Monitoring saved')); refreshBehind(o.catalog, o.schema, table);
    })();
  },
  async dqConfirmOff() {
    const o = current(); if (!o || o.saving) return; o.saving = true; renderOverlay();
    await guard(o, async () => { await dataQualityApi.deleteSchema(o.catalog, o.schema, o.schemaMon?.etag); const table = o.tableName; done(); toast(phrase('Monitoring disabled and results deleted')); refreshBehind(o.catalog, o.schema, table); })();
  },
  dqSlicesSave() { const o = current(); if (!o) return; o.draft.slices = [...o.sliceDraft]; o.view = 'schema'; renderOverlay(); },
  async dqSaveCatalog() {
    const o = current(); if (!o || o.saving) return; o.saving = true; o.error = null; renderOverlay();
    await guard(o, async () => { await dataQualityApi.enableSchemas(o.catalog, [...o.selected]); const c = o.catalog; done(); toast(phrase('Data Quality Monitoring enabled')); refreshBehind(c); })();
  },
  async dqSaveJob() {
    const o = current(); if (!o || o.saving) return; o.saving = true; o.error = null; renderOverlay();
    await guard(o, async () => {
      const byCatalog = new Map();
      for (const g of o.groups.filter(g => o.selected.has(g.key))) byCatalog.set(g.catalog, [...(byCatalog.get(g.catalog) || []), g.schema]);
      for (const [catalog, schemas] of byCatalog) await dataQualityApi.enableSchemas(catalog, schemas);
      done(); toast(phrase('Data Quality Monitoring enabled')); for (const catalog of byCatalog.keys()) refreshBehind(catalog);
    })();
  },
  async dqSaveMonitor() {
    const o = current(); if (!o || o.saving) return; const problem = validateMonitorDraft(o.mdraft);
    if (problem) { o.error = problem; renderOverlay(); return; }
    o.saving = true; o.error = null; renderOverlay();
    await guard(o, async () => {
      if (o.monitor) await dataQualityApi.updateMonitor(o.tableName, o.mdraft, o.monitor.etag); else await dataQualityApi.createMonitor(o.tableName, o.mdraft);
      const table = o.tableName, [catalog, schema] = table.split('.'); done(); toast(phrase('Monitor saved')); refreshBehind(catalog, schema, table);
    })();
  },
};

// Refresh of the profiling monitor from the Quality tab; follows the run until it ends.
DQA.dqRefresh = async el => {
  const name = el.dataset.id, q = qualityFor(name); if (q.refreshing) return;
  q.refreshing = true; q.refreshError = null; render();
  try {
    await dataQualityApi.refresh(name);
    for (let n = 0; n < 60; n++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (S.ui.route !== 'catalog') break;
      const rows = await dataQualityApi.refreshes(name), last = rows[0];
      if (last && !REFRESH_RUNNING.includes(last.state)) break;
    }
    q.refreshing = false; await loadQuality(name);
  } catch (error) { q.refreshing = false; q.refreshError = error.message; render(); }
};
