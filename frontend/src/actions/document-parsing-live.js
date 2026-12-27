// AIM-02: Document Parsing screen status and events. Choose Volume and files, create server work and track the result.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {request, segment} from '../real/api.js';
import {catalogApi} from '../services/catalog-api.js';
import {volumesApi, volumeError} from '../services/volumes-api.js';
import {renderDocumentParsing} from '../components/document-parsing-live.js';

const fresh = () => ({catalogs: [], schemas: [], outSchemas: [], volumes: [], rows: [], entries: [], path: '', catalog: '', schema: '', volume: '', outCatalog: '', outSchema: '', table: '', tableMode: 'create', mode: 'auto', language: 'auto', picked: [], loading: false, busy: false, error: null, job: null, importState: ''});
const FINAL_IMPORT = ['published', 'rejected', 'failed', 'drift_pending', 'duplicate', 'discarded'];
let state = fresh(), epoch = 0, timer = 0;
const active = () => S.ui.route === 'agents' && S.ui.params?.create === 'dp';
const paint = () => { if (active()) render(); };
const names = rows => rows.map(r => r.name);

export const isParsing = active;
export const pageDocumentParsing = () => renderDocumentParsing(state);
export function cancelParsing() { epoch++; clearTimeout(timer); state = fresh(); }

async function guard(work) {
  const generation = epoch;
  state.error = null; state.loading = true; paint();
  try { await work(); } catch (error) { if (generation === epoch) state.error = volumeError(error); }
  if (generation === epoch) { state.loading = false; paint(); }
}
export function openParsing() {
  cancelParsing();
  void guard(async () => {
    state.catalogs = names(await catalogApi.listCatalogs());
    const first = state.catalogs.includes('workspace') ? 'workspace' : state.catalogs[0] ?? '';
    state.catalog = state.outCatalog = first;
    if (first) { state.schemas = state.outSchemas = names(await catalogApi.listSchemas(first)); state.outSchema = state.outSchemas.includes('default') ? 'default' : ''; }
  });
}
async function loadVolumes() { state.rows = state.catalog && state.schema ? (await volumesApi.list(state.catalog, state.schema)).filter(r => !r.external) : []; state.volumes = names(state.rows); }
async function loadEntries() { const row = state.rows.find(r => r.name === state.volume); state.entries = row ? (await volumesApi.entries(row.volumeId, state.path)).items : []; }

async function poll(id, generation) {
  clearTimeout(timer);
  try {
    const job = (await request(`/v1/document-parsing-jobs/${segment(id)}`)).body;
    if (generation !== epoch || !active()) return;
    state.job = job;
    if (job.importId) {
      try { state.importState = (await request(`/v1/ingestions/${segment(job.importId)}`)).body.state; } catch { state.importState = ''; }
    }
    paint();
    const finished = job.state === 'failed' || job.state === 'succeeded' && FINAL_IMPORT.includes(state.importState);
    if (!finished) timer = setTimeout(() => void poll(id, generation), 3000);
  } catch (error) { if (generation === epoch) { state.error = volumeError(error); paint(); } }
}
async function run() {
  if (state.busy) return;
  const generation = epoch, row = state.rows.find(r => r.name === state.volume);
  state.busy = true; state.error = null; state.job = null; state.importState = ''; paint();
  try {
    const body = {volume: row.volumeId, paths: state.picked, destination: {catalog: state.outCatalog, schema: state.outSchema, table: state.table, mode: state.tableMode}, mode: state.mode, language: state.language};
    const job = (await request('/v1/document-parsing-jobs', {method: 'POST', body, key: crypto.randomUUID()})).body;
    if (generation !== epoch) return;
    state.job = job;
    void poll(job.id, generation);
  } catch (error) { if (generation === epoch) state.error = volumeError(error); }
  finally { if (generation === epoch) { state.busy = false; paint(); } }
}
async function change(el) {
  const k = el.dataset.dpIn;
  if (k === 'catalog') {
    Object.assign(state, {catalog: el.value, schema: '', volume: '', schemas: [], volumes: [], entries: [], picked: [], path: ''});
    await guard(async () => { state.schemas = state.catalog ? names(await catalogApi.listSchemas(state.catalog)) : []; });
  } else if (k === 'schema') {
    Object.assign(state, {schema: el.value, volume: '', volumes: [], entries: [], picked: [], path: ''});
    await guard(loadVolumes);
  } else if (k === 'volume') {
    Object.assign(state, {volume: el.value, path: '', picked: [], entries: []});
    await guard(loadEntries);
  } else if (k === 'outCatalog') {
    Object.assign(state, {outCatalog: el.value, outSchema: '', outSchemas: []});
    await guard(async () => { state.outSchemas = state.outCatalog ? names(await catalogApi.listSchemas(state.outCatalog)) : []; });
  } else if (k === 'outSchema') { state.outSchema = el.value; paint(); }
  else if (k === 'tableMode') { state.tableMode = el.value; paint(); }
  else if (k === 'mode') { state.mode = el.value; paint(); }
  else if (k === 'language') { state.language = el.value; paint(); }
  else if (k === 'file') {
    const path = el.dataset.path;
    state.picked = el.checked ? [...new Set([...state.picked, path])].slice(0, 50) : state.picked.filter(p => p !== path);
    paint();
  }
}
const inside = el => active() && el.closest?.('[data-document-parsing-live]') && el.dataset?.dpIn;
document.addEventListener('click', event => {
  const el = event.target.closest?.('[data-document-parsing-live] [data-dp-a]');
  if (!active() || !el || el.disabled) return;
  event.preventDefault(); event.stopImmediatePropagation();
  if (el.dataset.dpA === 'dir') { state.path = el.dataset.path; void guard(loadEntries); }
  else if (el.dataset.dpA === 'run') void run();
}, true);
document.addEventListener('input', event => {
  const el = event.target;
  if (!inside(el) || el.dataset.dpIn !== 'table' || state.busy) return;
  event.stopImmediatePropagation();
  state.table = el.value.trim().toLowerCase().slice(0, 63);
  paint();
  document.querySelector('[data-dp-in="table"]')?.focus();
}, true);
document.addEventListener('change', event => {
  const el = event.target;
  if (!inside(el) || el.dataset.dpIn === 'table' || state.busy) return;
  event.stopImmediatePropagation();
  void change(el);
}, true);
