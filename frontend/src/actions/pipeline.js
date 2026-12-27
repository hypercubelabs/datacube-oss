import {request as visualRequest} from '../real/api.js';
// ETL pipeline screen on the real API. The working copy lives in memory; the saved pipeline, its updates, events and graph live on
// the server. Run pipeline and Full refresh start an update; the screen follows it until it ends.
import {mountEditor, disposeResourceEditors} from '../ui/code-editor.js';
import {S} from '../core/store.js';
import {setUrlParams} from '../services/url-state.js';
import {render} from '../shell/render.js';
import {focus, focusKey} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {catalogApi} from '../services/catalog-api.js';
import {activityApi, favoriteKey} from '../services/activity-api.js';
import {jobsApi} from '../services/jobs-api.js';
import {computePools} from '../services/compute-pools-api.js';
import {scheduleText, triggerText} from '../services/job-bodies.js';
import {openObjectPermissions} from './object-permissions.js';
import {phrase, t} from '../core/i18n.js';
import {runBlocked} from '../pages/pipeline.js';
import {declarativePipelines as api, draftFrom, definitionBody, columnsFromText, detectColumns, sourceRefs, fileOf, fileTemplate, isPython, qualifiedName, ownFile, updateEnded, pipelineError, NAME} from '../services/declarative-pipelines.js';

let request, poller, token = 0;
const active = () => S.ui.route === 'jobs-and-pipelines' && isPipelineRoute(S.ui.params);
export const pipelineState = () => S.ui.pipeline ||= {status: 'idle', tab: 'editor'};
export function isPipelineRoute(params = {}) { return params.create === 'etl' || typeof params.pipeline === 'string' && !!params.pipeline; }
const paint = () => { if (active()) render(); };
const sample = () => ({id: 'source_1', name: 'source_1', sql: 'SELECT 1 AS example', columns: [{name: 'example', type: 'integer', nullable: false}], inputs: []});
const signature = d => JSON.stringify([d.name, d.catalog, d.schema, d.mode ?? 'triggered', d.compute ?? null, d.sources.map(s => [s.name, s.language ?? 'sql', s.sql, s.columns])]);
// Entering the editor does not redesign the page: the rotary buttons follow here, with the reason in the hint.
function syncRun(u) {
  if (u.running) return;
  const why = runBlocked(u), main = document.querySelector('.pl-run-main'), dry = document.querySelector('.pl-dry');
  if (main) { main.disabled = !!u.busy || !!why; main.title = why; }
  if (dry) { dry.disabled = !!u.busy || !!why; dry.title = why || t('pipeline.dryRunHint'); }
}
const mark = u => { u.dirty = u.isNew || signature(u.draft) !== u.baseline; };
export function flushPipelineDraft() { /* nothing is stored locally: unsaved edits stay in memory until Save */ }
export function cancelPipeline() { if (typeof document !== 'undefined' && S.ui.pipeline?.hideNav) document.documentElement.dataset.hideNavigation = 'false'; request?.abort(); request = null; clearTimeout(poller); poller = null; token++; const u = S.ui.pipeline; if (u?.draft) disposeResourceEditors('pipeline:' + (u.id || 'new-pipeline')); }
const editorKey = u => 'pipeline:' + (u.id || 'new-pipeline');

function adopt(u, pipeline, etag) {
  u.id = pipeline.id; u.etag = etag; u.isNew = false; u.saved = pipeline; u.draft = draftFrom(pipeline); u.baseline = signature(u.draft); u.dirty = false;
  if (!u.draft.sources.some(s => s.id === u.fileId)) u.fileId = u.draft.sources[0]?.id;
}
async function loadRuntime(u, signal) {
  const [updates, events, graph] = await Promise.all([api.updates(u.id, {signal}), api.events(u.id, {signal}), api.graph(u.id, null, signal).catch(error => { if (error?.name === 'AbortError') throw error; return null; })]);
  u.updates = updates.items; u.events = events.items; u.graph = graph;
  u.selectedUpdateId = u.updates.some(x => x.id === u.selectedUpdateId) ? u.selectedUpdateId : u.updates[0]?.id;
  u.running = u.updates.some(x => !updateEnded(x));
}
const PIPELINE_TABS = ['editor', 'graph', 'updates', 'settings'];
export async function loadPipeline() {
  cancelPipeline();
  const ctl = request = new AbortController(), p = S.ui.params, id = p.pipeline || '', previous = S.ui.pipeline;
  const u = S.ui.pipeline = {status: 'loading', tab: 'editor', filesOpen: true, busy: false, running: false, updates: [], events: [], graph: null, dirty: false, notice: null, error: null, runMenu: false, fileId: null, isNew: !id, id};
  void previous; paint();
  try {
    if (!id) {
      u.draft = {name: phrase('New ETL pipeline ') + new Date().toISOString().slice(0, 16).replace('T', ' '), catalog: 'workspace', schema: 'default', mode: 'triggered', sources: [sample()]};
      u.baseline = ''; u.dirty = true; u.fileId = u.draft.sources[0].id; u.status = 'ready';
    } else {
      const {pipeline, etag} = await api.get(id, ctl.signal);
      if (request !== ctl || !active()) return;
      adopt(u, pipeline, etag); void activityApi.record('pipeline', pipeline.id); await loadRuntime(u, ctl.signal);
      u.favorite = (await activityApi.favoriteKeys(ctl.signal).catch(() => new Set())).has(favoriteKey('pipeline', pipeline.id));
      if (request !== ctl || !active()) return;
      // Tab at address (?tab=updates is Run history): Reload or return opens in the same tab.
      if (PIPELINE_TABS.includes(p.tab)) u.tab = p.tab;
      u.status = 'ready'; follow(u);
    }
  } catch (error) { if (ctl.signal.aborted || request !== ctl) return; if(id&&error?.status===404){try{await visualRequest('/v1/visual-preparations/'+encodeURIComponent(id),{signal:ctl.signal});if(request===ctl&&active()){location.hash='#/visual-data-prep?id='+encodeURIComponent(id);return;}}catch{/* same unavailable state */}} Object.assign(u, {status: 'error', error: error?.status === 404 ? phrase('This pipeline was not found or is not available to you.') : pipelineError(error)}); }
  if (request === ctl) paint();
}
// While an update runs: look again every 2 seconds, then stop.
function follow(u) {
  clearTimeout(poller); const mine = ++token;
  if (!u.running) return;
  const tick = async () => {
    if (mine !== token || !active() || S.ui.pipeline !== u) return;
    try { await loadRuntime(u, request?.signal); } catch (error) { if (error?.name === 'AbortError') return; u.error = pipelineError(error); }
    if (mine !== token) return;
    paint();
    if (u.running) poller = setTimeout(tick, 2000); else toast(u.updates[0]?.state === 'completed' ? phrase('Update completed') : phrase('Update ') + (u.updates[0]?.state || 'ended'), u.updates[0]?.state === 'failed');
  };
  poller = setTimeout(tick, 1500);
}
export function hydratePipeline() {
  if (!active()) return; const u = pipelineState();
  if (u.status !== 'ready' || u.tab !== 'editor' || !u.draft) return;
  const file = u.draft.sources.find(s => s.id === u.fileId) || u.draft.sources[0]; if (!file) return;
  // The open file and, in split view, the second one: each has its own editor host.
  const split = u.splitId && u.splitId !== file.id ? u.draft.sources.find(s => s.id === u.splitId) : null;
  if (split) { const key = editorKey(u) + ':' + split.id, host = document.querySelector('[data-editor-key="' + CSS.escape(key) + '"]'); if (host) mountEditor(host, {key, value: split.sql, language: isPython(split) ? phrase('Python') : 'SQL', editorOptions: {readOnly: u.busy || u.running}, onChange: value => { split.sql = value; mark(u); const save = document.querySelector('[data-a="plSave"]'); if (save) save.disabled = !u.dirty; syncRun(u); }, onSave: () => PL.plSave(), onRun: () => PL.plStart()}).catch(error => { u.notice = error.message; paint(); }); }
  const key = editorKey(u) + ':' + file.id, host = document.querySelector('[data-editor-key="' + CSS.escape(key) + '"]');
  if (host) mountEditor(host, {key, value: file.sql, language: isPython(file) ? phrase('Python') : 'SQL', editorOptions: {readOnly: u.busy || u.running}, onChange: value => { file.sql = value; mark(u); const save = document.querySelector('[data-a="plSave"]'); if (save) save.disabled = !u.dirty; syncRun(u); }, onSave: () => PL.plSave(), onRun: () => PL.plStart()}).catch(error => { u.notice = error.message; paint(); });
}
const handle = fn => { const u = pipelineState(); try { const value = fn(u); value?.catch?.(error => { u.busy = false; u.error = pipelineError(error); paint(); }); return value; } catch (error) { u.error = error.message; paint(); } };
const openDialog = (u, dialog) => { u.dialogOpener = focusKey(document.activeElement); u.dialog = dialog; paint(); focus('[data-modal-root] input, [data-modal-root] button'); };
const closeDialog = u => { const opener = u.dialogOpener; u.dialog = null; u.dialogOpener = null; paint(); focus(opener); };

// Tables read by a file that are not files of this pipeline: they become inputs that follow the table's latest snapshot.
// Tables a file reads, by short or full name: files of this pipeline (their declared columns) or catalog tables (snapshot and columns).
// A table that does not resolve stops the save with its name, instead of being left out of the inputs.
async function readTables(source, d) {
  const names = d.sources.map(s => s.name), found = [];
  for (const ref of sourceRefs(source)) {
    const own = ownFile(ref, names, d.catalog, d.schema);
    if (own) { if (own !== source.name) found.push({own, alias: own.toLowerCase(), columns: d.sources.find(s => s.name === own)?.columns ?? []}); continue; }
    const id = qualifiedName(ref, d.catalog, d.schema).toLowerCase();
    let table;
    try { table = await catalogApi.getTable(id); }
    catch (error) { if ([403, 404].includes(error?.status)) throw new Error(phrase`${fileOf(source)} reads ${id}, which was not found or which you cannot read.`); throw error; }
    const snapshot = table?.raw?.snapshot;
    if (!snapshot?.snapshotId) throw new Error(phrase`${fileOf(source)} reads ${id}, which has no data yet.`);
    found.push({id, alias: id.split('.').at(-1), snapshot, columns: table.raw.columns ?? []});
  }
  return found;
}
async function inputsFor(source, d) {
  const inputs = [];
  for (const table of await readTables(source, d)) {
    if (table.own) continue;
    const prior = inputs.find(i => i.alias === table.alias);
    if (prior && prior.snapshot.resource.id !== table.snapshot.resource.id) throw new Error(phrase`${fileOf(source)} reads two tables named ${table.alias}. Read only one of them in this file.`);
    if (!prior) inputs.push({alias: table.alias, snapshot: table.snapshot, followLatest: true});
  }
  return inputs;
}
// Detect columns: names from the SELECT list, types from the tables the file reads.
async function detect(u) {
  const file = u.draft.sources.find(s => s.id === u.fileId); if (!file || isPython(file)) return;
  let tables = [];
  try { tables = await readTables(file, u.draft); } catch (error) { toast(error.message, true); }
  const found = detectColumns(file.sql, tables.map(t => ({names: [t.alias], columns: t.columns})), file.columns);
  if (!found.length) { toast(phrase('No columns found in the SELECT list'), true); return; }
  file.columns = found; mark(u); paint();
}
async function bodyOf(u) {
  const byName = new Map();
  for (const source of u.draft.sources) byName.set(source.name, await inputsFor(source, u.draft));
  return definitionBody({...u.draft, inputsOf: source => byName.get(source.name) || []});
}
async function save(u) {
  if (u.busy) return; u.busy = true; u.error = null; u.notice = null; paint();
  try {
    const body = await bodyOf(u);
    // The revision belongs to the copy that the person read; conflict keeps the draft.
    const done = u.isNew ? await api.create(body) : await api.save(u.id, body, u.etag);
    const wasNew = u.isNew; u.busy = false;
    adopt(u, done.pipeline, done.etag); u.notice = phrase('Saved.'); toast(phrase('Saved'));
    if (wasNew) { cancelPipeline(); location.hash = '#/jobs-and-pipelines?pipeline=' + encodeURIComponent(done.pipeline.id); return; }
    paint();
  } catch (error) { u.busy = false; u.error = pipelineError(error); paint(); }
}
// scope: {validateOnly} for Dry run, {refreshSelection} for Run file and Run pipeline with table selection.
async function start(u, fullRefresh, scope = {}) {
  if (u.busy || u.running || u.dirty || u.isNew) return; u.busy = true; u.error = null; u.runMenu = false; paint();
  try {
    const fresh = await api.get(u.id); adopt(u, fresh.pipeline, fresh.etag);
    const update = await api.start(u.id, fullRefresh, fresh.etag, scope);
    if (scope.validateOnly) { await loadRuntime(u); u.selectedUpdateId = update?.id ?? u.updates[0]?.id; u.tab = 'updates'; u.busy = false; toast(t('pipeline.dryRunDone')); paint(); return; }
    await loadRuntime(u); u.selectedUpdateId = u.updates[0]?.id; u.tab = 'graph'; u.busy = false; try { u.graph = await api.graph(u.id, u.updates[0]?.id); } catch { /* the next look fetches it */ }
    follow(u); paint();
  } catch (error) { u.busy = false; u.error = pipelineError(error); paint(); }
}
async function stop(u) {
  const current = u.updates.find(x => !updateEnded(x)); if (!current || u.busy) return; u.busy = true; u.runMenu = false; paint();
  try { const {etag} = await api.update(u.id, current.id); await api.stop(u.id, current.id, etag); await loadRuntime(u); u.busy = false; follow(u); paint(); }
  catch (error) { u.busy = false; u.error = pipelineError(error); paint(); }
}

// Schedule: jobs whose tasks run this pipeline, read from the Jobs API (the only place triggers live).
async function loadSchedules(u, d) {
  try {
    const jobs = await jobsApi.list();
    d.jobs = jobs.filter(j => j.tasks.some(task => task.kind === 'pipeline' && task.pipeline?.pipelineId === u.id)).map(j => ({id: j.id, name: j.name, label: j.schedule || j.trigger ? (j.schedule ? scheduleText(j.schedule) : triggerText(j.trigger)) + (j.scheduleState === 'paused' ? ' (paused)' : '') : ''}));
    d.status = 'ready';
  } catch (error) { d.status = 'ready'; d.jobs = []; d.error = pipelineError(error); }
  if (u.dialog === d) paint();
}
// Tabs of open files: selecting or creating a file opens it; closing the last one leaves the editor empty with the files panel open.
const openTab = (u, id) => { u.tabs = [...new Set([...(u.tabs ?? [u.fileId].filter(Boolean)), id])]; u.fileId = id; if (u.splitId === id) u.splitId = null; };
function closeTabs(u, ids) {
  const before = u.tabs ?? [u.fileId].filter(Boolean);
  u.tabs = before.filter(id => !ids.includes(id));
  if (ids.includes(u.splitId)) u.splitId = null;
  if (ids.includes(u.fileId)) { const next = u.tabs.at(-1); if (next) u.fileId = next; else { u.splitId = null; u.filesOpen = true; } }
  u.tabMenu = false;
}
// Compute pools a pipeline can run on (the Serverless compute of notebooks, jobs and pipelines), read when Connect or Settings opens.
async function loadPools(u) {
  if (u.pools || u.poolsLoading) return; u.poolsLoading = true;
  try { u.pools = (await computePools.listServerless()).map(p => ({id: p.id, name: p.name})); } catch { u.pools = []; }
  u.poolsLoading = false; paint();
}
const chooseCompute = (u, value) => { u.draft.compute = String(value).startsWith('pool:') ? {kind: 'pool', poolId: String(value).slice(5)} : {kind: 'serverless'}; mark(u); };
export const PL = {
  async plFavorite() { const u = pipelineState(); if (u.isNew || !u.id) return; const on = !u.favorite; u.favorite = on; paint(); try { await activityApi.setFavorite('pipeline', u.id, on); } catch (error) { u.favorite = !on; paint(); toast(error.message, true); } },
  plShare(el) { const u = pipelineState(); if (u.isNew || !u.id) return; return openObjectPermissions('pipeline', u.id, u.draft.name, el); },
  plSchedule() { const u = pipelineState(); if (u.isNew || !u.id || u.saved?.definition?.mode === 'continuous') return; const d = {kind: 'schedule', status: 'loading', jobs: [], pipelineName: u.draft.name, form: null, error: null}; openDialog(u, d); void loadSchedules(u, d); },
  plScheduleAdd() { const u = pipelineState(), d = u.dialog; if (d?.kind !== 'schedule') return; d.form = {name: u.draft.name, scheduleType: 'Simple', interval: '1', unit: 'days', cron: ''}; d.error = null; paint(); focus('.pl-schedule-form input'); },
  plScheduleType(el) { const d = pipelineState().dialog; if (d?.kind !== 'schedule' || !d.form || d.busy) return; d.form.scheduleType = el.dataset.value === 'Advanced' ? 'Advanced' : 'Simple'; paint(); },
  plScheduleCancel() { const d = pipelineState().dialog; if (d?.kind !== 'schedule' || d.busy) return; d.form = null; d.error = null; paint(); },
  plTab(el) { const u = pipelineState(); if (el.dataset.value === 'settings') void loadPools(u); u.tab = el.dataset.value; u.runMenu = false; u.bottomMenu = false; u.tabMenu = false; if (!u.isNew) setUrlParams('jobs-and-pipelines', {tab: u.tab === 'editor' ? '' : u.tab}); paint(); if (u.tab === 'graph' && !u.isNew && u.id) void api.graph(u.id, u.updates[0]?.id).then(g => { u.graph = g; paint(); }, error => { u.graphError = pipelineError(error); paint(); }); },
  plFiles() { const u = pipelineState(); u.filesOpen = !u.filesOpen; paint(); },
  plRetry() { return loadPipeline(); },
  plReload() { return loadPipeline(); },
  plConnect() { const u = pipelineState(); u.connectMenu = !u.connectMenu; u.runMenu = false; if (u.connectMenu) void loadPools(u); paint(); },
  plCompute(el) { const u = pipelineState(); if (u.busy || u.running) return; chooseCompute(u, el.dataset.value); u.connectMenu = false; u.notice = u.dirty ? t('pipeline.computeSaveHint') : null; paint(); },
  plDryRun() { const u = pipelineState(); return start(u, false, {validateOnly: true}); },
  plRunFile() { const u = pipelineState(), file = u.draft?.sources.find(s => s.id === u.fileId) || u.draft?.sources[0]; if (!file) return; return start(u, false, {refreshSelection: [file.name]}); },
  plSelectTables() { const u = pipelineState(); if (u.busy || u.running || u.dirty || u.isNew) return; u.runMenu = false; openDialog(u, {kind: 'selection', names: [], error: null}); },
  async plSelectionRun(el) {
    const u = pipelineState(), d = u.dialog; if (d?.kind !== 'selection' || d.busy || !d.names.length) return;
    const names = [...d.names]; closeDialog(u); return start(u, el.dataset.value === 'full', {refreshSelection: names});
  },
  plRunMenu() { const u = pipelineState(); u.runMenu = !u.runMenu; paint(); },
  plSave() { return save(pipelineState()); },
  plStart(el) { const u = pipelineState(); return start(u, el?.dataset?.value === 'full'); },
  plStop() { return stop(pipelineState()); },
  plSelectFile(el) { const u = pipelineState(); openTab(u, el.dataset.id); u.tab = 'editor'; paint(); },
  plCloseFile(el) { const u = pipelineState(); closeTabs(u, [el.dataset.id]); paint(); },
  plTabMenu() { const u = pipelineState(); u.tabMenu = !u.tabMenu; u.bottomMenu = false; paint(); },
  plTabAction(el) {
    const u = pipelineState(), open = u.tabs ?? [u.fileId].filter(Boolean), how = el.dataset.value;
    closeTabs(u, how === 'close' ? [u.fileId] : how === 'others' ? open.filter(id => id !== u.fileId) : how === 'all' ? open : []); paint();
  },
  plSplit() {
    const u = pipelineState(), sources = u.draft?.sources ?? []; u.tabMenu = false;
    if (u.splitId) u.splitId = null;
    else { const open = u.tabs ?? [u.fileId]; u.splitId = (open.find(id => id !== u.fileId && sources.some(s => s.id === id)) ?? sources.find(s => s.id !== u.fileId)?.id) || null; }
    u.tab = 'editor'; paint();
  },
  plBottomMenu() { const u = pipelineState(); u.bottomMenu = !u.bottomMenu; u.tabMenu = false; paint(); },
  plBottom(el) { const u = pipelineState(); u.bottomMenu = false; if (el.dataset.value === 'close') { u.tab = 'editor'; u.bottomExpanded = false; } else u.bottomExpanded = !u.bottomExpanded; paint(); },
  plHideNav() { const u = pipelineState(); u.hideNav = !u.hideNav; document.documentElement.dataset.hideNavigation = String(u.hideNav); paint(); },
  plPalette() { const u = pipelineState(); u.runMenu = false; openDialog(u, {kind: 'palette', query: ''}); focus('.pl-palette-search'); },
  plPaletteRun(el) {
    const u = pipelineState(), action = PL[el.dataset.cmd];
    if (u.dialog?.kind !== 'palette' || typeof action !== 'function' || el.dataset.cmd === 'plPaletteRun') return;
    u.dialog = null; u.dialogOpener = null; paint();
    // The command runs as its own button: the header button when there is one (focus returns to it), else the value alone.
    const button = !el.dataset.value && document.querySelector(`.pl-head [data-a="${el.dataset.cmd}"], .pl-rail-r [data-a="${el.dataset.cmd}"]`);
    return action(button || {dataset: {value: el.dataset.value || undefined}});
  },
  plSelectUpdate(el) { const u = pipelineState(); u.selectedUpdateId = el.dataset.id; paint(); },
  plNewFile() { const u = pipelineState(); if (u.busy || u.running) return; openDialog(u, {kind: 'file', name: `source_${u.draft.sources.length + 1}`, language: 'sql', error: null}); },
  // Language of the open file (JOB-19): SQL (one SELECT) or Python (@dp.table). The untouched starter code follows the language.
  plLanguage() { const u = pipelineState(), file = u.draft.sources.find(s => s.id === u.fileId) || u.draft.sources[0]; if (!file || u.busy || u.running) return; const next = isPython(file) ? 'sql' : 'python'; if (!String(file.sql ?? '').trim() || file.sql === fileTemplate(file.name, isPython(file) ? 'python' : 'sql')) file.sql = fileTemplate(file.name, next); if (next === 'python') file.language = 'python'; else delete file.language; disposeResourceEditors(editorKey(u)); mark(u); paint(); },
  plDeleteFile(el) { const u = pipelineState(); if (u.draft.sources.length < 2) return; u.draft.sources = u.draft.sources.filter(s => s.id !== el.dataset.id); closeTabs(u, [el.dataset.id]); if (!u.draft.sources.some(s => s.id === u.fileId)) u.fileId = u.draft.sources[0].id; disposeResourceEditors(editorKey(u)); mark(u); paint(); },
  plDetect() { return detect(pipelineState()); },
  plDeleteAsk() { const u = pipelineState(); if (u.isNew || u.busy || u.running) return; openDialog(u, {kind: 'delete', name: u.draft.name, error: null}); },
  plCloseDialog() { const u = pipelineState(); if (u.dialog?.busy) return; closeDialog(u); },
};
export const PLI = {
  plField(el) { const u = pipelineState(), key = el.dataset.field; if (key === 'compute') { chooseCompute(u, el.value); const save = document.querySelector('[data-a="plSave"]'); if (save) save.disabled = !u.dirty; return; } if (key === 'mode') { u.draft.mode = el.value === 'continuous' ? 'continuous' : 'triggered'; mark(u); paint(); return; } if (!['name', 'catalog', 'schema'].includes(key)) return; u.draft[key] = el.value; mark(u); const save = document.querySelector('[data-a="plSave"]'); if (save) save.disabled = !u.dirty; },
  plColumns(el) { const u = pipelineState(), file = u.draft.sources.find(s => s.id === u.fileId); if (!file) return; file.columns = columnsFromText(el.value); mark(u); const save = document.querySelector('[data-a="plSave"]'); if (save) save.disabled = !u.dirty; },
  plDialogField(el) { const u = pipelineState(); if (u.dialog) u.dialog[el.dataset.field] = el.value; },
  plSelectionField(el) { const d = pipelineState().dialog; if (d?.kind !== 'selection') return; const name = el.dataset.name; d.names = el.checked ? [...new Set([...d.names, name])] : d.names.filter(n => n !== name); paint(); },
  plPaletteSearch(el) { const d = pipelineState().dialog; if (d?.kind !== 'palette') return; d.query = el.value; paint(); focus('.pl-palette-search'); },
  plScheduleField(el) { const d = pipelineState().dialog; if (d?.kind === 'schedule' && d.form && ['name', 'interval', 'unit', 'cron'].includes(el.dataset.field)) d.form[el.dataset.field] = el.value; },
};
export const PLS = {
  plFileForm() {
    const u = pipelineState(), d = u.dialog; if (d?.kind !== 'file') return;
    const name = String(d.name || '').trim();
    if (!NAME.test(name)) { d.error = phrase('Use letters, numbers and underscores, starting with a letter or underscore.'); paint(); return; }
    if (u.draft.sources.some(s => s.name === name)) { d.error = phrase('A file with this name exists.'); paint(); return; }
    const language = d.language === 'python' ? 'python' : 'sql';
    u.draft.sources.push({id: name, name, ...(language === 'python' ? {language} : {}), sql: fileTemplate(name, language), columns: [{name: 'example', type: 'integer', nullable: false}], inputs: []});
    openTab(u, name); u.tab = 'editor'; mark(u); closeDialog(u);
  },
  async plScheduleForm() {
    const u = pipelineState(), d = u.dialog; if (d?.kind !== 'schedule' || !d.form || d.busy) return;
    d.busy = true; d.error = null; paint();
    try { await jobsApi.schedulePipeline({name: d.form.name, pipelineId: u.id, schedule: {...d.form}}); d.busy = false; d.form = null; toast(t('pipeline.scheduleCreated')); d.status = 'loading'; paint(); await loadSchedules(u, d); }
    catch (error) { d.busy = false; d.error = pipelineError(error); paint(); }
  },
  async plConfirm() {
    const u = pipelineState(), d = u.dialog; if (d?.kind !== 'delete' || d.busy) return;
    d.busy = true; d.error = null; paint();
    try { const fresh = await api.get(u.id); await api.remove(u.id, fresh.etag); u.dialog = null; cancelPipeline(); toast(phrase('Pipeline deleted. Its tables were kept.')); location.hash = '#/jobs-and-pipelines'; }
    catch (error) { d.busy = false; d.error = pipelineError(error); paint(); }
  },
};
